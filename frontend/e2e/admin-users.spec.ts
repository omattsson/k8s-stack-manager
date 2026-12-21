import { test, expect, type Page } from '@playwright/test';
import { apiLogin, loginAsAdmin, uniqueName, API_BASE } from './helpers';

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

/** The username line of a user's row. */
const userCell = (page: Page, username: string) =>
  page.getByTestId('user-username').filter({ hasText: new RegExp(`^${username}$`) });

/** Search for the user, so the row is on the first page of the pager. */
async function showUser(page: Page, username: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Search username or name' }).fill(username);
  await expect(userCell(page, username)).toBeVisible({ timeout: 10_000 });
}

test.describe('Admin User Management', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin/users');
    await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('page loads with heading and table', async ({ page }) => {
    await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'New local user' })).toBeVisible();
  });

  test('shows current users in table', async ({ page }) => {
    // Column headers
    for (const name of ['User', 'Role', 'Sign-in', 'Status', 'Created']) {
      await expect(page.getByRole('columnheader', { name, exact: true })).toBeVisible();
    }
    // Visually hidden: present for a screen reader only.
    await expect(page.getByRole('columnheader', { name: 'Actions' })).toBeAttached();

    await showUser(page, 'admin');
  });

  test('create a new user via dialog', async ({ page }) => {
    const username = uniqueName('user');

    await page.getByRole('button', { name: 'New local user' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('New local user')).toBeVisible();

    await dialog.getByLabel('Username').fill(username);
    await dialog.getByLabel('Password').fill('testpass123');
    await dialog.getByLabel('Display Name').fill(`Test ${username}`);

    // Select role
    await dialog.getByLabel('Role').click();
    await page.getByRole('option', { name: 'user' }).click();

    await dialog.getByRole('button', { name: 'Create' }).click();

    // Dialog closes and user appears
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });
    await showUser(page, username);

    // Cleanup via API
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const usersResp = await page.request.get(`${API_BASE}/api/v1/users`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const users = await usersResp.json();
    const created = users.find((u: { username: string }) => u.username === username);
    if (created) {
      await apiDeleteUser(page.request, token!, created.id);
    }
  });

  test('create user with specific role', async ({ page }) => {
    const username = uniqueName('devops-user');

    await page.getByRole('button', { name: 'New local user' }).click();

    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Username').fill(username);
    await dialog.getByLabel('Password').fill('testpass123');

    // Select devops role
    await dialog.getByLabel('Role').click();
    await page.getByRole('option', { name: 'devops' }).click();

    await dialog.getByRole('button', { name: 'Create' }).click();
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });

    // User should appear with the Devops role
    await showUser(page, username);
    const row = page.getByRole('row').filter({ has: userCell(page, username) });
    await expect(row.getByText('Devops', { exact: true })).toBeVisible();

    // Cleanup
    const token = await page.evaluate(() => localStorage.getItem('token'));
    const usersResp = await page.request.get(`${API_BASE}/api/v1/users`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const users = await usersResp.json();
    const created = users.find((u: { username: string }) => u.username === username);
    if (created) {
      await apiDeleteUser(page.request, token!, created.id);
    }
  });

  test('delete a user via confirmation dialog', async ({ page, request }) => {
    // Create user via API first
    const token = await apiLogin(request);
    const username = uniqueName('user-del');
    const userId = await apiCreateUser(request, token, username);

    // Reload to see the user
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible({
      timeout: 10_000,
    });
    await showUser(page, username);

    // Click delete button
    await page.getByRole('button', { name: `Delete ${username}` }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Delete User' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Delete' }).click();

    // Dialog closes and user disappears
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });
    await expect(userCell(page, username)).toHaveCount(0, { timeout: 10_000 });

    // Already deleted, try cleanup just in case
    await apiDeleteUser(request, token, userId).catch(() => {});
  });

  test('reset password for a local user and verify login', async ({ page, request }) => {
    const token = await apiLogin(request);
    const username = uniqueName('pw-reset');
    const userId = await apiCreateUser(request, token, username);

    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Users' })).toBeVisible({
      timeout: 10_000,
    });
    await showUser(page, username);

    // Click reset password button
    await page.getByRole('button', { name: `Reset password ${username}` }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Reset Password' })).toBeVisible();

    // Submit button should be disabled until password meets minimum length
    const submitBtn = dialog.getByRole('button', { name: 'Reset Password' });
    await expect(submitBtn).toBeDisabled();

    await dialog.getByLabel('New Password').fill('newpass123');
    await expect(submitBtn).toBeEnabled();
    await submitBtn.click();

    // Dialog should close
    await expect(dialog).not.toBeVisible({ timeout: 10_000 });

    // Verify login with new password works
    const loginRes = await request.post(`${API_BASE}/api/v1/auth/login`, {
      data: { username, password: 'newpass123' },
    });
    expect(loginRes.ok()).toBe(true);

    // Old password should no longer work
    const oldLoginRes = await request.post(`${API_BASE}/api/v1/auth/login`, {
      data: { username, password: 'testpass123' },
    });
    expect(oldLoginRes.ok()).toBe(false);

    // Cleanup
    await apiDeleteUser(request, token, userId);
  });

  test('reset password button is visible for local users', async ({ page, request }) => {
    // Create a local user and verify button exists
    const token = await apiLogin(request);
    const localUser = uniqueName('local');
    const localId = await apiCreateUser(request, token, localUser);

    await page.reload();
    await showUser(page, localUser);

    // Local user should have the reset button
    await expect(page.getByRole('button', { name: `Reset password ${localUser}` })).toBeVisible();

    // The own row has only API keys, not Reset password.
    await showUser(page, 'admin');
    await expect(page.getByRole('button', { name: 'API keys admin', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reset password admin', exact: true })).toHaveCount(0);

    // Cleanup
    await apiDeleteUser(request, token, localId);
  });

  test('cancel password reset closes dialog without changes', async ({ page, request }) => {
    const token = await apiLogin(request);
    const username = uniqueName('pw-cancel');
    const userId = await apiCreateUser(request, token, username);

    await page.reload();
    await showUser(page, username);

    await page.getByRole('button', { name: `Reset password ${username}` }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Reset Password' })).toBeVisible();
    await dialog.getByLabel('New Password').fill('shouldnotapply');
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    await expect(dialog).not.toBeVisible({ timeout: 10_000 });

    // Original password should still work
    const loginRes = await request.post(`${API_BASE}/api/v1/auth/login`, {
      data: { username, password: 'testpass123' },
    });
    expect(loginRes.ok()).toBe(true);

    // Cleanup
    await apiDeleteUser(request, token, userId);
  });

  test('non-admin users cannot access user management', async ({ page, request }) => {
    // Create a regular user
    const token = await apiLogin(request);
    const username = uniqueName('nonadmin');
    await apiCreateUser(request, token, username, 'user');

    // Login as the regular user in a fresh browser context (avoids addInitScript re-injecting admin token)
    const newContext = await page.context().browser()!.newContext({ baseURL: 'http://localhost:3000' });
    const newPage = await newContext.newPage();
    await newPage.goto('/login');
    await newPage.getByLabel('Username').fill(username);
    await newPage.getByLabel('Password').fill('testpass123');
    await newPage.getByRole('button', { name: 'Sign In' }).click();
    await newPage.waitForURL('/', { timeout: 10_000 });

    // Navigate to admin users page
    await newPage.goto('/admin/users');

    // Should see permission error
    await expect(newPage.getByText('You do not have permission to access this page.')).toBeVisible({
      timeout: 10_000,
    });
    await newContext.close();

    // Cleanup
    const usersResp = await request.get(`${API_BASE}/api/v1/users`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const users = await usersResp.json();
    const created = users.find((u: { username: string }) => u.username === username);
    if (created) {
      await apiDeleteUser(request, token, created.id);
    }
  });
});
