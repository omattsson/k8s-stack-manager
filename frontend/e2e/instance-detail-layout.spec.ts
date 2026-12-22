import { test, expect, APIRequestContext, Page } from '@playwright/test';
import {
  API_BASE,
  apiAddChart,
  apiCreateDefinition,
  apiCreateInstance,
  apiLogin,
  ensureDefaultCluster,
  loginAsAdmin,
  uniqueName,
} from './helpers';

/**
 * Instance page layout (#718, #755): for a running or partial instance the
 * cards run Access URLs, Settings, Cluster Resources (one pod card per chart
 * would otherwise push the URLs down). Without a cluster no deploy
 * succeeds, so the instance status and the namespace status are mocked.
 */

let api: APIRequestContext;
let adminToken: string;
let definitionId: string;
let definitionName: string;
const createdInstances: string[] = [];

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

const namespaceStatus = {
  namespace: 'e2e-layout',
  status: 'healthy',
  charts: [{ chart_name: 'e2e-layout-chart', release_name: 'e2e-layout-chart', status: 'healthy', deployments: [], services: [] }],
  ingresses: [{ name: 'web', host: 'web.e2e.example.com', path: '/', tls: true, url: 'https://web.e2e.example.com/' }],
  last_checked: '2026-10-19T10:00:00Z',
};

async function mockRunningInstance(page: Page, id: string, status: string) {
  await page.route(new RegExp(`/api/v1/stack-instances/${id}(\\?.*)?$`), async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const res = await route.fetch();
    if (!res.ok()) return route.fulfill({ response: res });
    return route.fulfill({ response: res, json: { ...(await res.json()), status } });
  });
  // A RegExp, not a glob: the page asks for /pods?exec_hints=true.
  await page.route(new RegExp(`/api/v1/stack-instances/${id}/pods(\\?.*)?$`), (route) =>
    route.fulfill({ json: namespaceStatus }));
}

test.describe('Instance detail layout', () => {
  test.beforeAll(async ({ playwright }) => {
    api = await playwright.request.newContext();
    adminToken = await apiLogin(api);
    await ensureDefaultCluster(api, adminToken);
    definitionName = uniqueName('e2e-layout-def');
    definitionId = await apiCreateDefinition(api, adminToken, definitionName);
    await apiAddChart(api, adminToken, definitionId, { chart_name: 'e2e-layout-chart' });
    await apiAddChart(api, adminToken, definitionId, { chart_name: 'e2e-layout-chart-2' });
  });

  // The page can still refetch through a mocked route when a test ends.
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test.afterAll(async () => {
    if (!api) return;
    for (const id of createdInstances) {
      await api.delete(`${API_BASE}/api/v1/stack-instances/${id}`, { headers: auth(adminToken) });
    }
    if (definitionId) await api.delete(`${API_BASE}/api/v1/stack-definitions/${definitionId}`, { headers: auth(adminToken) });
    await api.dispose();
  });

  test('the header has a breadcrumb, the cluster and a link to the definition (#755)', async ({ page }) => {
    const name = uniqueName('e2e-layout');
    const id = await apiCreateInstance(api, adminToken, definitionId, name);
    createdInstances.push(id);
    await loginAsAdmin(page);
    await page.goto(`/stack-instances/${id}`);

    const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
    await expect(crumbs.getByRole('link', { name: 'Stacks' })).toHaveAttribute('href', '/', { timeout: 10_000 });
    await expect(crumbs.getByText(name)).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('link', { name: definitionName })).toHaveAttribute('href', `/stack-definitions/${definitionId}/edit`);
    // With E2E_KUBECONFIG, make test-e2e registers its own default cluster: read its name.
    const clustersRes = await api.get(`${API_BASE}/api/v1/clusters`, { headers: auth(adminToken) });
    expect(clustersRes.ok(), `Failed to list clusters: ${clustersRes.status()}`).toBe(true);
    const clusters: { name: string; is_default: boolean }[] = await clustersRes.json();
    const defaultCluster = clusters.find((c) => c.is_default)?.name;
    expect(defaultCluster, 'no default cluster').toBeTruthy();
    await expect(page.getByRole('main').getByText(`Cluster ${defaultCluster}`)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Back to Dashboard' })).toHaveCount(0);
  });

  for (const status of ['running', 'partial']) {
    test(`Access URLs, Settings and Cluster Resources come in order for a ${status} instance`, async ({ page }) => {
      const id = await apiCreateInstance(api, adminToken, definitionId, uniqueName('e2e-layout'));
      createdInstances.push(id);
      await loginAsAdmin(page);
      await mockRunningInstance(page, id, status);
      await page.goto(`/stack-instances/${id}`);

      await expect(page.getByRole('main').getByRole('heading', { name: /^(Access URLs|Settings|Cluster Resources)$/ }))
        .toHaveText(['Access URLs', 'Settings', 'Cluster Resources'], { timeout: 10_000 });
    });
  }

  for (const [status, shown] of [['running', false], ['deploying', true]] as const) {
    test(`the lifecycle stepper is ${shown ? 'shown' : 'hidden'} for a ${status} instance (#755)`, async ({ page }) => {
      const id = await apiCreateInstance(api, adminToken, definitionId, uniqueName('e2e-layout'));
      createdInstances.push(id);
      await loginAsAdmin(page);
      await mockRunningInstance(page, id, status);
      await page.goto(`/stack-instances/${id}`);

      await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible({ timeout: 10_000 });
      await expect(page.getByRole('heading', { name: 'Status Lifecycle' })).toHaveCount(shown ? 1 : 0);
    });
  }

  test('the chart tab is kept in the URL (#755)', async ({ page }) => {
    const id = await apiCreateInstance(api, adminToken, definitionId, uniqueName('e2e-layout'));
    createdInstances.push(id);
    await loginAsAdmin(page);
    await page.goto(`/stack-instances/${id}?chart=e2e-layout-chart-2`);

    const second = page.getByRole('tab', { name: 'e2e-layout-chart-2' });
    await expect(second).toHaveAttribute('aria-selected', 'true', { timeout: 10_000 });
    await page.getByRole('tab', { name: 'e2e-layout-chart', exact: true }).click();
    await expect(page).toHaveURL(/[?&]chart=e2e-layout-chart(&|$)/);
    await page.reload();
    await expect(page.getByRole('tab', { name: 'e2e-layout-chart', exact: true })).toHaveAttribute('aria-selected', 'true', { timeout: 10_000 });
  });

  test('the deploy preview shows its column titles in full and fills the height at 1440x900 (#755)', async ({ page }) => {
    const id = await apiCreateInstance(api, adminToken, definitionId, uniqueName('e2e-layout'));
    createdInstances.push(id);
    await page.setViewportSize({ width: 1440, height: 900 });
    await loginAsAdmin(page);
    await page.route(new RegExp(`/api/v1/stack-instances/${id}/deploy-preview$`), (route) => route.fulfill({ json: {
      instance_id: id,
      instance_name: 'preview',
      charts: [{
        chart_name: 'e2e-layout-chart',
        previous_values: 'replicaCount: 1\nimage: app:1\n',
        pending_values: 'replicaCount: 2\nimage: app:1\n',
        has_changes: true,
      }],
    } }));
    await page.goto(`/stack-instances/${id}`);
    await page.getByRole('button', { name: 'Deploy', exact: true }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Previous Values')).toBeVisible({ timeout: 10_000 });
    await expect(dialog.getByText('Pending Values')).toBeVisible();
    const titles = dialog.locator('[class*="title-block"]');
    await expect(titles).toHaveCount(2);
    for (const title of await titles.all()) {
      expect(await title.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
    }
    // The diff fills the dialog, even for a short diff: at least 60 % of the 900 px screen.
    const panel = await dialog.getByRole('tabpanel').boundingBox();
    expect(panel?.height ?? 0).toBeGreaterThanOrEqual(540);
  });

  test('an error instance shows Cluster Resources but no Access URLs', async ({ page }) => {
    const id = await apiCreateInstance(api, adminToken, definitionId, uniqueName('e2e-layout'));
    createdInstances.push(id);
    await loginAsAdmin(page);
    await mockRunningInstance(page, id, 'error');
    await page.goto(`/stack-instances/${id}`);

    await expect(page.getByText('Cluster Resources', { exact: true })).toBeVisible({ timeout: 10_000 });
    // Proves the mocked namespace status was applied (only a loaded status renders this).
    await expect(page.getByText('Cluster Status:', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Access URLs', { exact: true })).toHaveCount(0);
  });

  test('the save bar shows on an edit, Discard hides it, and Save and deploy opens the preview (#755)', async ({ page }) => {
    const id = await apiCreateInstance(api, adminToken, definitionId, uniqueName('e2e-layout'));
    createdInstances.push(id);
    await loginAsAdmin(page);
    await page.goto(`/stack-instances/${id}`);

    const branch = page.getByRole('combobox', { name: /^Branch/ }).first();
    const bar = page.getByRole('region', { name: 'Page actions' });
    await expect(branch).toHaveValue('main', { timeout: 10_000 });
    await expect(bar).toHaveCount(0);

    await branch.fill('e2e-bar-branch');
    await page.keyboard.press('Enter');
    await expect(bar).toContainText('Unsaved changes: branch');
    await expect(page.getByText('Edited', { exact: true })).toHaveCount(1);

    await bar.getByRole('button', { name: 'Discard' }).click();
    await expect(bar).toHaveCount(0);
    await expect(page.getByText('Edited', { exact: true })).toHaveCount(0);
    await expect(branch).toHaveValue('main');

    await branch.fill('e2e-bar-branch');
    await page.keyboard.press('Enter');
    await bar.getByRole('button', { name: 'Save and deploy' }).click();
    await expect(page.getByRole('dialog', { name: /^First deploy/ })).toBeVisible({ timeout: 10_000 });
    await expect(bar).toHaveCount(0);
    const saved = await api.get(`${API_BASE}/api/v1/stack-instances/${id}`, { headers: auth(adminToken) });
    expect((await saved.json()).branch).toBe('e2e-bar-branch');
  });
});
