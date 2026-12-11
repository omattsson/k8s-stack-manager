// Package main provides the entry point for the backend API service.
// It handles configuration loading, database setup, and HTTP server initialization.
package main

import (
	"backend/internal/api/middleware"
	"backend/internal/config"
	"backend/internal/ctxutil"
	"backend/internal/deployer"
	"backend/internal/health"
	"backend/internal/hooks"
	"backend/internal/leader"
	"backend/internal/models"
	"backend/internal/notifier"
	"backend/internal/podstream"
	"backend/internal/replica"
	"backend/internal/scheduler"
	"backend/internal/sessionstore"
	"backend/internal/telemetry"
	"backend/internal/websocket"
	"context"
	"log/slog"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"backend/internal/api/handlers"
	"backend/internal/cluster"

	"github.com/google/uuid"
	"k8s.io/client-go/tools/clientcmd"
)

const (
	defaultShutdownTimeout = 5 * time.Second
	// streamShutdownBudget is the time that the stream sessions get to close
	// and write their end audit entries, apart from the shutdown timeout.
	streamShutdownBudget = 10 * time.Second
	// auditWriteShutdownBudget bounds the wait for asynchronous audit writes.
	auditWriteShutdownBudget = 10 * time.Second
)

// must logs a fatal error and exits if err is non-nil.
// Used to reduce repetitive error-checking boilerplate during startup.
func must(name string, err error) {
	if err != nil {
		slog.Error("Failed to create "+name, "error", err)
		os.Exit(1)
	}
}

// @title           Backend API
// @version         1.0
// @description     This is the API documentation for the backend service
// @host            localhost:8081
// @BasePath        /
// @schemes         http https
// @produce         json
// @consumes        json

// @securityDefinitions.apikey BearerAuth
// @in header
// @name Authorization
// @description JWT Bearer token (format: "Bearer <token>")

// @securityDefinitions.apikey ApiKeyAuth
// @in header
// @name X-API-Key
// @description API key (format: "sk_<key>")
func main() {
	// Load configuration.
	cfg, err := config.LoadConfig()
	if err != nil {
		slog.Error("Failed to load configuration", "error", err)
		os.Exit(1)
	}
	// LOG_LEVEL. Validate already rejected an invalid value.
	if level, err := cfg.Logging.SlogLevel(); err == nil {
		slog.SetLogLoggerLevel(level)
	}

	if cfg.CORS.AllowedOrigins == "" || cfg.CORS.AllowedOrigins == "*" {
		slog.Warn("CORS wildcard mode: cookie-based refresh tokens require an explicit CORS_ALLOWED_ORIGINS when frontend runs on a different origin")
	}

	// Initialize OpenTelemetry (no-op when OTEL_ENABLED=false).
	tel, err := telemetry.Init(cfg.Otel)
	if err != nil {
		slog.Error("Failed to initialize OpenTelemetry", "error", err)
		os.Exit(1)
	}
	setupOTelLogging(tel, cfg.Logging)

	// Leader election. With LEADER_ELECTION_ENABLED=true, startup fails
	// here when the process does not run in a Kubernetes pod.
	elector, err := leader.NewInCluster(leaderConfig(cfg.LeaderElection))
	must("leader election", err)

	// Database + generic repository.
	repo, mysqlGormDB, err := initDatabase(cfg)
	must("database", err)

	// Health checker.
	healthChecker := health.New()
	healthChecker.AddCheck("database", func(ctx context.Context) error {
		return repo.Ping(ctx)
	})
	healthChecker.SetReady(true)

	// WebSocket hub.
	hub := websocket.NewHub()
	go hub.Run()

	// Domain-specific repositories.
	repos, err := initRepositories(cfg, mysqlGormDB)
	must("domain repositories", err)

	// WebSocket fan-out between replicas (WS_FANOUT_ENABLED). Each hub send
	// also writes a ws_events row; a poller delivers the rows of the other
	// replicas to the local clients. Disabled: no database writes.
	wsFanout, wsEventCleanup := buildWSFanout(cfg, hub, repos.WSEvent)
	wsFanout.Start()

	// Register database/sql pool metrics with OTel after repositories are available.
	if cfg.Otel.Enabled || cfg.Otel.MetricsEnabled {
		sqlDB, dbErr := mysqlGormDB.DB()
		if dbErr == nil {
			if metricsErr := telemetry.StartDBMetrics(sqlDB); metricsErr != nil {
				slog.Warn("Failed to register DB pool metrics", "error", metricsErr)
			}
		}
		if metricsErr := telemetry.StartBusinessMetrics(
			repos.StackInstance,
			repos.User,
			repos.StackTemplate,
			repos.Cluster,
		); metricsErr != nil {
			slog.Warn("Failed to register business metrics", "error", metricsErr)
		}
		if metricsErr := telemetry.StartLeaderMetric(elector.IsLeader); metricsErr != nil {
			slog.Warn("Failed to register leader metric", "error", metricsErr)
		}
	}

	// Domain services (git, cluster, deployer, hooks, etc.).
	svc, err := buildDomainServices(cfg, repos, hub, healthChecker)
	must("domain services", err)

	// Heartbeat of this process (every replica). The leader treats a
	// process without a fresh heartbeat as stopped and ends its operations.
	svc.Heartbeat.Start()

	// Session store for token blocklist and OIDC state.
	sessStore := buildSessionStore(cfg.SessionStore.Backend, mysqlGormDB)

	// HTTP handlers.
	hs, err := buildHandlers(cfg, repos, svc, sessStore, hub)
	must("handlers", err)

	// Close revoked WebSocket connections that this replica did not revoke
	// itself (revoke on another replica, token blocklist). Stops on hub
	// shutdown.
	// The open port-forward sessions also get the access re-check (instance,
	// current role, cluster switch).
	hub.SetRevocableAccessChecker(handlers.NewStreamAccessChecker(
		repos.StackInstance, repos.User, repos.Cluster, cfg.Stream))
	hub.StartRevalidation(websocket.DefaultRevalidateInterval,
		handlers.NewWebSocketRevocationChecker(sessStore, repos.User, repos.APIKey))

	// Router.
	router, rateLimiters := buildRouter(cfg, hs, routerDeps{
		HealthChecker: healthChecker,
		Hub:           hub,
		SessionStore:  sessStore,
		Repos:         repos,
		Svc:           svc,
	})
	defer rateLimiters.Stop()

	// Leader-only background workers (TTL reaper, expiry warner, cleanup
	// scheduler, monitors, pollers, k8s watcher). Only the leader replica
	// runs them; readiness does not depend on leadership.
	workers := buildLeaderWorkers(svc, hs, repos, hub, leader.DefaultStopTimeout)
	if wsEventCleanup != nil {
		workers.Group.Add(*wsEventCleanup)
	}
	if logRetention := buildLogRetention(cfg, repos); logRetention != nil {
		workers.Group.Add(*logRetention)
	}
	leaderRun := startLeaderElection(elector, workers.Group)

	// HTTP server.
	srvs, err := startHTTPServer(router, cfg, tel)
	if err != nil {
		slog.Error("Failed to start server", "error", err)
		os.Exit(1)
	}

	// Wait for interrupt signal.
	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit
	slog.Info("Shutting down server...")

	shutdownTimeout := cfg.Server.ShutdownTimeout
	if shutdownTimeout == 0 {
		shutdownTimeout = defaultShutdownTimeout
	}

	gracefulShutdown(srvs, shutdownTimeout, shutdownDeps{
		telemetry:        tel,
		leader:           leaderRun,
		cleanupScheduler: svc.CleanupScheduler,
		deployManager:    svc.DeployManager,
		clusterNames:     svc.ClusterNames,
		templateRefs:     svc.TemplateRefs,
		heartbeat:        svc.Heartbeat,
		hub:              hub,
		streams:          hs.Streams,
		execStreams:      hs.ExecStreams,
		wsFanout:         wsFanout,
		clusterRegistry:  svc.ClusterRegistry,
		sessionStore:     sessStore,
		dashboardHandler: hs.Dashboard,
		notifier:         svc.LifecycleNotifier,
		repo:             repo,
	})
}

// shutdownDeps holds all dependencies that need to be stopped during graceful shutdown.
type shutdownDeps struct {
	telemetry        *telemetry.Telemetry
	leader           *leaderRuntime // nil: no leader workers to stop
	cleanupScheduler *scheduler.Scheduler
	deployManager    *deployer.Manager
	clusterNames     *hooks.ClusterNameResolver // nil: no hooks, actions or notification channels
	templateRefs     *hooks.TemplateResolver    // nil: no hooks or actions
	heartbeat        *replica.Heartbeat         // nil: no heartbeat repository
	hub              *websocket.Hub
	streams          *podstream.Manager // nil: no stream sessions
	execStreams      *podstream.Manager // nil: no exec sessions
	wsFanout         *websocket.Fanout  // nil: fan-out disabled
	clusterRegistry  *cluster.Registry
	sessionStore     sessionstore.SessionStore
	dashboardHandler *handlers.DashboardHandler
	notifier         *notifier.Notifier
	repo             models.Repository
}

// gracefulShutdown stops all services in the correct order.
func gracefulShutdown(srvs *servers, timeout time.Duration, deps shutdownDeps) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	// 1. Stop HTTP servers — no new requests.
	if err := srvs.Main.Shutdown(ctx); err != nil {
		slog.Error("Server forced to shutdown", "error", err)
	}
	// http.Server.Shutdown does not close hijacked connections: close the
	// port-forward tunnels (1001) and wait for their goroutines.
	if deps.streams != nil || deps.execStreams != nil {
		// Its own budget: the sessions write their end audit entries while
		// they stop, and the database closes at the end of this function. The
		// shared timeout may already be used up by the HTTP server shutdown.
		streamCtx, streamCancel := ctxutil.Detach(context.Background(), streamShutdownBudget)
		// Both managers close their sessions at once.
		var wg sync.WaitGroup
		for _, m := range []*podstream.Manager{deps.streams, deps.execStreams} {
			if m == nil {
				continue
			}
			wg.Add(1)
			go func(m *podstream.Manager) {
				defer wg.Done()
				if err := m.Shutdown(streamCtx); err != nil {
					slog.Error("Stream sessions did not stop in time", "kind", m.Kind(), "error", err)
				}
			}(m)
		}
		wg.Wait()
		streamCancel()
	}
	if srvs.Pprof != nil {
		if err := srvs.Pprof.Shutdown(ctx); err != nil {
			slog.Error("Pprof server forced to shutdown", "error", err)
		}
	}
	if srvs.Metrics != nil {
		if err := srvs.Metrics.Shutdown(ctx); err != nil {
			slog.Error("Metrics server forced to shutdown", "error", err)
		}
	}

	// Right after the servers: let the running audit writes (middleware,
	// sign-in) finish, with a budget of their own. A late write runs inline.
	auditCtx, auditCancel := context.WithTimeout(context.Background(), auditWriteShutdownBudget)
	if err := middleware.WaitAuditWrites(auditCtx); err != nil {
		slog.Warn("Audit writes still running at shutdown", "error", err)
	}
	auditCancel()

	// 2. Stop producers of deploy work: the leader workers (TTL reaper,
	//    cleanup scheduler, monitors, pollers, watcher), then release the
	//    lease so another replica takes over. Then cancel manual cleanup runs.
	if deps.leader != nil {
		deps.leader.Shutdown(timeout)
	}
	if deps.cleanupScheduler != nil {
		deps.cleanupScheduler.Stop()
	}

	// 3. Now safe to wait for in-flight deploys. Then stop the heartbeat
	//    and delete its row: the operations of this process have ended.
	deps.deployManager.Shutdown()
	deps.heartbeat.Stop(timeout)
	deps.clusterNames.Stop()
	deps.templateRefs.Stop()

	// 4. Stop remaining services. The fan-out writes its queued rows
	//    before the hub and the database close.
	deps.wsFanout.Stop()
	deps.hub.Shutdown()
	if err := deps.clusterRegistry.Close(); err != nil {
		slog.Warn("Failed to close the cluster registry", "error", err)
	}
	if deps.notifier != nil {
		deps.notifier.Stop()
	}
	if deps.sessionStore != nil {
		deps.sessionStore.Stop()
	}
	if deps.dashboardHandler != nil {
		deps.dashboardHandler.Stop()
	}

	// 5. Flush OTel spans/metrics/logs AFTER all services stop,
	//    so telemetry from graceful shutdown is captured.
	if deps.telemetry != nil {
		if err := deps.telemetry.Shutdown(ctx); err != nil {
			slog.Error("Failed to shutdown OpenTelemetry", "error", err)
		}
	}

	// 6. Close data layer.
	if closeErr := deps.repo.Close(); closeErr != nil {
		slog.Error("Failed to close repository", "error", closeErr)
	}

	slog.Info("Server exited gracefully")
}

// registryPasswordCounter is implemented by the cluster repository.
type registryPasswordCounter interface {
	CountRegistryPasswordsWithoutKey(ctx context.Context) (cleartext, encrypted int, err error)
}

// warnPlaintextRegistryPasswords logs how many clusters store a registry
// password that the backend cannot use without KUBECONFIG_ENCRYPTION_KEY. It
// never logs the values.
func warnPlaintextRegistryPasswords(clusterRepo models.ClusterRepository) {
	counter, ok := clusterRepo.(registryPasswordCounter)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), instanceBackfillTimeout)
	defer cancel()
	cleartext, encrypted, err := counter.CountRegistryPasswordsWithoutKey(ctx)
	if err != nil {
		slog.Warn("Could not check for plaintext registry passwords", "error", err)
		return
	}
	if cleartext > 0 {
		slog.Warn("Clusters store a registry password in plaintext or in an older encrypted format. Set KUBECONFIG_ENCRYPTION_KEY, then set the registry password of these clusters again. A value that the backend cannot decrypt is ignored.",
			"clusters", cleartext)
	}
	if encrypted > 0 {
		slog.Warn("Clusters store an encrypted registry password, but KUBECONFIG_ENCRYPTION_KEY is not set. The backend ignores these passwords. Set the same key again, or set the passwords again.",
			"clusters", encrypted)
	}
}

// channelSecretStatser is implemented by the notification channel repository.
type channelSecretStatser interface {
	ChannelSecretStats(ctx context.Context) (models.ChannelSecretStats, error)
}

// warnChannelSecrets logs how many notification channels store a secret or a
// webhook URL in plaintext, or store a value that the backend cannot decrypt.
// It logs counts only, never the values.
func warnChannelSecrets(repo models.NotificationChannelRepository, keySet bool) {
	stats, ok := repo.(channelSecretStatser)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), instanceBackfillTimeout)
	defer cancel()
	st, err := stats.ChannelSecretStats(ctx)
	if err != nil {
		slog.Warn("Could not check the notification channel secrets", "error", err)
		return
	}
	if st.PlaintextSecrets > 0 {
		if keySet {
			slog.Warn("Notification channels store a signing secret in plaintext. The next save of each channel encrypts it.",
				"channels", st.PlaintextSecrets)
		} else {
			slog.Warn("Notification channels store a signing secret in plaintext. Set KUBECONFIG_ENCRYPTION_KEY, then set the secret of these channels again.",
				"channels", st.PlaintextSecrets)
		}
	}
	if st.MaybeCipherSecrets > 0 {
		slog.Warn("Notification channels store a secret that may be ciphertext of an older version. If KUBECONFIG_ENCRYPTION_KEY was removed, set it again; otherwise ignore this.",
			"channels", st.MaybeCipherSecrets)
	}
	if st.UnreadableSecrets > 0 {
		if keySet {
			slog.Warn("Notification channels store a secret that the backend cannot decrypt. Deliveries of these channels fail. Set the secret of these channels again.",
				"channels", st.UnreadableSecrets)
		} else {
			slog.Warn("Notification channels store an encrypted secret, but KUBECONFIG_ENCRYPTION_KEY is not set. The backend ignores these secrets and deliveries of these channels fail until the same key is set again, or the secret is removed (\"secret\": \"\").",
				"channels", st.UnreadableSecrets)
		}
	}
	if st.UnreadableURLs > 0 {
		if keySet {
			slog.Warn("Notification channels store a webhook URL that the backend cannot decrypt. Deliveries of these channels fail. Set the URL again.",
				"channels", st.UnreadableURLs)
		} else {
			slog.Warn("Notification channels store an encrypted webhook URL, but KUBECONFIG_ENCRYPTION_KEY is not set. Deliveries of these channels fail until the same key is set or the URL is set again.",
				"channels", st.UnreadableURLs)
		}
	}
	if st.PlaintextURLs > 0 {
		if keySet {
			slog.Info("Notification channels store the webhook URL in plaintext. Any save of the channel encrypts it.",
				"channels", st.PlaintextURLs)
		} else {
			slog.Warn("Notification channels store the webhook URL in plaintext, because KUBECONFIG_ENCRYPTION_KEY is not set.",
				"channels", st.PlaintextURLs)
		}
	}
}

// ensureDefaultCluster auto-creates a default cluster from KUBECONFIG_PATH
// when no clusters exist yet. This provides a migration path for existing
// single-cluster setups.
func ensureDefaultCluster(clusterRepo models.ClusterRepository, instanceRepo models.StackInstanceRepository, cfg *config.Config) {
	// One bounded startup context for the cluster check, the create and the
	// backfill (#656).
	ctx, cancel := context.WithTimeout(context.Background(), instanceBackfillTimeout)
	defer cancel()

	clusters, err := clusterRepo.List(ctx)
	if err != nil {
		slog.Error("Failed to list clusters for default cluster check", "error", err)
		return
	}
	if len(clusters) > 0 {
		return
	}
	if cfg.Deployment.KubeconfigPath == "" {
		return
	}

	// Extract the API server URL from the kubeconfig so the auto-created
	// default cluster satisfies the Validate() requirement.
	apiServerURL := extractAPIServerURL(cfg.Deployment.KubeconfigPath)
	if apiServerURL == "" {
		slog.Warn("Cannot auto-create default cluster: unable to determine API server URL from kubeconfig",
			"kubeconfig_path", cfg.Deployment.KubeconfigPath)
		return
	}

	defaultCluster := &models.Cluster{
		ID:             uuid.New().String(),
		Name:           "default",
		Description:    "Auto-created from KUBECONFIG_PATH",
		KubeconfigPath: cfg.Deployment.KubeconfigPath,
		APIServerURL:   apiServerURL,
		IsDefault:      true,
		HealthStatus:   models.ClusterUnreachable,
	}
	if createErr := clusterRepo.Create(ctx, defaultCluster); createErr != nil {
		slog.Error("Failed to auto-create default cluster", "error", createErr)
		return
	}
	slog.Info("auto-created default cluster from KUBECONFIG_PATH",
		"cluster_id", defaultCluster.ID,
		"kubeconfig_path", cfg.Deployment.KubeconfigPath,
		"api_server_url", apiServerURL,
	)

	// Backfill: persist the new default cluster ID onto any existing
	// StackInstance records that have an empty ClusterID, so they won't
	// implicitly follow whatever happens to be the default later.
	backfillInstanceClusterIDs(ctx, instanceRepo, defaultCluster.ID)
}

// instanceBackfillTimeout bounds the startup default cluster check, its
// create and the backfill of the default cluster ID (#656).
const instanceBackfillTimeout = 2 * time.Minute

// backfillInstanceClusterIDs sets the given clusterID on all stack instances
// that currently have an empty ClusterID. It lists all instances and filters
// in-memory so that migration is straightforward.
func backfillInstanceClusterIDs(ctx context.Context, instanceRepo models.StackInstanceRepository, clusterID string) {
	instances, err := instanceRepo.List(ctx)
	if err != nil {
		slog.Warn("Failed to list instances for cluster ID backfill", "error", err)
		return
	}

	backfilledCount := 0
	for i := range instances {
		inst := &instances[i]
		if inst.ClusterID != "" {
			continue
		}

		inst.ClusterID = clusterID
		if updateErr := instanceRepo.UpdateColumns(ctx, inst, "cluster_id"); updateErr != nil {
			if ctx.Err() != nil {
				// Every later update fails too: log once.
				slog.Error("Cluster ID backfill stopped", "error", updateErr)
				break
			}
			slog.Error("Failed to backfill cluster ID on instance",
				"instance_id", inst.ID,
				"error", updateErr,
			)
			continue
		}
		backfilledCount++
	}

	if backfilledCount > 0 {
		slog.Info("Backfilled default cluster ID on existing instances",
			"cluster_id", clusterID,
			"count", backfilledCount,
		)
	}
}

// extractAPIServerURL reads the kubeconfig file and returns the API server URL
// from the current context. Returns empty string if the URL cannot be determined.
func extractAPIServerURL(kubeconfigPath string) string {
	restCfg, err := clientcmd.BuildConfigFromFlags("", kubeconfigPath)
	if err != nil {
		slog.Warn("Failed to parse kubeconfig for API server URL", "path", kubeconfigPath, "error", err)
		return ""
	}
	return restCfg.Host
}
