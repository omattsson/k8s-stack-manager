package k8s

import (
	"context"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"backend/internal/models"
	"backend/internal/websocket"
)

// ClientProvider resolves a k8s Client for a given cluster ID.
// When clusterID is empty, it should return the default cluster's client.
type ClientProvider interface {
	GetK8sClient(clusterID string) (*Client, error)
}

// statusPayload is the WebSocket message payload for status broadcasts.
type statusPayload struct {
	InstanceID      string           `json:"instance_id"`
	Status          string           `json:"status"`
	NamespaceStatus *NamespaceStatus `json:"namespace_status"`
}

// Watcher periodically polls Kubernetes for namespace status and broadcasts
// changes via WebSocket.
type Watcher struct {
	clientProvider ClientProvider
	instanceRepo   models.StackInstanceRepository
	hub            websocket.BroadcastSender
	interval       time.Duration
	cancel         context.CancelFunc
	wg             sync.WaitGroup
	started        atomic.Bool

	// mu protects lastStatus.
	mu         sync.RWMutex
	lastStatus map[string]*NamespaceStatus // instanceID -> last known status

	// now is the clock of the blocking post-deploy check; nil means
	// time.Now. Tests set it before the first poll.
	now func() time.Time
}

// NewWatcher creates a new status watcher.
func NewWatcher(
	provider ClientProvider,
	instanceRepo models.StackInstanceRepository,
	hub websocket.BroadcastSender,
	interval time.Duration,
) *Watcher {
	return &Watcher{
		clientProvider: provider,
		instanceRepo:   instanceRepo,
		hub:            hub,
		interval:       interval,
		lastStatus:     make(map[string]*NamespaceStatus),
	}
}

// Start begins the polling loop in a goroutine.
func (w *Watcher) Start(ctx context.Context) {
	if !w.started.CompareAndSwap(false, true) {
		slog.Warn("K8s status watcher already started, ignoring duplicate Start call")
		return
	}
	ctx, w.cancel = context.WithCancel(ctx)
	w.wg.Add(1)
	go w.run(ctx)
	slog.Info("K8s status watcher started", "interval", w.interval)
}

// Stop gracefully stops the watcher and waits for the polling goroutine to exit.
func (w *Watcher) Stop() {
	if w.cancel != nil {
		w.cancel()
	}
	w.wg.Wait()
	slog.Info("K8s status watcher stopped")
}

// GetStatus returns the last known status for an instance.
func (w *Watcher) GetStatus(instanceID string) (*NamespaceStatus, bool) {
	w.mu.RLock()
	defer w.mu.RUnlock()
	s, ok := w.lastStatus[instanceID]
	return s, ok
}

// run is the main polling loop of Start.
func (w *Watcher) run(ctx context.Context) {
	defer w.wg.Done()
	w.loop(ctx)
}

// Run polls until ctx is done. It blocks. Run can be called again after it
// returned (one call per leadership term). When Run returns, it clears the
// cached statuses: a replica that does not run the watcher must not serve
// old statuses from GetStatus (the instance status handler then reads the
// cluster directly). Do not mix Run with Start and Stop on the same value.
func (w *Watcher) Run(ctx context.Context) {
	defer w.clearStatuses()
	slog.Info("K8s status watcher started", "interval", w.interval)
	w.loop(ctx)
	slog.Info("K8s status watcher stopped")
}

// loop polls at once and then every interval until ctx is done.
func (w *Watcher) loop(ctx context.Context) {
	ticker := time.NewTicker(w.interval)
	defer ticker.Stop()

	// Run an initial check immediately.
	w.poll(ctx)

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			w.poll(ctx)
		}
	}
}

// clearStatuses removes all cached statuses.
func (w *Watcher) clearStatuses() {
	w.mu.Lock()
	w.lastStatus = make(map[string]*NamespaceStatus)
	w.mu.Unlock()
}

// poll checks the status of all active instances.
func (w *Watcher) poll(ctx context.Context) {
	instances, err := w.instanceRepo.List(ctx)
	if err != nil {
		slog.Error("Failed to list stack instances", "error", err)
		return
	}

	for i := range instances {
		inst := &instances[i]

		// Only monitor instances that are actively deployed.
		if inst.Status != models.StackStatusRunning &&
			inst.Status != models.StackStatusPartial &&
			inst.Status != models.StackStatusDeploying &&
			inst.Status != models.StackStatusStabilizing {
			continue
		}

		if inst.Namespace == "" {
			continue
		}

		// Resolve the k8s client for this instance's cluster.
		client, clientErr := w.clientProvider.GetK8sClient(inst.ClusterID)
		if clientErr != nil {
			slog.Warn("Failed to get k8s client for instance",
				"instance_id", inst.ID,
				"cluster_id", inst.ClusterID,
				"error", clientErr,
			)
			continue
		}

		// Use a per-namespace timeout to avoid one slow check blocking others.
		checkCtx, checkCancel := context.WithTimeout(ctx, 5*time.Second)
		nsStatus, err := client.GetNamespaceStatus(checkCtx, inst.Namespace, StatusOptions{})
		checkCancel()

		if err != nil {
			slog.Error("Failed to get namespace status",
				"instance_id", inst.ID,
				"namespace", inst.Namespace,
				"error", err,
			)
			continue
		}

		w.mu.RLock()
		prev := w.lastStatus[inst.ID]
		w.mu.RUnlock()

		changed := prev == nil || prev.Status != nsStatus.Status || statusDetailsChanged(prev, nsStatus)
		if changed {
			w.broadcast(inst.ID, nsStatus)
			if !w.handleStatusTransition(ctx, inst, nsStatus) {
				// Skipped during blocking post-deploy hooks: do not store the
				// status, so a later poll applies the error when the marker
				// has expired and the status is still the same.
				continue
			}
		}

		w.mu.Lock()
		w.lastStatus[inst.ID] = nsStatus
		w.mu.Unlock()
	}
}

// broadcast sends a status update over WebSocket.
func (w *Watcher) broadcast(instanceID string, nsStatus *NamespaceStatus) {
	if w.hub == nil {
		return
	}

	msg, err := websocket.NewMessage("instance.status", statusPayload{
		InstanceID:      instanceID,
		Status:          nsStatus.Status,
		NamespaceStatus: nsStatus,
	})
	if err != nil {
		slog.Error("Failed to create status message", "error", err)
		return
	}

	data, err := msg.Bytes()
	if err != nil {
		slog.Error("Failed to serialize status message", "error", err)
		return
	}

	w.hub.Broadcast(data)
	slog.Debug("Broadcast status update",
		"instance_id", instanceID,
		"status", nsStatus.Status,
	)
}

// statusDetailsChanged returns true if pod-level details have changed between
// two status snapshots, even when the overall status string is the same.
// This catches transitions like pods going from Pending to Running while the
// namespace overall status remains "progressing" or "degraded".
func statusDetailsChanged(prev, curr *NamespaceStatus) bool {
	if len(prev.Charts) != len(curr.Charts) {
		return true
	}

	prevPods := countPodStates(prev)
	currPods := countPodStates(curr)

	if len(prevPods) != len(currPods) {
		return true
	}
	for k, v := range prevPods {
		if currPods[k] != v {
			return true
		}
	}

	// Check total restart counts — catches CrashLoopBackOff increments
	// even when phase/ready remain unchanged.
	if totalRestarts(prev) != totalRestarts(curr) {
		return true
	}

	// Check container state digests — catches reason transitions like
	// ErrImagePull → ImagePullBackOff where phase/ready/restarts stay the same.
	if containerStateDigest(prev) != containerStateDigest(curr) {
		return true
	}

	// Check ready replica counts on deployments.
	if countReadyReplicas(prev) != countReadyReplicas(curr) {
		return true
	}

	// An ingress or a load balancer IP can appear after the pods are ready (#754).
	return urlDigest(prev) != urlDigest(curr)
}

// urlDigest joins the ingress URLs and the sorted load balancer IPs.
// The charts come from a map, so their order changes between polls.
func urlDigest(ns *NamespaceStatus) string {
	var b strings.Builder
	for _, ing := range ns.Ingresses {
		fmt.Fprintf(&b, "%s|%t;", ing.URL, ing.Primary)
	}
	var ips []string
	for _, c := range ns.Charts {
		for _, svc := range c.Services {
			if svc.Type == "LoadBalancer" {
				ips = append(ips, svc.ExternalIP)
			}
		}
	}
	sort.Strings(ips)
	b.WriteString(strings.Join(ips, ";"))
	return b.String()
}

// countPodStates builds a map of "phase:ready" -> count for quick comparison.
func countPodStates(ns *NamespaceStatus) map[string]int {
	counts := make(map[string]int)
	for _, chart := range ns.Charts {
		for _, pod := range chart.Pods {
			key := pod.Phase
			if pod.Ready {
				key += ":ready"
			}
			counts[key]++
		}
	}
	return counts
}

// totalRestarts sums restart counts across all pods.
func totalRestarts(ns *NamespaceStatus) int32 {
	var total int32
	for _, chart := range ns.Charts {
		for _, pod := range chart.Pods {
			total += pod.RestartCount
		}
	}
	return total
}

// containerStateDigest builds a deterministic, order-independent string from
// all container states so that state/reason/exit-code transitions trigger
// broadcasts even when phase, ready count, and restart count remain unchanged.
// Entries are sorted by pod name + container name for stability.
func containerStateDigest(ns *NamespaceStatus) string {
	var entries []string
	for _, chart := range ns.Charts {
		for _, pod := range chart.Pods {
			for _, cs := range pod.ContainerStates {
				exitCode := int32(0)
				if cs.ExitCode != nil {
					exitCode = *cs.ExitCode
				}
				entries = append(entries, fmt.Sprintf("%s/%s:%s:%s:%d:%d",
					pod.Name, cs.Name, cs.State, cs.Reason, exitCode, cs.RestartCount))
			}
		}
	}
	sort.Strings(entries)
	return strings.Join(entries, ";")
}

// countReadyReplicas sums ready replicas across all deployments.
func countReadyReplicas(ns *NamespaceStatus) int32 {
	var total int32
	for _, chart := range ns.Charts {
		for _, d := range chart.Deployments {
			total += d.ReadyReplicas
		}
	}
	return total
}

// handleStatusTransition updates the instance status in the repository when
// the Kubernetes namespace status degrades. It returns false when it skipped
// an error because a deploy runs or blocking post-deploy hooks run (the caller
// then does not store the status), else true. The writes run with ctx, the
// context of the poll.
func (w *Watcher) handleStatusTransition(ctx context.Context, inst *models.StackInstance, nsStatus *NamespaceStatus) bool {
	switch nsStatus.Status {
	case StatusError:
		if inst.Status == models.StackStatusDeploying {
			// The deploy owns the status until it ends, and it sets the final
			// status. Pods of an earlier deploy can be in error meanwhile. An
			// error status here would end the deploy: a running pre-deploy
			// hook is cancelled when the status changes (#623).
			slog.Debug("Instance namespace in error during a deploy, status kept",
				"instance_id", inst.ID,
				"namespace", inst.Namespace,
			)
			return false
		}
		if blockingPostDeployRuns(inst, w.clock()) {
			// Blocking post-deploy hooks work on the namespace (for example
			// a database restore); pods can fail meanwhile. The deploy ends
			// the wait and sets the final status.
			slog.Info("Instance namespace in error during blocking post-deploy hooks, status kept",
				"instance_id", inst.ID,
				"namespace", inst.Namespace,
			)
			return false
		}
		if inst.Status != models.StackStatusError {
			const msg = "namespace resources in error state"
			if marker, ok := w.instanceRepo.(models.InstanceErrorMarker); ok {
				// The status read at the start of the poll can be old: a deploy
				// can have started since. Write only when the status allows it.
				changed, err := marker.MarkNamespaceError(ctx, inst.ID, msg, w.clock())
				if err != nil {
					slog.Error("Failed to update instance status",
						"instance_id", inst.ID,
						"error", err,
					)
					return true
				}
				if !changed {
					// Another operation owns the status now. A later poll checks again.
					return false
				}
				inst.Status = models.StackStatusError
				inst.ErrorMessage = msg
				return true
			}
			inst.Status = models.StackStatusError
			inst.ErrorMessage = msg
			if err := w.instanceRepo.UpdateColumns(ctx, inst, "status", "error_message"); err != nil {
				slog.Error("Failed to update instance status",
					"instance_id", inst.ID,
					"error", err,
				)
			}
		}
	case StatusDegraded:
		slog.Warn("Instance namespace degraded",
			"instance_id", inst.ID,
			"namespace", inst.Namespace,
		)
		// Degraded is logged but does not change the instance status in the
		// repository — only full errors trigger a status transition.
	}
	return true
}

// blockingPostDeployRuns reports whether blocking post-deploy hooks of inst
// run at now: the instance is stabilizing and its PostDeployHookUntil marker
// is in the future. An expired marker (for example after a crash of the
// deploying replica) does not count.
func blockingPostDeployRuns(inst *models.StackInstance, now time.Time) bool {
	return inst.Status == models.StackStatusStabilizing &&
		inst.PostDeployHookUntil != nil && now.Before(*inst.PostDeployHookUntil)
}

// clock returns the current time; tests replace w.now.
func (w *Watcher) clock() time.Time {
	if w.now != nil {
		return w.now()
	}
	return time.Now()
}
