package deployer

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"backend/internal/ctxutil"
	"backend/internal/database"
	"backend/internal/hooks"
	"backend/internal/k8s"
	"backend/internal/models"
	"backend/internal/notifier"
	"backend/internal/websocket"

	"github.com/google/uuid"
	"go.opentelemetry.io/otel/attribute"
)

// maxInstanceErrorLen is the maximum length of error messages stored on
// StackInstance records. These appear in list views, so they must be short.
const maxInstanceErrorLen = 256

// maxLogErrorLen is the maximum length of error messages stored on
// DeploymentLog records. Logs are viewed individually, so they can be longer.
const maxLogErrorLen = 1024

// maxOutputLen is the maximum length of the aggregated Helm output stored in
// DeploymentLog.Output. Large Helm output is truncated to keep DB rows manageable.
const maxOutputLen = 64 * 1024

// ClusterResolver resolves per-cluster Helm and K8s clients.
// cluster.Registry implements this interface.
type ClusterResolver interface {
	ResolveClusterID(clusterID string) (string, error)
	GetHelmExecutor(clusterID string) (HelmExecutor, error)
	GetK8sClient(clusterID string) (*k8s.Client, error)
	GetRegistryConfig(clusterID string) (*models.RegistryConfig, error)
}

// LifecycleNotifier creates in-app notifications for stack lifecycle events.
// notifier.Notifier implements it.
type LifecycleNotifier interface {
	// NotifyInstance notifies the owner and the followers of the instance
	// and dispatches the event to the matching channels.
	NotifyInstance(ctx context.Context, target models.NotificationTarget, notifType, title, message string, opts ...notifier.InstanceOption) error
	// FollowerIDs returns the followers of the instance. Read them before
	// an instance delete (the delete removes the follower rows).
	FollowerIDs(ctx context.Context, instanceID string) []string
}

// Manager orchestrates asynchronous deployments with concurrency control.
type Manager struct {
	registry          ClusterResolver
	instanceRepo      models.StackInstanceRepository
	logRepo           models.DeploymentLogRepository
	hub               websocket.BroadcastSender
	txRunner          database.TxRunner
	quotaRepo         models.ResourceQuotaRepository
	quotaOverrideRepo models.InstanceQuotaOverrideRepository
	semaphore         chan struct{}
	shutdownCtx       context.Context
	shutdownCancel    context.CancelFunc
	wg                sync.WaitGroup
	shuttingDown      atomic.Bool
	// replicaID is the process identity stored on each deploy log (see
	// ManagerConfig.ReplicaID).
	replicaID string
	// heartbeats is ManagerConfig.Heartbeats (may be nil).
	heartbeats models.ReplicaHeartbeatRepository
	// Wildcard TLS secret replication (local dev). When wildcardTLSSourceSecret
	// is empty, replication is disabled.
	wildcardTLSSourceNS     string
	wildcardTLSSourceSecret string
	wildcardTLSTargetSecret string

	// Cross-namespace RoleBindings: bind a centrally-deployed ServiceAccount
	// (e.g. a refresh-db service in its own namespace) to a ClusterRole inside
	// each stack namespace via a per-namespace RoleBinding. Empty list disables.
	namespaceRoleBindings []NamespaceRoleBindingSpec

	stabilizeTimeout      time.Duration
	stabilizePollInterval time.Duration
	// podEventPollInterval is how often a deploy or rollback reads the
	// Warning events and pod states of its namespace (see podEventWatch).
	podEventPollInterval time.Duration

	// hooks dispatches lifecycle events to user-configured webhooks.
	// nil disables all hook dispatch.
	hooks *hooks.Dispatcher

	// notifier creates in-app notifications for stack lifecycle events.
	// nil disables notification creation.
	notifier LifecycleNotifier

	// logActions maps a running deployment log ID to its action (deploy,
	// stop, clean, rollback) for the deployment.status WebSocket payload.
	// Entries are removed with the final status broadcast.
	logActions sync.Map

	// logTriggers maps a running deployment log ID to the hooks.Trigger of
	// its operation (user, cleanup policy, TTL). fireDeployHook adds it to
	// the envelope. The operation goroutine removes the entry at its end.
	logTriggers sync.Map

	// liveOut holds the streamed lines of the running operations of this
	// replica; a flusher writes them to deployment_logs.output (see
	// live_output.go). liveOutputInterval overrides liveOutputFlushInterval
	// (tests).
	liveOut            liveOutputs
	liveOutputInterval time.Duration
}

// NamespaceRoleBindingSpec describes a RoleBinding that should be applied to
// every stack namespace, binding a (presumably out-of-namespace) ServiceAccount
// to an existing ClusterRole. The standard pattern for letting a centrally
// deployed add-on (refresh-db, a backup operator, etc.) do work inside stack
// namespaces with least-privilege RBAC instead of a cluster-wide binding.
type NamespaceRoleBindingSpec struct {
	// ClusterRoleName is the name of the (cluster-scoped) ClusterRole that
	// already exists on the cluster. Must be pre-applied — this manager does
	// not create ClusterRoles.
	ClusterRoleName string `json:"clusterRole"`
	// ServiceAccountName + ServiceAccountNamespace identify the subject to
	// bind. Cross-namespace ServiceAccount subjects are the standard
	// mechanism for centrally-deployed add-ons.
	ServiceAccountName      string `json:"serviceAccountName"`
	ServiceAccountNamespace string `json:"serviceAccountNamespace"`
	// RoleBindingName is the RoleBinding's metadata.name in the stack
	// namespace. Optional — defaults to ClusterRoleName when empty.
	RoleBindingName string `json:"roleBindingName,omitempty"`
}

// ManagerConfig holds the dependencies for creating a Manager.
type ManagerConfig struct {
	Registry          ClusterResolver
	InstanceRepo      models.StackInstanceRepository
	DeployLogRepo     models.DeploymentLogRepository
	Hub               websocket.BroadcastSender
	TxRunner          database.TxRunner // when set, wraps instance+log updates in a transaction; when nil, calls repos sequentially
	MaxConcurrent     int
	QuotaRepo         models.ResourceQuotaRepository         // optional: apply quotas on deploy
	QuotaOverrideRepo models.InstanceQuotaOverrideRepository // optional: per-instance quota overrides
	// Optional wildcard TLS secret replication. When WildcardTLSSourceSecret is
	// empty, the feature is disabled. When set, the secret named by it in
	// WildcardTLSSourceNamespace is copied into each stack namespace before any
	// charts install, so ingresses can reference the shared TLS secret.
	WildcardTLSSourceNamespace string
	WildcardTLSSourceSecret    string
	WildcardTLSTargetSecret    string // optional — defaults to WildcardTLSSourceSecret

	// NamespaceRoleBindings, if non-empty, applies a RoleBinding to each
	// stack namespace at pre-install time. See NamespaceRoleBindingSpec.
	NamespaceRoleBindings []NamespaceRoleBindingSpec

	// Hooks dispatches lifecycle events (pre-deploy, post-deploy, deploy-finalized)
	// to configured outbound webhooks. Optional — nil disables all hook dispatch.
	// Stack-manager-specific operations like database refreshes are implemented
	// as out-of-process action subscribers (see internal/api/routes for the
	// /actions/{name} router); the core no longer ships any such operations itself.
	Hooks *hooks.Dispatcher

	// Notifier creates in-app notifications for lifecycle events.
	// Optional — nil disables notification creation from the deployer.
	Notifier LifecycleNotifier

	// StabilizeTimeout is how long to wait for pods to become ready after
	// all Helm charts succeed. 0 disables readiness gating.
	StabilizeTimeout time.Duration

	// StabilizePollInterval controls how frequently pod readiness is checked
	// during the stabilization window. Defaults to 5s if zero.
	StabilizePollInterval time.Duration

	// PodEventPollInterval controls how often a deploy or rollback reads the
	// Warning events and pod states of its namespace and writes new pod
	// problems to the deploy log. Defaults to 10s if zero.
	PodEventPollInterval time.Duration

	// ReplicaID is the process identity of this process (replica.ProcessID).
	// Each deploy log stores it, so the leader can end the operation when
	// this process stops without a clean shutdown (InterruptRecovery).
	// Empty: logs get no replica ID and the recovery skips them.
	ReplicaID string
	// Heartbeats is optional. A stop that waits for a running deploy of
	// another replica stops waiting when that replica has no heartbeat
	// within replica.StaleAfter (waitForEarlierOperations). Nil: the wait
	// ends only at the deadline of the deploy log.
	Heartbeats models.ReplicaHeartbeatRepository
}

// DeployRequest contains everything needed to deploy a stack instance.
type DeployRequest struct {
	Instance           *models.StackInstance
	Definition         *models.StackDefinition
	Charts             []ChartDeployInfo
	LastDeployedValues string // JSON-serialized merged values for deploy preview
	// ImageDigests holds the digests that the imageDigest values template
	// function rendered ("repository:tag" -> digest); stored on the deploy
	// log, the fallback of a later failed lookup (#811). nil: none.
	ImageDigests map[string]string
	// UserID is the user who started the deploy; stored on the deploy log.
	UserID string
}

// ChartDeployInfo holds chart configuration and pre-generated merged values.
type ChartDeployInfo struct {
	ChartConfig models.ChartConfig
	ValuesYAML  []byte
	Branch      string // effective branch (override or instance default)
}

// NewManager creates a new deployment Manager with the given configuration.
func NewManager(cfg ManagerConfig) *Manager {
	maxConcurrent := cfg.MaxConcurrent
	if maxConcurrent <= 0 {
		maxConcurrent = 3
	}

	ctx, cancel := context.WithCancel(context.Background())

	wildcardTarget := cfg.WildcardTLSTargetSecret
	if wildcardTarget == "" {
		wildcardTarget = cfg.WildcardTLSSourceSecret
	}

	stabilizePoll := cfg.StabilizePollInterval
	if stabilizePoll <= 0 {
		// A ticker needs a positive interval. Every hooked deploy starts one.
		stabilizePoll = 5 * time.Second
	}

	slog.Info("deploy manager init",
		"wildcard_tls_source_ns", cfg.WildcardTLSSourceNamespace,
		"wildcard_tls_source_secret", cfg.WildcardTLSSourceSecret,
		"wildcard_tls_target_secret", wildcardTarget,
		"namespace_role_bindings", len(cfg.NamespaceRoleBindings),
		"stabilize_timeout", cfg.StabilizeTimeout,
	)

	return &Manager{
		registry:                cfg.Registry,
		instanceRepo:            cfg.InstanceRepo,
		logRepo:                 cfg.DeployLogRepo,
		hub:                     cfg.Hub,
		txRunner:                cfg.TxRunner,
		quotaRepo:               cfg.QuotaRepo,
		quotaOverrideRepo:       cfg.QuotaOverrideRepo,
		replicaID:               cfg.ReplicaID,
		heartbeats:              cfg.Heartbeats,
		semaphore:               make(chan struct{}, maxConcurrent),
		shutdownCtx:             ctx,
		shutdownCancel:          cancel,
		wildcardTLSSourceNS:     cfg.WildcardTLSSourceNamespace,
		wildcardTLSSourceSecret: cfg.WildcardTLSSourceSecret,
		wildcardTLSTargetSecret: wildcardTarget,
		namespaceRoleBindings:   cfg.NamespaceRoleBindings,

		stabilizeTimeout:      cfg.StabilizeTimeout,
		stabilizePollInterval: stabilizePoll,
		podEventPollInterval:  cfg.PodEventPollInterval,

		hooks:    cfg.Hooks,
		notifier: cfg.Notifier,
	}
}

// namespacePhaseTimeout bounds the namespace phase check of Deploy: callers
// pass a detached context (writeCtx, a job context).
const namespacePhaseTimeout = 15 * time.Second

// finalWriteTimeout bounds the final reads and writes of one deploy, stop,
// clean or rollback (finalWriteCtx).
const finalWriteTimeout = 30 * time.Second

// finalWriteCtx is the context of the final reads and writes. Shutdown
// cancels m.shutdownCtx before it waits for the operations (#656).
func (m *Manager) finalWriteCtx() (context.Context, context.CancelFunc) {
	return ctxutil.Detach(m.shutdownCtx, finalWriteTimeout)
}

// clearDeleteAfterClean clears the persisted delete mark of the instance
// (stack_instances.delete_after_clean) when the repository supports it.
func (m *Manager) clearDeleteAfterClean(ctx context.Context, instanceID string) {
	if marker, ok := m.instanceRepo.(models.CleanStartMarker); ok {
		if err := marker.ClearDeleteAfterClean(ctx, instanceID); err != nil {
			slog.Warn("failed to clear delete_after_clean", "instance_id", instanceID, "error", err)
		}
	}
}

// hookOpts carries optional data for fireDeployHook. Only pre-deploy hooks
// typically need charts, metadata, and progress streaming; other call sites
// pass a zero value.
type hookOpts struct {
	Charts     []hooks.ChartRef
	Metadata   map[string]string
	OnProgress func(string)
	// Trigger overrides the trigger of the deployment log (for events
	// without a deployment log, for example a policy delete).
	Trigger *hooks.Trigger
}

// rememberTrigger stores the trigger of the operation of logID: the trigger
// in ctx (hooks.WithTrigger), else a user trigger.
func (m *Manager) rememberTrigger(ctx context.Context, logID string) {
	t, ok := hooks.TriggerFromContext(ctx)
	if !ok || t.Type == "" {
		t = hooks.Trigger{Type: hooks.TriggerUser}
	}
	m.logTriggers.Store(logID, t)
}

// triggerFor returns the trigger of the operation of logID, or nil.
func (m *Manager) triggerFor(logID string) *hooks.Trigger {
	if logID == "" {
		return nil
	}
	v, ok := m.logTriggers.Load(logID)
	if !ok {
		return nil
	}
	t := v.(hooks.Trigger)
	return &t
}

// triggerOpt is the notifier option with the trigger of the operation of
// logID (none when it is unknown). m.notifyInstance uses m.shutdownCtx, which
// has no trigger, so each finalize passes it. Call it before the deferred
// logTriggers.Delete of the operation goroutine runs.
func (m *Manager) triggerOpt(logID string) notifier.InstanceOption {
	return notifier.WithTrigger(m.triggerFor(logID))
}

// cleanupPolicyTrigger returns the trigger of the operation of logID when a
// cleanup policy started it, else nil.
func (m *Manager) cleanupPolicyTrigger(logID string) *hooks.Trigger {
	t := m.triggerFor(logID)
	if t == nil || t.Type != hooks.TriggerCleanupPolicy {
		return nil
	}
	return t
}

// policyActionMessage is the notification text of a stop or clean that a
// cleanup policy started: "Stack <name> has been <done> by cleanup policy
// "<policy>"".
func policyActionMessage(instanceName, done string, policy *hooks.Trigger) string {
	if policy.Name == "" {
		return fmt.Sprintf("Stack %s has been %s by a cleanup policy", instanceName, done)
	}
	return fmt.Sprintf("Stack %s has been %s by cleanup policy %q", instanceName, done, policy.Name)
}

// fireDeployHook dispatches event to configured hook subscribers using a
// snapshot of instance state. Returns nil immediately when no dispatcher is
// configured. The instance pointer must not be nil.
//
// Hook dispatch is synchronous: a subscriber with FailurePolicyFail can abort
// pre-* events. Post-* events should use FailurePolicyIgnore (the default) so
// a slow subscriber cannot stall the deploy goroutine indefinitely; per-call
// timeout bounds the worst case.
func (m *Manager) fireDeployHook(ctx context.Context, event string, instance *models.StackInstance, deploymentID string, deployStartedAt time.Time, opts hookOpts) error {
	if m.hooks == nil || instance == nil {
		return nil
	}
	env := m.hookEnvelope(instance, deploymentID, deployStartedAt, opts)
	if opts.OnProgress != nil {
		return m.hooks.FireWithProgress(ctx, event, env, opts.OnProgress)
	}
	return m.hooks.Fire(ctx, event, env)
}

// HookInstanceRef is the instance of a hook envelope or an action request:
// a snapshot of instance. The deploy manager and the instance handlers both
// use it, so their envelopes carry the same fields.
func HookInstanceRef(instance *models.StackInstance) *hooks.InstanceRef {
	return &hooks.InstanceRef{
		ID:                instance.ID,
		Name:              instance.Name,
		Namespace:         instance.Namespace,
		OwnerID:           instance.OwnerID,
		StackDefinitionID: instance.StackDefinitionID,
		Branch:            instance.Branch,
		ClusterID:         instance.ClusterID,
		Status:            instance.Status,
	}
}

// hookEnvelope builds the envelope of a deploy manager event from a snapshot
// of instance. The trigger is opts.Trigger, else the trigger of the
// operation of deploymentID.
func (m *Manager) hookEnvelope(instance *models.StackInstance, deploymentID string, deployStartedAt time.Time, opts hookOpts) hooks.EventEnvelope {
	env := hooks.EventEnvelope{
		InstanceRef: HookInstanceRef(instance),
		Charts:      opts.Charts,
		Metadata:    opts.Metadata,
		Trigger:     opts.Trigger,
	}
	if env.Trigger == nil {
		env.Trigger = m.triggerFor(deploymentID)
	}
	if deploymentID != "" {
		startedAt := deployStartedAt
		if startedAt.IsZero() {
			startedAt = time.Now().UTC()
		}
		env.Deployment = &hooks.DeploymentRef{ID: deploymentID, StartedAt: startedAt.UTC()}
	}
	return env
}

// wrapStreaming checks if helm implements StreamingHelmExecutor and, if so,
// returns a wrapped executor that broadcasts each output line via WebSocket.
// The returned bool indicates whether streaming is active (used to gate
// per-chart broadcastLog calls that would duplicate streaming output).
func (m *Manager) wrapStreaming(helm HelmExecutor, instanceID, logID string) (HelmExecutor, bool) {
	if streamer, ok := helm.(StreamingHelmExecutor); ok {
		slog.Info("streaming enabled for helm operations", "instance_id", instanceID, "log_id", logID)
		return streamer.WithLineHandler(func(line string) {
			m.broadcastLog(instanceID, logID, line)
		}), true
	}
	return helm, false
}

// Shutdown cancels the context used by background deploy/stop goroutines,
// signalling them to abort at the next cancellation check point.
func (m *Manager) Shutdown() {
	m.shuttingDown.Store(true)
	m.shutdownCancel()
	m.wg.Wait()
}

// Deploy starts an async deployment. Returns the deployment log ID immediately.
// The actual deployment runs in a background goroutine with concurrency limiting.
//
// The ctx parameter is used for early cancellation: if the caller context is
// already done before work begins, Deploy returns an error immediately. The
// background goroutine uses m.shutdownCtx instead, because it outlives the
// caller.
func (m *Manager) Deploy(ctx context.Context, req DeployRequest) (string, error) {
	// Short-circuit if the caller context is already cancelled.
	if err := ctx.Err(); err != nil {
		return "", fmt.Errorf("request cancelled: %w", err)
	}

	// Reject new work if shutting down.
	if m.shuttingDown.Load() {
		return "", fmt.Errorf("server is shutting down")
	}

	// Resolve cluster clients before starting the async goroutine so that
	// lookup errors are returned synchronously to the caller.
	if m.registry == nil {
		return "", fmt.Errorf("cluster registry is not configured")
	}
	clusterID, err := m.registry.ResolveClusterID(req.Instance.ClusterID)
	if err != nil {
		return "", fmt.Errorf("resolving cluster: %w", err)
	}
	helmExec, err := m.registry.GetHelmExecutor(clusterID)
	if err != nil {
		return "", fmt.Errorf("getting cluster clients: %w", err)
	}
	if helmExec == nil {
		return "", fmt.Errorf("getting cluster clients: helm executor is nil")
	}
	// Resolve per-cluster registry config for automatic pull secret provisioning.
	// nil means no registry is configured for this cluster.
	regCfg, err := m.registry.GetRegistryConfig(clusterID)
	if err != nil {
		slog.Warn("failed to get registry config, skipping pull secret provisioning",
			"cluster_id", clusterID, "error", err)
	}

	// Always resolve the k8s client: needed for namespace-terminating check
	// (#182), readiness gating (#186), wildcard TLS, and pull secrets.
	k8sClient, err := m.registry.GetK8sClient(clusterID)
	if err != nil {
		return "", fmt.Errorf("getting cluster k8s client: %w", err)
	}

	// Reject deploy when the target namespace is still terminating (#182).
	if k8sClient != nil {
		phaseCtx, phaseCancel := context.WithTimeout(ctx, namespacePhaseTimeout)
		phase, phaseErr := k8sClient.GetNamespacePhase(phaseCtx, req.Instance.Namespace)
		phaseCancel()
		if phaseErr != nil {
			return "", fmt.Errorf("checking namespace phase: %w", phaseErr)
		}
		if phase == "Terminating" {
			return "", &NamespaceTerminatingError{Namespace: req.Instance.Namespace}
		}
	}

	logID := uuid.New().String()
	now := time.Now().UTC()

	// Create deployment log and set status to deploying BEFORE firing the
	// pre-deploy hook, so that long-running hooks (e.g. CI trigger gates)
	// can stream progress lines into the deployment log via broadcastLog.
	deployLog := &models.DeploymentLog{
		ID:              logID,
		StackInstanceID: req.Instance.ID,
		Action:          models.DeployActionDeploy,
		Status:          models.DeployLogRunning,
		ReplicaID:       m.replicaID,
		DeadlineAt:      m.operationDeadline(now, models.DeployActionDeploy, helmExec, len(req.Charts)),
		StartedAt:       now,
		ChartVersions:   chartVersionsJSON(req.Charts),
		ImageDigests:    models.EncodeImageDigests(req.ImageDigests),
		Branch:          req.Instance.Branch,
		UserID:          req.UserID,
	}
	m.logActions.Store(logID, deployLog.Action)
	req.Instance.Status = models.StackStatusDeploying
	req.Instance.ErrorMessage = ""
	// A deploy ends the stopped period (cleanup condition stopped_days) and
	// the cleaned period (cleanup condition cleaned_days).
	req.Instance.StoppedAt = nil
	req.Instance.CleanedAt = nil
	// A marker of an earlier deploy (for example after a crash) must not
	// hide errors from the k8s status watcher.
	req.Instance.PostDeployHookUntil = nil

	if m.txRunner != nil {
		if err := m.txRunner.RunInTx(ctx, func(repos database.TxRepos) error {
			if err := repos.DeploymentLog.Create(ctx, deployLog); err != nil {
				return fmt.Errorf("creating deployment log: %w", err)
			}
			if err := repos.StackInstance.UpdateColumns(ctx, req.Instance, models.InstanceLifecycleColumns...); err != nil {
				return fmt.Errorf("updating instance status: %w", err)
			}
			return nil
		}); err != nil {
			return "", err
		}
	} else {
		if err := m.logRepo.Create(ctx, deployLog); err != nil {
			return "", fmt.Errorf("creating deployment log: %w", err)
		}
		if err := m.instanceRepo.UpdateColumns(ctx, req.Instance, models.InstanceLifecycleColumns...); err != nil {
			return "", fmt.Errorf("updating instance status: %w", err)
		}
	}

	// Broadcast initial deploying status so the UI shows the LIVE indicator.
	m.broadcastStatus(req.Instance.ID, models.StackStatusDeploying, logID)

	// Build ChartRef list for the hook payload so subscribers (e.g. CI trigger
	// gates) know which charts are being deployed and can check/trigger builds.
	chartRefs := chartRefsFor(req.Charts, req.Instance.Branch, nil)
	hookMeta := map[string]string{}
	if regCfg != nil {
		hookMeta["registry_url"] = regCfg.URL
	}

	// Sort charts by deploy order.
	charts := make([]ChartDeployInfo, len(req.Charts))
	copy(charts, req.Charts)
	sort.Slice(charts, func(i, j int) bool {
		return charts[i].ChartConfig.DeployOrder < charts[j].ChartConfig.DeployOrder
	})

	// Launch async deployment. The pre-deploy hook fires inside the goroutine
	// (using shutdownCtx, not the HTTP request context) so long-running hooks
	// (e.g. CI trigger gates that wait minutes for builds) don't block the API
	// response or get cancelled when the HTTP client disconnects.
	preDeployOpts := hookOpts{
		Charts:   chartRefs,
		Metadata: hookMeta,
		OnProgress: func(line string) {
			m.broadcastLog(req.Instance.ID, logID, line)
		},
	}
	m.rememberTrigger(ctx, logID)
	m.wg.Add(1)
	// #nosec G118 -- the deploy must outlive the HTTP request: the goroutine uses
	// m.shutdownCtx with its own time budget, and Shutdown waits for it (m.wg).
	go m.executeDeploy(helmExec, k8sClient, regCfg, req.Instance, deployLog, charts, req.LastDeployedValues, preDeployOpts)

	return logID, nil
}

// NamespaceTerminatingError is the error of Deploy when the namespace of the
// instance is still being deleted (an earlier clean or delete has not
// finished, #182). No deploy log is written. The text is user-safe: the API
// returns it with 409.
type NamespaceTerminatingError struct{ Namespace string }

func (e *NamespaceTerminatingError) Error() string {
	return fmt.Sprintf("namespace %q is still terminating; wait for it to be fully removed, then retry", e.Namespace)
}

// ErrDeployCancelled is wrapped by the error of a deploy whose instance
// another operation (a stop, clean, delete or new deploy) took. The text
// names the status of that operation and the phase; it is user-safe, so the
// log error message keeps it (sanitizeDeployError).
var ErrDeployCancelled = errors.New("deploy cancelled")

// cancelDeployAfterPreHook ends a deploy whose instance another operation
// (a stop, clean, delete or new deploy) took during the pre-deploy hook.
// current is the instance status of the other operation. No chart is
// installed. finalizeDeploy only closes the log and keeps that status.
func (m *Manager) cancelDeployAfterPreHook(instanceID string, deployLog *models.DeploymentLog, hookOutput, current, lastDeployedValues string) {
	cancelErr := fmt.Errorf("%w: another operation changed the instance (status %s) during the pre-deploy hook", ErrDeployCancelled, current)
	m.broadcastLog(instanceID, deployLog.ID, "WARNING: "+cancelErr.Error())
	slog.Warn("deploy cancelled during pre-deploy hook: instance changed",
		"instance_id", instanceID, "log_id", deployLog.ID, "status", current)
	m.finalizeDeploy(instanceID, deployLog, hookOutput+"WARNING: "+cancelErr.Error()+"\n", cancelErr, false, lastDeployedValues, "")
}

// executeDeploy runs the helm install for each chart sequentially within
// a concurrency-limited goroutine. k8sClient may be nil when the cluster has
// no k8s client configured; callers guard usage accordingly. regCfg is nil
// when the cluster has no container registry configured.
//
// The pre-deploy hook fires here (not in Deploy) so that long-running hooks
// (e.g. CI trigger gates waiting minutes for builds) use shutdownCtx instead
// of the HTTP request context, and don't block the API response.
func (m *Manager) executeDeploy(helm HelmExecutor, k8sClient *k8s.Client, regCfg *models.RegistryConfig, instance *models.StackInstance, deployLog *models.DeploymentLog, charts []ChartDeployInfo, lastDeployedValues string, preDeployOpts hookOpts) {
	defer m.wg.Done()
	defer m.logTriggers.Delete(deployLog.ID)

	instanceID := instance.ID
	namespace := instance.Namespace

	// Check the effective namespace quota (cluster quota + instance override)
	// first: before the pre-deploy hook (a CI gate can wait for minutes) and
	// before any Helm call. An invalid quota would otherwise fail later with a
	// Kubernetes API error; fail the deploy now with a clear message. Other
	// lookup errors are not fatal here; applyNamespaceQuotas reports them.
	if m.quotaRepo != nil {
		qctx, qcancel := context.WithTimeout(m.shutdownCtx, 30*time.Second)
		_, _, _, quotaErr := m.effectiveNamespaceQuota(qctx, instanceID)
		qcancel()
		if errors.Is(quotaErr, ErrInvalidQuota) {
			m.broadcastLog(instanceID, deployLog.ID, "ERROR: "+quotaErr.Error())
			slog.Warn("deployment rejected: invalid resource quota", "instance_id", instanceID, "error", quotaErr)
			m.finalizeDeploy(instanceID, deployLog, "ERROR: "+quotaErr.Error()+"\n", quotaErr, false, lastDeployedValues, "")
			return
		}
	}

	// Fire pre-deploy hook BEFORE acquiring the semaphore so a long-running
	// hook (e.g. CI trigger gate) doesn't hold a concurrency slot. Progress
	// lines go to the WebSocket log (OnProgress of Deploy) and into the
	// deployment log output, the same as for pre-rollback.
	progress := newHookProgress(maxHookProgressLen)
	if broadcast := preDeployOpts.OnProgress; broadcast != nil {
		preDeployOpts.OnProgress = func(line string) {
			broadcast(line)
			progress.add(line)
		}
	}
	preHook := m.firePreHook(hooks.EventPreDeploy, instance, deployLog, preDeployOpts)
	hookErr := preHook.err
	hookOutput := progress.String()
	if preHook.lost {
		// A stop took the instance during the hook, and the watcher
		// cancelled the hook call. The hook error is the result of that
		// cancel, not a denial. Close the log and keep the status of the
		// other operation.
		m.cancelDeployAfterPreHook(instanceID, deployLog, hookOutput, preHook.status, lastDeployedValues)
		return
	}
	if hookErr != nil {
		deployErr := fmt.Errorf("pre-deploy hook: %w", hookErr)
		// The user-safe reason: the hook name and the subscriber's deny
		// message, or a generic text for a transport error (never the
		// subscriber URL). It goes into the log output, so the log viewer
		// and "stackctl stack logs" show it; finalizeDeploy puts the same
		// text into error_message of the log and the instance.
		reason := hooks.UserMessage(hookErr, hooks.EventPreDeploy, "deployment")
		slog.Error("pre-deploy hook denied deployment",
			"instance_id", instanceID, "log_id", deployLog.ID, "error", hookErr)
		m.broadcastLog(instanceID, deployLog.ID, "ERROR: "+reason)
		m.finalizeDeploy(instanceID, deployLog, hookOutput+"ERROR: "+reason+"\n", deployErr, false, lastDeployedValues, "")
		return
	}

	// A pre-deploy hook (for example a CI gate that waits for image builds)
	// can run for many minutes. If another operation started meanwhile (a
	// newer deployment log exists) or the status changed, do not install the
	// charts. finalizeDeploy keeps the new status and only closes the log.
	// The watcher of firePreHook sees most changes. This check covers a hook
	// that answers before the next watcher poll.
	if owned, current := m.ownsAfterPreHook(instanceID, deployLog.ID); !owned {
		m.cancelDeployAfterPreHook(instanceID, deployLog, hookOutput, current, lastDeployedValues)
		return
	}

	// Acquire semaphore. Blocking post-deploy subscribers run after
	// releaseSlot, so a long subscriber does not hold a concurrency slot.
	m.semaphore <- struct{}{}
	releaseSlot := sync.OnceFunc(func() { <-m.semaphore })
	defer releaseSlot()
	if !m.extendDeadline(deployLog, helm, len(charts)) {
		return
	}

	// Start a root span for the background deployment (the HTTP request context
	// is long gone by the time this goroutine runs).
	_, _, finishSpan := startDeploySpan(context.Background(), "deployer.deploy", //nolint:gosec // G118: intentional — Helm operations must outlive HTTP request; shutdown coordinated via sync.WaitGroup
		attribute.String("instance.id", instanceID),
		attribute.String("namespace", namespace),
		attribute.String("log.id", deployLog.ID),
	)

	allOutput := hookOutput
	var deployErr error
	defer func() { finishSpan(deployErr) }()

	helm, streaming := m.wrapStreaming(helm, instanceID, deployLog.ID)

	// Create a temp directory for values files.
	tmpDir, err := os.MkdirTemp("", "deploy-"+instanceID+"-")
	if err != nil {
		deployErr = fmt.Errorf("creating temp directory: %w", err)
		slog.Error("deployment failed", "instance_id", instanceID, "error", deployErr)
		m.finalizeDeploy(instanceID, deployLog, allOutput, deployErr, false, lastDeployedValues, "")
		return
	}
	defer os.RemoveAll(tmpDir)

	// Use a bounded context derived from the shutdown context so that
	// operations are cancelled both on timeout and on server shutdown.
	// The helm timeout applies to one chart, so the whole deploy gets one
	// timeout per chart (see deployBudget); each chart gets its own deadline
	// in the loop below.
	var timeout time.Duration
	if helm != nil {
		timeout = helm.Timeout()
	} else {
		timeout = 5 * time.Minute
	}
	ctx, cancel := context.WithTimeout(m.shutdownCtx, deployBudget(timeout, len(charts)))
	defer cancel()

	// Ensure the target namespace exists, with the label
	// managed-by=k8s-stack-manager, the instance-name label and the
	// NAMESPACE_LABELS labels (set on the k8s client by the cluster
	// registry), before any chart installs and before any
	// pre-install resource provisioning (wildcard TLS, pull secrets,
	// RoleBindings). Always called: without it `helm --create-namespace`
	// creates the namespace without the label, and tools that select stack
	// namespaces by the label (for example an External Secrets
	// ClusterExternalSecret) never see it.
	nsReady := false
	if k8sClient != nil {
		if err := k8sClient.EnsureNamespace(ctx, namespace, instance.Name); err != nil {
			slog.Warn("failed to ensure namespace for pre-install resources",
				"instance_id", instanceID, "namespace", namespace, "error", err,
			)
		} else {
			nsReady = true
		}
	}

	// Apply the namespace ResourceQuota and LimitRange (cluster quota merged
	// with the instance override) right after the namespace exists and
	// before the first Helm install. Then every pod of the deploy, also a pod
	// that a chart creates later (a scaled ReplicaSet, a restore job), meets
	// the quota at once: a rejected pod shows in the deploy log (pod events)
	// and the deploy ends partial or error with the quota message, not
	// running with 0 pods. A redeploy applies the current quota the same
	// way. When the namespace is not ready here (no k8s client, or the
	// namespace check failed), Helm creates it and the quota is applied
	// after the installs, as before.
	quotaPending := m.quotaRepo != nil
	if quotaPending && nsReady {
		// A failed apply stays pending: the fallback after the installs
		// tries once more.
		warning := m.applyQuotasForDeploy(ctx, instanceID, namespace)
		allOutput += warning
		quotaPending = warning != ""
	}

	// Replicate the wildcard TLS secret into the target namespace before any
	// chart installs, so ingresses with tlsSecretName can reference it from
	// the first reconcile. Non-fatal: log and continue on error (the ingress
	// will still route plaintext; only TLS termination breaks).
	switch {
	case m.wildcardTLSSourceSecret != "" && m.wildcardTLSSourceNS == "":
		slog.Warn("wildcard TLS source secret configured without source namespace — skipping replication",
			"instance_id", instanceID,
			"source_secret", m.wildcardTLSSourceSecret,
		)
	case m.wildcardTLSSourceSecret != "" && nsReady:
		if wildcardErr := k8sClient.CopySecret(ctx,
			m.wildcardTLSSourceNS, m.wildcardTLSSourceSecret,
			namespace, m.wildcardTLSTargetSecret,
		); wildcardErr != nil {
			slog.Warn("failed to replicate wildcard TLS secret",
				"instance_id", instanceID,
				"namespace", namespace,
				"error", wildcardErr,
			)
			allOutput += fmt.Sprintf("WARNING: failed to replicate wildcard TLS secret: %s\n", wildcardErr.Error())
		}
	}

	// Provision image pull secret from per-cluster registry config. Non-fatal:
	// log and continue — charts may still work if images are public or use a
	// different pull mechanism.
	if regCfg != nil && nsReady {
		if secretErr := k8sClient.EnsureDockerRegistrySecret(
			ctx, namespace, regCfg.SecretName,
			regCfg.URL, regCfg.Username, regCfg.Password,
		); secretErr != nil {
			slog.Warn("failed to provision image pull secret",
				"instance_id", instanceID,
				"namespace", namespace,
				"registry", regCfg.URL,
				"error", secretErr,
			)
			allOutput += fmt.Sprintf("WARNING: failed to provision image pull secret: %s\n", secretErr.Error())
		} else {
			allOutput += fmt.Sprintf("Image pull secret %q provisioned for registry %s\n", regCfg.SecretName, regCfg.URL)
			if saErr := k8sClient.EnsureServiceAccountPullSecret(ctx, namespace, regCfg.SecretName); saErr != nil {
				slog.Warn("failed to patch default SA with imagePullSecret",
					"instance_id", instanceID,
					"namespace", namespace,
					"error", saErr,
				)
				allOutput += fmt.Sprintf("WARNING: failed to patch default SA with imagePullSecret: %s\n", saErr.Error())
			}
		}
	}

	// Apply per-stack RoleBindings so centrally-deployed add-ons (e.g. a
	// refresh-db service in its own namespace) can do work inside this
	// stack namespace without a cluster-wide binding. Non-fatal: log and
	// continue — the add-on will fail closed when it actually tries to
	// touch the namespace, which is preferable to aborting the install.
	if nsReady && len(m.namespaceRoleBindings) > 0 {
		for i, spec := range m.namespaceRoleBindings {
			if spec.ClusterRoleName == "" || spec.ServiceAccountName == "" || spec.ServiceAccountNamespace == "" {
				slog.Warn("skipping incomplete NamespaceRoleBindingSpec",
					"instance_id", instanceID,
					"namespace", namespace,
					"index", i,
					"cluster_role", spec.ClusterRoleName,
					"sa_namespace", spec.ServiceAccountNamespace,
					"sa_name", spec.ServiceAccountName,
				)
				allOutput += fmt.Sprintf(
					"WARNING: skipped incomplete NamespaceRoleBindingSpec at index %d (clusterRole=%q sa=%q/%q)\n",
					i, spec.ClusterRoleName, spec.ServiceAccountNamespace, spec.ServiceAccountName,
				)
				continue
			}
			if rbErr := k8sClient.EnsureRoleBinding(
				ctx, namespace, spec.RoleBindingName,
				spec.ClusterRoleName, spec.ServiceAccountName, spec.ServiceAccountNamespace,
			); rbErr != nil {
				slog.Warn("failed to apply per-stack RoleBinding",
					"instance_id", instanceID,
					"namespace", namespace,
					"cluster_role", spec.ClusterRoleName,
					"sa", fmt.Sprintf("%s/%s", spec.ServiceAccountNamespace, spec.ServiceAccountName),
					"error", rbErr,
				)
				allOutput += fmt.Sprintf("WARNING: failed to apply RoleBinding %q: %s\n", spec.ClusterRoleName, rbErr.Error())
			} else {
				allOutput += fmt.Sprintf(
					"RoleBinding for ClusterRole %q (SA %s/%s) applied to %s\n",
					spec.ClusterRoleName, spec.ServiceAccountNamespace, spec.ServiceAccountName, namespace,
				)
			}
		}
	}

	// Ensure helm is logged in to OCI registries before installing charts.
	if regCfg != nil {
		host := regCfg.URL
		if u, err := url.Parse(regCfg.URL); err == nil && u.Host != "" {
			host = u.Host
		}
		if loginErr := helm.RegistryLogin(ctx, host, regCfg.Username, regCfg.Password); loginErr != nil {
			slog.Warn("helm registry login failed",
				"instance_id", instanceID,
				"registry", regCfg.URL,
				"error", loginErr,
			)
			allOutput += fmt.Sprintf("WARNING: helm registry login failed: %s\n", loginErr.Error())
		} else {
			allOutput += fmt.Sprintf("Helm registry login succeeded for %s\n", host)
		}
	}

	// Read the Warning events and pod states of the namespace while Helm
	// installs the charts and while the pods stabilize: a pod that cannot be
	// created (for example an exceeded ResourceQuota) shows in the deploy log
	// at once, not only as a timeout at the end.
	podWatch := m.startPodEventWatch(podProblemListerFor(k8sClient), namespace, func(line string) {
		m.broadcastLog(instanceID, deployLog.ID, line)
	})

	var failedCharts []string

	// A stop is allowed while the status is deploying, so it (or a clean,
	// delete or new deploy) can take the instance while Helm installs the
	// charts. The deploy then installs no further chart, and the watcher
	// cancels a running install. The stop waits for this log to end before
	// it uninstalls (waitForEarlierOperations), so no release comes back
	// after the stop.
	installCtx, cancelInstalls := context.WithCancel(ctx)
	defer cancelInstalls()
	installWatch := watchOwnership(installCtx, cancelInstalls, m.stabilizePollInterval, func(wctx context.Context) (bool, string) {
		return m.installsOwned(wctx, instanceID, deployLog.ID)
	})
	takenStatus := ""

	for _, chart := range charts {
		releaseName := chart.ChartConfig.ChartName

		// ctx, not installCtx: after the watcher cancelled installCtx a read
		// with it fails, and a failed read counts as owned.
		if owned, current := m.installsOwned(ctx, instanceID, deployLog.ID); !owned {
			takenStatus = current
			break
		}

		// Check ALLOWED_CHART_REPOS again at deploy time: a chart config
		// stored before the allowlist was set must not deploy.
		if srcErr := models.CheckChartSource(chart.ChartConfig.RepositoryURL, chart.ChartConfig.ChartPath, chart.ChartConfig.ChartName); srcErr != nil {
			line := fmt.Sprintf("ERROR: chart %q: %s", chart.ChartConfig.ChartName, srcErr)
			allOutput += fmt.Sprintf("=== Chart: %s ===\n%s\n", chart.ChartConfig.ChartName, line)
			m.broadcastLog(instanceID, deployLog.ID, line)
			failedCharts = append(failedCharts, chart.ChartConfig.ChartName)
			slog.Warn("chart source not allowed, skipping chart",
				"instance_id", instanceID, "chart", chart.ChartConfig.ChartName, "error", srcErr)
			continue
		}

		slog.Info("deploying chart",
			"instance_id", instanceID,
			"chart", chart.ChartConfig.ChartName,
			"release", releaseName,
			"namespace", namespace,
		)

		// Write values to temp file.
		valuesFile := ""
		if len(chart.ValuesYAML) > 0 {
			valuesPath := filepath.Join(tmpDir, chart.ChartConfig.ChartName+"-values.yaml")
			if err := os.WriteFile(valuesPath, chart.ValuesYAML, 0600); err != nil {
				allOutput += fmt.Sprintf("=== Chart: %s ===\nERROR writing values: %s\n", chart.ChartConfig.ChartName, err)
				failedCharts = append(failedCharts, chart.ChartConfig.ChartName)
				slog.Error("failed to write values file",
					"instance_id", instanceID, "chart", chart.ChartConfig.ChartName, "error", err)
				continue
			}
			valuesFile = valuesPath
		}

		chartRef, repoURL := chartReference(chart.ChartConfig)

		// A release left in pending-* by an earlier, interrupted deploy blocks
		// every upgrade; remove the stuck revision first.
		if k8sClient != nil {
			msg, recErr := recoverPendingRelease(installCtx, helm, k8sClient.Clientset(), releaseName, namespace)
			if recErr != nil {
				allOutput += fmt.Sprintf("WARNING: %s\n", recErr.Error())
			} else if msg != "" {
				allOutput += msg + "\n"
				m.broadcastLog(instanceID, deployLog.ID, msg)
			}
		}

		// helm stops itself at --timeout and marks the release failed; the
		// margin keeps this context from killing helm before that.
		chartCtx, chartCancel := context.WithTimeout(installCtx, timeout+chartTimeoutMargin)
		output, err := helm.Install(chartCtx, InstallRequest{
			ReleaseName:    releaseName,
			ChartPath:      chartRef,
			RepoURL:        repoURL,
			Version:        chart.ChartConfig.ChartVersion,
			ValuesFile:     valuesFile,
			Namespace:      namespace,
			SkipCRDs:       true,
			NamespaceReady: nsReady,
		})
		chartCancel()

		allOutput += fmt.Sprintf("=== Chart: %s ===\n%s\n", chart.ChartConfig.ChartName, output)
		allOutput += podWatch.drain()
		if !streaming {
			m.broadcastLog(instanceID, deployLog.ID, output)
		}

		if err != nil {
			failedCharts = append(failedCharts, chart.ChartConfig.ChartName)
			allOutput += fmt.Sprintf("ERROR: deploying chart %q: %s\n", chart.ChartConfig.ChartName, err)
			slog.Error("chart deploy failed, continuing with remaining charts",
				"instance_id", instanceID, "chart", chart.ChartConfig.ChartName, "error", err)
			continue
		}
	}

	if current, lost := installWatch.stop(); lost || takenStatus != "" {
		if takenStatus == "" {
			takenStatus = current
		}
		deployErr = fmt.Errorf("%w: another operation changed the instance (status %s) during the chart installs", ErrDeployCancelled, takenStatus)
		line := "WARNING: " + deployErr.Error()
		m.broadcastLog(instanceID, deployLog.ID, line)
		podEventLines, _ := podWatch.stop()
		allOutput += podEventLines + line + "\n"
		slog.Warn("deploy cancelled during the chart installs: instance changed",
			"instance_id", instanceID, "log_id", deployLog.ID, "status", takenStatus)
		m.finalizeDeploy(instanceID, deployLog, allOutput, deployErr, false, lastDeployedValues, "")
		return
	}

	if len(failedCharts) > 0 && len(failedCharts) == len(charts) {
		deployErr = fmt.Errorf("all charts failed to deploy: %s", strings.Join(failedCharts, ", "))
	} else if len(failedCharts) > 0 {
		deployErr = fmt.Errorf("partial deploy — failed charts: %s", strings.Join(failedCharts, ", "))
	}

	// Fallback: the quota was not applied before the installs (the
	// namespace was not ready, or the apply failed). Apply it now.
	if quotaPending && len(failedCharts) < len(charts) {
		allOutput += m.applyQuotasForDeploy(ctx, instanceID, namespace)
	}

	// Wait for pods to become ready when at least some charts succeeded.
	var readinessWarning string
	var lastStatus *k8s.NamespaceStatus
	readinessRan := false
	if deployErr == nil && m.stabilizeTimeout > 0 && k8sClient != nil {
		readinessRan = true
		var waitErr error
		if lastStatus, waitErr = m.awaitReadiness(k8sClient, instanceID, namespace, deployLog.ID); errors.Is(waitErr, ErrDeployInterrupted) {
			line := "ERROR: " + waitErr.Error()
			m.broadcastLog(instanceID, deployLog.ID, line)
			allOutput += line + "\n"
			deployErr = waitErr
		} else if taken := (*instanceTakenError)(nil); errors.As(waitErr, &taken) {
			// The charts are installed, but the stop (or another
			// operation) removes them: the deploy did not complete.
			deployErr = fmt.Errorf("%w: %s during the readiness wait", ErrDeployCancelled, taken.takenBy())
			line := "WARNING: " + deployErr.Error()
			m.broadcastLog(instanceID, deployLog.ID, line)
			allOutput += line + "\n"
		} else if waitErr != nil {
			readinessWarning = waitErr.Error()
		}
	}
	// The primary URL of the stack for the "Open site" button of the
	// channel card (deployment.success and deployment.partial).
	var siteURL string
	if deployErr == nil || len(failedCharts) < len(charts) {
		siteURL = m.siteURLFor(k8sClient, namespace, lastStatus, readinessRan)
	}

	// The pods are no longer awaited: stop reading the events. The most
	// relevant pod problem goes into the error (and so into the instance
	// error message) and into the readiness warning.
	podEventLines, podEvent := podWatch.stop()
	allOutput += podEventLines
	// An interrupt keeps its exact message: an event text such as "timed
	// out" would make it a deploy timeout.
	if !errors.Is(deployErr, ErrDeployInterrupted) {
		deployErr = withPodEvent(deployErr, podEvent)
	}
	if readinessWarning != "" {
		if podEvent != "" {
			readinessWarning += " (pod event: " + podEvent + ")"
		}
		allOutput += fmt.Sprintf("WARNING: %s\n", readinessWarning)
	}

	partialDeploy := len(failedCharts) > 0 && len(failedCharts) < len(charts)

	// Blocking post-deploy subscribers (for example a database restore) run
	// after the releases are ready. The instance stays stabilizing; it gets
	// running (and the owner "Deployment succeeded") only after they return.
	// HasBlocking is for any instance; runBlockingPostDeploy checks the
	// applies_to of each subscriber for this one.
	var postDeployIgnored []hooks.IgnoredFailure
	if (deployErr == nil || partialDeploy) && m.hooks.HasBlocking(hooks.EventPostDeploy) {
		releaseSlot()
		res := m.runBlockingPostDeploy(instanceID, deployLog, preDeployOpts)
		allOutput += res.output
		if res.cancelled != nil {
			m.finalizeDeploy(instanceID, deployLog, allOutput, res.cancelled, false, lastDeployedValues, readinessWarning)
			return
		}
		if res.err != nil {
			deployErr = res.err
			partialDeploy = false
		}
		postDeployIgnored = res.ignored
	}

	m.finalizeDeployWith(instanceID, deployLog, allOutput, deployErr, partialDeploy, lastDeployedValues, readinessWarning, postDeployIgnored, siteURL)
}

// awaitReadiness polls namespace status until all deployments are healthy or the
// stabilize timeout expires. A timeout is returned as an error (treated as a
// warning by the caller, not a hard deploy failure). It also returns the last
// namespace status that it read (nil when no read succeeded), for the
// primary URL of the stack (see primaryURL). A server shutdown before or
// during the wait ends it with one last status read (readinessAfterShutdown).
func (m *Manager) awaitReadiness(k8sClient *k8s.Client, instanceID, namespace, logID string) (*k8s.NamespaceStatus, error) {
	if m.shutdownCtx.Err() != nil {
		return m.readinessAfterShutdown(k8sClient, instanceID, namespace, logID, nil)
	}
	if err := m.markStabilizing(instanceID, logID); err != nil {
		var taken *instanceTakenError
		if errors.As(err, &taken) {
			m.broadcastLog(instanceID, logID, "Stabilization aborted: "+taken.cause())
		}
		return nil, err
	}
	m.broadcastStatus(instanceID, models.StackStatusStabilizing, logID)
	m.broadcastLog(instanceID, logID, "Helm charts installed, waiting for pods to become ready...")

	stabilizeCtx, stabilizeCancel := context.WithTimeout(m.shutdownCtx, m.stabilizeTimeout)
	defer stabilizeCancel()

	ticker := time.NewTicker(m.stabilizePollInterval)
	defer ticker.Stop()

	var last *k8s.NamespaceStatus
	for {
		select {
		case <-stabilizeCtx.Done():
			if m.shutdownCtx.Err() != nil {
				return m.readinessAfterShutdown(k8sClient, instanceID, namespace, logID, last)
			}
			m.broadcastLog(instanceID, logID, fmt.Sprintf("WARNING: readiness timeout after %s", m.stabilizeTimeout))
			return last, fmt.Errorf("readiness timeout after %s", m.stabilizeTimeout)
		case <-ticker.C:
			// Abort early if another operation took the instance while it
			// stabilizes: a stop or clean changes the status, a stop that
			// started just before markStabilizing leaves only a newer log.
			if owned, current := m.hookPhaseOwned(stabilizeCtx, instanceID, logID, models.StackStatusStabilizing); !owned {
				taken := &instanceTakenError{status: current, statusChanged: current != models.StackStatusStabilizing}
				m.broadcastLog(instanceID, logID, "Stabilization aborted: "+taken.cause())
				return last, taken
			}

			checkCtx, cancel := context.WithTimeout(stabilizeCtx, 5*time.Second)
			nsStatus, statusErr := k8sClient.GetNamespaceStatus(checkCtx, namespace, k8s.StatusOptions{})
			cancel()

			if statusErr != nil {
				slog.Warn("readiness poll failed", "instance_id", instanceID, "error", statusErr)
				continue
			}
			last = nsStatus

			if nsStatus.Status == k8s.StatusHealthy {
				m.broadcastLog(instanceID, logID, "All pods healthy")
				return last, nil
			}

			slog.Debug("readiness poll", "instance_id", instanceID, "status", nsStatus.Status)
		}
	}
}

// shutdownStatusTimeout bounds the last namespace status read of a readiness
// wait that a shutdown ends.
const shutdownStatusTimeout = 5 * time.Second

// readinessAfterShutdown reads the namespace status once more after a
// shutdown. Healthy pods count as ready, so a backend restart does not fail
// a stack that is up. Otherwise it returns ErrDeployInterrupted.
func (m *Manager) readinessAfterShutdown(k8sClient *k8s.Client, instanceID, namespace, logID string, last *k8s.NamespaceStatus) (*k8s.NamespaceStatus, error) {
	ctx, cancel := ctxutil.Detach(m.shutdownCtx, shutdownStatusTimeout)
	defer cancel()
	nsStatus, err := k8sClient.GetNamespaceStatus(ctx, namespace, k8s.StatusOptions{})
	if err != nil {
		slog.Warn("readiness check after shutdown failed", "instance_id", instanceID, "error", err)
		return last, ErrDeployInterrupted
	}
	if nsStatus.Status == k8s.StatusHealthy {
		m.broadcastLog(instanceID, logID, "All pods healthy")
		return nsStatus, nil
	}
	return nsStatus, ErrDeployInterrupted
}

// instanceTakenError is the result of a readiness wait whose instance another
// operation (a stop, clean, delete or new deploy) took. The deploy or
// rollback keeps the status of that operation; finalizeDeploy and
// finalizeRollback only close the log.
type instanceTakenError struct {
	status string
	// statusChanged is false when the status is still one of the
	// operation: only a newer deployment log shows the other operation.
	statusChanged bool
}

func (e *instanceTakenError) Error() string {
	return "stabilization aborted: " + e.cause()
}

// cause says how the other operation showed.
func (e *instanceTakenError) cause() string {
	if e.statusChanged {
		return "instance status changed to " + e.status
	}
	return "another operation started"
}

// takenBy is the text of the ErrDeployCancelled error, in the words of the
// other cancel errors.
func (e *instanceTakenError) takenBy() string {
	if e.statusChanged {
		return fmt.Sprintf("another operation changed the instance (status %s)", e.status)
	}
	return "another operation started"
}

// installsOwned reports whether the deploy of logID still owns the instance
// during the chart installs: no newer deployment log exists. Every operation
// that takes the instance (stop, clean, the clean of a delete, deploy,
// rollback) writes one. The status alone does not count, so a full-row
// write of another request that read the instance before the deploy does
// not cancel the installs. A failed log read counts as owned. It also
// returns the current status for the message ("unknown" when unread).
func (m *Manager) installsOwned(ctx context.Context, instanceID, logID string) (bool, string) {
	if !m.newerOperation(ctx, instanceID, logID) {
		return true, ""
	}
	if inst, err := m.instanceRepo.FindByID(ctx, instanceID); err == nil {
		return false, inst.Status
	}
	return false, "unknown"
}

// markStabilizing sets the instance status stabilizing at the start of the
// readiness wait of the operation of logID. When another operation took the
// instance (the status is not deploying or stabilizing, or a newer log
// exists), it changes nothing and returns *instanceTakenError: a stop must
// not get the status stabilizing back. A shutdown must not fail the read
// (see finalWriteCtx).
func (m *Manager) markStabilizing(instanceID, logID string) error {
	ctx, cancel := m.finalWriteCtx()
	defer cancel()
	state, inst, err := m.instanceOwnership(ctx, instanceID, logID, models.StackStatusDeploying, models.StackStatusStabilizing)
	if err != nil {
		return fmt.Errorf("find instance for stabilize: %w", err)
	}
	if state == ownershipLost {
		return &instanceTakenError{status: inst.Status,
			statusChanged: inst.Status != models.StackStatusDeploying && inst.Status != models.StackStatusStabilizing}
	}
	// A conditional update: a stop that commits after the check above keeps
	// its status.
	if marker, ok := m.instanceRepo.(models.InstanceStatusMarker); ok {
		marked, markErr := marker.MarkStatus(ctx, instanceID, models.StackStatusStabilizing,
			[]string{models.StackStatusDeploying, models.StackStatusStabilizing})
		if markErr != nil {
			slog.Warn("failed to set stabilizing status", "instance_id", instanceID, "error", markErr)
			return nil
		}
		if !marked {
			current := "unknown"
			if cur, findErr := m.instanceRepo.FindByID(ctx, instanceID); findErr == nil {
				current = cur.Status
			}
			return &instanceTakenError{status: current, statusChanged: true}
		}
		return nil
	}
	inst.Status = models.StackStatusStabilizing
	if err := m.instanceRepo.UpdateColumns(ctx, inst, models.InstanceLifecycleColumns...); err != nil {
		slog.Warn("failed to set stabilizing status", "instance_id", instanceID, "error", err)
	}
	return nil
}

// finalizeDeploy updates the instance and deployment log with the final status.
// The deployLog is passed directly from the goroutine closure to avoid an
// extra FindByID call. readinessWarning is non-empty when pod readiness timed
// out (deploy still succeeds, but the hook payload includes the warning).
func (m *Manager) finalizeDeploy(instanceID string, deployLog *models.DeploymentLog, output string, deployErr error, partialDeploy bool, lastDeployedValues string, readinessWarning string) {
	m.finalizeDeployWith(instanceID, deployLog, output, deployErr, partialDeploy, lastDeployedValues, readinessWarning, nil, "")
}

// msgFinalizeInstanceUnreadable is the error of a deploy log whose instance
// could not be read at the end of the deploy.
const msgFinalizeInstanceUnreadable = "The deploy ended, but the stack could not be read. Check the stack status and deploy again."

// finalizeDeployWith is finalizeDeploy with the failures of blocking
// post-deploy subscribers that have failure_policy=ignore: each gives the
// owner a warning notification. siteURL is the primary URL of the stack for
// the channel payload of deployment.success and deployment.partial ("" for
// none).
func (m *Manager) finalizeDeployWith(instanceID string, deployLog *models.DeploymentLog, output string, deployErr error, partialDeploy bool, lastDeployedValues string, readinessWarning string, postDeployIgnored []hooks.IgnoredFailure, siteURL string) {
	now := time.Now().UTC()
	ctx, cancel := m.finalWriteCtx()
	defer cancel()

	instance, err := m.instanceRepo.FindByID(ctx, instanceID)
	if err != nil {
		slog.Error("failed to find instance for finalization",
			"instance_id", instanceID, "error", err)
		// End the log anyway. A running log of a live replica never ends:
		// the interrupted operation recovery needs a stopped replica.
		deployLog.Output = truncateString(output, maxOutputLen)
		deployLog.CompletedAt = &now
		deployLog.Status = models.DeployLogError
		deployLog.ErrorMessage = msgFinalizeInstanceUnreadable
		m.fallbackLogUpdate(ctx, instanceID, deployLog)
		return
	}

	deployLog.Output = truncateString(output, maxOutputLen)
	deployLog.CompletedAt = &now

	// If a concurrent operation (stop/clean) changed the instance status while
	// we were deploying/stabilizing, don't overwrite it — just finalize the log.
	concurrentOp := instance.Status != models.StackStatusDeploying &&
		instance.Status != models.StackStatusStabilizing
	// A newer operation (for example a new deploy after a stop during a
	// blocking post-deploy hook) also owns the instance now.
	if !concurrentOp && m.newerOperation(ctx, instanceID, deployLog.ID) {
		concurrentOp = true
	}
	if concurrentOp {
		m.logActions.Delete(deployLog.ID)
		slog.Warn("finalizeDeploy: concurrent operation changed status, skipping instance update",
			"instance_id", instanceID,
			"current_status", instance.Status,
		)
		deployLog.Status = models.DeployLogSuccess
		deployLog.ValuesSnapshot = lastDeployedValues
		if deployErr != nil {
			sanitized := sanitizeDeployError(deployErr)
			deployLog.Status = models.DeployLogError
			if partialDeploy {
				deployLog.Status = models.DeployLogPartial
			}
			deployLog.ErrorMessage = truncateString(sanitized, maxLogErrorLen)
		}
		m.writeFinal(ctx, nil, deployLog, "deploy")
		return
	}

	// The blocking post-deploy hooks (if any) have ended.
	instance.PostDeployHookUntil = nil

	if deployErr != nil && !partialDeploy {
		sanitized := sanitizeDeployError(deployErr)
		instance.Status = models.StackStatusError
		instance.ErrorMessage = truncateString(sanitized, maxInstanceErrorLen)
		deployLog.Status = models.DeployLogError
		deployLog.ErrorMessage = truncateString(sanitized, maxLogErrorLen)

		slog.Error("deployment failed",
			"instance_id", instanceID,
			"log_id", deployLog.ID,
			"error", deployErr,
		)
	} else if partialDeploy {
		sanitized := sanitizeDeployError(deployErr)
		instance.Status = models.StackStatusPartial
		instance.ErrorMessage = truncateString(sanitized, maxInstanceErrorLen)
		instance.LastDeployedAt = &now
		instance.LastDeployedValues = lastDeployedValues
		// The log status matches the instance status (partial, not error).
		deployLog.Status = models.DeployLogPartial
		deployLog.ErrorMessage = truncateString(sanitized, maxLogErrorLen)
		deployLog.ValuesSnapshot = lastDeployedValues

		slog.Warn("deployment partially succeeded",
			"instance_id", instanceID,
			"log_id", deployLog.ID,
			"error", deployErr,
		)
	} else {
		instance.Status = models.StackStatusRunning
		instance.ErrorMessage = ""
		instance.LastDeployedAt = &now
		instance.LastDeployedValues = lastDeployedValues
		deployLog.Status = models.DeployLogSuccess
		deployLog.ValuesSnapshot = lastDeployedValues

		slog.Info("deployment succeeded",
			"instance_id", instanceID,
			"log_id", deployLog.ID,
		)
	}

	if !m.writeFinal(ctx, instance, deployLog, "deploy") {
		m.logActions.Delete(deployLog.ID)
		return
	}

	// Broadcast final status.
	m.broadcastStatusWithError(instanceID, instance.Status, deployLog.ID, instance.ErrorMessage)

	hookCtx := m.shutdownCtx
	if deployErr == nil || partialDeploy {
		_ = m.fireDeployHook(hookCtx, hooks.EventPostDeploy, instance, deployLog.ID, deployLog.StartedAt, hookOpts{})
	}
	finalizeHookOpts := hookOpts{}
	if readinessWarning != "" {
		finalizeHookOpts.Metadata = map[string]string{"readiness": "timeout", "readiness_warning": readinessWarning}
	}
	if len(postDeployIgnored) > 0 {
		if finalizeHookOpts.Metadata == nil {
			finalizeHookOpts.Metadata = map[string]string{}
		}
		names := make([]string, 0, len(postDeployIgnored))
		for _, f := range postDeployIgnored {
			names = append(names, f.Hook)
		}
		finalizeHookOpts.Metadata["post_deploy_failed"] = strings.Join(names, ",")
	}
	_ = m.fireDeployHook(hookCtx, hooks.EventDeployFinalized, instance, deployLog.ID, deployLog.StartedAt, finalizeHookOpts)

	trigger := m.triggerOpt(deployLog.ID)
	for _, f := range postDeployIgnored {
		m.notifyInstance(models.NewNotificationTarget(instance), "deployment.warning",
			fmt.Sprintf("Post-deploy step %s failed", f.Hook),
			fmt.Sprintf("Deployment of %s: %s", instance.Name, f.UserMessage(hooks.EventPostDeploy, "deployment")),
			trigger)
	}

	if deployErr != nil && !partialDeploy {
		// A failed blocking post-deploy subscriber is a hook failure, also
		// when it timed out: no deploy-timeout event.
		if isTimeoutError(deployErr) && !isPostDeployHookError(deployErr) && !errors.Is(deployErr, ErrDeployInterrupted) {
			m.notifyInstance(models.NewNotificationTarget(instance), "deploy.timeout",
				"Deployment timed out",
				fmt.Sprintf("Deployment of %s exceeded the timeout threshold", instance.Name), trigger)
			_ = m.fireDeployHook(hookCtx, hooks.EventDeployTimeout, instance, deployLog.ID, deployLog.StartedAt, hookOpts{})
		} else {
			m.notifyInstance(models.NewNotificationTarget(instance), "deployment.error",
				"Deployment failed",
				fmt.Sprintf("Deployment of %s failed: %s", instance.Name, instance.ErrorMessage), trigger)
		}
	} else if partialDeploy {
		m.notifyInstance(models.NewNotificationTarget(instance), "deployment.partial",
			"Deployment partially succeeded",
			fmt.Sprintf("Deployment of %s partially succeeded: %s", instance.Name, instance.ErrorMessage),
			trigger, notifier.WithSiteURL(siteURL))
	} else {
		m.notifyInstance(models.NewNotificationTarget(instance), "deployment.success", "Deployment succeeded",
			fmt.Sprintf("Deployment of %s completed successfully", instance.Name),
			trigger, notifier.WithSiteURL(siteURL))
	}
}

// StopWithCharts starts an async stop/uninstall with explicit chart information.
// Returns the deployment log ID immediately. If charts is nil or empty, the
// stop finalizes immediately without running helm uninstall.
//
// The ctx parameter is used for early cancellation: if the caller context is
// already done before work begins, StopWithCharts returns an error immediately.
// The background goroutine uses m.shutdownCtx instead, because it outlives the
// caller.
func (m *Manager) StopWithCharts(ctx context.Context, instance *models.StackInstance, charts []ChartDeployInfo) (string, error) {
	// Short-circuit if the caller context is already cancelled.
	if err := ctx.Err(); err != nil {
		return "", fmt.Errorf("request cancelled: %w", err)
	}

	// Reject new work if shutting down.
	if m.shuttingDown.Load() {
		return "", fmt.Errorf("server is shutting down")
	}

	// Resolve cluster clients before starting the async goroutine.
	if m.registry == nil {
		return "", fmt.Errorf("cluster registry is not configured")
	}
	clusterID, err := m.registry.ResolveClusterID(instance.ClusterID)
	if err != nil {
		return "", fmt.Errorf("resolving cluster: %w", err)
	}
	helmExec, err := m.registry.GetHelmExecutor(clusterID)
	if err != nil {
		return "", fmt.Errorf("getting cluster clients: %w", err)
	}
	if helmExec == nil {
		return "", fmt.Errorf("getting cluster clients: helm executor is nil")
	}

	logID := uuid.New().String()
	now := time.Now().UTC()

	deployLog := &models.DeploymentLog{
		ID:              logID,
		StackInstanceID: instance.ID,
		Action:          models.DeployActionStop,
		Status:          models.DeployLogRunning,
		ReplicaID:       m.replicaID,
		DeadlineAt:      m.operationDeadline(now, models.DeployActionStop, helmExec, len(charts)),
		StartedAt:       now,
	}
	m.logActions.Store(logID, deployLog.Action)
	instance.Status = models.StackStatusStopping
	instance.ErrorMessage = ""

	if m.txRunner != nil {
		if err := m.txRunner.RunInTx(ctx, func(repos database.TxRepos) error {
			if err := repos.DeploymentLog.Create(ctx, deployLog); err != nil {
				return fmt.Errorf("creating deployment log: %w", err)
			}
			if err := repos.StackInstance.UpdateColumns(ctx, instance, models.InstanceLifecycleColumns...); err != nil {
				return fmt.Errorf("updating instance status: %w", err)
			}
			return nil
		}); err != nil {
			return "", err
		}
	} else {
		if err := m.logRepo.Create(ctx, deployLog); err != nil {
			return "", fmt.Errorf("creating deployment log: %w", err)
		}
		if err := m.instanceRepo.UpdateColumns(ctx, instance, models.InstanceLifecycleColumns...); err != nil {
			return "", fmt.Errorf("updating instance status: %w", err)
		}
	}

	m.broadcastStatus(instance.ID, models.StackStatusStopping, logID)

	// Sort charts in reverse deploy order for teardown.
	sortedCharts := make([]ChartDeployInfo, len(charts))
	copy(sortedCharts, charts)
	sort.Slice(sortedCharts, func(i, j int) bool {
		return sortedCharts[i].ChartConfig.DeployOrder > sortedCharts[j].ChartConfig.DeployOrder
	})

	// Pass deployLog into the goroutine to avoid a partition-scanning re-fetch.
	m.rememberTrigger(ctx, logID)
	m.wg.Add(1)
	// #nosec G118 -- the stop must outlive the HTTP request: the goroutine uses
	// m.shutdownCtx with its own time budget, and Shutdown waits for it (m.wg).
	go m.executeStopWithCharts(helmExec, instance.ID, deployLog, instance.Namespace, sortedCharts)

	return logID, nil
}

// executeStopWithCharts runs helm uninstall for each chart in reverse order.
func (m *Manager) executeStopWithCharts(helm HelmExecutor, instanceID string, deployLog *models.DeploymentLog, namespace string, charts []ChartDeployInfo) {
	defer m.wg.Done()
	defer m.logTriggers.Delete(deployLog.ID)
	// Before the concurrency slot: the deploy that this stop waits for may
	// need a slot to end.
	waitOutput := m.waitForEarlierOperations(instanceID, deployLog)
	if m.shutdownCtx.Err() != nil {
		// No uninstall on a cancelled context: the stop did not start.
		m.finalizeStop(instanceID, deployLog, waitOutput, errStopInterrupted)
		return
	}
	if m.newerOperation(m.shutdownCtx, instanceID, deployLog.ID) {
		m.cancelStopForNewerOperation(instanceID, deployLog, waitOutput)
		return
	}
	m.semaphore <- struct{}{}
	defer func() { <-m.semaphore }()
	if !m.extendDeadline(deployLog, helm, len(charts)) {
		return
	}

	_, _, finishSpan := startDeploySpan(context.Background(), "deployer.undeploy", //nolint:gosec // G118: intentional — Helm operations must outlive HTTP request; shutdown coordinated via sync.WaitGroup
		attribute.String("instance.id", instanceID),
		attribute.String("namespace", namespace),
		attribute.String("log.id", deployLog.ID),
	)

	allOutput := waitOutput
	var stopErr error
	defer func() { finishSpan(stopErr) }()

	helm, streaming := m.wrapStreaming(helm, instanceID, deployLog.ID)

	// Use a bounded context derived from the shutdown context so that
	// operations are cancelled both on timeout and on server shutdown.
	var timeout time.Duration
	if helm != nil {
		timeout = helm.Timeout()
	} else {
		timeout = 5 * time.Minute
	}
	ctx, cancel := context.WithTimeout(m.shutdownCtx, timeout)
	defer cancel()

	for _, chart := range charts {
		releaseName := chart.ChartConfig.ChartName

		slog.Info("uninstalling chart",
			"instance_id", instanceID,
			"chart", chart.ChartConfig.ChartName,
			"release", releaseName,
			"namespace", namespace,
		)

		output, err := helm.Uninstall(ctx, UninstallRequest{
			ReleaseName: releaseName,
			Namespace:   namespace,
			Timeout:     uninstallWaitTimeout(ctx),
		})

		allOutput += fmt.Sprintf("=== Chart: %s ===\n%s\n", chart.ChartConfig.ChartName, output)
		if !streaming {
			m.broadcastLog(instanceID, deployLog.ID, output)
		}

		if err != nil {
			// If the release is already gone, treat as a no-op.
			if strings.Contains(output, "not found") {
				allOutput += fmt.Sprintf("Release %q already removed, skipping\n", releaseName)
				continue
			}
			stopErr = fmt.Errorf("uninstalling chart %q: %w", chart.ChartConfig.ChartName, err)
			allOutput += fmt.Sprintf("ERROR: %s\n", stopErr.Error())
			break
		}
	}

	m.finalizeStop(instanceID, deployLog, allOutput, stopErr)
}

// finalizeStop updates the instance and deployment log with the final stop status.
// The deployLog is passed directly from the goroutine closure to avoid an
// extra FindByID call.
func (m *Manager) finalizeStop(instanceID string, deployLog *models.DeploymentLog, output string, stopErr error) {
	now := time.Now().UTC()
	ctx, cancel := m.finalWriteCtx()
	defer cancel()

	instance, err := m.instanceRepo.FindByID(ctx, instanceID)
	if err != nil {
		slog.Error("failed to find instance for stop finalization",
			"instance_id", instanceID, "error", err)
		return
	}

	deployLog.Output = truncateString(output, maxOutputLen)
	deployLog.CompletedAt = &now
	// A stop during blocking post-deploy hooks ends them; clear the marker
	// of the k8s status watcher.
	instance.PostDeployHookUntil = nil

	if stopErr != nil {
		sanitized := sanitizeDeployError(stopErr)
		instance.Status = models.StackStatusError
		instance.ErrorMessage = truncateString(sanitized, maxInstanceErrorLen)
		deployLog.Status = models.DeployLogError
		deployLog.ErrorMessage = truncateString(sanitized, maxLogErrorLen)

		slog.Error("stop failed",
			"instance_id", instanceID,
			"log_id", deployLog.ID,
			"error", stopErr,
		)
	} else {
		instance.Status = models.StackStatusStopped
		instance.ErrorMessage = ""
		instance.StoppedAt = &now
		deployLog.Status = models.DeployLogSuccess

		slog.Info("stop succeeded",
			"instance_id", instanceID,
			"log_id", deployLog.ID,
		)
	}

	if !m.writeFinal(ctx, instance, deployLog, "stop") {
		m.logActions.Delete(deployLog.ID)
		return
	}

	if stopErr != nil {
		m.broadcastStatusWithError(instanceID, models.StackStatusError, deployLog.ID, instance.ErrorMessage)
	} else {
		m.broadcastStatus(instanceID, models.StackStatusStopped, deployLog.ID)
	}

	_ = m.fireDeployHook(m.shutdownCtx, hooks.EventStopCompleted, instance, deployLog.ID, deployLog.StartedAt, hookOpts{})
	if stopErr != nil {
		m.notifyInstance(models.NewNotificationTarget(instance), "stop.error", "Stop failed", fmt.Sprintf("Stopping %s failed: %s", instance.Name, instance.ErrorMessage),
			m.triggerOpt(deployLog.ID))
		return
	}
	notifType := "deployment.stopped"
	title := "Stack stopped"
	message := fmt.Sprintf("Stack %s has been stopped", instance.Name)
	// The only notification of a policy stop (the scheduler sends none); its own
	// type keeps the cleanup.policy.stop preferences and subscriptions (#651).
	if policy := m.cleanupPolicyTrigger(deployLog.ID); policy != nil {
		notifType = "cleanup.policy.stop"
		title = "Stack stopped by a cleanup policy"
		message = policyActionMessage(instance.Name, "stopped", policy)
	}
	m.notifyInstance(models.NewNotificationTarget(instance), notifType, title, message, m.triggerOpt(deployLog.ID))
}

// sanitizeDeployError extracts the relevant error message from Helm/K8s
// command output for deploy, stop, clean, and rollback operations, stripping verbose output.
// The full Helm output may contain sensitive data
// (cluster names, internal URLs, credentials in env vars) and must not be
// exposed in user-visible fields like StackInstance.ErrorMessage. The raw
// error is still available in DeploymentLog.Output for debugging.
//
// Expected error format from executeDeploy/executeStopWithCharts:
//
//	"deploying chart \"nginx\": helm command failed: exit status 1"
//	"uninstalling chart \"nginx\": helm command failed: exit status 1"
//	"creating temp directory: <os error>"
//
// The function keeps only the first wrapped layer (e.g. "deploying chart
// \"nginx\"") plus a generic suffix.
// chartTimeoutMargin is added to the helm timeout for the context of one chart,
// so that helm reaches its own --timeout (and marks the release failed) before
// the context stops it.
const chartTimeoutMargin = time.Minute

// deployBudget returns the timeout for a whole deploy: the helm timeout per
// chart plus one margin. The helm timeout applies to one helm command, so one
// shared helm timeout for all charts could stop a later chart in the middle of
// its upgrade.
func deployBudget(helmTimeout time.Duration, charts int) time.Duration {
	if charts < 1 {
		charts = 1
	}
	return time.Duration(charts)*helmTimeout + chartTimeoutMargin
}

func isTimeoutError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	msg := err.Error()
	return strings.Contains(msg, "timed out") || strings.Contains(msg, "deadline exceeded")
}

func sanitizeDeployError(err error) string {
	// A pod problem was added to the error: sanitize the operation error and
	// keep the pod problem (a Kubernetes event or container state message).
	var podErr *podEventError
	if errors.As(err, &podErr) {
		return sanitizeDeployError(podErr.err) + " (pod event: " + podErr.event + ")"
	}

	msg := err.Error()

	// A failed pre-deploy or blocking post-deploy hook: show the
	// subscriber's deny reason (or a generic failure text); never the raw
	// error, which can hold the URL.
	var hookErr *hooks.FailedError
	if strings.HasPrefix(msg, "pre-deploy hook") && errors.As(err, &hookErr) {
		return hooks.UserMessage(err, hooks.EventPreDeploy, "deployment")
	}
	if isPostDeployHookError(err) {
		return hooks.UserMessage(err, hooks.EventPostDeploy, "deployment")
	}

	// Look for the pattern "deploying chart ..." or "uninstalling chart ..."
	// which is the outermost fmt.Errorf wrapper in executeDeploy / executeStopWithCharts.
	// Partial/total chart failure messages are already user-safe — pass through.
	if strings.HasPrefix(msg, "all charts failed") || strings.HasPrefix(msg, "partial deploy") ||
		errors.Is(err, ErrInvalidQuota) || errors.Is(err, ErrDeployInterrupted) || errors.Is(err, errPostDeployNotStarted) ||
		errors.Is(err, ErrDeployCancelled) || errors.Is(err, errStopInterrupted) {
		return msg
	}

	for _, prefix := range []string{
		"pre-deploy hook", "pre-rollback hook", "post-deploy hook",
		"deploying chart ", "uninstalling chart ", "deleting namespace ", "creating temp directory",
		"scaling down ", "scaling up ", "waiting for MySQL", "running PVC cleanup",
		"getting history for chart ", "rolling back chart ",
	} {
		if strings.HasPrefix(msg, prefix) {
			if idx := strings.Index(msg, ":"); idx > 0 {
				return msg[:idx] + ": operation failed"
			}
			return prefix + "operation failed"
		}
	}

	return "deployment operation failed"
}

// Clean starts an async namespace cleanup. It uninstalls all Helm releases
// and deletes the Kubernetes namespace, returning the instance to draft status.
// Returns the deployment log ID immediately.
//
// The ctx parameter is used for early cancellation: if the caller context is
// already done before work begins, Clean returns an error immediately. The
// background goroutine uses m.shutdownCtx instead, because it outlives the
// caller.
func (m *Manager) Clean(ctx context.Context, instance *models.StackInstance, charts []models.ChartConfig) (string, error) {
	return m.startClean(ctx, instance, charts, false)
}

// CleanForDelete starts the clean of a delete: as Clean, and the instance
// row is deleted when the clean succeeds. The start is one conditional
// update in the transaction that creates the clean log: status cleaning and
// stack_instances.delete_after_clean, only when the status is one of
// models.CleanStatuses. Of two concurrent deletes (also on two
// replicas) one starts the clean; the other gets models.ErrDeleteConflict.
// The mark is in the database, so any replica that finishes the clean
// deletes the row. A failed clean keeps the instance (status error, message
// models.DeleteCleanFailedMessage) and clears the mark.
func (m *Manager) CleanForDelete(ctx context.Context, instance *models.StackInstance, charts []models.ChartConfig) (string, error) {
	return m.startClean(ctx, instance, charts, true)
}

// markCleanStart writes the start of a clean to the instance with the
// conditional update of models.CleanStartMarker (status in
// models.CleanStatuses; a plain clean also needs no delete mark, a delete
// sets it). A repository without the marker gets an unconditional write of
// the lifecycle columns and does not store the delete mark.
func markCleanStart(ctx context.Context, repo models.StackInstanceRepository, instance *models.StackInstance, forDelete bool) error {
	if marker, ok := repo.(models.CleanStartMarker); ok {
		return marker.MarkCleanStart(ctx, instance.ID, models.CleanStatuses, forDelete)
	}
	return repo.UpdateColumns(ctx, instance, models.InstanceLifecycleColumns...)
}

func (m *Manager) startClean(ctx context.Context, instance *models.StackInstance, charts []models.ChartConfig, forDelete bool) (string, error) {
	// Short-circuit if the caller context is already cancelled.
	if err := ctx.Err(); err != nil {
		return "", fmt.Errorf("request cancelled: %w", err)
	}

	// Reject new work if shutting down.
	if m.shuttingDown.Load() {
		return "", fmt.Errorf("server is shutting down")
	}

	// Resolve cluster clients before starting the async goroutine.
	if m.registry == nil {
		return "", fmt.Errorf("cluster registry is not configured")
	}
	clusterID, err := m.registry.ResolveClusterID(instance.ClusterID)
	if err != nil {
		return "", fmt.Errorf("resolving cluster: %w", err)
	}
	helmExec, err := m.registry.GetHelmExecutor(clusterID)
	if err != nil {
		return "", fmt.Errorf("getting cluster clients: %w", err)
	}
	if helmExec == nil {
		return "", fmt.Errorf("getting cluster clients: helm executor is nil")
	}
	k8sClient, err := m.registry.GetK8sClient(clusterID)
	if err != nil {
		return "", fmt.Errorf("getting cluster k8s client: %w", err)
	}

	logID := uuid.New().String()
	now := time.Now().UTC()

	deployLog := &models.DeploymentLog{
		ID:              logID,
		StackInstanceID: instance.ID,
		Action:          models.DeployActionClean,
		Status:          models.DeployLogRunning,
		ReplicaID:       m.replicaID,
		DeadlineAt:      m.operationDeadline(now, models.DeployActionClean, helmExec, len(charts)),
		StartedAt:       now,
	}
	m.logActions.Store(logID, deployLog.Action)
	instance.Status = models.StackStatusCleaning
	instance.ErrorMessage = ""

	if m.txRunner != nil {
		if err := m.txRunner.RunInTx(ctx, func(repos database.TxRepos) error {
			// The instance first: the conditional update of a delete
			// decides before the log exists.
			if err := markCleanStart(ctx, repos.StackInstance, instance, forDelete); err != nil {
				return fmt.Errorf("updating instance status: %w", err)
			}
			if err := repos.DeploymentLog.Create(ctx, deployLog); err != nil {
				return fmt.Errorf("creating deployment log: %w", err)
			}
			return nil
		}); err != nil {
			// No clean started: no action entry for the log.
			m.logActions.Delete(logID)
			return "", err
		}
	} else {
		if err := markCleanStart(ctx, m.instanceRepo, instance, forDelete); err != nil {
			m.logActions.Delete(logID)
			return "", fmt.Errorf("updating instance status: %w", err)
		}
		if err := m.logRepo.Create(ctx, deployLog); err != nil {
			m.logActions.Delete(logID)
			return "", fmt.Errorf("creating deployment log: %w", err)
		}
	}
	instance.DeleteAfterClean = forDelete

	m.sendStatus(deploymentStatusPayload{
		InstanceID:       instance.ID,
		Status:           models.StackStatusCleaning,
		LogID:            logID,
		Action:           m.logAction(logID, models.StackStatusCleaning),
		DeleteAfterClean: forDelete,
	})

	// Sort charts in reverse deploy order for teardown.
	sortedCharts := make([]ChartDeployInfo, len(charts))
	for i, ch := range charts {
		sortedCharts[i] = ChartDeployInfo{ChartConfig: ch}
	}
	sort.Slice(sortedCharts, func(i, j int) bool {
		return sortedCharts[i].ChartConfig.DeployOrder > sortedCharts[j].ChartConfig.DeployOrder
	})

	m.rememberTrigger(ctx, logID)
	m.wg.Add(1)
	// #nosec G118 -- the clean must outlive the HTTP request: the goroutine uses
	// m.shutdownCtx with its own time budget, and Shutdown waits for it (m.wg).
	go m.executeClean(helmExec, k8sClient, instance.ID, deployLog, instance.Namespace, sortedCharts)

	return logID, nil
}

// executeClean runs helm uninstall for each chart in reverse order, then
// deletes the Kubernetes namespace.
func (m *Manager) executeClean(helm HelmExecutor, k8sClient *k8s.Client, instanceID string, deployLog *models.DeploymentLog, namespace string, charts []ChartDeployInfo) {
	defer m.wg.Done()
	defer m.logTriggers.Delete(deployLog.ID)
	m.semaphore <- struct{}{}
	defer func() { <-m.semaphore }()
	if !m.extendDeadline(deployLog, helm, len(charts)) {
		// The instance stays (status error): no delete after the clean.
		ctx, cancel := m.finalWriteCtx()
		m.clearDeleteAfterClean(ctx, instanceID)
		cancel()
		return
	}

	_, _, finishSpan := startDeploySpan(context.Background(), "deployer.clean", //nolint:gosec // G118: intentional — Helm operations must outlive HTTP request; shutdown coordinated via sync.WaitGroup
		attribute.String("instance.id", instanceID),
		attribute.String("namespace", namespace),
		attribute.String("log.id", deployLog.ID),
	)

	var allOutput string
	var cleanErr error
	defer func() { finishSpan(cleanErr) }()

	helm, streaming := m.wrapStreaming(helm, instanceID, deployLog.ID)

	// Use a bounded context derived from the shutdown context so that
	// operations are cancelled both on timeout and on server shutdown.
	var timeout time.Duration
	if helm != nil {
		timeout = helm.Timeout()
	} else {
		timeout = 5 * time.Minute
	}
	ctx, cancel := context.WithTimeout(m.shutdownCtx, timeout)
	defer cancel()

	var uninstallErrors int
	for _, chart := range charts {
		releaseName := chart.ChartConfig.ChartName

		slog.Info("cleaning: uninstalling chart",
			"instance_id", instanceID,
			"chart", chart.ChartConfig.ChartName,
			"release", releaseName,
			"namespace", namespace,
		)

		output, err := helm.Uninstall(ctx, UninstallRequest{
			ReleaseName: releaseName,
			Namespace:   namespace,
			// The namespace delete below removes every object, so the clean
			// does not wait for each release.
			NoWait: true,
		})

		allOutput += fmt.Sprintf("=== Chart: %s ===\n%s\n", chart.ChartConfig.ChartName, output)
		if !streaming {
			m.broadcastLog(instanceID, deployLog.ID, output)
		}

		if err != nil {
			// If the release is already gone (e.g. instance was stopped),
			// treat as a successful no-op rather than an error.
			// The "not found" message appears in the output (stderr), not
			// in the Go error which is just "helm command failed: exit status 1".
			if strings.Contains(output, "not found") {
				allOutput += fmt.Sprintf("Release %q already removed, skipping\n", releaseName)
				continue
			}
			// Best-effort: log warning and continue with remaining charts,
			// matching the pattern used in rollbackCharts.
			slog.Warn("clean: uninstall failed for chart",
				"instance_id", instanceID,
				"chart", releaseName,
				"namespace", namespace,
				"error", err,
			)
			allOutput += fmt.Sprintf("ERROR: uninstalling chart %q: %s\n", chart.ChartConfig.ChartName, err.Error())
			uninstallErrors++
		}
	}

	// Always attempt namespace deletion, even if some uninstalls failed.
	// The namespace delete will clean up any remaining resources.
	if k8sClient != nil {
		slog.Info("cleaning: deleting namespace",
			"instance_id", instanceID,
			"namespace", namespace,
		)

		if err := k8sClient.DeleteNamespace(ctx, namespace); err != nil {
			cleanErr = fmt.Errorf("deleting namespace %q: %w", namespace, err)
			allOutput += fmt.Sprintf("ERROR: %s\n", cleanErr.Error())
		} else {
			allOutput += fmt.Sprintf("=== Namespace %s deleted ===\n", namespace)
		}
	}

	// If namespace deletion succeeded but some uninstalls failed, include a
	// warning in the output but do NOT fail the operation. The namespace delete
	// already cleaned up remaining resources, so the clean is successful.
	if cleanErr == nil && uninstallErrors > 0 {
		allOutput += fmt.Sprintf("WARNING: %d of %d charts failed to uninstall (namespace deletion cleaned up remaining resources)\n", uninstallErrors, len(charts))
	}

	m.finalizeClean(instanceID, deployLog, allOutput, cleanErr)
}

// finalizeClean updates the instance and deployment log with the final clean status.
// On success the instance is returned to draft status with cleared error and deploy time.
func (m *Manager) finalizeClean(instanceID string, deployLog *models.DeploymentLog, output string, cleanErr error) {
	now := time.Now().UTC()
	ctx, cancel := m.finalWriteCtx()
	defer cancel()

	instance, err := m.instanceRepo.FindByID(ctx, instanceID)
	if err != nil {
		slog.Error("failed to find instance for clean finalization",
			"instance_id", instanceID, "error", err)
		return
	}

	deployLog.Output = truncateString(output, maxOutputLen)
	deployLog.CompletedAt = &now
	instance.PostDeployHookUntil = nil

	// The delete mark is in the database (CleanForDelete), so the replica
	// that finishes the clean deletes the row.
	shouldDelete := instance.DeleteAfterClean

	if cleanErr != nil {
		sanitized := sanitizeDeployError(cleanErr)
		instance.Status = models.StackStatusError
		instance.ErrorMessage = truncateString(sanitized, maxInstanceErrorLen)
		if shouldDelete {
			// The instance stays: clear the mark, so a later clean does
			// not delete it, and tell why it still exists.
			instance.DeleteAfterClean = false
			m.clearDeleteAfterClean(ctx, instanceID)
			instance.ErrorMessage = truncateString(models.DeleteCleanFailedMessage+" "+sanitized, maxInstanceErrorLen)
		}
		deployLog.Status = models.DeployLogError
		deployLog.ErrorMessage = truncateString(sanitized, maxLogErrorLen)

		slog.Error("clean failed",
			"instance_id", instanceID,
			"log_id", deployLog.ID,
			"error", cleanErr,
		)
	} else {
		instance.Status = models.StackStatusDraft
		instance.ErrorMessage = ""
		instance.LastDeployedAt = nil
		instance.StoppedAt = nil
		instance.CleanedAt = &now
		deployLog.Status = models.DeployLogSuccess

		slog.Info("clean succeeded",
			"instance_id", instanceID,
			"log_id", deployLog.ID,
		)
	}

	if !m.writeFinal(ctx, instance, deployLog, "clean") {
		m.logActions.Delete(deployLog.ID)
		// The instance stays (another operation owns it): no delete after
		// the clean.
		if shouldDelete {
			m.clearDeleteAfterClean(ctx, instanceID)
		}
		return
	}

	// deleted is true when the clean was the first step of a delete and the
	// instance row is gone now.
	deleted := false
	// The delete removes the follower rows: read the followers first, so
	// that they get the "instance.deleted" notification.
	target := models.NewNotificationTarget(instance)
	if cleanErr == nil && shouldDelete {
		target.FollowerIDs = m.followerIDs(instanceID)
	}
	if cleanErr != nil {
		m.broadcastStatusWithError(instanceID, models.StackStatusError, deployLog.ID, instance.ErrorMessage)
	} else if shouldDelete {
		var delErr error
		if m.txRunner != nil {
			delErr = database.DeleteInstanceWithOwnedDefinition(ctx, m.txRunner, instance)
		} else {
			delErr = m.instanceRepo.Delete(ctx, instanceID)
		}
		if delErr != nil {
			slog.Error("failed to delete instance after clean",
				"instance_id", instanceID, "error", delErr)
			m.clearDeleteAfterClean(ctx, instanceID)
			m.broadcastStatus(instanceID, models.StackStatusDraft, deployLog.ID)
		} else {
			deleted = true
			slog.Info("instance deleted after clean",
				"instance_id", instanceID, "log_id", deployLog.ID)
			// The dashboards of all users remove the row.
			m.broadcastInstanceDeleted(instanceID, deployLog.ID)
		}
	} else {
		m.broadcastStatus(instanceID, models.StackStatusDraft, deployLog.ID)
	}

	// metadata.operation=delete tells subscribers that delete-completed
	// follows, so a notifier can post one "deleted" message instead of two.
	cleanOpts := hookOpts{}
	if deleted {
		cleanOpts.Metadata = map[string]string{"operation": "delete"}
	}
	_ = m.fireDeployHook(m.shutdownCtx, hooks.EventCleanCompleted, instance, deployLog.ID, deployLog.StartedAt, cleanOpts)

	if cleanErr != nil {
		m.notifyInstance(target, "clean.error", "Cleanup failed", fmt.Sprintf("Cleanup of %s failed: %s", instance.Name, instance.ErrorMessage),
			m.triggerOpt(deployLog.ID))
	} else if deleted {
		message := fmt.Sprintf("Stack %s has been deleted", instance.Name)
		if trigger := m.triggerFor(deployLog.ID); trigger != nil && trigger.Type == hooks.TriggerCleanupPolicy && trigger.Name != "" {
			// The same text as the direct delete of a cleanup policy.
			message = fmt.Sprintf("Stack %s has been deleted by cleanup policy %q", instance.Name, trigger.Name)
		}
		m.notifyInstance(target, "instance.deleted", "Stack deleted", message, m.triggerOpt(deployLog.ID))
		// The same events as the API delete of a draft instance.
		_ = m.fireDeployHook(m.shutdownCtx, hooks.EventPostInstanceDelete, instance, deployLog.ID, deployLog.StartedAt, hookOpts{})
		_ = m.fireDeployHook(m.shutdownCtx, hooks.EventDeleteCompleted, instance, deployLog.ID, deployLog.StartedAt, hookOpts{})
	} else {
		notifType := "clean.completed"
		title := "Cleanup completed"
		message := fmt.Sprintf("Stack %s has been cleaned and returned to draft", instance.Name)
		// As for a policy stop (#651).
		if policy := m.cleanupPolicyTrigger(deployLog.ID); policy != nil {
			notifType = "cleanup.policy.clean"
			title = "Stack cleaned by a cleanup policy"
			message = policyActionMessage(instance.Name, "cleaned", policy) + " and returned to draft"
		}
		m.notifyInstance(models.NewNotificationTarget(instance), notifType, title, message, m.triggerOpt(deployLog.ID))
	}
}

// RollbackRequest contains everything needed to rollback a stack instance.
type RollbackRequest struct {
	Instance    *models.StackInstance
	Charts      []ChartDeployInfo
	TargetLogID string
	// TargetValues holds the merged values YAML per chart name from the
	// values snapshot of the target deploy log. When it is not empty, the
	// rollback installs these values (helm upgrade --install) instead of
	// going back one Helm revision.
	TargetValues map[string]string
	// TargetChartVersions holds chart name -> chart version recorded by the
	// target deploy. A chart without a recorded version uses the version of
	// its current chart config.
	TargetChartVersions map[string]string
	// TargetBranch is the branch of the target deploy. It is stored on the
	// rollback log. Empty: the instance branch is stored.
	TargetBranch string
	// TargetImageDigests is the image_digests column of the target deploy
	// log. It is stored on the rollback log, so a failed imageDigest lookup
	// after the rollback renders the digests that run now (#811).
	TargetImageDigests string
}

// Rollback starts an async rollback of a stack instance and returns the
// deployment log ID immediately.
//
// Without TargetValues each chart release is rolled back by one Helm
// revision. With TargetValues each chart is upgraded to the values snapshot
// of the target deploy (see rollbackToTarget). After a successful rollback the
// instance's LastDeployedValues hold the values that now run, so the deploy
// preview compares the stored overrides against the running values.
func (m *Manager) Rollback(ctx context.Context, req RollbackRequest) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", fmt.Errorf("request cancelled: %w", err)
	}
	if m.shuttingDown.Load() {
		return "", fmt.Errorf("server is shutting down")
	}
	if m.registry == nil {
		return "", fmt.Errorf("cluster registry is not configured")
	}

	clusterID, err := m.registry.ResolveClusterID(req.Instance.ClusterID)
	if err != nil {
		return "", fmt.Errorf("resolving cluster: %w", err)
	}
	helmExec, err := m.registry.GetHelmExecutor(clusterID)
	if err != nil {
		return "", fmt.Errorf("getting cluster clients: %w", err)
	}
	if helmExec == nil {
		return "", fmt.Errorf("getting cluster clients: helm executor is nil")
	}

	// The k8s client is optional for a rollback: it is used to clear a stuck
	// pending release before an upgrade and for readiness gating.
	k8sClient, k8sErr := m.registry.GetK8sClient(clusterID)
	if k8sErr != nil {
		slog.Warn("failed to get k8s client for rollback, skipping pending-release recovery and readiness gating",
			"cluster_id", clusterID, "error", k8sErr)
		k8sClient = nil
	}
	regCfg, regErr := m.registry.GetRegistryConfig(clusterID)
	if regErr != nil {
		slog.Warn("failed to get registry config for rollback, skipping registry login",
			"cluster_id", clusterID, "error", regErr)
		regCfg = nil
	}

	var target *rollbackTarget
	if len(req.TargetValues) > 0 {
		// The target rollback installs charts, so OCI registries need a login.
		target = &rollbackTarget{values: req.TargetValues, versions: req.TargetChartVersions, regCfg: regCfg}
	}

	// pre-rollback carries the same chart list as pre-deploy (name, version,
	// branch, image_tag), so a gate (for example a CI image gate) can check
	// the images that the rollback uses. Build it before the rollback log
	// exists, so the previous revision lookup does not see that log.
	var previousBranch, imageDigests string
	if target == nil {
		previousBranch, imageDigests = m.previousRevision(ctx, req.Instance.ID)
	} else {
		imageDigests = req.TargetImageDigests
	}
	preRollbackOpts := rollbackHookOpts(req, regCfg, previousBranch)

	logID := uuid.New().String()
	now := time.Now().UTC()

	deployLog := &models.DeploymentLog{
		ID:              logID,
		StackInstanceID: req.Instance.ID,
		Action:          models.DeployActionRollback,
		Status:          models.DeployLogRunning,
		ReplicaID:       m.replicaID,
		DeadlineAt:      m.operationDeadline(now, models.DeployActionRollback, helmExec, len(req.Charts)),
		StartedAt:       now,
		TargetLogID:     req.TargetLogID,
		Branch:          req.Instance.Branch,
		ImageDigests:    imageDigests,
	}
	m.logActions.Store(logID, deployLog.Action)
	if req.TargetBranch != "" {
		deployLog.Branch = req.TargetBranch
	} else if previousBranch != "" {
		deployLog.Branch = previousBranch
	}
	prevStatus, prevError := req.Instance.Status, req.Instance.ErrorMessage
	req.Instance.Status = models.StackStatusDeploying
	req.Instance.ErrorMessage = ""

	if m.txRunner != nil {
		if err := m.txRunner.RunInTx(ctx, func(repos database.TxRepos) error {
			if err := repos.DeploymentLog.Create(ctx, deployLog); err != nil {
				return fmt.Errorf("creating deployment log: %w", err)
			}
			if err := repos.StackInstance.UpdateColumns(ctx, req.Instance, models.InstanceLifecycleColumns...); err != nil {
				return fmt.Errorf("updating instance status: %w", err)
			}
			return nil
		}); err != nil {
			return "", err
		}
	} else {
		if err := m.logRepo.Create(ctx, deployLog); err != nil {
			return "", fmt.Errorf("creating deployment log: %w", err)
		}
		if err := m.instanceRepo.UpdateColumns(ctx, req.Instance, models.InstanceLifecycleColumns...); err != nil {
			return "", fmt.Errorf("updating instance status: %w", err)
		}
	}

	m.broadcastStatus(req.Instance.ID, models.StackStatusDeploying, logID)

	charts := make([]ChartDeployInfo, len(req.Charts))
	copy(charts, req.Charts)
	sort.Slice(charts, func(i, j int) bool {
		return charts[i].ChartConfig.DeployOrder < charts[j].ChartConfig.DeployOrder
	})

	// The pre-rollback hook fires in the goroutine (as pre-deploy does), with
	// progress streaming, so a long gate does not block the API response.
	m.rememberTrigger(ctx, logID)
	m.wg.Add(1)
	// #nosec G118 -- the rollback must outlive the HTTP request: the goroutine uses
	// m.shutdownCtx with its own time budget, and Shutdown waits for it (m.wg).
	go m.executeRollback(rollbackJob{
		helm:       helmExec,
		k8sClient:  k8sClient,
		instance:   *req.Instance,
		deployLog:  deployLog,
		charts:     charts,
		target:     target,
		hookOpts:   preRollbackOpts,
		prevStatus: prevStatus,
		prevError:  prevError,
	})

	return logID, nil
}

// executeRollback fires the pre-rollback hook, then rolls back each chart
// release by one Helm revision, or to the values of the target deploy when
// job.target is not nil. A nil job.k8sClient disables pending-release
// recovery and readiness gating.
func (m *Manager) executeRollback(job rollbackJob) {
	defer m.wg.Done()
	defer m.logTriggers.Delete(job.deployLog.ID)

	instanceID := job.instance.ID
	namespace := job.instance.Namespace
	deployLog := job.deployLog
	charts := job.charts
	k8sClient := job.k8sClient

	// Fire pre-rollback before acquiring the semaphore so a long-running gate
	// does not hold a concurrency slot. Progress lines go to the WebSocket
	// log and into the rollback log output.
	progress := newHookProgress(maxHookProgressLen)
	opts := job.hookOpts
	opts.OnProgress = func(line string) {
		m.broadcastLog(instanceID, deployLog.ID, line)
		progress.add(line)
	}
	preHook := m.firePreHook(hooks.EventPreRollback, &job.instance, deployLog, opts)
	allOutput := progress.String()
	if preHook.lost {
		// The watcher cancelled the hook call: another operation took the
		// instance. The hook error is the result of that cancel, not a
		// rejection. Do not restore the previous status.
		reason := rollbackCancelReason(preHook.status)
		m.finalizeRollbackCancelled(instanceID, deployLog, allOutput, reason)
		return
	}
	if preHook.err != nil {
		m.finalizeRollbackRejected(job, allOutput, preHook.err)
		return
	}

	// Another operation (a stop) during a long hook wins:
	// do not touch the releases or the instance. This check covers a hook
	// that answers before the next watcher poll of firePreHook.
	if owned, current := m.ownsAfterPreHook(instanceID, deployLog.ID); !owned {
		reason := rollbackCancelReason(current)
		m.finalizeRollbackCancelled(instanceID, deployLog, allOutput, reason)
		return
	}

	m.semaphore <- struct{}{}
	defer func() { <-m.semaphore }()
	if !m.extendDeadline(deployLog, job.helm, len(charts)) {
		return
	}

	_, _, finishSpan := startDeploySpan(context.Background(), "deployer.rollback", //nolint:gosec // G118: intentional — Helm operations must outlive HTTP request
		attribute.String("instance.id", instanceID),
		attribute.String("namespace", namespace),
		attribute.String("log.id", deployLog.ID),
	)

	var rollbackErr error
	defer func() { finishSpan(rollbackErr) }()

	helm, streaming := m.wrapStreaming(job.helm, instanceID, deployLog.ID)

	// As for a deploy: report pod problems while Helm and the readiness
	// wait run.
	podWatch := m.startPodEventWatch(podProblemListerFor(k8sClient), namespace, func(line string) {
		m.broadcastLog(instanceID, deployLog.ID, line)
	})

	var timeout time.Duration
	if helm != nil {
		timeout = helm.Timeout()
	} else {
		timeout = 5 * time.Minute
	}
	if job.target != nil {
		// One helm timeout per chart, as for a deploy.
		ctx, cancel := context.WithTimeout(m.shutdownCtx, deployBudget(timeout, len(charts)))
		defer cancel()
		output, applied, err := m.rollbackToTarget(ctx, helm, k8sClient, streaming, instanceID, job.instance.Name, deployLog, namespace, charts, job.target)
		rollbackErr = err
		readiness, siteURL := m.rollbackReadiness(k8sClient, instanceID, namespace, deployLog.ID, rollbackErr)
		podEventLines, podEvent := podWatch.stop()
		rollbackErr = withPodEvent(rollbackErr, podEvent)
		output = allOutput + output + podEventLines + readiness
		m.finalizeRollback(instanceID, deployLog, output, rollbackErr, applied, siteURL)
		return
	}

	ctx, cancel := context.WithTimeout(m.shutdownCtx, deployBudget(timeout, len(charts)))
	defer cancel()

	var rolledBack []ChartDeployInfo
	for _, chart := range charts {
		releaseName := chart.ChartConfig.ChartName

		slog.Info("rolling back chart",
			"instance_id", instanceID,
			"chart", releaseName,
			"namespace", namespace,
		)

		// A release left in pending-* blocks the rollback; remove the stuck
		// revision first (as deploy does). The removed revision was the one
		// to undo, so the rollback then goes to the now-current revision.
		recovered := false
		if k8sClient != nil {
			msg, recErr := recoverPendingRelease(ctx, helm, k8sClient.Clientset(), releaseName, namespace)
			if recErr != nil {
				allOutput += fmt.Sprintf("WARNING: %s\n", recErr.Error())
			} else if msg != "" {
				recovered = true
				allOutput += msg + "\n"
				m.broadcastLog(instanceID, deployLog.ID, msg)
			}
		}

		// Query Helm history to find the current revision, then roll back by one.
		revisions, err := helm.History(ctx, releaseName, namespace, 2)
		if err != nil {
			rollbackErr = fmt.Errorf("getting history for chart %q: %w", releaseName, err)
			allOutput += fmt.Sprintf("ERROR: %s\n", rollbackErr.Error())
			break
		}

		if len(revisions) == 0 || (len(revisions) < 2 && !recovered) {
			allOutput += fmt.Sprintf("=== Chart: %s === (skipped: only %d revision)\n", releaseName, len(revisions))
			continue
		}

		// Helm history returns revisions sorted ascending (oldest first).
		// With max=2 we get [previous, current]; index 0 is the rollback
		// target. After a pending revision was removed, the current revision
		// (the last one) is the target.
		targetRevision := revisions[0].Revision
		if recovered {
			targetRevision = revisions[len(revisions)-1].Revision
		}

		output, err := helm.Rollback(ctx, releaseName, namespace, targetRevision)
		allOutput += fmt.Sprintf("=== Chart: %s (→ rev %d) ===\n%s\n", releaseName, targetRevision, output)
		allOutput += podWatch.drain()
		if !streaming {
			m.broadcastLog(instanceID, deployLog.ID, output)
		}

		if err != nil {
			rollbackErr = fmt.Errorf("rolling back chart %q to revision %d: %w", releaseName, targetRevision, err)
			allOutput += fmt.Sprintf("ERROR: %s\n", rollbackErr.Error())
			break
		}
		rolledBack = append(rolledBack, chart)
	}

	// Collect the post-rollback values (helm get values). After a failure,
	// collect the charts that were already rolled back, so the deploy preview
	// compares against what runs.
	collect := charts
	if rollbackErr != nil {
		collect = rolledBack
	}
	running := m.collectChartValues(context.Background(), helm, namespace, collect) //nolint:gosec // G118: intentional — must outlive HTTP request
	readiness, siteURL := m.rollbackReadiness(k8sClient, instanceID, namespace, deployLog.ID, rollbackErr)
	podEventLines, podEvent := podWatch.stop()
	rollbackErr = withPodEvent(rollbackErr, podEvent)
	allOutput += podEventLines + readiness

	m.finalizeRollback(instanceID, deployLog, allOutput, rollbackErr, running, siteURL)
}

// collectChartValues returns the current user-supplied values YAML of each
// chart release (helm get values -o yaml), keyed by chart name. This is the
// same format as the deploy values snapshot. Releases whose values cannot be
// read are left out.
func (m *Manager) collectChartValues(ctx context.Context, helm HelmExecutor, namespace string, charts []ChartDeployInfo) map[string]string {
	values := make(map[string]string, len(charts))
	for _, chart := range charts {
		vals, err := helm.GetValues(ctx, chart.ChartConfig.ChartName, namespace, 0)
		if err != nil || strings.TrimSpace(vals) == "" {
			continue
		}
		values[chart.ChartConfig.ChartName] = vals
	}
	return values
}

// finalizeRollback updates the instance and deployment log with the final
// rollback status. On success, applied (chart name -> values YAML that now
// run) is merged into the instance's LastDeployedValues, and the merged
// values become the values snapshot of the rollback log.
func (m *Manager) finalizeRollback(instanceID string, deployLog *models.DeploymentLog, output string, rollbackErr error, applied map[string]string, siteURL string) {
	now := time.Now().UTC()
	ctx, cancel := m.finalWriteCtx()
	defer cancel()

	instance, err := m.instanceRepo.FindByID(ctx, instanceID)
	if err != nil {
		slog.Error("failed to find instance for rollback finalization",
			"instance_id", instanceID, "error", err)
		return
	}

	deployLog.Output = truncateString(output, maxOutputLen)
	deployLog.CompletedAt = &now

	// If another operation (stop, clean, deploy) started during the
	// rollback, keep its status (and stopped_at); only close the rollback log.
	if owned, current := m.ownsInstance(ctx, instanceID, deployLog.ID, models.StackStatusDeploying, models.StackStatusStabilizing); !owned {
		slog.Warn("finalizeRollback: another operation changed the instance, skipping instance update",
			"instance_id", instanceID, "current_status", current)
		m.finalizeRollbackCancelled(instanceID, deployLog, output,
			fmt.Sprintf("rollback result not applied to the instance: another operation changed it (status %s)", current))
		return
	}

	instance.PostDeployHookUntil = nil
	if rollbackErr != nil {
		sanitized := sanitizeDeployError(rollbackErr)
		instance.Status = models.StackStatusError
		instance.ErrorMessage = truncateString(sanitized, maxInstanceErrorLen)
		deployLog.Status = models.DeployLogError
		deployLog.ErrorMessage = truncateString(sanitized, maxLogErrorLen)
		// Charts that were upgraded before the error run their new values;
		// record them so the deploy preview compares against reality. The
		// failed log keeps no values snapshot.
		if len(applied) > 0 {
			instance.LastDeployedValues = mergeRunningValues(instance.LastDeployedValues, applied)
		}

		slog.Error("rollback failed",
			"instance_id", instanceID,
			"log_id", deployLog.ID,
			"error", rollbackErr,
		)
	} else {
		instance.Status = models.StackStatusRunning
		instance.ErrorMessage = ""
		instance.LastDeployedAt = &now
		// The instance runs again, so the cleaned period ends (cleaned_days).
		instance.CleanedAt = nil
		deployLog.Status = models.DeployLogSuccess

		if len(applied) > 0 {
			running := mergeRunningValues(instance.LastDeployedValues, applied)
			instance.LastDeployedValues = running
			deployLog.ValuesSnapshot = running
		}

		slog.Info("rollback succeeded",
			"instance_id", instanceID,
			"log_id", deployLog.ID,
		)
	}

	if !m.writeFinal(ctx, instance, deployLog, "rollback") {
		m.logActions.Delete(deployLog.ID)
		return
	}

	if rollbackErr != nil {
		m.broadcastStatusWithError(instanceID, models.StackStatusError, deployLog.ID, instance.ErrorMessage)
	} else {
		m.broadcastStatus(instanceID, models.StackStatusRunning, deployLog.ID)
	}

	hookCtx := m.shutdownCtx
	outcome := rollbackOutcomeSucceeded
	if rollbackErr != nil {
		outcome = rollbackOutcomeFailed
	}
	_ = m.fireDeployHook(hookCtx, hooks.EventRollbackCompleted, instance, deployLog.ID, deployLog.StartedAt, outcomeOpts(outcome))
	if rollbackErr == nil {
		_ = m.fireDeployHook(hookCtx, hooks.EventPostRollback, instance, deployLog.ID, deployLog.StartedAt, hookOpts{})
		m.notifyInstance(models.NewNotificationTarget(instance), "rollback.completed", "Rollback completed", fmt.Sprintf("Stack %s has been rolled back successfully", instance.Name),
			m.triggerOpt(deployLog.ID), notifier.WithSiteURL(siteURL))
	} else {
		m.notifyInstance(models.NewNotificationTarget(instance), "rollback.error", "Rollback failed", fmt.Sprintf("Rollback of %s failed: %s", instance.Name, instance.ErrorMessage),
			m.triggerOpt(deployLog.ID))
	}
}

// applyQuotasForDeploy applies the namespace ResourceQuota and LimitRange
// for a deploy or a rollback (applyNamespaceQuotas). A failure is not fatal:
// it is logged and returned as a WARNING line for the deploy log output.
// Success (also an empty quota, which applies nothing) returns "".
func (m *Manager) applyQuotasForDeploy(ctx context.Context, instanceID, namespace string) string {
	if err := m.applyNamespaceQuotas(ctx, instanceID, namespace); err != nil {
		slog.Warn("failed to apply resource quotas",
			"instance_id", instanceID,
			"namespace", namespace,
			"error", err,
		)
		return fmt.Sprintf("WARNING: failed to apply resource quotas: %s\n", err.Error())
	}
	return ""
}

// applyNamespaceQuotas fetches the quota config for the instance's cluster and
// applies ResourceQuota + LimitRange to the namespace via the K8s API.
func (m *Manager) applyNamespaceQuotas(ctx context.Context, instanceID, namespace string) error {
	clusterID, effectiveQuota, hasOverride, err := m.effectiveNamespaceQuota(ctx, instanceID)
	if err != nil {
		return err
	}

	// If the effective quota is completely empty, skip.
	if effectiveQuota.IsEmpty() {
		return nil
	}

	k8sClient, err := m.registry.GetK8sClient(clusterID)
	if err != nil {
		return fmt.Errorf("getting k8s client: %w", err)
	}
	if k8sClient == nil {
		return fmt.Errorf("k8s client is nil for cluster %s", clusterID)
	}

	if err := k8sClient.EnsureResourceQuota(ctx, namespace, effectiveQuota); err != nil {
		return fmt.Errorf("ensuring resource quota: %w", err)
	}
	if err := k8sClient.EnsureLimitRange(ctx, namespace, effectiveQuota); err != nil {
		return fmt.Errorf("ensuring limit range: %w", err)
	}

	slog.Info("applied resource quotas to namespace",
		"instance_id", instanceID,
		"namespace", namespace,
		"cluster_id", clusterID,
		"has_instance_override", hasOverride,
	)
	return nil
}

// ErrInvalidQuota wraps every effective quota validation error. Its message
// ("invalid resource quota: <field, value, source>") is user-safe, so
// sanitizeDeployError passes it through.
var ErrInvalidQuota = errors.New("invalid resource quota")

// effectiveNamespaceQuota returns the resolved cluster ID and the quota that
// applies to the instance namespace: the cluster quota (empty when none is
// configured or the lookup fails) merged with the instance override. It
// validates the merged quota (models.ValidateEffectiveQuota) and returns an
// ErrInvalidQuota error naming the field and its source when
// it is not valid, so a bad quota fails with a clear message instead of a
// Kubernetes API error.
func (m *Manager) effectiveNamespaceQuota(ctx context.Context, instanceID string) (string, *models.ResourceQuotaConfig, bool, error) {
	instance, err := m.instanceRepo.FindByID(ctx, instanceID)
	if err != nil {
		return "", nil, false, fmt.Errorf("finding instance: %w", err)
	}

	clusterID, err := m.registry.ResolveClusterID(instance.ClusterID)
	if err != nil {
		return "", nil, false, fmt.Errorf("resolving cluster: %w", err)
	}

	// Get cluster-level defaults. If none configured, start with an empty base.
	clusterQuota, err := m.quotaRepo.GetByClusterID(ctx, clusterID)
	if err != nil || clusterQuota == nil {
		clusterQuota = &models.ResourceQuotaConfig{}
	}

	var override *models.InstanceQuotaOverride
	if m.quotaOverrideRepo != nil {
		ov, overrideErr := m.quotaOverrideRepo.GetByInstanceID(ctx, instanceID)
		if overrideErr == nil && ov != nil {
			override = ov
		}
	}

	if err := models.ValidateEffectiveQuota(clusterQuota, override); err != nil {
		return clusterID, nil, override != nil, fmt.Errorf("%w: %w", ErrInvalidQuota, err)
	}
	return clusterID, mergeQuotaOverride(clusterQuota, override), override != nil, nil
}

// mergeQuotaOverride applies per-instance overrides on top of cluster defaults.
// Non-empty override fields replace the cluster default; empty/nil fields fall
// back to the cluster value. See models.MergeQuotaOverride.
func mergeQuotaOverride(cluster *models.ResourceQuotaConfig, override *models.InstanceQuotaOverride) *models.ResourceQuotaConfig {
	return models.MergeQuotaOverride(cluster, override)
}

// truncateString returns s truncated to maxLen characters. If truncation
// occurs, the last three characters are replaced with "..." to signal that
// the string was cut.
func truncateString(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	if maxLen <= 3 {
		return s[:maxLen]
	}
	return s[:maxLen-3] + "..."
}

// uninstallWaitMargin is the time that a stop keeps after the helm --wait of
// one release, so that helm ends with its own timeout error instead of being
// killed when the stop context ends.
const uninstallWaitMargin = 10 * time.Second

// uninstallWaitTimeout returns the --timeout of one helm uninstall in a stop:
// the time left in ctx minus uninstallWaitMargin, at most
// defaultUninstallTimeout, at least one second. Without a deadline it returns
// defaultUninstallTimeout.
func uninstallWaitTimeout(ctx context.Context) time.Duration {
	dl, ok := ctx.Deadline()
	if !ok {
		return defaultUninstallTimeout
	}
	t := time.Until(dl) - uninstallWaitMargin
	if t > defaultUninstallTimeout {
		return defaultUninstallTimeout
	}
	if t < time.Second {
		return time.Second
	}
	return t
}
