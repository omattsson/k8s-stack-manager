import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import NotificationChannels from '../index';
import { NotificationProvider } from '../../../../context/NotificationContext';

vi.mock('../../../../api/client', () => ({
  notificationChannelService: {
    list: vi.fn(),
    create: vi.fn(),
    get: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    getSubscriptions: vi.fn(),
    updateSubscriptions: vi.fn(),
    test: vi.fn(),
    deliveryLogs: vi.fn(),
    eventTypes: vi.fn(),
  },
  userService: { list: vi.fn() },
  instanceService: { listAll: vi.fn() },
  definitionService: { listAll: vi.fn() },
  clusterService: { list: vi.fn() },
  teamService: { list: vi.fn() },
}));

const mockAuth = vi.hoisted(() => ({ role: 'devops' }));
vi.mock('../../../../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'me', username: 'me', role: mockAuth.role } }),
}));

import {
  notificationChannelService,
  userService,
  instanceService,
  definitionService,
  clusterService,
  teamService,
} from '../../../../api/client';

const mockChannels = [
  {
    id: 'ch1',
    name: 'slack-prod',
    webhook_url: 'https://hooks.slack.com/services/T00/B00/xxx',
    enabled: true,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    subscription_count: 3,
  },
  {
    id: 'ch2',
    name: 'teams-dev',
    webhook_url: 'https://outlook.office.com/webhook/abc',
    enabled: false,
    created_at: '2026-02-01T00:00:00Z',
    updated_at: '2026-02-01T00:00:00Z',
    subscription_count: 0,
  },
];

function renderPage() {
  return render(
    <MemoryRouter>
      <NotificationProvider>
        <NotificationChannels />
      </NotificationProvider>
    </MemoryRouter>
  );
}

describe('NotificationChannels Page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuth.role = 'devops';
    vi.mocked(userService.list).mockResolvedValue([
      { id: 'u1', username: 'alice', display_name: 'Alice', role: 'user', auth_provider: 'local', disabled: false, service_account: false, created_at: '', updated_at: '' },
    ]);
    vi.mocked(instanceService.listAll).mockResolvedValue([
      { id: 'i1', owner_id: 'u2', owner_username: 'bob', name: 'a', stack_definition_id: 'd1', namespace: 'n', branch: 'master', status: 'running', created_at: '', updated_at: '' },
      { id: 'i2', owner_id: 'u2', owner_username: 'bob', name: 'b', stack_definition_id: 'd1', namespace: 'n2', branch: 'master', status: 'running', created_at: '', updated_at: '' },
    ]);
    vi.mocked(definitionService.listAll).mockResolvedValue([
      { id: 'd1', name: 'Full stack' } as never,
    ]);
    vi.mocked(clusterService.list).mockResolvedValue([
      { id: 'c1', name: 'dev-cluster' } as never,
    ]);
    vi.mocked(teamService.list).mockResolvedValue([
      { id: 't1', name: 'ops' } as never,
    ]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows loading state initially', () => {
    (notificationChannelService.list as ReturnType<typeof vi.fn>).mockReturnValue(
      new Promise(() => {})
    );
    renderPage();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('renders channel table with data', async () => {
    (notificationChannelService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockChannels);
    renderPage();

    await waitFor(() => {
      expect(screen.getByText('slack-prod')).toBeInTheDocument();
      expect(screen.getByText('teams-dev')).toBeInTheDocument();
    });

    // Verify heading
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Notification channels');
    expect(screen.getByRole('button', { name: 'New channel' })).toBeInTheDocument();
  });

  it('shows a success toast when the Enabled switch changes', async () => {
    const user = userEvent.setup();
    (notificationChannelService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockChannels);
    vi.mocked(notificationChannelService.update).mockResolvedValue({ ...mockChannels[0], enabled: false });
    renderPage();

    const toggle = await screen.findByRole('switch', { name: 'Channel slack-prod enabled' });
    await user.click(toggle);

    await waitFor(() => {
      expect(notificationChannelService.update).toHaveBeenCalledWith('ch1', { enabled: false });
    });
    expect(await screen.findByText('Channel "slack-prod" is disabled')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Channel slack-prod enabled' })).not.toBeChecked();
  });

  it('shows an error toast and keeps the state when the Enabled switch fails', async () => {
    const user = userEvent.setup();
    (notificationChannelService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockChannels);
    vi.mocked(notificationChannelService.update).mockRejectedValue(new Error('Network error'));
    renderPage();

    const toggle = await screen.findByRole('switch', { name: 'Channel teams-dev enabled' });
    await user.click(toggle);

    expect(await screen.findByText(/failed to toggle channel/i)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Channel teams-dev enabled' })).not.toBeChecked();
  });

  it('shows empty state when no channels exist', async () => {
    (notificationChannelService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    renderPage();

    await waitFor(() => {
      expect(
        screen.getByText(/no notification channels configured/i)
      ).toBeInTheDocument();
    });
  });

  it('shows error state on API failure', async () => {
    (notificationChannelService.list as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('Network error')
    );
    renderPage();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText(/failed to load notification channels/i)).toBeInTheDocument();
    });
  });

  it('renders action buttons for each channel', async () => {
    (notificationChannelService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockChannels);
    renderPage();

    await waitFor(() => {
      expect(screen.getByText('slack-prod')).toBeInTheDocument();
    });

    // Edit, Test, and Delete buttons should exist for each channel.
    expect(screen.getByRole('button', { name: /edit slack-prod/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /test slack-prod/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /delete slack-prod/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /edit teams-dev/i })).toBeInTheDocument();
  });

  it('shows "All stacks" or a filter summary in the open row', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([
      mockChannels[0],
      { ...mockChannels[1], filters: { instance_name_patterns: ['rdbtest-*'], cluster_ids: ['c1'], team_ids: ['t1'] } },
    ]);
    vi.mocked(notificationChannelService.getSubscriptions).mockResolvedValue([]);
    vi.mocked(notificationChannelService.deliveryLogs).mockResolvedValue({ logs: [], total: 0 });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Show details slack-prod' }));
    expect(await screen.findByTestId('channel-filters-ch1')).toHaveTextContent('All stacks');
    await user.click(screen.getByRole('button', { name: 'Show details teams-dev' }));
    expect(await screen.findByTestId('channel-filters-ch2')).toHaveTextContent('Names: rdbtest-*; Clusters: 1; Teams: 1');
    expect(screen.queryByTestId('channel-filters-ch1')).not.toBeInTheDocument();
  });

  it('shows the host, format, event count and last delivery of each channel', async () => {
    const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
    vi.mocked(notificationChannelService.list).mockResolvedValue([
      { ...mockChannels[0], last_delivery_status: 'success', last_delivery_status_code: 200, last_delivery_at: fiveMinAgo },
      { ...mockChannels[1], webhook_url: 'https://pager.example.com', format: 'teams', subscription_count: 1,
        last_delivery_status: 'failed', last_delivery_status_code: 0, last_delivery_at: fiveMinAgo },
      { ...mockChannels[1], id: 'ch4', name: 'quiet', webhook_url: 'not a url', subscription_count: 0,
        last_delivery_status: null, last_delivery_status_code: null, last_delivery_at: null },
    ]);
    renderPage();

    const row1 = within(await screen.findByTestId('channel-row-ch1'));
    expect(row1.getByText('hooks.slack.com/…')).toBeInTheDocument();
    expect(screen.queryByText(/hooks\.slack\.com\/services/)).not.toBeInTheDocument();
    expect(row1.getByText('Generic JSON')).toBeInTheDocument();
    expect(row1.getByText('3 events')).toBeInTheDocument();
    expect(row1.getByText('200, 5m ago')).toBeInTheDocument();

    const row2 = within(screen.getByTestId('channel-row-ch2'));
    expect(row2.getByText('pager.example.com')).toBeInTheDocument();
    expect(row2.getByText('Microsoft Teams')).toBeInTheDocument();
    expect(row2.getByText('1 event')).toBeInTheDocument();
    expect(row2.getByText('Failed, 5m ago')).toBeInTheDocument();

    const row4 = within(screen.getByTestId('channel-row-ch4'));
    expect(row4.getByText('Invalid URL')).toBeInTheDocument();
    expect(row4.getByText('No events')).toBeInTheDocument();
    expect(row4.getByText('Never')).toBeInTheDocument();
  });

  it('opens a row with its events, stacks and recent deliveries', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([mockChannels[0]]);
    vi.mocked(notificationChannelService.getSubscriptions).mockResolvedValue(['deployment.success', 'deployment.error']);
    vi.mocked(notificationChannelService.deliveryLogs).mockResolvedValue({
      logs: [
        { id: 'l2', channel_id: 'ch1', channel_name: 'slack-prod', event_type: 'test', status: 'failed', status_code: 502, error_message: 'Bad gateway', created_at: '2026-12-01T10:00:00Z' },
        { id: 'l1', channel_id: 'ch1', channel_name: 'slack-prod', event_type: 'deployment.success', status: 'success', status_code: 200, created_at: '2026-12-01T09:00:00Z' },
      ],
      total: 2,
    });
    vi.mocked(notificationChannelService.eventTypes).mockResolvedValue(['deployment.success', 'deployment.error']);
    renderPage();

    const toggle = await screen.findByRole('button', { name: 'Show details slack-prod' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(screen.getByRole('button', { name: 'Hide details slack-prod' })).toHaveAttribute('aria-expanded', 'true');
    expect(notificationChannelService.deliveryLogs).toHaveBeenCalledWith('ch1', 20, 0);

    expect(await screen.findByText('Deployment succeeded, Deployment failed')).toBeInTheDocument();
    const deliveries = screen.getByRole('region', { name: 'Recent deliveries' });
    expect(within(deliveries).getByText('Test send')).toBeInTheDocument();
    expect(within(deliveries).getByText('Deployment succeeded')).toBeInTheDocument();
    expect(within(deliveries).getByText('502')).toBeInTheDocument();
    expect(within(deliveries).getByText('Bad gateway')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit events slack-prod' }));
    expect(await screen.findByRole('dialog', { name: 'Subscriptions: slack-prod' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(await screen.findByRole('button', { name: 'Hide details slack-prod' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Recent deliveries' })).not.toBeInTheDocument());
  });

  it('says so when an open row has no deliveries', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([mockChannels[1]]);
    vi.mocked(notificationChannelService.getSubscriptions).mockResolvedValue([]);
    vi.mocked(notificationChannelService.deliveryLogs).mockResolvedValue({ logs: [], total: 0 });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Show details teams-dev' }));
    expect(await screen.findByText('No deliveries yet.')).toBeInTheDocument();
    expect(screen.getAllByText('No events')).toHaveLength(2);
  });

  it('sends a test, disables Test while it runs and reloads the list', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([mockChannels[0]]);
    let finish: (v: { success: boolean; message: string }) => void = () => {};
    vi.mocked(notificationChannelService.test).mockReturnValue(new Promise((r) => { finish = r; }));
    renderPage();

    const test = await screen.findByRole('button', { name: 'Test slack-prod' });
    await user.click(test);
    // The busy button keeps the keyboard focus and names the progress.
    const busy = screen.getByRole('button', { name: 'Testing… slack-prod' });
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    expect(busy).toHaveFocus();
    await user.click(busy);
    expect(notificationChannelService.test).toHaveBeenCalledTimes(1);
    finish({ success: true, message: 'Test sent' });
    expect(await screen.findByText('Test sent')).toBeInTheDocument();
    await waitFor(() => expect(notificationChannelService.list).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Test slack-prod' })).not.toHaveAttribute('aria-disabled');
  });

  it('reloads the deliveries of the open row after a test', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([mockChannels[0]]);
    vi.mocked(notificationChannelService.getSubscriptions).mockResolvedValue([]);
    vi.mocked(notificationChannelService.deliveryLogs)
      .mockResolvedValueOnce({ logs: [], total: 0 })
      .mockResolvedValueOnce({
        logs: [{ id: 'l1', channel_id: 'ch1', channel_name: 'slack-prod', event_type: 'test', status: 'success', status_code: 200, created_at: '2026-12-01T10:00:00Z' }],
        total: 1,
      });
    vi.mocked(notificationChannelService.test).mockResolvedValue({ success: true, message: 'Test sent' });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Show details slack-prod' }));
    expect(await screen.findByText('No deliveries yet.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Test slack-prod' }));
    const deliveries = await screen.findByRole('region', { name: 'Recent deliveries' });
    expect(within(deliveries).getByText('Test send')).toBeInTheDocument();
    expect(notificationChannelService.deliveryLogs).toHaveBeenCalledTimes(2);
  });

  it('shows loading, not "No events", until the events arrive', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([mockChannels[0]]);
    let resolveEvents: (v: string[]) => void = () => {};
    vi.mocked(notificationChannelService.getSubscriptions).mockReturnValue(new Promise((r) => { resolveEvents = r; }));
    vi.mocked(notificationChannelService.deliveryLogs).mockResolvedValue({ logs: [], total: 0 });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Show details slack-prod' }));
    expect(screen.getByText('Loading events…')).toBeInTheDocument();
    expect(screen.queryByText('No events')).not.toBeInTheDocument();
    resolveEvents(['deployment.success']);
    expect(await screen.findByText('Deployment succeeded')).toBeInTheDocument();
  });

  it('says so when the deliveries fail to load', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([mockChannels[0]]);
    vi.mocked(notificationChannelService.getSubscriptions).mockResolvedValue([]);
    vi.mocked(notificationChannelService.deliveryLogs).mockRejectedValue(new Error('boom'));
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Show details slack-prod' }));
    expect(await screen.findByText('Could not load the deliveries.')).toBeInTheDocument();
    expect(screen.queryByText('No deliveries yet.')).not.toBeInTheDocument();
  });

  it('points Details at the open row with aria-controls', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([mockChannels[0]]);
    vi.mocked(notificationChannelService.getSubscriptions).mockResolvedValue([]);
    vi.mocked(notificationChannelService.deliveryLogs).mockResolvedValue({ logs: [], total: 0 });
    renderPage();

    const toggle = await screen.findByRole('button', { name: 'Show details slack-prod' });
    expect(toggle).not.toHaveAttribute('aria-controls');
    await user.click(toggle);
    const id = toggle.getAttribute('aria-controls');
    expect(id).toBeTruthy();
    expect(document.getElementById(id!)).toContainElement(screen.getByTestId('channel-filters-ch1'));
  });

  it('shows Unknown when the last delivery could not be read', async () => {
    vi.mocked(notificationChannelService.list).mockResolvedValue([
      { ...mockChannels[0], last_delivery_status: null, last_delivery_status_code: null, last_delivery_at: null, last_delivery_unknown: true },
    ]);
    renderPage();

    const row = within(await screen.findByTestId('channel-row-ch1'));
    expect(row.getByText('Unknown')).toBeInTheDocument();
    expect(row.queryByText('Never')).not.toBeInTheDocument();
  });

  it('creates a channel with filters from the Filters section', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([]);
    vi.mocked(notificationChannelService.create).mockResolvedValue({ ...mockChannels[0], warnings: [] });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'New channel' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^name/i), 'team-a');
    await user.type(within(dialog).getByLabelText(/webhook url/i), 'https://hooks.example.com/a');
    expect(within(dialog).getByText(/get the events of all stacks\./)).toBeInTheDocument();
    expect(within(dialog).getByText(/Events without a stack \(for example quota warnings\)/)).toBeInTheDocument();
    await user.type(within(dialog).getByLabelText(/stack name patterns/i), 'RdbTest-*{Enter}');

    // Devops users pick owners from the stack owners (GET /users is admin-only).
    await user.click(within(dialog).getByLabelText(/owners/i));
    await user.click(await screen.findByRole('option', { name: 'bob' }));
    await user.click(within(dialog).getByLabelText(/clusters/i));
    await user.click(await screen.findByRole('option', { name: 'dev-cluster' }));
    await user.click(within(dialog).getByLabelText(/stack teams/i));
    await user.click(await screen.findByRole('option', { name: 'ops' }));

    await user.click(within(dialog).getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      expect(notificationChannelService.create).toHaveBeenCalledWith({
        name: 'team-a',
        webhook_url: 'https://hooks.example.com/a',
        enabled: true,
        format: 'generic',
        filters: { instance_name_patterns: ['rdbtest-*'], owner_ids: ['u2'], cluster_ids: ['c1'], team_ids: ['t1'] },
      });
    });
    expect(userService.list).not.toHaveBeenCalled();
    expect(instanceService.listAll).toHaveBeenCalledTimes(1);
  });

  it('marks a channel whose last team filter was removed by a team delete', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([
      { ...mockChannels[1], filters: { emptied: true } },
    ]);
    vi.mocked(notificationChannelService.getSubscriptions).mockResolvedValue([]);
    vi.mocked(notificationChannelService.deliveryLogs).mockResolvedValue({ logs: [], total: 0 });
    renderPage();

    expect(await screen.findByText('No filters left')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show details teams-dev' }));
    expect(await screen.findByTestId('channel-filters-ch2')).toHaveTextContent(
      'No stacks: a deleted team was the last filter value. Add a filter value to get events again.',
    );
  });

  it('admins pick owners from all users', async () => {
    const user = userEvent.setup();
    mockAuth.role = 'admin';
    vi.mocked(notificationChannelService.list).mockResolvedValue([]);
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'New channel' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByLabelText(/owners/i));
    expect(await screen.findByRole('option', { name: 'Alice (alice)' })).toBeInTheDocument();
    expect(instanceService.listAll).not.toHaveBeenCalled();
  });

  it('edits the filters of a channel and shows unknown IDs as the ID', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([
      { ...mockChannels[0], filters: { cluster_ids: ['c1', 'gone-cluster'] } },
    ]);
    vi.mocked(notificationChannelService.update).mockResolvedValue({ ...mockChannels[0], warnings: ['cluster_ids: cluster gone-cluster does not exist'] });
    renderPage();

    await user.click(await screen.findByRole('button', { name: /edit slack-prod/i }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByRole('button', { name: 'dev-cluster' })).toBeInTheDocument();
    });
    expect(within(dialog).getByRole('button', { name: 'gone-cluster' })).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Update' }));

    await waitFor(() => {
      expect(notificationChannelService.update).toHaveBeenCalledWith('ch1', expect.objectContaining({
        filters: { cluster_ids: ['c1', 'gone-cluster'] },
      }));
    });
    expect(await screen.findByText(/saved with filter warnings/i)).toBeInTheDocument();
  });

  it('sends an empty filters object when all filters are removed', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([
      { ...mockChannels[0], filters: { instance_name_patterns: [] } },
    ]);
    vi.mocked(notificationChannelService.update).mockResolvedValue({ ...mockChannels[0] });
    renderPage();

    await user.click(await screen.findByRole('button', { name: /edit slack-prod/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Update' }));

    await waitFor(() => {
      expect(notificationChannelService.update).toHaveBeenCalledWith('ch1', expect.objectContaining({ filters: {} }));
    });
  });

  it('keeps an emptied channel emptied when it is saved without filter values', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([
      { ...mockChannels[0], enabled: false, filters: { emptied: true } },
    ]);
    vi.mocked(notificationChannelService.update).mockResolvedValue({ ...mockChannels[0] });
    renderPage();

    await user.click(await screen.findByRole('button', { name: /edit slack-prod/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/A deleted team was the last filter value/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Update' }));

    await waitFor(() => {
      expect(notificationChannelService.update).toHaveBeenCalledWith('ch1', expect.objectContaining({ filters: { emptied: true } }));
    });
  });

  it('shows the API error for an invalid pattern', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([]);
    vi.mocked(notificationChannelService.create).mockRejectedValue({
      response: { data: { error: 'Invalid filters: instance_name_patterns: "[" is not a valid pattern' } },
    });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'New channel' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^name/i), 'bad');
    await user.type(within(dialog).getByLabelText(/webhook url/i), 'https://hooks.example.com/a');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));

    expect(await within(dialog).findByText(/is not a valid pattern/i)).toBeInTheDocument();
  });

  it('shows the Format select with Generic JSON as the default', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([]);
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'New channel' }));
    const dialog = await screen.findByRole('dialog');
    const select = within(dialog).getByRole('combobox', { name: /format/i });
    expect(select).toHaveTextContent('Generic JSON');
    expect(within(dialog).getByText('Sends the stack manager event JSON.')).toBeInTheDocument();
  });

  it('sends format teams on create when Microsoft Teams is chosen', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([]);
    vi.mocked(notificationChannelService.create).mockResolvedValue({ ...mockChannels[1], format: 'teams' });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'New channel' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^name/i), 'teams-alerts');
    await user.type(within(dialog).getByLabelText(/webhook url/i), 'https://hooks.example.com/teams');
    await user.click(within(dialog).getByRole('combobox', { name: /format/i }));
    await user.click(await screen.findByRole('option', { name: 'Microsoft Teams (Adaptive Card)' }));
    expect(within(dialog).getByText(/post to a channel when a webhook request is received/i)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      expect(notificationChannelService.create).toHaveBeenCalledWith(expect.objectContaining({
        name: 'teams-alerts',
        format: 'teams',
      }));
    });
  });

  it('shows Microsoft Teams in the list and the stored format when editing', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([
      mockChannels[0],
      { ...mockChannels[1], format: 'teams' },
    ]);
    vi.mocked(notificationChannelService.update).mockResolvedValue({ ...mockChannels[1], format: 'generic' });
    renderPage();

    expect(await screen.findByText('Microsoft Teams')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /edit teams-dev/i }));
    const dialog = await screen.findByRole('dialog');
    const select = within(dialog).getByRole('combobox', { name: /format/i });
    expect(select).toHaveTextContent('Microsoft Teams (Adaptive Card)');

    await user.click(select);
    await user.click(await screen.findByRole('option', { name: 'Generic JSON' }));
    await user.click(within(dialog).getByRole('button', { name: 'Update' }));

    await waitFor(() => {
      expect(notificationChannelService.update).toHaveBeenCalledWith('ch2', expect.objectContaining({ format: 'generic' }));
    });
  });

  it('treats a channel without format as generic when editing', async () => {
    const user = userEvent.setup();
    vi.mocked(notificationChannelService.list).mockResolvedValue([mockChannels[0]]);
    vi.mocked(notificationChannelService.update).mockResolvedValue({ ...mockChannels[0] });
    renderPage();

    await user.click(await screen.findByRole('button', { name: /edit slack-prod/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('combobox', { name: /format/i })).toHaveTextContent('Generic JSON');
    expect(screen.queryByText('Teams')).not.toBeInTheDocument();
  });
  describe('secret and URL encryption states (#692)', () => {
    const unreadable = {
      ...mockChannels[0],
      id: 'ch3',
      name: 'broken',
      webhook_url: '',
      webhook_url_unreadable: true,
      secret_unreadable: true,
    };

    it('shows the API 400 message of a secret without encryption key verbatim', async () => {
      const user = userEvent.setup();
      const msg = 'A channel secret cannot be stored without KUBECONFIG_ENCRYPTION_KEY. Leave the secret empty, or set the key.';
      vi.mocked(notificationChannelService.list).mockResolvedValue([]);
      vi.mocked(notificationChannelService.create).mockRejectedValue({ response: { data: { error: msg } } });
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'New channel' }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText(/^name/i), 'x');
      await user.type(within(dialog).getByLabelText(/webhook url/i), 'https://hooks.example.com/a');
      await user.type(within(dialog).getByLabelText(/^secret/i), 's3cret');
      await user.click(within(dialog).getByRole('button', { name: 'Create' }));

      expect(await within(dialog).findByText(msg)).toBeInTheDocument();
    });

    it('refuses a URL longer than 2048 characters without calling the API', async () => {
      const user = userEvent.setup();
      vi.mocked(notificationChannelService.list).mockResolvedValue([]);
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'New channel' }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText(/^name/i), 'x');
      fireEvent.change(within(dialog).getByLabelText(/webhook url/i), {
        target: { value: 'https://hooks.example.com/' + 'a'.repeat(2048) },
      });
      await user.click(within(dialog).getByRole('button', { name: 'Create' }));

      expect(await within(dialog).findByText('Webhook URL must be at most 2048 characters')).toBeInTheDocument();
      expect(notificationChannelService.create).not.toHaveBeenCalled();
    });

    it('shows the API message of a too long URL', async () => {
      const user = userEvent.setup();
      vi.mocked(notificationChannelService.list).mockResolvedValue([]);
      vi.mocked(notificationChannelService.create).mockRejectedValue({
        response: { data: { error: 'Webhook URL must be at most 2048 characters' } },
      });
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'New channel' }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText(/^name/i), 'x');
      await user.type(within(dialog).getByLabelText(/webhook url/i), 'https://hooks.example.com/a');
      await user.click(within(dialog).getByRole('button', { name: 'Create' }));

      expect(await within(dialog).findByText('Webhook URL must be at most 2048 characters')).toBeInTheDocument();
    });

    it('marks unreadable channels in the list', async () => {
      vi.mocked(notificationChannelService.list).mockResolvedValue([unreadable]);
      renderPage();

      expect(await screen.findByText('Secret unreadable')).toBeInTheDocument();
      expect(screen.getByText('URL unreadable')).toBeInTheDocument();
      expect(screen.getByText('Cannot be read')).toBeInTheDocument();
    });

    it('does not mark normal channels', async () => {
      vi.mocked(notificationChannelService.list).mockResolvedValue([mockChannels[0]]);
      renderPage();

      await screen.findByText('slack-prod');
      expect(screen.queryByText('Secret unreadable')).not.toBeInTheDocument();
      expect(screen.queryByText('URL unreadable')).not.toBeInTheDocument();
    });

    it('warns in the edit dialog and omits the empty URL from the PUT', async () => {
      const user = userEvent.setup();
      vi.mocked(notificationChannelService.list).mockResolvedValue([unreadable]);
      vi.mocked(notificationChannelService.update).mockResolvedValue({ ...unreadable });
      renderPage();

      await user.click(await screen.findByRole('button', { name: /edit broken/i }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('The stored webhook URL cannot be decrypted. Enter the URL again to repair the channel.')).toBeInTheDocument();
      expect(within(dialog).getByText('The stored secret cannot be decrypted. Deliveries fail until you set the secret again or remove it.')).toBeInTheDocument();
      expect(within(dialog).getByLabelText(/webhook url/i)).toHaveValue('');

      await user.click(within(dialog).getByLabelText('Enabled'));
      await user.click(within(dialog).getByRole('button', { name: 'Update' }));

      await waitFor(() => expect(notificationChannelService.update).toHaveBeenCalledTimes(1));
      const payload = vi.mocked(notificationChannelService.update).mock.calls[0][1];
      expect(payload).not.toHaveProperty('webhook_url');
      expect(payload).toMatchObject({ name: 'broken', enabled: false });
    });

    it('sends the new URL and secret to repair an unreadable channel', async () => {
      const user = userEvent.setup();
      vi.mocked(notificationChannelService.list).mockResolvedValue([unreadable]);
      vi.mocked(notificationChannelService.update).mockResolvedValue({ ...unreadable });
      renderPage();

      await user.click(await screen.findByRole('button', { name: /edit broken/i }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText(/webhook url/i), 'https://hooks.example.com/new');
      await user.type(within(dialog).getByLabelText(/^secret/i), 'fresh');
      await user.click(within(dialog).getByRole('button', { name: 'Update' }));

      await waitFor(() => expect(notificationChannelService.update).toHaveBeenCalledTimes(1));
      expect(vi.mocked(notificationChannelService.update).mock.calls[0][1]).toMatchObject({
        webhook_url: 'https://hooks.example.com/new',
        secret: 'fresh',
      });
    });

    it('sends an empty secret when Remove secret is chosen', async () => {
      const user = userEvent.setup();
      vi.mocked(notificationChannelService.list).mockResolvedValue([unreadable]);
      vi.mocked(notificationChannelService.update).mockResolvedValue({ ...unreadable });
      renderPage();

      await user.click(await screen.findByRole('button', { name: /edit broken/i }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText(/webhook url/i), 'https://hooks.example.com/new');
      await user.click(within(dialog).getByRole('checkbox', { name: /remove secret/i }));
      expect(within(dialog).getByLabelText(/^secret/i)).toBeDisabled();
      await user.click(within(dialog).getByRole('button', { name: 'Update' }));

      await waitFor(() => expect(notificationChannelService.update).toHaveBeenCalledTimes(1));
      const payload = vi.mocked(notificationChannelService.update).mock.calls[0][1];
      expect(payload).toHaveProperty('secret', '');
    });

    it('sends no secret key when nothing is typed and Remove is not chosen', async () => {
      const user = userEvent.setup();
      vi.mocked(notificationChannelService.list).mockResolvedValue([unreadable]);
      vi.mocked(notificationChannelService.update).mockResolvedValue({ ...unreadable });
      renderPage();

      await user.click(await screen.findByRole('button', { name: /edit broken/i }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText(/webhook url/i), 'https://hooks.example.com/new');
      await user.click(within(dialog).getByRole('button', { name: 'Update' }));

      await waitFor(() => expect(notificationChannelService.update).toHaveBeenCalledTimes(1));
      expect(vi.mocked(notificationChannelService.update).mock.calls[0][1]).not.toHaveProperty('secret');
    });

    it('offers Remove secret for a readable channel in edit mode, not in create mode', async () => {
      const user = userEvent.setup();
      vi.mocked(notificationChannelService.list).mockResolvedValue([mockChannels[0]]);
      vi.mocked(notificationChannelService.update).mockResolvedValue({ ...mockChannels[0] });
      renderPage();

      await user.click(await screen.findByRole('button', { name: /edit slack-prod/i }));
      let dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('checkbox', { name: /remove secret/i }));
      await user.click(within(dialog).getByRole('button', { name: 'Update' }));
      await waitFor(() => expect(notificationChannelService.update).toHaveBeenCalledTimes(1));
      expect(vi.mocked(notificationChannelService.update).mock.calls[0][1]).toHaveProperty('secret', '');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      await user.click(screen.getByRole('button', { name: 'New channel' }));
      dialog = await screen.findByRole('dialog');
      expect(within(dialog).queryByRole('checkbox', { name: /remove secret/i })).not.toBeInTheDocument();
    });

    it('counts code points, not UTF-16 units, for the URL length', async () => {
      const user = userEvent.setup();
      vi.mocked(notificationChannelService.list).mockResolvedValue([]);
      vi.mocked(notificationChannelService.create).mockResolvedValue({ ...mockChannels[0] });
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'New channel' }));
      const dialog = await screen.findByRole('dialog');
      await user.type(within(dialog).getByLabelText(/^name/i), 'x');
      fireEvent.change(within(dialog).getByLabelText(/webhook url/i), {
        target: { value: 'https://hooks.example.com/' + '\u{1F600}'.repeat(1100) },
      });
      await user.click(within(dialog).getByRole('button', { name: 'Create' }));

      await waitFor(() => expect(notificationChannelService.create).toHaveBeenCalledTimes(1));
    });

    it('still requires the URL when editing a normal channel', async () => {
      const user = userEvent.setup();
      vi.mocked(notificationChannelService.list).mockResolvedValue([mockChannels[0]]);
      renderPage();

      await user.click(await screen.findByRole('button', { name: /edit slack-prod/i }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).queryByText(/cannot be decrypted/i)).not.toBeInTheDocument();
      await user.clear(within(dialog).getByLabelText(/webhook url/i));
      await user.click(within(dialog).getByRole('button', { name: 'Update' }));

      expect((await within(dialog).findAllByText('Webhook URL is required')).length).toBeGreaterThan(0);
      expect(notificationChannelService.update).not.toHaveBeenCalled();
    });
  });
});
