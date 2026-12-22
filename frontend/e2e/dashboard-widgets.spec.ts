import { test, expect } from '@playwright/test';
import {
  mockListAPI,
  loginAsDevops,
  loginAsAdmin,
  loginAsUser,
  uniqueName,
  API_BASE,
  ADMIN_PASSWORD,
  ensureDefaultCluster,
  deleteCluster,
} from './helpers';

async function apiLogin(request: import('@playwright/test').APIRequestContext): Promise<string> {
  let res;
  for (let attempt = 0; attempt < 5; attempt++) {
    res = await request.post(`${API_BASE}/api/v1/auth/login`, {
      data: { username: 'admin', password: ADMIN_PASSWORD },
    });
    if (res.status() !== 429) break;
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
  expect(res!.ok(), `apiLogin failed with status ${res!.status()}`).toBe(true);
  return (await res!.json()).token;
}

async function apiCreateDefinition(
  request: import('@playwright/test').APIRequestContext,
  token: string,
  name: string,
): Promise<string> {
  const res = await request.post(`${API_BASE}/api/v1/stack-definitions`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { name, description: 'e2e dashboard widget test', default_branch: 'main' },
  });
  expect(res.ok(), `apiCreateDefinition failed: ${res.status()}`).toBe(true);
  return (await res.json()).id;
}

async function apiCreateInstance(
  request: import('@playwright/test').APIRequestContext,
  token: string,
  definitionId: string,
  name: string,
  ttlMinutes?: number,
): Promise<string> {
  const data: Record<string, unknown> = {
    stack_definition_id: definitionId,
    name,
    branch: 'main',
  };
  if (ttlMinutes != null) data.ttl_minutes = ttlMinutes;
  const res = await request.post(`${API_BASE}/api/v1/stack-instances`, {
    headers: { Authorization: `Bearer ${token}` },
    data,
  });
  const body = await res.json();
  expect(res.ok(), `apiCreateInstance failed: ${res.status()} ${JSON.stringify(body)}`).toBe(true);
  return body.id;
}

async function apiDeleteInstance(
  request: import('@playwright/test').APIRequestContext,
  token: string,
  instanceId: string,
): Promise<void> {
  await request.delete(`${API_BASE}/api/v1/stack-instances/${instanceId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

async function apiDeleteDefinition(
  request: import('@playwright/test').APIRequestContext,
  token: string,
  defId: string,
): Promise<void> {
  await request.delete(`${API_BASE}/api/v1/stack-definitions/${defId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

type Page = import('@playwright/test').Page;

const PILLS = {
  failing: /^\d+ failing/,
  expiring: /^\d+ expiring within 1 h/,
  clusters: /^\d+ clusters? down/,
  deployments: /^\d+ recent deploys?/,
};

function pill(page: Page, name: RegExp) {
  return page.getByRole('button', { name });
}

/** Opens the panel of a summary pill (#754) and returns it. Opens it again after a reload. */
async function openPanel(page: Page, name: RegExp, region: string) {
  const panel = page.getByRole('region', { name: region });
  if (!(await panel.isVisible())) {
    // Fail fast when the pill is absent, so a toPass loop reloads instead of waiting out its deadline.
    await expect(pill(page, name)).toBeVisible({ timeout: 5_000 });
    await pill(page, name).click();
  }
  await expect(panel).toBeVisible();
  return panel;
}

// Use test.describe.configure to run all describes in this file serially
// to avoid hammering the login endpoint with parallel beforeAll calls.
test.describe.configure({ mode: 'serial' });

// ---------------------------------------------------------------------------
// Dashboard widget structure tests
// ---------------------------------------------------------------------------
test.describe('Dashboard Widgets - Structure', () => {
  let clusterId: string | null;

  test.beforeAll(async ({ request }) => {
    const token = await apiLogin(request);
    clusterId = await ensureDefaultCluster(request, token);
  });

  test.afterAll(async ({ request }) => {
    const token = await apiLogin(request);
    await deleteCluster(request, token, clusterId);
  });

  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
  });

  test('the cluster and deploy pills render on the dashboard', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Stacks', exact: true })).toBeVisible({
      timeout: 10_000,
    });
    await expect(pill(page, PILLS.clusters)).toBeVisible({ timeout: 10_000 });
    await expect(pill(page, PILLS.deployments)).toBeVisible();
  });

  test('a pill opens its panel and closes it again', async ({ page }) => {
    await page.goto('/');
    const clusters = pill(page, PILLS.clusters);
    await expect(clusters).toHaveAttribute('aria-expanded', 'false', { timeout: 10_000 });
    await clusters.click();
    await expect(clusters).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('region', { name: 'Cluster Health' })).toBeVisible();
    await pill(page, PILLS.deployments).click();
    await expect(page.getByRole('region', { name: 'Cluster Health' })).toBeHidden();
    await expect(page.getByRole('region', { name: 'Recent Deployments' })).toBeVisible();
    await pill(page, PILLS.deployments).click();
    await expect(page.getByRole('region', { name: 'Recent Deployments' })).toBeHidden();
  });

  test('cluster health panel shows registered cluster', async ({ page }) => {
    await page.goto('/');
    const widget = await openPanel(page, PILLS.clusters, 'Cluster Health');
    await expect(widget.locator('.MuiCard-root').first()).toBeVisible({ timeout: 10_000 });
    await expect(widget.locator('.MuiCard-root .MuiChip-root').first()).toBeVisible();
  });

  test('recent deployments table has correct column headers or empty state', async ({ page }) => {
    await page.goto('/');
    const widget = await openPanel(page, PILLS.deployments, 'Recent Deployments');

    const hasTable = await widget.locator('table').isVisible().catch(() => false);
    if (hasTable) {
      await expect(page.getByRole('columnheader', { name: 'Stack', exact: true })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: 'Action' })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: 'Status' })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: 'Owner', exact: true })).toBeVisible();
      await expect(page.getByRole('columnheader', { name: 'When' })).toBeVisible();
    } else {
      await expect(widget.getByText('No recent deployments.')).toBeVisible();
    }
  });

  test('the summary row sits under the search bar', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Stacks', exact: true })).toBeVisible({
      timeout: 10_000,
    });

    const summary = pill(page, PILLS.deployments);
    const searchBar = page.getByPlaceholder('Search stacks...');
    await expect(summary).toBeVisible({ timeout: 10_000 });
    await expect(searchBar).toBeVisible();

    const summaryY = (await summary.boundingBox())!.y;
    const searchY = (await searchBar.boundingBox())!.y;
    expect(searchY).toBeLessThan(summaryY);
  });
});

// ---------------------------------------------------------------------------
// Expiring soon widget — create an instance with short TTL
// ---------------------------------------------------------------------------
test.describe('Dashboard Widgets - Expiring Soon', () => {
  let token: string;
  let clusterId: string | null;
  let defId: string;
  let instanceId: string;

  test.beforeAll(async ({ request }) => {
    token = await apiLogin(request);
    clusterId = await ensureDefaultCluster(request, token);

    const defName = uniqueName('e2e-dash-exp-def');
    defId = await apiCreateDefinition(request, token, defName);

    const instName = uniqueName('e2e-expiring');
    instanceId = await apiCreateInstance(request, token, defId, instName, 60);

    // Deploy so it transitions to a running state with TTL active.
    // Without deployer/charts configured this returns 503/400 and the test will skip.
    const deployRes = await request.post(`${API_BASE}/api/v1/stack-instances/${instanceId}/deploy`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (deployRes.status() === 202) {
      await new Promise((r) => setTimeout(r, 2000));
    }
  });

  test.afterAll(async ({ request }) => {
    await apiDeleteInstance(request, token, instanceId);
    await apiDeleteDefinition(request, token, defId);
    await deleteCluster(request, token, clusterId);
  });

  test('expiring instance appears with Extend TTL button', async ({ page }) => {
    await loginAsAdmin(page);

    // ListExpiringSoon only returns running/partial instances.
    // Without real k8s/Helm the deploy fails and the instance stays in error/draft.
    const instRes = await page.request.get(`${API_BASE}/api/v1/stack-instances/${instanceId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const inst = await instRes.json();
    if (inst.status !== 'running' && inst.status !== 'partial') {
      test.skip(true, `Instance is "${inst.status}", not running/partial — needs real k8s`);
      return;
    }

    await page.goto('/');

    await expect(async () => {
      await page.reload();
      const widget = await openPanel(page, PILLS.expiring, 'Expiring Soon');
      await expect(widget.getByText(/e2e-expiring/)).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 30_000 });

    await expect(page.getByRole('button', { name: 'Extend TTL' }).first()).toBeVisible();
  });

  test('Extend TTL button works without error', async ({ page }) => {
    await loginAsAdmin(page);

    const instRes = await page.request.get(`${API_BASE}/api/v1/stack-instances/${instanceId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const inst = await instRes.json();
    if (inst.status !== 'running' && inst.status !== 'partial') {
      test.skip(true, `Instance is "${inst.status}", not running/partial — needs real k8s`);
      return;
    }

    await page.goto('/');

    await expect(async () => {
      await page.reload();
      const widget = await openPanel(page, PILLS.expiring, 'Expiring Soon');
      await expect(widget.getByText(/e2e-expiring/)).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 30_000 });

    await page.getByRole('button', { name: 'Extend TTL' }).first().click();
    await page.getByRole('menuitem', { name: '+1 h' }).click();

    // No error toast should appear
    await expect(page.getByText(/Failed to extend TTL/)).not.toBeVisible({ timeout: 5_000 });
  });
});

// ---------------------------------------------------------------------------
// Failing instances widget — deploy to trigger an error state
// ---------------------------------------------------------------------------
test.describe('Dashboard Widgets - Failing Stacks', () => {
  let token: string;
  let clusterId: string | null;
  let defId: string;
  let instanceId: string;

  test.beforeAll(async ({ request }) => {
    token = await apiLogin(request);
    clusterId = await ensureDefaultCluster(request, token);

    const defName = uniqueName('e2e-dash-fail-def');
    defId = await apiCreateDefinition(request, token, defName);

    const instName = uniqueName('e2e-failing');
    instanceId = await apiCreateInstance(request, token, defId, instName);

    // Deploy — without real k8s/Helm this should fail and put instance in error state.
    // If deployer isn't configured (503/400), no state change occurs and the test will skip.
    const deployRes = await request.post(`${API_BASE}/api/v1/stack-instances/${instanceId}/deploy`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (deployRes.status() === 202) {
      await new Promise((r) => setTimeout(r, 5000));
    }
  });

  test.afterAll(async ({ request }) => {
    await apiDeleteInstance(request, token, instanceId);
    await apiDeleteDefinition(request, token, defId);
    await deleteCluster(request, token, clusterId);
  });

  test('failing instance appears in widget with error badge', async ({ page }) => {
    await loginAsAdmin(page);

    // Check if instance actually ended up in error state
    const instRes = await page.request.get(`${API_BASE}/api/v1/stack-instances/${instanceId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const inst = await instRes.json();
    if (inst.status !== 'error') {
      test.skip(true, 'Instance did not reach error state');
      return;
    }

    await page.goto('/');
    const widget = page.getByRole('region', { name: 'Failing Stacks' });

    await expect(async () => {
      await page.reload();
      await openPanel(page, PILLS.failing, 'Failing Stacks');
      await expect(widget.getByText(/e2e-failing/)).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 30_000 });

    // Link to instance detail
    const link = widget.getByRole('link', { name: /e2e-failing/ });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', `/stack-instances/${instanceId}`);

    await expect(pill(page, PILLS.failing)).toHaveClass(/MuiChip-colorError/);
  });
});

// ---------------------------------------------------------------------------
// Recent deployments widget — trigger a deploy and verify it appears
// ---------------------------------------------------------------------------
test.describe('Dashboard Widgets - Recent Deployments', () => {
  let token: string;
  let clusterId: string | null;
  let defId: string;
  let instanceId: string;
  let deployAccepted = false;

  test.beforeAll(async ({ request }) => {
    token = await apiLogin(request);
    clusterId = await ensureDefaultCluster(request, token);

    const defName = uniqueName('e2e-dash-deploy-def');
    defId = await apiCreateDefinition(request, token, defName);

    const instName = uniqueName('e2e-deployed');
    instanceId = await apiCreateInstance(request, token, defId, instName);

    // Trigger a deploy so a deployment log entry exists.
    // Returns 503 if deployer not configured, 400 if no charts — in those cases
    // no log entry is created and the tests should skip.
    const deployRes = await request.post(`${API_BASE}/api/v1/stack-instances/${instanceId}/deploy`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    deployAccepted = deployRes.status() === 202;
    if (deployAccepted) {
      await new Promise((r) => setTimeout(r, 3000));
    }
  });

  test.afterAll(async ({ request }) => {
    await apiDeleteInstance(request, token, instanceId);
    await apiDeleteDefinition(request, token, defId);
    await deleteCluster(request, token, clusterId);
  });

  test('deployment entry appears with correct columns', async ({ page }) => {
    if (!deployAccepted) {
      test.skip(true, 'Deploy returned non-202 — no deployment log created');
      return;
    }

    await loginAsAdmin(page);
    await page.goto('/');

    const widget = page.getByRole('region', { name: 'Recent Deployments' });

    await expect(async () => {
      await page.reload();
      await openPanel(page, PILLS.deployments, 'Recent Deployments');
      await expect(widget.locator('table')).toBeVisible({ timeout: 5_000 });
      await expect(widget.getByText(/e2e-deployed/)).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 30_000 });

    // Table headers
    await expect(page.getByRole('columnheader', { name: 'Stack', exact: true })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Action' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Status' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Owner', exact: true })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'When' })).toBeVisible();

    // Instance link
    const instLink = widget.getByRole('link', { name: /e2e-deployed/ });
    await expect(instLink).toBeVisible();
    await expect(instLink).toHaveAttribute('href', `/stack-instances/${instanceId}`);

    // Action chip
    await expect(widget.locator('.MuiChip-outlined', { hasText: 'deploy' })).toBeVisible();

    // Status chip (success or error depending on env)
    const row = widget.locator('table tbody tr', { hasText: /e2e-deployed/ });
    await expect(row.locator('.MuiChip-filled')).toBeVisible();
  });

  test('deployment instance link navigates to detail page', async ({ page }) => {
    if (!deployAccepted) {
      test.skip(true, 'Deploy returned non-202 — no deployment log created');
      return;
    }

    await loginAsAdmin(page);
    await page.goto('/');

    const widget = page.getByRole('region', { name: 'Recent Deployments' });
    await expect(async () => {
      await page.reload();
      await openPanel(page, PILLS.deployments, 'Recent Deployments');
      await expect(widget.getByText(/e2e-deployed/)).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 30_000 });

    await widget.getByRole('link', { name: /e2e-deployed/ }).click();
    await page.waitForURL(`/stack-instances/${instanceId}`, { timeout: 10_000 });
    await expect(page.getByRole('heading', { level: 1, name: /e2e-deployed/ })).toBeVisible({
      timeout: 10_000,
    });
  });
});

// ---------------------------------------------------------------------------
// Role-based visibility
// ---------------------------------------------------------------------------
test.describe('Dashboard Widgets - Role-Based Visibility', () => {
  let clusterId: string | null;

  test.beforeAll(async ({ request }) => {
    const token = await apiLogin(request);
    clusterId = await ensureDefaultCluster(request, token);
  });

  test.afterAll(async ({ request }) => {
    const token = await apiLogin(request);
    await deleteCluster(request, token, clusterId);
  });

  test('admin sees cluster card with health chip', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/');

    const widget = await openPanel(page, PILLS.clusters, 'Cluster Health');
    const card = widget.locator('.MuiCard-root').first();
    await expect(card).toBeVisible({ timeout: 10_000 });

    // Admin should see health chip (healthy/degraded/unreachable/unknown)
    await expect(card.locator('.MuiChip-root')).toBeVisible();

    // Node metrics are only populated when the cluster is reachable.
    // Verify they're present if the cluster is reachable, skip assertion otherwise.
    const nodesText = card.getByText(/Nodes:/);
    const nodesVisible = await nodesText.isVisible().catch(() => false);
    if (nodesVisible) {
      await expect(card.getByText(/CPU:/)).toBeVisible();
      await expect(card.getByText(/Memory:/)).toBeVisible();
    }
  });

  test('regular user does not see the cluster health widget', async ({ page }) => {
    await loginAsUser(page);
    await page.goto('/');

    // The API sends cluster health only to admin and devops, so the widget
    // is hidden for role user (no "unknown" chip).
    await expect(pill(page, PILLS.deployments)).toBeVisible({ timeout: 10_000 });
    await expect(pill(page, PILLS.clusters)).toBeHidden();
  });
});

// ---------------------------------------------------------------------------
// The first stack is above the fold, with the failing and expiring pills shown (#754)
// ---------------------------------------------------------------------------
test.describe('Stack list fold', () => {
  const stacks = Array.from({ length: 19 }, (_, i) => ({
    id: `fold-${i}`,
    name: `fold-stack-${i}`,
    branch: 'main',
    namespace: `stack-fold-${i}`,
    status: i < 2 ? 'error' : 'running',
    error_message: i < 2 ? 'pull failed' : undefined,
    expires_at: i === 2 ? new Date(Date.now() + 30 * 60_000).toISOString() : undefined,
    // 3 owners, 2 definitions and 2 clusters, so all filter dropdowns show.
    owner_id: `owner-${i % 3}`,
    owner_username: `owner${i % 3}`,
    cluster_id: `cluster-${i % 2}`,
    cluster_name: `cluster${i % 2}`,
    stack_definition_id: `def-${i % 2}`,
    definition_name: `definition${i % 2}`,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }));

  for (const { name, viewport, maxY, view, lastInFold } of [
    { name: 'desktop', viewport: { width: 1440, height: 900 }, maxY: 900, view: 'cards' },
    { name: 'phone', viewport: { width: 390, height: 844 }, maxY: 844, view: 'cards' },
    // The table must show at least 10 stacks above the fold (#754).
    { name: 'desktop, table', viewport: { width: 1440, height: 900 }, maxY: 900, view: 'table', lastInFold: 9 },
  ]) {
    test(`first stack starts within ${maxY} px on ${name}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.addInitScript((v) => localStorage.setItem('stackListView', v), view);
      await loginAsDevops(page);
      await mockListAPI(page, '/api/v1/stack-instances', stacks);
      await page.route(/\/api\/v1\/dashboard$/, (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ clusters: [], recent_deployments: [], expiring_soon: [], failing_instances: [] }),
        }),
      );
      await page.goto('/?scope=all');
      const first = page.getByText('fold-stack-0', { exact: true });
      await expect(first).toBeVisible({ timeout: 10_000 });
      await expect(pill(page, PILLS.failing)).toBeVisible();
      await expect(pill(page, PILLS.expiring)).toBeVisible();
      for (const label of ['Cluster', 'Definition', 'Owner']) {
        await expect(page.getByRole('combobox', { name: label })).toBeVisible();
      }
      expect((await first.boundingBox())!.y).toBeLessThan(maxY);
      if (lastInFold !== undefined) {
        const box = (await page.getByText(`fold-stack-${lastInFold}`, { exact: true }).boundingBox())!;
        expect(box.y + box.height).toBeLessThan(maxY);
      }
    });
  }
});
