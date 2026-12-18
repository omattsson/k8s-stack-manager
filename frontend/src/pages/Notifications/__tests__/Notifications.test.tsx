import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render as rtlRender, screen, waitFor, within, act } from '@testing-library/react';
import type { ReactElement } from 'react';
import { UnreadCountProvider, useUnreadCount } from '../../../context/UnreadCountContext';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Notifications from '../index';

vi.mock('../../../api/client', () => ({
  notificationService: {
    list: vi.fn(),
    countUnread: vi.fn(),
    markAsRead: vi.fn(),
    markAllAsRead: vi.fn(),
  },
}));

vi.mock('../../../hooks/useWebSocket', () => ({
  useWebSocket: vi.fn(),
}));

vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', username: 'me', role: 'user' } }),
}));

import { notificationService } from '../../../api/client';

const render = (ui: ReactElement) => rtlRender(<UnreadCountProvider>{ui}</UnreadCountProvider>);

const NOW = new Date(2026, 0, 15, 12, 0).getTime();

const mockNotifications = [
  {
    id: 'n1',
    user_id: 'u1',
    type: 'deployment.success',
    title: 'Deploy succeeded',
    message: 'Instance my-stack deployed successfully',
    is_read: false,
    entity_type: 'stack_instance',
    entity_id: 'inst-1',
    created_at: new Date(NOW - 1000).toISOString(),
  },
  {
    id: 'n2',
    user_id: 'u1',
    type: 'deployment.error',
    title: 'Deploy failed',
    message: 'Instance bad-stack failed to deploy',
    is_read: true,
    entity_type: 'stack_instance',
    entity_id: 'inst-2',
    created_at: new Date(NOW - 3 * 24 * 60 * 60 * 1000).toISOString(),
  },
];

const triggerNotifications = [
  { id: 't1', trigger: { type: 'user', id: 'u2', name: 'alice' }, title: 'Stack stopped' },
  { id: 't2', trigger: { type: 'user', id: 'u1', name: 'me' }, title: 'Stack created' },
  { id: 't3', trigger: { type: 'ttl' }, title: 'Stack expired' },
  { id: 't4', trigger: { type: 'cleanup-policy', id: 'p1' }, title: 'Stack cleaned' },
  { id: 't5', title: 'Old notification' },
].map((n) => ({
  user_id: 'u1',
  type: 'deployment.stopped',
  message: `Message of ${n.id}`,
  is_read: true,
  created_at: new Date(NOW - 5 * 60 * 1000).toISOString(),
  ...n,
}));

describe('Notifications Page', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    (notificationService.list as ReturnType<typeof vi.fn>).mockResolvedValue({
      notifications: mockNotifications,
      total: 2,
      unread_count: 1,
    });
    (notificationService.countUnread as ReturnType<typeof vi.fn>).mockResolvedValue({ unread_count: 1 });
    (notificationService.markAsRead as ReturnType<typeof vi.fn>).mockResolvedValue({});
    (notificationService.markAllAsRead as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('shows loading state initially', () => {
    (notificationService.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter>
        <Notifications />
      </MemoryRouter>,
    );
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('renders page heading and notifications after loading', async () => {
    render(
      <MemoryRouter>
        <Notifications />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Notifications');
      expect(screen.getByText('Deploy succeeded')).toBeInTheDocument();
      expect(screen.getByText('Deploy failed')).toBeInTheDocument();
    });
  });

  it('shows error alert when fetch fails', async () => {
    (notificationService.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network'));
    render(
      <MemoryRouter>
        <Notifications />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText(/failed to load notifications/i)).toBeInTheDocument();
    });
  });

  it('shows empty state when no notifications exist', async () => {
    (notificationService.list as ReturnType<typeof vi.fn>).mockResolvedValue({
      notifications: [],
      total: 0,
      unread_count: 0,
    });
    render(
      <MemoryRouter>
        <Notifications />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByText('No notifications yet')).toBeInTheDocument();
    });
  });

  it('renders filter toggle buttons', async () => {
    render(
      <MemoryRouter>
        <Notifications />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^all$/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^unread/i })).toBeInTheDocument();
    });
  });

  it('calls markAllAsRead when button is clicked', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Notifications />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Mark all as read' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Mark all as read' }));

    await waitFor(() => {
      expect(notificationService.markAllAsRead).toHaveBeenCalled();
    });
  });

  it('switches to unread filter when toggled', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Notifications />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Deploy succeeded')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /^unread/i }));

    await waitFor(() => {
      expect(notificationService.list).toHaveBeenCalledWith(true, 25, 0);
    });
  });

  it('renders pagination controls', async () => {
    render(
      <MemoryRouter>
        <Notifications />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.getByText('Deploy succeeded')).toBeInTheDocument();
    });
    expect(screen.getByText('1 to 2 of 2')).toBeInTheDocument();
  });

  it('marks an unread row read with "Mark as read"', async () => {
    const Bell = () => <span data-testid="shell-count">{useUnreadCount().unreadCount}</span>;
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Bell />
        <Notifications />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByTestId('shell-count')).toHaveTextContent('1'));
    expect(screen.queryByRole('button', { name: 'Mark as read Deploy failed' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Mark as read Deploy succeeded' }));

    expect(notificationService.markAsRead).toHaveBeenCalledWith('n1');
    await waitFor(() => expect(screen.getByTestId('shell-count')).toHaveTextContent('0'));
    expect(screen.queryByRole('button', { name: 'Mark as read Deploy succeeded' })).not.toBeInTheDocument();
  });

  describe('design A (#825)', () => {
    const open = () => render(
      <MemoryRouter>
        <Notifications />
      </MemoryRouter>,
    );
    const row = async (title: string) => within((await screen.findByText(title)).closest('tr') as HTMLElement);

    it('shows the header, the filter group and the settings link', async () => {
      open();
      expect(await screen.findByText('Events on your stacks and the stacks you follow. Choose which ones in your profile.')).toBeInTheDocument();
      const group = screen.getByRole('group', { name: 'Show' });
      expect(within(group).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(group).getByRole('button', { name: /^Unread/ })).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('link', { name: 'Notification settings' })).toHaveAttribute('href', '/profile');
    });

    it('groups the rows under Today and Earlier', async () => {
      open();
      expect(await screen.findByRole('heading', { level: 2, name: 'Today' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 2, name: 'Earlier' })).toBeInTheDocument();
      expect(within(screen.getByRole('region', { name: 'Today' })).getByText('Deploy succeeded')).toBeInTheDocument();
      expect(within(screen.getByRole('region', { name: 'Earlier' })).getByText('Deploy failed')).toBeInTheDocument();
    });

    it('shows the word Unread on unread rows only', async () => {
      open();
      expect((await row('Deploy succeeded')).getByText('Unread')).toBeInTheDocument();
      expect((await row('Deploy failed')).queryByText('Unread')).not.toBeInTheDocument();
    });

    it('opens a row with a path and marks it read', async () => {
      const user = userEvent.setup();
      open();
      const link = (await row('Deploy succeeded')).getByRole('link', { name: 'Open Deploy succeeded' });
      expect(link).toHaveAttribute('href', '/stack-instances/inst-1');
      await user.click(link);
      expect(notificationService.markAsRead).toHaveBeenCalledWith('n1');
    });

    it('marks a row read once on a double click', async () => {
      const Bell = () => <span data-testid="shell-count">{useUnreadCount().unreadCount}</span>;
      let answer!: () => void;
      (notificationService.markAsRead as ReturnType<typeof vi.fn>).mockReturnValue(new Promise<void>((r) => { answer = r; }));
      (notificationService.countUnread as ReturnType<typeof vi.fn>).mockResolvedValue({ unread_count: 2 });
      const user = userEvent.setup();
      render(
        <MemoryRouter>
          <Bell />
          <Notifications />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId('shell-count')).toHaveTextContent('2'));
      const button = await screen.findByRole('button', { name: 'Mark as read Deploy succeeded' });
      await user.click(button);
      await user.click(button);
      await act(async () => answer());
      expect(notificationService.markAsRead).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('shell-count')).toHaveTextContent('1');
    });

    it('moves focus to the Open link of the row after Mark as read', async () => {
      const user = userEvent.setup();
      open();
      await user.click(await screen.findByRole('button', { name: 'Mark as read Deploy succeeded' }));
      await waitFor(() => expect(screen.getByRole('link', { name: 'Open Deploy succeeded' })).toHaveFocus());
    });

    it('says so when Mark as read fails', async () => {
      (notificationService.markAsRead as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('down'));
      const user = userEvent.setup();
      open();
      await user.click(await screen.findByRole('button', { name: 'Mark as read Deploy succeeded' }));
      expect(await screen.findByText('Failed to mark the notification as read')).toBeInTheDocument();
    });

    it('has no Open on a row without a path', async () => {
      (notificationService.list as ReturnType<typeof vi.fn>).mockResolvedValue({
        notifications: triggerNotifications,
        total: triggerNotifications.length,
        unread_count: 0,
      });
      open();
      await screen.findByText('Stack stopped');
      expect(screen.queryByRole('link', { name: /^Open/ })).not.toBeInTheDocument();
    });
  });

  it('shares the unread count with the rest of the shell', async () => {
    const Bell = () => <span data-testid="shell-count">{useUnreadCount().unreadCount}</span>;
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Bell />
        <Notifications />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByTestId('shell-count')).toHaveTextContent('1'));
    await user.click(screen.getByRole('button', { name: 'Mark all as read' }));
    await waitFor(() => expect(screen.getByTestId('shell-count')).toHaveTextContent('0'));
  });

  it('ignores a list answer for a filter that is no longer selected', async () => {
    let answerAll!: (v: unknown) => void;
    const listMock = notificationService.list as ReturnType<typeof vi.fn>;
    listMock.mockImplementation((unread: boolean) =>
      unread
        ? Promise.resolve({ notifications: [], total: 0, unread_count: 0 })
        : new Promise((resolve) => { answerAll = resolve; }),
    );
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Notifications />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: /^unread/i }));
    expect(await screen.findByText('No unread notifications')).toBeInTheDocument();
    await act(async () => answerAll({ notifications: mockNotifications, total: 2, unread_count: 1 }));
    expect(screen.queryByText('Deploy succeeded')).not.toBeInTheDocument();
    expect(screen.getByText('No unread notifications')).toBeInTheDocument();
  });

  it('navigates to next page when pagination is clicked', async () => {
    // Return a larger total to enable pagination
    (notificationService.list as ReturnType<typeof vi.fn>).mockResolvedValue({
      notifications: mockNotifications,
      total: 50,
      unread_count: 10,
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Notifications />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Deploy succeeded')).toBeInTheDocument();
    });

    // Initial call: list(false, 25, 0)
    expect(notificationService.list).toHaveBeenCalledWith(false, 25, 0);

    // Click the next page button
    const nextPageButton = screen.getByRole('button', { name: 'Next' });
    await user.click(nextPageButton);

    await waitFor(() => {
      // Second page: list(false, 25, 25)
      expect(notificationService.list).toHaveBeenCalledWith(false, 25, 25);
    });
  });

  describe('capped total (#654)', () => {
    const listMock = () => notificationService.list as ReturnType<typeof vi.fn>;

    it('shows "of 1000+" for a capped count and pages forward', async () => {
      listMock().mockImplementation(
        async (_unread: boolean, _limit: number, offset: number) => ({
          notifications: mockNotifications,
          total: offset + 1000,
          total_capped: true,
          unread_count: 7,
        }),
      );
      const user = userEvent.setup();
      render(
        <MemoryRouter>
          <Notifications />
        </MemoryRouter>,
      );

      expect(await screen.findByText('1 to 25 of 1000+')).toBeInTheDocument();
      const next = screen.getByRole('button', { name: 'Next' });
      expect(next).toBeEnabled();

      await user.click(next);

      await waitFor(() => {
        expect(notificationService.list).toHaveBeenLastCalledWith(false, 25, 25);
      });
      expect(await screen.findByText('26 to 50 of 1025+')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
    });

    it('shows the exact count when the total is not capped', async () => {
      listMock().mockResolvedValue({
        notifications: mockNotifications,
        total: 30,
        total_capped: false,
        unread_count: 1,
      });
      render(
        <MemoryRouter>
          <Notifications />
        </MemoryRouter>,
      );

      expect(await screen.findByText('1 to 25 of 30')).toBeInTheDocument();
      expect(screen.queryByText(/of 30\+/)).not.toBeInTheDocument();
    });

    it('treats a response without total_capped as not capped', async () => {
      listMock().mockResolvedValue({
        notifications: mockNotifications,
        total: 1000,
        unread_count: 1,
      });
      render(
        <MemoryRouter>
          <Notifications />
        </MemoryRouter>,
      );

      expect(await screen.findByText('1 to 25 of 1000')).toBeInTheDocument();
      expect(screen.queryByText(/of 1000\+/)).not.toBeInTheDocument();
    });
  });

  describe('capped unread count (#654)', () => {
    const listMock = () => notificationService.list as ReturnType<typeof vi.fn>;
    const countMock = () => notificationService.countUnread as ReturnType<typeof vi.fn>;

    it('shows "Unread (1000+)" and clears it on mark all read', async () => {
      listMock().mockResolvedValue({
        notifications: mockNotifications,
        total: 1000,
        total_capped: true,
        unread_count: 1000,
        unread_count_capped: true,
      });
      countMock().mockResolvedValue({ unread_count: 1000, unread_count_capped: true });
      const user = userEvent.setup();
      render(
        <MemoryRouter>
          <Notifications />
        </MemoryRouter>,
      );

      expect(await screen.findByRole('button', { name: 'Unread (1000+)' })).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Mark all as read' }));

      expect(await screen.findByRole('button', { name: 'Unread' })).toBeInTheDocument();
      expect(screen.queryByText(/\+\)/)).not.toBeInTheDocument();
    });

    it('keeps the "+" when one notification is read', async () => {
      listMock().mockResolvedValue({
        notifications: mockNotifications,
        total: 1000,
        total_capped: true,
        unread_count: 1000,
        unread_count_capped: true,
      });
      countMock().mockResolvedValue({ unread_count: 1000, unread_count_capped: true });
      const user = userEvent.setup();
      render(
        <MemoryRouter>
          <Notifications />
        </MemoryRouter>,
      );

      await screen.findByRole('button', { name: 'Unread (1000+)' });
      await user.click(screen.getByRole('button', { name: `Mark as read ${mockNotifications[0].title}` }));

      expect(await screen.findByRole('button', { name: 'Unread (999+)' })).toBeInTheDocument();
    });

    it('shows the exact unread count without unread_count_capped', async () => {
      listMock().mockResolvedValue({
        notifications: mockNotifications,
        total: 30,
        unread_count: 1000,
      });
      countMock().mockResolvedValue({ unread_count: 1000 });
      render(
        <MemoryRouter>
          <Notifications />
        </MemoryRouter>,
      );

      expect(await screen.findByRole('button', { name: 'Unread (1000)' })).toBeInTheDocument();
    });
  });

  it('shows who did the action under each notification (#652)', async () => {
    (notificationService.list as ReturnType<typeof vi.fn>).mockResolvedValue({
      notifications: triggerNotifications,
      total: triggerNotifications.length,
      unread_count: 0,
    });
    render(
      <MemoryRouter>
        <Notifications />
      </MemoryRouter>,
    );

    const item = async (title: string) =>
      within((await screen.findByText(title)).closest('tr') as HTMLElement);
    expect((await item('Stack stopped')).getByText('by alice')).toBeInTheDocument();
    expect((await item('Stack created')).getByText('by you')).toBeInTheDocument();
    expect((await item('Stack expired')).getByText('by expiry')).toBeInTheDocument();
    expect((await item('Stack cleaned')).getByText('by a cleanup policy')).toBeInTheDocument();
    const old = await item('Old notification');
    expect(old.getByText('5m ago')).toBeInTheDocument();
    expect(old.queryByText(/^by /)).not.toBeInTheDocument();
  });

  it('shows no "by" line for notifications without a trigger', async () => {
    render(
      <MemoryRouter>
        <Notifications />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Deploy succeeded')).toBeInTheDocument();
    });
    expect(screen.queryByText(/^by /)).not.toBeInTheDocument();
  });
});
