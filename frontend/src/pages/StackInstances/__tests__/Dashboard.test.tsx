import { StrictMode } from 'react';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor, within, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import Dashboard from '../Dashboard';
import { NotificationProvider } from '../../../context/NotificationContext';
import type { WsMessage } from '../../../hooks/useWebSocket';

type MessageHandler = (msg: WsMessage) => void;
const capturedWsHandlers: MessageHandler[] = [];

function broadcastWs(msg: WsMessage) {
  capturedWsHandlers.forEach((h) => h(msg));
}

vi.mock('../../../hooks/useWebSocket', () => ({
  useWebSocket: (handler: MessageHandler) => {
    capturedWsHandlers.push(handler);
    return { send: vi.fn() };
  },
}));

vi.mock('../../../hooks/useCountdown', () => ({
  default: vi.fn().mockReturnValue(null),
}));

vi.mock('../../../utils/setupWizard', () => ({
  isSetupWizardDismissed: vi.fn().mockReturnValue(false),
  dismissSetupWizard: vi.fn(),
}));

vi.mock('../../../api/client', () => ({
  instanceService: {
    listAll: vi.fn(),
    listPaged: vi.fn(),
    bulkDeploy: vi.fn(),
    bulkStop: vi.fn(),
    bulkClean: vi.fn(),
    bulkDelete: vi.fn(),
    getStatus: vi.fn().mockRejectedValue(new Error('no status')),
    getPods: vi.fn().mockRejectedValue(new Error('no pods')),
    extend: vi.fn(),
    deploy: vi.fn(),
    stop: vi.fn(),
    deployPreview: vi.fn().mockResolvedValue({ instance_id: '', instance_name: '', charts: [] }),
  },
  clusterService: {
    list: vi.fn().mockResolvedValue([]),
  },
  templateService: {
    list: vi.fn().mockResolvedValue([]),
  },
  favoriteService: {
    list: vi.fn().mockResolvedValue([]),
    check: vi.fn().mockResolvedValue(false),
    add: vi.fn(),
    remove: vi.fn(),
  },
  teamService: {
    listMine: vi.fn().mockResolvedValue([]),
  },
  dashboardService: {
    getOverview: vi.fn().mockResolvedValue({
      clusters: [],
      recent_deployments: [],
      expiring_soon: [],
      failing_instances: [],
    }),
  },
}));

const authState = vi.hoisted(() => ({
  user: { id: '1', username: 'admin', role: 'admin', display_name: 'Admin' } as
    { id: string; username: string; role: string; display_name: string },
}));

vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({
    user: authState.user,
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

import { instanceService, favoriteService, clusterService, templateService, teamService } from '../../../api/client';
import { isSetupWizardDismissed } from '../../../utils/setupWizard';
import useCountdown from '../../../hooks/useCountdown';

const mockInstance = (overrides: Record<string, unknown> = {}) => ({
  id: '1',
  name: 'Test Instance',
  status: 'running',
  branch: 'main',
  namespace: 'stack-test',
  owner_id: '1',
  stack_definition_id: '1',
  created_at: '',
  updated_at: '',
  ...overrides,
});

/** Picks a status in the Status dropdown (#754). */
async function pickStatus(user: ReturnType<typeof userEvent.setup>, status: string) {
  await user.click(screen.getByRole('combobox', { name: 'Status' }));
  await user.click(await screen.findByRole('option', { name: status }));
}

describe('Dashboard', () => {
  afterEach(() => {
    vi.clearAllMocks();
    capturedWsHandlers.length = 0;
    authState.user = { id: '1', username: 'admin', role: 'admin', display_name: 'Admin' };
  });

  // Reset default mocks that survive clearAllMocks
  beforeEach(() => {
    localStorage.clear();
    (isSetupWizardDismissed as ReturnType<typeof vi.fn>).mockReturnValue(true);
    (instanceService.listPaged as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [], total: 0, page: 1, pageSize: 1 });
    (favoriteService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (teamService.listMine as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 'c1', name: 'dev' }]);
    (templateService.list as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 't1', name: 'Web' }]);
  });

  it('shows loading spinner initially', () => {
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('displays instances when fetch succeeds', async () => {
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      mockInstance(),
    ]);
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Test Instance')).toBeInTheDocument();
    });
  });

  it('loads all instances, not only the first API page, and shows the count', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 30 }, (_, i) => mockInstance({
      id: `inst-${i}`,
      name: `stack-${String(i).padStart(2, '0')}`,
      status: i < 4 ? 'running' : 'draft',
    }));
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(many);
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('stack-29')).toBeInTheDocument();
    });
    expect(instanceService.listAll).toHaveBeenCalledTimes(1);
    expect(screen.getByText('30 stacks')).toBeInTheDocument();

    await pickStatus(user, 'running');
    expect(screen.getByText('Showing 4 of 30 stacks')).toBeInTheDocument();
  });

  it('shows error alert when fetch fails', async () => {
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network error'));
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
  });

  it('shows empty state when no instances but wizard dismissed', async () => {
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('No stacks found')).toBeInTheDocument();
    });
  });

  it('removes the row on a WebSocket instance.deleted message', async () => {
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      mockInstance({ id: 'inst-1', name: 'Gone Instance', status: 'running' }),
      mockInstance({ id: 'inst-2', name: 'Kept Instance', status: 'running' }),
    ]);
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Gone Instance')).toBeInTheDocument();
    });

    act(() => {
      broadcastWs({ type: 'instance.deleted', payload: { instance_id: 'inst-1', log_id: 'log-9' } });
    });

    await waitFor(() => {
      expect(screen.queryByText('Gone Instance')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Kept Instance')).toBeInTheDocument();
  });

  it('updates instance status on WebSocket deployment.status message', async () => {
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      mockInstance({ id: 'inst-1', name: 'WS Instance', status: 'draft' }),
    ]);
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );

    // Wait for initial render with draft status.
    await waitFor(() => {
      expect(screen.getByText('WS Instance')).toBeInTheDocument();
    });
    expect(screen.getByText('Draft')).toBeInTheDocument();

    // Simulate a WebSocket deployment.status message.
    act(() => {
      broadcastWs({
        type: 'deployment.status',
        payload: { instance_id: 'inst-1', status: 'deploying', log_id: 'log-1' },
      });
    });

    await waitFor(() => {
      expect(screen.getByText('Deploying')).toBeInTheDocument();
    });
    expect(screen.queryByText('Draft')).not.toBeInTheDocument();
  });

  describe('Deleting chip (#755)', () => {
    const renderList = async (instance: Parameters<typeof mockInstance>[0]) => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: 'inst-1', name: 'WS Instance', ...instance }),
      ]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await screen.findByText('WS Instance');
    };
    const status = (payload: Record<string, unknown>) => act(() => {
      broadcastWs({ type: 'deployment.status', payload: { instance_id: 'inst-1', log_id: 'l1', ...payload } });
    });

    it('shows Deleting… for a stack from the list whose clean starts a delete', async () => {
      await renderList({ status: 'cleaning', delete_after_clean: true });
      expect(screen.getByText('Deleting…')).toBeInTheDocument();
    });

    it('shows Deleting… when a status message starts a delete, and Cleaning for a later plain clean', async () => {
      await renderList({ status: 'running' });
      status({ status: 'cleaning', delete_after_clean: true });
      expect(await screen.findByText('Deleting…')).toBeInTheDocument();
      status({ status: 'error' });
      expect(await screen.findByText('Failed')).toBeInTheDocument();
      status({ status: 'cleaning' });
      expect(await screen.findByText('Cleaning')).toBeInTheDocument();
      expect(screen.queryByText('Deleting…')).not.toBeInTheDocument();
    });
  });

  it('ignores WebSocket messages for unknown instance IDs', async () => {
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      mockInstance({ id: 'inst-1', name: 'My Instance' }),
    ]);
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('My Instance')).toBeInTheDocument();
    });
    expect(screen.getByText('Running')).toBeInTheDocument();

    // Send a message for a different instance.
    act(() => {
      broadcastWs({
        type: 'deployment.status',
        payload: { instance_id: 'unknown-id', status: 'error', log_id: 'log-2' },
      });
    });

    // Status should remain unchanged.
    expect(screen.getByText('Running')).toBeInTheDocument();
  });

  it('reloads the list for a deployment.status of an instance that is not in it', async () => {
    localStorage.setItem('stackListScope', 'all');
    const listAll = instanceService.listAll as ReturnType<typeof vi.fn>;
    listAll
      .mockResolvedValueOnce([mockInstance({ id: 'inst-1', name: 'Old Stack' })])
      .mockResolvedValue([
        mockInstance({ id: 'inst-1', name: 'Old Stack' }),
        mockInstance({ id: 'inst-2', name: 'New Stack', status: 'deploying' }),
      ]);
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Old Stack')).toBeInTheDocument();
    });

    act(() => {
      broadcastWs({
        type: 'deployment.status',
        payload: { instance_id: 'inst-2', status: 'deploying', log_id: 'log-3' },
      });
    });

    await waitFor(() => {
      expect(screen.getByText('New Stack')).toBeInTheDocument();
    }, { timeout: 3000 });
  });

  it('reloads the list on instance.created', async () => {
    const listAll = instanceService.listAll as ReturnType<typeof vi.fn>;
    listAll
      .mockResolvedValueOnce([mockInstance({ id: 'inst-1', name: 'Old Stack' })])
      .mockResolvedValue([
        mockInstance({ id: 'inst-1', name: 'Old Stack' }),
        mockInstance({ id: 'inst-3', name: 'Draft Stack', status: 'draft' }),
      ]);
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Old Stack')).toBeInTheDocument();
    });

    act(() => {
      broadcastWs({ type: 'instance.created', payload: { instance_id: 'inst-3' } });
    });

    await waitFor(() => {
      expect(screen.getByText('Draft Stack')).toBeInTheDocument();
    }, { timeout: 3000 });
  });

  it('reloads the list at most once for the same unknown instance', async () => {
    localStorage.setItem('stackListScope', 'all');
    const listAll = instanceService.listAll as ReturnType<typeof vi.fn>;
    listAll.mockResolvedValue([mockInstance({ id: 'inst-1', name: 'Only Stack' })]);
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Only Stack')).toBeInTheDocument();
    });
    const callsBefore = listAll.mock.calls.length;

    act(() => {
      broadcastWs({ type: 'deployment.status', payload: { instance_id: 'ghost', status: 'deploying' } });
    });
    await waitFor(() => {
      expect(listAll.mock.calls.length).toBe(callsBefore + 1);
    }, { timeout: 3000 });

    act(() => {
      broadcastWs({ type: 'deployment.status', payload: { instance_id: 'ghost', status: 'running' } });
      broadcastWs({ type: 'instance.created', payload: { instance_id: 'ghost' } });
    });
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(listAll.mock.calls.length).toBe(callsBefore + 1);
  });

  it('shows countdown chip for running instance with expiry', async () => {
    const mockUseCountdown = useCountdown as unknown as ReturnType<typeof vi.fn>;
    mockUseCountdown.mockReturnValue({
      remaining: '3h 42m',
      isWarning: false,
      isCritical: false,
      isExpired: false,
    });

    (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      mockInstance({ name: 'TTL Instance', namespace: 'stack-ttl', expires_at: '2026-01-01T12:00:00Z', ttl_minutes: 240 }),
    ]);
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('TTL Instance')).toBeInTheDocument();
    });

    expect(screen.getByText(/3h 42m/)).toBeInTheDocument();
  });

  it('shows Expired chip for TTL-expired stopped instance', async () => {
    const mockUseCountdown = useCountdown as unknown as ReturnType<typeof vi.fn>;
    mockUseCountdown.mockReturnValue(null);

    (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      mockInstance({ name: 'Expired Instance', status: 'stopped', namespace: 'stack-exp', error_message: 'Expired (TTL)' }),
    ]);
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Expired Instance')).toBeInTheDocument();
    });

    expect(screen.getByText('Expired')).toBeInTheDocument();
  });

  it('does not show countdown chip for instance without expiry', async () => {
    const mockUseCountdown = useCountdown as unknown as ReturnType<typeof vi.fn>;
    mockUseCountdown.mockReturnValue(null);

    (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      mockInstance({ name: 'No TTL Instance', namespace: 'stack-nottl' }),
    ]);
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('No TTL Instance')).toBeInTheDocument();
    });

    expect(screen.queryByText(/Expires in|Stops at/)).not.toBeInTheDocument();
    expect(screen.queryByText('Expired')).not.toBeInTheDocument();
  });

  describe('Bulk Operations', () => {
    const twoInstances = [
      mockInstance({ id: 'inst-1', name: 'Instance A', namespace: 'stack-a' }),
      mockInstance({ id: 'inst-2', name: 'Instance B', namespace: 'stack-b', status: 'stopped' }),
    ];

    beforeEach(() => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(twoInstances);
    });

    const renderDashboard = () => render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );

    it('shows checkboxes for a devops user on instances owned by others', async () => {
      authState.user = { id: 'u-devops', username: 'devops1', role: 'devops', display_name: 'DevOps' };
      renderDashboard();
      await waitFor(() => {
        expect(screen.getByText('Instance A')).toBeInTheDocument();
      });
      expect(screen.getByRole('checkbox', { name: 'Select Instance A' })).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'Select Instance B' })).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'Select all stacks' })).toBeInTheDocument();
    });

    it('offers no bulk selection to a user with role user', async () => {
      // The user owns Instance A; bulk routes still need the devops role.
      authState.user = { id: '1', username: 'alice', role: 'user', display_name: 'Alice' };
      renderDashboard();
      await waitFor(() => {
        expect(screen.getByText('Instance A')).toBeInTheDocument();
      });
      expect(screen.queryByRole('checkbox', { name: 'Select Instance A' })).not.toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: 'Select Instance B' })).not.toBeInTheDocument();
      expect(screen.queryByRole('checkbox', { name: 'Select all stacks' })).not.toBeInTheDocument();
      // Each stack name stays a link to its page.
      expect(screen.getByRole('link', { name: 'Instance A' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Instance B' })).toBeInTheDocument();
    });

    it('shows checkboxes on each instance card', async () => {
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Instance A')).toBeInTheDocument();
      });
      expect(screen.getByRole('checkbox', { name: 'Select Instance A' })).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'Select Instance B' })).toBeInTheDocument();
    });

    it('shows bulk action toolbar when instances are selected', async () => {
      const user = userEvent.setup({ delay: null });
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Instance A')).toBeInTheDocument();
      });

      // No toolbar initially
      expect(screen.queryByRole('toolbar', { name: 'Bulk actions' })).not.toBeInTheDocument();

      // Select one instance
      await user.click(screen.getByRole('checkbox', { name: 'Select Instance A' }));

      expect(screen.getByRole('toolbar', { name: 'Bulk actions' })).toBeInTheDocument();
      expect(screen.getByText('1 selected')).toBeInTheDocument();
    });

    it('select all checkbox selects all filtered instances', async () => {
      const user = userEvent.setup({ delay: null });
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Instance A')).toBeInTheDocument();
      });

      await user.click(screen.getByRole('checkbox', { name: 'Select all stacks' }));

      expect(screen.getByText('2 selected')).toBeInTheDocument();
    });

    it('shows confirm dialog before bulk deploy', async () => {
      const user = userEvent.setup({ delay: null });
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Instance A')).toBeInTheDocument();
      });

      await user.click(screen.getByRole('checkbox', { name: 'Select Instance A' }));
      const deployBtn = screen.getByRole('button', { name: 'Deploy' });
      await user.click(deployBtn);

      // Confirm dialog should be visible
      expect(screen.getByText('Confirm Bulk Deploy')).toBeInTheDocument();
    });

    it('executes bulk deploy and shows results dialog', async () => {
      const user = userEvent.setup({ delay: null });
      const bulkResult = {
        total: 1,
        succeeded: 1,
        failed: 0,
        results: [
          { instance_id: 'inst-1', instance_name: 'Instance A', status: 'success' as const },
        ],
      };
      (instanceService.bulkDeploy as ReturnType<typeof vi.fn>).mockResolvedValue(bulkResult);
      // Mock the refresh call after bulk operation
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(twoInstances);

      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Instance A')).toBeInTheDocument();
      });

      await user.click(screen.getByRole('checkbox', { name: 'Select Instance A' }));
      await user.click(screen.getByRole('button', { name: 'Deploy' }));

      // Confirm the action in the dialog
      const confirmButtons = screen.getAllByRole('button', { name: 'Deploy' });
      const dialogConfirmButton = confirmButtons[confirmButtons.length - 1];
      await user.click(dialogConfirmButton);

      // Results dialog should appear
      await waitFor(() => {
        expect(screen.getByText('Bulk Operation Results')).toBeInTheDocument();
      });
      expect(screen.getByText('1 succeeded')).toBeInTheDocument();
      expect(instanceService.bulkDeploy).toHaveBeenCalledWith(['inst-1']);
    });

    it('shows failures in results dialog', async () => {
      const user = userEvent.setup({ delay: null });
      const bulkResult = {
        total: 2,
        succeeded: 1,
        failed: 1,
        results: [
          { instance_id: 'inst-1', instance_name: 'Instance A', status: 'success' as const },
          { instance_id: 'inst-2', instance_name: 'Instance B', status: 'error' as const, error: 'Instance not found' },
        ],
      };
      (instanceService.bulkStop as ReturnType<typeof vi.fn>).mockResolvedValue(bulkResult);
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(twoInstances);

      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Instance A')).toBeInTheDocument();
      });

      // Select all, then stop
      await user.click(screen.getByRole('checkbox', { name: 'Select all stacks' }));
      await user.click(screen.getByRole('button', { name: 'Stop' }));

      // Confirm
      await waitFor(() => {
        expect(screen.getByText('Confirm Bulk Stop')).toBeInTheDocument();
      });
      const confirmButtons = screen.getAllByRole('button', { name: 'Stop' });
      const dialogConfirmButton = confirmButtons[confirmButtons.length - 1];
      await user.click(dialogConfirmButton);

      await waitFor(() => {
        expect(screen.getByText('Bulk Operation Results')).toBeInTheDocument();
      });
      expect(screen.getByText('1 succeeded')).toBeInTheDocument();
      expect(screen.getByText('1 failed')).toBeInTheDocument();
      expect(screen.getByText('Instance not found')).toBeInTheDocument();
    });

    describe('bulk delete dialog (#755)', () => {
      type Fn = ReturnType<typeof vi.fn>;
      const mixed = [
        mockInstance({ id: 'd1', name: 'checkout-feature', namespace: 'stack-checkout', status: 'draft' }),
        mockInstance({ id: 'r1', name: 'search-v2', namespace: 'stack-search', status: 'running' }),
        mockInstance({ id: 's1', name: 'old-demo', namespace: 'stack-demo', status: 'stopped' }),
        mockInstance({ id: 'p1', name: 'payments-hotfix', namespace: 'stack-pay', status: 'deploying' }),
      ];
      const openBulkDelete = async (instances = mixed) => {
        (instanceService.listAll as Fn).mockResolvedValue(instances);
        const user = userEvent.setup({ delay: null });
        renderDashboard();
        await screen.findByText(instances[0].name);
        for (const inst of instances) {
          await user.click(screen.getByRole('checkbox', { name: `Select ${inst.name}` }));
        }
        await user.click(screen.getByRole('button', { name: 'Delete' }));
        return { user, dialog: await screen.findByRole('dialog') };
      };
      const items = (list: HTMLElement) => within(list).getAllByRole('listitem').map((li) => li.textContent);

      it('groups drafts and deployed stacks and lists the skipped ones', async () => {
        const { dialog } = await openBulkDelete();
        expect(dialog).toHaveAccessibleName('Delete 3 of 4 stacks?');
        expect(items(within(dialog).getByRole('list', { name: 'Removed at once (draft, nothing deployed)' })))
          .toEqual(['checkout-feature']);
        expect(items(within(dialog).getByRole('list', { name: 'Uninstalled, then removed' })))
          .toEqual(['search-v2, namespace stack-search', 'old-demo, namespace stack-demo']);
        expect(within(dialog).getByText(
          'Helm releases and namespaces are deleted in the background. Each stack disappears when its cleanup finishes.',
        )).toBeInTheDocument();
        expect(within(dialog).getByRole('alert')).toHaveTextContent(
          'Skipped: payments-hotfix is deploying. Wait for it to finish, or stop it, then delete it.',
        );
      });

      it('leaves out the stop advice when a skipped stack cannot be stopped', async () => {
        const { dialog } = await openBulkDelete([
          mockInstance({ id: 'd1', name: 'checkout-feature', status: 'draft' }),
          mockInstance({ id: 'q1', name: 'queued-one', status: 'queued' }),
          mockInstance({ id: 'c1', name: 'cleaning-one', status: 'cleaning' }),
        ]);
        expect(within(dialog).getByRole('alert')).toHaveTextContent(
          'Skipped: queued-one is queued, cleaning-one is cleaning. Wait for them to finish, then delete them.',
        );
        expect(within(dialog).queryByRole('list', { name: 'Uninstalled, then removed' })).not.toBeInTheDocument();
      });

      it('names only the count when every selected stack can be deleted', async () => {
        const { dialog } = await openBulkDelete([mockInstance({ id: 'd1', name: 'checkout-feature', status: 'draft' })]);
        expect(dialog).toHaveAccessibleName('Delete 1 stack?');
        expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
        expect(within(dialog).getByRole('button', { name: 'Delete 1 stack' })).toBeInTheDocument();
      });

      it('enables the delete button only after typing delete', async () => {
        const { user, dialog } = await openBulkDelete();
        const button = within(dialog).getByRole('button', { name: 'Delete 3 stacks' });
        const field = within(dialog).getByLabelText('Type "delete" to confirm');
        expect(button).toBeDisabled();
        await user.type(field, 'delet');
        expect(button).toBeDisabled();
        await user.type(field, 'e');
        expect(button).toBeEnabled();
      });

      it('asks to type delete again when a stack drops out while the dialog is open', async () => {
        const { user, dialog } = await openBulkDelete();
        const field = within(dialog).getByLabelText('Type "delete" to confirm');
        await user.type(field, 'delete');
        act(() => {
          broadcastWs({ type: 'deployment.status', payload: { instance_id: 'r1', status: 'deploying' } });
        });
        await waitFor(() => expect(dialog).toHaveAccessibleName('Delete 2 of 4 stacks?'));
        expect(field).toHaveValue('');
        expect(within(dialog).getByRole('button', { name: 'Delete 2 stacks' })).toBeDisabled();
      });

      it('sends only the stacks that can be deleted', async () => {
        (instanceService.bulkDelete as Fn).mockResolvedValue({ total: 3, succeeded: 3, failed: 0, results: [] });
        const { user, dialog } = await openBulkDelete();
        await user.type(within(dialog).getByLabelText('Type "delete" to confirm'), 'delete');
        await user.click(within(dialog).getByRole('button', { name: 'Delete 3 stacks' }));
        expect(instanceService.bulkDelete).toHaveBeenCalledWith(['d1', 'r1', 's1']);
      });

      it('cannot confirm when no selected stack can be deleted', async () => {
        const { user, dialog } = await openBulkDelete([mockInstance({ id: 'p1', name: 'payments-hotfix', status: 'deploying' })]);
        expect(dialog).toHaveAccessibleName('Delete 0 of 1 stack?');
        await user.type(within(dialog).getByLabelText('Type "delete" to confirm'), 'delete');
        expect(within(dialog).getByRole('button', { name: 'Delete 0 stacks' })).toBeDisabled();
      });
    });

    it('clears selection when Clear Selection is clicked', async () => {
      const user = userEvent.setup({ delay: null });
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Instance A')).toBeInTheDocument();
      });

      await user.click(screen.getByRole('checkbox', { name: 'Select Instance A' }));
      expect(screen.getByText('1 selected')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /Clear Selection/i }));
      expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
    });

    it('clears selection after closing results dialog', async () => {
      const user = userEvent.setup({ delay: null });
      const bulkResult = {
        total: 1,
        succeeded: 1,
        failed: 0,
        results: [
          { instance_id: 'inst-1', instance_name: 'Instance A', status: 'success' as const },
        ],
      };
      (instanceService.bulkClean as ReturnType<typeof vi.fn>).mockResolvedValue(bulkResult);
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(twoInstances);

      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Instance A')).toBeInTheDocument();
      });

      await user.click(screen.getByRole('checkbox', { name: 'Select Instance A' }));
      await user.click(screen.getByRole('button', { name: 'Clean' }));

      // Confirm
      await waitFor(() => {
        expect(screen.getByText('Confirm Bulk Clean')).toBeInTheDocument();
      });
      const confirmButtons = screen.getAllByRole('button', { name: 'Clean' });
      const dialogConfirmButton = confirmButtons[confirmButtons.length - 1];
      await user.click(dialogConfirmButton);

      await waitFor(() => {
        expect(screen.getByText('Bulk Operation Results')).toBeInTheDocument();
      });

      // Close results dialog
      await user.click(screen.getByRole('button', { name: /Close/i }));

      // Selection should be cleared - toolbar gone
      await waitFor(() => {
        expect(screen.queryByRole('toolbar', { name: 'Bulk actions' })).not.toBeInTheDocument();
      });
    });

    describe('selection across filters (#753)', () => {
      const devops = { id: 'u-devops', username: 'devops1', role: 'devops', display_name: 'DevOps' };
      const threeRunningTwoDraft = [
        mockInstance({ id: 'r1', name: 'Run One', status: 'running' }),
        mockInstance({ id: 'r2', name: 'Run Two', status: 'running' }),
        mockInstance({ id: 'r3', name: 'Run Three', status: 'running' }),
        mockInstance({ id: 'd1', name: 'Draft One', status: 'draft' }),
        mockInstance({ id: 'd2', name: 'Draft Two', status: 'draft' }),
      ];
      const header = () => screen.getByRole('checkbox', { name: 'Select all stacks' });
      const toolbar = () => within(screen.getByRole('toolbar', { name: 'Bulk actions' }));
      const setup = async () => {
        authState.user = devops;
        (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(threeRunningTwoDraft);
        renderDashboard();
        await screen.findByText('Run One');
        return userEvent.setup({ delay: null });
      };

      it('counts hidden stacks in the toolbar and keeps them selected', async () => {
        const user = await setup();
        await pickStatus(user, 'running');
        await user.click(header());
        expect(toolbar().getByText('3 selected')).toBeInTheDocument();

        await pickStatus(user, 'draft');

        expect(toolbar().getByText('3 selected (3 not shown)')).toBeInTheDocument();
        expect(screen.getByRole('checkbox', { name: 'Select Draft One' })).not.toBeChecked();

        await pickStatus(user, 'All Statuses');
        expect(toolbar().getByText('3 selected')).toBeInTheDocument();
      });

      it('shows the header as empty when no visible stack is selected', async () => {
        const user = await setup();
        await pickStatus(user, 'running');
        await user.click(header());
        await pickStatus(user, 'draft');

        expect(header()).not.toBeChecked();
        expect(header()).toHaveAttribute('data-indeterminate', 'false');
        expect(screen.getByText('Select all (2)')).toBeInTheDocument();
      });

      it('does not treat equal counts of other stacks as all selected', async () => {
        const user = await setup();
        await user.click(screen.getByRole('checkbox', { name: 'Select Run One' }));
        await user.click(screen.getByRole('checkbox', { name: 'Select Run Two' }));
        await pickStatus(user, 'draft'); // two visible stacks, two other stacks selected

        expect(header()).not.toBeChecked();
        expect(screen.queryByText(/Deselect all/)).not.toBeInTheDocument();
      });

      it('shows the header as partly selected from the visible stacks only', async () => {
        const user = await setup();
        await pickStatus(user, 'draft');
        await user.click(screen.getByRole('checkbox', { name: 'Select Draft One' }));

        expect(header()).toHaveAttribute('data-indeterminate', 'true');
      });

      it('select all adds to the hidden selection, and deselect all keeps it', async () => {
        const user = await setup();
        await pickStatus(user, 'running');
        await user.click(header());
        await pickStatus(user, 'draft');

        await user.click(header());
        expect(toolbar().getByText('5 selected (3 not shown)')).toBeInTheDocument();
        expect(header()).toBeChecked();

        await user.click(header());
        expect(toolbar().getByText('3 selected (3 not shown)')).toBeInTheDocument();
        expect(header()).not.toBeChecked();
      });

      it('drops a stack that a reload no longer returns from the selection', async () => {
        const user = await setup();
        await user.click(screen.getByRole('checkbox', { name: 'Select Run One' }));
        await user.click(screen.getByRole('checkbox', { name: 'Select Run Two' }));
        await pickStatus(user, 'draft');
        expect(toolbar().getByText('2 selected (2 not shown)')).toBeInTheDocument();

        // Run One was deleted without an instance.deleted message. A new stack triggers the reload.
        (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(threeRunningTwoDraft.filter((i) => i.id !== 'r1'));
        act(() => {
          broadcastWs({ type: 'instance.created', payload: { instance_id: 'new-stack' } });
        });

        await waitFor(() => {
          expect(toolbar().getByText('1 selected (1 not shown)')).toBeInTheDocument();
        }, { timeout: 3000 });
      });

      it('sends hidden stacks to the bulk action and lists them in the dialog', async () => {
        const user = await setup();
        (instanceService.bulkStop as ReturnType<typeof vi.fn>).mockResolvedValue({ total: 1, succeeded: 1, failed: 0, results: [] });
        await user.click(screen.getByRole('checkbox', { name: 'Select Run One' }));
        await pickStatus(user, 'draft');
        await user.click(toolbar().getByRole('button', { name: 'Stop' }));

        const dialog = within(await screen.findByRole('dialog'));
        expect(dialog.getByText('Run One')).toBeInTheDocument();
        await user.click(dialog.getByRole('button', { name: 'Stop' }));
        await waitFor(() => expect(instanceService.bulkStop).toHaveBeenCalledWith(['r1']));
      });
    });

    it.each([
      [409, 'Too many instances selected', 'Bulk deploy failed (HTTP 409: Too many instances selected)'],
      [500, 'dial tcp 10.0.0.1:3306: refused', 'Bulk deploy failed (HTTP 500: Internal server error)'],
    ])('shows the API message of a failed bulk request: %i (#753)', async (status, message, shown) => {
      const user = userEvent.setup({ delay: null });
      (instanceService.bulkDeploy as ReturnType<typeof vi.fn>).mockRejectedValue({ response: { status, data: { error: message } } });
      renderDashboard();
      await screen.findByText('Instance A');

      await user.click(screen.getByRole('checkbox', { name: 'Select Instance A' }));
      await user.click(screen.getByRole('button', { name: 'Deploy' }));
      const dialog = within(await screen.findByRole('dialog'));
      await user.click(dialog.getByRole('button', { name: 'Deploy' }));

      expect(await screen.findByText(shown)).toBeInTheDocument();
      expect(screen.queryByText(/dial tcp/)).not.toBeInTheDocument();
    });

    it('handles bulk operation API failure gracefully', async () => {
      const user = userEvent.setup({ delay: null });
      (instanceService.bulkDeploy as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Server error'));

      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Instance A')).toBeInTheDocument();
      });

      await user.click(screen.getByRole('checkbox', { name: 'Select Instance A' }));
      await user.click(screen.getByRole('button', { name: 'Deploy' }));

      // Confirm
      await waitFor(() => {
        expect(screen.getByText('Confirm Bulk Deploy')).toBeInTheDocument();
      });
      const confirmButtons = screen.getAllByRole('button', { name: 'Deploy' });
      const dialogConfirmButton = confirmButtons[confirmButtons.length - 1];
      await user.click(dialogConfirmButton);

      // Should not show results dialog on error
      await waitFor(() => {
        expect(screen.queryByText('Bulk Operation Results')).not.toBeInTheDocument();
      });
    });

    it('cancels confirm dialog without executing action', async () => {
      const user = userEvent.setup({ delay: null });
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Instance A')).toBeInTheDocument();
      });

      await user.click(screen.getByRole('checkbox', { name: 'Select Instance A' }));
      await user.click(screen.getByRole('button', { name: 'Deploy' }));

      await waitFor(() => {
        expect(screen.getByText('Confirm Bulk Deploy')).toBeInTheDocument();
      });

      // Cancel
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      // Dialog should be gone but selection preserved
      await waitFor(() => expect(screen.queryByText('Confirm Bulk Deploy')).not.toBeInTheDocument());
      expect(screen.getByText('1 selected')).toBeInTheDocument();
      expect(instanceService.bulkDeploy).not.toHaveBeenCalled();
    });
  });

  describe('Dashboard summary row (#754)', () => {
    type Overview = { clusters?: unknown[]; recent_deployments?: unknown[] };
    const overview = async (o: Overview = {}) => {
      const { dashboardService } = await import('../../../api/client');
      (dashboardService.getOverview as ReturnType<typeof vi.fn>).mockResolvedValue({
        clusters: [], recent_deployments: [], expiring_soon: [], failing_instances: [], ...o,
      });
      return dashboardService;
    };
    const renderPage = () => render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );
    const pill = (name: RegExp) => screen.findByRole('button', { name });
    const soon = () => new Date(Date.now() + 30 * 60_000).toISOString();

    it('counts unreachable clusters and shows all clusters in the panel', async () => {
      const user = userEvent.setup();
      await overview({ clusters: [
        { id: 'c1', name: 'prod', health_status: 'healthy' },
        { id: 'c2', name: 'staging', health_status: 'degraded' },
        { id: 'c3', name: 'dev', health_status: 'unreachable' },
      ] });
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([mockInstance()]);
      renderPage();
      await user.click(await pill(/^1 cluster down/));
      const panel = screen.getByRole('region', { name: 'Cluster Health' });
      for (const name of ['prod', 'staging', 'dev']) expect(within(panel).getByText(name)).toBeInTheDocument();
    });

    it('shows the empty cluster state', async () => {
      const user = userEvent.setup();
      await overview();
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([mockInstance()]);
      renderPage();
      await user.click(await pill(/^0 clusters down/));
      expect(screen.getByText('No clusters registered.')).toBeInTheDocument();
    });

    it('formats cluster capacity in cores and binary units', async () => {
      const user = userEvent.setup();
      await overview({ clusters: [{
        id: 'c1', name: 'prod', health_status: 'healthy', node_count: 3, ready_node_count: 3,
        allocatable_cpu: '191000m', total_cpu: '192000m', allocatable_memory: '740.8Gi', total_memory: '741.1Gi',
      }] });
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([mockInstance()]);
      renderPage();
      await user.click(await pill(/clusters? down/));
      expect(screen.getByText('CPU: 191 allocatable / 192 cores')).toBeInTheDocument();
      expect(screen.getByText('Memory: 741 GiB allocatable / 741 GiB')).toBeInTheDocument();
    });

    it('hides the cluster pill for role user', async () => {
      authState.user = { id: '2', username: 'alice', role: 'user', display_name: 'Alice' };
      await overview({ clusters: [{ id: 'c1', name: 'prod', health_status: '' }] });
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([mockInstance()]);
      renderPage();
      expect(await pill(/^0 recent deploys/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /clusters? down/ })).not.toBeInTheDocument();
      expect(screen.queryByText('unknown')).not.toBeInTheDocument();
    });

    it('hides the failing and expiring pills at 0', async () => {
      await overview();
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([mockInstance()]);
      renderPage();
      expect(await pill(/^0 recent deploys/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /failing/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /expiring/ })).not.toBeInTheDocument();
    });

    it('opens one panel at a time', async () => {
      const user = userEvent.setup();
      await overview();
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: 'f1', name: 'Broken', status: 'error', error_message: 'boom' }),
        mockInstance({ id: 'e1', name: 'Short', expires_at: soon() }),
      ]);
      renderPage();
      const failing = await pill(/^1 failing/);
      const expiring = screen.getByRole('button', { name: /^1 expiring within 1 h/ });
      expect(failing).toHaveAttribute('aria-expanded', 'false');

      await user.click(failing);
      expect(failing).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('region', { name: 'Failing Stacks' })).toBeInTheDocument();

      await user.click(expiring);
      expect(failing).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('region', { name: 'Failing Stacks' })).not.toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Expiring Soon' })).toBeInTheDocument();

      await user.click(expiring);
      expect(screen.queryByRole('region', { name: 'Expiring Soon' })).not.toBeInTheDocument();
    });

    it('puts search, scope and status under the title, then the summary row', async () => {
      await overview();
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: 'f1', name: 'Broken', status: 'error' }),
      ]);
      renderPage();
      const failing = await pill(/^1 failing/);
      const order = [
        screen.getByRole('heading', { level: 1 }),
        screen.getByPlaceholderText('Search stacks...'),
        screen.getByRole('group', { name: 'Stack scope' }),
        screen.getByRole('combobox', { name: 'Status' }),
        failing,
      ];
      for (let i = 1; i < order.length; i++) {
        expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
      expect(screen.queryByRole('button', { name: 'All Statuses' })).not.toBeInTheDocument();
    });

    it('keeps a panel closed when its pill comes back', async () => {
      const user = userEvent.setup();
      await overview();
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: 'f1', name: 'Broken', status: 'error', error_message: 'boom' }),
      ]);
      renderPage();
      await user.click(await pill(/^1 failing/));
      act(() => broadcastWs({ type: 'deployment.status', payload: { instance_id: 'f1', status: 'running' } }));
      await waitFor(() => expect(screen.queryByRole('button', { name: /failing/ })).not.toBeInTheDocument());
      act(() => broadcastWs({ type: 'deployment.status', payload: { instance_id: 'f1', status: 'error', error_message: 'again' } }));
      expect(await pill(/^1 failing/)).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('region', { name: 'Failing Stacks' })).not.toBeInTheDocument();
    });

    it('names only recent deploys in the error caption for role user', async () => {
      authState.user = { id: '2', username: 'alice', role: 'user', display_name: 'Alice' };
      const { dashboardService } = await import('../../../api/client');
      (dashboardService.getOverview as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('down'));
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([mockInstance()]);
      renderPage();
      expect(await screen.findByText('Recent deploys did not load.')).toBeInTheDocument();
    });

    it('keeps the failing pill when the dashboard API fails', async () => {
      const { dashboardService } = await import('../../../api/client');
      (dashboardService.getOverview as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('down'));
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: 'f1', name: 'Broken', status: 'error' }),
      ]);
      renderPage();
      expect(await pill(/^1 failing/)).toBeInTheDocument();
      expect(await screen.findByText(/Cluster health and recent deploys did not load/)).toBeInTheDocument();
    });

    describe('failing and expiring follow the scope (#754)', () => {
      const renderMine = () => render(
        <MemoryRouter initialEntries={['/?scope=mine']}>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      const region = (name: string) => screen.getByRole('region', { name });
      const openPill = async (name: RegExp) => fireEvent.click(await screen.findByRole('button', { name }));
      const serverLists = async () => {
        const { dashboardService } = await import('../../../api/client');
        (dashboardService.getOverview as ReturnType<typeof vi.fn>).mockResolvedValue({
          clusters: [],
          recent_deployments: [],
          expiring_soon: [],
          failing_instances: [{ id: 'o1', name: 'Their Broken', namespace: 'ns', status: 'error', error_message: 'their error', updated_at: '' }],
        });
      };

      it('lists the failing stacks of the scope with their error, not the server list', async () => {
        await serverLists();
        (instanceService.listAll as ReturnType<typeof vi.fn>).mockImplementation((p?: { owner?: string }) => Promise.resolve(p?.owner
          ? [mockInstance({ id: 'm1', name: 'My Broken', status: 'error', error_message: 'my error' })]
          : []));
        renderMine();
        await openPill(/^1 failing/);
        expect(within(region('Failing Stacks')).getByText(/my error/)).toBeInTheDocument();
        expect(screen.queryByText(/their error/)).not.toBeInTheDocument();
      });

      it('shows the error of a live status message', async () => {
        await serverLists();
        (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([mockInstance({ id: 'm1', name: 'My Stack' })]);
        renderMine();
        await screen.findAllByText('My Stack');
        act(() => broadcastWs({ type: 'deployment.status', payload: { instance_id: 'm1', status: 'error', error_message: 'pull failed' } }));
        await openPill(/^1 failing/);
        expect(within(region('Failing Stacks')).getByText(/pull failed/)).toBeInTheDocument();
      });

      it('a live failure shows the new time and drops the old error text', async () => {
        await serverLists();
        (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([mockInstance({
          id: 'm1', name: 'My Stack', status: 'running', error_message: 'old failure', updated_at: '2026-01-01T00:00:00Z',
        })]);
        renderMine();
        await screen.findAllByText('My Stack');
        act(() => broadcastWs({ type: 'deployment.status', payload: { instance_id: 'm1', status: 'error' } }));
        await openPill(/^1 failing/);
        expect(within(region('Failing Stacks')).getByText(/Unknown error — just now/)).toBeInTheDocument();
        expect(screen.queryByText(/old failure/)).not.toBeInTheDocument();
      });

      it('takes an extended stack out of the expiring list', async () => {
        const user = userEvent.setup();
        await serverLists();
        const soon = new Date(Date.now() + 30 * 60_000).toISOString();
        const later = new Date(Date.now() + 5 * 3600_000).toISOString();
        (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
          mockInstance({ id: 'm1', name: 'Short Stack', expires_at: soon }),
        ]);
        (instanceService.extend as ReturnType<typeof vi.fn>).mockResolvedValue(mockInstance({ id: 'm1', name: 'Short Stack', expires_at: later }));
        renderMine();
        await openPill(/^1 expiring within 1 h/);
        const expiring = region('Expiring Soon');
        expect(within(expiring).getByText('Short Stack')).toBeInTheDocument();
        await user.click(within(expiring).getByRole('button', { name: /Extend TTL/ }));
        await user.click(await screen.findByRole('menuitem', { name: '+4 h' }));
        await waitFor(() => expect(screen.queryByRole('region', { name: 'Expiring Soon' })).not.toBeInTheDocument());
        expect(screen.queryByRole('button', { name: /expiring/ })).not.toBeInTheDocument();
      });
    });

  });

  describe('Filtering and Search', () => {
    it('filters instances by status', async () => {
      const user = userEvent.setup();
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: '1', name: 'Running Instance', status: 'running', namespace: 'stack-r' }),
        mockInstance({ id: '2', name: 'Stopped Instance', status: 'stopped', namespace: 'stack-s' }),
        mockInstance({ id: '3', name: 'Draft Instance', status: 'draft', namespace: 'stack-d' }),
      ]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Running Instance')).toBeInTheDocument();
      });

      await pickStatus(user, 'draft');
      expect(screen.getByText('Draft Instance')).toBeInTheDocument();
      expect(screen.queryByText('Running Instance')).not.toBeInTheDocument();
      expect(screen.queryByText('Stopped Instance')).not.toBeInTheDocument();
    });

    it('filters instances by search text', async () => {
      const user = userEvent.setup();
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: '1', name: 'Alpha Stack', namespace: 'stack-a' }),
        mockInstance({ id: '2', name: 'Beta Service', namespace: 'stack-b' }),
      ]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Alpha Stack')).toBeInTheDocument();
      });

      const searchInput = screen.getByPlaceholderText('Search stacks...');
      await user.type(searchInput, 'alpha');

      expect(screen.getByText('Alpha Stack')).toBeInTheDocument();
      expect(screen.queryByText('Beta Service')).not.toBeInTheDocument();
    });

    it.each([
      ['branch', 'feature/login'],
      ['owner', 'CAROL'],
      ['namespace', 'stack-gamma-ns'],
      ['definition', 'payments api'],
    ])('search matches the %s', async (_field, query) => {
      const user = userEvent.setup();
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({
          id: '1', name: 'Match Stack', branch: 'feature/login', owner_username: 'carol',
          namespace: 'stack-gamma-ns', definition_name: 'Payments API',
        }),
        mockInstance({ id: '2', name: 'Other Stack', branch: 'main', owner_username: 'dave', namespace: 'stack-o', definition_name: 'Web' }),
      ]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await screen.findByText('Other Stack');
      await user.type(screen.getByPlaceholderText('Search stacks...'), query);
      expect(screen.getByText('Match Stack')).toBeInTheDocument();
      expect(screen.queryByText('Other Stack')).not.toBeInTheDocument();
    });

    it.each(['queued', 'stopping', 'cleaning'])('the Status filter selects %s', async (status) => {
      const user = userEvent.setup();
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: '1', name: 'Target Stack', status: status as never }),
        mockInstance({ id: '2', name: 'Running Stack', status: 'running' }),
      ]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await screen.findByText('Running Stack');
      await pickStatus(user, status);
      expect(screen.getByText('Target Stack')).toBeInTheDocument();
      expect(screen.queryByText('Running Stack')).not.toBeInTheDocument();
    });

    it('shows the no-match state with Clear filters when a filter matches nothing', async () => {
      const user = userEvent.setup();
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: '1', name: 'Test Instance', namespace: 'stack-t' }),
      ]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Test Instance')).toBeInTheDocument();
      });

      const searchInput = screen.getByPlaceholderText('Search stacks...');
      await user.type(searchInput, 'nonexistent');

      expect(screen.getByText('No stacks match these filters')).toBeInTheDocument();
    });
  });

  describe('Empty results (#753)', () => {
    const renderPage = () => render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );

    it('offers Clear filters, not create, when a filter matches nothing', async () => {
      const user = userEvent.setup();
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: '1', name: 'Test Instance', status: 'running' }),
      ]);
      renderPage();
      await screen.findByText('Test Instance');

      await pickStatus(user, 'stopped');
      await user.type(screen.getByPlaceholderText('Search stacks...'), 'zzz');

      expect(screen.getByText('No stacks match these filters')).toBeInTheDocument();
      expect(screen.queryByText('No stacks found')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Create your first stack' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Clear filters' }));

      expect(screen.getByText('Test Instance')).toBeInTheDocument();
      expect(screen.getByPlaceholderText('Search stacks...')).toHaveValue('');
      expect(screen.queryByText('No stacks match these filters')).not.toBeInTheDocument();
    });

    it('keeps the create advice for a list that is really empty', async () => {
      (isSetupWizardDismissed as ReturnType<typeof vi.fn>).mockReturnValue(true);
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      renderPage();

      expect(await screen.findByText('No stacks found')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Create your first stack' })).toBeInTheDocument();
      expect(screen.queryByText('No stacks match these filters')).not.toBeInTheDocument();
      (isSetupWizardDismissed as ReturnType<typeof vi.fn>).mockReturnValue(false);
    });
  });

  describe('Definition name and expiry (#753)', () => {
    const renderPage = () => render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );

    it('shows definition_name on cards', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: '1', definition_name: 'Hello Stack' }),
      ]);
      renderPage();

      expect(await screen.findByText('Definition: Hello Stack')).toBeInTheDocument();
    });

    it('omits the line when the definition no longer exists', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([mockInstance({ id: '1' })]);
      renderPage();

      await screen.findByText('Test Instance');
      expect(screen.queryByText(/^Definition:/)).not.toBeInTheDocument();
    });
  });

  describe('Cards and Table view (#754)', () => {
    const renderTwo = () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: 'a', name: 'Alpha', status: 'draft', namespace: 'stack-a' }),
        mockInstance({ id: 'b', name: 'Beta', namespace: 'stack-b' }),
      ]);
      return render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>,
      );
    };

    it('shows cards by default and a table after the toggle, and keeps the choice', async () => {
      const user = userEvent.setup();
      renderTwo();
      await screen.findByRole('heading', { level: 2, name: 'Alpha' });
      const view = screen.getByRole('group', { name: 'View' });
      expect(within(view).getByRole('button', { name: 'Cards' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByRole('region', { name: 'Stacks' })).not.toBeInTheDocument();

      await user.click(within(view).getByRole('button', { name: 'Table' }));
      const table = within(screen.getByRole('region', { name: 'Stacks' })).getByRole('table');
      expect(within(table).getByRole('link', { name: 'Alpha' })).toBeInTheDocument();
      expect(within(table).getByRole('button', { name: 'Deploy Alpha' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { level: 2, name: 'Alpha' })).not.toBeInTheDocument();
      expect(localStorage.getItem('stackListView')).toBe('table');
    });

    it('opens in the stored view', async () => {
      localStorage.setItem('stackListView', 'table');
      renderTwo();
      expect(await screen.findByRole('region', { name: 'Stacks' })).toBeInTheDocument();
    });

    it('selects in the table with the same checkbox names', async () => {
      const user = userEvent.setup();
      localStorage.setItem('stackListView', 'table');
      renderTwo();
      const table = await screen.findByRole('region', { name: 'Stacks' });
      await user.click(within(table).getByRole('checkbox', { name: 'Select Alpha' }));
      expect(screen.getByText(/1 selected/i)).toBeInTheDocument();
    });

    it('falls back to cards when storage fails', async () => {
      const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
      try {
        renderTwo();
        expect(await screen.findByRole('heading', { level: 2, name: 'Alpha' })).toBeInTheDocument();
      } finally {
        get.mockRestore();
      }
    });
  });

  describe('card quick actions (#754)', () => {
    const later = () => new Date(Date.now() + 3 * 60 * 60_000).toISOString();
    const renderList = (list: ReturnType<typeof mockInstance>[]) => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(list);
      return render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>,
      );
    };

    it('offers Deploy for draft and stopped, Stop for running, and nothing for error', async () => {
      renderList([
        mockInstance({ id: 'd1', name: 'Draft One', status: 'draft', namespace: 'stack-d1' }),
        mockInstance({ id: 's1', name: 'Stopped One', status: 'stopped', namespace: 'stack-s1' }),
        mockInstance({ id: 'r1', name: 'Running One', status: 'running', namespace: 'stack-r1' }),
        mockInstance({ id: 'e1', name: 'Broken One', status: 'error', namespace: 'stack-e1' }),
      ]);
      expect(await screen.findByRole('button', { name: 'Deploy Draft One' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Deploy Stopped One' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Stop Running One' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Deploy Running One' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Broken One$/ })).not.toBeInTheDocument();
    });

    it('deploys after the preview is confirmed', async () => {
      const user = userEvent.setup();
      (instanceService.deploy as ReturnType<typeof vi.fn>).mockResolvedValue({});
      renderList([mockInstance({ id: 'd1', name: 'Draft One', status: 'draft', namespace: 'stack-d1' })]);
      await user.click(await screen.findByRole('button', { name: 'Deploy Draft One' }));
      const dialog = await screen.findByRole('dialog');
      expect(instanceService.deployPreview).toHaveBeenCalledWith('d1');
      expect(instanceService.deploy).not.toHaveBeenCalled();
      await user.click(await within(dialog).findByRole('button', { name: 'Deploy' }));
      await waitFor(() => expect(instanceService.deploy).toHaveBeenCalledWith('d1'));
      expect(await screen.findByText('Deployment started for Draft One')).toBeInTheDocument();
    });

    it('shows the API error when the deploy fails', async () => {
      const user = userEvent.setup();
      (instanceService.deploy as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('quota'));
      renderList([mockInstance({ id: 'd1', name: 'Draft One', status: 'draft', namespace: 'stack-d1' })]);
      await user.click(await screen.findByRole('button', { name: 'Deploy Draft One' }));
      const dialog = await screen.findByRole('dialog');
      await user.click(await within(dialog).findByRole('button', { name: 'Deploy' }));
      expect(await screen.findByText('Failed to start deployment of Draft One')).toBeInTheDocument();
    });

    it('disables Deploy while the deploy request runs', async () => {
      const user = userEvent.setup();
      let finish: (v: unknown) => void = () => {};
      (instanceService.deploy as ReturnType<typeof vi.fn>).mockReturnValue(new Promise((r) => { finish = r; }));
      renderList([mockInstance({ id: 'd1', name: 'Draft One', status: 'draft', namespace: 'stack-d1' })]);
      await user.click(await screen.findByRole('button', { name: 'Deploy Draft One' }));
      await user.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Deploy' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Deploy Draft One' })).toBeDisabled());
      await act(async () => { finish({}); });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Deploy Draft One' })).toBeEnabled());
    });

    it('keeps the stack name in the stop dialog while it closes', async () => {
      const user = userEvent.setup();
      renderList([mockInstance({ id: 'r1', name: 'Running One', status: 'running', namespace: 'stack-r1' })]);
      await user.click(await screen.findByRole('button', { name: 'Stop Running One' }));
      const dialog = await screen.findByRole('dialog', { name: 'Stop Running One?' });
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByText('Stop ?')).not.toBeInTheDocument();
    });

    it('stops only after the confirmation', async () => {
      const user = userEvent.setup();
      (instanceService.stop as ReturnType<typeof vi.fn>).mockResolvedValue({});
      renderList([mockInstance({ id: 'r1', name: 'Running One', status: 'running', namespace: 'stack-r1' })]);
      await user.click(await screen.findByRole('button', { name: 'Stop Running One' }));
      const dialog = await screen.findByRole('dialog', { name: 'Stop Running One?' });
      expect(instanceService.stop).not.toHaveBeenCalled();
      await user.click(within(dialog).getByRole('button', { name: 'Stop' }));
      await waitFor(() => expect(instanceService.stop).toHaveBeenCalledWith('r1'));
      expect(await screen.findByText('Stop started for Running One')).toBeInTheDocument();
    });

    it('offers Extend on a running stack with an expiry', async () => {
      renderList([
        mockInstance({ id: 'r1', name: 'Running One', status: 'running', namespace: 'stack-r1', expires_at: later() }),
        mockInstance({ id: 'r2', name: 'No Expiry', status: 'running', namespace: 'stack-r2' }),
        mockInstance({ id: 's1', name: 'Stopped One', status: 'stopped', namespace: 'stack-s1', expires_at: later() }),
      ]);
      expect(await screen.findByRole('button', { name: 'Extend Running One' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Extend No Expiry' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Extend Stopped One' })).not.toBeInTheDocument();
    });

    it('shows actions only on the stacks a user with role user owns', async () => {
      authState.user = { id: 'u1', username: 'alice', role: 'user', display_name: 'Alice' };
      renderList([
        mockInstance({ id: 'd1', name: 'Mine', status: 'draft', namespace: 'stack-d1', owner_id: 'u1' }),
        mockInstance({ id: 'd2', name: 'Theirs', status: 'draft', namespace: 'stack-d2', owner_id: 'u2' }),
      ]);
      expect(await screen.findByRole('button', { name: 'Deploy Mine' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Deploy Theirs' })).not.toBeInTheDocument();
    });
  });

  describe('Instance Card Details', () => {
    it('shows cluster name on instance card when cluster_id is set', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: '1', name: 'Clustered Instance', namespace: 'stack-c', cluster_id: 'c1' }),
      ]);
      (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: 'c1', name: 'production', health_status: 'healthy', is_default: true },
      ]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Clustered Instance')).toBeInTheDocument();
      });
      expect(screen.getByText('Cluster: production')).toBeInTheDocument();
    });

    it('shows last deployed timestamp on instance card', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({
          id: '1',
          name: 'My App',
          status: 'running',
          namespace: 'stack-d',
          last_deployed_at: '2026-03-28T10:00:00Z',
        }),
      ]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('My App')).toBeInTheDocument();
      });
      // The deployed timestamp is shown as relative time with "Deployed" prefix
      expect(screen.getByText(/Deployed\s/)).toBeInTheDocument();
    });

    it('fetches and displays URLs for running instances', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: '1', name: 'Running App', status: 'running', namespace: 'stack-app' }),
      ]);
      (instanceService.getStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
        namespace: 'stack-app',
        status: 'healthy',
        ingresses: [{ url: 'https://app.example.com' }],
        charts: [],
        pods: [],
      });
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Running App')).toBeInTheDocument();
      });
      await waitFor(() => {
        expect(screen.getByText('https://app.example.com')).toBeInTheDocument();
      });
    });

    it('shows the primary ingress URL when one ingress is marked primary', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: '1', name: 'Tools App', status: 'running', namespace: 'stack-tools' }),
      ]);
      (instanceService.getStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
        namespace: 'stack-tools',
        status: 'healthy',
        ingresses: [
          { url: 'https://tools-db.example.com' },
          { url: 'https://tools.example.com', primary: true },
        ],
        charts: [],
        pods: [],
      });
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('https://tools.example.com')).toBeInTheDocument();
      });
      expect(screen.queryByText('https://tools-db.example.com')).not.toBeInTheDocument();
    });

    describe('status requests (#754)', () => {
      const noUrl = { namespace: 'stack-r1', status: 'healthy', ingresses: [], charts: [], last_checked: '' };
      const renderPair = () => {
        (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
          mockInstance({ id: 'r1', name: 'No Url App', status: 'running', namespace: 'stack-r1' }),
          mockInstance({ id: 's1', name: 'Other App', status: 'stopped', namespace: 'stack-s1' }),
        ]);
        render(
          <MemoryRouter>
            <NotificationProvider>
              <Dashboard />
            </NotificationProvider>
          </MemoryRouter>,
        );
      };
      const callsFor = (id: string) =>
        (instanceService.getStatus as ReturnType<typeof vi.fn>).mock.calls.filter(([arg]) => arg === id).length;
      // A status change of another stack changes the list without a reload.
      const changeList = (status: string) =>
        act(() => { broadcastWs({ type: 'deployment.status', payload: { instance_id: 's1', status } }); });

      it('asks once for a running stack without a URL, also when the list changes', async () => {
        (instanceService.getStatus as ReturnType<typeof vi.fn>).mockResolvedValue(noUrl);
        renderPair();
        await screen.findByRole('img', { name: 'Pod health: healthy' });
        expect(callsFor('r1')).toBe(1);
        changeList('stopping');
        changeList('stopped');
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        expect(callsFor('r1')).toBe(1);
      });

      it('asks again after a failed request', async () => {
        (instanceService.getStatus as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('down'));
        renderPair();
        await waitFor(() => expect(callsFor('r1')).toBe(1));
        changeList('stopping');
        await waitFor(() => expect(callsFor('r1')).toBe(2));
      });

      it('takes a late URL from the instance.status message', async () => {
        (instanceService.getStatus as ReturnType<typeof vi.fn>).mockResolvedValue(noUrl);
        renderPair();
        await screen.findByRole('img', { name: 'Pod health: healthy' });
        act(() => {
          broadcastWs({
            type: 'instance.status',
            payload: { instance_id: 'r1', status: 'healthy', namespace_status: { ...noUrl, ingresses: [{ url: 'https://late.example.com' }] } },
          });
        });
        expect(await screen.findByText('https://late.example.com')).toBeInTheDocument();
      });

      it('asks again after the WebSocket reconnects, because messages can be lost', async () => {
        (instanceService.getStatus as ReturnType<typeof vi.fn>).mockResolvedValue(noUrl);
        renderPair();
        await screen.findByRole('img', { name: 'Pod health: healthy' });
        expect(callsFor('r1')).toBe(1);
        const listCalls = (instanceService.listAll as ReturnType<typeof vi.fn>).mock.calls.length;
        act(() => { broadcastWs({ type: 'ws.reconnected', payload: {} }); });
        await waitFor(() => expect(callsFor('r1')).toBe(2));
        // A deploy, create or delete in the gap was lost too. The mock calls each
        // handler version it captured, so count "more", not an exact number.
        await waitFor(() => expect((instanceService.listAll as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(listCalls));
      });

      it('asks again when a deploy of the stack finishes', async () => {
        (instanceService.getStatus as ReturnType<typeof vi.fn>).mockResolvedValue(noUrl);
        renderPair();
        await screen.findByRole('img', { name: 'Pod health: healthy' });
        act(() => { broadcastWs({ type: 'deployment.status', payload: { instance_id: 'r1', status: 'running' } }); });
        await waitFor(() => expect(callsFor('r1')).toBe(2));
      });
    });

    it('fetches the URL again and reloads the list when a deploy finishes', async () => {
      const listAll = instanceService.listAll as ReturnType<typeof vi.fn>;
      const getStatus = instanceService.getStatus as ReturnType<typeof vi.fn>;
      listAll.mockResolvedValue([
        mockInstance({ id: 'r1', name: 'Redeploy App', status: 'running', namespace: 'stack-r1' }),
      ]);
      getStatus.mockResolvedValue({
        namespace: 'stack-r1', status: 'healthy',
        ingresses: [{ url: 'https://r1-db.example.com' }], charts: [], pods: [],
      });
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('https://r1-db.example.com')).toBeInTheDocument();
      });
      const listCallsBefore = listAll.mock.calls.length;

      getStatus.mockResolvedValue({
        namespace: 'stack-r1', status: 'healthy',
        ingresses: [{ url: 'https://r1-db.example.com' }, { url: 'https://r1.example.com', primary: true }],
        charts: [], pods: [],
      });
      act(() => {
        broadcastWs({ type: 'deployment.status', payload: { instance_id: 'r1', status: 'deploying' } });
        broadcastWs({ type: 'deployment.status', payload: { instance_id: 'r1', status: 'running' } });
      });

      await waitFor(() => {
        expect(screen.getByText('https://r1.example.com')).toBeInTheDocument();
      }, { timeout: 3000 });
      await waitFor(() => {
        expect(listAll.mock.calls.length).toBe(listCallsBefore + 1);
      }, { timeout: 3000 });
    });

    it.each([
      ['healthy', 'CheckCircleIcon'],
      ['progressing', 'AutorenewIcon'],
      ['degraded', 'WarningAmberIcon'],
      ['error', 'CancelIcon'],
      ['not_found', 'HelpOutlineOutlinedIcon'],
    ])('shows pod health %s with its own shape and a name', async (status, iconTestId) => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: 'inst-h', name: 'Health App', status: 'running', namespace: 'stack-h' }),
      ]);
      (instanceService.getStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
        namespace: 'stack-h',
        status,
        charts: [],
        last_checked: '2026-01-01T00:00:00Z',
      });
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      const icon = await screen.findByRole('img', { name: `Pod health: ${status}` });
      // Colour alone must not tell the states apart: each has its own icon.
      expect(icon).toHaveAttribute('data-testid', iconTestId);
    });

    // The list loads twice under StrictMode, and a WebSocket event can reload it at
    // any time. A new list while a status request runs must not lose its answer.
    it('keeps the pod health when the list changes while the status is loading', async () => {
      const list = () => [mockInstance({ id: 'inst-h', name: 'Health App', status: 'running', namespace: 'stack-h' })];
      const answers: Array<(value: unknown) => void> = [];
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockImplementation(
        () => new Promise((resolve) => { answers.push(resolve); }),
      );
      let answerStatus: (value: unknown) => void = () => undefined;
      (instanceService.getStatus as ReturnType<typeof vi.fn>).mockReturnValue(new Promise((resolve) => { answerStatus = resolve; }));
      render(
        <StrictMode>
          <MemoryRouter>
            <NotificationProvider>
              <Dashboard />
            </NotificationProvider>
          </MemoryRouter>
        </StrictMode>
      );
      await waitFor(() => expect(answers).toHaveLength(2));
      // The StrictMode remount made answers[0] stale; answers[1] starts the status request.
      await act(async () => { answers[1](list()); });
      await waitFor(() => expect(instanceService.getStatus).toHaveBeenCalledTimes(1));
      // A reload changes the list while that request runs.
      act(() => { broadcastWs({ type: 'instance.created', payload: { instance_id: 'inst-new' } }); });
      await waitFor(() => expect(answers).toHaveLength(3), { timeout: 3000 });
      await act(async () => { answers[2](list()); });
      await screen.findAllByText('Health App');
      await act(async () => {
        answerStatus({ namespace: 'stack-h', status: 'degraded', charts: [], last_checked: '2026-01-01T00:00:00Z' });
      });
      expect(await screen.findByRole('img', { name: 'Pod health: degraded' })).toBeInTheDocument();
    });

    // A status request can start during a deploy and answer after the deploy finished.
    // That answer describes the old deploy: it must not stick to the card.
    // A deploy where only some charts succeed finishes as partial.
    describe.each(['running', 'partial'])('a status answer that spans the end of a deploy (%s)', (finalStatus) => {
      const statusAnswer = (status: string) => ({ namespace: 'stack-h', status, charts: [], last_checked: '2026-01-01T00:00:00Z' });

      const startDeployThatFinishes = async () => {
        (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
          mockInstance({ id: 'inst-h', name: 'Health App', status: 'deploying', namespace: 'stack-h' }),
        ]);
        const answers: Array<(value: unknown) => void> = [];
        (instanceService.getStatus as ReturnType<typeof vi.fn>).mockImplementation(
          () => new Promise((resolve) => { answers.push(resolve); }),
        );
        render(
          <MemoryRouter>
            <NotificationProvider>
              <Dashboard />
            </NotificationProvider>
          </MemoryRouter>
        );
        await waitFor(() => expect(answers).toHaveLength(1));
        act(() => broadcastWs({ type: 'deployment.status', payload: { instance_id: 'inst-h', status: finalStatus } }));
        return answers;
      };

      it('discards the old answer and asks again', async () => {
        const answers = await startDeployThatFinishes();
        await waitFor(() => expect(answers).toHaveLength(2));

        await act(async () => { answers[0](statusAnswer('degraded')); });
        expect(screen.queryByRole('img', { name: 'Pod health: degraded' })).not.toBeInTheDocument();

        await act(async () => { answers[1](statusAnswer('healthy')); });
        expect(await screen.findByRole('img', { name: 'Pod health: healthy' })).toBeInTheDocument();
      });

      it('keeps the new answer when the old one comes last', async () => {
        const answers = await startDeployThatFinishes();
        await waitFor(() => expect(answers).toHaveLength(2));

        await act(async () => { answers[1](statusAnswer('healthy')); });
        expect(await screen.findByRole('img', { name: 'Pod health: healthy' })).toBeInTheDocument();
        await act(async () => { answers[0](statusAnswer('degraded')); });
        expect(screen.getByRole('img', { name: 'Pod health: healthy' })).toBeInTheDocument();
        expect(screen.queryByRole('img', { name: 'Pod health: degraded' })).not.toBeInTheDocument();
      });

      it('has the new answer even when the scheduled reload ran before the old answer', async () => {
        const answers = await startDeployThatFinishes();
        // The reload after the deploy finds the ID in flight and asks nothing itself.
        await waitFor(() => expect(instanceService.listAll).toHaveBeenCalledTimes(2), { timeout: 3000 });

        await act(async () => { answers[0](statusAnswer('degraded')); });
        await waitFor(() => expect(answers).toHaveLength(2));
        await act(async () => { answers[1](statusAnswer('healthy')); });
        expect(await screen.findByRole('img', { name: 'Pod health: healthy' })).toBeInTheDocument();
        expect(screen.queryByRole('img', { name: 'Pod health: degraded' })).not.toBeInTheDocument();
      });
    });

    it('shows pod health when status is fetched for running instance', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: 'inst-h', name: 'Healthy App', status: 'running', namespace: 'stack-h' }),
      ]);
      (instanceService.getStatus as ReturnType<typeof vi.fn>).mockResolvedValue({
        namespace: 'stack-h',
        status: 'healthy',
        charts: [],
        last_checked: '2026-01-01T00:00:00Z',
      });
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Healthy App')).toBeInTheDocument();
      });
      await waitFor(() => {
        expect(screen.getByRole('img', { name: /pod health: healthy/i })).toBeInTheDocument();
      });
    });

    it('links the stack name to the detail page (#754)', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: 'inst-1', name: 'My Stack', namespace: 'stack-my', owner_username: 'carol' }),
      ]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('My Stack')).toBeInTheDocument();
      });
      const link = screen.getByRole('link', { name: 'My Stack' });
      expect(link).toHaveAttribute('href', '/stack-instances/inst-1');
      expect(screen.getByRole('heading', { level: 2, name: 'My Stack' })).toContainElement(link);
      expect(screen.queryByRole('button', { name: 'Details' })).not.toBeInTheDocument();
      expect(screen.getByText('Owner: carol')).toBeInTheDocument();
    });

    it('shows the error reason on a failed card only (#754)', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockInstance({ id: 'e1', name: 'Broken', namespace: 'stack-b', status: 'error', error_message: 'image pull failed' }),
        mockInstance({ id: 'r1', name: 'Fine', namespace: 'stack-f', status: 'running', error_message: 'old failure' }),
      ]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      const reason = await screen.findByText('image pull failed');
      expect(reason).toHaveAttribute('title', 'image pull failed');
      expect(screen.queryByText('old failure')).not.toBeInTheDocument();
    });
  });

  describe('Navigation Buttons', () => {
    it('renders Create Instance button', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByRole('heading', { level: 1, name: 'Stacks' })).toBeInTheDocument();
      });
      expect(screen.getByRole('button', { name: /create instance/i })).toBeInTheDocument();
    });

    it('renders Compare button', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByRole('heading', { level: 1, name: 'Stacks' })).toBeInTheDocument();
      });
      expect(screen.getByRole('button', { name: /compare/i })).toBeInTheDocument();
    });
  });

  describe('Setup Wizard', () => {
    beforeEach(() => {
      (isSetupWizardDismissed as ReturnType<typeof vi.fn>).mockReturnValue(false);
    });

    it('shows wizard when no clusters and no instances', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Welcome to K8s Stack Manager')).toBeInTheDocument();
      });
    });

    it('does not show wizard when all resources exist', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([mockInstance()]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByRole('heading', { level: 1, name: 'Stacks' })).toBeInTheDocument();
      });
      expect(screen.queryByText('Welcome to K8s Stack Manager')).not.toBeInTheDocument();
    });

    it('shows wizard at step 2 when clusters exist but no templates', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (templateService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Welcome to K8s Stack Manager')).toBeInTheDocument();
      });
      expect(screen.getByRole('button', { name: 'Create a Template' })).toBeInTheDocument();
    });

    it('shows wizard at step 3 when a cluster and a template exist but no instance', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Welcome to K8s Stack Manager')).toBeInTheDocument();
      });
      expect(screen.getByText('Step 3 of 3')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Deploy an Instance' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { level: 1, name: 'Stacks' })).not.toBeInTheDocument();
    });

    it('does not show wizard at step 3 when dismissed', async () => {
      (isSetupWizardDismissed as ReturnType<typeof vi.fn>).mockReturnValue(true);
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('No stacks found')).toBeInTheDocument();
      });
      expect(screen.queryByText('Welcome to K8s Stack Manager')).not.toBeInTheDocument();
    });

    it('does not show wizard when a search matches no instance', async () => {
      const user = userEvent.setup();
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([mockInstance()]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Test Instance')).toBeInTheDocument();
      });
      await user.type(screen.getByPlaceholderText('Search stacks...'), 'no-match-xyz');
      await waitFor(() => {
        expect(screen.getByText('No stacks match these filters')).toBeInTheDocument();
      });
      expect(screen.queryByText('Welcome to K8s Stack Manager')).not.toBeInTheDocument();
    });

    it('does not show wizard when a status filter matches no instance', async () => {
      const user = userEvent.setup();
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([mockInstance({ status: 'running' })]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Test Instance')).toBeInTheDocument();
      });
      await pickStatus(user, 'stopped');
      await waitFor(() => {
        expect(screen.getByText('No stacks match these filters')).toBeInTheDocument();
      });
      expect(screen.queryByText('Welcome to K8s Stack Manager')).not.toBeInTheDocument();
    });

    it('does not show wizard when dismissed', async () => {
      (isSetupWizardDismissed as ReturnType<typeof vi.fn>).mockReturnValue(true);
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('No stacks found')).toBeInTheDocument();
      });
      expect(screen.queryByText('Welcome to K8s Stack Manager')).not.toBeInTheDocument();
    });

    it('hides wizard and shows dashboard when skip is clicked', async () => {
      const user = userEvent.setup();
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Dashboard />
          </NotificationProvider>
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('Welcome to K8s Stack Manager')).toBeInTheDocument();
      });
      await user.click(screen.getByText('Skip setup'));
      await waitFor(() => {
        expect(screen.queryByText('Welcome to K8s Stack Manager')).not.toBeInTheDocument();
      });
    });
  });

  describe('Scope chips (#703)', () => {
    type ListParams = { owner?: string; following?: string; team?: string } | undefined;
    const listAll = () => instanceService.listAll as ReturnType<typeof vi.fn>;
    const listParams = () => listAll().mock.calls.map((c) => c[0] as ListParams);
    const lastParams = () => listParams()[listParams().length - 1];
    const myStack = mockInstance({ id: 'm1', name: 'My Stack', owner_id: '1' });
    const otherStack = mockInstance({ id: 'o1', name: 'Other Stack', owner_id: '2' });
    const followedStack = mockInstance({ id: 'f1', name: 'Followed Stack', owner_id: '2' });

    /** Answer listAll by its filter. */
    const serve = (rows: { mine?: unknown[]; following?: unknown[]; team?: unknown[]; all?: unknown[] }) => {
      listAll().mockImplementation((p: ListParams) =>
        Promise.resolve(p?.owner ? rows.mine ?? []
          : p?.following ? rows.following ?? []
            : p?.team ? rows.team ?? [] : rows.all ?? []));
    };
    const teamStack = mockInstance({ id: 't1', name: 'Team Stack', owner_id: '2' });
    /** The caller is in n teams; n < 0 makes the teams load fail. */
    const withTeams = (n: number) => {
      const listMine = teamService.listMine as ReturnType<typeof vi.fn>;
      if (n < 0) listMine.mockRejectedValue(new Error('teams down'));
      else listMine.mockResolvedValue(Array.from({ length: n }, (_, i) => ({ id: `team-${i}`, name: `Team ${i}` })));
    };
    const chipTexts = async () => within(await scopeGroup()).getAllByRole('button').map((c) => c.textContent);

    const LocationProbe = () => <div data-testid="location">{useLocation().search}</div>;
    const renderAt = (entry = '/') => render(
      <MemoryRouter initialEntries={[entry]}>
        <NotificationProvider>
          <Dashboard />
          <LocationProbe />
        </NotificationProvider>
      </MemoryRouter>
    );
    const scopeGroup = () => screen.findByRole('group', { name: 'Stack scope' });
    const scopeChip = async (name: string) => within(await scopeGroup()).getByRole('button', { name });
    const expectPressed = async (name: string) => {
      await waitFor(async () => expect(await scopeChip(name)).toHaveAttribute('aria-pressed', 'true'));
    };

    describe('search and status in the URL (#754)', () => {
      const stoppedOther = mockInstance({ id: 'o2', name: 'Other Stopped', owner_id: '2', status: 'stopped' });
      const location = () => new URLSearchParams(screen.getByTestId('location').textContent ?? '');

      it('reads the search and the status from the URL', async () => {
        serve({ all: [myStack, otherStack, stoppedOther] });
        renderAt('/?scope=all&q=other&status=running');
        expect(await screen.findByText('Other Stack')).toBeInTheDocument();
        expect(screen.getByPlaceholderText('Search stacks...')).toHaveValue('other');
        expect(screen.getByRole('combobox', { name: 'Status' })).toHaveTextContent('running');
        expect(screen.queryByText('My Stack')).not.toBeInTheDocument();
        expect(screen.queryByText('Other Stopped')).not.toBeInTheDocument();
      });

      it('writes the search and the status to the URL', async () => {
        const user = userEvent.setup();
        serve({ all: [myStack, otherStack, stoppedOther] });
        renderAt('/?scope=all');
        await screen.findByText('Other Stack');
        await user.type(screen.getByPlaceholderText('Search stacks...'), 'other');
        await pickStatus(user, 'stopped');
        await waitFor(() => expect(location().get('q')).toBe('other'));
        expect(location().get('status')).toBe('stopped');
        expect(location().get('scope')).toBe('all');
        await pickStatus(user, 'All Statuses');
        await waitFor(() => expect(location().has('status')).toBe(false));
      });

      it('focuses the search field for focus=search and removes it from the URL (#842)', async () => {
        const user = userEvent.setup();
        serve({ all: [myStack, otherStack, stoppedOther] });
        renderAt('/?scope=all&focus=search&q=other');
        await screen.findByText('Other Stack');
        const field = screen.getByPlaceholderText('Search stacks...');
        await waitFor(() => expect(field).toHaveFocus());
        await waitFor(() => expect(location().has('focus')).toBe(false));
        expect(location().get('q')).toBe('other');
        expect(location().get('scope')).toBe('all');
        await user.type(field, 'x');
        await waitFor(() => expect(location().get('q')).toBe('otherx'));
        expect(field).toHaveFocus();
      });

      it('keeps focus=search while the setup wizard shows, and focuses the field after Skip setup (#842)', async () => {
        (isSetupWizardDismissed as ReturnType<typeof vi.fn>).mockReturnValue(false);
        (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
        const user = userEvent.setup();
        serve({ all: [] });
        renderAt('/?scope=all&focus=search');
        await user.click(await screen.findByRole('button', { name: 'Skip setup' }));
        const field = await screen.findByPlaceholderText('Search stacks...');
        await waitFor(() => expect(field).toHaveFocus());
        await waitFor(() => expect(location().has('focus')).toBe(false));
      });

      it('shows all statuses for an unknown status in the URL', async () => {
        serve({ all: [myStack, stoppedOther] });
        renderAt('/?scope=all&status=bogus');
        expect(await screen.findByText('Other Stopped')).toBeInTheDocument();
        expect(screen.getByText('My Stack')).toBeInTheDocument();
        expect(screen.getByRole('combobox', { name: 'Status' })).toHaveTextContent('All Statuses');
      });

      it('Clear filters removes the search and the status and keeps the scope', async () => {
        const user = userEvent.setup();
        serve({ all: [myStack, otherStack] });
        renderAt('/?scope=all&q=nothing-matches&status=running');
        await user.click(await screen.findByRole('button', { name: 'Clear filters' }));
        expect(await screen.findByText('Other Stack')).toBeInTheDocument();
        expect(location().has('q')).toBe(false);
        expect(location().has('status')).toBe(false);
        expect(location().get('scope')).toBe('all');
      });

      it('a scope change keeps the search and the status', async () => {
        const user = userEvent.setup();
        serve({ mine: [myStack], all: [myStack, otherStack] });
        renderAt('/?scope=all&q=stack&status=running');
        await screen.findByText('Other Stack');
        await user.click(await scopeChip('Mine'));
        await expectPressed('Mine');
        expect(location().get('q')).toBe('stack');
        expect(location().get('status')).toBe('running');
      });

      it('follows a change of the search in the URL from outside the page', async () => {
        const user = userEvent.setup();
        const GoTo = () => {
          const navigate = useNavigate();
          return <button type="button" onClick={() => navigate('/?scope=all&q=my')}>go</button>;
        };
        serve({ all: [myStack, otherStack] });
        render(
          <MemoryRouter initialEntries={['/?scope=all&q=other']}>
            <NotificationProvider>
              <Dashboard />
              <GoTo />
            </NotificationProvider>
          </MemoryRouter>
        );
        await screen.findByText('Other Stack');
        await user.click(screen.getByRole('button', { name: 'go' }));
        await waitFor(() => expect(screen.getByPlaceholderText('Search stacks...')).toHaveValue('my'));
        expect(screen.getByText('My Stack')).toBeInTheDocument();
        expect(screen.queryByText('Other Stack')).not.toBeInTheDocument();
      });

      it('keeps a search for the word All in the URL', async () => {
        const user = userEvent.setup();
        serve({ all: [myStack, otherStack] });
        renderAt('/?scope=all');
        await screen.findByText('Other Stack');
        await user.type(screen.getByPlaceholderText('Search stacks...'), 'All');
        await waitFor(() => expect(location().get('q')).toBe('All'));
      });

      it('an outside URL change that keeps q does not drop the text being typed', async () => {
        const GoTo = () => {
          const navigate = useNavigate();
          return <button type="button" onClick={() => navigate('/?scope=mine')}>go</button>;
        };
        serve({ mine: [myStack], all: [myStack, otherStack] });
        render(
          <MemoryRouter initialEntries={['/?scope=all']}>
            <NotificationProvider>
              <Dashboard />
              <GoTo />
              <LocationProbe />
            </NotificationProvider>
          </MemoryRouter>
        );
        await screen.findByText('Other Stack');
        act(() => {
          fireEvent.change(screen.getByPlaceholderText('Search stacks...'), { target: { value: 'my' } });
          fireEvent.click(screen.getByRole('button', { name: 'go' }));
        });
        await waitFor(() => expect(location().get('q')).toBe('my'));
        expect(screen.getByPlaceholderText('Search stacks...')).toHaveValue('my');
      });

      it('a scope click before the typed search reaches the URL keeps the search', async () => {
        serve({ mine: [myStack], all: [myStack, otherStack] });
        renderAt('/?scope=all');
        await screen.findByText('Other Stack');
        const mine = await scopeChip('Mine');
        act(() => {
          fireEvent.change(screen.getByPlaceholderText('Search stacks...'), { target: { value: 'my' } });
          fireEvent.click(mine);
        });
        await expectPressed('Mine');
        await waitFor(() => expect(location().get('q')).toBe('my'));
        expect(location().get('scope')).toBe('mine');
      });

      describe('cluster, definition and owner filters', () => {
        const alpha = mockInstance({ id: 'a', name: 'Alpha Stack', owner_id: '1', owner_username: 'alice', stack_definition_id: 'd1', definition_name: 'Web', cluster_id: 'c1', cluster_name: 'east' });
        const beta = mockInstance({ id: 'b', name: 'Beta Stack', owner_id: '2', owner_username: 'bob', stack_definition_id: 'd2', definition_name: 'Api', cluster_id: 'c2', cluster_name: 'west' });
        const gamma = mockInstance({ id: 'c', name: 'Gamma Stack', owner_id: '2', owner_username: 'bob', stack_definition_id: 'd1', definition_name: 'Web', cluster_id: '' });
        const pick = async (user: ReturnType<typeof userEvent.setup>, label: string, option: string) => {
          await user.click(screen.getByRole('combobox', { name: label }));
          await user.click(await screen.findByRole('option', { name: option }));
        };
        const shown = () => ['Alpha Stack', 'Beta Stack', 'Gamma Stack'].filter((n) => screen.queryByText(n));

        it('filters by owner and definition and writes their IDs to the URL', async () => {
          const user = userEvent.setup();
          serve({ all: [alpha, beta, gamma] });
          renderAt('/?scope=all');
          await screen.findByText('Gamma Stack');
          await pick(user, 'Owner', 'bob');
          expect(shown()).toEqual(['Beta Stack', 'Gamma Stack']);
          await pick(user, 'Definition', 'Web');
          expect(shown()).toEqual(['Gamma Stack']);
          await waitFor(() => expect(location().get('owner')).toBe('2'));
          expect(location().get('definition')).toBe('d1');
          await pick(user, 'Owner', 'All owners');
          await waitFor(() => expect(location().has('owner')).toBe(false));
        });

        it('reads the cluster from the URL and lists only clusters in the scope', async () => {
          const user = userEvent.setup();
          serve({ all: [alpha, beta, gamma] });
          renderAt('/?scope=all&cluster=c2');
          expect(await screen.findByText('Beta Stack')).toBeInTheDocument();
          expect(shown()).toEqual(['Beta Stack']);
          await user.click(screen.getByRole('combobox', { name: 'Cluster' }));
          expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['All clusters', 'east', 'west']);
        });

        it('hides a filter with fewer than two values', async () => {
          serve({ all: [alpha, mockInstance({ ...alpha, id: 'a2', name: 'Alpha Two' })] });
          renderAt('/?scope=all');
          await screen.findByText('Alpha Two');
          expect(screen.queryByRole('combobox', { name: 'Owner' })).not.toBeInTheDocument();
          expect(screen.queryByRole('combobox', { name: 'Definition' })).not.toBeInTheDocument();
          expect(screen.queryByRole('combobox', { name: 'Cluster' })).not.toBeInTheDocument();
        });

        it('shows the dropdown of an active filter even with one value', async () => {
          const user = userEvent.setup();
          serve({ all: [alpha, gamma] });
          renderAt('/?scope=all&cluster=c1');
          expect(await screen.findByText('Alpha Stack')).toBeInTheDocument();
          expect(shown()).toEqual(['Alpha Stack']);
          await pick(user, 'Cluster', 'All clusters');
          expect(await screen.findByText('Gamma Stack')).toBeInTheDocument();
        });

        it('shows all stacks for an unknown ID in the URL', async () => {
          serve({ all: [alpha, beta, gamma] });
          renderAt('/?scope=all&owner=nobody');
          await screen.findByText('Gamma Stack');
          expect(shown()).toEqual(['Alpha Stack', 'Beta Stack', 'Gamma Stack']);
          expect(screen.getByRole('combobox', { name: 'Owner' })).toHaveTextContent('All owners');
        });

        it('Clear filters removes them', async () => {
          const user = userEvent.setup();
          serve({ all: [alpha, beta, gamma] });
          renderAt('/?scope=all&owner=1&definition=d2');
          await user.click(await screen.findByRole('button', { name: 'Clear filters' }));
          expect(await screen.findByText('Gamma Stack')).toBeInTheDocument();
          expect(location().has('owner')).toBe(false);
          expect(location().has('definition')).toBe(false);
          expect(location().get('scope')).toBe('all');
        });
      });

      it('Escape clears the search in the URL', async () => {
        const user = userEvent.setup();
        serve({ all: [myStack, otherStack] });
        renderAt('/?scope=all&q=other');
        await screen.findByText('Other Stack');
        await user.keyboard('{Escape}');
        await waitFor(() => expect(location().has('q')).toBe(false));
        expect(screen.getByText('My Stack')).toBeInTheDocument();
      });
    });

    it('shows the four scope chips', async () => {
      serve({ mine: [myStack], all: [myStack, otherStack] });
      renderAt();
      const group = await scopeGroup();
      const chips = within(group).getAllByRole('button');
      expect(chips.map((c) => c.textContent)).toEqual(['All', 'Mine', 'Following', 'Favorites']);
      await waitFor(() => expect(chips.filter((c) => c.getAttribute('aria-pressed') === 'true')).toHaveLength(1));
    });

    it('hides My team for a user in no team', async () => {
      serve({ mine: [myStack], all: [myStack, otherStack] });
      renderAt();
      await expectPressed('Mine');
      expect(await chipTexts()).toEqual(['All', 'Mine', 'Following', 'Favorites']);
    });

    it('hides My team when the teams load fails', async () => {
      withTeams(-1);
      serve({ mine: [myStack], all: [myStack, otherStack] });
      renderAt();
      expect(await screen.findByText('My Stack')).toBeInTheDocument();
      expect(await chipTexts()).toEqual(['All', 'Mine', 'Following', 'Favorites']);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('shows My team for a team member, and auto still picks Mine', async () => {
      withTeams(1);
      serve({ mine: [myStack], all: [myStack, otherStack] });
      renderAt();
      await expectPressed('Mine');
      expect(await chipTexts()).toEqual(['All', 'Mine', 'My team', 'Following', 'Favorites']);
      expect(listParams()).toEqual([{ owner: 'me' }]);
    });

    it('My team loads team=mine from the server', async () => {
      const user = userEvent.setup();
      withTeams(2);
      serve({ mine: [myStack], team: [teamStack], all: [myStack, otherStack, teamStack] });
      renderAt();
      await expectPressed('Mine');
      await user.click(await scopeChip('My team'));
      expect(await screen.findByText('Team Stack')).toBeInTheDocument();
      await expectPressed('My team');
      expect(lastParams()).toEqual({ team: 'mine' });
      expect(screen.queryByText('Other Stack')).not.toBeInTheDocument();
      expect(screen.getByTestId('location')).toHaveTextContent('?scope=team');
      expect(localStorage.getItem('stackListScope')).toBe('team');
    });

    it('URL scope team opens My team', async () => {
      withTeams(1);
      serve({ mine: [myStack], team: [teamStack] });
      renderAt('/?scope=team');
      expect(await screen.findByText('Team Stack')).toBeInTheDocument();
      await expectPressed('My team');
      expect(listParams()).toEqual([{ team: 'mine' }]);
    });

    it('a stored team scope uses the auto scope for a user in no team', async () => {
      localStorage.setItem('stackListScope', 'team');
      serve({ mine: [myStack], all: [myStack, otherStack] });
      renderAt();
      await expectPressed('Mine');
      expect(listParams()).toEqual([{ owner: 'me' }]);
      expect(await chipTexts()).not.toContain('My team');
    });

    it('a URL team scope uses the auto scope when the teams load fails', async () => {
      withTeams(-1);
      serve({ mine: [], all: [otherStack] });
      renderAt('/?scope=team');
      expect(await screen.findByText('Other Stack')).toBeInTheDocument();
      await expectPressed('All');
      expect(listParams()).toEqual([{ owner: 'me' }, undefined]);
    });

    it('chips work from the keyboard', async () => {
      const user = userEvent.setup();
      serve({ mine: [myStack], all: [myStack, otherStack], following: [followedStack] });
      renderAt();
      await expectPressed('Mine');
      const all = await scopeChip('All');
      expect(all).toHaveAttribute('tabindex', '0');
      all.focus();
      await user.keyboard('{Enter}');
      await expectPressed('All');
      (await scopeChip('Following')).focus();
      await user.keyboard(' ');
      await expectPressed('Following');
      expect(await scopeChip('All')).toHaveAttribute('aria-pressed', 'false');
    });

    it('defaults to Mine when the user owns a stack', async () => {
      serve({ mine: [myStack], all: [myStack, otherStack] });
      renderAt();
      expect(await screen.findByText('My Stack')).toBeInTheDocument();
      await expectPressed('Mine');
      expect(screen.queryByText('Other Stack')).not.toBeInTheDocument();
      expect(listParams()).toEqual([{ owner: 'me' }]);
    });

    it('defaults to All when the user owns no stack', async () => {
      serve({ mine: [], all: [otherStack] });
      renderAt();
      expect(await screen.findByText('Other Stack')).toBeInTheDocument();
      await expectPressed('All');
      expect(listParams()).toEqual([{ owner: 'me' }, undefined]);
    });

    it('falls back to All when the probe fails', async () => {
      listAll().mockImplementation((p: ListParams) =>
        (p?.owner ? Promise.reject(new Error('boom')) : Promise.resolve([otherStack])));
      renderAt();
      expect(await screen.findByText('Other Stack')).toBeInTheDocument();
      await expectPressed('All');
    });

    it('a WebSocket reload does not run the probe again', async () => {
      serve({ mine: [myStack], all: [myStack, otherStack] });
      renderAt();
      await expectPressed('Mine');
      act(() => {
        broadcastWs({ type: 'instance.created', payload: { instance_id: 'unknown-1' } });
      });
      await waitFor(() => expect(listAll()).toHaveBeenCalledTimes(2), { timeout: 3000 });
      expect(listParams()).toEqual([{ owner: 'me' }, { owner: 'me' }]);
    });

    it('reloads Mine on instance.created for an unknown ID', async () => {
      const rows = { mine: [myStack] as unknown[], all: [myStack, otherStack] };
      serve(rows);
      renderAt();
      await screen.findByText('My Stack');
      rows.mine = [myStack, mockInstance({ id: 'm2', name: 'My Clone', owner_id: '1' })];
      act(() => {
        broadcastWs({ type: 'instance.created', payload: { instance_id: 'm2' } });
      });
      expect(await screen.findByText('My Clone', {}, { timeout: 3000 })).toBeInTheDocument();
      expect(lastParams()).toEqual({ owner: 'me' });
    });

    it('URL scope wins over localStorage', async () => {
      localStorage.setItem('stackListScope', 'mine');
      serve({ mine: [myStack], following: [followedStack] });
      renderAt('/?scope=following');
      expect(await screen.findByText('Followed Stack')).toBeInTheDocument();
      await expectPressed('Following');
      expect(listParams()).toEqual([{ following: 'me' }]);
    });

    it('uses localStorage when the URL has no scope', async () => {
      localStorage.setItem('stackListScope', 'all');
      serve({ mine: [myStack], all: [myStack, otherStack] });
      renderAt();
      expect(await screen.findByText('Other Stack')).toBeInTheDocument();
      await expectPressed('All');
      expect(listParams()).toEqual([undefined]);
    });

    it('ignores an unknown URL scope', async () => {
      serve({ mine: [myStack], all: [myStack, otherStack] });
      renderAt('/?scope=bogus');
      await expectPressed('Mine');
      expect(listParams()).toEqual([{ owner: 'me' }]);
    });

    it('works when localStorage throws', async () => {
      const user = userEvent.setup();
      const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
      const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
      try {
        serve({ mine: [myStack], all: [myStack, otherStack] });
        renderAt();
        await expectPressed('Mine');
        await user.click(await scopeChip('All'));
        expect(await screen.findByText('Other Stack')).toBeInTheDocument();
        await expectPressed('All');
      } finally {
        getItem.mockRestore();
        setItem.mockRestore();
      }
    });

    it('chip click writes URL and localStorage', async () => {
      const user = userEvent.setup();
      serve({ mine: [myStack], all: [myStack, otherStack] });
      renderAt();
      await expectPressed('Mine');
      await user.click(await scopeChip('All'));
      expect(await screen.findByText('Other Stack')).toBeInTheDocument();
      expect(screen.getByTestId('location')).toHaveTextContent('?scope=all');
      expect(localStorage.getItem('stackListScope')).toBe('all');
      expect(lastParams()).toBeUndefined();
    });

    it("empty Mine shows the chips and 'No stacks in this scope.'", async () => {
      const user = userEvent.setup();
      (isSetupWizardDismissed as ReturnType<typeof vi.fn>).mockReturnValue(false);
      (instanceService.listPaged as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [], total: 3, page: 1, pageSize: 1 });
      localStorage.setItem('stackListScope', 'mine');
      serve({ mine: [], all: [otherStack] });
      renderAt();
      expect(await screen.findByText('No stacks in this scope.')).toBeInTheDocument();
      expect(await scopeGroup()).toBeInTheDocument();
      expect(screen.queryByText('Welcome to K8s Stack Manager')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Show all stacks' }));
      expect(await screen.findByText('Other Stack')).toBeInTheDocument();
      await expectPressed('All');
    });

    it('wizard shows when no stack exists', async () => {
      (isSetupWizardDismissed as ReturnType<typeof vi.fn>).mockReturnValue(false);
      localStorage.setItem('stackListScope', 'mine');
      serve({ mine: [], all: [] });
      renderAt();
      expect(await screen.findByText('Welcome to K8s Stack Manager')).toBeInTheDocument();
      expect(instanceService.listPaged).toHaveBeenCalledWith({ page: 1, pageSize: 1 });
    });

    it('a stale load does not replace a newer scope', async () => {
      const user = userEvent.setup();
      serve({ mine: [myStack] });
      renderAt();
      await expectPressed('Mine');
      let resolveAll: (rows: unknown[]) => void = () => {};
      listAll().mockImplementation((p: ListParams) => (p?.following
        ? Promise.resolve([followedStack])
        : new Promise((resolve) => { resolveAll = resolve; })));
      await user.click(await scopeChip('All'));
      await user.click(await scopeChip('Following'));
      expect(await screen.findByText('Followed Stack')).toBeInTheDocument();
      await act(async () => { resolveAll([otherStack]); });
      expect(screen.queryByText('Other Stack')).not.toBeInTheDocument();
      await expectPressed('Following');
    });

    it('a late first load from a StrictMode remount does not replace a chip choice', async () => {
      const user = userEvent.setup();
      let resolveFirst: (rows: unknown[]) => void = () => {};
      let calls = 0;
      listAll().mockImplementation((p: ListParams) => {
        calls += 1;
        if (calls === 1) return new Promise((resolve) => { resolveFirst = resolve; });
        return Promise.resolve(p?.owner ? [myStack] : p?.following ? [followedStack] : []);
      });
      render(
        <StrictMode>
          <MemoryRouter initialEntries={['/']}>
            <NotificationProvider>
              <Dashboard />
              <LocationProbe />
            </NotificationProvider>
          </MemoryRouter>
        </StrictMode>
      );
      await expectPressed('Mine');
      await user.click(await scopeChip('Following'));
      expect(await screen.findByText('Followed Stack')).toBeInTheDocument();
      await act(async () => { resolveFirst([myStack]); });
      expect(screen.queryByText('My Stack')).not.toBeInTheDocument();
      await expectPressed('Following');
    });

    it('a finished deploy of a stack outside the scope refreshes its URL for All', async () => {
      const user = userEvent.setup();
      const getStatus = instanceService.getStatus as ReturnType<typeof vi.fn>;
      const urlStatus = (url: string) => ({ namespace: 'stack-o2', status: 'healthy', ingresses: [{ url }], charts: [], pods: [] });
      const otherRunning = mockInstance({ id: 'o2', name: 'Other Running', owner_id: '2', status: 'running', namespace: 'stack-o2' });
      localStorage.setItem('stackListScope', 'all');
      serve({ mine: [myStack], all: [myStack, otherRunning] });
      let url = 'https://old.example.com';
      getStatus.mockImplementation((id: string) => (id === 'o2' ? Promise.resolve(urlStatus(url)) : Promise.reject(new Error('no status'))));
      renderAt();
      expect(await screen.findByText('https://old.example.com')).toBeInTheDocument();
      await user.click(await scopeChip('Mine'));
      await waitFor(() => expect(screen.queryByText('Other Running')).not.toBeInTheDocument());
      url = 'https://new.example.com';
      act(() => { broadcastWs({ type: 'deployment.status', payload: { instance_id: 'o2', status: 'running' } }); });
      await user.click(await scopeChip('All'));
      expect(await screen.findByText('https://new.example.com')).toBeInTheDocument();
    });

    it('a failed chip load shows an error with the chips visible', async () => {
      const user = userEvent.setup();
      serve({ mine: [myStack] });
      renderAt();
      await expectPressed('Mine');
      listAll().mockRejectedValue(new Error('boom'));
      await user.click(await scopeChip('Following'));
      expect(await screen.findByText('Failed to load stacks')).toBeInTheDocument();
      expect(await scopeGroup()).toBeInTheDocument();
      await expectPressed('Following');
    });

    it('the pressed chip retries after a failed load', async () => {
      const user = userEvent.setup();
      serve({ mine: [myStack], following: [followedStack] });
      renderAt();
      await expectPressed('Mine');
      listAll().mockRejectedValueOnce(new Error('boom'));
      await user.click(await scopeChip('Following'));
      expect(await screen.findByText('Failed to load stacks')).toBeInTheDocument();
      await user.click(await scopeChip('Following'));
      expect(await screen.findByText('Followed Stack')).toBeInTheDocument();
      expect(screen.queryByText('Failed to load stacks')).not.toBeInTheDocument();
    });

    it('the error alert has a Retry button that loads the chip again', async () => {
      const user = userEvent.setup();
      serve({ mine: [myStack], following: [followedStack] });
      renderAt();
      await expectPressed('Mine');
      listAll().mockRejectedValueOnce(new Error('boom'));
      await user.click(await scopeChip('Following'));
      await user.click(await screen.findByRole('button', { name: 'Retry' }));
      expect(await screen.findByText('Followed Stack')).toBeInTheDocument();
      expect(screen.queryByText('Failed to load stacks')).not.toBeInTheDocument();
    });

    it('ignores a status event for a stack outside Mine', async () => {
      serve({ mine: [myStack], all: [myStack, otherStack] });
      renderAt();
      await screen.findByText('My Stack');
      act(() => {
        broadcastWs({ type: 'deployment.status', payload: { instance_id: 'o1', status: 'deploying' } });
      });
      await new Promise((r) => setTimeout(r, 700));
      expect(listAll()).toHaveBeenCalledTimes(1);
    });

    it('a live reload during a chip load does not replace the chip load', async () => {
      const user = userEvent.setup();
      serve({ mine: [myStack], all: [myStack, otherStack] });
      renderAt();
      await screen.findByText('My Stack');
      let resolveAll: (rows: unknown[]) => void = () => {};
      listAll()
        .mockImplementationOnce(() => new Promise((r) => { resolveAll = r; }))
        .mockRejectedValueOnce(new Error('boom'));
      await user.click(await scopeChip('All'));
      act(() => {
        broadcastWs({ type: 'instance.created', payload: { instance_id: 'new-1' } });
      });
      await new Promise((r) => setTimeout(r, 700));
      await act(async () => { resolveAll([myStack, otherStack]); });
      expect(await screen.findByText('Other Stack')).toBeInTheDocument();
      await expectPressed('All');
      // The deferred reload runs after the chip load and keeps the rows when it fails.
      await waitFor(() => expect(listAll()).toHaveBeenCalledTimes(3));
      expect(screen.getByText('Other Stack')).toBeInTheDocument();
    });

    it('a stack unstarred in Favorites leaves the list at once', async () => {
      const user = userEvent.setup();
      serve({ all: [myStack, otherStack] });
      (favoriteService.remove as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
      (favoriteService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: 'fav-1', user_id: '1', entity_type: 'instance', entity_id: 'o1', created_at: '' },
      ]);
      renderAt('/?scope=favorites');
      const card = (await screen.findByText('Other Stack')).closest('.MuiCard-root') as HTMLElement;
      await user.click(within(card).getByRole('button', { name: 'Remove from favorites' }));
      await waitFor(() => expect(screen.queryByText('Other Stack')).not.toBeInTheDocument());
    });

    it('a failed favorites load on the first Favorites load shows the scope error', async () => {
      const user = userEvent.setup();
      serve({ all: [myStack, otherStack] });
      (favoriteService.list as ReturnType<typeof vi.fn>)
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValue([{ id: 'fav-1', user_id: '1', entity_type: 'instance', entity_id: 'o1', created_at: '' }]);
      renderAt('/?scope=favorites');
      expect(await screen.findByText('Failed to load stacks')).toBeInTheDocument();
      await expectPressed('Favorites');
      await user.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByText('Other Stack')).toBeInTheDocument();
    });

    it('a URL scope change after the first load loads that scope', async () => {
      const NavTo = () => {
        const navigate = useNavigate();
        return <button onClick={() => navigate('/?scope=all')}>go-all</button>;
      };
      const user = userEvent.setup();
      serve({ mine: [myStack], all: [myStack, otherStack] });
      render(
        <MemoryRouter initialEntries={['/?scope=mine']}>
          <NotificationProvider>
            <Dashboard />
            <NavTo />
          </NotificationProvider>
        </MemoryRouter>
      );
      await screen.findByText('My Stack');
      await user.click(screen.getByRole('button', { name: 'go-all' }));
      expect(await screen.findByText('Other Stack')).toBeInTheDocument();
      await expectPressed('All');
    });

    it('a URL change to the team scope is ignored for a user in no team', async () => {
      const NavTo = () => {
        const navigate = useNavigate();
        return <button onClick={() => navigate('/?scope=team')}>go-team</button>;
      };
      const user = userEvent.setup();
      serve({ mine: [myStack], team: [teamStack] });
      render(
        <MemoryRouter initialEntries={['/?scope=mine']}>
          <NotificationProvider>
            <Dashboard />
            <NavTo />
          </NotificationProvider>
        </MemoryRouter>
      );
      await screen.findByText('My Stack');
      await user.click(screen.getByRole('button', { name: 'go-team' }));
      await new Promise((r) => setTimeout(r, 50));
      await expectPressed('Mine');
      expect(listParams().filter((p) => p?.team)).toHaveLength(0);
      expect(localStorage.getItem('stackListScope')).not.toBe('team');
    });

    it('instance.created during the first load reloads after it', async () => {
      let resolveFirst: (rows: unknown[]) => void = () => {};
      listAll()
        .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
        .mockResolvedValue([myStack, mockInstance({ id: 'm2', name: 'My Clone', owner_id: '1' })]);
      renderAt('/?scope=mine');
      act(() => {
        broadcastWs({ type: 'instance.created', payload: { instance_id: 'm2' } });
      });
      await new Promise((r) => setTimeout(r, 700));
      await act(async () => { resolveFirst([myStack]); });
      expect(await screen.findByText('My Clone', {}, { timeout: 3000 })).toBeInTheDocument();
    });

    it('another chip after a failed load stays selected', async () => {
      const user = userEvent.setup();
      serve({ mine: [myStack], all: [myStack, otherStack], following: [followedStack] });
      renderAt();
      await expectPressed('Mine');
      listAll().mockRejectedValueOnce(new Error('boom'));
      await user.click(await scopeChip('Following'));
      expect(await screen.findByText('Failed to load stacks')).toBeInTheDocument();
      await user.click(await scopeChip('All'));
      expect(await screen.findByText('Other Stack')).toBeInTheDocument();
      await expectPressed('All');
      expect(screen.getByTestId('location')).toHaveTextContent('scope=all');
      expect(listParams().filter((p) => p?.following)).toHaveLength(1);
    });

    it('a live reload in Favorites keeps the error while favorites still fail', async () => {
      serve({ all: [myStack, otherStack] });
      (favoriteService.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));
      renderAt('/?scope=favorites');
      expect(await screen.findByText('Failed to load stacks')).toBeInTheDocument();
      act(() => {
        broadcastWs({ type: 'instance.created', payload: { instance_id: 'new-1' } });
      });
      await waitFor(() => expect(listAll()).toHaveBeenCalledTimes(2), { timeout: 3000 });
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.getByText('Failed to load stacks')).toBeInTheDocument();
    });

    it('unstarring in Favorites moves focus to the Favorites chip', async () => {
      const user = userEvent.setup();
      serve({ all: [myStack, otherStack] });
      (favoriteService.remove as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
      (favoriteService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: 'fav-1', user_id: '1', entity_type: 'instance', entity_id: 'o1', created_at: '' },
      ]);
      renderAt('/?scope=favorites');
      const card = (await screen.findByText('Other Stack')).closest('.MuiCard-root') as HTMLElement;
      await user.click(within(card).getByRole('button', { name: 'Remove from favorites' }));
      await waitFor(() => expect(screen.queryByText('Other Stack')).not.toBeInTheDocument());
      expect(await scopeChip('Favorites')).toHaveFocus();
    });

    it('an old stack-exists answer does not show the wizard over a filled list', async () => {
      (isSetupWizardDismissed as ReturnType<typeof vi.fn>).mockReturnValue(false);
      const rows = { mine: [] as unknown[], all: [] as unknown[] };
      serve(rows);
      let resolveProbe: (v: unknown) => void = () => {};
      (instanceService.listPaged as ReturnType<typeof vi.fn>)
        .mockImplementationOnce(() => new Promise((r) => { resolveProbe = r; }));
      renderAt('/?scope=mine');
      await waitFor(() => expect(instanceService.listPaged).toHaveBeenCalledTimes(1));
      rows.mine = [myStack];
      act(() => {
        broadcastWs({ type: 'instance.created', payload: { instance_id: 'm1' } });
      });
      expect(await screen.findByText('My Stack', {}, { timeout: 3000 })).toBeInTheDocument();
      await act(async () => { resolveProbe({ data: [], total: 0, page: 1, pageSize: 1 }); });
      expect(screen.queryByText('Welcome to K8s Stack Manager')).not.toBeInTheDocument();
      expect(screen.getByText('My Stack')).toBeInTheDocument();
    });

    it('a Favorites live reload does not bring back a stack unstarred during it', async () => {
      const user = userEvent.setup();
      (favoriteService.remove as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
      (favoriteService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: 'fav-1', user_id: '1', entity_type: 'instance', entity_id: 'o1', created_at: '' },
      ]);
      let resolveReload: (rows: unknown[]) => void = () => {};
      listAll()
        .mockResolvedValueOnce([myStack, otherStack])
        .mockImplementationOnce(() => new Promise((r) => { resolveReload = r; }));
      renderAt('/?scope=favorites');
      const card = (await screen.findByText('Other Stack')).closest('.MuiCard-root') as HTMLElement;
      act(() => {
        broadcastWs({ type: 'instance.created', payload: { instance_id: 'new-1' } });
      });
      await waitFor(() => expect(listAll()).toHaveBeenCalledTimes(2), { timeout: 3000 });
      await user.click(within(card).getByRole('button', { name: 'Remove from favorites' }));
      await waitFor(() => expect(screen.queryByText('Other Stack')).not.toBeInTheDocument());
      await act(async () => { resolveReload([myStack, otherStack]); });
      expect(screen.queryByText('Other Stack')).not.toBeInTheDocument();
    });

    it('a failed first load of a known scope shows the scope error with Retry', async () => {
      const user = userEvent.setup();
      serve({ following: [followedStack] });
      listAll().mockRejectedValueOnce(new Error('boom'));
      renderAt('/?scope=following');
      expect(await screen.findByText('Failed to load stacks')).toBeInTheDocument();
      await expectPressed('Following');
      await user.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByText('Followed Stack')).toBeInTheDocument();
    });

    it('a status event during the first load reloads after it', async () => {
      let resolveFirst: (rows: unknown[]) => void = () => {};
      listAll()
        .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
        .mockResolvedValue([otherStack]);
      renderAt('/?scope=all');
      act(() => {
        broadcastWs({ type: 'deployment.status', payload: { instance_id: 'o1', status: 'running' } });
      });
      await new Promise((r) => setTimeout(r, 700));
      expect(listAll()).toHaveBeenCalledTimes(1);
      await act(async () => { resolveFirst([otherStack]); });
      await waitFor(() => expect(listAll()).toHaveBeenCalledTimes(2), { timeout: 3000 });
    });

    it('Favorites shows only starred stacks and loads favorites again', async () => {
      const user = userEvent.setup();
      serve({ mine: [myStack], all: [myStack, otherStack] });
      (favoriteService.list as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce([])
        .mockResolvedValue([{ id: 'fav-1', user_id: '1', entity_type: 'instance', entity_id: 'o1', created_at: '' }]);
      renderAt();
      await screen.findByText('My Stack');
      await user.click(await scopeChip('Favorites'));
      expect(await screen.findByText('Other Stack')).toBeInTheDocument();
      expect(screen.queryByText('My Stack')).not.toBeInTheDocument();
      await waitFor(() => expect(favoriteService.list).toHaveBeenCalledTimes(2));
      expect(lastParams()).toBeUndefined();
    });

    it('a star set in All stays set after a switch to Mine', async () => {
      const user = userEvent.setup();
      serve({ mine: [myStack], all: [myStack, otherStack] });
      (favoriteService.add as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
      (favoriteService.list as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce([])
        .mockResolvedValue([{ id: 'fav-1', user_id: '1', entity_type: 'instance', entity_id: 'm1', created_at: '' }]);
      renderAt('/?scope=all');
      await screen.findByText('Other Stack');
      const card = (await screen.findByText('My Stack')).closest('.MuiCard-root') as HTMLElement;
      await user.click(within(card).getByRole('button', { name: 'Add to favorites' }));
      await user.click(await scopeChip('Mine'));
      await expectPressed('Mine');
      await waitFor(() => expect(screen.queryByText('Other Stack')).not.toBeInTheDocument());
      const mineCard = (await screen.findByText('My Stack')).closest('.MuiCard-root') as HTMLElement;
      expect(within(mineCard).getByRole('button', { name: 'Remove from favorites' })).toBeInTheDocument();
    });

    it('a failed favorites load fails only the Favorites scope', async () => {
      const user = userEvent.setup();
      serve({ mine: [myStack], all: [myStack, otherStack] });
      (favoriteService.list as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce([])
        .mockRejectedValue(new Error('boom'));
      renderAt('/?scope=mine');
      await screen.findByText('My Stack');
      await user.click(await scopeChip('All'));
      expect(await screen.findByText('Other Stack')).toBeInTheDocument();
      expect(screen.queryByText('Failed to load stacks')).not.toBeInTheDocument();
      await user.click(await scopeChip('Favorites'));
      expect(await screen.findByText('Failed to load stacks')).toBeInTheDocument();
    });

    it('scope change clears the selection, including Mine to Favorites', async () => {
      const user = userEvent.setup();
      serve({ mine: [myStack], all: [myStack, otherStack] });
      (favoriteService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: 'fav-1', user_id: '1', entity_type: 'instance', entity_id: 'm1', created_at: '' },
      ]);
      renderAt();
      await user.click(await screen.findByRole('checkbox', { name: 'Select My Stack' }));
      expect(screen.getByRole('toolbar', { name: 'Bulk actions' })).toBeInTheDocument();
      await user.click(await scopeChip('Favorites'));
      await expectPressed('Favorites');
      expect(await screen.findByText('My Stack')).toBeInTheDocument();
      expect(screen.queryByRole('toolbar', { name: 'Bulk actions' })).not.toBeInTheDocument();
    });

    it('search and status filter apply inside Mine', async () => {
      const user = userEvent.setup();
      serve({ mine: [myStack, mockInstance({ id: 'm3', name: 'My Draft', status: 'draft', owner_id: '1' })], all: [myStack, otherStack] });
      renderAt();
      await screen.findByText('My Draft');
      await user.type(screen.getByPlaceholderText('Search stacks...'), 'Draft');
      expect(screen.queryByText('My Stack')).not.toBeInTheDocument();
      expect(screen.getByText('My Draft')).toBeInTheDocument();
      await user.clear(screen.getByPlaceholderText('Search stacks...'));
      await pickStatus(user, 'running');
      expect(screen.getByText('My Stack')).toBeInTheDocument();
      expect(screen.queryByText('My Draft')).not.toBeInTheDocument();
      expect(screen.queryByText('Other Stack')).not.toBeInTheDocument();
      expect(listParams()).toEqual([{ owner: 'me' }]);
    });
  });

  it('shows the team badge on a stack card', async () => {
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      mockInstance({ team_name: 'platform' }),
      mockInstance({ id: 'i-2', name: 'No Team Stack' }),
    ]);
    render(
      <MemoryRouter>
        <NotificationProvider>
          <Dashboard />
        </NotificationProvider>
      </MemoryRouter>
    );
    expect(await screen.findByText('platform')).toBeInTheDocument();
    expect(screen.getAllByText(/^Team:/)).toHaveLength(1);
  });
});
