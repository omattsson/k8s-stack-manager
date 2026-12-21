import { test, expect } from '@playwright/test';
import { loginAsAdmin, uniqueName, API_BASE } from './helpers';

test.describe('Clusters', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin/clusters');
    await expect(page.getByRole('heading', { level: 1, name: 'Clusters' })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('page loads and shows heading', async ({ page }) => {
    await expect(page.getByRole('heading', { level: 1, name: 'Clusters' })).toBeVisible();
  });

  test('shows Add cluster button', async ({ page }) => {
    await expect(page.getByRole('button', { name: 'Add cluster' })).toBeVisible();
  });

  test('cluster table shows correct column headers', async ({ page }) => {
    const table = page.getByRole('region', { name: 'Clusters' });
    for (const name of ['Cluster', 'Health', 'API server', 'Stacks per user', 'Access']) {
      await expect(table.getByRole('columnheader', { name, exact: true })).toBeVisible();
    }
    // Visually hidden, so only present.
    await expect(table.getByRole('columnheader', { name: 'Actions', exact: true })).toBeAttached();
  });

  test('create cluster via dialog', async ({ page }) => {
    const name = uniqueName('cluster');
    const apiUrl = 'https://test-create.example.com:6443';

    await page.getByRole('button', { name: 'Add cluster' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Add cluster' })).toBeVisible();
    await expect(dialog.getByRole('textbox').first()).toBeVisible({ timeout: 10_000 });

    await dialog.getByRole('textbox').first().fill(name);
    await dialog.getByLabel('API Server URL').fill(apiUrl);
    await dialog.getByLabel('Kubeconfig path', { exact: true }).fill('/tmp/test-kubeconfig');
    await dialog.getByLabel('Region').fill('westeurope');

    await dialog.getByRole('button', { name: 'Add cluster' }).click();

    // Wait for dialog to close and cluster to appear in table
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(name)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(apiUrl)).toBeVisible();

    // Cleanup via API
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const response = await page.request.get(`${API_BASE}/api/v1/clusters`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const clusters = await response.json();
    const created = clusters.find((c: { name: string }) => c.name === name);
    if (created) {
      await page.request.delete(`${API_BASE}/api/v1/clusters/${created.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    }
  });

  test('edit cluster via dialog', async ({ page }) => {
    // Create a cluster via API first
    const name = uniqueName('cluster-edit');
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const createResp = await page.request.post(`${API_BASE}/api/v1/clusters`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      data: {
        name,
        api_server_url: 'https://edit-test.example.com:6443',
        kubeconfig_path: '/tmp/test-kubeconfig',
        region: 'northeurope',
      },
    });
    const created = await createResp.json();

    // Reload to see the new cluster
    await page.reload();
    await expect(page.getByText(name)).toBeVisible({ timeout: 10_000 });

    // Click edit button on the row containing our cluster
    const row = page.getByRole('row').filter({ hasText: name });
    await row.getByRole('button', { name: `Edit ${name}` }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: `Edit ${name}` })).toBeVisible();

    const updatedName = uniqueName('cluster-edited');
    const nameField = dialog.getByRole('textbox').first();
    await nameField.clear();
    await nameField.fill(updatedName);

    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });

    // Verify updated name appears
    await expect(page.getByText(updatedName)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(name)).not.toBeVisible();

    // Cleanup
    await page.request.delete(`${API_BASE}/api/v1/clusters/${created.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  });

  test('delete cluster via confirmation dialog', async ({ page }) => {
    // Create a cluster via API first
    const name = uniqueName('cluster-del');
    const token = await page.evaluate(() => localStorage.getItem('token'));
    await page.request.post(`${API_BASE}/api/v1/clusters`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      data: {
        name,
        api_server_url: 'https://delete-test.example.com:6443',
        kubeconfig_path: '/tmp/test-kubeconfig',
        region: 'eastus',
      },
    });

    await page.reload();
    await expect(page.getByText(name)).toBeVisible({ timeout: 10_000 });

    // Delete is in the edit dialog, not in the row.
    const row = page.getByRole('row').filter({ hasText: name });
    await expect(row.getByRole('button', { name: `Delete ${name}` })).toHaveCount(0);
    await row.getByRole('button', { name: `Edit ${name}` }).click();
    await page.getByRole('dialog', { name: `Edit ${name}` }).getByRole('button', { name: 'Delete cluster' }).click();

    const confirm = page.getByRole('dialog', { name: 'Delete cluster' });
    await expect(confirm.getByText(name)).toBeVisible();

    await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByRole('button', { name: 'Add cluster' })).toBeFocused();

    // Verify removed from table
    await expect(page.getByText(name)).not.toBeVisible({ timeout: 10_000 });
  });

  test('create dialog requires a name', async ({ page }) => {
    await page.getByRole('button', { name: 'Add cluster' }).click();

    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Kubeconfig path', { exact: true }).fill('/tmp/test-kubeconfig');

    // Try to create without name and URL
    await dialog.getByRole('button', { name: 'Add cluster' }).click();

    // Validation error should appear in dialog
    await expect(dialog.getByText('Name is required')).toBeVisible();
  });

  test('create dialog requires kubeconfig', async ({ page }) => {
    await page.getByRole('button', { name: 'Add cluster' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('textbox').first()).toBeVisible({ timeout: 10_000 });
    await dialog.getByRole('textbox').first().fill('test-cluster');
    await dialog.getByLabel('API Server URL').fill('https://test.example.com:6443');

    // Try to create without kubeconfig
    await dialog.getByRole('button', { name: 'Add cluster' }).click();

    await expect(dialog.getByText('Either kubeconfig data or kubeconfig path is required when creating a cluster')).toBeVisible();
  });

  test('test cluster connection shows feedback', async ({ page }) => {
    // Create a cluster via API
    const name = uniqueName('cluster-conn');
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const createResp = await page.request.post(`${API_BASE}/api/v1/clusters`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      data: {
        name,
        api_server_url: 'https://conn-test.example.com:6443',
        kubeconfig_path: '/tmp/test-kubeconfig',
        region: 'westeurope',
      },
    });
    const created = await createResp.json();

    try {
      await page.reload();
      await expect(page.getByText(name)).toBeVisible({ timeout: 10_000 });

      // Click the Test Connection button in the row
      const row = page.getByRole('row').filter({ hasText: name });
      await row.getByRole('button', { name: `Test ${name}` }).click();

      // The notification should appear as an alert (success or error depending on
      // whether the cluster is actually reachable). Either way it should contain
      // the cluster name, confirming the action was invoked.
      // Other tests raise toasts too; take the one for this cluster.
      await expect(page.getByRole('alert').filter({ hasText: name })).toBeVisible({ timeout: 15_000 });
    } finally {
      // Cleanup
      await page.request.delete(`${API_BASE}/api/v1/clusters/${created.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    }
  });

  test('set default cluster marks it with Default chip', async ({ page }) => {
    // Create two clusters so we can change the default
    const nameA = uniqueName('cluster-std-a');
    const nameB = uniqueName('cluster-std-b');
    const token = await page.evaluate(() => localStorage.getItem('token'));

    const respA = await page.request.post(`${API_BASE}/api/v1/clusters`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      data: {
        name: nameA,
        api_server_url: 'https://std-a.example.com:6443',
        kubeconfig_path: '/tmp/test-kubeconfig',
        region: 'westeurope',
      },
    });
    const createdA = await respA.json();

    const respB = await page.request.post(`${API_BASE}/api/v1/clusters`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      data: {
        name: nameB,
        api_server_url: 'https://std-b.example.com:6443',
        kubeconfig_path: '/tmp/test-kubeconfig',
        region: 'northeurope',
      },
    });
    const createdB = await respB.json();

    // Mock the default switch: the real default must not move, because the
    // specs in the other workers create instances on the default cluster.
    // After the switch, the cluster list keeps the real rows and shows
    // cluster B as the default.
    let bIsDefault = false;
    await page.route(`**/api/v1/clusters/${createdB.id}/default`, (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      bIsDefault = true;
      return route.fulfill({ status: 200, json: { message: 'ok' } });
    });
    await page.route(/\/api\/v1\/clusters$/, async (route) => {
      if (route.request().method() !== 'GET' || !bIsDefault) return route.continue();
      const res = await route.fetch();
      const rows: { id: string; is_default: boolean }[] = await res.json();
      return route.fulfill({
        response: res,
        json: rows.map((c) => ({ ...c, is_default: c.id === createdB.id })),
      });
    });

    try {
      await page.reload();
      await expect(page.getByText(nameA)).toBeVisible({ timeout: 10_000 });
      await expect(page.getByText(nameB)).toBeVisible({ timeout: 10_000 });

      // Find the row for cluster B and click Make default
      const rowB = page.getByRole('row').filter({ hasText: nameB });
      await rowB.getByRole('button', { name: `Make default ${nameB}` }).click();

      // Wait for the success notification
      await expect(page.getByRole('alert').filter({ hasText: `${nameB} set as default` })).toBeVisible({ timeout: 10_000 });

      // After refresh, cluster B's row should show the "Default" chip
      // The page auto-refreshes after setDefault, but wait for the chip to appear
      const rowBAfter = page.getByRole('row').filter({ hasText: nameB });
      await expect(rowBAfter.getByText('Default')).toBeVisible({ timeout: 10_000 });

      // Cluster B's row no longer has Make default; focus moved to its Edit.
      await expect(rowBAfter.getByRole('button', { name: `Make default ${nameB}` })).toHaveCount(0);
      await expect(rowBAfter.getByRole('button', { name: `Edit ${nameB}` })).toBeFocused();
    } finally {
      // Cleanup both test clusters
      await page.request.delete(`${API_BASE}/api/v1/clusters/${createdA.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      await page.request.delete(`${API_BASE}/api/v1/clusters/${createdB.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    }
  });
});
