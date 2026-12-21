import { test, expect } from '@playwright/test';
import { loginAsAdmin } from './helpers';

test.describe('Analytics Page', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin/analytics');
    await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible({
      timeout: 10_000,
    });
  });

  test('page loads with heading', async ({ page }) => {
    await expect(page.getByRole('heading', { level: 1, name: 'Analytics' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Refresh' })).toBeVisible();
  });

  test('shows overview cards that link to their lists', async ({ page }) => {
    const main = page.locator('#main-content');
    await expect(main.getByRole('link', { name: /^Stacks/ })).toHaveAttribute('href', '/?scope=all', { timeout: 10_000 });
    await expect(main.getByRole('link', { name: /^Definitions/ })).toHaveAttribute('href', '/stack-definitions');
    await expect(main.getByRole('link', { name: /^Templates/ })).toHaveAttribute('href', '/templates');
    await expect(main.getByRole('link', { name: /^Users/ })).toHaveAttribute('href', '/admin/users');
    await expect(main.getByRole('paragraph').filter({ hasText: /^Deploys$/ })).toBeVisible();
    await expect(main.getByRole('link', { name: /^Deploys/ })).toHaveCount(0);
    await expect(page.getByText(/^Usage of templates, stacks and deploys/)).toBeVisible();
  });

  test('shows template statistics section', async ({ page }) => {
    await expect(page.getByRole('heading', { level: 2, name: 'Template usage' })).toBeVisible({ timeout: 10_000 });
  });

  test('shows user activity section', async ({ page }) => {
    await expect(page.getByRole('heading', { level: 2, name: 'User activity' })).toBeVisible({ timeout: 10_000 });
  });

  test('handles empty data gracefully', async ({ page }) => {
    // The page should not show any error alerts when data is empty or loaded
    // Wait for loading to complete
    await page.waitForTimeout(2000);

    // No error alert should be visible
    const errorAlerts = page.locator('[role="alert"]').filter({ hasText: /error|fail/i });
    await expect(errorAlerts).toHaveCount(0);
  });

  test('refresh button reloads data', async ({ page }) => {
    // Wait for initial load — use #main-content to avoid matching the nav sidebar link
    await expect(page.locator('#main-content').getByRole('link', { name: /^Templates/ })).toBeVisible({ timeout: 10_000 });

    // Click refresh
    await page.getByRole('button', { name: 'Refresh' }).click();

    // Page should still show data after refresh (no errors)
    await expect(page.locator('#main-content').getByRole('link', { name: /^Templates/ })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('heading', { level: 2, name: 'Template usage' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'User activity' })).toBeVisible();
  });
});
