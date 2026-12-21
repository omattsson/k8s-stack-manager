import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import CleanupPolicies from '../index';
import { NotificationProvider } from '../../../context/NotificationContext';

vi.mock('../../../api/client', () => ({
  cleanupPolicyService: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    run: vi.fn(),
  },
  clusterService: {
    list: vi.fn(),
  },
}));

import { cleanupPolicyService, clusterService } from '../../../api/client';

const mockClusters = [
  {
    id: 'c1',
    name: 'production',
    description: 'Prod cluster',
    api_server_url: 'https://prod:6443',
    region: 'westeurope',
    health_status: 'healthy' as const,
    is_default: true,
    max_namespaces: 50,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
];

const mockPolicies = [
  {
    id: 'p1',
    name: 'Idle Cleanup',
    cluster_id: 'all',
    action: 'stop',
    condition: 'idle_days:7',
    schedule: '0 2 * * *',
    enabled: true,
    dry_run: false,
    last_run_at: '2026-03-20T02:00:00Z',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-03-20T02:00:00Z',
  },
  {
    id: 'p2',
    name: 'TTL Enforcer',
    cluster_id: 'c1',
    action: 'clean',
    condition: 'ttl_expired',
    schedule: '*/30 * * * *',
    enabled: false,
    dry_run: true,
    last_run_at: null,
    created_at: '2026-02-01T00:00:00Z',
    updated_at: '2026-02-01T00:00:00Z',
  },
];

describe('CleanupPolicies Page', () => {
  beforeEach(() => {
    (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockPolicies);
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('shows loading state', () => {
    (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    (clusterService.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));

    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Cleanup policies' })).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('renders policy table with data', async () => {
    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Idle Cleanup')).toBeInTheDocument();
    });

    expect(screen.getByText('TTL Enforcer')).toBeInTheDocument();
    expect(screen.getByText('All clusters')).toBeInTheDocument();
    expect(screen.getByText('production')).toBeInTheDocument();
    expect(screen.getByText('Idle for 7 days')).toBeInTheDocument();
    expect(screen.getByText('Expired')).toBeInTheDocument();
    expect(screen.getByText('Stops')).toBeInTheDocument();
    expect(screen.getByText('Cleans namespace')).toBeInTheDocument();
    expect(screen.getByText('Live')).toBeInTheDocument();
    expect(screen.getByText('Disabled')).toBeInTheDocument();
    expect(screen.getByText('Never')).toBeInTheDocument();
  });

  it('opens create dialog', async () => {
    const user = userEvent.setup();
    (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    await user.click(screen.getAllByRole('button', { name: 'New policy' })[0]);

    expect(screen.getByRole('dialog', { name: 'New policy' })).toBeInTheDocument();
    expect(screen.getByLabelText(/^Name/)).toBeInTheDocument();
  });

  it('creates a new policy via the dialog', async () => {
    const user = userEvent.setup();
    (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (cleanupPolicyService.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'p3', name: 'New Policy', cluster_id: 'all', action: 'stop',
      condition: 'idle_days:3', schedule: '0 0 * * *', enabled: true, dry_run: false,
      last_run_at: null, created_at: '', updated_at: '',
    });

    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    await user.click(screen.getAllByRole('button', { name: 'New policy' })[0]);
    expect(screen.getByRole('dialog', { name: 'New policy' })).toBeInTheDocument();
    // A new policy starts as Disabled, with a hint
    expect(screen.getByRole('combobox', { name: 'Mode' })).toHaveTextContent('Disabled');
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByTestId('policy-enabled-hint')).toHaveTextContent(
      'A new policy starts as Disabled. Use Run to see which stacks match. Then set the mode.',
    );

    // Fill in name
    const nameInput = screen.getByLabelText(/^Name/);
    await user.type(nameInput, 'New Policy');

    // Fill in schedule
    const scheduleInput = screen.getByLabelText(/Schedule \(Cron\)/i);
    await user.clear(scheduleInput);
    await user.type(scheduleInput, '0 0 * * *');

    // Click create
    await user.click(screen.getByRole('button', { name: /^create$/i }));

    await waitFor(() => {
      expect(cleanupPolicyService.create).toHaveBeenCalledWith(expect.objectContaining({ enabled: false, dry_run: true }));
    });
  });

  it('opens edit dialog with pre-populated data', async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Idle Cleanup')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /edit idle cleanup/i }));

    expect(screen.getByRole('dialog', { name: 'Edit Idle Cleanup' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('Idle Cleanup')).toBeInTheDocument();
    expect(screen.getByDisplayValue('0 2 * * *')).toBeInTheDocument();
  });

  it('updates edited policy', async () => {
    const user = userEvent.setup();
    (cleanupPolicyService.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...mockPolicies[0], name: 'Updated Cleanup',
    });

    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Idle Cleanup')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /edit idle cleanup/i }));

    const nameInput = screen.getByDisplayValue('Idle Cleanup');
    await user.clear(nameInput);
    await user.type(nameInput, 'Updated Cleanup');

    await user.click(screen.getByRole('button', { name: /^update$/i }));

    await waitFor(() => {
      expect(cleanupPolicyService.update).toHaveBeenCalledWith('p1', expect.objectContaining({
        name: 'Updated Cleanup',
      }));
    });
  });

  const renderPage = () =>
    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

  describe('design A (#838)', () => {
    const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;

    it('shows the page header without a breadcrumb', async () => {
      renderPage();
      await screen.findByText('Idle Cleanup');
      expect(screen.getByRole('heading', { level: 1, name: 'Cleanup policies' })).toBeInTheDocument();
      expect(screen.getByText('Rules that stop or delete stacks on a schedule, so clusters do not fill up.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'New policy' })).toBeInTheDocument();
      expect(screen.queryByRole('navigation')).toBeNull();
    });

    it('shows the columns in a labelled region, with no switches', async () => {
      renderPage();
      await screen.findByText('Idle Cleanup');
      const region = screen.getByRole('region', { name: 'Cleanup policies' });
      expect(within(region).getAllByRole('columnheader').map((h) => h.textContent))
        .toEqual(['Policy', 'Does', 'When', 'Schedule', 'Mode', 'Last run', 'Actions']);
      expect(within(region).queryByRole('switch')).toBeNull();
      expect(within(region).queryByRole('checkbox')).toBeNull();
    });

    it('shows the cluster under the name and the mode as a chip', async () => {
      renderPage();
      await screen.findByText('Idle Cleanup');
      expect(within(rowOf('Idle Cleanup')).getByText('All clusters')).toBeInTheDocument();
      expect(within(rowOf('TTL Enforcer')).getByText('production')).toBeInTheDocument();
      expect(within(rowOf('Idle Cleanup')).getByText('Live').closest('[data-tone]')).toHaveAttribute('data-tone', 'ok');
      expect(within(rowOf('TTL Enforcer')).getByText('Disabled').closest('[data-tone]')).toHaveAttribute('data-tone', 'neutral');
    });

    it('shows Dry run for an enabled policy in dry-run mode', async () => {
      (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...mockPolicies[1], enabled: true }]);
      renderPage();
      await screen.findByText('TTL Enforcer');
      expect(within(rowOf('TTL Enforcer')).getByText('Dry run').closest('[data-tone]')).toHaveAttribute('data-tone', 'warning');
    });

    it('shows the last run as a time', async () => {
      renderPage();
      await screen.findByText('Idle Cleanup');
      const time = rowOf('Idle Cleanup').querySelector('time');
      expect(time).toHaveAttribute('dateTime', '2026-03-20T02:00:00Z');
      expect(time).toHaveTextContent(
        new Date('2026-03-20T02:00:00Z').toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }),
      );
    });

    it('shows the cron text and UTC in the schedule tooltip', async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByText('Idle Cleanup');
      await user.hover(screen.getByText('Daily 02:00'));
      expect(await screen.findByRole('tooltip')).toHaveTextContent('0 2 * * * (UTC)');
    });

    it('has text row actions', async () => {
      renderPage();
      await screen.findByText('Idle Cleanup');
      expect(screen.getByRole('button', { name: 'Run Idle Cleanup' })).toHaveTextContent('Run');
      expect(screen.getByRole('button', { name: 'Edit Idle Cleanup' })).toHaveTextContent('Edit');
      expect(screen.getByRole('button', { name: 'Delete Idle Cleanup' })).toHaveTextContent('Delete');
    });

    it('names the empty state and offers New policy', async () => {
      const user = userEvent.setup();
      (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      renderPage();
      expect(await screen.findByRole('heading', { level: 2, name: 'No cleanup policies' })).toBeInTheDocument();
      const buttons = screen.getAllByRole('button', { name: 'New policy' });
      expect(buttons).toHaveLength(2);
      await user.click(buttons[1]);
      expect(await screen.findByRole('dialog', { name: 'New policy' })).toBeInTheDocument();
    });

    it.each([
      ['p1', 'Idle Cleanup', 'Dry run', { enabled: true, dry_run: true }],
      ['p2', 'TTL Enforcer', 'Live', { enabled: true, dry_run: false }],
      ['p1', 'Idle Cleanup', 'Disabled', { enabled: false, dry_run: false }],
      ['p2', 'TTL Enforcer', 'Disabled', { enabled: false, dry_run: true }],
    ] as const)('saves %s with Mode %s', async (id, name, mode, fields) => {
      const user = userEvent.setup();
      (cleanupPolicyService.update as ReturnType<typeof vi.fn>).mockResolvedValue({});
      renderPage();
      await screen.findByText(name);
      await user.click(screen.getByRole('button', { name: `Edit ${name}` }));
      const dialog = await screen.findByRole('dialog', { name: `Edit ${name}` });
      await user.click(within(dialog).getByRole('combobox', { name: 'Mode' }));
      await user.click(screen.getByRole('option', { name: mode }));
      await user.click(within(dialog).getByRole('button', { name: 'Update' }));
      await waitFor(() => {
        expect(cleanupPolicyService.update).toHaveBeenCalledWith(id, expect.objectContaining(fields));
      });
    });

    it('keeps the row mounted on refresh and focuses Edit after a save', async () => {
      const user = userEvent.setup();
      (cleanupPolicyService.update as ReturnType<typeof vi.fn>).mockResolvedValue({});
      renderPage();
      await screen.findByText('Idle Cleanup');
      const before = rowOf('Idle Cleanup');
      await user.click(screen.getByRole('button', { name: 'Edit Idle Cleanup' }));
      const dialog = await screen.findByRole('dialog');
      let release: (v: typeof mockPolicies) => void = () => {};
      (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise((r) => { release = r; }));
      await user.click(within(dialog).getByRole('button', { name: 'Update' }));
      await waitFor(() => expect(cleanupPolicyService.list).toHaveBeenCalledTimes(2));
      expect(before).toBeInTheDocument();
      release(mockPolicies);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Edit Idle Cleanup' })).toHaveFocus());
      expect(rowOf('Idle Cleanup')).toBe(before);
    });
  });

  it('shows delete confirmation and deletes policy', async () => {
    const user = userEvent.setup();
    (cleanupPolicyService.delete as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Idle Cleanup')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /delete idle cleanup/i }));

    // Confirmation dialog
    await waitFor(() => {
      expect(screen.getByText(/delete policy/i)).toBeInTheDocument();
    });
    expect(within(screen.getByRole('dialog')).getByText(/idle cleanup/i, { selector: 'p strong, p' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: /^delete$/i }));

    await waitFor(() => {
      expect(cleanupPolicyService.delete).toHaveBeenCalledWith('p1');
    });
  });

  it('shows run results dialog on Run Now', async () => {
    const user = userEvent.setup();
    (cleanupPolicyService.run as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        instance_id: 'i1',
        instance_name: 'my-stack',
        namespace: 'stack-my-stack-user1',
        action: 'stop',
        status: 'dry_run',
      },
    ]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Idle Cleanup')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /run idle cleanup/i }));

    expect(screen.getByText(/Run Policy: Idle Cleanup/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /dry run/i }));

    await waitFor(() => {
      expect(screen.getByText('my-stack')).toBeInTheDocument();
    });

    expect(screen.getByText('stack-my-stack-user1')).toBeInTheDocument();
    expect(screen.getByText('dry_run')).toBeInTheDocument();
    expect(cleanupPolicyService.run).toHaveBeenCalledWith('p1', true);
  });

  it('runs policy with Execute button (non-dry-run)', async () => {
    const user = userEvent.setup();
    (cleanupPolicyService.run as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        instance_id: 'i1',
        instance_name: 'my-stack',
        namespace: 'stack-my-stack-user1',
        action: 'stop',
        status: 'success',
      },
    ]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Idle Cleanup')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /run idle cleanup/i }));
    await user.click(screen.getByRole('button', { name: /live run/i }));

    await waitFor(() => {
      expect(cleanupPolicyService.run).toHaveBeenCalledWith('p1', false);
    });
  });

  it('shows run error when run fails', async () => {
    const user = userEvent.setup();
    (cleanupPolicyService.run as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Run failed'));

    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Idle Cleanup')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /run idle cleanup/i }));
    await user.click(screen.getByRole('button', { name: /dry run/i }));

    await waitFor(() => {
      expect(screen.getByText(/failed to run/i)).toBeInTheDocument();
    });
  });

  it('shows error state', async () => {
    (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network error'));
    (clusterService.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network error'));

    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Failed to load cleanup policies')).toBeInTheDocument();
    });
  });

  it('shows empty state when no policies exist', async () => {
    (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    expect(screen.getByRole('heading', { level: 2, name: 'No cleanup policies' })).toBeInTheDocument();
  });

  it('displays cron schedule description', async () => {
    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Idle Cleanup')).toBeInTheDocument();
    });

    expect(screen.getByText('Daily 02:00')).toBeInTheDocument();
    // No words for every 30 minutes: the cron text shows as written.
    expect(screen.getByText('*/30 * * * *')).toBeInTheDocument();
  });

  it('shows stopped condition display', async () => {
    (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        ...mockPolicies[0],
        condition: 'status:stopped,age_days:14',
      },
    ]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Status is stopped and created more than 14 days ago')).toBeInTheDocument();
    });
  });

  it('closes create dialog on cancel', async () => {
    const user = userEvent.setup();
    (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    await user.click(screen.getAllByRole('button', { name: 'New policy' })[0]);
    expect(screen.getByRole('dialog', { name: 'New policy' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /cancel/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('validates name is required on save', async () => {
    const user = userEvent.setup();
    (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <CleanupPolicies />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    await user.click(screen.getAllByRole('button', { name: 'New policy' })[0]);

    // Try to create without name
    await user.click(screen.getByRole('button', { name: /^create$/i }));

    await waitFor(() => {
      expect(screen.getByText(/name is required/i)).toBeInTheDocument();
    });
  });

  describe('stopped_days and age_days conditions', () => {
    const renderPage = () =>
      render(
        <MemoryRouter>
          <NotificationProvider>
            <CleanupPolicies />
          </NotificationProvider>
        </MemoryRouter>,
      );

    it.each([
      ['stopped_days:3', 'Stopped for 3 days'],
      ['age_days:30', 'Created more than 30 days ago'],
    ])('shows %s as "%s"', async (condition, label) => {
      (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...mockPolicies[0], condition }]);
      renderPage();
      expect(await screen.findByText(label)).toBeInTheDocument();
    });

    it('stores "Stopped for X days" as stopped_days and explains age_days vs stopped_days', async () => {
      const user = userEvent.setup();
      (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (cleanupPolicyService.create as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockPolicies[0], id: 'p9' });
      renderPage();
      await waitFor(() => {
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
      });

      await user.click(screen.getAllByRole('button', { name: 'New policy' })[0]);
      const dialog = screen.getByRole('dialog');
      // Help lists stopped_days with an example and explains age_days.
      expect(within(dialog).getByText('stopped_days:3')).toBeInTheDocument();
      expect(within(dialog).getByText(/Stopped N or more days ago \(time since the stop\)/)).toBeInTheDocument();
      expect(within(dialog).getByText(/Created more than N days ago \(creation age, not the time since the stop\)/)).toBeInTheDocument();

      await user.type(within(dialog).getByLabelText(/^Name/), 'Clean stopped');
      await user.click(within(dialog).getByRole('combobox', { name: 'Condition' }));
      await user.click(screen.getByRole('option', { name: 'Stopped for X days' }));
      expect(within(dialog).getByText('Stopped for 3 days')).toBeInTheDocument();

      await user.click(within(dialog).getByRole('button', { name: /^create$/i }));
      await waitFor(() => {
        expect(cleanupPolicyService.create).toHaveBeenCalledWith(expect.objectContaining({ condition: 'stopped_days:3' }));
      });
    });

    it('stores "Created more than X days ago" as age_days', async () => {
      const user = userEvent.setup();
      (cleanupPolicyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (cleanupPolicyService.create as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockPolicies[0], id: 'p9' });
      renderPage();
      await waitFor(() => {
        expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
      });

      await user.click(screen.getAllByRole('button', { name: 'New policy' })[0]);
      const dialog = screen.getByRole('dialog');
      await user.type(within(dialog).getByLabelText(/^Name/), 'Old stacks');
      await user.click(within(dialog).getByRole('combobox', { name: 'Condition' }));
      await user.click(screen.getByRole('option', { name: 'Created more than X days ago' }));
      await user.click(within(dialog).getByRole('button', { name: /^create$/i }));

      await waitFor(() => {
        expect(cleanupPolicyService.create).toHaveBeenCalledWith(expect.objectContaining({ condition: 'age_days:30' }));
      });
    });
  });
});
