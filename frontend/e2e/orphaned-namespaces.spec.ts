import { test, expect } from '@playwright/test';
import { loginAsAdmin, uniqueName, API_BASE, ADMIN_PASSWORD } from './helpers';

/**
 * Helper: login via API and return the JWT token.
 */
async function apiLogin(request: import('@playwright/test').APIRequestContext): Promise<string> {
  const res = await request.post(`${API_BASE}/api/v1/auth/login`, {
    data: { username: 'admin', password: ADMIN_PASSWORD },
  });
  expect(res.ok()).toBe(true);
  const body = await res.json();
  return body.token;
}

/**
 * Helper: create a user via API and return their ID.
 */
async function apiCreateUser(
  request: import('@playwright/test').APIRequestContext,
  token: string,
  username: string,
  role: string = 'user',
): Promise<string> {
  const res = await request.post(`${API_BASE}/api/v1/auth/register`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { username, password: 'testpass123', role, display_name: `E2E ${username}` },
  });
  expect(res.ok()).toBe(true);
  const body = await res.json();
  return body.id;
}

/**
 * Helper: delete a user via API.
 */
async function apiDeleteUser(
  request: import('@playwright/test').APIRequestContext,
  token: string,
  id: string,
): Promise<void> {
  await request.delete(`${API_BASE}/api/v1/users/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

test.describe('Orphaned Namespaces', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin/orphaned-namespaces');
    await expect(
      page.getByRole('heading', { level: 1, name: 'Orphaned namespaces' }),
    ).toBeVisible({ timeout: 10_000 });
  });

  test('page loads with correct heading and refresh button', async ({ page }) => {
    await expect(
      page.getByRole('heading', { level: 1, name: 'Orphaned namespaces' }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Refresh' })).toBeVisible();
  });

  test('shows descriptive text about orphaned namespaces', async ({ page }) => {
    await expect(
      page.getByText('Namespaces named stack-… that no stack owns. Usually left behind by a failed delete.'),
    ).toBeVisible({ timeout: 5_000 });
  });

  test('shows empty state or table of orphaned namespaces', async ({ page }) => {
    test.skip(!process.env.E2E_KUBECONFIG, 'Needs a cluster: set E2E_KUBECONFIG (see make test-e2e)');
    // After loading completes, either the empty state message or the table should be visible.
    const emptyMessage = page.getByRole('heading', { level: 2, name: 'No orphaned namespaces found' });
    const table = page.locator('table').first();
    await expect(emptyMessage.or(table)).toBeVisible({ timeout: 10_000 });
  });

  test('table has correct column headers when namespaces exist', async ({ page }) => {
    test.skip(!process.env.E2E_KUBECONFIG, 'Needs a cluster: set E2E_KUBECONFIG (see make test-e2e)');
    // This test checks the table structure if there are orphaned namespaces.
    // If empty state is shown, we verify the empty message instead.
    const emptyMessage = page.getByRole('heading', { level: 2, name: 'No orphaned namespaces found' });
    const table = page.locator('table').first();
    await expect(emptyMessage.or(table)).toBeVisible({ timeout: 10_000 });

    if (await table.isVisible()) {
      await expect(table.getByRole('columnheader', { name: 'Namespace' })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: 'Age' })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: 'Phase' })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: 'Pods' })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: 'Deployments' })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: 'Services' })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: 'Helm releases' })).toBeVisible();
      await expect(table.getByRole('columnheader', { name: 'Actions', exact: true }).first()).toBeAttached();
    }
  });

  test('refresh button reloads data', async ({ page }) => {
    test.skip(!process.env.E2E_KUBECONFIG, 'Needs a cluster: set E2E_KUBECONFIG (see make test-e2e)');
    // Wait for initial load to complete (empty state, table, or error visible).
    const emptyMessage = page.getByRole('heading', { level: 2, name: 'No orphaned namespaces found' });
    const table = page.locator('table').first();
    const errorAlert = page.getByText('Failed to load orphaned namespaces');
    await expect(emptyMessage.or(table).or(errorAlert).first()).toBeVisible({ timeout: 10_000 });

    // Intercept the API call to verify refresh triggers a new request.
    // Do not filter on status — the endpoint may return 503 (no K8s cluster
    // registered) or 500 (a cluster is registered but unreachable, so listing
    // namespaces errors) in a test env without a live cluster.
    const responsePromise = page.waitForResponse(
      (resp) => resp.url().includes('/api/v1/admin/orphaned-namespaces'),
      { timeout: 10_000 },
    );

    await page.getByRole('button', { name: 'Refresh' }).click();

    const response = await responsePromise;
    expect([200, 500, 503]).toContain(response.status());

    // After refresh, page should still show either empty state, table, or error.
    await expect(emptyMessage.or(table).or(errorAlert).first()).toBeVisible({ timeout: 10_000 });
  });

  test('has no breadcrumb', async ({ page }) => {
    await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toHaveCount(0);
  });

  test('shows the cluster, both sections and Deleting for a terminating namespace', async ({ page }) => {
    await page.route(/\/api\/v1\/clusters$/, (route) => route.fulfill({
      json: [{ id: 'e2e-c1', name: 'e2e-default', is_default: true }],
    }));
    await page.route(/\/api\/v1\/admin\/orphaned-namespaces(\?.*)?$/, (route) => route.fulfill({
      json: [
        { name: 'stack-e2e-managed', created_at: '2026-10-19T09:00:00Z', phase: 'Active', helm_releases: ['web'], managed: true, resource_counts: { pods: 1, deployments: 1, services: 1 } },
        { name: 'stack-e2e-going', created_at: '2026-10-19T09:00:00Z', phase: 'Terminating', helm_releases: [], managed: true, resource_counts: null },
        { name: 'stack-e2e-foreign', created_at: '2026-10-19T09:00:00Z', phase: 'Active', helm_releases: [], managed: false, resource_counts: null },
      ],
    }));
    await page.reload();

    await expect(page.getByText('Cluster: e2e-default')).toBeVisible({ timeout: 10_000 });
    const managed = page.getByRole('region', { name: 'Managed by Stack Manager, no stack' });
    await expect(managed.getByText('stack-e2e-managed')).toBeVisible();
    await expect(page.getByText('Carries the managed-by label. Safe to delete once you have checked nobody uses it.')).toBeVisible();
    const unmanaged = page.getByRole('region', { name: 'Unmanaged' });
    await expect(unmanaged.getByText('stack-e2e-foreign')).toBeVisible();
    await expect(page.getByText('Has the stack- prefix but not our label: another team or tool may own it.')).toBeVisible();

    const going = managed.getByRole('row').filter({ hasText: 'stack-e2e-going' });
    await expect(going.getByText('Deleting')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Delete stack-e2e-going' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete stack-e2e-managed' })).toBeVisible();
  });

  test('delete needs the typed name and moves focus to Refresh', async ({ page }) => {
    await page.route(/\/api\/v1\/admin\/orphaned-namespaces(\?.*)?$/, (route) => route.fulfill({
      json: [
        { name: 'stack-e2e-del', created_at: '2026-10-19T09:00:00Z', phase: 'Active', helm_releases: ['web'], managed: true, resource_counts: null },
        { name: 'stack-e2e-keep', created_at: '2026-10-19T09:00:00Z', phase: 'Active', helm_releases: [], managed: true, resource_counts: null },
      ],
    }));
    await page.route(/\/api\/v1\/admin\/orphaned-namespaces\/stack-e2e-del(\?.*)?$/, (route) => route.fulfill({
      json: { message: 'deleted' },
    }));
    await page.reload();

    await page.getByRole('button', { name: 'Delete stack-e2e-del' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete namespace' });
    const confirm = dialog.getByRole('button', { name: 'Delete', exact: true });
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel('Type "stack-e2e-del" to confirm').fill('stack-e2e-del');
    await confirm.click();

    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Delete stack-e2e-del' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Delete stack-e2e-keep' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Refresh' })).toBeFocused();
  });

  test('non-admin users cannot access orphaned namespaces page', async ({ page, request }) => {
    // Create a regular user via API
    const token = await apiLogin(request);
    const username = uniqueName('nonadmin');
    const userId = await apiCreateUser(request, token, username, 'user');

    // Login as the regular user in a fresh browser context (avoids addInitScript re-injecting admin token)
    const newContext = await page
      .context()
      .browser()!
      .newContext({ baseURL: 'http://localhost:3000' });
    const newPage = await newContext.newPage();
    await newPage.goto('/login');
    await newPage.getByLabel('Username').fill(username);
    await newPage.getByLabel('Password').fill('testpass123');
    await newPage.getByRole('button', { name: 'Sign in' }).click();
    await newPage.waitForURL('/', { timeout: 10_000 });

    // Navigate to orphaned namespaces page
    await newPage.goto('/admin/orphaned-namespaces');

    // Should see permission error
    await expect(
      newPage.getByText('You do not have permission to access this page.'),
    ).toBeVisible({ timeout: 10_000 });
    await newContext.close();

    // Cleanup: delete the test user
    await apiDeleteUser(request, token, userId).catch(() => {});
  });
});
