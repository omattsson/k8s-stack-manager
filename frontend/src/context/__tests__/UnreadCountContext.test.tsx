import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { UnreadCountProvider, useUnreadCount } from '../UnreadCountContext';

vi.mock('../../api/client', () => ({
  notificationService: { countUnread: vi.fn() },
}));

let wsCallback: ((msg: { type: string }) => void) | undefined;
vi.mock('../../hooks/useWebSocket', () => ({
  useWebSocket: (cb: (msg: { type: string }) => void) => {
    wsCallback = cb;
  },
}));

import { notificationService } from '../../api/client';

const countUnread = notificationService.countUnread as ReturnType<typeof vi.fn>;

const Probe = () => {
  const { unreadCount, unreadCapped, markAllRead, markOneRead } = useUnreadCount();
  return (
    <>
      <span data-testid="count">{unreadCount}</span>
      <span data-testid="capped">{String(unreadCapped)}</span>
      <button onClick={markAllRead}>read all</button>
      <button onClick={markOneRead}>read one</button>
    </>
  );
};

const renderProbe = () =>
  render(
    <UnreadCountProvider>
      <Probe />
    </UnreadCountProvider>,
  );

const flush = () => act(async () => {});

describe('UnreadCountContext', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    wsCallback = undefined;
    countUnread.mockReset();
    countUnread.mockResolvedValue({ unread_count: 3 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fetches the count on mount and every 30 seconds', async () => {
    renderProbe();
    await flush();
    expect(countUnread).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('count')).toHaveTextContent('3');

    countUnread.mockResolvedValue({ unread_count: 5, unread_count_capped: true });
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(countUnread).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('count')).toHaveTextContent('5');
    expect(screen.getByTestId('capped')).toHaveTextContent('true');
  });

  it('keeps the last count when the fetch fails', async () => {
    renderProbe();
    await flush();
    countUnread.mockRejectedValue(new Error('down'));
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByTestId('count')).toHaveTextContent('3');
  });

  const pending = () => {
    let answer!: (v: { unread_count: number; unread_count_capped?: boolean }) => void;
    countUnread.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    return (v: { unread_count: number; unread_count_capped?: boolean }) => act(async () => answer(v));
  };

  it('fetches the count again for each notification.new message', async () => {
    renderProbe();
    await flush();
    countUnread.mockResolvedValue({ unread_count: 4 });
    await act(async () => wsCallback?.({ type: 'notification.new' }));
    await act(async () => wsCallback?.({ type: 'deployment.status' }));
    expect(countUnread).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('count')).toHaveTextContent('4');
  });

  it('keeps the newest answer when a message comes during the first fetch', async () => {
    const first = pending();
    const second = pending();
    renderProbe();
    act(() => wsCallback?.({ type: 'notification.new' }));
    await second({ unread_count: 6 });
    await first({ unread_count: 5 });
    expect(screen.getByTestId('count')).toHaveTextContent('6');
  });

  it('asks once more after a burst of messages, not once per message', async () => {
    const first = pending();
    countUnread.mockResolvedValue({ unread_count: 8 });
    renderProbe();
    for (let i = 0; i < 3; i++) act(() => wsCallback?.({ type: 'notification.new' }));
    expect(countUnread).toHaveBeenCalledTimes(1);
    await first({ unread_count: 5 });
    await flush();
    expect(countUnread).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('count')).toHaveTextContent('8');
  });

  it('lowers the count with markOneRead and keeps the cap', async () => {
    countUnread.mockResolvedValue({ unread_count: 1000, unread_count_capped: true });
    renderProbe();
    await flush();
    act(() => screen.getByText('read one').click());
    expect(screen.getByTestId('count')).toHaveTextContent('999');
    expect(screen.getByTestId('capped')).toHaveTextContent('true');
  });

  it('sets the count to 0 with markAllRead', async () => {
    countUnread.mockResolvedValue({ unread_count: 1000, unread_count_capped: true });
    renderProbe();
    await flush();
    act(() => screen.getByText('read all').click());
    expect(screen.getByTestId('count')).toHaveTextContent('0');
    expect(screen.getByTestId('capped')).toHaveTextContent('false');
  });

  it('asks again when a local change comes during a request', async () => {
    renderProbe();
    await flush();
    const stale = pending();
    countUnread.mockResolvedValue({ unread_count: 2 });
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    act(() => screen.getByText('read all').click());
    await stale({ unread_count: 3 });
    await flush();
    expect(countUnread).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('count')).toHaveTextContent('2');
  });

  it('throws when used outside the provider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Probe />)).toThrow(/UnreadCountProvider/);
    spy.mockRestore();
  });
});
