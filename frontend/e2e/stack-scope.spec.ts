import { test, expect } from '@playwright/test';
import {
  API_BASE,
  apiCreateDefinition,
  apiCreateInstance,
  apiLogin,
  loginAsDevops,
  loginAsUser,
  mockListAPI,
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

  test('My team shows only the stacks of my teams', async ({ page }) => {
    await loginAsDevops(page);
    await page.goto('/');
    const userToken = await tokenFromPage(page);
    const adminToken = await apiLogin(page.request);
    const admin = { Authorization: `Bearer ${adminToken}` };

    const defId = await apiCreateDefinition(page.request, userToken, uniqueName('team-def'));
    const createTeam = async (name: string): Promise<string> => {
      const res = await page.request.post(`${API_BASE}/api/v1/teams`, { headers: admin, data: { name } });
      expect(res.ok(), `create team: ${res.status()}`).toBe(true);
      return (await res.json()).id;
    };
    const teamAName = uniqueName('team-a');
    const teamIds: string[] = [];
    const ids: string[] = [];

    try {
      const teamAId = await createTeam(teamAName);
      teamIds.push(teamAId);
      const teamBId = await createTeam(uniqueName('team-b'));
      teamIds.push(teamBId);
      const me = await (await page.request.get(`${API_BASE}/api/v1/auth/me`, { headers: { Authorization: `Bearer ${userToken}` } })).json();
      const addRes = await page.request.put(`${API_BASE}/api/v1/teams/${teamAId}/members/${me.id}`, { headers: admin });
      expect(addRes.status(), 'add member').toBe(204);
      const mineName = uniqueName('scope-mine');
      const otherTeamName = uniqueName('scope-team-b');
      const noTeamName = uniqueName('scope-no-team');
      ids.push(await apiCreateInstance(page.request, adminToken, defId, mineName, 'main', teamAId));
      ids.push(await apiCreateInstance(page.request, adminToken, defId, otherTeamName, 'main', teamBId));
      // '' is no team. Without it the stack gets the team of its creator (admin may be in a team).
      ids.push(await apiCreateInstance(page.request, adminToken, defId, noTeamName, 'main', ''));

      // The list starts on All: the filter, not a load error, hides the other two stacks later.
      await page.goto('/');
      const heading = (name: string) => page.getByRole('heading', { level: 2, name });
      await expect(heading(mineName)).toBeVisible();
      await expect(heading(otherTeamName)).toBeVisible();
      await expect(heading(noTeamName)).toBeVisible();

      const teamRequest = page.waitForRequest((r) =>
        r.method() === 'GET' && /\/api\/v1\/stack-instances\?/.test(r.url()) && new URL(r.url()).searchParams.get('team') === 'mine');
      const scope = page.getByRole('group', { name: 'Stack scope' });
      const chip = scope.getByRole('button', { name: 'My team', exact: true });
      await chip.click();
      await teamRequest;

      await expect(chip).toHaveAttribute('aria-pressed', 'true');
      await expect(heading(mineName)).toBeVisible();
      await expect(page.getByText(teamAName).first()).toBeVisible();
      await expect(heading(otherTeamName)).toHaveCount(0);
      await expect(heading(noTeamName)).toHaveCount(0);
      await expect(page).toHaveURL(/[?&]scope=team/);

      await page.reload();
      await expect(chip).toHaveAttribute('aria-pressed', 'true');
      await expect(heading(mineName)).toBeVisible();
      await expect(heading(otherTeamName)).toHaveCount(0);
    } finally {
      for (const id of ids) {
        await page.request.delete(`${API_BASE}/api/v1/stack-instances/${id}`, { headers: admin }).catch(() => undefined);
      }
      await page.request.delete(`${API_BASE}/api/v1/stack-definitions/${defId}`, { headers: admin }).catch(() => undefined);
      for (const id of teamIds) {
        await page.request.delete(`${API_BASE}/api/v1/teams/${id}`, { headers: admin }).catch(() => undefined);
      }
    }
  });

  test('A user in no team gets no My team chip', async ({ page }) => {
    await loginAsUser(page);
    await page.goto('/?scope=team');
    // A failed team request would also hide the chip: prove that the user has no team.
    const teamsRes = await page.request.get(`${API_BASE}/api/v1/teams?member=me`, {
      headers: { Authorization: `Bearer ${await tokenFromPage(page)}` },
    });
    expect(teamsRes.ok(), `list my teams: ${teamsRes.status()}`).toBe(true);
    expect(await teamsRes.json()).toEqual([]);

    const scope = page.getByRole('group', { name: 'Stack scope' });
    // No chip is pressed before the first load ends. The pressed chip is All, or Mine when this user owns a stack.
    await expect(scope.getByRole('button', { pressed: true })).toHaveAccessibleName(/^(All|Mine)$/);
    await expect(scope.getByRole('button', { name: 'My team', exact: true })).toHaveCount(0);
  });

  // #754: the search and the status are in the URL.
  test('search and status survive a reload, and fast typing keeps every key', async ({ page }) => {
    const stack = (id: string, name: string, status: string) => ({
      id, name, status, branch: 'main', namespace: `stack-${id}`, owner_id: `owner-${id}`, owner_username: `user-${id}`, cluster_id: '',
      stack_definition_id: 'def-1', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
    });
    await loginAsDevops(page);
    await mockListAPI(page, '/api/v1/stack-instances', [
      stack('a', 'url-filter-alpha-running', 'running'),
      stack('b', 'url-filter-alpha-stopped', 'stopped'),
      stack('c', 'url-filter-beta-running', 'running'),
    ]);
    await page.goto('/?scope=all');
    const heading = (name: string) => page.getByRole('heading', { level: 2, name });
    await expect(heading('url-filter-beta-running')).toBeVisible();

    const box = page.getByPlaceholder('Search instances...');
    await box.pressSequentially('url-filter-alpha');
    await expect(box).toHaveValue('url-filter-alpha');
    await expect(page).toHaveURL(/[?&]q=url-filter-alpha(&|$)/);
    await page.getByRole('combobox', { name: 'Status' }).click();
    await page.getByRole('option', { name: 'running' }).click();
    await expect(page).toHaveURL(/[?&]status=running/);

    await page.reload();
    await expect(heading('url-filter-alpha-running')).toBeVisible();
    await expect(box).toHaveValue('url-filter-alpha');
    await expect(page.getByRole('combobox', { name: 'Status' })).toHaveText('running');
    await expect(heading('url-filter-alpha-stopped')).toHaveCount(0);
    await expect(heading('url-filter-beta-running')).toHaveCount(0);

    await page.goto('/?scope=all&owner=owner-c');
    await expect(heading('url-filter-beta-running')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Owner' })).toHaveText('user-c');
    await expect(heading('url-filter-alpha-running')).toHaveCount(0);
  });
});
