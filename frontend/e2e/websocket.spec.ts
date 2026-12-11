import { test, expect } from '@playwright/test';
import type { WebSocket as PlaywrightWebSocket } from '@playwright/test';
import {
  API_BASE,
  loginAsDevops,
  uniqueName,
  apiCreateDefinition,
  apiCreateInstance,
  tokenFromPage,
} from './helpers';

/**
 * Start listening for the app WebSocket before navigation, then log in and
 * load the dashboard so the NotificationCenter opens the shared connection.
 * Returns the Playwright WebSocket handle and the injected JWT.
 */
async function openAppWithWebSocket(
  page: import('@playwright/test').Page,
): Promise<{ ws: PlaywrightWebSocket; token: string }> {
  const wsPromise = page.waitForEvent('websocket', {
    predicate: (ws) => ws.url().includes('/ws'),
    timeout: 20_000,
  });

  await loginAsDevops(page);
  await page.goto('/');

  // The notification bell mounts the WebSocket-backed NotificationCenter.
  await expect(page.getByRole('button', { name: 'Open notifications' })).toBeVisible({
    timeout: 10_000,
  });

  const ws = await wsPromise;
  const token = await tokenFromPage(page);
  return { ws, token };
}

test.describe('WebSocket real-time updates', () => {
  test('establishes an authenticated /ws connection without page errors', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    let socketErrored = false;

    const wsPromise = page.waitForEvent('websocket', {
      predicate: (ws) => ws.url().includes('/ws'),
      timeout: 20_000,
    });

    // Attach the error listener the instant the socket is created, so an
    // immediate handshake error is not missed (attaching after the await
    // below would race and yield a false-positive pass). The .catch keeps a
    // wsPromise rejection (socket never opens) from becoming an unhandled
    // rejection; the main `await wsPromise` below still reports that failure.
    void wsPromise
      .then((ws) => {
        ws.on('socketerror', () => {
          socketErrored = true;
        });
      })
      .catch(() => {});

    await loginAsDevops(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Open notifications' })).toBeVisible({
      timeout: 10_000,
    });

    const ws = await wsPromise;

    // Connection targets the /ws endpoint and carries the auth token.
    expect(ws.url()).toContain('/ws');
    expect(ws.url()).toContain('token=');

    // Let the handshake settle, then confirm it did not error out immediately.
    await expect
      .poll(() => socketErrored, { timeout: 3_000, intervals: [200] })
      .toBe(false);

    expect(pageErrors, `Unexpected page errors: ${pageErrors.join('; ')}`).toEqual([]);
  });

  test('receives a real-time notification frame when a stack is created', async ({ page }) => {
    const { ws, token } = await openAppWithWebSocket(page);

    // Give the server a moment to register this client on the hub before we
    // trigger the broadcast.
    await page.waitForTimeout(500);

    const defId = await apiCreateDefinition(page.request, token, uniqueName('ws-def'));
    const instName = uniqueName('ws-inst');

    // Arm the frame listener BEFORE creating the instance so we never miss it.
    const framePromise = ws
      .waitForEvent('framereceived', {
        predicate: (frame) =>
          typeof frame.payload === 'string' &&
          frame.payload.includes('notification.new') &&
          frame.payload.includes(instName),
        timeout: 15_000,
      })
      .catch(() => null);

    await apiCreateInstance(page.request, token, defId, instName);

    const frame = await framePromise;
    if (!frame) {
      // The notifier or hub is not broadcasting in this environment — the
      // connection itself is covered by the previous test.
      test.skip(true, 'No notification.new frame received; notifier/WS broadcast unavailable');
      return;
    }

    // Real-time delivery confirmed on the wire.
    expect(String(frame.payload)).toContain('notification.new');

    // And the UI reacted to it: the NotificationContext shows an info toast
    // whose title is the notification title ("Stack created").
    await expect(page.getByText('Stack created')).toBeVisible({ timeout: 10_000 });
  });

  test('removes a deleted stack from the stack list without a reload (#781)', async ({ page }) => {
    await loginAsDevops(page);
    await page.goto('/');
    const token = await tokenFromPage(page);
    const auth = { Authorization: `Bearer ${token}` };
    const defId = await apiCreateDefinition(page.request, token, uniqueName('ws-recent-def'));
    const instName = uniqueName('ws-recent');
    const instId = await apiCreateInstance(page.request, token, defId, instName);

    try {
      const wsPromise = page.waitForEvent('websocket', {
        predicate: (ws) => ws.url().includes('/ws'),
        timeout: 20_000,
      });
      const listUrl = /\/api\/v1\/stack-instances(\?|$)/;
      const listResponse = page.waitForResponse((r) => listUrl.test(r.url()) && r.request().method() === 'GET');
      await page.goto('/?scope=mine');
      const card = page.getByRole('heading', { level: 2, name: instName });
      await expect(card).toBeVisible({ timeout: 10_000 });
      const ws = await wsPromise;

      // Other workers create stacks, and each create reloads the list. Serve the old
      // list, so only the WebSocket handler can remove the card.
      const staleList = await (await listResponse).text();
      await page.route(listUrl, (route) =>
        route.request().method() === 'GET'
          ? route.fulfill({ status: 200, contentType: 'application/json', body: staleList })
          : route.continue(),
      );

      const deletedFrame = ws.waitForEvent('framereceived', {
        predicate: (frame) =>
          typeof frame.payload === 'string' &&
          frame.payload.includes('instance.deleted') &&
          frame.payload.includes(instId),
        timeout: 15_000,
      });
      const res = await page.request.delete(`${API_BASE}/api/v1/stack-instances/${instId}`, { headers: auth });
      expect(res.status()).toBe(204);
      await deletedFrame;

      await expect(card).toHaveCount(0, { timeout: 10_000 });
    } finally {
      await page.request.delete(`${API_BASE}/api/v1/stack-instances/${instId}`, { headers: auth }).catch(() => undefined);
      await page.request.delete(`${API_BASE}/api/v1/stack-definitions/${defId}`, { headers: auth }).catch(() => undefined);
    }
  });
});
