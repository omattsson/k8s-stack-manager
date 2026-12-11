import { test, expect } from '@playwright/test';
import { API_BASE, apiLogin, loginAsAdmin, uniqueName } from './helpers';

test.describe('Teams admin page', () => {
  const teamName = uniqueName('e2e-team');

  test.afterAll(async ({ request }) => {
    const token = await apiLogin(request);
    const headers = { Authorization: `Bearer ${token}` };
    const teams: { id: string; name: string }[] = await (await request.get(`${API_BASE}/api/v1/teams`, { headers })).json();
    for (const t of teams.filter((t) => t.name === teamName)) {
      await request.delete(`${API_BASE}/api/v1/teams/${t.id}`, { headers });
    }
  });

  test('creates a team, adds a member and deletes the team', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin/teams');
    await expect(page.getByRole('heading', { level: 1, name: 'Teams' })).toBeVisible();

    await page.getByRole('button', { name: 'New team' }).click();
    const form = page.getByRole('dialog', { name: 'New team' });
    await form.getByLabel(/^Name/).fill(teamName);
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form).not.toBeVisible();
    await expect(page.getByRole('row', { name: new RegExp(teamName) })).toBeVisible();

    await page.getByRole('button', { name: `Manage members of ${teamName}` }).click();
    const members = page.getByRole('dialog', { name: `Members of ${teamName}` });
    await expect(members.getByText('No members yet')).toBeVisible();
    await members.getByRole('combobox', { name: 'User' }).click();
    await page.getByRole('option', { name: /\(admin\)$/ }).click();
    await members.getByRole('button', { name: 'Add' }).click();
    await expect(members.getByRole('button', { name: 'Remove admin' })).toBeVisible();
    await members.getByRole('button', { name: 'Close' }).click();
    await expect(members).not.toBeVisible();

    await page.getByRole('button', { name: `Delete ${teamName}` }).click();
    const confirm = page.getByRole('dialog', { name: 'Delete team' });
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByRole('row', { name: new RegExp(teamName) })).not.toBeVisible();
  });
});
