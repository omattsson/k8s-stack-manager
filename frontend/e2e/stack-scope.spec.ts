import { test, expect } from '@playwright/test';
import {
  API_BASE,
  apiCreateDefinition,
  apiCreateInstance,
  apiLogin,
  loginAsDevops,
  tokenFromPage,
  uniqueName,
} from './helpers';

// The scope chips of the stack list (#703).
test.describe('Stack list scope', () => {
  test('Mine shows only own stacks and survives a reload', async ({ page }) => {
    await loginAsDevops(page);
    // The login helpers open All; this spec tests the default.
    await page.addInitScript(() => localStorage.removeItem('stackListScope'));
    await page.goto('/');
    const userToken = await tokenFromPage(page);
    const adminToken = await apiLogin(page.request);

    const defId = await apiCreateDefinition(page.request, userToken, uniqueName('scope-def'));
    const otherName = uniqueName('scope-admin');
    const ownName = uniqueName('scope-own');
    const otherId = await apiCreateInstance(page.request, adminToken, defId, otherName);
    const ownId = await apiCreateInstance(page.request, userToken, defId, ownName);

    try {
      const mineRequest = page.waitForRequest((r) =>
        r.method() === 'GET' && /\/api\/v1\/stack-instances\?/.test(r.url()) && new URL(r.url()).searchParams.get('owner') === 'me');
      await page.goto('/');
      await mineRequest;

      const scope = page.getByRole('group', { name: 'Stack scope' });
      await expect(scope.getByRole('button', { name: 'Mine', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('heading', { level: 2, name: ownName })).toBeVisible();
      await expect(page.getByRole('heading', { level: 2, name: otherName })).toHaveCount(0);

      await scope.getByRole('button', { name: 'All', exact: true }).click();
      await expect(page.getByRole('heading', { level: 2, name: otherName })).toBeVisible();
      await expect(page).toHaveURL(/[?&]scope=all/);

      await page.reload();
      await expect(scope.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('heading', { level: 2, name: otherName })).toBeVisible();
    } finally {
      const admin = { Authorization: `Bearer ${adminToken}` };
      await page.request.delete(`${API_BASE}/api/v1/stack-instances/${ownId}`, { headers: admin }).catch(() => undefined);
      await page.request.delete(`${API_BASE}/api/v1/stack-instances/${otherId}`, { headers: admin }).catch(() => undefined);
      await page.request.delete(`${API_BASE}/api/v1/stack-definitions/${defId}`, { headers: admin }).catch(() => undefined);
    }
  });
});
