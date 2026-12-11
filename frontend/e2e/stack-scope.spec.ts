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

  test('My team shows only the stacks of the team', async ({ page }) => {
    await loginAsDevops(page);
    await page.goto('/');
    const userToken = await tokenFromPage(page);
    const adminToken = await apiLogin(page.request);
    const admin = { Authorization: `Bearer ${adminToken}` };

    // Create the definition before devops joins, so it and the other stack get no team.
    const defId = await apiCreateDefinition(page.request, userToken, uniqueName('team-def'));
    const teamRes = await page.request.post(`${API_BASE}/api/v1/teams`, { headers: admin, data: { name: uniqueName('team') } });
    expect(teamRes.ok(), `create team: ${teamRes.status()}`).toBe(true);
    const teamId: string = (await teamRes.json()).id;
    const me = await (await page.request.get(`${API_BASE}/api/v1/auth/me`, { headers: { Authorization: `Bearer ${userToken}` } })).json();
    const ids: string[] = [];

    try {
      const addRes = await page.request.put(`${API_BASE}/api/v1/teams/${teamId}/members/${me.id}`, { headers: admin });
      expect(addRes.status(), 'add member').toBe(204);
      const teamName = uniqueName('scope-team');
      const otherName = uniqueName('scope-other');
      ids.push(await apiCreateInstance(page.request, adminToken, defId, teamName, 'main', teamId));
      ids.push(await apiCreateInstance(page.request, adminToken, defId, otherName));

      await page.goto('/?scope=team');
      const scope = page.getByRole('group', { name: 'Stack scope' });
      await expect(scope.getByRole('button', { name: 'My team', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('heading', { level: 2, name: teamName })).toBeVisible();
      await expect(page.getByRole('heading', { level: 2, name: otherName })).toHaveCount(0);
    } finally {
      for (const id of ids) {
        await page.request.delete(`${API_BASE}/api/v1/stack-instances/${id}`, { headers: admin }).catch(() => undefined);
      }
      await page.request.delete(`${API_BASE}/api/v1/stack-definitions/${defId}`, { headers: admin }).catch(() => undefined);
      await page.request.delete(`${API_BASE}/api/v1/teams/${teamId}`, { headers: admin }).catch(() => undefined);
    }
  });
});
