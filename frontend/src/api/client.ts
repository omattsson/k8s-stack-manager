import axios from 'axios';
import type { InternalAxiosRequestConfig } from 'axios';
import { axiosConfig } from './config';
import { isAuthRejection, refreshAccessToken, TOKEN_STORAGE_KEY } from './refresh';
import type {
  LoginRequest,
  LoginResponse,
  RegisterRequest,
  User,
  StackTemplate,
  TemplateChartConfig,
  CreateTemplateChartRequest,
  StackDefinition,
  ChartConfig,
  CreateChartConfigRequest,
  StackInstance,
  CloneInstanceRequest,
  RollbackResponse,
  ValueOverride,
  AuditLog,
  AuditLogFilters,
  InstantiateTemplateRequest,
  CreateUserRequest,
  APIKey,
  CreateAPIKeyRequest,
  CreateAPIKeyResponse,
  DeploymentLog,
  DeployLogPage,
  NamespaceStatus,
  OrphanedNamespace,
  Cluster,
  CreateClusterRequest,
  UpdateClusterRequest,
  ClusterTestResult,
  ChartBranchOverride,
  UserFavorite,
  Team,
  TeamInput,
  TeamMember,
  QuickDeployRequest,
  QuickDeployResponse,
  ClusterSummary,
  NodeStatusInfo,
  ClusterNamespaceInfo,
  OverviewStats,
  TemplateStats,
  UserStats,
  SharedValues,
  CleanupPolicy,
  CleanupResult,
  CompareInstancesResponse,
  DefinitionExportBundle,
  ImportDefinitionResponse,
  BulkOperationResponse,
  BulkTemplateResponse,
  NotificationListResponse,
  UnreadNotificationCount,
  NotificationPreference,
  Notification,
  ResourceQuotaConfig,
  ClusterUtilization,
  TemplateVersion,
  VersionDiffResponse,
  PublishTemplateRequest,
  PublishTemplateResult,
  UpgradeCheckResponse,
  InstanceQuotaOverride,
  EffectiveQuota,
  DeployPreviewResponse,
  DashboardResponse,
  NotificationChannel,
  NotificationChannelFilters,
  NotificationChannelFormat,
  NotificationChannelSaveResult,
  NotificationChannelWithCount,
  FollowState,
  NotificationDeliveryLog,
  InstanceActionList,
  ActionInvokeResult,
  ActionJobLog,
  ActionRunPage,
  UIConfig,
  UserRole,
  ChangeRoleResponse,
} from '../types';

// Extend Axios config to include our retry flag (avoids `any` cast).
declare module 'axios' {
  interface InternalAxiosRequestConfig {
    _retry?: boolean;
  }
}

const api = axios.create(axiosConfig);

/** Largest page size that the paginated list endpoints accept. */
export const MAX_PAGE_SIZE = 100;

/** Upper limit of pages that fetchAllPages reads (protects against a server that never ends the list). */
const MAX_PAGES = 100;

/** Number of page requests that fetchAllPages sends at the same time after the first page. */
const PAGE_FETCH_CONCURRENCY = 4;

/**
 * Read all pages of a paginated list endpoint (`page`/`pageSize`, envelope
 * `{ data, total }`) with the largest page size. Page 1 gives `total`; the
 * remaining pages load in parallel, PAGE_FETCH_CONCURRENCY at a time.
 *
 * The read stops when the rows reach `total`, when a page is shorter than the
 * page size, when a batch of pages adds no new ID (for example a server that
 * ignores `page`), or after MAX_PAGES pages.
 *
 * Note: offset paging is not a snapshot. When rows are created or deleted
 * while the pages load, a row can be skipped or show twice. The result keeps
 * the first row of each ID, so a row never shows twice; a skipped row shows on
 * the next load.
 * @param url - List endpoint, for example `/api/v1/stack-instances`
 * @param params - Filters sent with every page
 * @returns All rows of the list
 */
async function fetchAllPages<T extends { id: string }>(url: string, params?: object): Promise<T[]> {
  const fetchPage = async (page: number): Promise<{ data: T[]; total?: number; plain: boolean }> => {
    const response = await api.get(url, { params: { ...params, page, pageSize: MAX_PAGE_SIZE } });
    const body = response.data as { data?: T[]; total?: number } | T[] | null;
    // An endpoint without pagination returns a plain array.
    if (Array.isArray(body)) return { data: body, plain: true };
    return {
      data: Array.isArray(body?.data) ? body.data : [],
      total: typeof body?.total === 'number' ? body.total : undefined,
      plain: false,
    };
  };

  const rows: T[] = [];
  const seen = new Set<string>();
  /** Add the new rows of a page. Returns the number of new rows. */
  const addRows = (data: T[]): number => {
    let added = 0;
    for (const row of data) {
      if (!seen.has(row.id)) {
        seen.add(row.id);
        rows.push(row);
        added += 1;
      }
    }
    return added;
  };

  const first = await fetchPage(1);
  if (first.plain) return first.data;
  addRows(first.data);
  const total = first.total ?? rows.length;
  if (first.data.length < MAX_PAGE_SIZE || rows.length >= total) return rows;

  const lastPage = Math.min(Math.ceil(total / MAX_PAGE_SIZE), MAX_PAGES);
  for (let start = 2; start <= lastPage; start += PAGE_FETCH_CONCURRENCY) {
    const pages: number[] = [];
    for (let page = start; page < start + PAGE_FETCH_CONCURRENCY && page <= lastPage; page += 1) {
      pages.push(page);
    }
    const results = await Promise.all(pages.map(fetchPage));
    let added = 0;
    let shortPage = false;
    for (const result of results) {
      added += addRows(result.data);
      if (result.data.length < MAX_PAGE_SIZE) shortPage = true;
    }
    if (added === 0 || shortPage || rows.length >= total) break;
  }
  return rows;
}

/** Server filters of `instanceService.listAll`. */
export interface InstanceListFilter {
  /** Exact match: stacks with an empty cluster_id are not in the result. */
  cluster_id?: string;
  owner?: 'me';
  following?: 'me';
  team?: 'mine';
}

/** Options of `instanceService.getDeployLogPage`. */
export interface DeployLogPageOptions {
  /** Page size (server default 50). */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string;
  /** Only these actions (one value or a list). */
  action?: DeploymentLog['action'] | DeploymentLog['action'][];
  /** Only these statuses (one value or a list). */
  status?: DeploymentLog['status'] | DeploymentLog['status'][];
}

/** Options of `instanceService.listActionRuns`. */
export interface ActionRunPageOptions {
  /** Page size (server default 20, at most 100). */
  limit?: number;
  /** `next_cursor` of the previous page. */
  cursor?: string;
  /** Optional AbortSignal; aborting it cancels the request. */
  signal?: AbortSignal;
}

/** A downloaded file: the raw body and the file name to save it under. */
export interface ValuesExport {
  blob: Blob;
  filename: string;
}

/**
 * Read the file name from a `Content-Disposition` header.
 * Supports `filename*=UTF-8''<encoded>` (RFC 5987), quoted and bare `filename=` values.
 */
function filenameFromContentDisposition(header: unknown): string | null {
  if (typeof header !== 'string' || !header) return null;
  const extended = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  if (extended) {
    try {
      return decodeURIComponent(extended[1].trim());
    } catch {
      // Malformed encoding: fall through to the plain filename parameter.
    }
  }
  const quoted = /filename\s*=\s*"([^"]*)"/.exec(header);
  if (quoted?.[1]) return quoted[1];
  const bare = /filename\s*=\s*([^;]+)/.exec(header);
  const name = bare?.[1]?.trim();
  return name || null;
}

// Auth interceptor — attach JWT from localStorage
api.interceptors.request.use((config) => {
  const token = localStorage.getItem(TOKEN_STORAGE_KEY);
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

function redirectToLogin(): void {
  if (globalThis.location.pathname !== '/login') {
    globalThis.location.href = '/login';
  }
}

/** Extract the bearer token that a request was sent with, if any. */
function bearerToken(config: InternalAxiosRequestConfig): string | null {
  const header = config.headers?.Authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    return header.slice('Bearer '.length);
  }
  return null;
}

// Response interceptor — attempt a silent refresh on 401, then retry the
// original request once. refreshAccessToken() is single flight in this tab
// (concurrent 401s share one refresh) and across tabs (Web Locks).
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest: InternalAxiosRequestConfig | undefined = error.config;
    const authPaths = ['/auth/login', '/auth/refresh', '/auth/logout', '/auth/logout-all'];
    const isAuthEndpoint = authPaths.some(p => originalRequest?.url?.includes(p));

    if (
      error.response?.status === 401 &&
      originalRequest &&
      !originalRequest._retry &&
      !isAuthEndpoint
    ) {
      originalRequest._retry = true;
      try {
        const newToken = await refreshAccessToken(bearerToken(originalRequest));
        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        return api(originalRequest);
      } catch (refreshError) {
        // 401/403: refreshAccessToken() removed the token; the session is over.
        // Network error, timeout or 5xx: keep the session and surface the error.
        if (isAuthRejection(refreshError)) {
          redirectToLogin();
        }
        return Promise.reject(refreshError);
      }
    }

    // Retried request still got 401 — session is invalid
    if (error.response?.status === 401 && originalRequest?._retry) {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
      redirectToLogin();
    }

    return Promise.reject(error);
  },
);

/** Authentication service for login, registration, and session management. Maps to `/api/v1/auth`. */
export const authService = {
  /**
   * Authenticate a user with credentials.
   * @param data - Login credentials (username + password)
   * @returns JWT token and user info
   * @see POST /api/v1/auth/login
   */
  login: async (data: LoginRequest): Promise<LoginResponse> => {
    try {
      const response = await api.post('/api/v1/auth/login', data, { withCredentials: true });
      return response.data;
    } catch (error) {
      console.error('Failed to login:', error);
      throw error;
    }
  },
  /**
   * Register a new user account.
   * @param data - Registration details (username, password, role)
   * @returns The created user
   * @see POST /api/v1/auth/register
   */
  register: async (data: RegisterRequest): Promise<User> => {
    try {
      const response = await api.post('/api/v1/auth/register', data);
      return response.data;
    } catch (error) {
      console.error('Failed to register:', error);
      throw error;
    }
  },
  /**
   * Fetch the currently authenticated user's profile.
   * @returns Current user details
   * @see GET /api/v1/auth/me
   */
  me: async (): Promise<User> => {
    try {
      const response = await api.get('/api/v1/auth/me');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch current user:', error);
      throw error;
    }
  },
  /**
   * Refresh the access token using the httpOnly refresh cookie.
   * Single flight in this tab and across tabs (see `refreshAccessToken`);
   * stores the new token in localStorage, removes it only on a 401/403 answer.
   * @param failedToken - The expired or rejected access token (defaults to the stored token)
   * @returns Object containing the new short-lived access token
   * @see POST /api/v1/auth/refresh
   */
  refresh: async (failedToken?: string | null): Promise<{ token: string }> => {
    const token = await refreshAccessToken(failedToken);
    return { token };
  },
  /**
   * Logout the current session (revokes the refresh token server-side and clears the cookie).
   * @see POST /api/v1/auth/logout
   */
  logout: async (token?: string): Promise<void> => {
    try {
      await api.post('/api/v1/auth/logout', null, {
        withCredentials: true,
        ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
      });
    } catch (error) {
      console.error('Failed to logout:', error);
      throw error;
    }
  },
  /**
   * Logout all sessions for the current user (revokes every refresh token).
   * @see POST /api/v1/auth/logout-all
   */
  logoutAll: async (): Promise<void> => {
    try {
      await api.post('/api/v1/auth/logout-all', null, { withCredentials: true });
    } catch (error) {
      console.error('Failed to logout all sessions:', error);
      throw error;
    }
  },
};

/** OIDC authentication service. Maps to `/api/v1/auth/oidc`. */
export const oidcService = {
  /**
   * Get OIDC configuration (public endpoint).
   * @returns OIDC config with enabled status and provider name
   * @see GET /api/v1/auth/oidc/config
   */
  getConfig: async (): Promise<{ enabled: boolean; provider_name: string; local_auth_enabled: boolean }> => {
    try {
      const response = await api.get('/api/v1/auth/oidc/config');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch OIDC config:', error);
      throw error;
    }
  },
  /**
   * Get the OIDC authorization URL to redirect the user to.
   * @param redirect - Optional URL to redirect to after authentication
   * @returns Object with redirect_url to the identity provider
   * @see GET /api/v1/auth/oidc/authorize
   */
  getAuthorizeUrl: async (redirect?: string): Promise<{ redirect_url: string }> => {
    try {
      const response = await api.get('/api/v1/auth/oidc/authorize', { params: redirect ? { redirect } : undefined });
      return response.data;
    } catch (error) {
      console.error('Failed to get OIDC authorize URL:', error);
      throw error;
    }
  },
};

/** Time limit of the UI config request, so a slow backend does not block the first render. */
const UI_CONFIG_TIMEOUT_MS = 5000;

/** Web UI display config service (branding). Maps to `/api/v1/ui-config`. */
export const uiConfigService = {
  /**
   * Get the display values of the web UI: title, logo URL and favicon URL.
   * Public endpoint (no token), so the login page can use it.
   * @returns The UI config
   * @see GET /api/v1/ui-config
   */
  get: async (): Promise<UIConfig> => {
    const response = await api.get('/api/v1/ui-config', { timeout: UI_CONFIG_TIMEOUT_MS });
    return response.data;
  },
};

/** Version ID that selects the unpublished working copy in a version diff. */
export const WORKING_COPY_VERSION_ID = 'working';

/** Stack template service for managing reusable deployment templates. Maps to `/api/v1/templates`. */
export const templateService = {
  /**
   * List all stack templates.
   * @returns Array of stack templates
   * @see GET /api/v1/templates
   */
  list: async (): Promise<StackTemplate[]> => {
    try {
      const response = await api.get('/api/v1/templates');
      const body = response.data;
      return Array.isArray(body) ? body : body.data ?? [];
    } catch (error) {
      console.error('Failed to fetch templates:', error);
      throw error;
    }
  },
  /**
   * List all stack templates that the user may see. Reads all pages with the
   * largest page size (the API returns 25 templates without `pageSize`).
   * Offset paging can skip a row when templates change during the load (see
   * fetchAllPages).
   * @returns All stack templates
   * @see GET /api/v1/templates?page=N&pageSize=100
   */
  listAll: async (): Promise<StackTemplate[]> => {
    try {
      return await fetchAllPages<StackTemplate>('/api/v1/templates');
    } catch (error) {
      console.error('Failed to fetch templates:', error);
      throw error;
    }
  },
  /**
   * Fetch a single template with its chart configurations.
   * @param id - Template ID
   * @returns Template with charts array merged in
   * @see GET /api/v1/templates/:id
   */
  get: async (id: string): Promise<StackTemplate> => {
    try {
      const response = await api.get(`/api/v1/templates/${id}`);
      const { charts, ...template } = response.data;
      return { ...template, charts: charts || [] };
    } catch (error) {
      console.error('Failed to fetch template:', error);
      throw error;
    }
  },
  /**
   * Create a new stack template.
   * @param data - Template fields. `charts` creates the initial chart set in the same transaction; the API checks all chart values first, so a 400 creates nothing.
   * @returns The created template
   * @see POST /api/v1/templates
   */
  create: async (data: Partial<Omit<StackTemplate, 'charts'>> & { charts?: CreateTemplateChartRequest[] }): Promise<StackTemplate> => {
    try {
      const response = await api.post('/api/v1/templates', data);
      return response.data;
    } catch (error) {
      console.error('Failed to create template:', error);
      throw error;
    }
  },
  /**
   * Update an existing template.
   * @param id - Template ID
   * @param data - Fields to update
   * @returns The updated template
   * @see PUT /api/v1/templates/:id
   */
  update: async (id: string, data: Partial<StackTemplate>): Promise<StackTemplate> => {
    try {
      const response = await api.put(`/api/v1/templates/${id}`, data);
      return response.data;
    } catch (error) {
      console.error('Failed to update template:', error);
      throw error;
    }
  },
  /**
   * Delete a template.
   * @param id - Template ID
   * @see DELETE /api/v1/templates/:id
   */
  delete: async (id: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/templates/${id}`);
    } catch (error) {
      console.error('Failed to delete template:', error);
      throw error;
    }
  },
  /**
   * Publish the working copy of a template as a release. Creates a version
   * snapshot. When nothing changed since the latest release, the API creates
   * no snapshot (`snapshotCreated` is false). A version that already exists
   * gives HTTP 409.
   * @param id - Template ID
   * @param data - Optional release version and change summary
   * @returns The template and whether the API created a new snapshot
   * @see POST /api/v1/templates/:id/publish
   */
  publish: async (id: string, data?: PublishTemplateRequest): Promise<PublishTemplateResult> => {
    try {
      const body = data && (data.version || data.change_summary) ? data : undefined;
      const response = body
        ? await api.post(`/api/v1/templates/${id}/publish`, body)
        : await api.post(`/api/v1/templates/${id}/publish`);
      const { snapshot_created: snapshotCreated, ...template } = (response.data ?? {}) as StackTemplate & {
        snapshot_created?: unknown;
      };
      return {
        template: template as StackTemplate,
        snapshotCreated: typeof snapshotCreated === 'boolean' ? snapshotCreated : true,
      };
    } catch (error) {
      console.error('Failed to publish template:', error);
      throw error;
    }
  },
  /**
   * Unpublish a template, hiding it from the gallery.
   * @param id - Template ID
   * @returns The unpublished template
   * @see POST /api/v1/templates/:id/unpublish
   */
  unpublish: async (id: string): Promise<StackTemplate> => {
    try {
      const response = await api.post(`/api/v1/templates/${id}/unpublish`);
      return response.data;
    } catch (error) {
      console.error('Failed to unpublish template:', error);
      throw error;
    }
  },
  /**
   * Instantiate a template into a new stack definition.
   * @param id - Template ID
   * @param data - Instance name and configuration overrides
   * @returns The created stack definition
   * @see POST /api/v1/templates/:id/instantiate
   */
  instantiate: async (id: string, data: InstantiateTemplateRequest): Promise<StackDefinition> => {
    try {
      const response = await api.post(`/api/v1/templates/${id}/instantiate`, data);
      return response.data.definition ?? response.data;
    } catch (error) {
      console.error('Failed to instantiate template:', error);
      throw error;
    }
  },
  /**
   * Clone a template, creating an independent copy.
   * @param id - Template ID to clone
   * @param data - Optional name and team_id of the copy; the server uses "<name> (Copy)" and the team of the source when omitted
   * @returns The cloned template
   * @see POST /api/v1/templates/:id/clone
   */
  clone: async (id: string, data?: { name?: string; team_id?: string }): Promise<StackTemplate> => {
    try {
      const response = await api.post(`/api/v1/templates/${id}/clone`, data ?? {});
      return response.data;
    } catch (error) {
      console.error('Failed to clone template:', error);
      throw error;
    }
  },
  /**
   * Add a chart configuration to a template.
   * @param id - Template ID
   * @param data - Chart config to add
   * @returns The created template chart config
   * @see POST /api/v1/templates/:id/charts
   */
  addChart: async (id: string, data: CreateTemplateChartRequest): Promise<TemplateChartConfig> => {
    try {
      const response = await api.post(`/api/v1/templates/${id}/charts`, data);
      return response.data;
    } catch (error) {
      console.error('Failed to add template chart:', error);
      throw error;
    }
  },
  /**
   * Update a chart configuration within a template.
   * @param id - Template ID
   * @param chartId - Chart config ID
   * @param data - Fields to update
   * @returns The updated template chart config
   * @see PUT /api/v1/templates/:id/charts/:chartId
   */
  updateChart: async (id: string, chartId: string, data: Partial<TemplateChartConfig>): Promise<TemplateChartConfig> => {
    try {
      const response = await api.put(`/api/v1/templates/${id}/charts/${chartId}`, data);
      return response.data;
    } catch (error) {
      console.error('Failed to update template chart:', error);
      throw error;
    }
  },
  /**
   * Remove a chart configuration from a template.
   * @param id - Template ID
   * @param chartId - Chart config ID
   * @see DELETE /api/v1/templates/:id/charts/:chartId
   */
  deleteChart: async (id: string, chartId: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/templates/${id}/charts/${chartId}`);
    } catch (error) {
      console.error('Failed to delete template chart:', error);
      throw error;
    }
  },
  /**
   * One-click deploy: create an instance from a template and deploy it immediately.
   * @param id - Template ID
   * @param data - Quick deploy options (cluster, TTL, etc.)
   * @returns The created instance and deployment result
   * @see POST /api/v1/templates/:id/quick-deploy
   */
  quickDeploy: async (id: string, data: QuickDeployRequest): Promise<QuickDeployResponse> => {
    try {
      const response = await api.post(`/api/v1/templates/${id}/quick-deploy`, data);
      return response.data;
    } catch (error) {
      console.error('Failed to quick deploy template:', error);
      throw error;
    }
  },
  /**
   * Bulk delete unpublished templates.
   * @param templateIds - Array of template IDs to delete
   * @returns Bulk operation results
   * @see POST /api/v1/templates/bulk/delete
   */
  bulkDelete: async (templateIds: string[]): Promise<BulkTemplateResponse> => {
    const response = await api.post('/api/v1/templates/bulk/delete', { template_ids: templateIds });
    return response.data;
  },
  /**
   * Bulk publish templates.
   * @param templateIds - Array of template IDs to publish
   * @returns Bulk operation results
   * @see POST /api/v1/templates/bulk/publish
   */
  bulkPublish: async (templateIds: string[]): Promise<BulkTemplateResponse> => {
    const response = await api.post('/api/v1/templates/bulk/publish', { template_ids: templateIds });
    return response.data;
  },
  /**
   * Bulk unpublish templates.
   * @param templateIds - Array of template IDs to unpublish
   * @returns Bulk operation results
   * @see POST /api/v1/templates/bulk/unpublish
   */
  bulkUnpublish: async (templateIds: string[]): Promise<BulkTemplateResponse> => {
    const response = await api.post('/api/v1/templates/bulk/unpublish', { template_ids: templateIds });
    return response.data;
  },
  /**
   * List all versions of a template, newest first.
   * @param templateId - Template ID
   * @returns Array of template versions
   * @see GET /api/v1/templates/:id/versions
   */
  listVersions: async (templateId: string): Promise<TemplateVersion[]> => {
    try {
      const response = await api.get(`/api/v1/templates/${templateId}/versions`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch template versions:', error);
      throw error;
    }
  },
  /**
   * Fetch a single version with its snapshot data.
   * @param templateId - Template ID
   * @param versionId - Version ID
   * @returns Template version with snapshot
   * @see GET /api/v1/templates/:id/versions/:versionId
   */
  getVersion: async (templateId: string, versionId: string): Promise<TemplateVersion> => {
    try {
      const response = await api.get(`/api/v1/templates/${templateId}/versions/${versionId}`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch template version:', error);
      throw error;
    }
  },
  /**
   * Diff two versions of a template, showing per-chart YAML differences.
   * Pass `WORKING_COPY_VERSION_ID` (the default) as the right side to compare
   * a release with the unpublished working copy.
   * @param templateId - Template ID
   * @param leftId - Left version ID
   * @param rightId - Right version ID, or `WORKING_COPY_VERSION_ID` for the working copy
   * @returns Diff response with chart-level differences
   * @see GET /api/v1/templates/:id/versions/diff?left=ID&right=ID
   */
  diffVersions: async (
    templateId: string,
    leftId: string,
    rightId: string = WORKING_COPY_VERSION_ID,
  ): Promise<VersionDiffResponse> => {
    try {
      const response = await api.get(`/api/v1/templates/${templateId}/versions/diff`, {
        params: { left: leftId, right: rightId },
      });
      return response.data;
    } catch (error) {
      console.error('Failed to diff template versions:', error);
      throw error;
    }
  },
};

/** Stack definition service for managing Helm-based stack configurations. Maps to `/api/v1/stack-definitions`. */
export const definitionService = {
  /**
   * List stack definitions with optional server-side pagination.
   * Unwraps the pagination envelope and returns only the data array.
   * For full pagination metadata, use `listPaged()`.
   * @param params - Optional pagination parameters (page, pageSize)
   * @returns Array of stack definitions
   * @see GET /api/v1/stack-definitions
   */
  list: async (params?: { page?: number; pageSize?: number }): Promise<StackDefinition[]> => {
    try {
      const response = await api.get('/api/v1/stack-definitions', { params });
      // The API returns { data: [...], total, page, pageSize }.
      // Return the data array for backward compatibility with callers.
      const body = response.data;
      if (body && Array.isArray(body.data)) {
        return body.data;
      }
      // Fallback for unexpected shapes.
      return Array.isArray(body) ? body : [];
    } catch (error) {
      console.error('Failed to fetch definitions:', error);
      throw error;
    }
  },

  /**
   * List all stack definitions. Reads all pages with the largest page size.
   * Use it for pickers that must offer every definition. Offset paging can
   * skip a row when definitions change during the load (see fetchAllPages).
   * @returns All stack definitions
   * @see GET /api/v1/stack-definitions?page=N&pageSize=100
   */
  listAll: async (): Promise<StackDefinition[]> => {
    try {
      return await fetchAllPages<StackDefinition>('/api/v1/stack-definitions');
    } catch (error) {
      console.error('Failed to fetch definitions:', error);
      throw error;
    }
  },

  /**
   * List stack definitions with full pagination metadata.
   * @param params - Optional pagination parameters (page, pageSize)
   * @returns Paginated response envelope with data, total, page, pageSize
   * @see GET /api/v1/stack-definitions
   */
  listPaged: async (params?: { page?: number; pageSize?: number }): Promise<{
    data: StackDefinition[];
    total: number;
    page: number;
    pageSize: number;
  }> => {
    try {
      const response = await api.get('/api/v1/stack-definitions', { params });
      return response.data;
    } catch (error) {
      console.error('Failed to fetch definitions:', error);
      throw error;
    }
  },
  /**
   * Fetch a single definition with its chart configurations.
   * @param id - Definition ID
   * @returns Definition with charts array merged in
   * @see GET /api/v1/stack-definitions/:id
   */
  get: async (id: string): Promise<StackDefinition> => {
    try {
      const response = await api.get(`/api/v1/stack-definitions/${id}`);
      const data = response.data;
      if (data.definition) {
        return { ...data.definition, charts: data.charts || [] };
      }
      return { ...data, charts: data.charts || [] };
    } catch (error) {
      console.error('Failed to fetch definition:', error);
      throw error;
    }
  },
  /**
   * Create a new stack definition.
   * @param data - Definition fields
   * @returns The created definition
   * @see POST /api/v1/stack-definitions
   */
  create: async (data: Partial<StackDefinition>): Promise<StackDefinition> => {
    try {
      const response = await api.post('/api/v1/stack-definitions', data);
      return response.data;
    } catch (error) {
      console.error('Failed to create definition:', error);
      throw error;
    }
  },
  /**
   * Update an existing stack definition.
   * @param id - Definition ID
   * @param data - Fields to update
   * @returns The updated definition
   * @see PUT /api/v1/stack-definitions/:id
   */
  update: async (id: string, data: Partial<StackDefinition>): Promise<StackDefinition> => {
    try {
      const response = await api.put(`/api/v1/stack-definitions/${id}`, data);
      return response.data;
    } catch (error) {
      console.error('Failed to update definition:', error);
      throw error;
    }
  },
  /**
   * Delete a stack definition.
   * @param id - Definition ID
   * @see DELETE /api/v1/stack-definitions/:id
   */
  delete: async (id: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/stack-definitions/${id}`);
    } catch (error) {
      console.error('Failed to delete definition:', error);
      throw error;
    }
  },
  /**
   * Add a chart configuration to a definition.
   * @param id - Definition ID
   * @param data - Chart config to add
   * @returns The created chart config
   * @see POST /api/v1/stack-definitions/:id/charts
   */
  addChart: async (id: string, data: CreateChartConfigRequest): Promise<ChartConfig> => {
    try {
      const response = await api.post(`/api/v1/stack-definitions/${id}/charts`, data);
      return response.data;
    } catch (error) {
      console.error('Failed to add chart:', error);
      throw error;
    }
  },
  /**
   * Update a chart configuration within a definition.
   * @param id - Definition ID
   * @param chartId - Chart config ID
   * @param data - Fields to update
   * @returns The updated chart config
   * @see PUT /api/v1/stack-definitions/:id/charts/:chartId
   */
  updateChart: async (id: string, chartId: string, data: Partial<ChartConfig>): Promise<ChartConfig> => {
    try {
      const response = await api.put(`/api/v1/stack-definitions/${id}/charts/${chartId}`, data);
      return response.data;
    } catch (error) {
      console.error('Failed to update chart:', error);
      throw error;
    }
  },
  /**
   * Remove a chart configuration from a definition.
   * @param id - Definition ID
   * @param chartId - Chart config ID
   * @see DELETE /api/v1/stack-definitions/:id/charts/:chartId
   */
  deleteChart: async (id: string, chartId: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/stack-definitions/${id}/charts/${chartId}`);
    } catch (error) {
      console.error('Failed to delete chart:', error);
      throw error;
    }
  },
  /**
   * Export a stack definition as a portable JSON bundle.
   * @param id - Definition ID
   * @returns The export bundle containing definition and charts
   * @see GET /api/v1/stack-definitions/:id/export
   */
  exportDefinition: async (id: string): Promise<DefinitionExportBundle> => {
    try {
      const response = await api.get(`/api/v1/stack-definitions/${id}/export`);
      return response.data;
    } catch (error) {
      console.error('Failed to export definition:', error);
      throw error;
    }
  },
  /**
   * Import a stack definition from a JSON bundle.
   * @param bundle - The export bundle to import
   * @returns The created stack definition, with warnings (for example a source template that was not linked)
   * @see POST /api/v1/stack-definitions/import
   */
  importDefinition: async (bundle: DefinitionExportBundle): Promise<ImportDefinitionResponse> => {
    try {
      const response = await api.post('/api/v1/stack-definitions/import', bundle);
      return response.data;
    } catch (error) {
      console.error('Failed to import definition:', error);
      throw error;
    }
  },
  /**
   * Check if a template upgrade is available for a definition.
   * @param definitionId - Definition ID
   * @returns Upgrade check result with change details
   * @see GET /api/v1/stack-definitions/:id/check-upgrade
   */
  checkUpgrade: async (definitionId: string): Promise<UpgradeCheckResponse> => {
    try {
      const response = await api.get(`/api/v1/stack-definitions/${definitionId}/check-upgrade`);
      return response.data;
    } catch (error) {
      console.error('Failed to check for upgrade:', error);
      throw error;
    }
  },
  /**
   * Apply a template upgrade to a definition, updating its charts to match the latest template version.
   * @param definitionId - Definition ID
   * @returns The updated definition
   * @see POST /api/v1/stack-definitions/:id/upgrade
   */
  applyUpgrade: async (definitionId: string): Promise<StackDefinition> => {
    try {
      const response = await api.post(`/api/v1/stack-definitions/${definitionId}/upgrade`);
      return response.data;
    } catch (error) {
      console.error('Failed to apply upgrade:', error);
      throw error;
    }
  },
  /**
   * Link a definition to a published template version, or remove the link.
   * The charts and the values of the definition do not change.
   * @param definitionId - Definition ID
   * @param templateId - Template ID; an empty string removes the link
   * @param version - A published version of the template; empty means the latest
   * @returns The updated definition
   * @see PUT /api/v1/stack-definitions/:id/template-link
   */
  setTemplateLink: async (definitionId: string, templateId: string, version = ''): Promise<StackDefinition> => {
    try {
      const response = await api.put(`/api/v1/stack-definitions/${definitionId}/template-link`, {
        template_id: templateId,
        version,
      });
      return response.data;
    } catch (error) {
      console.error('Failed to set template link:', error);
      throw error;
    }
  },
};

/** Options of the instance status and pods requests. */
export interface InstanceStatusOptions {
  /** Add the query `exec_hints=true`. Older servers ignore it. */
  execHints?: boolean;
}

/**
 * GET a namespace status; adds `exec_hints=true` only when the option is set.
 * @param url - Request path (client paths include `/api/v1`)
 * @param options - `execHints: true` adds the query `exec_hints=true`
 * @returns The Axios response with the namespace status
 * @see GET /api/v1/stack-instances/:id/status
 * @see GET /api/v1/stack-instances/:id/pods
 */
const getWithExecHints = (url: string, options?: InstanceStatusOptions) =>
  options?.execHints ? api.get<NamespaceStatus>(url, { params: { exec_hints: true } }) : api.get<NamespaceStatus>(url);

/** Stack instance service for managing deployed stack instances. Maps to `/api/v1/stack-instances`. */
export const instanceService = {
  /**
   * List stack instances with server-side pagination.
   * Unwraps the pagination envelope and returns only the data array.
   * For full pagination metadata, use `listPaged()`.
   * @param params - Optional pagination parameters (page, pageSize)
   * @returns Array of stack instances
   * @see GET /api/v1/stack-instances
   */
  list: async (params?: { page?: number; pageSize?: number }): Promise<StackInstance[]> => {
    try {
      const response = await api.get('/api/v1/stack-instances', { params });
      // The API returns { data: [...], total, page, pageSize }.
      // Return the data array for backward compatibility with callers.
      const body = response.data;
      if (body && Array.isArray(body.data)) {
        return body.data;
      }
      // Fallback for unexpected shapes.
      return Array.isArray(body) ? body : [];
    } catch (error) {
      console.error('Failed to fetch instances:', error);
      throw error;
    }
  },

  /**
   * List all stack instances. Reads all pages with the largest page size.
   * Use it where the page must see every instance (client-side search and
   * filters, instance pickers). Offset paging can skip a row when instances
   * change during the load (see fetchAllPages).
   * @param params - Optional server filters: `owner: 'me'`, `following: 'me'` or `team: 'mine'`
   * @returns All stack instances that match the filters
   * @see GET /api/v1/stack-instances?page=N&pageSize=100
   */
  listAll: async (params?: InstanceListFilter): Promise<StackInstance[]> => {
    try {
      return await fetchAllPages<StackInstance>('/api/v1/stack-instances', params);
    } catch (error) {
      console.error('Failed to fetch instances:', error);
      throw error;
    }
  },

  /**
   * List stack instances with full pagination metadata.
   * @param params - Optional pagination parameters (page, pageSize)
   * @returns Paginated response envelope with data, total, page, pageSize
   * @see GET /api/v1/stack-instances
   */
  listPaged: async (params?: { page?: number; pageSize?: number }): Promise<{
    data: StackInstance[];
    total: number;
    page: number;
    pageSize: number;
  }> => {
    try {
      const response = await api.get('/api/v1/stack-instances', { params });
      return response.data;
    } catch (error) {
      console.error('Failed to fetch instances:', error);
      throw error;
    }
  },
  /**
   * Fetch a single stack instance.
   * @param id - Instance ID
   * @returns The stack instance
   * @see GET /api/v1/stack-instances/:id
   */
  get: async (id: string): Promise<StackInstance> => {
    try {
      const response = await api.get(`/api/v1/stack-instances/${id}`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch instance:', error);
      throw error;
    }
  },
  /**
   * Create a new stack instance.
   * @param data - Instance fields
   * @returns The created instance
   * @see POST /api/v1/stack-instances
   */
  create: async (data: Partial<StackInstance>): Promise<StackInstance> => {
    try {
      const response = await api.post('/api/v1/stack-instances', data);
      return response.data;
    } catch (error) {
      console.error('Failed to create instance:', error);
      throw error;
    }
  },
  /**
   * Update an existing stack instance.
   * @param id - Instance ID
   * @param data - Fields to update
   * @returns The updated instance
   * @see PUT /api/v1/stack-instances/:id
   */
  update: async (id: string, data: Partial<StackInstance>): Promise<StackInstance> => {
    try {
      const response = await api.put(`/api/v1/stack-instances/${id}`, data);
      return response.data;
    } catch (error) {
      console.error('Failed to update instance:', error);
      throw error;
    }
  },
  /**
   * Delete a stack instance.
   * @param id - Instance ID
   * @returns True when a cleanup started first (202), false when the stack is gone (204)
   * @see DELETE /api/v1/stack-instances/:id
   */
  delete: async (id: string): Promise<boolean> => {
    try {
      // 202: the stack has cluster resources, and a cleanup runs before the delete.
      const response = await api.delete(`/api/v1/stack-instances/${id}`);
      return response.status === 202;
    } catch (error) {
      console.error('Failed to delete instance:', error);
      throw error;
    }
  },
  /**
   * Clone an instance, creating an independent copy. The copy gets the value,
   * branch and quota overrides of the source.
   * @param id - Instance ID to clone
   * @param data - Optional name of the copy (RFC 1123 label; the server picks a free `<name>-copy[-N]` when omitted), branch and TTL in minutes
   * @returns The cloned instance
   * @see POST /api/v1/stack-instances/:id/clone
   */
  clone: async (id: string, data: CloneInstanceRequest): Promise<StackInstance> => {
    try {
      const response = await api.post(`/api/v1/stack-instances/${id}/clone`, data);
      return response.data;
    } catch (error) {
      console.error('Failed to clone instance:', error);
      throw error;
    }
  },
  /**
   * Fetch all value overrides for an instance.
   * @param id - Instance ID
   * @returns Array of per-chart value overrides
   * @see GET /api/v1/stack-instances/:id/overrides
   */
  getOverrides: async (id: string): Promise<ValueOverride[]> => {
    try {
      const response = await api.get(`/api/v1/stack-instances/${id}/overrides`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch overrides:', error);
      throw error;
    }
  },
  /**
   * Set a value override for a specific chart in an instance.
   * @param id - Instance ID
   * @param chartConfigId - Chart config ID to override
   * @param data - YAML values string
   * @returns The created or updated override. The API answers 400 for values that the deploy cannot parse.
   * @see PUT /api/v1/stack-instances/:id/overrides/:chartConfigId
   */
  setOverride: async (id: string, chartConfigId: string, data: { values: string }): Promise<ValueOverride> => {
    try {
      const response = await api.put(`/api/v1/stack-instances/${id}/overrides/${chartConfigId}`, data);
      return response.data;
    } catch (error) {
      console.error('Failed to set override:', error);
      throw error;
    }
  },
  /**
   * Delete the value override of one chart in an instance.
   * @param id - Instance ID
   * @param chartConfigId - Chart config ID whose override is removed
   * @returns Resolves when the override is deleted
   * @see DELETE /api/v1/stack-instances/:id/overrides/:chartConfigId
   */
  deleteOverride: async (id: string, chartConfigId: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/stack-instances/${id}/overrides/${chartConfigId}`);
    } catch (error) {
      console.error('Failed to delete override:', error);
      throw error;
    }
  },
  /**
   * Export the merged Helm values of all charts as a ZIP archive
   * (one `<chart>/values.yaml` per chart). The body is returned as a Blob
   * without text conversion.
   * @param id - Instance ID
   * @param instanceName - Instance name, used for the fallback file name when the response has no readable `Content-Disposition`
   * @returns The ZIP Blob and the file name from `Content-Disposition` (fallback `<instance-name>-values.zip`)
   * @see GET /api/v1/stack-instances/:id/values
   */
  exportValues: async (id: string, instanceName?: string): Promise<ValuesExport> => {
    try {
      const response = await api.get<Blob>(`/api/v1/stack-instances/${id}/values`, { responseType: 'blob' });
      return {
        blob: response.data,
        filename: filenameFromContentDisposition(response.headers?.['content-disposition'])
          ?? `${instanceName || id}-values.zip`,
      };
    } catch (error) {
      console.error('Failed to export values:', error);
      throw error;
    }
  },
  /**
   * Export the merged Helm values of one chart as a YAML file.
   * The body is returned as a Blob without text conversion.
   * @param id - Instance ID
   * @param chartConfigId - Chart config ID
   * @param fallbackFilename - File name to use when the response has no readable `Content-Disposition` (default `<chartConfigId>-values.yaml`)
   * @returns The YAML Blob and the file name
   * @see GET /api/v1/stack-instances/:id/values/:chartId
   */
  exportChartValues: async (id: string, chartConfigId: string, fallbackFilename?: string): Promise<ValuesExport> => {
    try {
      const response = await api.get<Blob>(`/api/v1/stack-instances/${id}/values/${chartConfigId}`, { responseType: 'blob' });
      return {
        blob: response.data,
        filename: filenameFromContentDisposition(response.headers?.['content-disposition'])
          ?? fallbackFilename ?? `${chartConfigId}-values.yaml`,
      };
    } catch (error) {
      console.error('Failed to export chart values:', error);
      throw error;
    }
  },
  /**
   * Deploy an instance to the target cluster.
   * @param id - Instance ID
   * @returns Deployment log ID and status message
   * @see POST /api/v1/stack-instances/:id/deploy
   */
  deploy: async (id: string): Promise<{ log_id: string; message: string }> => {
    try {
      const response = await api.post(`/api/v1/stack-instances/${id}/deploy`);
      return response.data;
    } catch (error) {
      console.error('Failed to deploy instance:', error);
      throw error;
    }
  },
  /**
   * Stop (undeploy) an instance from the cluster.
   * @param id - Instance ID
   * @returns Deployment log ID and status message
   * @see POST /api/v1/stack-instances/:id/stop
   */
  stop: async (id: string): Promise<{ log_id: string; message: string }> => {
    try {
      const response = await api.post(`/api/v1/stack-instances/${id}/stop`);
      return response.data;
    } catch (error) {
      console.error('Failed to stop instance:', error);
      throw error;
    }
  },
  /**
   * Clean the Kubernetes namespace associated with an instance.
   * @param id - Instance ID
   * @returns Deployment log ID and status message
   * @see POST /api/v1/stack-instances/:id/clean
   */
  clean: async (id: string): Promise<{ log_id: string; message: string }> => {
    try {
      const response = await api.post(`/api/v1/stack-instances/${id}/clean`);
      return response.data;
    } catch (error) {
      console.error('Failed to clean namespace:', error);
      throw error;
    }
  },
  /**
   * Roll the Helm releases of an instance back. Without a target, each chart
   * goes back one revision.
   * @param id - Instance ID
   * @param targetLogId - Optional ID of a successful deploy log of this instance to roll back to
   * @returns Deployment log ID, status message, target, values drift flag and an optional warning
   * @see POST /api/v1/stack-instances/:id/rollback
   */
  rollback: async (id: string, targetLogId?: string): Promise<RollbackResponse> => {
    try {
      const response = await api.post(
        `/api/v1/stack-instances/${id}/rollback`,
        targetLogId ? { target_log_id: targetLogId } : {},
      );
      return response.data;
    } catch (error) {
      console.error('Failed to roll back instance:', error);
      throw error;
    }
  },
  /**
   * List the custom actions that can run on an instance, with their UI
   * metadata and a can_invoke flag for the current user.
   * @param id - Instance ID
   * @returns The actions (empty when no action is registered)
   * @see GET /api/v1/stack-instances/:id/actions
   */
  listActions: async (id: string): Promise<InstanceActionList> => {
    try {
      const response = await api.get(`/api/v1/stack-instances/${id}/actions`);
      return response.data;
    } catch (error) {
      console.error('Failed to list actions:', error);
      throw error;
    }
  },
  /**
   * Run a custom action on an instance.
   * @param id - Instance ID
   * @param name - Action name
   * @param parameters - Optional parameters for the action subscriber
   * @returns The subscriber status code and result; job_id for an asynchronous action with a job log
   * @see POST /api/v1/stack-instances/:id/actions/:name
   */
  invokeAction: async (
    id: string,
    name: string,
    parameters?: Record<string, string | boolean>,
  ): Promise<ActionInvokeResult> => {
    try {
      const response = await api.post(
        `/api/v1/stack-instances/${id}/actions/${encodeURIComponent(name)}`,
        parameters && Object.keys(parameters).length > 0 ? { parameters } : {},
      );
      return response.data;
    } catch (error) {
      console.error('Failed to run action:', error);
      throw error;
    }
  },
  /**
   * Read one chunk of the job log of an asynchronous action. Poll with
   * next_offset until done is true.
   * @param id - Instance ID
   * @param name - Action name
   * @param jobId - Job ID from the invoke result
   * @param offset - Byte offset to read from
   * @param signal - Optional AbortSignal; aborting it cancels the request (the promise rejects with a cancel error)
   * @returns The log chunk, the next offset, the job status and the done flag
   * @see GET /api/v1/stack-instances/:id/actions/:name/jobs/:job_id/log
   */
  getActionJobLog: async (
    id: string,
    name: string,
    jobId: string,
    offset = 0,
    signal?: AbortSignal,
  ): Promise<ActionJobLog> => {
    try {
      const response = await api.get(
        `/api/v1/stack-instances/${id}/actions/${encodeURIComponent(name)}/jobs/${encodeURIComponent(jobId)}/log`,
        { params: { offset }, signal },
      );
      return response.data;
    } catch (error) {
      if (!axios.isCancel(error)) console.error('Failed to read action job log:', error);
      throw error;
    }
  },
  /**
   * Fetch one page of the stored custom action runs of an instance, newest first.
   * @param id - Instance ID
   * @param options - Page size, cursor of the next page and an optional AbortSignal
   * @returns The page: rows, the can_view_logs flag of the current user and the next cursor
   * @see GET /api/v1/stack-instances/:id/action-runs
   */
  listActionRuns: async (id: string, options: ActionRunPageOptions = {}): Promise<ActionRunPage> => {
    try {
      const response = await api.get(`/api/v1/stack-instances/${id}/action-runs`, {
        params: { limit: options.limit, cursor: options.cursor || undefined },
        signal: options.signal,
      });
      const payload = response.data;
      return {
        instance_id: payload?.instance_id ?? id,
        can_view_logs: payload?.can_view_logs === true,
        data: Array.isArray(payload?.data) ? payload.data : [],
        next_cursor: payload?.next_cursor || undefined,
      };
    } catch (error) {
      if (!options.signal?.aborted) console.error('Failed to list action runs:', error);
      throw error;
    }
  },
  /**
   * Fetch one page of the deployment history of an instance, newest first.
   * The rows have no output (view=summary). The first page also has the
   * total and the highlights (running, current, latest failure).
   * @param id - Instance ID
   * @param options - Page size, cursor of the next page, and action and status filters
   * @returns The page: rows, total (-1 with a cursor), next cursor and highlights
   * @see GET /api/v1/stack-instances/:id/deploy-log?view=summary
   */
  getDeployLogPage: async (id: string, options: DeployLogPageOptions = {}): Promise<DeployLogPage> => {
    const csv = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join(',') : v) || undefined;
    try {
      const response = await api.get(`/api/v1/stack-instances/${id}/deploy-log`, {
        params: {
          view: 'summary',
          limit: options.limit,
          cursor: options.cursor || undefined,
          action: csv(options.action),
          status: csv(options.status),
        },
      });
      const payload = response.data;
      // An older server can send a bare array.
      const data: DeploymentLog[] = Array.isArray(payload) ? payload : payload?.data ?? [];
      return {
        data,
        total: typeof payload?.total === 'number' ? payload.total : data.length,
        next_cursor: payload?.next_cursor || undefined,
        highlights: payload?.highlights ?? undefined,
      };
    } catch (error) {
      console.error('Failed to fetch deployment logs:', error);
      throw error;
    }
  },
  /**
   * Fetch one deployment log with its output and error message.
   * @param id - Instance ID
   * @param logId - Deployment log ID
   * @returns The deployment log with output
   * @see GET /api/v1/stack-instances/:id/deploy-log/:logId
   */
  getDeployLogEntry: async (id: string, logId: string): Promise<DeploymentLog> => {
    try {
      const response = await api.get(`/api/v1/stack-instances/${id}/deploy-log/${encodeURIComponent(logId)}`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch the deployment log:', error);
      throw error;
    }
  },
  /**
   * Get live Kubernetes namespace status for an instance.
   * @param id - Instance ID
   * @param options - `execHints: true` adds the query `exec_hints=true`: for a caller who may
   *   exec, the status then has `exec_hints`, `exec_containers` and `exec_default_container`.
   *   Older servers ignore it.
   * @returns Namespace status with pod/service details
   * @see GET /api/v1/stack-instances/:id/status
   */
  getStatus: async (id: string, options?: InstanceStatusOptions): Promise<NamespaceStatus> => {
    try {
      const response = await getWithExecHints(`/api/v1/stack-instances/${id}/status`, options);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch instance status:', error);
      throw error;
    }
  },
  /**
   * Get detailed pod health status including container states and events.
   * @param id - Instance ID
   * @param options - `execHints: true` adds the query `exec_hints=true`: for a caller who may
   *   exec, the status then has `exec_hints`, `exec_containers` and `exec_default_container`.
   *   Older servers ignore it.
   * @returns Namespace status with pod details
   * @see GET /api/v1/stack-instances/:id/pods
   */
  getPods: async (id: string, options?: InstanceStatusOptions): Promise<NamespaceStatus> => {
    try {
      const response = await getWithExecHints(`/api/v1/stack-instances/${id}/pods`, options);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch pod status:', error);
      throw error;
    }
  },
  /**
   * Extend the expiry of an instance. Adds the minutes to the current expiry
   * (or to now, when the instance has already expired or has no expiry).
   * Does not change the TTL setting of the instance.
   * @param id - Instance ID
   * @param minutes - Minutes to add to the expiry
   * @returns The updated instance with the new `expires_at`
   * @see POST /api/v1/stack-instances/:id/extend
   */
  extend: async (id: string, minutes: number): Promise<StackInstance> => {
    try {
      const response = await api.post(`/api/v1/stack-instances/${id}/extend`, { minutes });
      return response.data;
    } catch (error) {
      console.error('Failed to extend TTL:', error);
      throw error;
    }
  },
  /**
   * Extend the expiry of an instance to a stop time. The time must be after
   * the current expiry and not later than now plus MAX_INSTANCE_TTL_DAYS.
   * Works for a TTL and for a fixed stop time; does not change the TTL setting.
   * @param id - Instance ID
   * @param until - The new expiry (ISO 8601)
   * @returns The updated instance with the new `expires_at`
   * @see POST /api/v1/stack-instances/:id/extend
   */
  extendUntil: async (id: string, until: string): Promise<StackInstance> => {
    try {
      const response = await api.post(`/api/v1/stack-instances/${id}/extend`, { until });
      return response.data;
    } catch (error) {
      console.error('Failed to extend TTL:', error);
      throw error;
    }
  },
  /**
   * Follow a stack instance. The current user then gets the in-app
   * notifications of the instance (filtered by the own notification preferences).
   * Following again is not an error.
   * @param id - Instance ID
   * @returns The follow state of the current user and the follower count
   * @see POST /api/v1/stack-instances/:id/follow
   */
  follow: async (id: string): Promise<FollowState> => {
    try {
      const response = await api.post(`/api/v1/stack-instances/${id}/follow`);
      return response.data;
    } catch (error) {
      console.error('Failed to follow instance:', error);
      throw error;
    }
  },
  /**
   * Stop following a stack instance. Unfollowing an instance that the user
   * does not follow is not an error.
   * @param id - Instance ID
   * @returns The follow state of the current user and the follower count
   * @see DELETE /api/v1/stack-instances/:id/follow
   */
  unfollow: async (id: string): Promise<FollowState> => {
    try {
      const response = await api.delete(`/api/v1/stack-instances/${id}/follow`);
      return response.data;
    } catch (error) {
      console.error('Failed to unfollow instance:', error);
      throw error;
    }
  },
  /**
   * Deploy multiple instances in bulk.
   * @param instanceIds - Array of instance IDs to deploy
   * @returns Bulk operation response with per-instance results
   * @see POST /api/v1/stack-instances/bulk/deploy
   */
  bulkDeploy: async (instanceIds: string[]): Promise<BulkOperationResponse> => {
    try {
      const response = await api.post('/api/v1/stack-instances/bulk/deploy', { instance_ids: instanceIds });
      return response.data;
    } catch (error) {
      console.error('Failed to bulk deploy instances:', error);
      throw error;
    }
  },
  /**
   * Stop multiple instances in bulk.
   * @param instanceIds - Array of instance IDs to stop
   * @returns Bulk operation response with per-instance results
   * @see POST /api/v1/stack-instances/bulk/stop
   */
  bulkStop: async (instanceIds: string[]): Promise<BulkOperationResponse> => {
    try {
      const response = await api.post('/api/v1/stack-instances/bulk/stop', { instance_ids: instanceIds });
      return response.data;
    } catch (error) {
      console.error('Failed to bulk stop instances:', error);
      throw error;
    }
  },
  /**
   * Clean namespaces for multiple instances in bulk.
   * @param instanceIds - Array of instance IDs to clean
   * @returns Bulk operation response with per-instance results
   * @see POST /api/v1/stack-instances/bulk/clean
   */
  bulkClean: async (instanceIds: string[]): Promise<BulkOperationResponse> => {
    try {
      const response = await api.post('/api/v1/stack-instances/bulk/clean', { instance_ids: instanceIds });
      return response.data;
    } catch (error) {
      console.error('Failed to bulk clean instances:', error);
      throw error;
    }
  },
  /**
   * Delete multiple instances in bulk.
   * @param instanceIds - Array of instance IDs to delete
   * @returns Bulk operation response with per-instance results
   * @see POST /api/v1/stack-instances/bulk/delete
   */
  bulkDelete: async (instanceIds: string[]): Promise<BulkOperationResponse> => {
    try {
      const response = await api.post('/api/v1/stack-instances/bulk/delete', { instance_ids: instanceIds });
      return response.data;
    } catch (error) {
      console.error('Failed to bulk delete instances:', error);
      throw error;
    }
  },
  /**
   * Compare two stack instances, returning per-chart value diffs.
   * @param leftId - ID of the left instance
   * @param rightId - ID of the right instance
   * @returns Comparison result with instance summaries and per-chart diffs
   * @see GET /api/v1/stack-instances/compare?left=ID&right=ID
   */
  compareInstances: async (leftId: string, rightId: string): Promise<CompareInstancesResponse> => {
    try {
      const response = await api.get('/api/v1/stack-instances/compare', {
        params: { left: leftId, right: rightId },
      });
      return response.data;
    } catch (error) {
      console.error('Failed to compare instances:', error);
      throw error;
    }
  },
  /**
   * Get the effective resource quota of a stack instance: the cluster quota merged with the instance override.
   * @param instanceId - Stack instance ID
   * @returns The effective values, the cluster quota, the override, the source of each field and whether the caller may change the override
   * @see GET /api/v1/stack-instances/:id/quota
   */
  getEffectiveQuota: async (instanceId: string): Promise<EffectiveQuota> => {
    try {
      const response = await api.get<EffectiveQuota>(`/api/v1/stack-instances/${instanceId}/quota`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch the effective quota:', error);
      throw error;
    }
  },
  /**
   * Get quota override for a stack instance.
   * @param instanceId - Stack instance ID
   * @returns The quota override, or null if not set
   * @see GET /api/v1/stack-instances/:id/quota-overrides
   */
  getQuotaOverride: async (instanceId: string): Promise<InstanceQuotaOverride | null> => {
    try {
      const response = await api.get<InstanceQuotaOverride>(`/api/v1/stack-instances/${instanceId}/quota-overrides`);
      return response.data;
    } catch (error: unknown) {
      if (error && typeof error === 'object' && 'response' in error) {
        const axiosError = error as { response?: { status?: number } };
        if (axiosError.response?.status === 404) return null;
      }
      throw error;
    }
  },
  /**
   * Set or update quota override for a stack instance.
   * @param instanceId - Stack instance ID
   * @param override - Quota override values (empty strings fall back to cluster defaults)
   * @returns The saved quota override
   * @see PUT /api/v1/stack-instances/:id/quota-overrides
   */
  setQuotaOverride: async (instanceId: string, override: Omit<InstanceQuotaOverride, 'id' | 'stack_instance_id' | 'created_at' | 'updated_at'>): Promise<InstanceQuotaOverride> => {
    const response = await api.put<InstanceQuotaOverride>(`/api/v1/stack-instances/${instanceId}/quota-overrides`, override);
    return response.data;
  },
  /**
   * Remove quota override for a stack instance (reverts to cluster defaults).
   * @param instanceId - Stack instance ID
   * @see DELETE /api/v1/stack-instances/:id/quota-overrides
   */
  deleteQuotaOverride: async (instanceId: string): Promise<void> => {
    await api.delete(`/api/v1/stack-instances/${instanceId}/quota-overrides`);
  },
  /**
   * Preview deployment changes for an instance.
   * @param id - The instance ID
   * @returns Per-chart diff of previous vs pending values
   * @see GET /api/v1/stack-instances/:id/deploy-preview
   */
  deployPreview: async (id: number | string): Promise<DeployPreviewResponse> => {
    try {
      const response = await api.get(`/api/v1/stack-instances/${id}/deploy-preview`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch deploy preview:', error);
      throw error;
    }
  },
};

/** Availability status for a supported Git provider. */
export interface ProviderStatus {
  /** Provider type: `azure_devops`, `github` or `gitlab`. */
  type: string;
  /** Whether the provider is configured on the backend. */
  available: boolean;
  /**
   * API origin of the provider (scheme, lowercase host and optional port, no
   * path), for example `https://gitlab.com` or `https://git.example.com:8443`.
   * Set only on the `gitlab` entry: the normalized GITLAB_BASE_URL, which
   * decides which repository hosts the backend routes to GitLab.
   */
  origin?: string;
}

/** Time a loaded branch list stays in the cache, in milliseconds. */
export const BRANCH_CACHE_TTL_MS = 60 * 1000;

/** Most branch list requests that run at the same time. */
export const BRANCH_MAX_CONCURRENT = 4;

/**
 * Timeout of one branch list request, in milliseconds. A stalled backend then
 * cannot hold one of the BRANCH_MAX_CONCURRENT slots for ever.
 */
export const BRANCH_REQUEST_TIMEOUT_MS = 30 * 1000;

/** Options for a branch list call. */
export interface BranchRequestOptions {
  /**
   * Cancels this call only. The shared request for the URL goes on while
   * other callers wait for it; it is aborted shortly after every caller has
   * cancelled (unless a new caller joins it first).
   */
  signal?: AbortSignal;
}

/** A cached branch list, or a branch list request in flight. */
interface BranchCacheEntry {
  promise: Promise<string[]>;
  /** Infinity while the request is in flight. */
  expiresAt: number;
  /** Callers that wait for the request in flight. */
  waiting: number;
  /** Aborts the shared request (only when no caller waits any more). */
  controller: AbortController;
}

/** Cached branch lists (or requests in flight), keyed by repository URL. */
const branchCache = new Map<string, BranchCacheEntry>();
let branchRequestsRunning = 0;
const branchRequestQueue: Array<() => void> = [];

/** Run a branch request when fewer than BRANCH_MAX_CONCURRENT requests run. */
const withBranchSlot = async <T>(task: () => Promise<T>): Promise<T> => {
  if (branchRequestsRunning >= BRANCH_MAX_CONCURRENT) {
    await new Promise<void>((resolve) => branchRequestQueue.push(resolve));
  }
  branchRequestsRunning += 1;
  try {
    return await task();
  } finally {
    branchRequestsRunning -= 1;
    branchRequestQueue.shift()?.();
  }
};

/**
 * Abort a branch request in flight that no caller waits for any more, after a
 * macrotask. A component that changes its URL list (or a StrictMode remount)
 * cancels its calls and starts new ones in the same task: a URL that is in
 * both lists joins the request again in that window and the request goes on.
 * @param repoUrl - Repository URL of the request
 * @param entry - The cache entry of the request
 */
const abortBranchRequestIfUnused = (repoUrl: string, entry: BranchCacheEntry): void => {
  setTimeout(() => {
    if (entry.waiting > 0 || entry.expiresAt !== Number.POSITIVE_INFINITY) return;
    // Drop it from the cache, so no cancelled request is reused. A request
    // that is no longer cached (for example after clearBranchCache) is still
    // aborted: no caller can join it again, and it frees its slot.
    if (branchCache.get(repoUrl) === entry) branchCache.delete(repoUrl);
    entry.controller.abort();
  }, 0);
};

/** The error a cancelled branch list call rejects with. */
const branchAbortError = (): DOMException => new DOMException('Branch request cancelled', 'AbortError');

/**
 * Start the shared branch list request for a URL and cache it. The request
 * has no caller signal: only its own controller aborts it. A failed or
 * aborted request removes its cache entry.
 */
const startBranchRequest = (repoUrl: string): BranchCacheEntry => {
  const controller = new AbortController();
  const entry: BranchCacheEntry = {
    promise: Promise.resolve([]),
    expiresAt: Number.POSITIVE_INFINITY,
    waiting: 0,
    controller,
  };
  entry.promise = withBranchSlot(async () => {
    // Every caller cancelled while the request waited for a slot.
    if (controller.signal.aborted) throw branchAbortError();
    const response = await api.get('/api/v1/git/branches', {
      params: { repo: repoUrl },
      signal: controller.signal,
      timeout: BRANCH_REQUEST_TIMEOUT_MS,
    });
    return (response.data as Array<{ name: string }>).map((b) => b.name);
  }).then(
    (branches) => {
      entry.expiresAt = Date.now() + BRANCH_CACHE_TTL_MS;
      return branches;
    },
    (error: unknown) => {
      if (branchCache.get(repoUrl) === entry) branchCache.delete(repoUrl);
      if (!controller.signal.aborted) console.error('Failed to fetch branches:', error);
      throw error;
    },
  );
  // Callers get their own promises; this keeps a rejection that no caller
  // waits for (all cancelled) from being reported as unhandled.
  entry.promise.catch(() => undefined);
  branchCache.set(repoUrl, entry);
  return entry;
};

/**
 * Clear the branch list cache of gitService.branches (for example in tests).
 * @returns Nothing
 * @see GET /api/v1/git/branches
 */
export const clearBranchCache = (): void => {
  branchCache.clear();
};

/** Git provider service for branch listing and validation. Maps to `/api/v1/git`. */
export const gitService = {
  /**
   * List branches for a git repository (Azure DevOps, GitHub or GitLab).
   * Calls for the same URL share one request; a loaded list stays cached for
   * BRANCH_CACHE_TTL_MS. A failed request is not cached. At most
   * BRANCH_MAX_CONCURRENT requests run at the same time.
   *
   * An abort of `options.signal` rejects only this call at once, with a
   * DOMException named `AbortError`. Other callers of the same URL still get
   * the list. When every caller of a request in flight has cancelled, the
   * request is aborted after a macrotask and removed from the cache, so a
   * later call starts a new request. A call in that window (for example from
   * a component that re-renders with a changed URL list) joins the request
   * in flight instead. Each request times out after BRANCH_REQUEST_TIMEOUT_MS.
   * @param repoUrl - Repository URL (Azure DevOps, GitHub, or GitLab)
   * @param options - Optional abort signal that cancels this call
   * @returns Array of branch names
   * @see GET /api/v1/git/branches
   */
  branches: (repoUrl: string, options?: BranchRequestOptions): Promise<string[]> => {
    const signal = options?.signal;
    if (signal?.aborted) return Promise.reject(branchAbortError());

    const cached = branchCache.get(repoUrl);
    const entry = cached && cached.expiresAt > Date.now() ? cached : startBranchRequest(repoUrl);
    entry.waiting += 1;

    return new Promise<string[]>((resolve, reject) => {
      let settled = false;
      const release = (): void => {
        settled = true;
        entry.waiting -= 1;
        signal?.removeEventListener('abort', onAbort);
      };
      function onAbort(): void {
        if (settled) return;
        release();
        reject(branchAbortError());
        // The last caller of a request in flight left: abort the request
        // unless a caller joins it again before the deferred check.
        if (entry.waiting === 0 && entry.expiresAt === Number.POSITIVE_INFINITY) {
          abortBranchRequestIfUnused(repoUrl, entry);
        }
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      entry.promise.then(
        (branches) => {
          if (settled) return;
          release();
          resolve(branches);
        },
        (error: unknown) => {
          if (settled) return;
          release();
          reject(error);
        },
      );
    });
  },
  /**
   * Check whether a branch exists in a repository.
   * @param repoUrl - Repository URL
   * @param branch - Branch name to validate
   * @returns `true` if the branch exists
   * @see GET /api/v1/git/validate-branch
   */
  validateBranch: async (repoUrl: string, branch: string): Promise<boolean> => {
    try {
      const response = await api.get('/api/v1/git/validate-branch', { params: { repo: repoUrl, branch } });
      return response.data.valid;
    } catch (error) {
      console.error('Failed to validate branch:', error);
      throw error;
    }
  },
  /**
   * List availability statuses for supported Git providers.
   * @returns Array of provider status objects
   * @see GET /api/v1/git/providers
   */
  providers: async (): Promise<ProviderStatus[]> => {
    try {
      const response = await api.get<ProviderStatus[]>('/api/v1/git/providers');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch providers:', error);
      throw error;
    }
  },
};

/** Paginated response wrapper for audit log queries. */
export interface PaginatedAuditLogs {
  /** The audit log entries for the current page. */
  data: AuditLog[];
  /** Total number of matching entries across all pages, or -1 when the exact count is unknown. */
  total: number;
  /** Maximum entries per page. */
  limit: number;
  /** Number of entries skipped (for offset-based pagination). */
  offset: number;
}

/** Audit log service for viewing and exporting audit trail entries. Maps to `/api/v1/audit-logs`. */
export const auditService = {
  /**
   * Fetch a paginated, filterable list of audit log entries.
   * @param filters - Optional filters (user ID, username, API key ID, entity type, entity ID, action, date range, pagination)
   * @returns Paginated audit log response
   * @see GET /api/v1/audit-logs
   */
  list: async (filters?: AuditLogFilters): Promise<PaginatedAuditLogs> => {
    try {
      const response = await api.get('/api/v1/audit-logs', { params: filters });
      return response.data;
    } catch (error) {
      console.error('Failed to fetch audit logs:', error);
      throw error;
    }
  },
  /**
   * Export audit logs as a downloadable file.
   * @param filters - Filters to apply before export (same fields as `list`, without pagination)
   * @param format - Export format (`'csv'` or `'json'`)
   * @see GET /api/v1/audit-logs/export
   */
  export: async (filters: AuditLogFilters, format: 'csv' | 'json' = 'json'): Promise<void> => {
    const params = new URLSearchParams();
    params.set('format', format);
    if (filters.user_id) params.set('user_id', filters.user_id);
    if (filters.username) params.set('username', filters.username);
    if (filters.api_key_id) params.set('api_key_id', filters.api_key_id);
    if (filters.entity_type) params.set('entity_type', filters.entity_type);
    if (filters.entity_id) params.set('entity_id', filters.entity_id);
    if (filters.action) params.set('action', filters.action);
    if (filters.start_date) params.set('start_date', filters.start_date);
    if (filters.end_date) params.set('end_date', filters.end_date);

    const response = await api.get('/api/v1/audit-logs/export', {
      params,
      responseType: 'blob',
    });

    const contentDisposition = response.headers['content-disposition'];
    let filename = `audit-logs.${format}`;
    if (contentDisposition) {
      const match = /filename=([^;]+)/.exec(contentDisposition);
      if (match) {
        filename = match[1].trim().replaceAll(/(^")|("$)/g, '');
      }
    }

    const url = globalThis.URL.createObjectURL(new Blob([response.data]));
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    link.remove();
    globalThis.URL.revokeObjectURL(url);
  },
};

/** User management service (admin). Maps to `/api/v1/users`. */
export const userService = {
  /**
   * List all registered users.
   * @returns Array of users
   * @see GET /api/v1/users
   */
  list: async (): Promise<User[]> => {
    try {
      const response = await api.get('/api/v1/users');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch users:', error);
      throw error;
    }
  },
  /**
   * Create a new user (admin action via registration endpoint).
   * @param data - User credentials and role
   * @returns The created user
   * @see POST /api/v1/auth/register
   */
  create: async (data: CreateUserRequest): Promise<User> => {
    try {
      const response = await api.post('/api/v1/auth/register', data);
      return response.data;
    } catch (error) {
      console.error('Failed to create user:', error);
      throw error;
    }
  },
  /**
   * Delete a user.
   * @param id - User ID
   * @see DELETE /api/v1/users/:id
   */
  delete: async (id: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/users/${id}`);
    } catch (error) {
      console.error('Failed to delete user:', error);
      throw error;
    }
  },
  /**
   * Reset a local user's password. Admin only. Revokes all active sessions.
   * @param id - User ID
   * @param password - New password (minimum 8 characters)
   * @see PUT /api/v1/users/:id/password
   */
  resetPassword: async (id: string, password: string): Promise<void> => {
    try {
      await api.put(`/api/v1/users/${id}/password`, { password });
    } catch (error) {
      console.error('Failed to reset user password:', error);
      throw error;
    }
  },
  /**
   * Disable a user. Admin only. Revokes the user's access tokens and refresh
   * tokens; API keys stop working until the user is enabled again.
   * @param id - User ID (not the caller's own ID)
   * @returns Resolves when the user is disabled
   * @see PUT /api/v1/users/:id/disable
   */
  disable: async (id: string): Promise<void> => {
    try {
      await api.put(`/api/v1/users/${id}/disable`);
    } catch (error) {
      console.error('Failed to disable user:', error);
      throw error;
    }
  },
  /**
   * Enable a disabled user. Admin only. The user must log in again.
   * @param id - User ID (not the caller's own ID)
   * @returns Resolves when the user is enabled
   * @see PUT /api/v1/users/:id/enable
   */
  enable: async (id: string): Promise<void> => {
    try {
      await api.put(`/api/v1/users/${id}/enable`);
    } catch (error) {
      console.error('Failed to enable user:', error);
      throw error;
    }
  },
  /**
   * Change the role of a local user. Admin only. The server refuses an SSO
   * user (409, the identity provider manages the role), the caller's own role
   * (403) and the removal of the last enabled admin (409). A change signs the
   * user out (access and refresh tokens revoked); API keys keep working with
   * the new role.
   * @param id - User ID (not the caller's own ID)
   * @param role - New role: "user", "devops" or "admin"
   * @returns The old and the new role, and whether the role changed
   * @see PUT /api/v1/users/:id/role
   */
  changeRole: async (id: string, role: UserRole): Promise<ChangeRoleResponse> => {
    try {
      const response = await api.put(`/api/v1/users/${id}/role`, { role });
      return response.data;
    } catch (error) {
      console.error('Failed to change user role:', error);
      throw error;
    }
  },
};

/** API key management service for per-user key CRUD. Maps to `/api/v1/users/:id/api-keys`. */
export const apiKeyService = {
  /**
   * List API keys for a user.
   * @param userId - User ID
   * @returns Array of API keys (secrets redacted)
   * @see GET /api/v1/users/:userId/api-keys
   */
  list: async (userId: string): Promise<APIKey[]> => {
    try {
      const response = await api.get(`/api/v1/users/${userId}/api-keys`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch API keys:', error);
      throw error;
    }
  },
  /**
   * Create a new API key for a user.
   * @param userId - User ID
   * @param data - Key name and optional expiration
   * @returns The created key including the plaintext secret (shown once)
   * @see POST /api/v1/users/:userId/api-keys
   */
  create: async (userId: string, data: CreateAPIKeyRequest): Promise<CreateAPIKeyResponse> => {
    try {
      const response = await api.post(`/api/v1/users/${userId}/api-keys`, data);
      return response.data;
    } catch (error) {
      console.error('Failed to create API key:', error);
      throw error;
    }
  },
  /**
   * Revoke an API key.
   * @param userId - User ID
   * @param keyId - API key ID to revoke
   * @see DELETE /api/v1/users/:userId/api-keys/:keyId
   */
  delete: async (userId: string, keyId: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/users/${userId}/api-keys/${keyId}`);
    } catch (error) {
      console.error('Failed to delete API key:', error);
      throw error;
    }
  },
};

/** Admin service for orphaned namespace detection and cleanup. Maps to `/api/v1/admin`. */
export const adminService = {
  /**
   * List Kubernetes namespaces not associated with any stack instance.
   * @param details - When true (default), include resource counts and Helm releases per namespace
   * @returns Array of orphaned namespaces; `managed` is true for namespaces labelled managed-by=k8s-stack-manager
   * @see GET /api/v1/admin/orphaned-namespaces
   */
  listOrphanedNamespaces: async (details = true): Promise<OrphanedNamespace[]> => {
    try {
      const response = await api.get('/api/v1/admin/orphaned-namespaces', {
        params: details ? { details: 'true' } : undefined,
      });
      return response.data;
    } catch (error) {
      console.error('Failed to fetch orphaned namespaces:', error);
      throw error;
    }
  },
  /**
   * Delete an orphaned namespace from the cluster.
   * @param namespace - Namespace name to delete
   * @param confirm - Full namespace name; the API requires it when the namespace is not managed by k8s-stack-manager
   * @returns Resolves when the namespace deletion has started
   * @see DELETE /api/v1/admin/orphaned-namespaces/:namespace
   */
  deleteOrphanedNamespace: async (namespace: string, confirm?: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/admin/orphaned-namespaces/${encodeURIComponent(namespace)}`, {
        params: confirm ? { confirm } : undefined,
      });
    } catch (error) {
      console.error('Failed to delete orphaned namespace:', error);
      throw error;
    }
  },
};

/** Cluster management service for multi-cluster registration and health. Maps to `/api/v1/clusters`. */
export const clusterService = {
  /**
   * List all registered clusters.
   * @returns Array of clusters
   * @see GET /api/v1/clusters
   */
  list: async (): Promise<Cluster[]> => {
    try {
      const response = await api.get('/api/v1/clusters');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch clusters:', error);
      throw error;
    }
  },
  /**
   * Fetch a single cluster.
   * @param id - Cluster ID
   * @returns The cluster
   * @see GET /api/v1/clusters/:id
   */
  get: async (id: string): Promise<Cluster> => {
    try {
      const response = await api.get(`/api/v1/clusters/${id}`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch cluster:', error);
      throw error;
    }
  },
  /**
   * Register a new cluster.
   * @param data - Cluster name, kubeconfig, and connection details
   * @returns The created cluster
   * @see POST /api/v1/clusters
   */
  create: async (data: CreateClusterRequest): Promise<Cluster> => {
    try {
      const response = await api.post('/api/v1/clusters', data);
      return response.data;
    } catch (error) {
      console.error('Failed to create cluster:', error);
      throw error;
    }
  },
  /**
   * Update a registered cluster.
   * @param id - Cluster ID
   * @param data - Fields to update
   * @returns The updated cluster
   * @see PUT /api/v1/clusters/:id
   */
  update: async (id: string, data: UpdateClusterRequest): Promise<Cluster> => {
    try {
      const response = await api.put(`/api/v1/clusters/${id}`, data);
      return response.data;
    } catch (error) {
      console.error('Failed to update cluster:', error);
      throw error;
    }
  },
  /**
   * Remove a registered cluster.
   * @param id - Cluster ID
   * @see DELETE /api/v1/clusters/:id
   */
  delete: async (id: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/clusters/${id}`);
    } catch (error) {
      console.error('Failed to delete cluster:', error);
      throw error;
    }
  },
  /**
   * Test connectivity to a cluster.
   * @param id - Cluster ID
   * @returns Connection test result with version info
   * @see POST /api/v1/clusters/:id/test
   */
  testConnection: async (id: string): Promise<ClusterTestResult> => {
    try {
      const response = await api.post(`/api/v1/clusters/${id}/test`);
      return response.data;
    } catch (error) {
      console.error('Failed to test cluster connection:', error);
      throw error;
    }
  },
  /**
   * Set a cluster as the default deployment target.
   * @param id - Cluster ID
   * @returns Confirmation message
   * @see POST /api/v1/clusters/:id/default
   */
  setDefault: async (id: string): Promise<{ message: string }> => {
    try {
      const response = await api.post(`/api/v1/clusters/${id}/default`);
      return response.data;
    } catch (error) {
      console.error('Failed to set default cluster:', error);
      throw error;
    }
  },
  /**
   * Fetch a health summary for a cluster.
   * @param id - Cluster ID
   * @returns Cluster health summary with resource utilization
   * @see GET /api/v1/clusters/:id/health/summary
   */
  getHealthSummary: async (id: string): Promise<ClusterSummary> => {
    try {
      const response = await api.get(`/api/v1/clusters/${id}/health/summary`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch cluster health summary:', error);
      throw error;
    }
  },
  /**
   * List node status info for a cluster.
   * @param id - Cluster ID
   * @returns Array of node statuses
   * @see GET /api/v1/clusters/:id/health/nodes
   */
  getNodes: async (id: string): Promise<NodeStatusInfo[]> => {
    try {
      const response = await api.get(`/api/v1/clusters/${id}/health/nodes`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch cluster nodes:', error);
      throw error;
    }
  },
  /**
   * List namespaces in a cluster.
   * @param id - Cluster ID
   * @returns Array of namespace info objects
   * @see GET /api/v1/clusters/:id/namespaces
   */
  getNamespaces: async (id: string): Promise<ClusterNamespaceInfo[]> => {
    try {
      const response = await api.get(`/api/v1/clusters/${id}/namespaces`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch cluster namespaces:', error);
      throw error;
    }
  },
  /**
   * Fetch resource quota configuration for a cluster.
   * @param clusterId - Cluster ID
   * @returns The quota config, or null if none configured (404)
   * @see GET /api/v1/clusters/:id/quotas
   */
  getQuotas: async (clusterId: string): Promise<ResourceQuotaConfig | null> => {
    try {
      const response = await api.get(`/api/v1/clusters/${encodeURIComponent(clusterId)}/quotas`);
      return response.data;
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        return null;
      }
      console.error('Failed to fetch cluster quotas:', error);
      throw error;
    }
  },
  /**
   * Create or update resource quota configuration for a cluster.
   * @param clusterId - Cluster ID
   * @param config - Quota configuration fields
   * @returns The saved quota config
   * @see PUT /api/v1/clusters/:id/quotas
   */
  updateQuotas: async (clusterId: string, config: Partial<ResourceQuotaConfig>): Promise<ResourceQuotaConfig> => {
    try {
      const response = await api.put(`/api/v1/clusters/${encodeURIComponent(clusterId)}/quotas`, config);
      return response.data;
    } catch (error) {
      console.error('Failed to update cluster quotas:', error);
      throw error;
    }
  },
  /**
   * Remove resource quota configuration from a cluster.
   * @param clusterId - Cluster ID
   * @see DELETE /api/v1/clusters/:id/quotas
   */
  deleteQuotas: async (clusterId: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/clusters/${encodeURIComponent(clusterId)}/quotas`);
    } catch (error) {
      console.error('Failed to delete cluster quotas:', error);
      throw error;
    }
  },
  /**
   * Fetch namespace-level resource utilization for a cluster.
   * @param clusterId - Cluster ID
   * @returns Utilization data with per-namespace CPU, memory, and pod usage
   * @see GET /api/v1/clusters/:id/utilization
   */
  getUtilization: async (clusterId: string): Promise<ClusterUtilization> => {
    try {
      const response = await api.get(`/api/v1/clusters/${encodeURIComponent(clusterId)}/utilization`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch cluster utilization:', error);
      throw error;
    }
  },
};

/** Teams service. Maps to `/api/v1/teams`. */
export const teamService = {
  /**
   * List the teams of the current user.
   * @returns The teams of the caller (empty when the user is in no team)
   * @see GET /api/v1/teams?member=me
   */
  listMine: async (): Promise<Team[]> => {
    try {
      const response = await api.get('/api/v1/teams', { params: { member: 'me' } });
      return response.data;
    } catch (error) {
      console.error('Failed to fetch teams:', error);
      throw error;
    }
  },
  /**
   * List all teams, sorted by name.
   * @see GET /api/v1/teams
   */
  list: async (): Promise<Team[]> => {
    try {
      const response = await api.get('/api/v1/teams');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch teams:', error);
      throw error;
    }
  },
  /**
   * Create a team (admin).
   * @see POST /api/v1/teams
   */
  create: async (team: TeamInput & { name: string }): Promise<Team> => {
    try {
      const response = await api.post('/api/v1/teams', team);
      return response.data;
    } catch (error) {
      console.error('Failed to create team:', error);
      throw error;
    }
  },
  /**
   * Update a team (admin). Only the sent fields change.
   * @see PUT /api/v1/teams/:id
   */
  update: async (id: string, team: TeamInput): Promise<Team> => {
    try {
      const response = await api.put(`/api/v1/teams/${encodeURIComponent(id)}`, team);
      return response.data;
    } catch (error) {
      console.error('Failed to update team:', error);
      throw error;
    }
  },
  /**
   * Delete a team (admin). Its stacks, definitions and templates lose the team.
   * @see DELETE /api/v1/teams/:id
   */
  delete: async (id: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/teams/${encodeURIComponent(id)}`);
    } catch (error) {
      console.error('Failed to delete team:', error);
      throw error;
    }
  },
  /**
   * List the members of a team (admin).
   * @see GET /api/v1/teams/:id/members
   */
  listMembers: async (id: string): Promise<TeamMember[]> => {
    try {
      const response = await api.get(`/api/v1/teams/${encodeURIComponent(id)}/members`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch team members:', error);
      throw error;
    }
  },
  /**
   * Add a user to a team (admin). Idempotent. 404 for an unknown user; 409 when the OIDC group sync owns the membership.
   * @see PUT /api/v1/teams/:id/members/:userId
   */
  addMember: async (id: string, userId: string): Promise<void> => {
    try {
      await api.put(`/api/v1/teams/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`);
    } catch (error) {
      console.error('Failed to add team member:', error);
      throw error;
    }
  },
  /**
   * Remove a user from a team (admin). Idempotent.
   * @see DELETE /api/v1/teams/:id/members/:userId
   */
  removeMember: async (id: string, userId: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/teams/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`);
    } catch (error) {
      console.error('Failed to remove team member:', error);
      throw error;
    }
  },
};

/** User favorites (bookmarks) service. Maps to `/api/v1/favorites`. */
export const favoriteService = {
  /**
   * List the current user's favorites.
   * @returns Array of user favorites
   * @see GET /api/v1/favorites
   */
  list: async (): Promise<UserFavorite[]> => {
    try {
      const response = await api.get('/api/v1/favorites');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch favorites:', error);
      throw error;
    }
  },
  /**
   * Add an entity to the user's favorites.
   * @param entityType - Entity type (e.g., `'template'`, `'instance'`)
   * @param entityId - Entity ID
   * @returns The created favorite
   * @see POST /api/v1/favorites
   */
  add: async (entityType: string, entityId: string): Promise<UserFavorite> => {
    try {
      const response = await api.post('/api/v1/favorites', { entity_type: entityType, entity_id: entityId });
      return response.data;
    } catch (error) {
      console.error('Failed to add favorite:', error);
      throw error;
    }
  },
  /**
   * Remove an entity from the user's favorites.
   * @param entityType - Entity type
   * @param entityId - Entity ID
   * @see DELETE /api/v1/favorites/:entityType/:entityId
   */
  remove: async (entityType: string, entityId: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/favorites/${entityType}/${entityId}`);
    } catch (error) {
      console.error('Failed to remove favorite:', error);
      throw error;
    }
  },
  /**
   * Check if an entity is in the user's favorites.
   * @param entityType - Entity type
   * @param entityId - Entity ID
   * @returns `true` if the entity is favorited
   * @see GET /api/v1/favorites/check
   */
  check: async (entityType: string, entityId: string): Promise<boolean> => {
    try {
      const response = await api.get('/api/v1/favorites/check', {
        params: { entity_type: entityType, entity_id: entityId },
      });
      return response.data.is_favorite;
    } catch (error) {
      console.error('Failed to check favorite:', error);
      throw error;
    }
  },
};

/** Per-chart branch override service for stack instances. Maps to `/api/v1/stack-instances/:id/branches`. */
export const branchOverrideService = {
  /**
   * List branch overrides for an instance.
   * @param instanceId - Stack instance ID
   * @returns Array of per-chart branch overrides
   * @see GET /api/v1/stack-instances/:instanceId/branches
   */
  list: async (instanceId: string): Promise<ChartBranchOverride[]> => {
    try {
      const response = await api.get(`/api/v1/stack-instances/${instanceId}/branches`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch branch overrides:', error);
      throw error;
    }
  },
  /**
   * Set a branch override for a specific chart.
   * @param instanceId - Stack instance ID
   * @param chartId - Chart config ID
   * @param branch - Branch name to use for this chart
   * @returns The created or updated branch override
   * @see PUT /api/v1/stack-instances/:instanceId/branches/:chartId
   */
  set: async (instanceId: string, chartId: string, branch: string): Promise<ChartBranchOverride> => {
    try {
      const response = await api.put(`/api/v1/stack-instances/${instanceId}/branches/${chartId}`, { branch });
      return response.data;
    } catch (error) {
      console.error('Failed to set branch override:', error);
      throw error;
    }
  },
  /**
   * Remove a branch override, reverting to the default branch.
   * @param instanceId - Stack instance ID
   * @param chartId - Chart config ID
   * @see DELETE /api/v1/stack-instances/:instanceId/branches/:chartId
   */
  delete: async (instanceId: string, chartId: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/stack-instances/${instanceId}/branches/${chartId}`);
    } catch (error) {
      console.error('Failed to delete branch override:', error);
      throw error;
    }
  },
};

/** Analytics service for usage statistics and deployment metrics. Maps to `/api/v1/analytics`. */
export const analyticsService = {
  /**
   * Fetch high-level platform usage statistics.
   * @returns Overview stats (instance counts, deployments, etc.)
   * @see GET /api/v1/analytics/overview
   */
  getOverview: async (): Promise<OverviewStats> => {
    try {
      const response = await api.get('/api/v1/analytics/overview');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch analytics overview:', error);
      throw error;
    }
  },
  /**
   * Fetch per-template usage statistics.
   * @returns Array of template usage stats
   * @see GET /api/v1/analytics/templates
   */
  getTemplateStats: async (): Promise<TemplateStats[]> => {
    try {
      const response = await api.get('/api/v1/analytics/templates');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch template stats:', error);
      throw error;
    }
  },
  /**
   * Fetch per-user activity statistics.
   * @returns Array of user activity stats
   * @see GET /api/v1/analytics/users
   */
  getUserStats: async (): Promise<UserStats[]> => {
    try {
      const response = await api.get('/api/v1/analytics/users');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch user stats:', error);
      throw error;
    }
  },
};

/** Per-cluster shared Helm values service. Maps to `/api/v1/clusters/:id/shared-values`. */
export const sharedValuesService = {
  /**
   * List shared values for a cluster.
   * @param clusterId - Cluster ID
   * @returns Array of shared values entries
   * @see GET /api/v1/clusters/:clusterId/shared-values
   */
  list: async (clusterId: string): Promise<SharedValues[]> => {
    try {
      const response = await api.get(`/api/v1/clusters/${encodeURIComponent(clusterId)}/shared-values`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch shared values:', error);
      throw error;
    }
  },
  /**
   * Create a shared values entry for a cluster.
   * @param clusterId - Cluster ID
   * @param sv - Shared values fields (name, values YAML, priority)
   * @returns The created shared values entry
   * @see POST /api/v1/clusters/:clusterId/shared-values
   */
  create: async (clusterId: string, sv: Partial<SharedValues>): Promise<SharedValues> => {
    try {
      const response = await api.post(`/api/v1/clusters/${encodeURIComponent(clusterId)}/shared-values`, sv);
      return response.data;
    } catch (error) {
      console.error('Failed to create shared values:', error);
      throw error;
    }
  },
  /**
   * Update a shared values entry.
   * @param clusterId - Cluster ID
   * @param valueId - Shared values entry ID
   * @param sv - Fields to update
   * @returns The updated shared values entry
   * @see PUT /api/v1/clusters/:clusterId/shared-values/:valueId
   */
  update: async (clusterId: string, valueId: string, sv: Partial<SharedValues>): Promise<SharedValues> => {
    try {
      const response = await api.put(`/api/v1/clusters/${encodeURIComponent(clusterId)}/shared-values/${encodeURIComponent(valueId)}`, sv);
      return response.data;
    } catch (error) {
      console.error('Failed to update shared values:', error);
      throw error;
    }
  },
  /**
   * Delete a shared values entry.
   * @param clusterId - Cluster ID
   * @param valueId - Shared values entry ID
   * @see DELETE /api/v1/clusters/:clusterId/shared-values/:valueId
   */
  delete: async (clusterId: string, valueId: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/clusters/${encodeURIComponent(clusterId)}/shared-values/${encodeURIComponent(valueId)}`);
    } catch (error) {
      console.error('Failed to delete shared values:', error);
      throw error;
    }
  },
};

/** Cleanup policy service for cron-based instance lifecycle management. Maps to `/api/v1/admin/cleanup-policies`. */
export const cleanupPolicyService = {
  /**
   * List all cleanup policies.
   * @returns Array of cleanup policies
   * @see GET /api/v1/admin/cleanup-policies
   */
  list: async (): Promise<CleanupPolicy[]> => {
    try {
      const response = await api.get('/api/v1/admin/cleanup-policies');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch cleanup policies:', error);
      throw error;
    }
  },
  /**
   * Create a new cleanup policy.
   * @param policy - Policy fields (name, cron, action, condition)
   * @returns The created policy
   * @see POST /api/v1/admin/cleanup-policies
   */
  create: async (policy: Partial<CleanupPolicy>): Promise<CleanupPolicy> => {
    try {
      const response = await api.post('/api/v1/admin/cleanup-policies', policy);
      return response.data;
    } catch (error) {
      console.error('Failed to create cleanup policy:', error);
      throw error;
    }
  },
  /**
   * Update an existing cleanup policy.
   * @param id - Policy ID
   * @param policy - Fields to update
   * @returns The updated policy
   * @see PUT /api/v1/admin/cleanup-policies/:id
   */
  update: async (id: string, policy: Partial<CleanupPolicy>): Promise<CleanupPolicy> => {
    try {
      const response = await api.put(`/api/v1/admin/cleanup-policies/${encodeURIComponent(id)}`, policy);
      return response.data;
    } catch (error) {
      console.error('Failed to update cleanup policy:', error);
      throw error;
    }
  },
  /**
   * Delete a cleanup policy.
   * @param id - Policy ID
   * @see DELETE /api/v1/admin/cleanup-policies/:id
   */
  delete: async (id: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/admin/cleanup-policies/${encodeURIComponent(id)}`);
    } catch (error) {
      console.error('Failed to delete cleanup policy:', error);
      throw error;
    }
  },
  /**
   * Manually execute a cleanup policy.
   * @param id - Policy ID
   * @param dryRun - If `true`, simulate without modifying instances
   * @returns Array of cleanup results (affected instances)
   * @see POST /api/v1/admin/cleanup-policies/:id/run
   */
  run: async (id: string, dryRun: boolean): Promise<CleanupResult[]> => {
    try {
      const response = await api.post(`/api/v1/admin/cleanup-policies/${encodeURIComponent(id)}/run?dry_run=${dryRun}`);
      return response.data;
    } catch (error) {
      console.error('Failed to run cleanup policy:', error);
      throw error;
    }
  },
};

/** Notification service for in-app notification management. Maps to `/api/v1/notifications`. */
export const notificationService = {
  /**
   * Fetch a paginated list of notifications for the current user.
   * @param unreadOnly - If `true`, only return unread notifications
   * @param limit - Maximum number of notifications to return
   * @param offset - Number of notifications to skip (for pagination)
   * @returns Paginated notification response: `notifications`, `total`, `total_capped`
   *   (true when more than `total` notifications exist, so `total` is a lower bound;
   *   missing on older backends, which means false), `unread_count` and
   *   `unread_count_capped` (the same for the unread count, capped at 1000)
   * @see GET /api/v1/notifications
   */
  list: async (unreadOnly?: boolean, limit?: number, offset?: number): Promise<NotificationListResponse> => {
    try {
      const params: Record<string, string | number | boolean> = {};
      if (unreadOnly !== undefined) params.unread_only = unreadOnly;
      if (limit !== undefined) params.limit = limit;
      if (offset !== undefined) params.offset = offset;
      const response = await api.get('/api/v1/notifications', { params });
      return response.data;
    } catch (error) {
      console.error('Failed to fetch notifications:', error);
      throw error;
    }
  },
  /**
   * Fetch the count of unread notifications for the current user.
   * @returns `unread_count` and `unread_count_capped` (true when more than 1000
   *   notifications are unread, so `unread_count` is a lower bound; missing on older
   *   backends, which means false)
   * @see GET /api/v1/notifications/count
   */
  countUnread: async (): Promise<UnreadNotificationCount> => {
    try {
      const response = await api.get('/api/v1/notifications/count');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch unread count:', error);
      throw error;
    }
  },
  /**
   * Mark a single notification as read.
   * @param id - Notification ID
   * @returns The updated notification
   * @see POST /api/v1/notifications/:id/read
   */
  markAsRead: async (id: string): Promise<Notification> => {
    try {
      const response = await api.post(`/api/v1/notifications/${id}/read`);
      return response.data;
    } catch (error) {
      console.error('Failed to mark notification as read:', error);
      throw error;
    }
  },
  /**
   * Mark all notifications as read for the current user.
   * @see POST /api/v1/notifications/read-all
   */
  markAllAsRead: async (): Promise<void> => {
    try {
      await api.post('/api/v1/notifications/read-all');
    } catch (error) {
      console.error('Failed to mark all notifications as read:', error);
      throw error;
    }
  },
  /**
   * Fetch notification preferences for the current user.
   * @returns Array of notification preference settings
   * @see GET /api/v1/notifications/preferences
   */
  getPreferences: async (): Promise<NotificationPreference[]> => {
    try {
      const response = await api.get('/api/v1/notifications/preferences');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch notification preferences:', error);
      throw error;
    }
  },
  /**
   * Update notification preferences for the current user.
   * @param preferences - Array of event type / enabled pairs
   * @see PUT /api/v1/notifications/preferences
   */
  updatePreferences: async (preferences: { event_type: string; enabled: boolean }[]): Promise<void> => {
    try {
      await api.put('/api/v1/notifications/preferences', preferences);
    } catch (error) {
      console.error('Failed to update notification preferences:', error);
      throw error;
    }
  },
};

/** Dashboard overview service. Maps to `/api/v1/dashboard`. */
export const dashboardService = {
  /**
   * Fetch aggregated dashboard overview data (cluster health, recent deploys, expiring/failing instances).
   * @returns Dashboard overview with all widget data
   * @see GET /api/v1/dashboard
   */
  getOverview: async (): Promise<DashboardResponse> => {
    try {
      const response = await api.get('/api/v1/dashboard');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch dashboard overview:', error);
      throw error;
    }
  },
};

/** Notification channel service for webhook-based event routing. Maps to `/api/v1/admin/notification-channels`. */
export const notificationChannelService = {
  /**
   * List all notification channels.
   * @returns Array of notification channels
   * @see GET /api/v1/admin/notification-channels
   */
  list: async (): Promise<NotificationChannelWithCount[]> => {
    try {
      const response = await api.get('/api/v1/admin/notification-channels');
      return response.data;
    } catch (error) {
      console.error('Failed to fetch notification channels:', error);
      throw error;
    }
  },
  /**
   * Create a new notification channel.
   * @param channel - Channel fields (name, webhook_url, optional secret, enabled, format and instance filters). `format` defaults to `generic` on the server
   * @returns The created channel, with warnings for filter IDs that do not exist
   * @see POST /api/v1/admin/notification-channels
   */
  create: async (channel: {
    name: string;
    webhook_url: string;
    secret?: string;
    enabled?: boolean;
    format?: NotificationChannelFormat;
    filters?: NotificationChannelFilters;
  }): Promise<NotificationChannelSaveResult> => {
    try {
      const response = await api.post('/api/v1/admin/notification-channels', channel);
      return response.data;
    } catch (error) {
      console.error('Failed to create notification channel:', error);
      throw error;
    }
  },
  /**
   * Fetch a single notification channel.
   * @param id - Channel ID
   * @returns The notification channel
   * @see GET /api/v1/admin/notification-channels/:id
   */
  get: async (id: string): Promise<NotificationChannel> => {
    try {
      const response = await api.get(`/api/v1/admin/notification-channels/${id}`);
      return response.data;
    } catch (error) {
      console.error('Failed to fetch notification channel:', error);
      throw error;
    }
  },
  /**
   * Update a notification channel.
   * @param id - Channel ID
   * @param data - Fields to update (partial); `format` sets the body format (`generic` or `teams`); `filters` replaces the instance filters (`{}` removes them)
   * @returns The updated channel, with warnings for filter IDs that do not exist
   * @see PUT /api/v1/admin/notification-channels/:id
   */
  update: async (id: string, data: Partial<NotificationChannel> & { secret?: string }): Promise<NotificationChannelSaveResult> => {
    try {
      const response = await api.put(`/api/v1/admin/notification-channels/${id}`, data);
      return response.data;
    } catch (error) {
      console.error('Failed to update notification channel:', error);
      throw error;
    }
  },
  /**
   * Delete a notification channel.
   * @param id - Channel ID
   * @see DELETE /api/v1/admin/notification-channels/:id
   */
  delete: async (id: string): Promise<void> => {
    try {
      await api.delete(`/api/v1/admin/notification-channels/${id}`);
    } catch (error) {
      console.error('Failed to delete notification channel:', error);
      throw error;
    }
  },
  /**
   * Fetch subscriptions for a notification channel.
   * @param id - Channel ID
   * @returns Array of channel subscriptions
   * @see GET /api/v1/admin/notification-channels/:id/subscriptions
   */
  getSubscriptions: async (id: string): Promise<string[]> => {
    try {
      const response = await api.get(`/api/v1/admin/notification-channels/${id}/subscriptions`);
      return response.data.event_types ?? [];
    } catch (error) {
      console.error('Failed to fetch channel subscriptions:', error);
      throw error;
    }
  },
  /**
   * Update subscriptions for a notification channel.
   * @param id - Channel ID
   * @param eventTypes - Array of event type strings to subscribe to
   * @see PUT /api/v1/admin/notification-channels/:id/subscriptions
   */
  updateSubscriptions: async (id: string, eventTypes: string[]): Promise<void> => {
    try {
      await api.put(`/api/v1/admin/notification-channels/${id}/subscriptions`, { event_types: eventTypes });
    } catch (error) {
      console.error('Failed to update channel subscriptions:', error);
      throw error;
    }
  },
  /**
   * Send a test notification to a channel.
   * @param id - Channel ID
   * @returns Test result with status and message
   * @see POST /api/v1/admin/notification-channels/:id/test
   */
  test: async (id: string): Promise<{ success: boolean; message: string }> => {
    try {
      const response = await api.post(`/api/v1/admin/notification-channels/${id}/test`);
      return response.data;
    } catch (error) {
      console.error('Failed to test notification channel:', error);
      throw error;
    }
  },
  /**
   * Fetch delivery logs for a notification channel.
   * @param id - Channel ID
   * @param limit - Maximum number of logs to return (default 20)
   * @param offset - Number of logs to skip (default 0)
   * @returns Paginated delivery logs with total count
   * @see GET /api/v1/admin/notification-channels/:id/delivery-logs
   */
  deliveryLogs: async (id: string, limit = 20, offset = 0): Promise<{ logs: NotificationDeliveryLog[]; total: number }> => {
    try {
      const response = await api.get(`/api/v1/admin/notification-channels/${id}/delivery-logs`, { params: { limit, offset } });
      return response.data;
    } catch (error) {
      console.error('Failed to fetch delivery logs:', error);
      throw error;
    }
  },
  /**
   * Fetch all available event types for notification subscriptions.
   * @returns Array of event type strings
   * @see GET /api/v1/admin/notification-channels/event-types
   */
  eventTypes: async (): Promise<string[]> => {
    try {
      const response = await api.get('/api/v1/admin/notification-channels/event-types');
      return response.data.event_types ?? [];
    } catch (error) {
      console.error('Failed to fetch event types:', error);
      throw error;
    }
  },
};

export default api;
