import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render as rtlRender, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { UnreadCountProvider } from '../../../context/UnreadCountContext';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import NotificationCenter from '../index';

const mockNavigate = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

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

vi.mock('../../../context/NotificationContext', () => ({
  useNotification: vi.fn().mockReturnValue({
    showInfo: vi.fn(),
    showSuccess: vi.fn(),
    showError: vi.fn(),
    showWarning: vi.fn(),
  }),
}));

vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', username: 'me', role: 'user' } }),
}));

import { notificationService } from '../../../api/client';

const render = (ui: ReactElement) => rtlRender(<UnreadCountProvider>{ui}</UnreadCountProvider>);

const mockNotifications = [
  {
    id: 'n1',
    user_id: 'u1',
    type: 'deployment.success',
    title: 'Deploy succeeded',
    message: 'Instance my-stack deployed',
    is_read: false,
    entity_type: 'stack_instance',
    entity_id: 'inst-1',
    created_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  },
  {
    id: 'n2',
    user_id: 'u1',
    type: 'deployment.error',
    title: 'Deploy failed',
    message: 'Instance bad-stack failed',
    is_read: true,
    entity_type: 'stack_instance',
    entity_id: 'inst-2',
    created_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
  },
];

const triggerNotifications = [
  { id: 't1', trigger: { type: 'user', id: 'u2', name: 'alice' }, title: 'Stack stopped' },
  { id: 't2', trigger: { type: 'user', id: 'u1', name: 'me' }, title: 'Stack created' },
  { id: 't3', trigger: { type: 'ttl' }, title: 'Stack expired' },
  { id: 't4', trigger: { type: 'cleanup-policy', id: 'p1', name: 'nightly' }, title: 'Stack cleaned' },
  { id: 't5', title: 'Old notification' },
].map((n) => ({
  user_id: 'u1',
  type: 'deployment.stopped',
  message: `Message of ${n.id}`,
  is_read: true,
  created_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  ...n,
}));

describe('NotificationCenter', () => {
  beforeEach(() => {
    (notificationService.countUnread as ReturnType<typeof vi.fn>).mockResolvedValue({ unread_count: 3 });
    (notificationService.list as ReturnType<typeof vi.fn>).mockResolvedValue({
      notifications: mockNotifications,
      total: 2,
      unread_count: 1,
    });
    (notificationService.markAsRead as ReturnType<typeof vi.fn>).mockResolvedValue({});
    (notificationService.markAllAsRead as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders the bell icon button', () => {
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );
    expect(screen.getByRole('button', { name: /^notifications/i })).toBeInTheDocument();
  });

  it('fetches and displays unread count badge', async () => {
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(notificationService.countUnread).toHaveBeenCalled();
    });
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  // WCAG 2.5.3: the visible badge number must be part of the name.
  it('puts the number of the badge in the name of the button', async () => {
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('button', { name: 'Notifications, 3 new' })).toBeInTheDocument();
  });

  it('names the button "Notifications" when nothing is unread', async () => {
    (notificationService.countUnread as ReturnType<typeof vi.fn>).mockResolvedValue({ unread_count: 0 });
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );
    await waitFor(() => expect(notificationService.countUnread).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeInTheDocument();
  });

  it('names the rail bell with its badge text over 99', async () => {
    (notificationService.countUnread as ReturnType<typeof vi.fn>).mockResolvedValue({
      unread_count: 1000,
      unread_count_capped: true,
    });
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );
    // WCAG 2.5.3: the rail shows "99+", so its name says "99+" too.
    expect(await screen.findByRole('button', { name: 'Notifications, 99+ new' })).toBeInTheDocument();
    expect(screen.getByText('99+')).toBeInTheDocument();
  });

  it('shows "Notifications" and "3 new" as text in the row variant', async () => {
    render(
      <MemoryRouter>
        <NotificationCenter variant="row" />
      </MemoryRouter>,
    );
    // The name comes from the visible text (WCAG 2.5.3), so no aria-label.
    const row = await screen.findByRole('button', { name: /^Notifications\s*3 new$/ });
    expect(within(row).getByText('Notifications')).toBeVisible();
    expect(within(row).getByText('3 new')).toBeVisible();
  });

  it('keeps the bar bell 44 px wide when nothing is unread', async () => {
    (notificationService.countUnread as ReturnType<typeof vi.fn>).mockResolvedValue({ unread_count: 0 });
    render(
      <MemoryRouter>
        <NotificationCenter variant="bar" />
      </MemoryRouter>,
    );
    await waitFor(() => expect(notificationService.countUnread).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Notifications' })).toHaveStyle({ minWidth: '44px' });
  });

  it('shows "150 new" as text in the bar variant', async () => {
    (notificationService.countUnread as ReturnType<typeof vi.fn>).mockResolvedValue({ unread_count: 150 });
    render(
      <MemoryRouter>
        <NotificationCenter variant="bar" />
      </MemoryRouter>,
    );
    const button = await screen.findByRole('button', { name: 'Notifications, 150 new' });
    expect(within(button).getByText('150 new')).toBeVisible();
  });

  it('opens the popover from the row variant', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <NotificationCenter variant="row" />
      </MemoryRouter>,
    );
    await user.click(await screen.findByRole('button', { name: /^notifications/i }));
    expect(await screen.findByText('Deploy succeeded')).toBeInTheDocument();
  });

  it('opens popover with notifications on click', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: /^notifications/i }));

    await waitFor(() => {
      expect(screen.getByText('Notifications')).toBeInTheDocument();
      expect(screen.getByText('Deploy succeeded')).toBeInTheDocument();
      expect(screen.getByText('Deploy failed')).toBeInTheDocument();
    });
  });

  it('shows empty state when there are no notifications', async () => {
    (notificationService.list as ReturnType<typeof vi.fn>).mockResolvedValue({
      notifications: [],
      total: 0,
      unread_count: 0,
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: /^notifications/i }));

    await waitFor(() => {
      expect(screen.getByText('No notifications yet')).toBeInTheDocument();
    });
  });

  it('calls markAllAsRead when "Mark all read" button is clicked', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: /^notifications/i }));

    await waitFor(() => {
      expect(screen.getByText('Mark all read')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /mark all read/i }));

    await waitFor(() => {
      expect(notificationService.markAllAsRead).toHaveBeenCalled();
    });
  });

  it('shows "View all notifications" link', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: /^notifications/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /view all notifications/i })).toBeInTheDocument();
    });
  });

  it('handles error in countUnread gracefully', async () => {
    (notificationService.countUnread as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network'));

    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );

    // Should not crash, bell button still visible
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^notifications/i })).toBeInTheDocument();
    });
  });

  it('calls markAsRead when an unread notification is clicked', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: /^notifications/i }));

    await waitFor(() => {
      expect(screen.getByText('Deploy succeeded')).toBeInTheDocument();
    });

    // Click the unread notification (n1)
    await user.click(screen.getByText('Deploy succeeded'));

    await waitFor(() => {
      expect(notificationService.markAsRead).toHaveBeenCalledWith('n1');
    });
  });

  // The resting tint of an unread row is action.hover, so its hover colour must be another one (#760).
  it('gives an unread row a hover colour that differs from its resting tint', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );
    await user.click(screen.getByRole('button', { name: /^notifications/i }));
    const row = (await screen.findByText('Deploy succeeded')).closest('[role=button]') as HTMLElement;
    const rules = Array.from(document.styleSheets).flatMap((sheet) => Array.from(sheet.cssRules)).map((r) => r.cssText);
    const classes = Array.from(row.classList).filter((c) => c.startsWith('css-'));
    const color = (suffix: string) => rules.filter((r) => classes.some((c) => r.startsWith(`.${c}${suffix}`))).join(' ');
    const hover = color(':hover');
    expect(hover, 'the unread row has a hover rule').toMatch(/background-color/);
    expect(hover).toContain('rgba(0, 0, 0, 0.12)');
    expect(getComputedStyle(row).backgroundColor).toBe('rgba(0, 0, 0, 0.04)');
  });

  it('navigates to entity URL when notification is clicked', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: /^notifications/i }));

    await waitFor(() => {
      expect(screen.getByText('Deploy succeeded')).toBeInTheDocument();
    });

    // Click notification with entity_type 'stack_instance' and entity_id 'inst-1'
    await user.click(screen.getByText('Deploy succeeded'));

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/stack-instances/inst-1');
    });
  });

  it('does not call markAsRead when an already-read notification is clicked', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: /^notifications/i }));

    await waitFor(() => {
      expect(screen.getByText('Deploy failed')).toBeInTheDocument();
    });

    // Click the already-read notification (n2, is_read: true)
    await user.click(screen.getByText('Deploy failed'));

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/stack-instances/inst-2');
    });

    // markAsRead should NOT have been called for an already-read notification
    expect(notificationService.markAsRead).not.toHaveBeenCalled();
  });

  it('shows who did the action under each notification (#652)', async () => {
    (notificationService.list as ReturnType<typeof vi.fn>).mockResolvedValue({
      notifications: triggerNotifications,
      total: triggerNotifications.length,
      unread_count: 0,
    });
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: /^notifications/i }));

    const item = async (title: string) =>
      within((await screen.findByText(title)).closest('li') as HTMLElement);
    expect((await item('Stack stopped')).getByText('by alice')).toBeInTheDocument();
    expect((await item('Stack created')).getByText('by you')).toBeInTheDocument();
    expect((await item('Stack expired')).getByText('by expiry')).toBeInTheDocument();
    expect((await item('Stack cleaned')).getByText('by Cleanup policy nightly')).toBeInTheDocument();
    const old = await item('Old notification');
    expect(old.getByText('5m ago')).toBeInTheDocument();
    expect(old.queryByText(/^by /)).not.toBeInTheDocument();
  });

  it('shows no "by" line for notifications without a trigger', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <NotificationCenter />
      </MemoryRouter>,
    );

    await user.click(screen.getByRole('button', { name: /^notifications/i }));

    await waitFor(() => {
      expect(screen.getByText('Deploy succeeded')).toBeInTheDocument();
    });
    expect(screen.queryByText(/^by /)).not.toBeInTheDocument();
  });
});
