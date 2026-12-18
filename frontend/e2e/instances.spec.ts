import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { loginAsDevops, loginAsUser, mockListAPI, uniqueName, createAndPublishTemplate, instantiateTemplate, API_BASE, ADMIN_PASSWORD, ensureDefaultCluster, deleteCluster } from './helpers';

test.describe('Stack Instance Management', () => {
  let clusterId: string | null;

  test.beforeAll(async ({ request }) => {
    const res = await request.post(`${API_BASE}/api/v1/auth/login`, {
      data: { username: 'admin', password: ADMIN_PASSWORD },
    });
    const { token } = await res.json();
    clusterId = await ensureDefaultCluster(request, token);
  });

  test.afterAll(async ({ request }) => {
    const res = await request.post(`${API_BASE}/api/v1/auth/login`, {
      data: { username: 'admin', password: ADMIN_PASSWORD },
    });
    const { token } = await res.json();
    await deleteCluster(request, token, clusterId);
  });

  test.beforeEach(async ({ page }) => {
    await loginAsDevops(page);
    await page.goto('/');
  });

  test('dashboard page loads', async ({ page }) => {
    await expect(page.getByRole('heading', { level: 1, name: 'Stacks', exact: true })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('create a stack instance from a definition', async ({ page }) => {
    // Set up: template → definition
    const tplName = uniqueName('tpl-for-inst');
    const templateId = await createAndPublishTemplate(page, tplName);
    const defName = uniqueName('def-for-inst');
    await instantiateTemplate(page, templateId, defName);

    // Navigate to create instance
    await page.goto('/stack-instances/new');
    await expect(page.getByRole('heading', { level: 1, name: 'Create Stack Instance' })).toBeVisible({
      timeout: 10_000,
    });

    // Select the definition
    await page.getByLabel('Stack Definition').click();
    await page.getByRole('option', { name: new RegExp(defName) }).click();

    // Fill instance name
    const instName = uniqueName('inst');
    await page.getByLabel('Instance Name').fill(instName);

    await page.getByRole('button', { name: 'Create Instance' }).click();
    // Redirects to instance detail
    await page.waitForURL(/\/stack-instances\/(?!new(?:$|\?))[^/]+$/, { timeout: 10_000 });
    await page.waitForLoadState('domcontentloaded');
    await expect(page.getByRole('heading', { level: 1, name: instName })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('"Create and deploy" opens the deploy preview once (#755)', async ({ page }) => {
    const tplName = uniqueName('tpl-for-inst');
    const templateId = await createAndPublishTemplate(page, tplName);
    const defName = uniqueName('def-for-inst');
    await instantiateTemplate(page, templateId, defName);

    await page.goto('/stack-instances/new');
    await page.getByLabel('Stack Definition').click();
    await page.getByRole('option', { name: new RegExp(defName) }).click();
    const instName = uniqueName('inst');
    await page.getByLabel('Instance Name').fill(instName);
    await page.getByRole('button', { name: 'Create and deploy' }).click();

    const dialog = page.getByRole('dialog', { name: new RegExp(`First deploy — ${instName}`) });
    await expect(dialog).toBeVisible({ timeout: 10_000 });
    await expect(page).not.toHaveURL(/deploy=1/);

    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: instName })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('a user sees the cluster limit and usage, and no unknown health chip (#755)', async ({ page }) => {
    await loginAsUser(page);
    // The summary shape that roles below devops get: no health_status.
    const summary = { id: 'e2e-c1', name: 'e2e-limited', is_default: true, allow_port_forward: false, allow_exec: false, max_instances_per_user: 3 };
    await page.route(/\/api\/v1\/clusters$/, (route) => route.fulfill({ json: [summary] }));
    await mockListAPI(page, '/api/v1/stack-instances', [{ id: 'm1', cluster_id: 'e2e-c1' }, { id: 'm2', cluster_id: '' }]);
    await page.goto('/stack-instances/new');

    await expect(page.getByText('This cluster allows a maximum of 3 instances per user. You use 2 of 3.')).toBeVisible({ timeout: 10_000 });
    await page.getByRole('combobox', { name: /cluster/i }).click();
    await expect(page.getByRole('option', { name: /e2e-limited/ })).toBeVisible();
    await expect(page.getByText('unknown', { exact: true })).toHaveCount(0);
  });

  test('instance appears on dashboard after creation', async ({ page }) => {
    // Set up
    const tplName = uniqueName('tpl-dash');
    const templateId = await createAndPublishTemplate(page, tplName);
    const defName = uniqueName('def-dash');
    await instantiateTemplate(page, templateId, defName);

    const instName = uniqueName('inst-dash');
    await page.goto('/stack-instances/new');
    await page.getByLabel('Stack Definition').click();
    await page.getByRole('option', { name: new RegExp(defName) }).click();
    await page.getByLabel('Instance Name').fill(instName);
    await page.getByRole('button', { name: 'Create Instance' }).click();
    await page.waitForURL(/\/stack-instances\/(?!new(?:$|\?))[^/]+$/, { timeout: 10_000 });
    await page.waitForLoadState('domcontentloaded');

    // Go to dashboard — use polling with reload to handle race where list was fetched before creation
    await expect(async () => {
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1, name: 'Stacks', exact: true })).toBeVisible({
        timeout: 10_000,
      });
      await expect(page.getByRole('heading', { name: instName, level: 2 })).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 30_000 });
  });

  test('view instance detail page', async ({ page }) => {
    // Set up
    const tplName = uniqueName('tpl-detail');
    const templateId = await createAndPublishTemplate(page, tplName);
    const defName = uniqueName('def-detail');
    await instantiateTemplate(page, templateId, defName);

    const instName = uniqueName('inst-detail');
    await page.goto('/stack-instances/new');
    await page.getByLabel('Stack Definition').click();
    await page.getByRole('option', { name: new RegExp(defName) }).click();
    await page.getByLabel('Instance Name').fill(instName);
    await page.getByRole('button', { name: 'Create Instance' }).click();
    await page.waitForURL(/\/stack-instances\/(?!new(?:$|\?))[^/]+$/, { timeout: 10_000 });
    await page.waitForLoadState('domcontentloaded');

    // Verify detail page content
    await expect(page.getByRole('heading', { level: 1, name: instName })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText(/^Namespace \S/)).toBeVisible();
    // The save bar shows only with unsaved changes (#755).
    await expect(page.getByRole('region', { name: 'Page actions' })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Stacks' })).toBeVisible();
    // Export, clone and delete are in the Actions menu.
    await page.getByRole('button', { name: 'Actions' }).click();
    const actionsMenu = page.getByRole('menu', { name: 'Actions' });
    await expect(actionsMenu.getByRole('menuitem', { name: /Export values/ })).toBeVisible();
    await expect(actionsMenu.getByRole('menuitem', { name: 'Clone' })).toBeVisible();
    await expect(actionsMenu.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
  });

  test('clone an instance', async ({ page }) => {
    // Set up
    const tplName = uniqueName('tpl-clone');
    const templateId = await createAndPublishTemplate(page, tplName);
    const defName = uniqueName('def-clone');
    await instantiateTemplate(page, templateId, defName);

    const instName = uniqueName('inst-clone');
    await page.goto('/stack-instances/new');
    await page.getByLabel('Stack Definition').click();
    await page.getByRole('option', { name: new RegExp(defName) }).click();
    await page.getByLabel('Instance Name').fill(instName);
    await page.getByRole('button', { name: 'Create Instance' }).click();
    await page.waitForURL(/\/stack-instances\/(?!new(?:$|\?))[^/]+$/, { timeout: 10_000 });
    await page.waitForLoadState('domcontentloaded');

    const originalUrl = page.url();

    // Clone: the dialog suggests "<name>-copy"
    await page.getByRole('button', { name: 'Actions' }).click();
    await page.getByRole('menuitem', { name: 'Clone' }).click();
    const cloneDialog = page.getByRole('dialog', { name: 'Clone Instance' });
    await expect(cloneDialog.getByLabel('Name')).toHaveValue(`${instName}-copy`);
    await cloneDialog.getByRole('button', { name: 'Create Clone' }).click();
    // Wait for navigation to a DIFFERENT instance page (not the current one)
    await page.waitForURL(
      (url) => {
        const match = url.toString().match(/\/stack-instances\/([^/]+)$/);
        return match !== null && url.toString() !== originalUrl;
      },
      { timeout: 15_000 },
    );
    await page.waitForLoadState('domcontentloaded');
    const clonedUrl = page.url();
    expect(clonedUrl).not.toBe(originalUrl);
    // Cloned instance name should contain original name
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 10_000 });
  });

  test('delete an instance', async ({ page }) => {
    // Set up
    const tplName = uniqueName('tpl-del');
    const templateId = await createAndPublishTemplate(page, tplName);
    const defName = uniqueName('def-del');
    await instantiateTemplate(page, templateId, defName);

    const instName = uniqueName('inst-del');
    await page.goto('/stack-instances/new');
    await page.getByLabel('Stack Definition').click();
    await page.getByRole('option', { name: new RegExp(defName) }).click();
    await page.getByLabel('Instance Name').fill(instName);
    await page.getByRole('button', { name: 'Create Instance' }).click();
    await page.waitForURL(/\/stack-instances\/(?!new(?:$|\?))[^/]+$/, { timeout: 10_000 });
    await page.waitForLoadState('domcontentloaded');
    await expect(page.getByRole('heading', { level: 1, name: instName })).toBeVisible({
      timeout: 10_000,
    });

    // Click Delete in the Actions menu
    await page.getByRole('button', { name: 'Actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    // A draft has nothing on the cluster: no typed name.
    await expect(page.getByText('This draft has nothing on the cluster. Only the stack record and its overrides are deleted.')).toBeVisible({ timeout: 5_000 });
    // Click the confirm Delete button scoped to the dialog
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    // Redirects to dashboard
    await page.waitForURL('/', { timeout: 10_000 });
    // Instance should no longer appear
    await expect(page.getByText(instName, { exact: true })).toHaveCount(0, { timeout: 5_000 });
  });

  test('dashboard search filters instances', async ({ page }) => {
    // Set up
    const tplName = uniqueName('tpl-srch');
    const templateId = await createAndPublishTemplate(page, tplName);
    const defName = uniqueName('def-srch');
    await instantiateTemplate(page, templateId, defName);

    const instName = uniqueName('inst-searchable');
    await page.goto('/stack-instances/new');
    await page.getByLabel('Stack Definition').click();
    await page.getByRole('option', { name: new RegExp(defName) }).click();
    await page.getByLabel('Instance Name').fill(instName);
    await page.getByRole('button', { name: 'Create Instance' }).click();
    await page.waitForURL(/\/stack-instances\/(?!new(?:$|\?))[^/]+$/, { timeout: 10_000 });
    await page.waitForLoadState('domcontentloaded');

    // Go to dashboard and search
    // Use polling with page reload to handle race where instances list was fetched before creation
    await expect(async () => {
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Stacks', level: 1, exact: true })).toBeVisible({ timeout: 10_000 });
      await page.getByPlaceholder('Search stacks...').fill(instName);
      await expect(page.getByRole('heading', { name: instName, level: 2 })).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000 });

    await page.getByPlaceholder('Search stacks...').fill('nonexistent-instance-xyz');
    await expect(page.getByText('No stacks match these filters')).toBeVisible({ timeout: 5_000 });
  });

  test('navigate to instance detail from dashboard', async ({ page }) => {
    // Set up
    const tplName = uniqueName('tpl-navd');
    const templateId = await createAndPublishTemplate(page, tplName);
    const defName = uniqueName('def-navd');
    await instantiateTemplate(page, templateId, defName);

    const instName = uniqueName('inst-navd');
    await page.goto('/stack-instances/new');
    await page.getByLabel('Stack Definition').click();
    await page.getByRole('option', { name: new RegExp(defName) }).click();
    await page.getByLabel('Instance Name').fill(instName);
    await page.getByRole('button', { name: 'Create Instance' }).click();
    await page.waitForURL(/\/stack-instances\/(?!new(?:$|\?))[^/]+$/, { timeout: 10_000 });
    await page.waitForLoadState('domcontentloaded');

    // Go to dashboard — use polling with reload to handle race where list was fetched before creation
    await expect(async () => {
      await page.goto('/');
      await expect(page.getByRole('heading', { name: instName, level: 2 })).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 30_000 });

    // Open the stack from its name link
    const card = page.locator('.MuiCard-root', { hasText: instName });
    await card.getByRole('link', { name: instName, exact: true }).click();
    await page.waitForURL(/\/stack-instances\/(?!new(?:$|\?))[^/]+$/, { timeout: 10_000 });
    await page.waitForLoadState('domcontentloaded');
    await expect(page.getByRole('heading', { level: 1, name: instName })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('instance creation form shows cluster selector when clusters exist', async ({ page }) => {
    // Cluster CRUD requires admin — get an admin token for API calls
    const adminLoginRes = await page.request.post(`${API_BASE}/api/v1/auth/login`, {
      data: { username: 'admin', password: ADMIN_PASSWORD },
    });
    const { token: adminToken } = await adminLoginRes.json();

    const clusterName = uniqueName('e2e-cluster');
    const createRes = await page.request.post(`${API_BASE}/api/v1/clusters`, {
      headers: { Authorization: `Bearer ${adminToken}` },
      data: {
        name: clusterName,
        api_server_url: 'https://fake-cluster.example.com:6443',
        kubeconfig_path: '/tmp/test-kubeconfig',
        region: 'e2e-region',
      },
    });
    expect(createRes.ok()).toBeTruthy();
    const cluster = await createRes.json();

    try {
      await page.goto('/stack-instances/new');
      await expect(
        page.getByRole('heading', { level: 1, name: 'Create Stack Instance' }),
      ).toBeVisible({ timeout: 10_000 });

      // The Cluster dropdown should be visible and contain our cluster
      const clusterField = page.getByLabel('Cluster');
      await expect(clusterField).toBeVisible({ timeout: 5_000 });

      // Open the dropdown and verify options
      await clusterField.click();
      await expect(page.getByRole('option', { name: /Default cluster/ })).toBeVisible();
      await expect(page.getByRole('option', { name: new RegExp(clusterName) })).toBeVisible();

      // Select the created cluster
      await page.getByRole('option', { name: new RegExp(clusterName) }).click();
    } finally {
      // Clean up with admin token
      await page.request.delete(`${API_BASE}/api/v1/clusters/${cluster.id}`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
    }
  });

  test('favorite toggle on instance detail page', async ({ page }) => {
    // Set up: template -> definition -> instance
    const tplName = uniqueName('tpl-fav');
    const templateId = await createAndPublishTemplate(page, tplName);
    const defName = uniqueName('def-fav');
    await instantiateTemplate(page, templateId, defName);

    const instName = uniqueName('inst-fav');
    await page.goto('/stack-instances/new');
    await page.getByLabel('Stack Definition').click();
    await page.getByRole('option', { name: new RegExp(defName) }).click();
    await page.getByLabel('Instance Name').fill(instName);
    await page.getByRole('button', { name: 'Create Instance' }).click();
    await page.waitForURL(/\/stack-instances\/(?!new(?:$|\?))[^/]+$/, { timeout: 10_000 });
    await page.waitForLoadState('domcontentloaded');
    await expect(page.getByRole('heading', { level: 1, name: instName })).toBeVisible({
      timeout: 10_000,
    });

    // The favorite button should initially show "Add to favorites" (not favorited)
    const addButton = page.getByRole('button', { name: 'Add to favorites' });
    await expect(addButton).toBeVisible({ timeout: 10_000 });
    await expect(addButton).toBeEnabled();

    // Click to favorite the instance
    await addButton.click();
    // After clicking, the button should change to "Remove from favorites"
    const removeButton = page.getByRole('button', { name: 'Remove from favorites' });
    await expect(removeButton).toBeVisible({ timeout: 10_000 });

    // Click again to unfavorite
    await removeButton.click();
    // Should revert to "Add to favorites"
    await expect(page.getByRole('button', { name: 'Add to favorites' })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('export values button triggers download', async ({ page }) => {
    // Set up: template with chart -> definition -> instance
    const tplName = uniqueName('tpl-export');
    const templateId = await createAndPublishTemplate(page, tplName);
    const defName = uniqueName('def-export');
    await instantiateTemplate(page, templateId, defName);

    const instName = uniqueName('inst-export');
    await page.goto('/stack-instances/new');
    await page.getByLabel('Stack Definition').click();
    await page.getByRole('option', { name: new RegExp(defName) }).click();
    await page.getByLabel('Instance Name').fill(instName);
    await page.getByRole('button', { name: 'Create Instance' }).click();
    await page.waitForURL(/\/stack-instances\/(?!new(?:$|\?))[^/]+$/, { timeout: 10_000 });
    await page.waitForLoadState('domcontentloaded');
    await expect(page.getByRole('heading', { level: 1, name: instName })).toBeVisible({
      timeout: 10_000,
    });

    // "Export values" in the Actions menu opens a menu: all charts as a ZIP, or one chart as YAML.
    await page.getByRole('button', { name: 'Actions' }).click();
    await page.getByRole('menuitem', { name: /Export values/ }).click();
    const zipItem = page.getByRole('menuitem', { name: 'All charts (ZIP)' });
    await expect(zipItem).toBeVisible();

    const downloadPromise = page.waitForEvent('download', { timeout: 10_000 });
    await zipItem.click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toBe(`${instName}-values.zip`);
    // The file is saved unchanged: a ZIP archive starts with the "PK" signature.
    const filePath = await download.path();
    expect(filePath).toBeTruthy();
    const header = fs.readFileSync(filePath).subarray(0, 2).toString('latin1');
    expect(header).toBe('PK');
  });

  test('TTL selector allows changing time-to-live preset', async ({ page }) => {
    // Set up: template -> definition -> instance
    const tplName = uniqueName('tpl-ttl');
    const templateId = await createAndPublishTemplate(page, tplName);
    const defName = uniqueName('def-ttl');
    await instantiateTemplate(page, templateId, defName);

    const instName = uniqueName('inst-ttl');
    await page.goto('/stack-instances/new');
    await page.getByLabel('Stack Definition').click();
    await page.getByRole('option', { name: new RegExp(defName) }).click();
    await page.getByLabel('Instance Name').fill(instName);
    await page.getByRole('button', { name: 'Create Instance' }).click();
    await page.waitForURL(/\/stack-instances\/(?!new(?:$|\?))[^/]+$/, { timeout: 10_000 });
    await page.waitForLoadState('domcontentloaded');
    await expect(page.getByRole('heading', { level: 1, name: instName })).toBeVisible({
      timeout: 10_000,
    });

    // The TTL selector should be visible
    await expect(page.getByRole('combobox', { name: 'TTL (Time to Live)' })).toBeVisible({
      timeout: 10_000,
    });

    // The TTL dropdown should default to "No expiry" for a fresh instance
    const ttlSelect = page.getByLabel('TTL (Time to Live)');
    await expect(ttlSelect).toBeVisible();

    // A preset is saved through the save bar. A draft gets its expiry from the deploy: no restart warning.
    const bar = page.getByRole('region', { name: 'Page actions' });
    await ttlSelect.click();
    await page.getByRole('option', { name: '8 hours', exact: true }).click();
    await expect(bar).toContainText('Unsaved changes: TTL');
    await expect(bar).not.toContainText('Saving restarts the expiry');
    await bar.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(bar).toHaveCount(0, { timeout: 10_000 });
    await expect(ttlSelect).toHaveText('8 hours');

    // Back to "No expiry": no restart warning.
    await ttlSelect.click();
    await page.getByRole('option', { name: 'No expiry' }).click();
    await expect(bar).toContainText('Unsaved changes: TTL');
    await expect(bar).not.toContainText('Saving restarts the expiry');
    await bar.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(bar).toHaveCount(0, { timeout: 10_000 });
  });
});
