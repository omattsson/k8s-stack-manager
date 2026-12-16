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
  const { unreadCount, unreadCapped, setUnread, refresh } = useUnreadCount();
  return (
    <>
      <span data-testid="count">{unreadCount}</span>
      <span data-testid="capped">{String(unreadCapped)}</span>
      <button onClick={() => setUnread(7, true)}>set</button>
      <button onClick={() => void refresh()}>refresh</button>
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

  it('adds 1 for each notification.new message', async () => {
    renderProbe();
    await flush();
    act(() => wsCallback?.({ type: 'notification.new' }));
    act(() => wsCallback?.({ type: 'deployment.status' }));
    expect(screen.getByTestId('count')).toHaveTextContent('4');
  });

  it('takes a count from setUnread and from refresh', async () => {
    renderProbe();
    await flush();
    act(() => screen.getByText('set').click());
    expect(screen.getByTestId('count')).toHaveTextContent('7');
    expect(screen.getByTestId('capped')).toHaveTextContent('true');

    countUnread.mockResolvedValue({ unread_count: 1 });
    await act(async () => screen.getByText('refresh').click());
    expect(screen.getByTestId('count')).toHaveTextContent('1');
    expect(screen.getByTestId('capped')).toHaveTextContent('false');
  });

  it('throws when used outside the provider', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Probe />)).toThrow(/UnreadCountProvider/);
  });
});
