// Package config provides configuration loading and validation for the application.
// It handles environment variables, default values, and config validation for all components.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"backend/internal/gitprovider"

	"github.com/joho/godotenv"
)

const (
	defaultMaxOpenConns int32 = 25
	// Same as defaultMaxOpenConns: with fewer idle slots the pool closed and
	// reopened about 100 connections per second in the load test.
	defaultMaxIdleConns    int32 = 25
	defaultConnMaxLifetime       = 5 * time.Minute
	defaultReadTimeout           = 10 * time.Second
	// defaultWriteTimeout is 0 (disabled at the server level) because per-write
	// deadlines are enforced in the WebSocket write pump (websocket/client.go).
	// A non-zero server-level write timeout would prematurely terminate idle
	// WebSocket connections.
	defaultWriteTimeout    = time.Duration(0)
	defaultIdleTimeout     = 30 * time.Second
	defaultShutdownTimeout = 30 * time.Second
)

// CORSSameOrigin is the CORS_ALLOWED_ORIGINS value that allows no
// cross-origin request: only the web UI on the same host can call the API.
const CORSSameOrigin = "same-origin"

// CORSConfig holds CORS configuration. AllowedOrigins (CORS_ALLOWED_ORIGINS)
// is "*" (all origins, development only; the code default), CORSSameOrigin,
// or a comma-separated list of origins.
type CORSConfig struct {
	AllowedOrigins string
}

// Entries returns the comma-separated entries of AllowedOrigins, trimmed,
// without empty entries. The CORS middleware and the WebSocket origin check
// read the setting through this method.
func (c CORSConfig) Entries() []string {
	var entries []string
	for _, e := range strings.Split(c.AllowedOrigins, ",") {
		if e = strings.TrimSpace(e); e != "" {
			entries = append(entries, e)
		}
	}
	return entries
}

// AllowsAllOrigins reports whether every origin may call the API: no entry
// (the middleware treats an empty value as "*") or the single entry "*".
func (c CORSConfig) AllowsAllOrigins() bool {
	entries := c.Entries()
	return len(entries) == 0 || (len(entries) == 1 && entries[0] == "*")
}

// SameOriginOnly reports whether the setting is the single entry
// CORSSameOrigin.
func (c CORSConfig) SameOriginOnly() bool {
	entries := c.Entries()
	return len(entries) == 1 && entries[0] == CORSSameOrigin
}

// Validate checks that "*" and "same-origin" are not mixed with other
// entries: in a list they would be compared as literal origins and never
// match.
func (c CORSConfig) Validate() error {
	entries := c.Entries()
	if len(entries) < 2 {
		return nil
	}
	for _, e := range entries {
		if e == "*" || e == CORSSameOrigin {
			return fmt.Errorf("CORS_ALLOWED_ORIGINS: %q must be the only value, got %q", e, c.AllowedOrigins)
		}
	}
	return nil
}

// maxRefreshReuseGrace caps REFRESH_REUSE_GRACE. The grace window only has to
// cover concurrent refresh requests; a long window weakens replay detection.
const maxRefreshReuseGrace = 5 * time.Minute

// AuthConfig holds authentication and authorization configuration.
type AuthConfig struct {
	JWTSecret               string
	JWTExpiration           time.Duration
	AccessTokenExpiration   time.Duration
	RefreshTokenExpiration  time.Duration
	SessionIdleTimeout      time.Duration
	SessionMaxLifetime      time.Duration // Absolute session lifetime; rotation never extends a session beyond it.
	RefreshReuseGrace       time.Duration // A just-rotated refresh token still gets an access token this long; 0 disables.
	LoginCacheTTL           time.Duration
	AdminUsername           string
	AdminPassword           string
	DefaultBranch           string
	MaxRefreshTokensPerUser int
	APIKeyMaxLifetimeDays   int // 0 means no limit; must not be negative.
	SelfRegistration        bool
	SecureCookies           bool
	CookieSameSite          string // "strict" (default), "lax", or "none"
}

// GitProviderConfig holds Git provider configuration.
type GitProviderConfig struct {
	AzureDevOpsPAT            string
	AzureDevOpsDefaultOrg     string
	GitHubToken               string
	GitLabToken               string
	GitLabBaseURL             string
	GitHubAllowedRepositories []string

	// AzureDevOpsAuth selects the Azure DevOps credential: "pat" (default,
	// AZURE_DEVOPS_PAT) or "workload-identity" (an Entra ID token from
	// AZURE_CLIENT_ID, AZURE_TENANT_ID and AZURE_FEDERATED_TOKEN_FILE).
	AzureDevOpsAuth string
}

// NamespaceRoleBindingSpec describes a RoleBinding that the deployer applies
// to every stack namespace, binding an out-of-namespace ServiceAccount to a
// pre-existing ClusterRole. Used to grant centrally-deployed add-ons
// (refresh-db, backup operators, etc.) per-namespace permissions without
// requiring a cluster-wide binding.
//
// Mirrors deployer.NamespaceRoleBindingSpec (same shape, decoupled because
// deployer doesn't import config); main.go translates between the two when
// constructing the deploy manager.
type NamespaceRoleBindingSpec struct {
	ClusterRoleName         string `json:"clusterRole"`
	ServiceAccountName      string `json:"serviceAccountName"`
	ServiceAccountNamespace string `json:"serviceAccountNamespace"`
	// RoleBindingName is the metadata.name in the target stack namespace.
	// Optional — defaults to ClusterRoleName when empty.
	RoleBindingName string `json:"roleBindingName,omitempty"`
}

// DeploymentConfig holds deployment-related configuration for Helm operations.
type DeploymentConfig struct {
	DeploymentTimeout         time.Duration
	ClusterHealthPollInterval time.Duration
	// K8sClientQPS and K8sClientBurst (K8S_CLIENT_QPS, K8S_CLIENT_BURST) are
	// the client-side request limit of each cluster client; 0 = the default
	// of k8s.ClientOptions.
	K8sClientQPS   float64
	K8sClientBurst int
	// HelmHistoryMax (HELM_HISTORY_MAX, see ParseHelmHistoryMax) is passed as
	// --history-max to helm upgrade --install and helm rollback; 0 = no flag,
	// so the Helm default (10) applies.
	HelmHistoryMax int
	HelmBinary     string
	KubeconfigPath string
	// InClusterFallbackKubeconfig (IN_CLUSTER_FALLBACK_KUBECONFIG) is for
	// local development only: outside a pod, an in-cluster cluster uses this
	// kubeconfig for the Kubernetes client and Helm. Empty (default): an
	// in-cluster cluster outside a pod is unreachable (#582).
	InClusterFallbackKubeconfig string
	KubeconfigEncryptionKey     string
	// WildcardTLSSourceNamespace + WildcardTLSSourceSecret point at a pre-existing
	// TLS secret that is copied into each stack namespace before chart install
	// (so ingresses can reference it). When WildcardTLSSourceSecret is empty, the
	// feature is disabled. Used for local development with a pre-existing wildcard
	// TLS secret.
	WildcardTLSSourceNamespace string
	WildcardTLSSourceSecret    string
	WildcardTLSTargetSecret    string

	// NamespaceRoleBindings is a list of RoleBinding specifications applied
	// to every stack namespace at pre-install time. Each entry binds a
	// (presumably out-of-namespace) ServiceAccount to a ClusterRole that
	// must already exist on the cluster. Standard pattern for letting a
	// centrally-deployed add-on (refresh-db, a backup operator, etc.) do
	// work inside stack namespaces with least-privilege RBAC. Sourced from
	// the NAMESPACE_ROLE_BINDINGS_JSON env var as a JSON array; empty
	// disables the feature.
	NamespaceRoleBindings []NamespaceRoleBindingSpec

	// NamespaceLabels are extra labels that the deployer sets on every stack
	// namespace, in addition to managed-by=k8s-stack-manager. Sourced from
	// NAMESPACE_LABELS (comma-separated key=value pairs, see
	// ParseNamespaceLabels); nil = no extra labels.
	NamespaceLabels map[string]string

	// AllowedChartRepos are the chart repository URL prefixes that chart
	// configs may use (ALLOWED_CHART_REPOS, see ParseAllowedChartRepos);
	// nil = every chart source is allowed.
	AllowedChartRepos []string

	// ImageDigestRegistries are the registry hosts (host[:port]) that the
	// imageDigest values template function may contact besides the registry
	// of the target cluster (IMAGE_DIGEST_REGISTRIES, see
	// ParseImageDigestRegistries); nil = the cluster registry only.
	ImageDigestRegistries []string

	// StackAccess is the namespace-scoped access of the backend
	// (STACK_ACCESS_CLUSTER_ROLE, STACK_ACCESS_SERVICE_ACCOUNT, see
	// ParseStackAccess); empty = off.
	StackAccess StackAccessConfig

	// HooksConfigFile points at a JSON file describing outbound webhook
	// subscriptions (for lifecycle events) and registered named actions. When
	// empty, the server starts with hooks disabled — no dispatcher or action
	// registry is created, lifecycle events are no-ops, and the /actions/{name}
	// route returns 503. See internal/hooks/configfile.go for the schema.
	HooksConfigFile string

	// StabilizeTimeout is how long to wait for pods to become ready after
	// Helm charts succeed. 0 disables readiness gating (legacy behavior).
	StabilizeTimeout      time.Duration
	StabilizePollInterval time.Duration
	MaxConcurrentDeploys  int32
}

// OIDCConfig holds OpenID Connect configuration for external SSO authentication.
type OIDCConfig struct {
	StateTTL      time.Duration
	ProviderURL   string
	ClientID      string
	ClientSecret  string
	RedirectURL   string
	RoleClaim     string
	GroupsClaim   string // empty turns the team group sync off (#120)
	Scopes        []string
	AdminRoles    []string
	DevOpsRoles   []string
	Enabled       bool
	AutoProvision bool
	LocalAuth     bool
}

// Validate checks OIDCConfig when OIDC is enabled.
func (c *OIDCConfig) Validate() error {
	if !c.Enabled {
		return nil
	}
	if c.ProviderURL == "" {
		return errors.New("OIDC_PROVIDER_URL is required when OIDC is enabled")
	}
	if c.ClientID == "" {
		return errors.New("OIDC_CLIENT_ID is required when OIDC is enabled")
	}
	if c.RedirectURL == "" {
		return errors.New("OIDC_REDIRECT_URL is required when OIDC is enabled")
	}
	return nil
}

// SessionStoreConfig holds configuration for the persistent session store
// (token blocklist and OIDC state).
type SessionStoreConfig struct {
	Backend string // "mysql" (default), "memory"
}

// OtelConfig holds OpenTelemetry configuration for distributed tracing, metrics, and logging.
type OtelConfig struct {
	// 8-byte aligned fields first
	SampleRate float64
	// String fields
	Endpoint    string
	ServiceName string
	MetricsAddr string // env: METRICS_ADDR (default: ":9090")
	// Bool fields
	Enabled        bool
	MetricsEnabled bool // env: METRICS_ENABLED (default: false)
}

// LeaderElectionConfig holds the settings for the election of the replica
// that runs the leader-only background workers.
type LeaderElectionConfig struct {
	// 8-byte aligned fields first
	LeaseDuration time.Duration // env: LEADER_ELECTION_LEASE_DURATION (default 15s)
	RenewDeadline time.Duration // env: LEADER_ELECTION_RENEW_DEADLINE (default 10s)
	RetryPeriod   time.Duration // env: LEADER_ELECTION_RETRY_PERIOD (default 2s)
	// String fields
	LeaseName string // env: LEADER_ELECTION_LEASE_NAME (default "k8s-stack-manager-workers")
	Namespace string // env: LEADER_ELECTION_NAMESPACE, else POD_NAMESPACE, else the service account namespace file
	Identity  string // env: POD_NAME, else the host name
	// Bool fields
	Enabled bool // env: LEADER_ELECTION_ENABLED (default false: this process is always the leader)
}

// Validate checks the leader election settings when election is enabled.
func (c *LeaderElectionConfig) Validate() error {
	if !c.Enabled {
		return nil
	}
	if c.LeaseName == "" {
		return errors.New("LEADER_ELECTION_LEASE_NAME is required when leader election is enabled")
	}
	if c.Namespace == "" {
		return errors.New("LEADER_ELECTION_NAMESPACE (or POD_NAMESPACE) is required when leader election is enabled and the service account namespace file is not available")
	}
	if c.Identity == "" {
		return errors.New("POD_NAME (or a host name) is required when leader election is enabled")
	}
	if c.LeaseDuration < time.Second {
		return errors.New("LEADER_ELECTION_LEASE_DURATION must be at least 1s")
	}
	if c.RenewDeadline <= 0 || c.RetryPeriod <= 0 {
		return errors.New("LEADER_ELECTION_RENEW_DEADLINE and LEADER_ELECTION_RETRY_PERIOD must be greater than zero")
	}
	if c.LeaseDuration <= c.RenewDeadline {
		return errors.New("LEADER_ELECTION_LEASE_DURATION must be greater than LEADER_ELECTION_RENEW_DEADLINE")
	}
	// client-go needs renew deadline > 1.2 x retry period (jitter factor).
	if c.RenewDeadline*10 <= c.RetryPeriod*12 {
		return errors.New("LEADER_ELECTION_RENEW_DEADLINE must be greater than 1.2 x LEADER_ELECTION_RETRY_PERIOD")
	}
	return nil
}

// WSFanoutConfig holds the settings for the WebSocket fan-out between
// replicas (table ws_events).
type WSFanoutConfig struct {
	PollInterval time.Duration // env: WS_FANOUT_POLL_INTERVAL (default 500ms)
	Retention    time.Duration // env: WS_FANOUT_RETENTION (default 5m)
	Enabled      bool          // env: WS_FANOUT_ENABLED (default false: one process, no ws_events writes)
}

// Validate checks the fan-out settings when fan-out is enabled.
func (c *WSFanoutConfig) Validate() error {
	if !c.Enabled {
		return nil
	}
	if c.PollInterval < 50*time.Millisecond || c.PollInterval > time.Minute {
		return errors.New("WS_FANOUT_POLL_INTERVAL must be between 50ms and 1m")
	}
	if c.Retention < time.Minute {
		return errors.New("WS_FANOUT_RETENTION must be at least 1m")
	}
	return nil
}

// Config holds all configuration for the application
//
//nolint:govet // Struct field alignment has been optimized for better memory usage
type Config struct {
	// Group larger structs with time.Duration fields first
	Database DatabaseConfig
	Server   ServerConfig
	Auth     AuthConfig
	// Then string and simple field structs
	OIDC OIDCConfig
	// Then string and simple field structs
	App          AppConfig
	CORS         CORSConfig
	Logging      LogConfig
	GitProvider  GitProviderConfig
	Deployment   DeploymentConfig
	Otel         OtelConfig
	SessionStore SessionStoreConfig

	// LeaderElection selects the replica that runs the background workers.
	LeaderElection LeaderElectionConfig

	// WSFanout shares WebSocket messages between replicas.
	WSFanout WSFanoutConfig
	// Retention is the age limit of the log tables (leader worker log-retention).
	Retention RetentionConfig
	// Stream holds the settings of the port-forward tunnels.
	Stream StreamConfig
	// Audit holds the audit log settings.
	Audit AuditConfig

	// Branding holds the display values of the web UI (title, logo, favicon).
	Branding BrandingConfig
}

// AppConfig holds application-wide configuration
type AppConfig struct {
	Name        string
	Environment string
	// PublicURL (APP_PUBLIC_URL) is the public base URL of the web UI, an
	// https URL without a trailing slash (see ParsePublicURL). Empty: the
	// notification channel cards have no link to the instance page.
	PublicURL string
	// maxInstanceTTLDaysErr is the parse error of MAX_INSTANCE_TTL_DAYS.
	// Validate returns it, so an invalid value stops the start.
	maxInstanceTTLDaysErr     error
	DefaultInstanceTTLMinutes int
	// MaxInstanceTTLDays (MAX_INSTANCE_TTL_DAYS, default 30) is the maximum
	// TTL of an instance and the maximum distance of a stop time from now.
	MaxInstanceTTLDays int
	Debug              bool
	EnableSwagger      bool
	// UniqueInstanceNames (UNIQUE_INSTANCE_NAMES) makes an instance name
	// unique on its cluster. Turn it on when Ingress hosts use
	// {{.InstanceName}}: two stacks with the same name claim the same host.
	UniqueInstanceNames bool
}

// DatabaseConfig holds database-specific configuration
//
//nolint:govet // Struct field alignment has been optimized for time.Duration and string fields
type DatabaseConfig struct {
	// 8-byte aligned fields first
	ConnMaxLifetime time.Duration
	// String fields (8-byte on 64-bit systems)
	Host     string
	Port     string
	User     string
	Password string
	DBName   string
	// 4-byte aligned fields
	MaxOpenConns int32
	MaxIdleConns int32
	// Add padding field to maintain 8-byte alignment
	_ [4]byte
}

// ServerConfig holds HTTP server configuration
//
//nolint:govet // Struct field alignment has been optimized for time.Duration fields
type ServerConfig struct {
	// 8-byte aligned fields first
	ReadTimeout time.Duration
	// WriteTimeout is 0 (disabled) at the server level. Per-write deadlines are
	// enforced inside the WebSocket write pump (websocket/client.go), so a
	// server-level write timeout must be disabled to prevent premature
	// termination of idle WebSocket connections. Standard REST handlers complete
	// quickly in practice, but setting WriteTimeout to 0 does mean slow or
	// stalled clients can hold a connection indefinitely. Operators who want
	// protection against slow clients should set SERVER_WRITE_TIMEOUT to a
	// positive value (e.g. 30s); per-handler context deadlines can also be applied.
	WriteTimeout    time.Duration
	IdleTimeout     time.Duration
	ShutdownTimeout time.Duration
	// PprofMutexFraction is PPROF_MUTEX_FRACTION: runtime.SetMutexProfileFraction
	// (0 = off). Read only when PPROF_ENABLED=true.
	PprofMutexFraction int
	// PprofBlockRate is PPROF_BLOCK_RATE in nanoseconds: runtime.SetBlockProfileRate
	// (0 = off). Read only when PPROF_ENABLED=true.
	PprofBlockRate int
	// String fields (8-byte on 64-bit systems)
	Host      string
	Port      string
	PprofAddr string
	// pprofErr is the first parse error of the PPROF_* profile settings;
	// Validate returns it.
	pprofErr error
	// TrustedProxies are the IPs and CIDR ranges that may set the client IP
	// with X-Forwarded-For or X-Real-IP (TRUSTED_PROXIES, see
	// ParseTrustedProxies); nil = no proxy is trusted.
	TrustedProxies []string
	// 4-byte fields
	RateLimit      int32
	LoginRateLimit int32
	// 1-byte fields
	HealthVerbose bool
	PprofEnabled  bool
}

// LogConfig holds logging configuration
type LogConfig struct {
	// Level is LOG_LEVEL: debug, info, warn (or warning) or error. main
	// applies it to the default slog logger.
	Level string
}

// SlogLevel parses Level (case-insensitive). An empty Level is info.
func (c LogConfig) SlogLevel() (slog.Level, error) {
	switch strings.ToLower(strings.TrimSpace(c.Level)) {
	case "", "info":
		return slog.LevelInfo, nil
	case "debug":
		return slog.LevelDebug, nil
	case "warn", "warning":
		return slog.LevelWarn, nil
	case "error":
		return slog.LevelError, nil
	default:
		return slog.LevelInfo, fmt.Errorf("invalid LOG_LEVEL %q: use debug, info, warn or error", c.Level)
	}
}

// Validate checks if the configuration is valid
func (c *Config) Validate() error {
	if err := c.App.Validate(); err != nil {
		return fmt.Errorf("app config: %w", err)
	}

	if _, err := c.Logging.SlogLevel(); err != nil {
		return err
	}

	if err := c.Database.Validate(); err != nil {
		return fmt.Errorf("database config: %w", err)
	}

	if err := c.Server.Validate(); err != nil {
		return fmt.Errorf("server config: %w", err)
	}

	if c.Auth.JWTSecret != "" || c.Auth.AdminPassword != "" {
		if err := c.Auth.Validate(); err != nil {
			return fmt.Errorf("auth config: %w", err)
		}
	}

	switch c.GitProvider.AzureDevOpsAuth {
	case "", "pat", "workload-identity":
	default:
		return fmt.Errorf("AZURE_DEVOPS_AUTH must be \"pat\" or \"workload-identity\", got %q", c.GitProvider.AzureDevOpsAuth)
	}

	if err := c.CORS.Validate(); err != nil {
		return err
	}
	if c.CORS.AllowsAllOrigins() && c.App.Environment == "production" {
		slog.Warn("CORS_ALLOWED_ORIGINS allows every origin (\"*\") in production; set \"same-origin\" or a list of origins")
	}

	if qps := c.Deployment.K8sClientQPS; qps < 0 || math.IsNaN(qps) || math.IsInf(qps, 0) || c.Deployment.K8sClientBurst < 0 {
		return fmt.Errorf("K8S_CLIENT_QPS and K8S_CLIENT_BURST must be finite numbers >= 0 (0 = default), got %v and %d",
			c.Deployment.K8sClientQPS, c.Deployment.K8sClientBurst)
	}

	switch key := c.Deployment.KubeconfigEncryptionKey; {
	case key == "":
		slog.Warn("KUBECONFIG_ENCRYPTION_KEY is not set: the backend refuses cluster credentials (kubeconfig_data, registry_password) and notification channel secrets; notification channel webhook URLs are stored in plaintext; use kubeconfig_path")
	case len(key) < 16:
		slog.Warn("KUBECONFIG_ENCRYPTION_KEY is shorter than 16 characters: the backend uses it, but it is weak; use 32 or more random characters")
	}

	if c.OIDC.Enabled {
		if err := c.OIDC.Validate(); err != nil {
			return fmt.Errorf("OIDC config: %w", err)
		}
	}

	if err := c.LeaderElection.Validate(); err != nil {
		return fmt.Errorf("leader election config: %w", err)
	}

	if err := c.Branding.Validate(); err != nil {
		return fmt.Errorf("branding config: %w", err)
	}

	if err := c.WSFanout.Validate(); err != nil {
		return fmt.Errorf("WebSocket fan-out config: %w", err)
	}
	// The fan-out marks its rows with the replica identity (as the leader
	// election does) to skip its own rows.
	if c.WSFanout.Enabled && c.LeaderElection.Identity == "" {
		return errors.New("WebSocket fan-out config: POD_NAME (or a host name) is required when WS_FANOUT_ENABLED is true")
	}

	if err := c.Retention.Validate(); err != nil {
		return fmt.Errorf("log retention config: %w", err)
	}

	if err := c.Stream.Validate(); err != nil {
		return fmt.Errorf("stream config: %w", err)
	}

	if err := c.GitProvider.Validate(); err != nil {
		return fmt.Errorf("git provider config: %w", err)
	}

	return nil
}

// Validate checks Git provider configuration without exposing secret values.
func (c *GitProviderConfig) Validate() error {
	githubConfig := gitprovider.GitHubConfig{AllowedRepositories: c.GitHubAllowedRepositories}
	if err := githubConfig.Validate(); err != nil {
		return errors.New("GITHUB_ALLOWED_REPOSITORIES contains an invalid repository")
	}
	if c.GitHubToken != "" && len(c.GitHubAllowedRepositories) == 0 {
		return errors.New("GITHUB_ALLOWED_REPOSITORIES is required when GITHUB_TOKEN is set")
	}
	gitLabBaseURL, err := gitprovider.NormalizeGitLabBaseURL(c.GitLabBaseURL)
	if err != nil {
		return fmt.Errorf("GITLAB_BASE_URL is invalid: %w", err)
	}
	c.GitLabBaseURL = gitLabBaseURL
	return nil
}

func (c *AppConfig) Validate() error {
	if c.Name == "" {
		return errors.New("name is required")
	}

	if c.Environment == "" {
		return errors.New("environment is required")
	}

	if c.maxInstanceTTLDaysErr != nil {
		return c.maxInstanceTTLDaysErr
	}
	publicURL, err := ParsePublicURL(c.PublicURL)
	if err != nil {
		return err
	}
	c.PublicURL = publicURL
	if maxMinutes := c.MaxInstanceTTLDays * 24 * 60; c.MaxInstanceTTLDays > 0 && c.DefaultInstanceTTLMinutes > maxMinutes {
		return fmt.Errorf("DEFAULT_INSTANCE_TTL_MINUTES (%d) must not exceed MAX_INSTANCE_TTL_DAYS (%d days, %d minutes)",
			c.DefaultInstanceTTLMinutes, c.MaxInstanceTTLDays, maxMinutes)
	}

	return nil
}

func (c *DatabaseConfig) Validate() error {
	if c.Host == "" {
		return errors.New("host is required")
	}

	if c.Port == "" {
		return errors.New("port is required")
	}

	if c.User == "" {
		return errors.New("user is required")
	}

	if c.DBName == "" {
		return errors.New("database name is required")
	}

	if c.MaxOpenConns <= 0 {
		return errors.New("max open connections must be positive")
	}

	if c.MaxIdleConns <= 0 {
		return errors.New("max idle connections must be positive")
	}

	if c.ConnMaxLifetime <= 0 {
		return errors.New("connection max lifetime must be positive")
	}

	return nil
}

// HTTPSameSite returns the net/http SameSite constant for the configured CookieSameSite value.
func (c *AuthConfig) HTTPSameSite() http.SameSite {
	switch strings.ToLower(c.CookieSameSite) {
	case "lax":
		return http.SameSiteLaxMode
	case "none":
		return http.SameSiteNoneMode
	default:
		return http.SameSiteStrictMode
	}
}

func (c *AuthConfig) Validate() error {
	if c.JWTSecret == "" {
		return errors.New("jwt_secret is required")
	}

	if len(c.JWTSecret) < 16 {
		return errors.New("jwt_secret must be at least 16 characters")
	}

	if c.JWTExpiration <= 0 {
		return errors.New("jwt_expiration must be positive")
	}

	if c.AccessTokenExpiration <= 0 {
		return errors.New("access_token_expiration must be positive")
	}

	if c.RefreshTokenExpiration <= 0 {
		return errors.New("refresh_token_expiration must be positive")
	}

	if c.SessionIdleTimeout <= 0 {
		return errors.New("session_idle_timeout must be positive")
	}

	if c.AccessTokenExpiration > c.SessionIdleTimeout {
		return errors.New("access_token_expiration must not exceed session_idle_timeout")
	}

	if c.SessionMaxLifetime < c.AccessTokenExpiration {
		return errors.New("session_max_lifetime must be at least access_token_expiration")
	}

	if c.RefreshReuseGrace < 0 || c.RefreshReuseGrace > maxRefreshReuseGrace {
		return fmt.Errorf("refresh_reuse_grace must be between 0 and %s", maxRefreshReuseGrace)
	}

	if c.MaxRefreshTokensPerUser < 0 {
		return errors.New("max_refresh_tokens_per_user must be non-negative")
	}

	if c.APIKeyMaxLifetimeDays < 0 {
		return errors.New("api_key_max_lifetime_days must be non-negative (0 = no limit)")
	}

	switch strings.ToLower(c.CookieSameSite) {
	case "strict", "lax", "none", "":
		// valid
	default:
		return fmt.Errorf("cookie_samesite must be strict, lax, or none (got %q)", c.CookieSameSite)
	}

	if strings.EqualFold(c.CookieSameSite, "none") && !c.SecureCookies {
		return errors.New("cookie_samesite=none requires secure_cookies=true")
	}

	return nil
}

func (c *ServerConfig) Validate() error {
	if c.pprofErr != nil {
		return c.pprofErr
	}

	if c.Port == "" {
		return errors.New("port is required")
	}

	if c.ReadTimeout <= 0 {
		return errors.New("read timeout must be positive")
	}

	// WriteTimeout of 0 is valid — it disables the server-level write timeout
	// (per-write deadlines are handled in the WebSocket write pump instead).
	if c.WriteTimeout < 0 {
		return errors.New("write timeout must be non-negative (0 to disable)")
	}

	if c.IdleTimeout <= 0 {
		return errors.New("idle timeout must be positive")
	}

	return nil
}

// MySQLSessionParams sets the session variables of every MySQL connection.
// The driver (go-sql-driver/mysql) runs `SET <name>=<value>` for each DSN
// parameter it does not know, on every new connection of the pool. A `SET`
// statement after connecting reached only one pooled connection (#706).
//   - sql_mode: the MySQL 8.0/8.4 default, explicitly, so the mode does not
//     depend on the server configuration (a managed database can differ).
//     Most connections already ran with it, and the integration tests run
//     against it.
//   - time_zone: UTC, the same as loc=UTC on the client side.
//   - foreign_key_checks: on.
//
// Values are URL-encoded: %27 is ', %2C is , and %2B is + (a plain + would
// decode to a space).
const MySQLSessionParams = "&sql_mode=%27ONLY_FULL_GROUP_BY%2CSTRICT_TRANS_TABLES%2CNO_ZERO_IN_DATE%2CNO_ZERO_DATE%2CERROR_FOR_DIVISION_BY_ZERO%2CNO_ENGINE_SUBSTITUTION%27" +
	"&time_zone=%27%2B00%3A00%27" +
	"&foreign_key_checks=1"

// DSN returns the database connection string
func (c *DatabaseConfig) DSN() string {
	// Use a builder for better performance and readability
	var b strings.Builder

	b.WriteString(c.User)

	if c.Password != "" {
		b.WriteByte(':')
		b.WriteString(c.Password)
	}

	b.WriteString("@tcp(")
	b.WriteString(c.Host)
	b.WriteByte(':')
	b.WriteString(c.Port)
	b.WriteByte(')')
	b.WriteByte('/')
	b.WriteString(c.DBName)
	// interpolateParams: one round trip per query instead of prepare, execute
	// and close (safe with utf8mb4).
	b.WriteString("?charset=utf8mb4&parseTime=True&loc=UTC&interpolateParams=true")
	b.WriteString(MySQLSessionParams)

	if c.MaxOpenConns > 0 {
		b.WriteString("&maxAllowedPacket=0") // Let server control packet size
	}

	return b.String()
}

// LoadConfig loads configuration from environment variables
func LoadConfig() (*Config, error) {
	if err := loadDotEnv(); err != nil {
		return nil, err
	}

	cfg := &Config{
		App:      loadAppConfig(),
		Database: loadDatabaseConfig(),
		Server:   loadServerConfig(),
		CORS: CORSConfig{
			AllowedOrigins: getEnv("CORS_ALLOWED_ORIGINS", "*"),
		},
		Logging: LogConfig{
			Level: getEnv("LOG_LEVEL", "info"),
		},
		Auth:         loadAuthConfig(),
		GitProvider:  loadGitProviderConfig(),
		Deployment:   loadDeploymentConfig(),
		OIDC:         loadOIDCConfig(),
		Otel:         loadOtelConfig(),
		SessionStore: SessionStoreConfig{Backend: strings.TrimSpace(strings.ToLower(getEnv("SESSION_STORE", "mysql")))},
	}
	cfg.LeaderElection = loadLeaderElectionConfig()
	cfg.WSFanout = loadWSFanoutConfig()
	cfg.Retention = loadRetentionConfig()
	cfg.Stream = loadStreamConfig()
	cfg.Branding = loadBrandingConfig()

	audit, err := ParseAuditConfig(getEnv("AUDIT_LOG_STDOUT", ""))
	if err != nil {
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}
	cfg.Audit = audit

	nsLabels, err := ParseNamespaceLabels(getEnv("NAMESPACE_LABELS", ""))
	if err != nil {
		return nil, fmt.Errorf("invalid configuration: NAMESPACE_LABELS: %w", err)
	}
	cfg.Deployment.NamespaceLabels = nsLabels

	chartRepos, err := ParseAllowedChartRepos(getEnv("ALLOWED_CHART_REPOS", ""))
	if err != nil {
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}
	cfg.Deployment.AllowedChartRepos = chartRepos

	digestRegistries, err := ParseImageDigestRegistries(getEnv("IMAGE_DIGEST_REGISTRIES", ""))
	if err != nil {
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}
	cfg.Deployment.ImageDigestRegistries = digestRegistries

	helmHistoryMax, err := ParseHelmHistoryMax(getEnv("HELM_HISTORY_MAX", ""))
	if err != nil {
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}
	cfg.Deployment.HelmHistoryMax = helmHistoryMax

	trustedProxies, err := ParseTrustedProxies(getEnv("TRUSTED_PROXIES", ""))
	if err != nil {
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}
	cfg.Server.TrustedProxies = trustedProxies

	stackAccess, err := ParseStackAccess(getEnv("STACK_ACCESS_CLUSTER_ROLE", ""), getEnv("STACK_ACCESS_SERVICE_ACCOUNT", ""))
	if err != nil {
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}
	cfg.Deployment.StackAccess = stackAccess

	// Validate the configuration
	if err := cfg.Validate(); err != nil {
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}

	return cfg, nil
}

// loadDotEnv loads the .env file if it exists.
func loadDotEnv() error {
	envFile := os.Getenv("ENV_FILE")
	if envFile == "" {
		envFile = ".env"
	}

	// #nosec G703 -- ENV_FILE is set by the operator of the process, not by a request.
	if _, err := os.Stat(envFile); err == nil {
		if err := godotenv.Load(envFile); err != nil {
			return fmt.Errorf("error loading %s: %w", envFile, err)
		}
	}
	return nil
}

func loadAppConfig() AppConfig {
	maxTTLDays, maxTTLDaysErr := ParseMaxInstanceTTLDays(getEnv("MAX_INSTANCE_TTL_DAYS", ""))
	return AppConfig{
		Name:                      getEnv("APP_NAME", "backend-api"),
		Environment:               getEnv("GO_ENV", "development"),
		PublicURL:                 getEnv("APP_PUBLIC_URL", ""),
		DefaultInstanceTTLMinutes: int(getEnvInt32("DEFAULT_INSTANCE_TTL_MINUTES", 0)),
		Debug:                     getEnvBool("APP_DEBUG", true),
		EnableSwagger:             getEnvBool("ENABLE_SWAGGER", false),
		UniqueInstanceNames:       getEnvBool("UNIQUE_INSTANCE_NAMES", false),
		MaxInstanceTTLDays:        maxTTLDays,
		maxInstanceTTLDaysErr:     maxTTLDaysErr,
	}
}

func loadDatabaseConfig() DatabaseConfig {
	return DatabaseConfig{
		Host:            getEnv("DB_HOST", "localhost"),
		Port:            getEnv("DB_PORT", "3306"),
		User:            getEnv("DB_USER", "root"),
		Password:        getEnv("DB_PASSWORD", ""),
		DBName:          getEnv("DB_NAME", "app"),
		MaxOpenConns:    getEnvInt32("DB_MAX_OPEN_CONNS", defaultMaxOpenConns),
		MaxIdleConns:    getEnvInt32("DB_MAX_IDLE_CONNS", defaultMaxIdleConns),
		ConnMaxLifetime: getEnvDuration("DB_CONN_MAX_LIFETIME", defaultConnMaxLifetime),
	}
}

func loadServerConfig() ServerConfig {
	c := ServerConfig{
		Host:            getEnv("SERVER_HOST", ""),
		Port:            getEnv("SERVER_PORT", "8081"),
		ReadTimeout:     getEnvDuration("SERVER_READ_TIMEOUT", defaultReadTimeout),
		WriteTimeout:    getEnvDuration("SERVER_WRITE_TIMEOUT", defaultWriteTimeout),
		IdleTimeout:     getEnvDuration("SERVER_IDLE_TIMEOUT", defaultIdleTimeout),
		ShutdownTimeout: getEnvDuration("SERVER_SHUTDOWN_TIMEOUT", defaultShutdownTimeout),
		RateLimit:       getEnvInt32("RATE_LIMIT", 100),
		LoginRateLimit:  getEnvInt32("LOGIN_RATE_LIMIT", 10),
		HealthVerbose:   getEnvBool("HEALTH_VERBOSE", false),
		PprofEnabled:    getEnvBool("PPROF_ENABLED", false),
		PprofAddr:       getEnv("PPROF_ADDR", "127.0.0.1:6060"),
	}
	if c.PprofEnabled {
		var err1, err2 error
		c.PprofMutexFraction, err1 = parseNonNegativeEnvInt("PPROF_MUTEX_FRACTION")
		c.PprofBlockRate, err2 = parseNonNegativeEnvInt("PPROF_BLOCK_RATE")
		c.pprofErr = errors.Join(err1, err2)
	}
	return c
}

// parseNonNegativeEnvInt reads an integer >= 0 from the environment. An
// unset or empty variable gives 0.
func parseNonNegativeEnvInt(key string) (int, error) {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return 0, nil
	}
	v, err := strconv.Atoi(value)
	if err != nil || v < 0 {
		return 0, fmt.Errorf("%s %q must be a whole number >= 0", key, value)
	}
	return v, nil
}

func loadAuthConfig() AuthConfig {
	jwtExp := getEnvDuration("JWT_EXPIRATION", 24*time.Hour)
	accessExp := getEnvDuration("ACCESS_TOKEN_EXPIRATION", 15*time.Minute)

	return AuthConfig{
		JWTSecret:               getEnv("JWT_SECRET", ""),
		JWTExpiration:           jwtExp,
		AccessTokenExpiration:   accessExp,
		RefreshTokenExpiration:  getEnvDuration("REFRESH_TOKEN_EXPIRATION", 168*time.Hour),
		SessionIdleTimeout:      getEnvDuration("SESSION_IDLE_TIMEOUT", 30*time.Minute),
		SessionMaxLifetime:      getEnvDuration("SESSION_MAX_LIFETIME", 12*time.Hour),
		RefreshReuseGrace:       getEnvDuration("REFRESH_REUSE_GRACE", 30*time.Second),
		LoginCacheTTL:           getEnvDuration("LOGIN_CACHE_TTL", 30*time.Second),
		AdminUsername:           getEnv("ADMIN_USERNAME", "admin"),
		AdminPassword:           getEnv("ADMIN_PASSWORD", ""),
		SelfRegistration:        getEnvBool("SELF_REGISTRATION", false),
		DefaultBranch:           getEnv("DEFAULT_BRANCH", "master"),
		MaxRefreshTokensPerUser: int(getEnvInt32("MAX_REFRESH_TOKENS_PER_USER", 10)),
		// Default 0 = no limit. Set to a positive value (e.g. 365) to enforce max API key lifetime.
		// Intentionally not defaulting to 365 to avoid breaking existing deployments.
		APIKeyMaxLifetimeDays: int(getEnvInt32("API_KEY_MAX_LIFETIME_DAYS", 0)),
		SecureCookies:         getEnvBool("SECURE_COOKIES", false),
		CookieSameSite:        getEnv("COOKIE_SAMESITE", "strict"),
	}
}

func loadGitProviderConfig() GitProviderConfig {
	return GitProviderConfig{
		AzureDevOpsPAT:            getEnv("AZURE_DEVOPS_PAT", ""),
		AzureDevOpsDefaultOrg:     getEnv("AZURE_DEVOPS_DEFAULT_ORG", ""),
		GitHubToken:               getEnv("GITHUB_TOKEN", ""),
		GitLabToken:               getEnv("GITLAB_TOKEN", ""),
		GitLabBaseURL:             getEnv("GITLAB_BASE_URL", ""),
		GitHubAllowedRepositories: parseGitHubAllowedRepositories(getEnv("GITHUB_ALLOWED_REPOSITORIES", "")),
		AzureDevOpsAuth:           getEnv("AZURE_DEVOPS_AUTH", "pat"),
	}
}

func parseGitHubAllowedRepositories(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}

	entries := strings.Split(raw, ",")
	allowed := make([]string, 0, len(entries))
	seen := make(map[string]struct{}, len(entries))
	for _, entry := range entries {
		normalized := strings.ToLower(strings.TrimSpace(entry))
		if _, exists := seen[normalized]; exists {
			continue
		}
		seen[normalized] = struct{}{}
		allowed = append(allowed, normalized)
	}
	return allowed
}

func loadDeploymentConfig() DeploymentConfig {
	// Operation-specific behaviour (database refresh, snapshot restore, etc.)
	// lives in out-of-process extension subscribers — see internal/hooks and
	// EXTENDING.md. HOOKS_CONFIG_FILE points at the JSON file describing them.
	return DeploymentConfig{
		HelmBinary:                  getEnv("HELM_BINARY", "helm"),
		KubeconfigPath:              getEnv("KUBECONFIG_PATH", getEnv("KUBECONFIG", "")),
		InClusterFallbackKubeconfig: getEnv("IN_CLUSTER_FALLBACK_KUBECONFIG", ""),
		KubeconfigEncryptionKey:     getEnv("KUBECONFIG_ENCRYPTION_KEY", ""),
		DeploymentTimeout:           getEnvDuration("DEPLOYMENT_TIMEOUT", 10*time.Minute),
		ClusterHealthPollInterval:   getEnvDuration("CLUSTER_HEALTH_POLL_INTERVAL", 60*time.Second),
		K8sClientQPS:                getEnvFloat64("K8S_CLIENT_QPS", 50),
		K8sClientBurst:              int(getEnvInt32("K8S_CLIENT_BURST", 100)),
		StabilizeTimeout:            getEnvDuration("DEPLOY_STABILIZE_TIMEOUT", 5*time.Minute),
		StabilizePollInterval:       getEnvDuration("DEPLOY_STABILIZE_POLL_INTERVAL", 5*time.Second),
		MaxConcurrentDeploys:        getEnvInt32("MAX_CONCURRENT_DEPLOYS", 5),
		WildcardTLSSourceNamespace:  getEnv("WILDCARD_TLS_SOURCE_NAMESPACE", ""),
		WildcardTLSSourceSecret:     getEnv("WILDCARD_TLS_SOURCE_SECRET", ""),
		WildcardTLSTargetSecret:     getEnv("WILDCARD_TLS_TARGET_SECRET", ""),
		NamespaceRoleBindings:       parseNamespaceRoleBindings(getEnv("NAMESPACE_ROLE_BINDINGS_JSON", "")),
		HooksConfigFile:             getEnv("HOOKS_CONFIG_FILE", ""),
	}
}

// parseNamespaceRoleBindings decodes the NAMESPACE_ROLE_BINDINGS_JSON env var
// into a list of specs. Empty value disables the feature; malformed JSON or
// entries missing required fields are logged and skipped (the deployer will
// log + skip incomplete specs at apply time too — defense in depth).
func parseNamespaceRoleBindings(raw string) []NamespaceRoleBindingSpec {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil
	}
	var specs []NamespaceRoleBindingSpec
	if err := json.Unmarshal([]byte(raw), &specs); err != nil {
		slog.Warn("NAMESPACE_ROLE_BINDINGS_JSON is not valid JSON — disabling feature", "error", err)
		return nil
	}
	out := make([]NamespaceRoleBindingSpec, 0, len(specs))
	for i, s := range specs {
		if s.ClusterRoleName == "" || s.ServiceAccountName == "" || s.ServiceAccountNamespace == "" {
			slog.Warn(
				"NAMESPACE_ROLE_BINDINGS_JSON entry missing required field — skipping",
				"index", i,
				"required", "clusterRole + serviceAccountName + serviceAccountNamespace",
			)
			continue
		}
		out = append(out, s)
	}
	return out
}

func loadOIDCConfig() OIDCConfig {
	return OIDCConfig{
		Enabled:       getEnvBool("OIDC_ENABLED", false),
		ProviderURL:   getEnv("OIDC_PROVIDER_URL", ""),
		ClientID:      getEnv("OIDC_CLIENT_ID", ""),
		ClientSecret:  getEnv("OIDC_CLIENT_SECRET", ""),
		RedirectURL:   getEnv("OIDC_REDIRECT_URL", ""),
		Scopes:        parseCSV(getEnv("OIDC_SCOPES", "openid,profile,email")),
		RoleClaim:     getEnv("OIDC_ROLE_CLAIM", "roles"),
		GroupsClaim:   strings.TrimSpace(getEnv("OIDC_GROUPS_CLAIM", "")),
		AdminRoles:    parseCSV(getEnv("OIDC_ADMIN_ROLES", "")),
		DevOpsRoles:   parseCSV(getEnv("OIDC_DEVOPS_ROLES", "")),
		AutoProvision: getEnvBool("OIDC_AUTO_PROVISION", true),
		LocalAuth:     getEnvBool("OIDC_LOCAL_AUTH", false),
		StateTTL:      getEnvDuration("OIDC_STATE_TTL", 5*time.Minute),
	}
}

// serviceAccountNamespaceFile holds the pod namespace in a Kubernetes pod.
// It is a variable so tests can change it.
var serviceAccountNamespaceFile = "/var/run/secrets/kubernetes.io/serviceaccount/namespace"

func loadLeaderElectionConfig() LeaderElectionConfig {
	namespace := getEnv("LEADER_ELECTION_NAMESPACE", os.Getenv("POD_NAMESPACE"))
	if namespace == "" {
		if b, err := os.ReadFile(serviceAccountNamespaceFile); err == nil {
			namespace = strings.TrimSpace(string(b))
		}
	}
	identity := os.Getenv("POD_NAME")
	if identity == "" {
		if host, err := os.Hostname(); err == nil {
			identity = host
		}
	}
	return LeaderElectionConfig{
		Enabled:       getEnvBool("LEADER_ELECTION_ENABLED", false),
		LeaseName:     getEnv("LEADER_ELECTION_LEASE_NAME", "k8s-stack-manager-workers"),
		Namespace:     namespace,
		Identity:      identity,
		LeaseDuration: getEnvDuration("LEADER_ELECTION_LEASE_DURATION", 15*time.Second),
		RenewDeadline: getEnvDuration("LEADER_ELECTION_RENEW_DEADLINE", 10*time.Second),
		RetryPeriod:   getEnvDuration("LEADER_ELECTION_RETRY_PERIOD", 2*time.Second),
	}
}

func loadWSFanoutConfig() WSFanoutConfig {
	return WSFanoutConfig{
		Enabled:      getEnvBool("WS_FANOUT_ENABLED", false),
		PollInterval: getEnvDuration("WS_FANOUT_POLL_INTERVAL", 500*time.Millisecond),
		Retention:    getEnvDuration("WS_FANOUT_RETENTION", 5*time.Minute),
	}
}

func loadOtelConfig() OtelConfig {
	return OtelConfig{
		Enabled:        getEnvBool("OTEL_ENABLED", false),
		Endpoint:       getEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "localhost:4317"),
		ServiceName:    getEnv("OTEL_SERVICE_NAME", "k8s-stack-manager"),
		SampleRate:     getEnvFloat64("OTEL_TRACE_SAMPLE_RATE", 1.0),
		MetricsEnabled: getEnvBool("METRICS_ENABLED", false),
		MetricsAddr:    getEnv("METRICS_ADDR", ":9090"),
	}
}

// Helper functions for environment variables
func getEnv(key, fallback string) string {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}

	return value
}

func getEnvBool(key string, fallback bool) bool {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}

	v, err := strconv.ParseBool(value)
	if err != nil {
		return fallback
	}

	return v
}

//nolint:wsl // Function layout has been made consistent with other helpers
func getEnvInt32(key string, fallback int32) int32 {
	if value := os.Getenv(key); value != "" {
		v, err := strconv.ParseInt(value, 10, 32)
		if err != nil {
			return fallback
		}
		return int32(v)
	}
	return fallback
}

func getEnvFloat64(key string, fallback float64) float64 {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}

	v, err := strconv.ParseFloat(value, 64)
	if err != nil {
		return fallback
	}

	return v
}

func getEnvDuration(key string, fallback time.Duration) time.Duration {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}

	v, err := time.ParseDuration(value)
	if err != nil {
		return fallback
	}

	return v
}

// parseCSV splits a comma-separated string into a trimmed slice, filtering out empty entries.
func parseCSV(s string) []string {
	if s == "" {
		return nil
	}
	parts := strings.Split(s, ",")
	result := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p != "" {
			result = append(result, p)
		}
	}
	return result
}
