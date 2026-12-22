import { test, expect } from '@playwright/test';
import { loginAsUser, uniqueName, API_BASE } from './helpers';

test.describe('Profile Page', () => {
  let username: string;

  test.beforeEach(async ({ page }) => {
    username = await loginAsUser(page);
    await page.goto('/profile');
    await expect(page.getByRole('heading', { level: 1, name: 'Profile' })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('page loads with user information', async ({ page }) => {
    await expect(page.getByText('Username', { exact: true })).toBeVisible();
    await expect(page.locator('#main-content').getByText(username, { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Role', { exact: true })).toBeVisible();
  });

  test('shows API keys section', async ({ page }) => {
    await expect(page.getByRole('heading', { level: 2, name: 'API keys' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Generate API key' })).toBeVisible();
  });

  test('create and view a new API key', async ({ page }) => {
    const keyName = uniqueName('e2e-key');

    await page.getByRole('button', { name: 'Generate API key' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Generate API key')).toBeVisible();

    await dialog.getByLabel('Key Name').fill(keyName);
    await dialog.getByRole('button', { name: 'Generate' }).click();

    // Raw key dialog should appear with warning
    await expect(page.getByText('This key will not be shown again. Copy it now.')).toBeVisible({
      timeout: 10_000,
    });

    // The raw key should be visible — format is sk_<64-char hex>
    await expect(page.getByText(/^sk_[0-9a-f]{64}$/)).toBeVisible({ timeout: 5_000 });

    // Close the raw key dialog
    await page.getByRole('button', { name: 'Done' }).click();

    // Key should now appear in the table
    await expect(page.getByText(keyName)).toBeVisible({ timeout: 10_000 });

    // Cleanup: delete the key via API
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const meResp = await page.request.get(`${API_BASE}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const me = await meResp.json();
    const keysResp = await page.request.get(`${API_BASE}/api/v1/users/${me.id}/api-keys`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const keys = await keysResp.json();
    const created = keys.find((k: { name: string }) => k.name === keyName);
    if (created) {
      await page.request.delete(`${API_BASE}/api/v1/users/${me.id}/api-keys/${created.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    }
  });

  test('API key dialog defaults to preset 90-day expiry and has no no-expiry option', async ({ page }) => {
    await page.getByRole('button', { name: 'Generate API key' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Generate API key')).toBeVisible();

    // "Preset duration" should be selected by default
    await expect(dialog.getByLabel('Preset duration')).toBeChecked();

    // Expiry date preview should be visible
    await expect(dialog.getByText(/expires:/i)).toBeVisible();

    // "No expiry" radio should not exist
    await expect(dialog.locator('text=No expiry')).toHaveCount(0);

    // Close without creating
    await dialog.getByRole('button', { name: 'Cancel' }).click();
  });

  test('created API key shows expiry date in table', async ({ page }) => {
    const keyName = uniqueName('e2e-expiry');

    await page.getByRole('button', { name: 'Generate API key' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Key Name').fill(keyName);

    // Default is 90-day preset — just submit
    await dialog.getByRole('button', { name: 'Generate' }).click();

    await expect(page.getByText('This key will not be shown again. Copy it now.')).toBeVisible({
      timeout: 10_000,
    });
    await page.getByRole('button', { name: 'Done' }).click();

    // Key should appear with an expiry date (not "Never")
    const row = page.getByRole('row').filter({ hasText: keyName });
    await expect(row).toBeVisible({ timeout: 10_000 });
    await expect(row.locator('text=Never')).toHaveCount(0);

    // Cleanup
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const meResp = await page.request.get(`${API_BASE}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const me = await meResp.json();
    const keysResp = await page.request.get(`${API_BASE}/api/v1/users/${me.id}/api-keys`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const keys = await keysResp.json();
    const created = keys.find((k: { name: string }) => k.name === keyName);
    if (created) {
      await page.request.delete(`${API_BASE}/api/v1/users/${me.id}/api-keys/${created.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    }
  });

  test('API key prefix is masked in table', async ({ page }) => {
    const keyName = uniqueName('e2e-masked');

    // Create key via API so we can inspect it
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const meResp = await page.request.get(`${API_BASE}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const me = await meResp.json();

    await page.request.post(`${API_BASE}/api/v1/users/${me.id}/api-keys`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { name: keyName, expires_in_days: 90 },
    });

    // Reload to see the key
    await page.reload();
    await expect(page.getByText(keyName)).toBeVisible({ timeout: 10_000 });

    // The prefix column should show a truncated value with "..."
    const keyRow = page.getByRole('row').filter({ hasText: keyName });
    await expect(keyRow.getByText(/\.\.\./).first()).toBeVisible();

    // Cleanup
    const keysResp = await page.request.get(`${API_BASE}/api/v1/users/${me.id}/api-keys`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const keys = await keysResp.json();
    const created = keys.find((k: { name: string }) => k.name === keyName);
    if (created) {
      await page.request.delete(`${API_BASE}/api/v1/users/${me.id}/api-keys/${created.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    }
  });

  test('delete an API key', async ({ page }) => {
    const keyName = uniqueName('e2e-del');

    // Create key via API
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const meResp = await page.request.get(`${API_BASE}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const me = await meResp.json();

    await page.request.post(`${API_BASE}/api/v1/users/${me.id}/api-keys`, {
      headers: { Authorization: `Bearer ${token}` },
      data: { name: keyName, expires_in_days: 90 },
    });

    // Reload to see the key
    await page.reload();
    await expect(page.getByText(keyName)).toBeVisible({ timeout: 10_000 });

    // Click revoke button for this key
    await page.getByRole('button', { name: `Revoke ${keyName}` }).click();

    // Confirmation dialog
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Revoke API Key')).toBeVisible();
    await dialog.getByRole('button', { name: 'Revoke' }).click();

    // Dialog closes and key disappears
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });
    await expect(page.getByText(keyName)).not.toBeVisible({ timeout: 10_000 });
  });

  test('a preference saves from the bottom bar', async ({ page }) => {
    const sw = page.getByRole('switch', { name: 'Notify me: Stack created' });
    const bar = page.getByRole('region', { name: 'Page actions' });
    const was = await sw.isChecked();
    await sw.click();
    await expect(bar).toContainText(`Unsaved change: Stack created turned ${was ? 'off' : 'on'}`);
    const put = page.waitForRequest((r) => r.method() === 'PUT' && r.url().endsWith('/api/v1/notifications/preferences'));
    await bar.getByRole('button', { name: 'Save', exact: true }).click();
    try {
      expect((await put).postDataJSON()).toEqual([{ event_type: 'instance.created', enabled: !was }]);
      await expect(bar).toBeHidden();
      await page.reload();
      await expect(sw).toBeChecked({ checked: !was, timeout: 10_000 });
    } finally {
      // The e2e user is shared between specs: put the old value back.
      const token = await page.evaluate(() => localStorage.getItem('token'));
      await page.request.put(`${API_BASE}/api/v1/notifications/preferences`, {
        headers: { Authorization: `Bearer ${token}` },
        data: [{ event_type: 'instance.created', enabled: was }],
      });
    }
  });

  test('Discard restores the preferences', async ({ page }) => {
    const sw = page.getByRole('switch', { name: 'Notify me: Stack created' });
    const bar = page.getByRole('region', { name: 'Page actions' });
    const was = await sw.isChecked();
    let puts = 0;
    page.on('request', (r) => { if (r.method() === 'PUT' && r.url().includes('/notifications/preferences')) puts++; });
    await sw.click();
    await bar.getByRole('button', { name: 'Discard' }).click();
    await expect(bar).toBeHidden();
    await expect(sw).toBeChecked({ checked: was });
    expect(puts).toBe(0);
  });
});
