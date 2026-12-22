import { test, expect } from '@playwright/test';
import { loginAsAdmin, loginAsDevops, loginAsUser } from './helpers';

test.describe('Navigation & Layout', () => {
  let username: string;

  test.beforeEach(async ({ page }) => {
    username = await loginAsUser(page);
    await page.goto('/');
  });

  test('app bar shows navigation buttons (admin)', async ({ page }) => {
    // This test checks admin-only nav items, so re-login as admin
    await loginAsAdmin(page);
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'K8s Stack Manager' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Stacks', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Templates' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Definitions' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Audit log' })).toBeVisible();
    // admin sees Users link
    await expect(page.getByRole('link', { name: 'Users' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Clusters' })).toBeVisible();
  });

  test('displays logged-in user info', async ({ page }) => {
    await expect(page.getByText(username, { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  });

  test('Stacks link navigates to /', async ({ page }) => {
    await page.goto('/templates');
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Stacks', exact: true }).click();
    await expect(page).toHaveURL('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Stacks', exact: true })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('Templates link navigates to /templates', async ({ page }) => {
    await page.getByRole('link', { name: 'Templates' }).click();
    await expect(page).toHaveURL('/templates');
    await expect(page.getByRole('heading', { level: 1, name: 'Templates' })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('Definitions link navigates to /stack-definitions', async ({ page }) => {
    await page.getByRole('link', { name: 'Definitions' }).click();
    await expect(page).toHaveURL('/stack-definitions');
    await expect(page.getByRole('heading', { level: 1, name: 'Stack Definitions' })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('Audit Log link navigates to /audit-log (devops and admin)', async ({ page }) => {
    // The role user does not see the Audit Log
    await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Stacks', exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('link', { name: 'Audit log' })).toHaveCount(0);

    await loginAsDevops(page);
    await page.goto('/');
    await page.getByRole('link', { name: 'Audit log' }).click();
    await expect(page).toHaveURL('/audit-log');
    await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('Users link navigates to /admin/users (admin only)', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/');
    await page.getByRole('link', { name: 'Users' }).click();
    await expect(page).toHaveURL('/admin/users');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 10_000 });
  });

  test('Clusters link navigates to /admin/clusters (admin only)', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/');
    await page.getByRole('link', { name: 'Clusters' }).click();
    await expect(page).toHaveURL('/admin/clusters');
    await expect(page.getByRole('heading', { level: 1, name: 'Clusters' })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('profile link navigates to /profile', async ({ page }) => {
    // The Profile link in the sidebar navigates to /profile
    await page.getByRole('link', { name: 'Profile' }).click();
    await expect(page).toHaveURL('/profile');
  });

  test('app title link navigates to home', async ({ page }) => {
    await page.goto('/templates');
    await page.getByRole('link', { name: 'K8s Stack Manager' }).click();
    await expect(page).toHaveURL('/');
  });
});

test.describe('Page not found (#842)', () => {
  test('signed in: Search all stacks focuses the Stacks search', async ({ page }) => {
    await loginAsUser(page);
    await page.goto('/does-not-exist');
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    await page.getByRole('link', { name: 'Search all stacks' }).click();
    await expect(page.getByPlaceholder('Search stacks...')).toBeFocused({ timeout: 15_000 });
    await expect(page).toHaveURL((u) => u.pathname === '/' && !u.searchParams.has('focus') && u.searchParams.get('scope') === 'all');
  });

  test('signed in: Go to your stacks opens Stacks', async ({ page }) => {
    await loginAsUser(page);
    await page.goto('/does-not-exist');
    await page.getByRole('link', { name: 'Go to your stacks' }).click();
    await expect(page).toHaveURL((u) => u.pathname === '/');
  });

  test('signed out: only Go to your stacks, which leads to sign in', async ({ page }) => {
    await page.goto('/does-not-exist');
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Search all stacks' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Go to your stacks' }).click();
    await expect(page).toHaveURL(/\/login$/);
  });
});
