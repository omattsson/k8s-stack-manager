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
  const { unreadCount, unreadCapped, setUnread, markOneRead } = useUnreadCount();
  return (
    <>
      <span data-testid="count">{unreadCount}</span>
      <span data-testid="capped">{String(unreadCapped)}</span>
      <button onClick={() => setUnread(7, true)}>set</button>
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

  it('adds 1 for each notification.new message', async () => {
    renderProbe();
    await flush();
    act(() => wsCallback?.({ type: 'notification.new' }));
    act(() => wsCallback?.({ type: 'deployment.status' }));
    expect(screen.getByTestId('count')).toHaveTextContent('4');
  });

  it('takes a count from setUnread and lowers it with markOneRead', async () => {
    renderProbe();
    await flush();
    act(() => screen.getByText('set').click());
    expect(screen.getByTestId('count')).toHaveTextContent('7');
    expect(screen.getByTestId('capped')).toHaveTextContent('true');

    act(() => screen.getByText('read one').click());
    expect(screen.getByTestId('count')).toHaveTextContent('6');
    expect(screen.getByTestId('capped')).toHaveTextContent('true');
  });

  it('does not add to a capped count', async () => {
    countUnread.mockResolvedValue({ unread_count: 1000, unread_count_capped: true });
    renderProbe();
    await flush();
    act(() => wsCallback?.({ type: 'notification.new' }));
    expect(screen.getByTestId('count')).toHaveTextContent('1000');
  });

  it('ignores a poll answer that started before a local change', async () => {
    renderProbe();
    await flush();
    let answer!: (v: { unread_count: number }) => void;
    countUnread.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    act(() => screen.getByText('read one').click());
    await act(async () => answer({ unread_count: 3 }));
    expect(screen.getByTestId('count')).toHaveTextContent('2');
  });

  it('throws when used outside the provider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<Probe />)).toThrow(/UnreadCountProvider/);
    spy.mockRestore();
  });
});
