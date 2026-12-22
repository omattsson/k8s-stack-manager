export interface User {
  id: string;
  username: string;
  display_name: string;
  role: string;
  auth_provider: string;
  disabled: boolean;
  service_account: boolean;
  created_at: string;
  updated_at: string;
}

/** A team groups users and stacks (#120). It gives no rights. */
export interface Team {
  id: string;
  name: string;
  description: string;
  /** Identity-provider group of the team; returned to admins only. */
  oidc_group?: string;
  created_at: string;
  updated_at: string;
}

/** Fields of a team create or update. `oidc_group: ''` removes the mapping. */
export interface TeamInput {
  name?: string;
  description?: string;
  oidc_group?: string;
}

/** A member of a team; `managed_by_idp` marks a member synced from the OIDC group. */
export interface TeamMember {
  user_id: string;
  username: string;
  display_name: string;
  managed_by_idp: boolean;
}

/** User role, lowest to highest permission. */
export type UserRole = 'user' | 'devops' | 'admin';

/** Response of `PUT /api/v1/users/:id/role`. */
export interface ChangeRoleResponse {
  id: string;
  old_role: string;
  new_role: UserRole;
  /** False when the user already had the role (no change, no sign-out). */
  changed: boolean;
  message: string;
}

export interface JwtPayload {
  user_id: string;
  username: string;
  display_name?: string;
  role: string;
  exp: number;
  auth_provider?: string;
  email?: string;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  token: string;
  user: User;
}

export interface RegisterRequest {
  username: string;
  password: string;
  display_name: string;
}

export interface StackTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  version: string;
  owner_id: string;
  default_branch: string;
  is_published: boolean;
  created_at: string;
  updated_at: string;
  charts?: TemplateChartConfig[];
  definition_count?: number;
  /** Charts in the working copy. Set on list items only. */
  chart_count?: number;
  owner_username?: string;
  /** ID of the team. Omitted when the entity has no team. */
  team_id?: string;
  /** Name of the team. Omitted when the entity has no team. */
  team_name?: string;
  /** Version string of the latest release snapshot. Null when the template has no release. */
  published_version?: string | null;
  /** ID of the latest release snapshot. Null when the template has no release. */
  published_version_id?: string | null;
  /** True when the working copy differs from the latest release snapshot. */
  has_unpublished_changes?: boolean;
  /**
   * Charts of the latest release snapshot: what Use Template and Quick Deploy apply.
   * Their IDs are valid `chart_overrides` keys. Null when the template has no release.
   */
  published_charts?: TemplateChartConfig[] | null;
}

/** Optional body for `POST /api/v1/templates/:id/publish`. */
export interface PublishTemplateRequest {
  /** Release version. The API uses the working copy version when this is omitted. */
  version?: string;
  change_summary?: string;
}

/** Normalized result of a publish call. */
export interface PublishTemplateResult {
  template: StackTemplate;
  /** False when nothing changed since the latest release and the API created no snapshot. */
  snapshotCreated: boolean;
}

export interface TemplateChartConfig {
  id: string;
  stack_template_id: string;
  chart_name: string;
  repository_url: string;
  source_repo_url: string;
  chart_path: string;
  chart_version: string;
  default_values: string;
  locked_values: string;
  deploy_order: number;
  required: boolean;
  created_at: string;
}

export interface StackDefinition {
  id: string;
  name: string;
  description: string;
  owner_id: string;
  /** Username of the owner. Omitted when the owner does not exist. */
  owner_username?: string;
  /** ID of the team. Omitted when the entity has no team. */
  team_id?: string;
  /** Name of the team. Omitted when the entity has no team. */
  team_name?: string;
  source_template_id?: string;
  source_template_version?: string;
  default_branch: string;
  created_at: string;
  updated_at: string;
  charts?: ChartConfig[];
  /** Number of charts; set by the paged list, which does not load the charts. */
  chart_count?: number;
  /** Number of stack instances, including those being deleted; set by the paged list and GET /:id. */
  instance_count?: number;
}

export interface ChartConfig {
  id: string;
  stack_definition_id: string;
  chart_name: string;
  repository_url: string;
  source_repo_url: string;
  chart_path: string;
  chart_version: string;
  default_values: string;
  deploy_order: number;
  created_at: string;
}

export interface StackInstance {
  id: string;
  stack_definition_id: string;
  name: string;
  namespace: string;
  owner_id: string;
  branch: string;
  cluster_id?: string;
  status: string;
  /** True while the clean of a delete runs; the API omits it when false. Read-only. */
  delete_after_clean?: boolean;
  error_message?: string;
  last_deployed_at?: string;
  ttl_minutes?: number;
  expires_at?: string;
  /** True when the stored overrides differ from the values that run (for example after a rollback). */
  values_drift?: boolean;
  /** Username of the owner. Omitted when the owner does not exist. */
  owner_username?: string;
  /** ID of the team. Omitted when the entity has no team. */
  team_id?: string;
  /** Name of the team. Omitted when the entity has no team. */
  team_name?: string;
  /** Name of the stack definition. Omitted when the definition does not exist. */
  definition_name?: string;
  /** Name of the target cluster. Omitted when the cluster no longer exists or `cluster_id` is empty (older instances). */
  cluster_name?: string;
  /** True when the current user follows the instance. `GET`, `PUT` and `POST .../extend` on `/stack-instances/:id` set it; omitted when following is not available. */
  following?: boolean;
  /** Number of users who follow the instance. `GET`, `PUT` and `POST .../extend` on `/stack-instances/:id` set it. */
  follower_count?: number;
  created_at: string;
  updated_at: string;
}

/** Response of `POST` and `DELETE /stack-instances/:id/follow`. */
export interface FollowState {
  following: boolean;
  follower_count: number;
}

/** Response of `POST /stack-instances/:id/rollback`. */
export interface RollbackResponse {
  log_id: string;
  message: string;
  /** The deploy log the rollback goes back to, when a target was given. */
  target_log_id?: string;
  /** True when the stored overrides differ from the values that run after the rollback. */
  values_drift?: boolean;
  /** Warning for the user, for example that the next deploy applies the stored overrides again. */
  warning?: string;
}

/** Request body of `POST /stack-instances/:id/clone`. */
export interface CloneInstanceRequest {
  /** Name of the copy (RFC 1123 label). Omit it to let the server pick a free `<name>-copy[-N]`. */
  name?: string;
  branch?: string;
  ttl_minutes?: number;
  /** Fixed stop time (ISO 8601). Do not send it with ttl_minutes. */
  expires_at?: string;
  /** Team of the copy. Omit it for the team of the source; '' is no team. */
  team_id?: string;
}

export interface DeploymentLog {
  id: string;
  stack_instance_id: string;
  action: 'deploy' | 'stop' | 'clean' | 'rollback';
  /** `partial`: the deploy finished, but not all workloads are ready (same meaning as the instance status). */
  status: 'running' | 'success' | 'partial' | 'error';
  /** Log output. The list (`view=summary`) does not send it; `GET /deploy-log/:logId` does. */
  output?: string;
  error_message?: string;
  /** Branch of the deploy, when the API sends it. */
  branch?: string;
  /** For a rollback: the deploy log that was the rollback target. */
  target_log_id?: string;
  /** ID of the user who started the operation. */
  user_id?: string;
  /** Username of the user who started the operation, when the API sends it. */
  started_by?: string;
  started_at: string;
  completed_at?: string;
}

/**
 * Important logs of an instance, from the first page of the summary list.
 * They ignore the list filters. Each field can be missing.
 */
export interface DeployLogHighlights {
  /** The newest running operation. */
  running?: DeploymentLog;
  /** The deploy whose values run now (for a rollback: its target deploy). */
  current?: DeploymentLog;
  /** The newest failure, only when it is newer than the newest successful deploy or rollback. */
  latest_failure?: DeploymentLog;
}

/** One page of `GET /stack-instances/:id/deploy-log?view=summary`. */
export interface DeployLogPage {
  /** Logs of the page, newest first, without output. */
  data: DeploymentLog[];
  /** Number of logs that match the filters. -1 on a page after the first (with a cursor). */
  total: number;
  /** Cursor of the next page. Missing on the last page. */
  next_cursor?: string;
  /** Only on the first page. Older servers do not send it. */
  highlights?: DeployLogHighlights;
}

/** Filters of the deployment history list. An empty filter matches all logs. */
export interface DeployLogFilters {
  action?: DeploymentLog['action'];
  status?: DeploymentLog['status'];
}

export interface ChartStatus {
  release_name: string;
  chart_name: string;
  status: 'healthy' | 'progressing' | 'degraded' | 'error';
  deployments: DeploymentStatusInfo[];
  pods: PodInfo[];
  services: ServiceInfo[];
  /**
   * Containers that `stackctl stack exec <stack> <chart> -c <name>` is accepted for, in
   * the server's order. Only set when the request had `exec_hints=true` and the caller
   * may exec; never in WebSocket `instance.status` messages. See `NamespaceStatus.exec_hints`.
   */
  exec_containers?: string[];
  /**
   * The container the server picks without `-c`. Present only when a call without `-c`
   * is accepted. Same availability as `exec_containers`.
   */
  exec_default_container?: string;
}

export interface DeploymentStatusInfo {
  name: string;
  ready_replicas: number;
  desired_replicas: number;
  updated_replicas: number;
  available: boolean;
}

export interface ContainerStateInfo {
  name: string;
  state: 'running' | 'waiting' | 'terminated' | 'unknown';
  reason?: string;
  message?: string;
  restart_count: number;
  ready: boolean;
  image: string;
  exit_code?: number;
}

export interface PodConditionInfo {
  type: string;
  status: 'True' | 'False' | 'Unknown';
  reason?: string;
  message?: string;
}

export interface PodEvent {
  type: 'Normal' | 'Warning';
  reason: string;
  message: string;
  object: string;
  count: number;
  first_seen: string;
  last_seen: string;
}

export interface PodInfo {
  name: string;
  phase: string;
  ready: boolean;
  restart_count: number;
  image: string;
  container_states: ContainerStateInfo[];
  conditions?: PodConditionInfo[];
  start_time?: string;
  node_name?: string;
}

export interface ServiceInfo {
  name: string;
  type: string;
  cluster_ip: string;
  ports?: string[];
  external_ip?: string;
  node_ports?: number[];
  ingress_hosts?: string[];
}

export interface IngressInfo {
  name: string;
  host: string;
  path: string;
  tls: boolean;
  url: string;
  /** Set for the Ingress with the annotation k8s-stack-manager.io/primary-url: "true". The API lists primary ingresses first. */
  primary?: boolean;
}

export interface NamespaceStatus {
  namespace: string;
  status: 'healthy' | 'degraded' | 'error' | 'not_found' | 'progressing';
  charts: ChartStatus[];
  ingresses?: IngressInfo[];
  events?: PodEvent[];
  last_checked: string;
  /**
   * True when the server checked exec for this caller (request had `exec_hints=true`,
   * exec is on for the server and the cluster, and the caller may modify the instance).
   * Then a chart without `exec_containers` has no container that exec accepts.
   * Absent on older servers and in WebSocket `instance.status` messages.
   */
  exec_hints?: boolean;
}

export interface ValueOverride {
  id: string;
  stack_instance_id: string;
  chart_config_id: string;
  values: string;
  updated_at: string;
}

export interface AuditLog {
  id: string;
  user_id: string;
  username: string;
  action: string;
  entity_type: string;
  entity_id: string;
  details: string;
  timestamp: string;
  /** Name of the entity when the entry was written (#787). */
  entity_name?: string;
  /** Request context (#785); absent on old entries. */
  client_ip?: string;
  request_id?: string;
  trace_id?: string;
  /** jwt, api_key, password, oidc, refresh_token or system. */
  auth_method?: string;
  api_key_id?: string;
}

export interface AuditLogFilters {
  user_id?: string;
  /** Exact username. */
  username?: string;
  api_key_id?: string;
  entity_type?: string;
  entity_id?: string;
  action?: string;
  start_date?: string;
  end_date?: string;
  limit?: number;
  offset?: number;
}

export interface CreateChartConfigRequest {
  chart_name: string;
  repository_url: string;
  source_repo_url: string;
  chart_path: string;
  chart_version: string;
  default_values: string;
  deploy_order: number;
}

export interface CreateTemplateChartRequest {
  chart_name: string;
  repository_url: string;
  source_repo_url: string;
  chart_path: string;
  chart_version: string;
  default_values: string;
  locked_values: string;
  deploy_order: number;
  required: boolean;
}

export interface InstantiateTemplateRequest {
  name: string;
  description: string;
  default_branch?: string;
  chart_overrides?: Record<string, string>;
  /** Chart names to leave out. A required chart gives 400 (#829). */
  excluded_charts?: string[];
  /** Omitted: the team of the template. '': no team. */
  team_id?: string;
}

export type StackStatus = 'draft' | 'queued' | 'deploying' | 'stabilizing' | 'running' | 'partial' | 'stopped' | 'error' | 'stopping' | 'cleaning';

export interface CreateUserRequest {
  username: string;
  password: string;
  display_name: string;
  role: string;
}

export interface APIKey {
  id: string;
  user_id: string;
  name: string;
  prefix: string;
  created_at: string;
  last_used_at?: string;
  expires_at?: string;
}

export interface CreateAPIKeyRequest {
  name: string;
  expires_at?: string;
  expires_in_days?: number;
}

export interface CreateAPIKeyResponse {
  id: string;
  name: string;
  prefix: string;
  raw_key: string;
  created_at: string;
  expires_at?: string;
}

export interface ResourceCounts {
  pods: number;
  deployments: number;
  services: number;
}

export interface OrphanedNamespace {
  name: string;
  created_at: string;
  phase: string;
  /** Null or absent when the server did not count the resources. */
  resource_counts?: ResourceCounts | null;
  /** Null when the namespace has no Helm releases (Go nil slice). */
  helm_releases: string[] | null;
  /** True when the namespace has the label managed-by=k8s-stack-manager. */
  managed: boolean;
}

export interface Cluster {
  id: string;
  name: string;
  description: string;
  api_server_url: string;
  region: string;
  health_status: 'healthy' | 'degraded' | 'unreachable' | '';
  max_namespaces: number;
  max_instances_per_user: number;
  is_default: boolean;
  /** True when the backend uses its own service account (in-cluster config); api_server_url is then empty. */
  use_in_cluster?: boolean;
  /** An admin allows port-forward tunnels to instances on this cluster. Off by default. */
  allow_port_forward?: boolean;
  /** An admin allows exec in containers of instances on this cluster. Off by default. */
  allow_exec?: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateClusterRequest {
  name: string;
  description: string;
  api_server_url: string;
  kubeconfig_data?: string;
  kubeconfig_path?: string;
  region: string;
  max_namespaces: number;
  max_instances_per_user?: number;
  is_default?: boolean;
  use_in_cluster?: boolean;
  allow_port_forward?: boolean;
  allow_exec?: boolean;
}

export interface UpdateClusterRequest {
  name?: string;
  description?: string;
  api_server_url?: string;
  kubeconfig_data?: string;
  kubeconfig_path?: string;
  region?: string;
  max_namespaces?: number;
  max_instances_per_user?: number;
  is_default?: boolean;
  use_in_cluster?: boolean;
  allow_port_forward?: boolean;
  allow_exec?: boolean;
}

export interface ClusterTestResult {
  status: string;
  message: string;
  server_version?: string;
}

export interface ChartBranchOverride {
  id: string;
  stack_instance_id: string;
  chart_config_id: string;
  branch: string;
  updated_at: string;
}

export interface UserFavorite {
  id: string;
  user_id: string;
  entity_type: 'definition' | 'instance' | 'template';
  entity_id: string;
  created_at: string;
}

export interface QuickDeployRequest {
  instance_name: string;
  instance_description?: string;
  branch?: string;
  cluster_id?: string;
  ttl_minutes?: number;
  /** Fixed stop time (ISO 8601). Do not send it with ttl_minutes. */
  expires_at?: string;
  branch_overrides?: Record<string, string>;
  /** Team of the stack. Omit it for the team of the template, else the team of the caller; '' is no team. */
  team_id?: string;
}

export interface QuickDeployResponse {
  instance: StackInstance;
  definition: StackDefinition;
  log_id: string;
}

export interface ClusterSummary {
  node_count: number;
  ready_node_count: number;
  total_cpu: string;
  total_memory: string;
  allocatable_cpu: string;
  allocatable_memory: string;
  /** Sum of the CPU requests of scheduled, unfinished pods (not real use). */
  requested_cpu?: string;
  /** Sum of the memory requests of scheduled, unfinished pods (not real use). */
  requested_memory?: string;
  namespace_count: number;
}

export interface NodeStatusInfo {
  name: string;
  status: string;
  conditions: NodeCondition[];
  capacity: ResourceQuantityInfo;
  allocatable: ResourceQuantityInfo;
  pod_count: number;
}

export interface NodeCondition {
  type: string;
  status: string;
  message?: string;
}

export interface ResourceQuantityInfo {
  cpu: string;
  memory: string;
  pods?: string;
}

export interface ClusterNamespaceInfo {
  name: string;
  phase: string;
  created_at: string;
}

export interface SharedValues {
  id: string;
  cluster_id: string;
  name: string;
  description: string;
  values: string;
  priority: number;
  created_at: string;
  updated_at: string;
}

export interface OverviewStats {
  total_templates: number;
  total_definitions: number;
  total_instances: number;
  running_instances: number;
  total_deploys: number;
  total_users: number;
  /** DEPLOY_LOG_RETENTION_DAYS. Deploy counts cover only the kept deploy logs. 0: all logs are kept. */
  deploy_log_retention_days?: number;
}

export interface TemplateStats {
  template_id: string;
  template_name: string;
  category: string;
  is_published: boolean;
  definition_count: number;
  instance_count: number;
  deploy_count: number;
  success_count: number;
  error_count: number;
  success_rate: number;
}

export interface UserStats {
  user_id: string;
  username: string;
  instance_count: number;
  deploy_count: number;
  last_active: string | null;
}

export interface CleanupPolicy {
  id: string;
  name: string;
  cluster_id: string;
  action: string;
  condition: string;
  schedule: string;
  enabled: boolean;
  dry_run: boolean;
  last_run_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CleanupResult {
  instance_id: string;
  instance_name: string;
  namespace: string;
  action: string;
  status: string;
  error?: string;
}

export interface BulkOperationRequest {
  instance_ids: string[];
}

export interface BulkOperationResultItem {
  instance_id: string;
  instance_name: string;
  status: 'success' | 'error';
  error?: string;
}

export interface BulkOperationResponse {
  total: number;
  succeeded: number;
  failed: number;
  results: BulkOperationResultItem[];
}

export interface BulkTemplateResultItem {
  template_id: string;
  template_name: string;
  status: string;
  error?: string;
}

export interface BulkTemplateResponse {
  total: number;
  succeeded: number;
  failed: number;
  results: BulkTemplateResultItem[];
}

export interface CompareInstanceSummary {
  id: string;
  name: string;
  definition_name: string;
  branch: string;
  owner: string;
  /** Omitted when the stack has no team (#120). */
  team_id?: string;
  team_name?: string;
}

export interface CompareChartDiff {
  chart_name: string;
  left_values: string | null;
  right_values: string | null;
  has_differences: boolean;
}

export interface CompareInstancesResponse {
  left: CompareInstanceSummary;
  right: CompareInstanceSummary;
  charts: CompareChartDiff[];
}

export interface Notification {
  id: string;
  user_id: string;
  type: string;
  title: string;
  message: string;
  is_read: boolean;
  entity_type?: string;
  entity_id?: string;
  /** Who did the action. Omitted when unknown (for example older notifications). */
  trigger?: {
    type: 'user' | 'cleanup-policy' | 'ttl';
    /** User ID or cleanup policy ID. */
    id?: string;
    /** Username or cleanup policy name. */
    name?: string;
  };
  created_at: string;
}

export interface NotificationPreference {
  id?: string;
  user_id?: string;
  event_type: string;
  enabled: boolean;
  channel?: string;
}

export interface NotificationListResponse {
  notifications: Notification[];
  /** Number of matching notifications. Exact unless `total_capped` is true. */
  total: number;
  /**
   * True when more than `total` notifications exist: the backend stops counting
   * at `offset + 1000`. Older backends omit it; treat a missing value as false.
   */
  total_capped?: boolean;
  /** Number of unread notifications. Exact unless `unread_count_capped` is true. */
  unread_count: number;
  /**
   * True when more than `unread_count` notifications are unread: the backend
   * stops counting at 1000. Older backends omit it; treat a missing value as false.
   */
  unread_count_capped?: boolean;
}

/** Response of `GET /api/v1/notifications/count`. */
export interface UnreadNotificationCount {
  /** Number of unread notifications. Exact unless `unread_count_capped` is true. */
  unread_count: number;
  /** True when more than `unread_count` (1000) notifications are unread. Missing means false. */
  unread_count_capped?: boolean;
}

/** Source template of an exported definition. The import looks it up by id, else by name. */
export interface SourceTemplateRef {
  id?: string;
  name?: string;
  /** A published version of the template. Empty means the latest. */
  version?: string;
}

/** Response of the definition import: the definition, and warnings such as a template link that was not set. */
export type ImportDefinitionResponse = StackDefinition & { warnings?: string[] };

export interface DefinitionExportBundle {
  schema_version: string;
  exported_at: string;
  definition: {
    name: string;
    description: string;
    default_branch: string;
    repository_url: string;
    /** Template that the definition is linked to (id or name, and version). */
    source_template?: SourceTemplateRef;
    [key: string]: unknown;
  };
  charts: Array<{
    chart_name: string;
    repository_url: string;
    default_values: string;
    sort_order: number;
    [key: string]: unknown;
  }>;
}

export interface ResourceQuotaConfig {
  id?: string;
  cluster_id: string;
  cpu_request: string;
  cpu_limit: string;
  memory_request: string;
  memory_limit: string;
  storage_limit: string;
  pod_limit: number;
  /** Per-container LimitRange values and the namespace ephemeral-storage total (empty = not set). */
  container_cpu_request?: string;
  container_cpu_limit?: string;
  container_cpu_max?: string;
  container_memory_request?: string;
  container_memory_limit?: string;
  container_memory_max?: string;
  ephemeral_storage_limit?: string;
  container_ephemeral_storage_request?: string;
  container_ephemeral_storage_limit?: string;
}

export interface InstanceQuotaOverride {
  id?: string;
  stack_instance_id: string;
  cpu_request: string;
  cpu_limit: string;
  memory_request: string;
  memory_limit: string;
  storage_limit: string;
  pod_limit: number | null;
  /** Per-container LimitRange values and the namespace ephemeral-storage total (empty = not set). */
  container_cpu_request?: string;
  container_cpu_limit?: string;
  container_cpu_max?: string;
  container_memory_request?: string;
  container_memory_limit?: string;
  container_memory_max?: string;
  ephemeral_storage_limit?: string;
  container_ephemeral_storage_request?: string;
  container_ephemeral_storage_limit?: string;
  created_at?: string;
  updated_at?: string;
}

/** Origin of an effective quota value. */
export type QuotaValueSource = 'override' | 'cluster' | 'none';

/** Quota values that apply to the namespace of an instance. An empty quantity means no value; pod_limit 0 means no limit. */
export interface EffectiveQuotaValues {
  cpu_request: string;
  cpu_limit: string;
  memory_request: string;
  memory_limit: string;
  storage_limit: string;
  ephemeral_storage_limit: string;
  container_cpu_request: string;
  container_cpu_limit: string;
  container_cpu_max: string;
  container_memory_request: string;
  container_memory_limit: string;
  container_memory_max: string;
  container_ephemeral_storage_request: string;
  container_ephemeral_storage_limit: string;
  pod_limit: number;
}

/** Response of GET /api/v1/stack-instances/:id/quota. */
export interface EffectiveQuota {
  /** Cluster of the instance (the default cluster when the instance has none); empty when there is none. */
  cluster_id: string;
  /** The cluster quota merged with the override. */
  effective: EffectiveQuotaValues;
  cluster: ResourceQuotaConfig | null;
  override: InstanceQuotaOverride | null;
  sources: Record<keyof EffectiveQuotaValues, QuotaValueSource>;
  /** True when the caller may set or remove the override (owner, devops or admin). */
  can_modify: boolean;
  /** False when the merged quota breaks a quota rule: a deploy then fails. */
  valid: boolean;
  /** The rule that the merged quota breaks (only when valid is false). */
  invalid_reason?: string;
}

export interface NamespaceResourceUsage {
  namespace: string;
  cpu_used: string;
  cpu_limit: string;
  memory_used: string;
  memory_limit: string;
  pod_count: number;
  pod_limit: number;
}

export interface ClusterUtilization {
  namespaces: NamespaceResourceUsage[];
}

export interface TemplateVersion {
  id: string;
  template_id: string;
  version: string;
  change_summary: string;
  created_by: string;
  created_by_username?: string;
  created_at: string;
  snapshot?: TemplateSnapshot;
}

export interface TemplateSnapshot {
  template: {
    name: string;
    description: string;
    category: string;
    default_branch: string;
    repository_url: string;
    is_published: boolean;
    version: string;
  };
  charts: Array<{
    chart_name: string;
    repo_url: string;
    default_values: string;
    locked_values: string;
    is_required: boolean;
    sort_order: number;
    /** From snapshot schema 1. */
    chart_version?: string;
  }>;
}

/** Per-chart difference between two template snapshots. */
export interface TemplateChartDiff {
  chart_name: string;
  left_values?: string | null;
  right_values?: string | null;
  left_locked?: string;
  right_locked?: string;
  left_repo_url?: string;
  right_repo_url?: string;
  /** Omitted by the API when false. */
  left_required?: boolean;
  right_required?: boolean;
  /** Omitted by the API when 0. */
  left_sort_order?: number;
  right_sort_order?: number;
  /** Compared by the API only when both sides store them (snapshot schema 1 or the working copy). */
  left_chart_version?: string;
  right_chart_version?: string;
  left_chart_path?: string;
  right_chart_path?: string;
  /** Chart source repository and CI build pipeline; compared like the chart version. */
  left_source_repo_url?: string;
  right_source_repo_url?: string;
  left_build_pipeline_id?: string;
  right_build_pipeline_id?: string;
  has_differences: boolean;
  change_type: 'added' | 'removed' | 'modified' | 'unchanged';
}

/** One side of a version diff. `version` is the version string (for example "1.0.0"). */
export interface VersionDiffSide {
  /** Version ID, or "working" for the working copy. */
  id?: string;
  version: string;
  snapshot: TemplateSnapshot;
  change_summary?: string;
  created_by?: string;
  created_by_username?: string;
  created_at?: string;
  is_working_copy?: boolean;
}

/** One template field that differs between the two sides of a version diff. */
export interface TemplateFieldDiff {
  /** Snapshot field name: name, description, category, default_branch or version. */
  field: string;
  left: string;
  right: string;
}

export interface VersionDiffResponse {
  left: VersionDiffSide;
  right: VersionDiffSide;
  /** Changed template fields. Absent in responses of older servers. */
  template_diffs?: TemplateFieldDiff[];
  chart_diffs: TemplateChartDiff[];
}

/** Why check-upgrade found no upgrade. */
export type UpgradeUnavailableReason = 'no_source_template' | 'no_published_version' | 'up_to_date';

export interface UpgradeCheckResponse {
  upgrade_available: boolean;
  current_version?: string;
  latest_version?: string;
  /** Only when upgrade_available is false. Absent in responses of older servers. */
  reason?: UpgradeUnavailableReason;
  changes?: {
    charts_added: string[];
    charts_removed: string[];
    charts_modified: string[];
    charts_unchanged: string[];
  };
  /**
   * Per-chart diff: the definition charts now (left) against the charts as the
   * upgrade writes them (right). `changes` lists the same charts by change_type.
   */
  chart_diffs?: TemplateChartDiff[];
}

export interface ChartDeployPreview {
  chart_name: string;
  previous_values: string;
  pending_values: string;
  has_changes: boolean;
}

export interface DeployPreviewResponse {
  instance_id: string;
  instance_name: string;
  charts: ChartDeployPreview[];
}

export interface DashboardCluster {
  id: string;
  name: string;
  health_status: string;
  node_count?: number;
  ready_node_count?: number;
  total_cpu?: string;
  total_memory?: string;
  allocatable_cpu?: string;
  allocatable_memory?: string;
  namespace_count?: number;
}

export interface DashboardDeployment {
  id: string;
  stack_instance_id: string;
  instance_name: string;
  action: string;
  status: string;
  started_at: string;
  completed_at?: string;
  owner_username?: string;
}

export interface DashboardExpiring {
  id: string;
  name: string;
  namespace: string;
  status: string;
  expires_at: string;
  ttl_minutes: number;
  cluster_id?: string;
  /** Owner user ID. Optional: older backends do not send it. */
  owner_id?: string;
}

export interface DashboardFailing {
  id: string;
  name: string;
  namespace: string;
  status: string;
  error_message: string;
  cluster_id?: string;
  updated_at: string;
}

export interface DashboardResponse {
  clusters: DashboardCluster[];
  recent_deployments: DashboardDeployment[];
  expiring_soon: DashboardExpiring[];
  failing_instances: DashboardFailing[];
}

/**
 * Instance filters of a notification channel. Each set filter must match
 * (AND); one value of a filter is enough (OR). Empty filters match all
 * instances. Events without an instance go only to channels without filters.
 */
export interface NotificationChannelFilters {
  /** Glob patterns for the instance name (`*`, `?`, `[a-z]`), case-insensitive. */
  instance_name_patterns?: string[];
  /** User IDs of instance owners. */
  owner_ids?: string[];
  /** Stack definition IDs. */
  definition_ids?: string[];
  /** Cluster IDs. */
  cluster_ids?: string[];
  /** Team IDs. A stack without a team does not match. */
  team_ids?: string[];
  /** Set when a team delete removed the last filter value: the channel matches no stack until the filters are saved. */
  emptied?: boolean;
}

/**
 * Body format of a notification channel. `generic` sends the event JSON.
 * `teams` sends a Microsoft Teams Adaptive Card envelope.
 */
export type NotificationChannelFormat = 'generic' | 'teams';

export interface NotificationChannel {
  id: string;
  name: string;
  webhook_url: string;
  enabled: boolean;
  /** Body format. An older backend omits it; treat a missing value as `generic`. */
  format?: NotificationChannelFormat;
  /** Instance filters; an empty object means all instances. */
  filters?: NotificationChannelFilters;
  /** True when the stored secret cannot be decrypted. Omitted when false. */
  secret_unreadable?: boolean;
  /** True when the stored webhook URL cannot be decrypted (`webhook_url` is then empty). Omitted when false. */
  webhook_url_unreadable?: boolean;
  created_at: string;
  updated_at: string;
}

/** Create and update response of a channel: the channel and warnings for unknown filter IDs. */
export interface NotificationChannelSaveResult extends NotificationChannel {
  warnings?: string[];
}

export interface NotificationChannelWithCount extends NotificationChannel {
  subscription_count: number;
  /** Newest delivery; null when the channel has none. */
  last_delivery_status?: string | null;
  last_delivery_status_code?: number | null;
  last_delivery_at?: string | null;
  /** True when the server could not read the deliveries; null then does not mean "never". */
  last_delivery_unknown?: boolean;
}

export interface NotificationChannelSubscription {
  id: string;
  channel_id: string;
  event_type: string;
}

export interface NotificationDeliveryLog {
  id: string;
  channel_id: string;
  channel_name: string;
  event_type: string;
  status: string;
  status_code: number;
  error_message?: string;
  created_at: string;
}

/** Type of an action parameter: a text field, a switch or a select. */
export type ActionParameterType = 'string' | 'bool' | 'enum';

/** One input of a custom action, from the action config. */
export interface ActionParameter {
  name: string;
  /** Form label. The server sets it to the name when the config has no label. */
  label: string;
  description?: string;
  type: ActionParameterType;
  required: boolean;
  /** A string for `string` and `enum`, a boolean for `bool`. */
  default?: string | boolean;
  /** The allowed values of an `enum` parameter. */
  options?: string[];
  /**
   * True for a secret `string` parameter. The form uses a password field, and
   * the action run history stores `[redacted]` instead of the value.
   */
  sensitive?: boolean;
}

/** A custom action that can run on a stack instance (`GET /stack-instances/:id/actions`). */
export interface InstanceAction {
  name: string;
  /** Menu text. The server sets it to the name when the config has no label. */
  label: string;
  description?: string;
  /** Confirmation text to show before the action runs. */
  confirm?: string;
  parameters: ActionParameter[];
  /** True when the backend proxies the job log of the action. */
  has_job_log: boolean;
  /** True when the current user may run the action on this instance. */
  can_invoke: boolean;
}

/** Response of `GET /stack-instances/:id/actions`. */
export interface InstanceActionList {
  instance_id: string;
  can_invoke: boolean;
  actions: InstanceAction[];
  /**
   * True when actions limited to some templates were left out because the
   * server could not read the template of the instance. Omitted when false.
   */
  scope_incomplete?: boolean;
}

/** Response of `POST /stack-instances/:id/actions/:name`. */
export interface ActionInvokeResult {
  action: string;
  instance_id: string;
  /** HTTP status of the action subscriber. A non-2xx value is an action failure. */
  status_code: number;
  /** JSON body of the action subscriber. */
  result: unknown;
  /** Job ID of an asynchronous action with a job log. */
  job_id?: string;
  /**
   * Reason of the subscriber for a status of 400 or higher (one line, at most
   * 500 characters, URLs replaced by [url]). Older servers omit it.
   */
  message?: string;
  /** ID of the stored action run. Absent when the server could not store the run. */
  run_id?: string;
}

/** Response of `GET /stack-instances/:id/actions/:name/jobs/:job_id/log`. */
export interface ActionJobLog {
  action: string;
  instance_id: string;
  job_id: string;
  /** `running` while the job runs, else a final state such as `succeeded` or `failed`. */
  status: string;
  /** Log text from `offset` to `next_offset`. */
  log: string;
  offset: number;
  /** Offset for the next poll. */
  next_offset: number;
  /** True when the job has ended and the log is read to the end. */
  done: boolean;
  /** True when the chunk was cut at the size cap. Poll again at once. */
  truncated: boolean;
}

/** One stored run of a custom action (`GET /stack-instances/:id/action-runs`). */
export interface ActionRun {
  id: string;
  instance_id: string;
  /** Action name. */
  action: string;
  /** Current label of the action; the name when the action is no longer registered. */
  action_label: string;
  user_id: string;
  /** Username of the caller. Absent when the user does not exist any more. */
  started_by?: string;
  started_at: string;
  /** Time of the answer, or of the final job status. Absent while a job has no stored final status. */
  finished_at?: string;
  /** Declared parameters of the run. A sensitive parameter has the value `[redacted]`. */
  parameters: Record<string, string | boolean>;
  /** HTTP status of the subscriber. 0 when the subscriber did not answer. */
  status_code: number;
  /** Reason of a failed run (one line, no URLs). */
  message?: string;
  /** Job ID of an asynchronous action. */
  job_id?: string;
  /** Final job status (for example `succeeded`). Absent until a job log poll reads the job to its end. */
  job_status?: string;
  /** True when the backend can still proxy the job log of the run. */
  has_job_log: boolean;
  /** Hook request ID, to find the call in the subscriber logs. */
  request_id?: string;
}

/** Response of `GET /stack-instances/:id/action-runs`, newest first. */
export interface ActionRunPage {
  instance_id: string;
  /** True when the current user may read the job logs (owner, devops or admin). */
  can_view_logs: boolean;
  data: ActionRun[];
  /** Cursor of the next page. Absent on the last page. */
  next_cursor?: string;
}

/**
 * Display values of the web UI from `GET /api/v1/ui-config` (env APP_TITLE,
 * APP_LOGO_URL, APP_FAVICON_URL).
 */
export interface UIConfig {
  /** Product name in the browser tab, sidebar, app bar, login page and setup wizard. */
  title: string;
  /** Logo image URL. Empty: the built-in logo. */
  logo_url: string;
  /** Browser tab icon URL. */
  favicon_url: string;
  /** Start value of the TTL field in the create forms, in minutes (DEFAULT_INSTANCE_TTL_MINUTES). 0: no expiry. */
  default_instance_ttl_minutes?: number;
  /** Maximum TTL and stop-time distance from now, in days (MAX_INSTANCE_TTL_DAYS). */
  max_instance_ttl_days?: number;
  /** Port-forward tunnels are on (STACK_PORT_FORWARD_ENABLED). */
  port_forward_enabled?: boolean;
  /** Exec in stack containers is on (STACK_EXEC_ENABLED). */
  exec_enabled?: boolean;
  /** Streams (exec, port-forward) accept API keys (STACK_STREAM_ALLOW_API_KEYS). */
  stream_api_keys_allowed?: boolean;
}
