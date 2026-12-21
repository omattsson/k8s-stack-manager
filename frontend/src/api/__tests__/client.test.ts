import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';

// vi.hoisted runs before vi.mock hoisting, so mockApi is available in the factory
const mockApi = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  interceptors: {
    request: { use: vi.fn() },
    response: { use: vi.fn() },
  },
}));

// Mock axios before importing the module under test
vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => mockApi),
    isAxiosError: vi.fn((err: unknown) => err != null && typeof err === 'object' && 'response' in err),
  },
}));

// Helper to build a mock AxiosResponse
function mockResponse<T>(data: T): AxiosResponse<T> {
  return {
    data,
    status: 200,
    statusText: 'OK',
    headers: {},
    config: {} as InternalAxiosRequestConfig,
  };
}

// Import the services — they bind to the mocked axios instance created above
import {
  authService,
  oidcService,
  templateService,
  WORKING_COPY_VERSION_ID,
  definitionService,
  instanceService,
  clusterService,
  gitService,
  auditService,
  userService,
  apiKeyService,
  adminService,
  favoriteService,
  teamService,
  branchOverrideService,
  analyticsService,
  sharedValuesService,
  cleanupPolicyService,
  notificationService,
  clearBranchCache,
  BRANCH_CACHE_TTL_MS,
  BRANCH_MAX_CONCURRENT,
  BRANCH_REQUEST_TIMEOUT_MS,
} from '../client';

beforeEach(() => {
  clearBranchCache();
  mockApi.get.mockReset();
  mockApi.post.mockReset();
  mockApi.put.mockReset();
  mockApi.delete.mockReset();
});

// ---------------------------------------------------------------------------
// authService
// ---------------------------------------------------------------------------
describe('authService', () => {
  it('login sends POST to /api/v1/auth/login and returns data', async () => {
    const api = mockApi;
    const payload = { username: 'admin', password: 'secret' };
    const responseData = { token: 'jwt-token', user: { id: '1', username: 'admin' } };
    api.post.mockResolvedValueOnce(mockResponse(responseData));

    const result = await authService.login(payload);

    expect(api.post).toHaveBeenCalledWith('/api/v1/auth/login', payload, { withCredentials: true });
    expect(result).toEqual(responseData);
  });

  it('login throws on API error', async () => {
    const api = mockApi;
    api.post.mockRejectedValueOnce(new Error('Unauthorized'));

    await expect(authService.login({ username: 'bad', password: 'bad' }))
      .rejects.toThrow('Unauthorized');
  });

  it('register sends POST to /api/v1/auth/register and returns user', async () => {
    const api = mockApi;
    const payload = { username: 'newuser', password: 'pass123', display_name: 'New User' };
    const user = { id: '2', username: 'newuser', display_name: 'New User' };
    api.post.mockResolvedValueOnce(mockResponse(user));

    const result = await authService.register(payload);

    expect(api.post).toHaveBeenCalledWith('/api/v1/auth/register', payload);
    expect(result).toEqual(user);
  });

  it('register throws on API error', async () => {
    const api = mockApi;
    api.post.mockRejectedValueOnce(new Error('Conflict'));

    await expect(authService.register({ username: 'dup', password: 'x', display_name: 'Dup' }))
      .rejects.toThrow('Conflict');
  });

  it('me sends GET to /api/v1/auth/me and returns user', async () => {
    const api = mockApi;
    const user = { id: '1', username: 'admin', role: 'admin' };
    api.get.mockResolvedValueOnce(mockResponse(user));

    const result = await authService.me();

    expect(api.get).toHaveBeenCalledWith('/api/v1/auth/me');
    expect(result).toEqual(user);
  });

  it('me throws on API error', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce(new Error('Unauthorized'));

    await expect(authService.me()).rejects.toThrow('Unauthorized');
  });
});

// ---------------------------------------------------------------------------
// templateService
// ---------------------------------------------------------------------------
describe('templateService', () => {
  it('list sends GET to /api/v1/templates', async () => {
    const api = mockApi;
    const templates = [{ id: '1', name: 'tmpl-1' }];
    api.get.mockResolvedValueOnce(mockResponse(templates));

    const result = await templateService.list();

    expect(api.get).toHaveBeenCalledWith('/api/v1/templates');
    expect(result).toEqual(templates);
  });

  it('list throws on error', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce(new Error('Network Error'));

    await expect(templateService.list()).rejects.toThrow('Network Error');
  });

  it('get merges template with charts from response', async () => {
    const api = mockApi;
    const charts = [{ id: 'c1', chart_name: 'nginx' }];
    api.get.mockResolvedValueOnce(mockResponse({ id: '1', name: 'tmpl-1', charts }));

    const result = await templateService.get('1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/templates/1');
    expect(result).toEqual({ id: '1', name: 'tmpl-1', charts });
  });

  it('get defaults charts to empty array when null', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse({ id: '1', charts: null }));

    const result = await templateService.get('1');

    expect(result.charts).toEqual([]);
  });

  it('create sends POST with template data', async () => {
    const api = mockApi;
    const data = { name: 'new-tmpl' };
    const created = { id: '2', name: 'new-tmpl' };
    api.post.mockResolvedValueOnce(mockResponse(created));

    const result = await templateService.create(data);

    expect(api.post).toHaveBeenCalledWith('/api/v1/templates', data);
    expect(result).toEqual(created);
  });

  it('update sends PUT with template data', async () => {
    const api = mockApi;
    const data = { name: 'updated-tmpl' };
    const updated = { id: '1', name: 'updated-tmpl' };
    api.put.mockResolvedValueOnce(mockResponse(updated));

    const result = await templateService.update('1', data);

    expect(api.put).toHaveBeenCalledWith('/api/v1/templates/1', data);
    expect(result).toEqual(updated);
  });

  it('delete sends DELETE to correct URL', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await templateService.delete('1');

    expect(api.delete).toHaveBeenCalledWith('/api/v1/templates/1');
  });

  it('publish sends POST to publish endpoint', async () => {
    const api = mockApi;
    const published = { id: '1', is_published: true };
    api.post.mockResolvedValueOnce(mockResponse(published));

    const result = await templateService.publish('1');

    expect(api.post).toHaveBeenCalledWith('/api/v1/templates/1/publish');
    expect(result).toEqual({ template: published, snapshotCreated: true });
  });

  it('publish sends the version and change summary in the body', async () => {
    const api = mockApi;
    api.post.mockResolvedValueOnce(mockResponse({ id: '1', published_version: '1.1.0', snapshot_created: true }));

    const result = await templateService.publish('1', { version: '1.1.0', change_summary: 'New values' });

    expect(api.post).toHaveBeenCalledWith('/api/v1/templates/1/publish', { version: '1.1.0', change_summary: 'New values' });
    expect(result).toEqual({ template: { id: '1', published_version: '1.1.0' }, snapshotCreated: true });
  });

  it('publish reports snapshotCreated false when the API created no snapshot', async () => {
    const api = mockApi;
    api.post.mockResolvedValueOnce(mockResponse({ id: '1', published_version: '1.0.0', snapshot_created: false }));

    const result = await templateService.publish('1', { version: '1.0.0' });

    expect(result.snapshotCreated).toBe(false);
    expect(result.template.published_version).toBe('1.0.0');
  });

  it('unpublish sends POST to unpublish endpoint', async () => {
    const api = mockApi;
    const unpublished = { id: '1', is_published: false };
    api.post.mockResolvedValueOnce(mockResponse(unpublished));

    const result = await templateService.unpublish('1');

    expect(api.post).toHaveBeenCalledWith('/api/v1/templates/1/unpublish');
    expect(result).toEqual(unpublished);
  });

  it('instantiate sends POST and returns definition from response', async () => {
    const api = mockApi;
    const definition = { id: 'def-1', name: 'instantiated' };
    api.post.mockResolvedValueOnce(mockResponse({ definition, charts: [] }));

    const data = { name: 'my-instance', owner: 'user1' };
    const result = await templateService.instantiate('1', data as never);

    expect(api.post).toHaveBeenCalledWith('/api/v1/templates/1/instantiate', data);
    expect(result).toEqual(definition);
  });

  it('clone sends POST to clone endpoint', async () => {
    const api = mockApi;
    const cloned = { id: '3', name: 'tmpl-1-copy' };
    api.post.mockResolvedValueOnce(mockResponse(cloned));

    const result = await templateService.clone('1');

    expect(api.post).toHaveBeenCalledWith('/api/v1/templates/1/clone', {});
    expect(result).toEqual(cloned);
  });

  it('clone sends the name of the copy in the body', async () => {
    const api = mockApi;
    api.post.mockResolvedValueOnce(mockResponse({ id: '4', name: 'My copy' }));

    await templateService.clone('1', { name: 'My copy' });

    expect(api.post).toHaveBeenCalledWith('/api/v1/templates/1/clone', { name: 'My copy' });
  });

  it('addChart sends POST to charts sub-resource', async () => {
    const api = mockApi;
    const chartData = { chart_name: 'nginx', repo_url: 'https://charts.example.com' };
    const created = { id: 'tc1', ...chartData };
    api.post.mockResolvedValueOnce(mockResponse(created));

    const result = await templateService.addChart('1', chartData as never);

    expect(api.post).toHaveBeenCalledWith('/api/v1/templates/1/charts', chartData);
    expect(result).toEqual(created);
  });

  it('updateChart sends PUT to chart sub-resource', async () => {
    const api = mockApi;
    const data = { chart_name: 'updated-nginx' };
    const updated = { id: 'tc1', chart_name: 'updated-nginx' };
    api.put.mockResolvedValueOnce(mockResponse(updated));

    const result = await templateService.updateChart('1', 'tc1', data as never);

    expect(api.put).toHaveBeenCalledWith('/api/v1/templates/1/charts/tc1', data);
    expect(result).toEqual(updated);
  });

  it('deleteChart sends DELETE to chart sub-resource', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await templateService.deleteChart('1', 'tc1');

    expect(api.delete).toHaveBeenCalledWith('/api/v1/templates/1/charts/tc1');
  });

  it('quickDeploy sends POST with deploy options', async () => {
    const api = mockApi;
    const data = { cluster_id: 'c1', ttl_minutes: 60 };
    const result_ = { instance: { id: 'i1' }, deployment_log_id: 'dl1' };
    api.post.mockResolvedValueOnce(mockResponse(result_));

    const result = await templateService.quickDeploy('1', data as never);

    expect(api.post).toHaveBeenCalledWith('/api/v1/templates/1/quick-deploy', data);
    expect(result).toEqual(result_);
  });
});

// ---------------------------------------------------------------------------
// definitionService
// ---------------------------------------------------------------------------
describe('definitionService', () => {
  it('templateService.listAll reads all pages of templates', async () => {
    const api = mockApi;
    const page1 = Array.from({ length: 100 }, (_, i) => ({ id: `t${i}`, name: `tmpl-${i}` }));
    api.get
      .mockResolvedValueOnce(mockResponse({ data: page1, total: 102, page: 1, pageSize: 100 }))
      .mockResolvedValueOnce(mockResponse({ data: [{ id: 't100' }, { id: 't101' }], total: 102, page: 2, pageSize: 100 }));

    const result = await templateService.listAll();

    expect(api.get).toHaveBeenNthCalledWith(1, '/api/v1/templates', { params: { page: 1, pageSize: 100 } });
    expect(api.get).toHaveBeenNthCalledWith(2, '/api/v1/templates', { params: { page: 2, pageSize: 100 } });
    expect(result).toHaveLength(102);
  });

  it('listAll reads all pages of definitions', async () => {
    const api = mockApi;
    const page1 = Array.from({ length: 100 }, (_, i) => ({ id: `d${i}`, name: `def-${i}` }));
    api.get
      .mockResolvedValueOnce(mockResponse({ data: page1, total: 101, page: 1, pageSize: 100 }))
      .mockResolvedValueOnce(mockResponse({ data: [{ id: 'd100', name: 'def-100' }], total: 101, page: 2, pageSize: 100 }));

    const result = await definitionService.listAll();

    expect(api.get).toHaveBeenNthCalledWith(2, '/api/v1/stack-definitions', { params: { page: 2, pageSize: 100 } });
    expect(result).toHaveLength(101);
  });

  it('list sends GET to /api/v1/stack-definitions and unwraps envelope', async () => {
    const api = mockApi;
    const defs = [{ id: '1', name: 'def-1' }];
    api.get.mockResolvedValueOnce(mockResponse({ data: defs, total: 1, page: 1, pageSize: 25 }));

    const result = await definitionService.list();

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-definitions', { params: undefined });
    expect(result).toEqual(defs);
  });

  it('list falls back to plain array response', async () => {
    const api = mockApi;
    const defs = [{ id: '1', name: 'def-1' }];
    api.get.mockResolvedValueOnce(mockResponse(defs));

    const result = await definitionService.list();

    expect(result).toEqual(defs);
  });

  it('list passes pagination params', async () => {
    const api = mockApi;
    const defs = [{ id: '1', name: 'def-1' }];
    api.get.mockResolvedValueOnce(mockResponse({ data: defs, total: 1, page: 2, pageSize: 10 }));

    const result = await definitionService.list({ page: 2, pageSize: 10 });

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-definitions', { params: { page: 2, pageSize: 10 } });
    expect(result).toEqual(defs);
  });

  it('listPaged returns full envelope', async () => {
    const api = mockApi;
    const envelope = { data: [{ id: '1', name: 'def-1' }], total: 1, page: 1, pageSize: 25 };
    api.get.mockResolvedValueOnce(mockResponse(envelope));

    const result = await definitionService.listPaged();

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-definitions', { params: undefined });
    expect(result).toEqual(envelope);
  });

  it('list throws on error', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce(new Error('Server Error'));

    await expect(definitionService.list()).rejects.toThrow('Server Error');
  });

  it('get merges definition with charts', async () => {
    const api = mockApi;
    const definition = { id: '1', name: 'def-1' };
    const charts = [{ id: 'c1' }];
    api.get.mockResolvedValueOnce(mockResponse({ definition, charts }));

    const result = await definitionService.get('1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-definitions/1');
    expect(result).toEqual({ ...definition, charts });
  });

  it('get defaults charts to empty array when null', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse({ definition: { id: '1' }, charts: null }));

    const result = await definitionService.get('1');

    expect(result.charts).toEqual([]);
  });

  it('create sends POST with definition data', async () => {
    const api = mockApi;
    const data = { name: 'new-def' };
    const created = { id: '2', name: 'new-def' };
    api.post.mockResolvedValueOnce(mockResponse(created));

    const result = await definitionService.create(data);

    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-definitions', data);
    expect(result).toEqual(created);
  });

  it('update sends PUT with definition data', async () => {
    const api = mockApi;
    const data = { name: 'updated-def' };
    const updated = { id: '1', name: 'updated-def' };
    api.put.mockResolvedValueOnce(mockResponse(updated));

    const result = await definitionService.update('1', data);

    expect(api.put).toHaveBeenCalledWith('/api/v1/stack-definitions/1', data);
    expect(result).toEqual(updated);
  });

  it('delete sends DELETE to correct URL', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await definitionService.delete('1');

    expect(api.delete).toHaveBeenCalledWith('/api/v1/stack-definitions/1');
  });

  it('addChart sends POST to charts sub-resource', async () => {
    const api = mockApi;
    const data = { chart_name: 'redis' };
    const created = { id: 'cc1', chart_name: 'redis' };
    api.post.mockResolvedValueOnce(mockResponse(created));

    const result = await definitionService.addChart('1', data as never);

    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-definitions/1/charts', data);
    expect(result).toEqual(created);
  });

  it('updateChart sends PUT to chart sub-resource', async () => {
    const api = mockApi;
    const data = { chart_name: 'redis-updated' };
    const updated = { id: 'cc1', chart_name: 'redis-updated' };
    api.put.mockResolvedValueOnce(mockResponse(updated));

    const result = await definitionService.updateChart('1', 'cc1', data as never);

    expect(api.put).toHaveBeenCalledWith('/api/v1/stack-definitions/1/charts/cc1', data);
    expect(result).toEqual(updated);
  });

  it('deleteChart sends DELETE to chart sub-resource', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await definitionService.deleteChart('1', 'cc1');

    expect(api.delete).toHaveBeenCalledWith('/api/v1/stack-definitions/1/charts/cc1');
  });
});

// ---------------------------------------------------------------------------
// instanceService
// ---------------------------------------------------------------------------
describe('instanceService', () => {
  /** Build `count` instances with IDs starting at `start`. */
  const rows = (start: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({ id: `i${start + i}`, name: `inst-${start + i}` }));

  it('listAll reads all pages with pageSize 100', async () => {
    const api = mockApi;
    api.get
      .mockResolvedValueOnce(mockResponse({ data: rows(0, 100), total: 230, page: 1, pageSize: 100 }))
      .mockResolvedValueOnce(mockResponse({ data: rows(100, 100), total: 230, page: 2, pageSize: 100 }))
      .mockResolvedValueOnce(mockResponse({ data: rows(200, 30), total: 230, page: 3, pageSize: 100 }));

    const result = await instanceService.listAll();

    expect(api.get).toHaveBeenCalledTimes(3);
    expect(api.get).toHaveBeenNthCalledWith(1, '/api/v1/stack-instances', { params: { page: 1, pageSize: 100 } });
    expect(api.get).toHaveBeenNthCalledWith(3, '/api/v1/stack-instances', { params: { page: 3, pageSize: 100 } });
    expect(result).toHaveLength(230);
    expect(result[229].id).toBe('i229');
  });

  it('listAll passes owner=me on every page', async () => {
    const api = mockApi;
    api.get
      .mockResolvedValueOnce(mockResponse({ data: rows(0, 100), total: 150, page: 1, pageSize: 100 }))
      .mockResolvedValueOnce(mockResponse({ data: rows(100, 50), total: 150, page: 2, pageSize: 100 }));

    const result = await instanceService.listAll({ owner: 'me' });

    expect(api.get).toHaveBeenNthCalledWith(1, '/api/v1/stack-instances', { params: { owner: 'me', page: 1, pageSize: 100 } });
    expect(api.get).toHaveBeenNthCalledWith(2, '/api/v1/stack-instances', { params: { owner: 'me', page: 2, pageSize: 100 } });
    expect(result).toHaveLength(150);
  });

  it('listAll passes following=me', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse({ data: rows(0, 2), total: 2, page: 1, pageSize: 100 }));

    await instanceService.listAll({ following: 'me' });

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances', { params: { following: 'me', page: 1, pageSize: 100 } });
  });

  it('listAll passes team=mine', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse({ data: rows(0, 2), total: 2, page: 1, pageSize: 100 }));

    await instanceService.listAll({ team: 'mine' });

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances', { params: { team: 'mine', page: 1, pageSize: 100 } });
  });

  it('listAll passes cluster_id on every page', async () => {
    const api = mockApi;
    api.get
      .mockResolvedValueOnce(mockResponse({ data: rows(0, 100), total: 250, page: 1, pageSize: 100 }))
      .mockResolvedValueOnce(mockResponse({ data: rows(100, 100), total: 250, page: 2, pageSize: 100 }))
      .mockResolvedValueOnce(mockResponse({ data: rows(200, 50), total: 250, page: 3, pageSize: 100 }));

    const result = await instanceService.listAll({ cluster_id: 'c1' });

    expect(api.get).toHaveBeenCalledTimes(3);
    for (const page of [1, 2, 3]) {
      expect(api.get).toHaveBeenNthCalledWith(page, '/api/v1/stack-instances', { params: { cluster_id: 'c1', page, pageSize: 100 } });
    }
    expect(result).toHaveLength(250);
  });

  it('listAll stops after one request when the first page has all rows', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse({ data: rows(0, 3), total: 3, page: 1, pageSize: 100 }));

    const result = await instanceService.listAll();

    expect(api.get).toHaveBeenCalledTimes(1);
    expect(result).toHaveLength(3);
  });

  it('listAll stops on a full last page and drops rows that show twice', async () => {
    const api = mockApi;
    api.get
      .mockResolvedValueOnce(mockResponse({ data: rows(0, 100), total: 200, page: 1, pageSize: 100 }))
      // A new instance moved the rows: i99 shows again on page 2.
      .mockResolvedValueOnce(mockResponse({ data: rows(99, 100), total: 200, page: 2, pageSize: 100 }));

    const result = await instanceService.listAll();

    expect(api.get).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(199);
    expect(new Set(result.map((r) => r.id)).size).toBe(199);
  });

  it('listAll stops when the server ignores the page parameter', async () => {
    const api = mockApi;
    // Every request returns the same first page.
    api.get.mockResolvedValue(mockResponse({ data: rows(0, 100), total: 500, page: 1, pageSize: 100 }));

    const result = await instanceService.listAll();

    // Page 1, then one batch of 4 pages that adds no new ID.
    expect(api.get).toHaveBeenCalledTimes(5);
    expect(result).toHaveLength(100);
    api.get.mockReset();
  });

  it('listAll stops when a page is bigger than pageSize and has all rows', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse({ data: rows(0, 150), total: 150, page: 1, pageSize: 150 }));

    const result = await instanceService.listAll();

    expect(api.get).toHaveBeenCalledTimes(1);
    expect(result).toHaveLength(150);
  });

  it('listAll loads the remaining pages in parallel, at most 4 at a time', async () => {
    const api = mockApi;
    let inFlight = 0;
    let maxInFlight = 0;
    api.get.mockImplementation(async (_url: string, config: { params: { page: number } }) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 0));
      inFlight -= 1;
      const page = config.params.page;
      const count = page === 10 ? 50 : 100;
      return mockResponse({ data: rows((page - 1) * 100, count), total: 950, page, pageSize: 100 });
    });

    const result = await instanceService.listAll();

    expect(api.get).toHaveBeenCalledTimes(10);
    expect(maxInFlight).toBe(4);
    expect(result).toHaveLength(950);
    expect(result.map((r) => r.id)).toEqual(rows(0, 950).map((r) => r.id));
    api.get.mockReset();
  });

  it('listAll throws when a page request fails', async () => {
    const api = mockApi;
    api.get
      .mockResolvedValueOnce(mockResponse({ data: rows(0, 100), total: 150, page: 1, pageSize: 100 }))
      .mockRejectedValueOnce(new Error('Network Error'));

    await expect(instanceService.listAll()).rejects.toThrow('Network Error');
  });

  it('list sends GET to /api/v1/stack-instances', async () => {
    const api = mockApi;
    const instances = [{ id: 'i1', name: 'inst-1' }];
    api.get.mockResolvedValueOnce(mockResponse({ data: instances, total: 1, page: 1, pageSize: 25 }));

    const result = await instanceService.list();

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances', { params: undefined });
    expect(result).toEqual(instances);
  });

  it('list throws on error', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce(new Error('Fetch failed'));

    await expect(instanceService.list()).rejects.toThrow('Fetch failed');
  });

  it('get sends GET with instance ID', async () => {
    const api = mockApi;
    const instance = { id: 'i1', name: 'inst-1' };
    api.get.mockResolvedValueOnce(mockResponse(instance));

    const result = await instanceService.get('i1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances/i1');
    expect(result).toEqual(instance);
  });

  it('create sends POST with instance data', async () => {
    const api = mockApi;
    const data = { name: 'new-inst' };
    const created = { id: 'i2', name: 'new-inst' };
    api.post.mockResolvedValueOnce(mockResponse(created));

    const result = await instanceService.create(data);

    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-instances', data);
    expect(result).toEqual(created);
  });

  it('update sends PUT with instance data', async () => {
    const api = mockApi;
    const data = { name: 'updated-inst' };
    const updated = { id: 'i1', name: 'updated-inst' };
    api.put.mockResolvedValueOnce(mockResponse(updated));

    const result = await instanceService.update('i1', data);

    expect(api.put).toHaveBeenCalledWith('/api/v1/stack-instances/i1', data);
    expect(result).toEqual(updated);
  });

  it('delete sends DELETE to correct URL', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await instanceService.delete('i1');

    expect(api.delete).toHaveBeenCalledWith('/api/v1/stack-instances/i1');
  });

  it('delete says whether a cleanup started (202) or not (204)', async () => {
    mockApi.delete.mockResolvedValueOnce({ ...mockResponse(undefined), status: 202 });
    await expect(instanceService.delete('i1')).resolves.toBe(true);
    mockApi.delete.mockResolvedValueOnce({ ...mockResponse(undefined), status: 204 });
    await expect(instanceService.delete('i1')).resolves.toBe(false);
  });

  it('clone sends POST with name, branch and TTL to clone endpoint', async () => {
    const api = mockApi;
    const cloned = { id: 'i3', name: 'inst-1-copy' };
    api.post.mockResolvedValueOnce(mockResponse(cloned));

    const result = await instanceService.clone('i1', { name: 'inst-1-copy', branch: 'main', ttl_minutes: 240 });

    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-instances/i1/clone', {
      name: 'inst-1-copy', branch: 'main', ttl_minutes: 240,
    });
    expect(result).toEqual(cloned);
  });

  it('getOverrides sends GET to overrides sub-resource', async () => {
    const api = mockApi;
    const overrides = [{ id: 'o1', chart_config_id: 'c1', values: 'key: val' }];
    api.get.mockResolvedValueOnce(mockResponse(overrides));

    const result = await instanceService.getOverrides('i1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances/i1/overrides');
    expect(result).toEqual(overrides);
  });

  it('setOverride sends PUT to specific chart override', async () => {
    const api = mockApi;
    const data = { values: 'replicas: 3' };
    const override = { id: 'o1', values: 'replicas: 3' };
    api.put.mockResolvedValueOnce(mockResponse(override));

    const result = await instanceService.setOverride('i1', 'c1', data);

    expect(api.put).toHaveBeenCalledWith('/api/v1/stack-instances/i1/overrides/c1', data);
    expect(result).toEqual(override);
  });

  it('deleteOverride sends DELETE to specific chart override', async () => {
    mockApi.delete.mockResolvedValueOnce(mockResponse(null));

    await instanceService.deleteOverride('i1', 'c1');

    expect(mockApi.delete).toHaveBeenCalledWith('/api/v1/stack-instances/i1/overrides/c1');
  });

  it('exportValues requests the values ZIP as a blob and returns it unchanged', async () => {
    const blob = new Blob(['PK\u0003\u0004'], { type: 'application/zip' });
    mockApi.get.mockResolvedValueOnce({
      ...mockResponse(blob),
      headers: { 'content-disposition': 'attachment; filename=demo-values.zip' },
    });

    const result = await instanceService.exportValues('i1', 'demo');

    expect(mockApi.get).toHaveBeenCalledWith('/api/v1/stack-instances/i1/values', { responseType: 'blob' });
    expect(result.blob).toBe(blob);
    expect(result.filename).toBe('demo-values.zip');
  });

  it.each([
    ['attachment; filename="quoted name-values.zip"', 'quoted name-values.zip'],
    ["attachment; filename*=UTF-8''caf%C3%A9-values.zip; filename=cafe-values.zip", 'café-values.zip'],
  ])('exportValues reads the file name from %s', async (header, expected) => {
    mockApi.get.mockResolvedValueOnce({ ...mockResponse(new Blob(['x'])), headers: { 'content-disposition': header } });

    const result = await instanceService.exportValues('i1', 'demo');

    expect(result.filename).toBe(expected);
  });

  it('exportValues falls back to <instance-name>-values.zip without Content-Disposition', async () => {
    mockApi.get.mockResolvedValueOnce(mockResponse(new Blob(['x'])));

    const result = await instanceService.exportValues('i1', 'demo');

    expect(result.filename).toBe('demo-values.zip');
  });

  it('exportValues falls back to the instance ID when no name is given', async () => {
    mockApi.get.mockResolvedValueOnce(mockResponse(new Blob(['x'])));

    const result = await instanceService.exportValues('i1');

    expect(result.filename).toBe('i1-values.zip');
  });

  it('exportChartValues requests one chart as a blob with a fallback file name', async () => {
    const blob = new Blob(['replicaCount: 2\n'], { type: 'application/x-yaml' });
    mockApi.get.mockResolvedValueOnce(mockResponse(blob));

    const result = await instanceService.exportChartValues('i1', 'c1', 'demo-api-values.yaml');

    expect(mockApi.get).toHaveBeenCalledWith('/api/v1/stack-instances/i1/values/c1', { responseType: 'blob' });
    expect(result.blob).toBe(blob);
    expect(result.filename).toBe('demo-api-values.yaml');
  });

  it('exportChartValues defaults the file name to the chart ID', async () => {
    mockApi.get.mockResolvedValueOnce(mockResponse(new Blob(['a: 1'])));

    const result = await instanceService.exportChartValues('i1', 'c1');

    expect(result.filename).toBe('c1-values.yaml');
  });

  it('deploy sends POST to deploy endpoint', async () => {
    const api = mockApi;
    const deployResult = { log_id: 'log-1', message: 'Deployment started' };
    api.post.mockResolvedValueOnce(mockResponse(deployResult));

    const result = await instanceService.deploy('i1');

    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-instances/i1/deploy');
    expect(result).toEqual(deployResult);
  });

  it('stop sends POST to stop endpoint', async () => {
    const api = mockApi;
    const stopResult = { log_id: 'log-2', message: 'Stop started' };
    api.post.mockResolvedValueOnce(mockResponse(stopResult));

    const result = await instanceService.stop('i1');

    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-instances/i1/stop');
    expect(result).toEqual(stopResult);
  });

  it('clean sends POST to clean endpoint', async () => {
    const api = mockApi;
    const cleanResult = { log_id: 'log-3', message: 'Cleanup started' };
    api.post.mockResolvedValueOnce(mockResponse(cleanResult));

    const result = await instanceService.clean('i1');

    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-instances/i1/clean');
    expect(result).toEqual(cleanResult);
  });

  it('getDeployLogPage sends GET with view=summary and the page options', async () => {
    const api = mockApi;
    const page = {
      data: [{ id: 'dl1', action: 'deploy', status: 'success' }],
      total: 41,
      next_cursor: 'c2',
      highlights: { current: { id: 'dl1', action: 'deploy', status: 'success' } },
    };
    api.get.mockResolvedValueOnce(mockResponse(page));

    const result = await instanceService.getDeployLogPage('i1', {
      limit: 10, cursor: 'c1', action: 'deploy', status: ['success', 'partial'],
    });

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances/i1/deploy-log', {
      params: { view: 'summary', limit: 10, cursor: 'c1', action: 'deploy', status: 'success,partial' },
    });
    expect(result).toEqual(page);
  });

  it('getDeployLogPage leaves out empty options', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse({ data: [], total: 0 }));

    const result = await instanceService.getDeployLogPage('i1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances/i1/deploy-log', {
      params: { view: 'summary', limit: undefined, cursor: undefined, action: undefined, status: undefined },
    });
    expect(result).toEqual({ data: [], total: 0, next_cursor: undefined, highlights: undefined });
  });

  it('getDeployLogPage accepts a bare array from an older server', async () => {
    const api = mockApi;
    const logs = [{ id: 'dl1', action: 'deploy', status: 'success' }];
    api.get.mockResolvedValueOnce(mockResponse(logs));

    const result = await instanceService.getDeployLogPage('i1');

    expect(result).toEqual({ data: logs, total: 1, next_cursor: undefined, highlights: undefined });
  });

  it('listActionRuns sends GET with the limit, the cursor and the signal', async () => {
    const api = mockApi;
    const page = {
      instance_id: 'i1',
      can_view_logs: true,
      data: [{ id: 'r1', action: 'seed', action_label: 'Seed', parameters: {}, status_code: 200, has_job_log: false }],
      next_cursor: 'c2',
    };
    api.get.mockResolvedValueOnce(mockResponse(page));
    const controller = new AbortController();

    const result = await instanceService.listActionRuns('i1', { limit: 10, cursor: 'c1', signal: controller.signal });

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances/i1/action-runs', {
      params: { limit: 10, cursor: 'c1' },
      signal: controller.signal,
    });
    expect(result).toEqual(page);
  });

  it('listActionRuns leaves out empty options and fills a sparse body', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse({ next_cursor: '' }));

    const result = await instanceService.listActionRuns('i1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances/i1/action-runs', {
      params: { limit: undefined, cursor: undefined },
      signal: undefined,
    });
    expect(result).toEqual({ instance_id: 'i1', can_view_logs: false, data: [], next_cursor: undefined });
  });

  it('getDeployLogEntry sends GET to the log endpoint', async () => {
    const api = mockApi;
    const log = { id: 'dl/1', action: 'deploy', status: 'success', output: 'done' };
    api.get.mockResolvedValueOnce(mockResponse(log));

    const result = await instanceService.getDeployLogEntry('i1', 'dl/1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances/i1/deploy-log/dl%2F1');
    expect(result).toEqual(log);
  });

  it('getStatus sends GET to status endpoint', async () => {
    const api = mockApi;
    const status = { namespace: 'stack-test', pods: [] };
    api.get.mockResolvedValueOnce(mockResponse(status));

    const result = await instanceService.getStatus('i1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances/i1/status');
    expect(result).toEqual(status);
  });

  it('getStatus and getPods send exec_hints=true only with the execHints option', async () => {
    const api = mockApi;
    api.get.mockResolvedValue(mockResponse({ namespace: 'n' }));

    await instanceService.getStatus('i1', { execHints: true });
    expect(api.get).toHaveBeenLastCalledWith('/api/v1/stack-instances/i1/status', { params: { exec_hints: true } });
    await instanceService.getPods('i1', { execHints: true });
    expect(api.get).toHaveBeenLastCalledWith('/api/v1/stack-instances/i1/pods', { params: { exec_hints: true } });
    await instanceService.getPods('i1', {});
    expect(api.get).toHaveBeenLastCalledWith('/api/v1/stack-instances/i1/pods');
  });

  it('getPods sends GET to pods endpoint', async () => {
    const api = mockApi;
    const podStatus = { namespace: 'stack-test', status: 'healthy', charts: [], last_checked: '2024-01-01T00:00:00Z' };
    api.get.mockResolvedValueOnce(mockResponse(podStatus));

    const result = await instanceService.getPods('i1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances/i1/pods');
    expect(result).toEqual(podStatus);
  });

  it('extend sends POST with the minutes to add', async () => {
    const api = mockApi;
    const extended = { id: 'i1', expires_at: '2030-01-01T12:00:00Z' };
    api.post.mockResolvedValueOnce(mockResponse(extended));

    const result = await instanceService.extend('i1', 240);

    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-instances/i1/extend', { minutes: 240 });
    expect(result).toEqual(extended);
  });

  it('rollback sends POST with target_log_id when given', async () => {
    const api = mockApi;
    api.post.mockResolvedValueOnce(mockResponse({ log_id: 'l9', message: 'ok' }));

    const result = await instanceService.rollback('i1', 'l2');

    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-instances/i1/rollback', { target_log_id: 'l2' });
    expect(result).toEqual({ log_id: 'l9', message: 'ok' });
  });

  it('rollback sends POST with empty body without a target', async () => {
    const api = mockApi;
    api.post.mockResolvedValueOnce(mockResponse({ log_id: 'l9', message: 'ok' }));

    await instanceService.rollback('i1');

    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-instances/i1/rollback', {});
  });

});

// ---------------------------------------------------------------------------
// clusterService
// ---------------------------------------------------------------------------
describe('clusterService', () => {
  it('list sends GET to /api/v1/clusters', async () => {
    const api = mockApi;
    const clusters = [{ id: 'cl1', name: 'prod' }];
    api.get.mockResolvedValueOnce(mockResponse(clusters));

    const result = await clusterService.list();

    expect(api.get).toHaveBeenCalledWith('/api/v1/clusters');
    expect(result).toEqual(clusters);
  });

  it('list throws on error', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce(new Error('Server Error'));

    await expect(clusterService.list()).rejects.toThrow('Server Error');
  });

  it('get sends GET with cluster ID', async () => {
    const api = mockApi;
    const cluster = { id: 'cl1', name: 'prod' };
    api.get.mockResolvedValueOnce(mockResponse(cluster));

    const result = await clusterService.get('cl1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/clusters/cl1');
    expect(result).toEqual(cluster);
  });

  it('create sends POST with cluster data', async () => {
    const api = mockApi;
    const data = { name: 'staging', kubeconfig_data: 'base64...' };
    const created = { id: 'cl2', name: 'staging' };
    api.post.mockResolvedValueOnce(mockResponse(created));

    const result = await clusterService.create(data as never);

    expect(api.post).toHaveBeenCalledWith('/api/v1/clusters', data);
    expect(result).toEqual(created);
  });

  it('update sends PUT with cluster data', async () => {
    const api = mockApi;
    const data = { name: 'prod-updated' };
    const updated = { id: 'cl1', name: 'prod-updated' };
    api.put.mockResolvedValueOnce(mockResponse(updated));

    const result = await clusterService.update('cl1', data as never);

    expect(api.put).toHaveBeenCalledWith('/api/v1/clusters/cl1', data);
    expect(result).toEqual(updated);
  });

  it('delete sends DELETE to correct URL', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await clusterService.delete('cl1');

    expect(api.delete).toHaveBeenCalledWith('/api/v1/clusters/cl1');
  });

  it('testConnection sends POST to test endpoint', async () => {
    const api = mockApi;
    const testResult = { success: true, version: 'v1.28.0' };
    api.post.mockResolvedValueOnce(mockResponse(testResult));

    const result = await clusterService.testConnection('cl1');

    expect(api.post).toHaveBeenCalledWith('/api/v1/clusters/cl1/test');
    expect(result).toEqual(testResult);
  });

  it('setDefault sends POST to default endpoint', async () => {
    const api = mockApi;
    const msg = { message: 'Default cluster set' };
    api.post.mockResolvedValueOnce(mockResponse(msg));

    const result = await clusterService.setDefault('cl1');

    expect(api.post).toHaveBeenCalledWith('/api/v1/clusters/cl1/default');
    expect(result).toEqual(msg);
  });

  it('getHealthSummary sends GET to health summary endpoint', async () => {
    const api = mockApi;
    const summary = { status: 'healthy', node_count: 3 };
    api.get.mockResolvedValueOnce(mockResponse(summary));

    const result = await clusterService.getHealthSummary('cl1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/clusters/cl1/health/summary');
    expect(result).toEqual(summary);
  });

  it('getNodes sends GET to health nodes endpoint', async () => {
    const api = mockApi;
    const nodes = [{ name: 'node-1', status: 'Ready' }];
    api.get.mockResolvedValueOnce(mockResponse(nodes));

    const result = await clusterService.getNodes('cl1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/clusters/cl1/health/nodes');
    expect(result).toEqual(nodes);
  });

  it('getNamespaces sends GET to namespaces endpoint', async () => {
    const api = mockApi;
    const namespaces = [{ name: 'default', pod_count: 5 }];
    api.get.mockResolvedValueOnce(mockResponse(namespaces));

    const result = await clusterService.getNamespaces('cl1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/clusters/cl1/namespaces');
    expect(result).toEqual(namespaces);
  });
});

// ---------------------------------------------------------------------------
// gitService
// ---------------------------------------------------------------------------
describe('gitService', () => {
  it('branches sends GET with repo param', async () => {
    const api = mockApi;
    const branches = [{ name: 'main' }, { name: 'develop' }, { name: 'feature/x' }];
    api.get.mockResolvedValueOnce(mockResponse(branches));

    const result = await gitService.branches('https://dev.azure.com/org/proj/_git/repo');

    expect(api.get).toHaveBeenCalledWith('/api/v1/git/branches', {
      params: { repo: 'https://dev.azure.com/org/proj/_git/repo' },
      signal: expect.any(AbortSignal),
      timeout: BRANCH_REQUEST_TIMEOUT_MS,
    });
    expect(result).toEqual(['main', 'develop', 'feature/x']);
  });

  it('branches: a timed-out request rejects, is not cached and frees its slot', async () => {
    const api = mockApi;
    expect(BRANCH_REQUEST_TIMEOUT_MS).toBe(30000);
    const timeoutError = Object.assign(new Error('timeout of 30000ms exceeded'), { code: 'ECONNABORTED' });
    api.get
      .mockRejectedValueOnce(timeoutError)
      .mockResolvedValueOnce(mockResponse([{ name: 'main' }]));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      await expect(gitService.branches('repo-timeout')).rejects.toBe(timeoutError);
      const config = api.get.mock.calls[0][1] as { timeout: number };
      expect(config.timeout).toBe(BRANCH_REQUEST_TIMEOUT_MS);
      // A timeout is a failure (logged), not a cancellation.
      expect(errorSpy).toHaveBeenCalledWith('Failed to fetch branches:', timeoutError);

      // Not cached: the next call sends a new request (and gets a slot).
      await expect(gitService.branches('repo-timeout')).resolves.toEqual(['main']);
      expect(api.get).toHaveBeenCalledTimes(2);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('branches resolves for a caller with a signal that is not aborted', async () => {
    const api = mockApi;
    const controller = new AbortController();
    api.get.mockResolvedValueOnce(mockResponse([{ name: 'main' }]));

    await expect(
      gitService.branches('https://github.com/org/repo', { signal: controller.signal }),
    ).resolves.toEqual(['main']);

    // The shared request uses its own signal, not the signal of one caller.
    const config = api.get.mock.calls[0][1] as { signal: AbortSignal };
    expect(config.signal).toBeInstanceOf(AbortSignal);
    expect(config.signal).not.toBe(controller.signal);
  });

  it('branches rejects at once for an already aborted signal', async () => {
    const api = mockApi;
    const controller = new AbortController();
    controller.abort();

    await expect(
      gitService.branches('repo-pre-aborted', { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(api.get).not.toHaveBeenCalled();
  });

  it('branches: a cancelled caller does not affect another caller of the same URL', async () => {
    const api = mockApi;
    let resolveRequest!: (value: AxiosResponse) => void;
    api.get.mockImplementationOnce(() => new Promise((resolve) => { resolveRequest = resolve; }));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const first = new AbortController();
      const cancelled = gitService.branches('repo-shared', { signal: first.signal });
      const kept = gitService.branches('repo-shared');
      expect(api.get).toHaveBeenCalledTimes(1);

      first.abort();
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });

      // The shared request goes on for the other caller.
      const sharedSignal = (api.get.mock.calls[0][1] as { signal: AbortSignal }).signal;
      expect(sharedSignal.aborted).toBe(false);
      resolveRequest(mockResponse([{ name: 'main' }]));
      await expect(kept).resolves.toEqual(['main']);

      // The loaded list is cached for later callers.
      await expect(gitService.branches('repo-shared')).resolves.toEqual(['main']);
      expect(api.get).toHaveBeenCalledTimes(1);
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('branches: an aborted request does not leave a rejected cache entry', async () => {
    const api = mockApi;
    api.get
      .mockImplementationOnce((_url: string, config: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
        config.signal.addEventListener('abort', () => reject(new Error('canceled')));
      }))
      .mockResolvedValueOnce(mockResponse([{ name: 'develop' }]));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const controller = new AbortController();
      const cancelled = gitService.branches('repo-aborted', { signal: controller.signal });
      controller.abort();
      // The caller is rejected at once ...
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });

      // ... and the request itself is aborted after a macrotask, because the
      // only caller left.
      const firstSignal = (api.get.mock.calls[0][1] as { signal: AbortSignal }).signal;
      expect(firstSignal.aborted).toBe(false);
      await new Promise((r) => setTimeout(r, 0));
      expect(firstSignal.aborted).toBe(true);

      // The next call starts a new request instead of reusing the aborted one.
      await expect(gitService.branches('repo-aborted')).resolves.toEqual(['develop']);
      expect(api.get).toHaveBeenCalledTimes(2);
      // A cancellation is not logged as a failure.
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('branches: an abort after the list loaded keeps the cached list', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse([{ name: 'main' }]));
    const controller = new AbortController();

    await expect(
      gitService.branches('repo-loaded', { signal: controller.signal }),
    ).resolves.toEqual(['main']);
    controller.abort();

    await expect(gitService.branches('repo-loaded')).resolves.toEqual(['main']);
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('branches does not send a request queued for a slot when every caller cancelled', async () => {
    const api = mockApi;
    const pending: Array<() => void> = [];
    api.get.mockImplementation(
      () => new Promise((resolve) => pending.push(() => resolve(mockResponse([{ name: 'main' }])))),
    );
    const busy = Array.from({ length: BRANCH_MAX_CONCURRENT }, (_, i) => gitService.branches(`repo-busy-${i}`));
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(BRANCH_MAX_CONCURRENT));

    const controller = new AbortController();
    const queued = gitService.branches('repo-queued', { signal: controller.signal });
    controller.abort();
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    // Let the deferred abort of the unused request run.
    await new Promise((r) => setTimeout(r, 0));

    pending.splice(0).forEach((p) => p());
    await Promise.all(busy);
    await new Promise((r) => setTimeout(r, 0));
    expect(api.get).toHaveBeenCalledTimes(BRANCH_MAX_CONCURRENT);
    expect(api.get.mock.calls.map((call) => (call[1] as { params: { repo: string } }).params.repo))
      .not.toContain('repo-queued');
  });

  it('branches: a changed URL list does not restart the request of a URL in both lists', async () => {
    const api = mockApi;
    const pending = new Map<string, () => void>();
    api.get.mockImplementation((_url: string, config: { params: { repo: string }; signal: AbortSignal }) => (
      new Promise((resolve, reject) => {
        pending.set(config.params.repo, () => resolve(mockResponse([{ name: `${config.params.repo}-main` }])));
        config.signal.addEventListener('abort', () => reject(new Error('canceled')));
      })
    ));

    // The pattern of a component effect: [A, B], then cleanup + new effect
    // with [A, C] in the same task.
    const first = new AbortController();
    const oldA = gitService.branches('repo-A', { signal: first.signal });
    const oldB = gitService.branches('repo-B', { signal: first.signal });
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    const signalOf = (repo: string) => (api.get.mock.calls
      .find((call) => (call[1] as { params: { repo: string } }).params.repo === repo)?.[1] as { signal: AbortSignal })
      .signal;

    first.abort();
    const second = new AbortController();
    const newA = gitService.branches('repo-A', { signal: second.signal });
    const newC = gitService.branches('repo-C', { signal: second.signal });
    await expect(oldA).rejects.toMatchObject({ name: 'AbortError' });
    await expect(oldB).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(3));
    await new Promise((r) => setTimeout(r, 0));

    const repos = api.get.mock.calls.map((call) => (call[1] as { params: { repo: string } }).params.repo);
    expect(repos).toEqual(['repo-A', 'repo-B', 'repo-C']);
    // A goes on; B lost its last caller and is aborted.
    expect(signalOf('repo-A').aborted).toBe(false);
    expect(signalOf('repo-B').aborted).toBe(true);

    pending.get('repo-A')?.();
    pending.get('repo-C')?.();
    await expect(newA).resolves.toEqual(['repo-A-main']);
    await expect(newC).resolves.toEqual(['repo-C-main']);
    expect(api.get).toHaveBeenCalledTimes(3);
  });

  it('branches: a caller that joins within the deferral window reuses the request in flight', async () => {
    const api = mockApi;
    let resolveRequest!: (value: AxiosResponse) => void;
    api.get.mockImplementationOnce(() => new Promise((resolve) => { resolveRequest = resolve; }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const first = new AbortController();
      const cancelled = gitService.branches('repo-rejoin', { signal: first.signal });
      await vi.waitFor(() => expect(api.get).toHaveBeenCalledOnce());
      const sharedSignal = (api.get.mock.calls[0][1] as { signal: AbortSignal }).signal;

      first.abort();
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
      // A new caller joins before the deferred abort runs.
      const joined = gitService.branches('repo-rejoin');
      vi.runAllTimers();

      expect(sharedSignal.aborted).toBe(false);
      expect(api.get).toHaveBeenCalledOnce();
      resolveRequest(mockResponse([{ name: 'main' }]));
      await expect(joined).resolves.toEqual(['main']);
      expect(api.get).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('branches: the last caller leaving aborts the shared request after the deferral', async () => {
    const api = mockApi;
    api.get.mockImplementationOnce((_url: string, config: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      config.signal.addEventListener('abort', () => reject(new Error('canceled')));
    }));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      // Two callers (as two mounted selectors); both unmount.
      const one = new AbortController();
      const two = new AbortController();
      const first = gitService.branches('repo-unmount', { signal: one.signal });
      const second = gitService.branches('repo-unmount', { signal: two.signal });
      await vi.waitFor(() => expect(api.get).toHaveBeenCalledOnce());
      const sharedSignal = (api.get.mock.calls[0][1] as { signal: AbortSignal }).signal;

      one.abort();
      await expect(first).rejects.toMatchObject({ name: 'AbortError' });
      vi.runAllTimers();
      // One caller still waits.
      expect(sharedSignal.aborted).toBe(false);

      two.abort();
      await expect(second).rejects.toMatchObject({ name: 'AbortError' });
      // Rejected at once, but the shared request waits for the deferral.
      expect(sharedSignal.aborted).toBe(false);
      vi.runAllTimers();
      expect(sharedSignal.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('branches: aborting a running request releases its slot to the next queued request', async () => {
    const api = mockApi;
    const pending: Array<() => void> = [];
    api.get.mockImplementation((_url: string, config: { params: { repo: string }; signal: AbortSignal }) => {
      if (config.params.repo === 'repo-next') return Promise.resolve(mockResponse([{ name: 'next' }]));
      return new Promise((resolve, reject) => {
        pending.push(() => resolve(mockResponse([{ name: 'main' }])));
        config.signal.addEventListener('abort', () => reject(new Error('canceled')));
      });
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      // Fill every slot; the first running request has a cancellable caller.
      const controller = new AbortController();
      const running = gitService.branches('repo-running-0', { signal: controller.signal });
      const others = Array.from(
        { length: BRANCH_MAX_CONCURRENT - 1 },
        (_, i) => gitService.branches(`repo-running-${i + 1}`),
      );
      await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(BRANCH_MAX_CONCURRENT));

      // One more URL waits for a slot.
      const next = gitService.branches('repo-next');
      await new Promise((r) => setTimeout(r, 0));
      expect(api.get).toHaveBeenCalledTimes(BRANCH_MAX_CONCURRENT);

      // The last (only) caller of a running request leaves.
      controller.abort();
      await expect(running).rejects.toMatchObject({ name: 'AbortError' });

      // Its slot goes to the queued URL, which is fetched next and resolves.
      await expect(next).resolves.toEqual(['next']);
      expect(api.get).toHaveBeenCalledTimes(BRANCH_MAX_CONCURRENT + 1);
      expect((api.get.mock.calls[BRANCH_MAX_CONCURRENT][1] as { params: { repo: string } }).params.repo)
        .toBe('repo-next');
      const abortedSignal = (api.get.mock.calls[0][1] as { signal: AbortSignal }).signal;
      expect(abortedSignal.aborted).toBe(true);
      // A cancellation is not logged as a failure.
      expect(errorSpy).not.toHaveBeenCalled();

      // Free the other slots for later tests.
      pending.splice(0).forEach((p) => p());
      await expect(Promise.all(others)).resolves.toHaveLength(BRANCH_MAX_CONCURRENT - 1);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('branches throws on error', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce(new Error('Not Found'));

    await expect(gitService.branches('bad-url')).rejects.toThrow('Not Found');
  });

  it('branches shares one request per URL and caches the list for the TTL', async () => {
    const api = mockApi;
    api.get.mockResolvedValue(mockResponse([{ name: 'main' }]));
    const now = vi.spyOn(Date, 'now');
    try {
      now.mockReturnValue(1000);
      const [a, b] = await Promise.all([gitService.branches('repo-a'), gitService.branches('repo-a')]);
      expect(a).toEqual(['main']);
      expect(b).toEqual(['main']);
      expect(api.get).toHaveBeenCalledTimes(1);

      now.mockReturnValue(1000 + BRANCH_CACHE_TTL_MS - 1);
      await gitService.branches('repo-a');
      expect(api.get).toHaveBeenCalledTimes(1);

      now.mockReturnValue(1000 + BRANCH_CACHE_TTL_MS + 1);
      await gitService.branches('repo-a');
      expect(api.get).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  it('branches does not cache a failed request', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(mockResponse([{ name: 'dev' }]));

    await expect(gitService.branches('repo-f')).rejects.toThrow('boom');
    await expect(gitService.branches('repo-f')).resolves.toEqual(['dev']);
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it('branches runs at most BRANCH_MAX_CONCURRENT requests at the same time', async () => {
    const api = mockApi;
    const pending: Array<() => void> = [];
    api.get.mockImplementation(
      () => new Promise((resolve) => pending.push(() => resolve(mockResponse([{ name: 'main' }])))),
    );
    const urls = Array.from({ length: BRANCH_MAX_CONCURRENT + 2 }, (_, i) => `repo-${i}`);
    const all = Promise.all(urls.map((u) => gitService.branches(u)));

    await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(BRANCH_MAX_CONCURRENT));
    pending.shift()?.();
    await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(BRANCH_MAX_CONCURRENT + 1));
    while (pending.length > 0 || (api.get.mock.calls.length < urls.length)) {
      pending.shift()?.();
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
    }
    pending.forEach((p) => p());
    await expect(all).resolves.toHaveLength(urls.length);
    expect(api.get).toHaveBeenCalledTimes(urls.length);
  });

  it('validateBranch sends GET with repo and branch params', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse({ valid: true }));

    const result = await gitService.validateBranch('https://repo.example.com', 'main');

    expect(api.get).toHaveBeenCalledWith('/api/v1/git/validate-branch', {
      params: { repo: 'https://repo.example.com', branch: 'main' },
    });
    expect(result).toBe(true);
  });

  it('validateBranch returns false when branch does not exist', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse({ valid: false }));

    const result = await gitService.validateBranch('https://repo.example.com', 'nonexistent');

    expect(result).toBe(false);
  });

  it('providers sends GET to /api/v1/git/providers', async () => {
    const api = mockApi;
    const providers = [
      { type: 'azure_devops', available: false },
      { type: 'github', available: true },
      { type: 'gitlab', available: false, origin: 'https://git.example.com:8443' },
    ];
    api.get.mockResolvedValueOnce(mockResponse(providers));

    const result = await gitService.providers();
    expect(result.find((p) => p.type === 'gitlab')?.origin).toBe('https://git.example.com:8443');

    expect(api.get).toHaveBeenCalledWith('/api/v1/git/providers');
    expect(result).toEqual(providers);
  });
});

// ---------------------------------------------------------------------------
// auditService
// ---------------------------------------------------------------------------
describe('auditService', () => {
  it('list sends GET with filter params', async () => {
    const api = mockApi;
    const filters = { user_id: '1', entity_type: 'instance', limit: 10, offset: 0 };
    const paginatedResult = { data: [{ id: 'a1' }], total: 1, limit: 10, offset: 0 };
    api.get.mockResolvedValueOnce(mockResponse(paginatedResult));

    const result = await auditService.list(filters);

    expect(api.get).toHaveBeenCalledWith('/api/v1/audit-logs', { params: filters });
    expect(result).toEqual(paginatedResult);
  });

  it('list sends GET without params when no filters', async () => {
    const api = mockApi;
    const paginatedResult = { data: [], total: 0, limit: 20, offset: 0 };
    api.get.mockResolvedValueOnce(mockResponse(paginatedResult));

    const result = await auditService.list();

    expect(api.get).toHaveBeenCalledWith('/api/v1/audit-logs', { params: undefined });
    expect(result).toEqual(paginatedResult);
  });

  it('list throws on error', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce(new Error('Forbidden'));

    await expect(auditService.list()).rejects.toThrow('Forbidden');
  });
});

// ---------------------------------------------------------------------------
// userService
// ---------------------------------------------------------------------------
describe('userService', () => {
  it('list sends GET to /api/v1/users', async () => {
    const api = mockApi;
    const users = [{ id: '1', username: 'admin' }];
    api.get.mockResolvedValueOnce(mockResponse(users));

    const result = await userService.list();

    expect(api.get).toHaveBeenCalledWith('/api/v1/users');
    expect(result).toEqual(users);
  });

  it('create sends POST to /api/v1/auth/register', async () => {
    const api = mockApi;
    const data = { username: 'newuser', password: 'pass', role: 'developer' };
    const user = { id: '2', username: 'newuser' };
    api.post.mockResolvedValueOnce(mockResponse(user));

    const result = await userService.create(data as never);

    expect(api.post).toHaveBeenCalledWith('/api/v1/auth/register', data);
    expect(result).toEqual(user);
  });

  it('delete sends DELETE to /api/v1/users/:id', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await userService.delete('2');

    expect(api.delete).toHaveBeenCalledWith('/api/v1/users/2');
  });

  it('disable sends PUT to /api/v1/users/:id/disable', async () => {
    mockApi.put.mockResolvedValueOnce(mockResponse(undefined));
    await userService.disable('u1');
    expect(mockApi.put).toHaveBeenCalledWith('/api/v1/users/u1/disable');
  });

  it('enable sends PUT to /api/v1/users/:id/enable', async () => {
    mockApi.put.mockResolvedValueOnce(mockResponse(undefined));
    await userService.enable('u1');
    expect(mockApi.put).toHaveBeenCalledWith('/api/v1/users/u1/enable');
  });

  it('disable throws on error', async () => {
    mockApi.put.mockRejectedValueOnce(new Error('Cannot change your own account status'));
    await expect(userService.disable('me')).rejects.toThrow('Cannot change your own account status');
  });
});

// ---------------------------------------------------------------------------
// apiKeyService
// ---------------------------------------------------------------------------
describe('apiKeyService', () => {
  it('list sends GET to /api/v1/users/:userId/api-keys', async () => {
    const api = mockApi;
    const keys = [{ id: 'k1', name: 'ci-key' }];
    api.get.mockResolvedValueOnce(mockResponse(keys));

    const result = await apiKeyService.list('u1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/users/u1/api-keys');
    expect(result).toEqual(keys);
  });

  it('create sends POST to user api-keys endpoint', async () => {
    const api = mockApi;
    const data = { name: 'new-key' };
    const created = { id: 'k2', name: 'new-key', key: 'secret-key-value' };
    api.post.mockResolvedValueOnce(mockResponse(created));

    const result = await apiKeyService.create('u1', data as never);

    expect(api.post).toHaveBeenCalledWith('/api/v1/users/u1/api-keys', data);
    expect(result).toEqual(created);
  });

  it('delete sends DELETE to specific key endpoint', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await apiKeyService.delete('u1', 'k1');

    expect(api.delete).toHaveBeenCalledWith('/api/v1/users/u1/api-keys/k1');
  });
});

// ---------------------------------------------------------------------------
// adminService
// ---------------------------------------------------------------------------
describe('adminService', () => {
  it('listOrphanedNamespaces sends GET to admin endpoint', async () => {
    const api = mockApi;
    const orphans = [{ namespace: 'stack-old-user1', cluster_id: 'cl1' }];
    api.get.mockResolvedValueOnce(mockResponse(orphans));

    const result = await adminService.listOrphanedNamespaces();

    expect(api.get).toHaveBeenCalledWith('/api/v1/admin/orphaned-namespaces', { params: { details: 'true' } });
    expect(result).toEqual(orphans);
  });

  it('listOrphanedNamespaces can skip the details', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse([]));

    await adminService.listOrphanedNamespaces(false);

    expect(api.get).toHaveBeenCalledWith('/api/v1/admin/orphaned-namespaces', { params: undefined });
  });

  it('deleteOrphanedNamespace sends DELETE with namespace', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await adminService.deleteOrphanedNamespace('stack-old-user1');

    expect(api.delete).toHaveBeenCalledWith('/api/v1/admin/orphaned-namespaces/stack-old-user1', { params: undefined });
  });

  it('deleteOrphanedNamespace sends the confirm name for an unmanaged namespace', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await adminService.deleteOrphanedNamespace('stack-foreign', 'stack-foreign');

    expect(api.delete).toHaveBeenCalledWith('/api/v1/admin/orphaned-namespaces/stack-foreign', {
      params: { confirm: 'stack-foreign' },
    });
  });

  it('listOrphanedNamespaces throws on error', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce(new Error('Forbidden'));

    await expect(adminService.listOrphanedNamespaces()).rejects.toThrow('Forbidden');
  });
});

// ---------------------------------------------------------------------------
// teamService
// ---------------------------------------------------------------------------
describe('teamService', () => {
  it('listMine sends GET /api/v1/teams with member=me', async () => {
    const api = mockApi;
    const teams = [{ id: 't1', name: 'Team A', description: '', created_at: '', updated_at: '' }];
    api.get.mockResolvedValueOnce(mockResponse(teams));

    const result = await teamService.listMine();

    expect(api.get).toHaveBeenCalledWith('/api/v1/teams', { params: { member: 'me' } });
    expect(result).toEqual(teams);
  });

  it('list sends GET /api/v1/teams', async () => {
    const teams = [{ id: 't1', name: 'Team A', description: '', created_at: '', updated_at: '' }];
    mockApi.get.mockResolvedValueOnce(mockResponse(teams));

    const result = await teamService.list();

    expect(mockApi.get).toHaveBeenCalledWith('/api/v1/teams');
    expect(result).toEqual(teams);
  });

  it('create sends POST /api/v1/teams with the body', async () => {
    const body = { name: 'Team A', description: 'd', oidc_group: 'grp' };
    mockApi.post.mockResolvedValueOnce(mockResponse({ id: 't1', ...body }));

    const result = await teamService.create(body);

    expect(mockApi.post).toHaveBeenCalledWith('/api/v1/teams', body);
    expect(result).toEqual({ id: 't1', ...body });
  });

  it('update sends PUT /api/v1/teams/:id with the body', async () => {
    mockApi.put.mockResolvedValueOnce(mockResponse({ id: 't/1', name: 'B' }));

    await teamService.update('t/1', { oidc_group: '' });

    expect(mockApi.put).toHaveBeenCalledWith('/api/v1/teams/t%2F1', { oidc_group: '' });
  });

  it('delete sends DELETE /api/v1/teams/:id', async () => {
    mockApi.delete.mockResolvedValueOnce(mockResponse(null));

    await teamService.delete('t/1');

    expect(mockApi.delete).toHaveBeenCalledWith('/api/v1/teams/t%2F1');
  });

  it('listMembers sends GET /api/v1/teams/:id/members', async () => {
    const members = [{ user_id: 'u1', username: 'alice', display_name: 'Alice', managed_by_idp: false }];
    mockApi.get.mockResolvedValueOnce(mockResponse(members));

    const result = await teamService.listMembers('t/1');

    expect(mockApi.get).toHaveBeenCalledWith('/api/v1/teams/t%2F1/members');
    expect(result).toEqual(members);
  });

  it('addMember sends PUT /api/v1/teams/:id/members/:userId', async () => {
    mockApi.put.mockResolvedValueOnce(mockResponse(null));

    await teamService.addMember('t/1', 'u/1');

    expect(mockApi.put).toHaveBeenCalledWith('/api/v1/teams/t%2F1/members/u%2F1');
  });

  it('removeMember sends DELETE /api/v1/teams/:id/members/:userId', async () => {
    mockApi.delete.mockResolvedValueOnce(mockResponse(null));

    await teamService.removeMember('t/1', 'u/1');

    expect(mockApi.delete).toHaveBeenCalledWith('/api/v1/teams/t%2F1/members/u%2F1');
  });
});

// ---------------------------------------------------------------------------
// favoriteService
// ---------------------------------------------------------------------------
describe('favoriteService', () => {
  it('list sends GET to /api/v1/favorites', async () => {
    const api = mockApi;
    const favorites = [{ id: 'f1', entity_type: 'template', entity_id: 't1' }];
    api.get.mockResolvedValueOnce(mockResponse(favorites));

    const result = await favoriteService.list();

    expect(api.get).toHaveBeenCalledWith('/api/v1/favorites');
    expect(result).toEqual(favorites);
  });

  it('add sends POST with entity type and ID', async () => {
    const api = mockApi;
    const favorite = { id: 'f2', entity_type: 'instance', entity_id: 'i1' };
    api.post.mockResolvedValueOnce(mockResponse(favorite));

    const result = await favoriteService.add('instance', 'i1');

    expect(api.post).toHaveBeenCalledWith('/api/v1/favorites', {
      entity_type: 'instance',
      entity_id: 'i1',
    });
    expect(result).toEqual(favorite);
  });

  it('remove sends DELETE to entity-specific URL', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await favoriteService.remove('template', 't1');

    expect(api.delete).toHaveBeenCalledWith('/api/v1/favorites/template/t1');
  });

  it('check sends GET with params and returns boolean', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse({ is_favorite: true }));

    const result = await favoriteService.check('template', 't1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/favorites/check', {
      params: { entity_type: 'template', entity_id: 't1' },
    });
    expect(result).toBe(true);
  });

  it('check returns false when not favorited', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse({ is_favorite: false }));

    const result = await favoriteService.check('instance', 'i99');

    expect(result).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// branchOverrideService
// ---------------------------------------------------------------------------
describe('branchOverrideService', () => {
  it('list sends GET to branches sub-resource', async () => {
    const api = mockApi;
    const overrides = [{ id: 'bo1', chart_config_id: 'c1', branch: 'feature/x' }];
    api.get.mockResolvedValueOnce(mockResponse(overrides));

    const result = await branchOverrideService.list('i1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances/i1/branches');
    expect(result).toEqual(overrides);
  });

  it('set sends PUT with branch name', async () => {
    const api = mockApi;
    const override = { id: 'bo1', branch: 'develop' };
    api.put.mockResolvedValueOnce(mockResponse(override));

    const result = await branchOverrideService.set('i1', 'c1', 'develop');

    expect(api.put).toHaveBeenCalledWith('/api/v1/stack-instances/i1/branches/c1', { branch: 'develop' });
    expect(result).toEqual(override);
  });

  it('delete sends DELETE to specific chart branch override', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await branchOverrideService.delete('i1', 'c1');

    expect(api.delete).toHaveBeenCalledWith('/api/v1/stack-instances/i1/branches/c1');
  });
});

// ---------------------------------------------------------------------------
// analyticsService
// ---------------------------------------------------------------------------
describe('analyticsService', () => {
  it('getOverview sends GET to analytics overview', async () => {
    const api = mockApi;
    const overview = { total_instances: 42, active_deployments: 10 };
    api.get.mockResolvedValueOnce(mockResponse(overview));

    const result = await analyticsService.getOverview();

    expect(api.get).toHaveBeenCalledWith('/api/v1/analytics/overview');
    expect(result).toEqual(overview);
  });

  it('getTemplateStats sends GET to analytics templates', async () => {
    const api = mockApi;
    const stats = [{ template_id: 't1', instance_count: 5 }];
    api.get.mockResolvedValueOnce(mockResponse(stats));

    const result = await analyticsService.getTemplateStats();

    expect(api.get).toHaveBeenCalledWith('/api/v1/analytics/templates');
    expect(result).toEqual(stats);
  });

  it('getUserStats sends GET to analytics users', async () => {
    const api = mockApi;
    const stats = [{ user_id: 'u1', deployment_count: 12 }];
    api.get.mockResolvedValueOnce(mockResponse(stats));

    const result = await analyticsService.getUserStats();

    expect(api.get).toHaveBeenCalledWith('/api/v1/analytics/users');
    expect(result).toEqual(stats);
  });

  it('getOverview throws on error', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce(new Error('Internal Server Error'));

    await expect(analyticsService.getOverview()).rejects.toThrow('Internal Server Error');
  });
});

// ---------------------------------------------------------------------------
// sharedValuesService
// ---------------------------------------------------------------------------
describe('sharedValuesService', () => {
  it('list sends GET with encoded cluster ID', async () => {
    const api = mockApi;
    const values = [{ id: 'sv1', name: 'global', values: 'env: prod' }];
    api.get.mockResolvedValueOnce(mockResponse(values));

    const result = await sharedValuesService.list('cl1');

    expect(api.get).toHaveBeenCalledWith('/api/v1/clusters/cl1/shared-values');
    expect(result).toEqual(values);
  });

  it('create sends POST with shared values data', async () => {
    const api = mockApi;
    const data = { name: 'defaults', values: 'replicas: 2', priority: 10 };
    const created = { id: 'sv2', ...data };
    api.post.mockResolvedValueOnce(mockResponse(created));

    const result = await sharedValuesService.create('cl1', data);

    expect(api.post).toHaveBeenCalledWith('/api/v1/clusters/cl1/shared-values', data);
    expect(result).toEqual(created);
  });

  it('update sends PUT with shared values data', async () => {
    const api = mockApi;
    const data = { values: 'replicas: 3' };
    const updated = { id: 'sv1', values: 'replicas: 3' };
    api.put.mockResolvedValueOnce(mockResponse(updated));

    const result = await sharedValuesService.update('cl1', 'sv1', data);

    expect(api.put).toHaveBeenCalledWith('/api/v1/clusters/cl1/shared-values/sv1', data);
    expect(result).toEqual(updated);
  });

  it('delete sends DELETE with encoded IDs', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await sharedValuesService.delete('cl1', 'sv1');

    expect(api.delete).toHaveBeenCalledWith('/api/v1/clusters/cl1/shared-values/sv1');
  });
});

// ---------------------------------------------------------------------------
// cleanupPolicyService
// ---------------------------------------------------------------------------
describe('cleanupPolicyService', () => {
  it('list sends GET to /api/v1/admin/cleanup-policies', async () => {
    const api = mockApi;
    const policies = [{ id: 'cp1', name: 'nightly-cleanup' }];
    api.get.mockResolvedValueOnce(mockResponse(policies));

    const result = await cleanupPolicyService.list();

    expect(api.get).toHaveBeenCalledWith('/api/v1/admin/cleanup-policies');
    expect(result).toEqual(policies);
  });

  it('create sends POST with policy data', async () => {
    const api = mockApi;
    const data = { name: 'weekly', cron: '0 0 * * 0', action: 'stop' };
    const created = { id: 'cp2', ...data };
    api.post.mockResolvedValueOnce(mockResponse(created));

    const result = await cleanupPolicyService.create(data);

    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/cleanup-policies', data);
    expect(result).toEqual(created);
  });

  it('update sends PUT with encoded policy ID', async () => {
    const api = mockApi;
    const data = { name: 'weekly-updated' };
    const updated = { id: 'cp1', name: 'weekly-updated' };
    api.put.mockResolvedValueOnce(mockResponse(updated));

    const result = await cleanupPolicyService.update('cp1', data);

    expect(api.put).toHaveBeenCalledWith('/api/v1/admin/cleanup-policies/cp1', data);
    expect(result).toEqual(updated);
  });

  it('delete sends DELETE with encoded policy ID', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await cleanupPolicyService.delete('cp1');

    expect(api.delete).toHaveBeenCalledWith('/api/v1/admin/cleanup-policies/cp1');
  });

  it('run sends POST with dry_run query param', async () => {
    const api = mockApi;
    const results = [{ instance_id: 'i1', action: 'stop', success: true }];
    api.post.mockResolvedValueOnce(mockResponse(results));

    const result = await cleanupPolicyService.run('cp1', true);

    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/cleanup-policies/cp1/run?dry_run=true');
    expect(result).toEqual(results);
  });

  it('run sends POST with dry_run=false', async () => {
    const api = mockApi;
    const results = [{ instance_id: 'i1', action: 'stop', success: true }];
    api.post.mockResolvedValueOnce(mockResponse(results));

    await cleanupPolicyService.run('cp1', false);

    expect(api.post).toHaveBeenCalledWith('/api/v1/admin/cleanup-policies/cp1/run?dry_run=false');
  });

  it('list throws on error', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce(new Error('Forbidden'));

    await expect(cleanupPolicyService.list()).rejects.toThrow('Forbidden');
  });
});

// ---------------------------------------------------------------------------
// oidcService
// ---------------------------------------------------------------------------
describe('oidcService', () => {
  it('getConfig sends GET to /api/v1/auth/oidc/config', async () => {
    const api = mockApi;
    const data = { enabled: true, provider_name: 'Azure AD', local_auth_enabled: true };
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await oidcService.getConfig();
    expect(api.get).toHaveBeenCalledWith('/api/v1/auth/oidc/config');
    expect(result).toEqual(data);
  });

  it('getConfig throws on error', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce(new Error('Network error'));

    await expect(oidcService.getConfig()).rejects.toThrow('Network error');
  });

  it('getAuthorizeUrl sends GET with redirect param', async () => {
    const api = mockApi;
    const data = { redirect_url: 'https://provider.example.com/authorize' };
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await oidcService.getAuthorizeUrl('/dashboard');
    expect(api.get).toHaveBeenCalledWith('/api/v1/auth/oidc/authorize', { params: { redirect: '/dashboard' } });
    expect(result).toEqual(data);
  });

  it('getAuthorizeUrl sends GET without params when redirect omitted', async () => {
    const api = mockApi;
    const data = { redirect_url: 'https://provider.example.com/authorize' };
    api.get.mockResolvedValueOnce(mockResponse(data));

    await oidcService.getAuthorizeUrl();
    expect(api.get).toHaveBeenCalledWith('/api/v1/auth/oidc/authorize', { params: undefined });
  });
});

// ---------------------------------------------------------------------------
// templateService — bulk operations & versioning
// ---------------------------------------------------------------------------
describe('templateService — bulk & versioning', () => {
  it('bulkDelete sends POST with template IDs', async () => {
    const api = mockApi;
    const data = { results: [{ id: 't1', success: true }] };
    api.post.mockResolvedValueOnce(mockResponse(data));

    const result = await templateService.bulkDelete(['t1', 't2']);
    expect(api.post).toHaveBeenCalledWith('/api/v1/templates/bulk/delete', { template_ids: ['t1', 't2'] });
    expect(result).toEqual(data);
  });

  it('bulkPublish sends POST with template IDs', async () => {
    const api = mockApi;
    const data = { results: [{ id: 't1', success: true }] };
    api.post.mockResolvedValueOnce(mockResponse(data));

    const result = await templateService.bulkPublish(['t1']);
    expect(api.post).toHaveBeenCalledWith('/api/v1/templates/bulk/publish', { template_ids: ['t1'] });
    expect(result).toEqual(data);
  });

  it('bulkUnpublish sends POST with template IDs', async () => {
    const api = mockApi;
    const data = { results: [{ id: 't1', success: true }] };
    api.post.mockResolvedValueOnce(mockResponse(data));

    const result = await templateService.bulkUnpublish(['t1']);
    expect(api.post).toHaveBeenCalledWith('/api/v1/templates/bulk/unpublish', { template_ids: ['t1'] });
    expect(result).toEqual(data);
  });

  it('listVersions sends GET with template ID', async () => {
    const api = mockApi;
    const data = [{ id: 'v1', version: '1.0' }];
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await templateService.listVersions('t1');
    expect(api.get).toHaveBeenCalledWith('/api/v1/templates/t1/versions');
    expect(result).toEqual(data);
  });

  it('getVersion sends GET with template and version IDs', async () => {
    const api = mockApi;
    const data = { id: 'v1', version: '1.0' };
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await templateService.getVersion('t1', 'v1');
    expect(api.get).toHaveBeenCalledWith('/api/v1/templates/t1/versions/v1');
    expect(result).toEqual(data);
  });

  it('diffVersions sends GET with left and right version IDs', async () => {
    const api = mockApi;
    const data = { left: {}, right: {}, diffs: [] };
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await templateService.diffVersions('t1', 'v1', 'v2');
    expect(api.get).toHaveBeenCalledWith('/api/v1/templates/t1/versions/diff', { params: { left: 'v1', right: 'v2' } });
    expect(result).toEqual(data);
  });

  it('diffVersions compares with the working copy by default', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce(mockResponse({ left: {}, right: {}, chart_diffs: [] }));

    await templateService.diffVersions('t1', 'v1');
    expect(api.get).toHaveBeenCalledWith('/api/v1/templates/t1/versions/diff', {
      params: { left: 'v1', right: WORKING_COPY_VERSION_ID },
    });
    expect(WORKING_COPY_VERSION_ID).toBe('working');
  });
});

// ---------------------------------------------------------------------------
// definitionService — export/import/upgrade
// ---------------------------------------------------------------------------
describe('definitionService — export/import/upgrade', () => {
  it('exportDefinition sends GET and returns bundle', async () => {
    const api = mockApi;
    const bundle = { definition: { name: 'My Stack' }, charts: [] };
    api.get.mockResolvedValueOnce(mockResponse(bundle));

    const result = await definitionService.exportDefinition('d1');
    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-definitions/d1/export');
    expect(result).toEqual(bundle);
  });

  it('importDefinition sends POST with bundle', async () => {
    const api = mockApi;
    const bundle = { definition: { name: 'My Stack' }, charts: [] };
    const created = { id: 'd2', name: 'My Stack' };
    api.post.mockResolvedValueOnce(mockResponse(created));

    const result = await definitionService.importDefinition(bundle as never);
    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-definitions/import', bundle);
    expect(result).toEqual(created);
  });

  it('checkUpgrade sends GET to upgrade/check endpoint', async () => {
    const api = mockApi;
    const data = { has_upgrade: true, changes: ['new chart'] };
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await definitionService.checkUpgrade('d1');
    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-definitions/d1/check-upgrade');
    expect(result).toEqual(data);
  });

  it('applyUpgrade sends POST to upgrade/apply endpoint', async () => {
    const api = mockApi;
    const updated = { id: 'd1', name: 'Updated Stack' };
    api.post.mockResolvedValueOnce(mockResponse(updated));

    const result = await definitionService.applyUpgrade('d1');
    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-definitions/d1/upgrade');
    expect(result).toEqual(updated);
  });
});

// ---------------------------------------------------------------------------
// instanceService — bulk operations & compare & quota overrides
// ---------------------------------------------------------------------------
describe('instanceService — bulk & compare & quotas', () => {
  it('bulkDeploy sends POST with instance IDs', async () => {
    const api = mockApi;
    const data = { results: [{ instance_id: 'i1', success: true }] };
    api.post.mockResolvedValueOnce(mockResponse(data));

    const result = await instanceService.bulkDeploy(['i1', 'i2']);
    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-instances/bulk/deploy', { instance_ids: ['i1', 'i2'] });
    expect(result).toEqual(data);
  });

  it('bulkStop sends POST with instance IDs', async () => {
    const api = mockApi;
    const data = { results: [{ instance_id: 'i1', success: true }] };
    api.post.mockResolvedValueOnce(mockResponse(data));

    const result = await instanceService.bulkStop(['i1']);
    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-instances/bulk/stop', { instance_ids: ['i1'] });
    expect(result).toEqual(data);
  });

  it('bulkClean sends POST with instance IDs', async () => {
    const api = mockApi;
    const data = { results: [{ instance_id: 'i1', success: true }] };
    api.post.mockResolvedValueOnce(mockResponse(data));

    const result = await instanceService.bulkClean(['i1']);
    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-instances/bulk/clean', { instance_ids: ['i1'] });
    expect(result).toEqual(data);
  });

  it('bulkDelete sends POST with instance IDs', async () => {
    const api = mockApi;
    const data = { results: [{ instance_id: 'i1', success: true }] };
    api.post.mockResolvedValueOnce(mockResponse(data));

    const result = await instanceService.bulkDelete(['i1']);
    expect(api.post).toHaveBeenCalledWith('/api/v1/stack-instances/bulk/delete', { instance_ids: ['i1'] });
    expect(result).toEqual(data);
  });

  it('compareInstances sends GET with left and right IDs', async () => {
    const api = mockApi;
    const data = { left: {}, right: {}, value_diffs: [] };
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await instanceService.compareInstances('i1', 'i2');
    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances/compare', { params: { left: 'i1', right: 'i2' } });
    expect(result).toEqual(data);
  });

  it('getEffectiveQuota sends GET and returns the effective quota', async () => {
    const api = mockApi;
    const data = { cluster_id: 'c1', effective: { cpu_limit: '2' }, cluster: null, override: null, sources: { cpu_limit: 'cluster' }, can_modify: false };
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await instanceService.getEffectiveQuota('i1');
    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances/i1/quota');
    expect(result).toEqual(data);
  });

  it('getQuotaOverride sends GET and returns override', async () => {
    const api = mockApi;
    const data = { id: 'qo1', cpu_request: '100m' };
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await instanceService.getQuotaOverride('i1');
    expect(api.get).toHaveBeenCalledWith('/api/v1/stack-instances/i1/quota-overrides');
    expect(result).toEqual(data);
  });

  it('getQuotaOverride returns null on 404', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce({ response: { status: 404 } });

    const result = await instanceService.getQuotaOverride('i1');
    expect(result).toBeNull();
  });

  it('setQuotaOverride sends PUT with override data', async () => {
    const api = mockApi;
    const overrideData = { cpu_request: '200m', memory_request: '256Mi' };
    const data = { id: 'qo1', ...overrideData };
    api.put.mockResolvedValueOnce(mockResponse(data));

    const result = await instanceService.setQuotaOverride('i1', overrideData as never);
    expect(api.put).toHaveBeenCalledWith('/api/v1/stack-instances/i1/quota-overrides', overrideData);
    expect(result).toEqual(data);
  });

  it('deleteQuotaOverride sends DELETE', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await instanceService.deleteQuotaOverride('i1');
    expect(api.delete).toHaveBeenCalledWith('/api/v1/stack-instances/i1/quota-overrides');
  });
});

// ---------------------------------------------------------------------------
// clusterService — quotas & utilization
// ---------------------------------------------------------------------------
describe('clusterService — quotas & utilization', () => {
  it('getQuotas sends GET with encoded cluster ID', async () => {
    const api = mockApi;
    const data = { cpu_limit: '4', memory_limit: '8Gi' };
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await clusterService.getQuotas('c1');
    expect(api.get).toHaveBeenCalledWith('/api/v1/clusters/c1/quotas');
    expect(result).toEqual(data);
  });

  it('getQuotas returns null on 404', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce({ response: { status: 404 } });

    const result = await clusterService.getQuotas('c1');
    expect(result).toBeNull();
  });

  it('updateQuotas sends PUT with quota config', async () => {
    const api = mockApi;
    const config = { cpu_limit: '8', memory_limit: '16Gi' };
    const data = { id: 'q1', ...config };
    api.put.mockResolvedValueOnce(mockResponse(data));

    const result = await clusterService.updateQuotas('c1', config as never);
    expect(api.put).toHaveBeenCalledWith('/api/v1/clusters/c1/quotas', config);
    expect(result).toEqual(data);
  });

  it('deleteQuotas sends DELETE with encoded cluster ID', async () => {
    const api = mockApi;
    api.delete.mockResolvedValueOnce(mockResponse(undefined));

    await clusterService.deleteQuotas('c1');
    expect(api.delete).toHaveBeenCalledWith('/api/v1/clusters/c1/quotas');
  });

  it('getUtilization sends GET with encoded cluster ID', async () => {
    const api = mockApi;
    const data = { namespaces: [{ name: 'ns1', cpu_usage: '100m' }] };
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await clusterService.getUtilization('c1');
    expect(api.get).toHaveBeenCalledWith('/api/v1/clusters/c1/utilization');
    expect(result).toEqual(data);
  });
});

// ---------------------------------------------------------------------------
// auditService.export
// ---------------------------------------------------------------------------
describe('auditService — export', () => {
  it('export sends GET with format and filter params as blob', async () => {
    const api = mockApi;
    const blob = new Blob(['data']);
    api.get.mockResolvedValueOnce({
      ...mockResponse(blob),
      headers: { 'content-disposition': 'filename=audit-logs.csv' },
    });

    // Mock DOM APIs for download
    const mockLink = { href: '', setAttribute: vi.fn(), click: vi.fn(), remove: vi.fn() };
    vi.spyOn(document, 'createElement').mockReturnValue(mockLink as unknown as HTMLElement);
    vi.spyOn(document.body, 'appendChild').mockReturnValue(document.body);
    const mockCreateObjectURL = vi.fn().mockReturnValue('blob:url');
    const mockRevokeObjectURL = vi.fn();
    globalThis.URL.createObjectURL = mockCreateObjectURL;
    globalThis.URL.revokeObjectURL = mockRevokeObjectURL;

    await auditService.export({ user_id: 'u1', action: 'create' }, 'csv');

    expect(api.get).toHaveBeenCalledWith('/api/v1/audit-logs/export', {
      params: expect.any(URLSearchParams),
      responseType: 'blob',
    });
    expect(mockLink.setAttribute).toHaveBeenCalledWith('download', 'audit-logs.csv');
    expect(mockLink.click).toHaveBeenCalled();
    expect(mockRevokeObjectURL).toHaveBeenCalledWith('blob:url');
  });

  it('export sends the entity type and entity ID filters', async () => {
    const api = mockApi;
    api.get.mockResolvedValueOnce({ ...mockResponse(new Blob(['data'])), headers: {} });
    const mockLink = { href: '', setAttribute: vi.fn(), click: vi.fn(), remove: vi.fn() };
    vi.spyOn(document, 'createElement').mockReturnValue(mockLink as unknown as HTMLElement);
    vi.spyOn(document.body, 'appendChild').mockReturnValue(document.body);
    globalThis.URL.createObjectURL = vi.fn().mockReturnValue('blob:url');
    globalThis.URL.revokeObjectURL = vi.fn();

    await auditService.export({ entity_type: 'stack_instance', entity_id: 'inst-1', action: 'deploy' }, 'json');

    const params = api.get.mock.calls[api.get.mock.calls.length - 1][1].params as URLSearchParams;
    expect(params.get('entity_type')).toBe('stack_instance');
    expect(params.get('entity_id')).toBe('inst-1');
    expect(params.get('action')).toBe('deploy');
    expect(params.get('format')).toBe('json');
  });
});

// ---------------------------------------------------------------------------
// notificationService
// ---------------------------------------------------------------------------
describe('notificationService', () => {
  it('list sends GET with params', async () => {
    const api = mockApi;
    const data = { notifications: [], total: 0, unread_count: 0 };
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await notificationService.list(true, 10, 0);
    expect(api.get).toHaveBeenCalledWith('/api/v1/notifications', {
      params: { unread_only: true, limit: 10, offset: 0 },
    });
    expect(result).toEqual(data);
  });

  it('list returns total_capped of a capped count (#654)', async () => {
    const api = mockApi;
    const data = { notifications: [], total: 1000, total_capped: true, unread_count: 7 };
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await notificationService.list(false, 25, 0);
    expect(result.total).toBe(1000);
    expect(result.total_capped).toBe(true);
    expect(result.unread_count).toBe(7);
  });

  it('list sends GET without optional params', async () => {
    const api = mockApi;
    const data = { notifications: [], total: 0, unread_count: 0 };
    api.get.mockResolvedValueOnce(mockResponse(data));

    await notificationService.list();
    expect(api.get).toHaveBeenCalledWith('/api/v1/notifications', { params: {} });
  });

  it('list throws on error', async () => {
    const api = mockApi;
    api.get.mockRejectedValueOnce(new Error('Network'));

    await expect(notificationService.list()).rejects.toThrow('Network');
  });

  it('countUnread sends GET to /api/v1/notifications/count', async () => {
    const api = mockApi;
    const data = { unread_count: 5 };
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await notificationService.countUnread();
    expect(api.get).toHaveBeenCalledWith('/api/v1/notifications/count');
    expect(result).toEqual(data);
  });

  it('markAsRead sends POST to notification read endpoint', async () => {
    const api = mockApi;
    const data = { id: 'n1', is_read: true };
    api.post.mockResolvedValueOnce(mockResponse(data));

    const result = await notificationService.markAsRead('n1');
    expect(api.post).toHaveBeenCalledWith('/api/v1/notifications/n1/read');
    expect(result).toEqual(data);
  });

  it('markAllAsRead sends POST to read-all endpoint', async () => {
    const api = mockApi;
    api.post.mockResolvedValueOnce(mockResponse(undefined));

    await notificationService.markAllAsRead();
    expect(api.post).toHaveBeenCalledWith('/api/v1/notifications/read-all');
  });

  it('getPreferences sends GET to preferences endpoint', async () => {
    const api = mockApi;
    const data = [{ event_type: 'deploy', enabled: true }];
    api.get.mockResolvedValueOnce(mockResponse(data));

    const result = await notificationService.getPreferences();
    expect(api.get).toHaveBeenCalledWith('/api/v1/notifications/preferences');
    expect(result).toEqual(data);
  });

  it('updatePreferences sends PUT with preferences array', async () => {
    const api = mockApi;
    const prefs = [{ event_type: 'deploy', enabled: false }];
    api.put.mockResolvedValueOnce(mockResponse(undefined));

    await notificationService.updatePreferences(prefs);
    expect(api.put).toHaveBeenCalledWith('/api/v1/notifications/preferences', prefs);
  });

  it('updatePreferences throws on error', async () => {
    const api = mockApi;
    api.put.mockRejectedValueOnce(new Error('Forbidden'));

    await expect(notificationService.updatePreferences([])).rejects.toThrow('Forbidden');
  });
});

// ---------------------------------------------------------------------------
// Error-path tests for all service methods not covered above
// ---------------------------------------------------------------------------

describe('templateService — error paths', () => {
  it('get throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Not Found'));
    await expect(templateService.get('t1')).rejects.toThrow('Not Found');
  });

  it('create throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Validation'));
    await expect(templateService.create({ name: 'x' })).rejects.toThrow('Validation');
  });

  it('update throws on error', async () => {
    mockApi.put.mockRejectedValueOnce(new Error('Conflict'));
    await expect(templateService.update('t1', { name: 'x' })).rejects.toThrow('Conflict');
  });

  it('delete throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(templateService.delete('t1')).rejects.toThrow('Forbidden');
  });

  it('publish throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Bad Request'));
    await expect(templateService.publish('t1')).rejects.toThrow('Bad Request');
  });

  it('unpublish throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Bad Request'));
    await expect(templateService.unpublish('t1')).rejects.toThrow('Bad Request');
  });

  it('instantiate throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Server Error'));
    await expect(templateService.instantiate('t1', { name: 'x', owner: 'u1' } as never)).rejects.toThrow('Server Error');
  });

  it('clone throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Not Found'));
    await expect(templateService.clone('t1')).rejects.toThrow('Not Found');
  });

  it('addChart throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Validation'));
    await expect(templateService.addChart('t1', { chart_name: 'x' } as never)).rejects.toThrow('Validation');
  });

  it('updateChart throws on error', async () => {
    mockApi.put.mockRejectedValueOnce(new Error('Conflict'));
    await expect(templateService.updateChart('t1', 'c1', {} as never)).rejects.toThrow('Conflict');
  });

  it('deleteChart throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(templateService.deleteChart('t1', 'c1')).rejects.toThrow('Forbidden');
  });

  it('quickDeploy throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Deploy failed'));
    await expect(templateService.quickDeploy('t1', {} as never)).rejects.toThrow('Deploy failed');
  });

  it('bulkDelete throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(templateService.bulkDelete(['t1'])).rejects.toThrow('Forbidden');
  });

  it('bulkPublish throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(templateService.bulkPublish(['t1'])).rejects.toThrow('Forbidden');
  });

  it('bulkUnpublish throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(templateService.bulkUnpublish(['t1'])).rejects.toThrow('Forbidden');
  });

  it('listVersions throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Not Found'));
    await expect(templateService.listVersions('t1')).rejects.toThrow('Not Found');
  });

  it('getVersion throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Not Found'));
    await expect(templateService.getVersion('t1', 'v1')).rejects.toThrow('Not Found');
  });

  it('diffVersions throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Bad Request'));
    await expect(templateService.diffVersions('t1', 'v1', 'v2')).rejects.toThrow('Bad Request');
  });
});

describe('definitionService — error paths', () => {
  it('get throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Not Found'));
    await expect(definitionService.get('d1')).rejects.toThrow('Not Found');
  });

  it('create throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Validation'));
    await expect(definitionService.create({ name: 'x' })).rejects.toThrow('Validation');
  });

  it('update throws on error', async () => {
    mockApi.put.mockRejectedValueOnce(new Error('Conflict'));
    await expect(definitionService.update('d1', { name: 'x' })).rejects.toThrow('Conflict');
  });

  it('delete throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(definitionService.delete('d1')).rejects.toThrow('Forbidden');
  });

  it('addChart throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Validation'));
    await expect(definitionService.addChart('d1', { chart_name: 'x' } as never)).rejects.toThrow('Validation');
  });

  it('updateChart throws on error', async () => {
    mockApi.put.mockRejectedValueOnce(new Error('Conflict'));
    await expect(definitionService.updateChart('d1', 'c1', {} as never)).rejects.toThrow('Conflict');
  });

  it('deleteChart throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(definitionService.deleteChart('d1', 'c1')).rejects.toThrow('Forbidden');
  });

  it('exportDefinition throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Not Found'));
    await expect(definitionService.exportDefinition('d1')).rejects.toThrow('Not Found');
  });

  it('importDefinition throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Validation'));
    await expect(definitionService.importDefinition({} as never)).rejects.toThrow('Validation');
  });

  it('checkUpgrade throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Not Found'));
    await expect(definitionService.checkUpgrade('d1')).rejects.toThrow('Not Found');
  });

  it('applyUpgrade throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Conflict'));
    await expect(definitionService.applyUpgrade('d1')).rejects.toThrow('Conflict');
  });
});

describe('instanceService — error paths', () => {
  it('listActionRuns throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Bad cursor'));
    await expect(instanceService.listActionRuns('i1', { cursor: 'x' })).rejects.toThrow('Bad cursor');
  });

  it('get throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Not Found'));
    await expect(instanceService.get('i1')).rejects.toThrow('Not Found');
  });

  it('create throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Validation'));
    await expect(instanceService.create({ name: 'x' })).rejects.toThrow('Validation');
  });

  it('update throws on error', async () => {
    mockApi.put.mockRejectedValueOnce(new Error('Conflict'));
    await expect(instanceService.update('i1', { name: 'x' })).rejects.toThrow('Conflict');
  });

  it('delete throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(instanceService.delete('i1')).rejects.toThrow('Forbidden');
  });

  it('clone throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Not Found'));
    await expect(instanceService.clone('i1', { name: 'x' })).rejects.toThrow('Not Found');
  });

  it('getOverrides throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Server Error'));
    await expect(instanceService.getOverrides('i1')).rejects.toThrow('Server Error');
  });

  it('setOverride throws on error', async () => {
    mockApi.put.mockRejectedValueOnce(new Error('Validation'));
    await expect(instanceService.setOverride('i1', 'c1', { values: 'x' })).rejects.toThrow('Validation');
  });

  it('exportValues throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Not Found'));
    await expect(instanceService.exportValues('i1')).rejects.toThrow('Not Found');
  });

  it('exportChartValues throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Not Found'));
    await expect(instanceService.exportChartValues('i1', 'c1')).rejects.toThrow('Not Found');
  });

  it('deleteOverride throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(instanceService.deleteOverride('i1', 'c1')).rejects.toThrow('Forbidden');
  });

  it('deploy throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Deploy failed'));
    await expect(instanceService.deploy('i1')).rejects.toThrow('Deploy failed');
  });

  it('stop throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Stop failed'));
    await expect(instanceService.stop('i1')).rejects.toThrow('Stop failed');
  });

  it('clean throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Clean failed'));
    await expect(instanceService.clean('i1')).rejects.toThrow('Clean failed');
  });

  it('getDeployLogPage throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Not Found'));
    await expect(instanceService.getDeployLogPage('i1')).rejects.toThrow('Not Found');
  });

  it('getDeployLogEntry throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Not Found'));
    await expect(instanceService.getDeployLogEntry('i1', 'l1')).rejects.toThrow('Not Found');
  });

  it('getStatus throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Unavailable'));
    await expect(instanceService.getStatus('i1')).rejects.toThrow('Unavailable');
  });

  it('getPods throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Pod fetch failed'));
    await expect(instanceService.getPods('i1')).rejects.toThrow('Pod fetch failed');
  });

  it('extend throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Bad Request'));
    await expect(instanceService.extend('i1', 60)).rejects.toThrow('Bad Request');
  });

  it('bulkDeploy throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(instanceService.bulkDeploy(['i1'])).rejects.toThrow('Forbidden');
  });

  it('bulkStop throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(instanceService.bulkStop(['i1'])).rejects.toThrow('Forbidden');
  });

  it('bulkClean throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(instanceService.bulkClean(['i1'])).rejects.toThrow('Forbidden');
  });

  it('bulkDelete throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(instanceService.bulkDelete(['i1'])).rejects.toThrow('Forbidden');
  });

  it('compareInstances throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Bad Request'));
    await expect(instanceService.compareInstances('i1', 'i2')).rejects.toThrow('Bad Request');
  });

  it('getQuotaOverride throws on non-404 error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Server Error'));
    await expect(instanceService.getQuotaOverride('i1')).rejects.toThrow('Server Error');
  });

  it('setQuotaOverride throws on error', async () => {
    mockApi.put.mockRejectedValueOnce(new Error('Validation'));
    await expect(instanceService.setQuotaOverride('i1', {} as never)).rejects.toThrow('Validation');
  });

  it('deleteQuotaOverride throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Not Found'));
    await expect(instanceService.deleteQuotaOverride('i1')).rejects.toThrow('Not Found');
  });
});

describe('clusterService — error paths', () => {
  it('get throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Not Found'));
    await expect(clusterService.get('c1')).rejects.toThrow('Not Found');
  });

  it('create throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Validation'));
    await expect(clusterService.create({} as never)).rejects.toThrow('Validation');
  });

  it('update throws on error', async () => {
    mockApi.put.mockRejectedValueOnce(new Error('Conflict'));
    await expect(clusterService.update('c1', {} as never)).rejects.toThrow('Conflict');
  });

  it('delete throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(clusterService.delete('c1')).rejects.toThrow('Forbidden');
  });

  it('testConnection throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Connection refused'));
    await expect(clusterService.testConnection('c1')).rejects.toThrow('Connection refused');
  });

  it('setDefault throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Not Found'));
    await expect(clusterService.setDefault('c1')).rejects.toThrow('Not Found');
  });

  it('getHealthSummary throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Unavailable'));
    await expect(clusterService.getHealthSummary('c1')).rejects.toThrow('Unavailable');
  });

  it('getNodes throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Unavailable'));
    await expect(clusterService.getNodes('c1')).rejects.toThrow('Unavailable');
  });

  it('getNamespaces throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Unavailable'));
    await expect(clusterService.getNamespaces('c1')).rejects.toThrow('Unavailable');
  });

  it('getQuotas throws on non-404 error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Server Error'));
    await expect(clusterService.getQuotas('c1')).rejects.toThrow('Server Error');
  });

  it('updateQuotas throws on error', async () => {
    mockApi.put.mockRejectedValueOnce(new Error('Validation'));
    await expect(clusterService.updateQuotas('c1', {} as never)).rejects.toThrow('Validation');
  });

  it('deleteQuotas throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(clusterService.deleteQuotas('c1')).rejects.toThrow('Forbidden');
  });

  it('getUtilization throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Unavailable'));
    await expect(clusterService.getUtilization('c1')).rejects.toThrow('Unavailable');
  });
});

describe('gitService — error paths', () => {
  it('validateBranch throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Server Error'));
    await expect(gitService.validateBranch('repo', 'main')).rejects.toThrow('Server Error');
  });

  it('providers throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Server Error'));
    await expect(gitService.providers()).rejects.toThrow('Server Error');
  });
});

describe('userService — error paths', () => {
  it('list throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(userService.list()).rejects.toThrow('Forbidden');
  });

  it('create throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Conflict'));
    await expect(userService.create({ username: 'x', password: 'y' } as never)).rejects.toThrow('Conflict');
  });

  it('delete throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Not Found'));
    await expect(userService.delete('u1')).rejects.toThrow('Not Found');
  });
});

describe('apiKeyService — error paths', () => {
  it('list throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(apiKeyService.list('u1')).rejects.toThrow('Forbidden');
  });

  it('create throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Validation'));
    await expect(apiKeyService.create('u1', { name: 'k' } as never)).rejects.toThrow('Validation');
  });

  it('delete throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Not Found'));
    await expect(apiKeyService.delete('u1', 'k1')).rejects.toThrow('Not Found');
  });
});

describe('adminService — error paths', () => {
  it('deleteOrphanedNamespace throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Server Error'));
    await expect(adminService.deleteOrphanedNamespace('ns1')).rejects.toThrow('Server Error');
  });
});

describe('favoriteService — error paths', () => {
  it('list throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Server Error'));
    await expect(favoriteService.list()).rejects.toThrow('Server Error');
  });

  it('add throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Conflict'));
    await expect(favoriteService.add('template', 't1')).rejects.toThrow('Conflict');
  });

  it('remove throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Not Found'));
    await expect(favoriteService.remove('template', 't1')).rejects.toThrow('Not Found');
  });

  it('check throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Server Error'));
    await expect(favoriteService.check('template', 't1')).rejects.toThrow('Server Error');
  });
});

describe('branchOverrideService — error paths', () => {
  it('list throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Not Found'));
    await expect(branchOverrideService.list('i1')).rejects.toThrow('Not Found');
  });

  it('set throws on error', async () => {
    mockApi.put.mockRejectedValueOnce(new Error('Validation'));
    await expect(branchOverrideService.set('i1', 'c1', 'main')).rejects.toThrow('Validation');
  });

  it('delete throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Not Found'));
    await expect(branchOverrideService.delete('i1', 'c1')).rejects.toThrow('Not Found');
  });
});

describe('analyticsService — error paths', () => {
  it('getTemplateStats throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Server Error'));
    await expect(analyticsService.getTemplateStats()).rejects.toThrow('Server Error');
  });

  it('getUserStats throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(analyticsService.getUserStats()).rejects.toThrow('Forbidden');
  });
});

describe('sharedValuesService — error paths', () => {
  it('list throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Not Found'));
    await expect(sharedValuesService.list('c1')).rejects.toThrow('Not Found');
  });

  it('create throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Validation'));
    await expect(sharedValuesService.create('c1', { name: 'x' })).rejects.toThrow('Validation');
  });

  it('update throws on error', async () => {
    mockApi.put.mockRejectedValueOnce(new Error('Conflict'));
    await expect(sharedValuesService.update('c1', 'sv1', { values: 'x' })).rejects.toThrow('Conflict');
  });

  it('delete throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Not Found'));
    await expect(sharedValuesService.delete('c1', 'sv1')).rejects.toThrow('Not Found');
  });
});

describe('cleanupPolicyService — error paths', () => {
  it('create throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Validation'));
    await expect(cleanupPolicyService.create({ name: 'x' })).rejects.toThrow('Validation');
  });

  it('update throws on error', async () => {
    mockApi.put.mockRejectedValueOnce(new Error('Conflict'));
    await expect(cleanupPolicyService.update('cp1', { name: 'x' })).rejects.toThrow('Conflict');
  });

  it('delete throws on error', async () => {
    mockApi.delete.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(cleanupPolicyService.delete('cp1')).rejects.toThrow('Forbidden');
  });

  it('run throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Server Error'));
    await expect(cleanupPolicyService.run('cp1', true)).rejects.toThrow('Server Error');
  });
});

describe('oidcService — error paths', () => {
  it('getAuthorizeUrl throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Server Error'));
    await expect(oidcService.getAuthorizeUrl('/dash')).rejects.toThrow('Server Error');
  });
});

describe('notificationService — error paths', () => {
  it('countUnread throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Server Error'));
    await expect(notificationService.countUnread()).rejects.toThrow('Server Error');
  });

  it('markAsRead throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Not Found'));
    await expect(notificationService.markAsRead('n1')).rejects.toThrow('Not Found');
  });

  it('markAllAsRead throws on error', async () => {
    mockApi.post.mockRejectedValueOnce(new Error('Server Error'));
    await expect(notificationService.markAllAsRead()).rejects.toThrow('Server Error');
  });

  it('getPreferences throws on error', async () => {
    mockApi.get.mockRejectedValueOnce(new Error('Server Error'));
    await expect(notificationService.getPreferences()).rejects.toThrow('Server Error');
  });
});
