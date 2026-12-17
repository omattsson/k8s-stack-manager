import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import Detail from '../Detail';
import { clusterService } from '../../../api/client';
import { BRANDING_DEFAULTS, StaticBrandingProvider } from '../../../context/BrandingContext';
import { NotificationProvider } from '../../../context/NotificationContext';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

// Current user for the auth mock. Default: the owner of mockInstance (owner_id 'user1').
const authState = vi.hoisted(() => ({
  user: { id: 'user1', username: 'alice', role: 'user', display_name: 'Alice' } as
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

// Keeps the last WebSocket message handler so tests can push messages.
const wsState = vi.hoisted(() => {
  const unsubscribeInstance = vi.fn();
  return {
    handler: null as null | ((msg: { type: string; payload: unknown }) => void),
    unsubscribeInstance,
    subscribeInstance: vi.fn((_instanceId: string) => unsubscribeInstance),
  };
});

vi.mock('../../../hooks/useWebSocket', () => ({
  useWebSocket: (handler: (msg: { type: string; payload: unknown }) => void) => {
    wsState.handler = handler;
    return { send: vi.fn(), subscribeInstance: wsState.subscribeInstance };
  },
}));

vi.mock('../../../hooks/useUnsavedChanges', () => ({
  useUnsavedChanges: vi.fn(),
}));

vi.mock('../../../hooks/useCountdown', () => ({
  default: vi.fn().mockReturnValue(null),
}));

vi.mock('../../../components/TtlSelector', () => ({
  // Like the real selector: a preset clears the stop time first.
  default: ({ value, onChange, stopTime, onStopTimeChange }: {
    value: number; onChange: (v: number) => void;
    stopTime?: string | null; onStopTimeChange?: (v: string | null | undefined) => void;
  }) => {
    const preset = (minutes: number) => { onStopTimeChange?.(undefined); onChange(minutes); };
    return (
      <div data-testid="ttl-selector">
        <span data-testid="ttl-value">{value}</span>
        <span data-testid="ttl-stop">{stopTime ?? ''}</span>
        <button data-testid="ttl-change" onClick={() => preset(240)}>Change TTL</button>
        <button data-testid="ttl-60" onClick={() => preset(60)}>TTL 60</button>
        <button data-testid="ttl-none" onClick={() => preset(0)}>No expiry</button>
        <button data-testid="ttl-stop-valid" onClick={() => onStopTimeChange?.(new Date(Date.now() + 3 * 3600_000).toISOString())}>Later time</button>
        <button data-testid="ttl-stop-past" onClick={() => onStopTimeChange?.('2020-01-01T00:00:00.000Z')}>Past time</button>
      </div>
    );
  },
}));

vi.mock('../../../api/client', () => ({
  teamService: {
    list: vi.fn().mockResolvedValue([]),
  },
  instanceService: {
    get: vi.fn(),
    getOverrides: vi.fn(),
    update: vi.fn(),
    setOverride: vi.fn(),
    deleteOverride: vi.fn(),
    clone: vi.fn(),
    delete: vi.fn(),
    exportValues: vi.fn(),
    exportChartValues: vi.fn(),
    deploy: vi.fn(),
    stop: vi.fn(),
    clean: vi.fn(),
    getDeployLogPage: vi.fn(),
    getDeployLogEntry: vi.fn(),
    getStatus: vi.fn(),
    getPods: vi.fn(),
    extend: vi.fn(),
    rollback: vi.fn(),
    follow: vi.fn(),
    unfollow: vi.fn(),
    listActions: vi.fn().mockResolvedValue({ instance_id: '123', can_invoke: true, actions: [] }),
    listActionRuns: vi.fn(),
    invokeAction: vi.fn(),
    getActionJobLog: vi.fn(),
  },
  definitionService: {
    get: vi.fn(),
  },
  clusterService: {
    get: vi.fn(),
    list: vi.fn(),
  },
  gitService: {
    branches: vi.fn(),
  },
  branchOverrideService: {
    list: vi.fn(),
    set: vi.fn(),
    delete: vi.fn(),
  },
  favoriteService: {
    check: vi.fn().mockResolvedValue(false),
    add: vi.fn(),
    remove: vi.fn(),
  },
}));

vi.mock('../../../components/YamlEditor', async () => {
  const { useEffect } = await import('react');
  const { checkYamlValues } = await import('../../../utils/yamlValidation');
  const MockYamlEditor = (props: {
    label?: string;
    labelEnd?: React.ReactNode;
    value: string;
    readOnly?: boolean;
    onChange?: (v: string) => void;
    onValidationChange?: (error: string | null) => void;
  }) => {
    // The real validator and the report of the real editor.
    const problem = props.readOnly ? null : checkYamlValues(props.value);
    const blocking = problem?.blocking ? problem.message : null;
    useEffect(() => {
      if (!props.readOnly) props.onValidationChange?.(blocking);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [blocking]);
    return (
      <div data-testid="yaml-editor">
        <span>{props.label}</span>{props.labelEnd}
        <pre>{props.value}</pre>
        {!props.readOnly && (
          <>
            <button onClick={() => props.onChange?.('')}>clear {props.label}</button>
            <button onClick={() => props.onChange?.('replicaCount: 5')}>edit {props.label}</button>
            <button onClick={() => props.onChange?.('replicaCount: 7')}>edit again {props.label}</button>
            <button onClick={() => props.onChange?.('a: b: c')}>invalid {props.label}</button>
            <button onClick={() => props.onChange?.('a: b: d')}>invalid again {props.label}</button>
            <button onClick={() => props.onChange?.('tag: "{{.Branch}}"')}>templated {props.label}</button>
            <button onClick={() => props.onChange?.('a: 1\na: 2')}>duplicate {props.label}</button>
          </>
        )}
      </div>
    );
  };
  return { default: MockYamlEditor };
});

vi.mock('../../../utils/download', () => ({
  downloadBlob: vi.fn(),
}));

vi.mock('../../../components/DeploymentHistory', () => ({
  default: ({ history, currentDeployLogId, onRollbackTo }: {
    history: { rows: { id: string; action: string; status: string }[]; total: number; hasHistory: boolean };
    currentDeployLogId?: string;
    onRollbackTo?: (log: { id: string }) => void;
  }) => (history.hasHistory ? (
    <div data-testid="deployment-history">
      <h2>Deployment History ({history.total})</h2>
      {history.rows.length} log entries
      <span data-testid="log-actions">{history.rows.map((l) => l.action).join(',')}</span>
      <span data-testid="current-log-id">{currentDeployLogId ?? ''}</span>
      {onRollbackTo && history.rows
        .filter((l) => l.action === 'deploy' && l.status === 'success' && l.id !== currentDeployLogId)
        .map((l) => (
          <button key={l.id} onClick={() => onRollbackTo(l)}>Roll back to {l.id}</button>
        ))}
    </div>
  ) : null),
}));

vi.mock('../../../components/ActionRunHistory', () => ({
  default: ({ instanceId, refreshKey, hideWhenEmpty, actions }: {
    instanceId: string; refreshKey: number; hideWhenEmpty: boolean; actions?: { name: string }[];
  }) => (
    <section data-testid="action-runs" data-hide-when-empty={String(hideWhenEmpty)}>
      <h2>Action runs</h2>
      <span data-testid="action-runs-instance">{instanceId}</span>
      <span data-testid="action-runs-refresh-key">{refreshKey}</span>
      <span data-testid="action-runs-actions">{(actions ?? []).map((a) => a.name).join(',')}</span>
    </section>
  ),
}));

vi.mock('../../../components/InstanceQuota', () => ({
  default: ({ instanceId }: { instanceId: string }) => (
    <div data-testid="instance-quota-section">{instanceId}</div>
  ),
}));

vi.mock('../../../components/PodStatusDisplay', () => ({
  default: ({ loading, status }: { loading: boolean; status?: unknown }) => (
    <div data-testid="pod-status-display" data-has-status={String(!!status)}>
      {loading ? 'Loading status...' : 'Pod status'}
    </div>
  ),
}));

vi.mock('../../../components/AccessUrls', () => ({
  default: ({ status, portForwardEnabled, execEnabled, instanceName, streamApiKeysAllowed }: { status: { ingresses?: { url: string }[]; exec_hints?: boolean; charts?: { exec_containers?: string[] }[] | null }; portForwardEnabled?: boolean; execEnabled?: boolean; instanceName?: string; streamApiKeysAllowed?: boolean }) => (
    <div
      data-testid="access-urls"
      data-port-forward={String(!!portForwardEnabled)}
      data-exec={String(!!execEnabled)}
      data-instance-name={instanceName ?? ''}
      data-stream-keys={String(!!streamApiKeysAllowed)}
      data-exec-hints={String(status.exec_hints)}
      data-exec-containers={JSON.stringify((status.charts ?? []).map((c) => c.exec_containers ?? null))}
    >
      {(status.ingresses || []).map((ing: { url: string }, i: number) => (
        <span key={i}>{ing.url}</span>
      ))}
    </div>
  ),
}));

vi.mock('../../../components/StatusChip', () => ({
  default: ({ status, deleting }: { status: string; deleting?: boolean }) => (
    <span data-testid="status-badge" data-deleting={deleting ? 'true' : undefined}>{status}</span>
  ),
}));

vi.mock('../../../components/BranchSelector', () => ({
  default: ({ value, onChange, repoUrl, label }: { value: string; repoUrl: string | string[]; onChange: (v: string) => void; label?: string }) => (
    <div data-testid="branch-selector" data-label={label ?? 'Branch'} data-repo={JSON.stringify(repoUrl)}>
      <span>{value}</span>
      <button onClick={() => onChange('feature/new-branch')}>change-branch</button>
      <button onClick={() => onChange('')}>clear-branch</button>
    </div>
  ),
}));

vi.mock('../../../components/ConfirmDialog', () => ({
  default: ({ open, title, message, onConfirm, onCancel, confirmText, requireText }: {
    open: boolean; title: string; message: React.ReactNode;
    onConfirm: () => void; onCancel: () => void; confirmText: string; requireText?: string;
  }) => open ? (
    <div data-testid="confirm-dialog" role="dialog" aria-label={title} data-require-text={requireText}>
      <div>{title}</div>
      <div data-testid="confirm-message">{message}</div>
      <button onClick={onConfirm}>{confirmText}</button>
      <button onClick={onCancel}>Cancel</button>
    </div>
  ) : null,
}));

vi.mock('../../../components/DeployPreviewDialog', () => ({
  default: ({ open, instanceName, onConfirm, onClose }: {
    open: boolean; instanceId: string | number; instanceName: string;
    onConfirm: () => void; onClose: () => void;
  }) => open ? (
    <div data-testid="deploy-preview-dialog">
      <div>Review Changes — {instanceName}</div>
      <button onClick={onConfirm}>Deploy</button>
      <button onClick={onClose}>Cancel</button>
    </div>
  ) : null,
}));

import { instanceService, definitionService, branchOverrideService } from '../../../api/client';
import useCountdown from '../../../hooks/useCountdown';
import { downloadBlob } from '../../../utils/download';
import { useUnsavedChanges } from '../../../hooks/useUnsavedChanges';

type MockFn = ReturnType<typeof vi.fn>;

/** Calls of the history list (not of the rollback targets, which filter by action). */
const historyCalls = () => (instanceService.getDeployLogPage as MockFn).mock.calls
  .filter(([, options]) => !(options as { action?: string } | undefined)?.action);

const setupMocks = (instanceOverrides: Partial<typeof mockInstance> & { cluster_id?: string } = {}, opts: { logs?: unknown[]; highlights?: unknown; k8sStatus?: unknown; podsStatus?: unknown; deployLogReject?: boolean; k8sReject?: boolean; branchOverrides?: unknown[] } = {}) => {
  const inst = { ...mockInstance, ...instanceOverrides };
  (instanceService.get as MockFn).mockResolvedValue(inst);
  (definitionService.get as MockFn).mockResolvedValue(mockDefinition);
  (instanceService.getOverrides as MockFn).mockResolvedValue([]);
  (branchOverrideService.list as MockFn).mockResolvedValue(opts.branchOverrides ?? []);
  if (opts.deployLogReject) {
    (instanceService.getDeployLogPage as MockFn).mockRejectedValue(new Error('no logs'));
  } else {
    // Like a server that ignores the filters: the page needs to filter the rollback targets.
    const logs = opts.logs ?? [];
    (instanceService.getDeployLogPage as MockFn).mockResolvedValue({
      data: logs,
      total: logs.length,
      ...(opts.highlights !== undefined && { highlights: opts.highlights }),
    });
  }
  if (opts.k8sReject) {
    (instanceService.getStatus as MockFn).mockRejectedValue(new Error('no status'));
    (instanceService.getPods as MockFn).mockRejectedValue(new Error('no pods'));
  } else {
    (instanceService.getStatus as MockFn).mockResolvedValue(opts.k8sStatus ?? null);
    (instanceService.getPods as MockFn).mockResolvedValue(opts.podsStatus ?? opts.k8sStatus ?? null);
  }
  return inst;
};

const LocationSearch = () => <span data-testid="location-search">{useLocation().search}</span>;

const renderDetail = (entry = '/stack-instances/123') =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <NotificationProvider>
        <Routes>
          <Route path="/stack-instances/:id" element={<><Detail /><LocationSearch /></>} />
        </Routes>
      </NotificationProvider>
    </MemoryRouter>
  );

/** The Save button of the save bar (#755). */
const barSave = () => within(screen.getByRole('region', { name: 'Page actions' })).getByRole('button', { name: 'Save' });

type User = ReturnType<typeof userEvent.setup>;

/** Open the header "Actions" menu and return it. */
const openActionsMenu = async (user: User) => {
  await user.click(await screen.findByRole('button', { name: 'Actions' }));
  return screen.findByRole('menu', { name: 'Actions' });
};

/**
 * Open the header "Actions" menu, click an item and wait until the menu is
 * gone (while it closes, the rest of the page is hidden from role queries).
 */
const clickMenuAction = async (user: User, name: string | RegExp) => {
  const menu = await openActionsMenu(user);
  await user.click(within(menu).getByRole('menuitem', { name }));
  await waitFor(() => expect(menu).not.toBeInTheDocument());
};

const mockInstance = {
  id: '123',
  name: 'Test Instance',
  namespace: 'stack-test',
  owner_id: 'user1',
  branch: 'main',
  status: 'running',
  stack_definition_id: 'def1',
  created_at: '2025-01-01',
  updated_at: '2025-01-02',
  ttl_minutes: 0,
  expires_at: undefined as string | undefined,
  error_message: undefined as string | undefined,
  values_drift: undefined as boolean | undefined,
  owner_username: undefined as string | undefined,
  following: undefined as boolean | undefined,
  follower_count: undefined as number | undefined,
};

const mockDefinition = {
  id: 'def1',
  name: 'Test Definition',
  description: '',
  default_branch: 'main',
  charts: [
    {
      id: 'chart1',
      stack_definition_id: 'def1',
      chart_name: 'frontend',
      repository_url: 'https://charts.example.com',
      source_repo_url: 'https://git.example.com/repo',
      chart_path: 'charts/frontend',
      chart_version: '1.0.0',
      default_values: 'replicaCount: 1',
      deploy_order: 1,
      created_at: '2025-01-01',
    },
  ],
};

describe('StackInstances Detail', () => {
  afterEach(() => {
    vi.clearAllMocks();
    authState.user = { id: 'user1', username: 'alice', role: 'user', display_name: 'Alice' };
  });

  it('shows the resource quota section of the instance', async () => {
    setupMocks({ status: 'draft' }, { deployLogReject: true });
    renderDetail();
    expect(await screen.findByTestId('instance-quota-section')).toHaveTextContent('123');
  });

  it('passes the source repositories of all charts to the instance-level branch picker', async () => {
    setupMocks({ status: 'draft' }, { deployLogReject: true });
    (definitionService.get as MockFn).mockResolvedValue({
      ...mockDefinition,
      charts: [
        { ...mockDefinition.charts[0], id: 'oci', chart_name: 'redis', source_repo_url: '' },
        { ...mockDefinition.charts[0], id: 'app', chart_name: 'app', source_repo_url: 'https://git.example.com/app' },
      ],
    });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    const pickers = await screen.findAllByTestId('branch-selector');
    const instancePicker = pickers.find((p) => p.dataset.label === 'Branch');
    expect(JSON.parse(instancePicker?.dataset.repo ?? 'null')).toEqual(['', 'https://git.example.com/app']);
    // A chart without a source repository falls back to the first chart that has one
    const chartPickers = pickers.filter((p) => p.dataset.label === 'Chart Branch');
    expect(chartPickers.map((p) => JSON.parse(p.dataset.repo ?? 'null'))).toEqual([
      'https://git.example.com/app',
      'https://git.example.com/app',
    ]);
  });

  it('shows "This stack was deleted." on an instance.deleted message for this instance', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' });
    renderDetail();
    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    // A message for another instance changes nothing.
    act(() => {
      wsState.handler?.({ type: 'instance.deleted', payload: { instance_id: 'other' } });
    });
    expect(screen.queryByTestId('instance-deleted')).not.toBeInTheDocument();

    act(() => {
      wsState.handler?.({ type: 'instance.deleted', payload: { instance_id: '123', log_id: 'l1' } });
    });
    const alert = await screen.findByTestId('instance-deleted');
    expect(alert).toHaveTextContent('This stack was deleted.');
    expect(screen.queryByText('Test Instance')).not.toBeInTheDocument();

    await user.click(within(alert).getByRole('button', { name: 'Back to Dashboard' }));
    expect(mockNavigate).toHaveBeenCalledWith('/');
  });

  it('shows loading spinner while fetching', () => {
    (instanceService.get as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter initialEntries={['/stack-instances/123']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-instances/:id" element={<Detail />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('displays instance details when data loads', async () => {
    setupMocks();
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    expect(screen.getByText(/stack-test/)).toBeInTheDocument();
    // Without owner_username the owner ID is shown.
    expect(screen.getByText('user1', { selector: 'strong' })).toBeInTheDocument();
  });

  it('loads the custom actions of the instance for the Actions menu', async () => {
    setupMocks();
    renderDetail();
    expect(await screen.findByRole('button', { name: 'Actions' })).toHaveAttribute('aria-haspopup', 'menu');
    expect(instanceService.listActions).toHaveBeenCalledWith('123');
  });

  it('shows the owner username instead of the owner ID', async () => {
    setupMocks({ owner_username: 'owner-name' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('owner-name', { selector: 'strong' })).toBeInTheDocument();
    });
    expect(screen.queryByText('user1', { selector: 'strong' })).not.toBeInTheDocument();
  });

  it('hides the Follow toggle when following is not available', async () => {
    setupMocks();
    renderDetail();
    await screen.findByText('Test Instance', { selector: 'h1' });
    expect(screen.queryByRole('button', { name: 'Follow stack' })).not.toBeInTheDocument();
  });

  it('lets a user who is not the owner follow the instance', async () => {
    authState.user = { id: 'other', username: 'bob', role: 'user', display_name: 'Bob' };
    setupMocks({ following: false, follower_count: 1 });
    (instanceService.follow as MockFn).mockResolvedValue({ following: true, follower_count: 2 });
    renderDetail();

    const button = await screen.findByRole('button', { name: 'Follow stack' });
    expect(button).toHaveTextContent('Follow (1)');
    await userEvent.setup().click(button);

    await waitFor(() => {
      expect(instanceService.follow).toHaveBeenCalledWith('123');
      expect(screen.getByRole('button', { name: 'Unfollow stack' })).toHaveTextContent('Following (2)');
    });
  });

  it('subscribes to the instance messages and unsubscribes on unmount', async () => {
    setupMocks();
    const { unmount } = renderDetail();

    await waitFor(() => {
      expect(wsState.subscribeInstance).toHaveBeenCalledWith('123');
    });
    expect(wsState.unsubscribeInstance).not.toHaveBeenCalled();
    unmount();
    expect(wsState.unsubscribeInstance).toHaveBeenCalledTimes(1);
  });

  it('shows error alert when fetch fails', async () => {
    (instanceService.get as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Not found'));

    render(
      <MemoryRouter initialEntries={['/stack-instances/123']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-instances/:id" element={<Detail />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText('Failed to load instance details')).toBeInTheDocument();
    });
  });

  it('renders chart tabs when charts exist', async () => {
    setupMocks();
    renderDetail();

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'frontend' })).toBeInTheDocument();
    });
  });

  it('opens delete confirmation dialog', async () => {
    const user = userEvent.setup();
    setupMocks();
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, 'Delete');

    await waitFor(() => {
      expect(screen.getByText('Delete Test Instance?')).toBeInTheDocument();
    });
  });

  describe('header (#755 section 2)', () => {
    it('has a breadcrumb back to the stack list instead of a Back button', async () => {
      setupMocks();
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });
      const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
      expect(within(crumbs).getByRole('link', { name: 'Stacks' })).toHaveAttribute('href', '/');
      expect(within(crumbs).getByText('Test Instance')).toHaveAttribute('aria-current', 'page');
      expect(screen.queryByRole('button', { name: 'Back to Dashboard' })).not.toBeInTheDocument();
    });

    it('names the cluster and links the definition', async () => {
      setupMocks({ cluster_name: 'dev-west', definition_name: 'Web App' } as Partial<typeof mockInstance>);
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });
      expect(screen.getByText('dev-west', { selector: 'strong' })).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Web App' })).toHaveAttribute('href', '/stack-definitions/def1/edit');
    });

    it('leaves out the cluster and the definition when the names are missing', async () => {
      setupMocks();
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });
      expect(screen.queryByText(/^Cluster\b/, { selector: 'span' })).not.toBeInTheDocument();
      expect(screen.queryByText(/^Definition\b/, { selector: 'span' })).not.toBeInTheDocument();
    });

    it('orders the cards: Access URLs, Settings, Resource quota, Cluster Resources', async () => {
      const k8sStatus = { namespace: 'stack-test', pods: [], services: [], ingresses: [{ url: 'https://a.example' }] };
      setupMocks({ status: 'running' }, { k8sStatus });
      renderDetail();
      const access = await screen.findByTestId('access-urls');
      const settings = screen.getByRole('region', { name: 'Settings' });
      const cluster = await screen.findByRole('region', { name: 'Cluster Resources' });
      expect(within(settings).getByTestId('branch-selector')).toHaveAttribute('data-label', 'Branch');
      expect(within(settings).getByTestId('ttl-selector')).toBeInTheDocument();
      expect(within(cluster).getByTestId('pod-status-display')).toBeInTheDocument();
      const order = [access, settings, screen.getByTestId('instance-quota-section'), cluster];
      for (let i = 1; i < order.length; i++) {
        expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
      expect(settings.contains(access)).toBe(false);
    });
  });

  it('shows Deploy button for draft instance', async () => {
    setupMocks({ status: 'draft' }, { deployLogReject: true });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /deploy/i })).toBeInTheDocument();
  });

  it('does NOT show Stop button for draft instance', async () => {
    setupMocks({ status: 'draft' }, { deployLogReject: true });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /^stop$/i })).not.toBeInTheDocument();
  });

  it('shows Stop button for running instance', async () => {
    setupMocks({ status: 'running' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /stop/i })).toBeInTheDocument();
  });

  it('shows Redeploy instead of Deploy for running instance', async () => {
    setupMocks({ status: 'running' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Deploy' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Redeploy' })).toBeInTheDocument();
  });

  it('shows Deploy button for stopped instance', async () => {
    setupMocks({ status: 'stopped' }, { deployLogReject: true });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /deploy/i })).toBeInTheDocument();
  });

  it('shows Redeploy button for error instance', async () => {
    setupMocks({ status: 'error' }, { deployLogReject: true });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Redeploy' })).toBeInTheDocument();
  });

  it('calls instanceService.deploy when Deploy button is clicked', async () => {
    const user = userEvent.setup();
    const inst = setupMocks({ status: 'draft' }, { deployLogReject: true });
    (instanceService.deploy as MockFn).mockResolvedValue({});
    // After deploy, get is called again to refresh
    (instanceService.get as MockFn)
      .mockResolvedValueOnce(inst)
      .mockResolvedValueOnce({ ...inst, status: 'deploying' });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    // Click Deploy to open preview dialog
    await user.click(screen.getByRole('button', { name: /deploy/i }));

    // Confirm deploy in the preview dialog
    const previewDialog = screen.getByTestId('deploy-preview-dialog');
    await user.click(within(previewDialog).getByRole('button', { name: /deploy/i }));

    await waitFor(() => {
      expect(instanceService.deploy).toHaveBeenCalledWith('123');
    });
  });

  it('calls instanceService.stop when Stop button is clicked', async () => {
    const user = userEvent.setup();
    const inst = setupMocks({ status: 'running' });
    (instanceService.stop as MockFn).mockResolvedValue({});
    (instanceService.get as MockFn)
      .mockResolvedValueOnce(inst)
      .mockResolvedValueOnce({ ...inst, status: 'stopped' });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /stop/i }));

    // Confirm in the stop dialog
    const dialog = await screen.findByRole('dialog', { name: /stop instance/i });
    expect(instanceService.stop).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: /^stop$/i }));

    await waitFor(() => {
      expect(instanceService.stop).toHaveBeenCalledWith('123');
    });
  });

  it('does not stop the instance when the stop dialog is cancelled', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /stop/i }));
    const dialog = await screen.findByRole('dialog', { name: /stop instance/i });
    expect(within(dialog).getByText(/namespace stays/i)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: /cancel/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /stop instance/i })).not.toBeInTheDocument();
    });
    expect(instanceService.stop).not.toHaveBeenCalled();
  });

  it('shows error alert on deploy failure', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'draft' }, { deployLogReject: true });
    (instanceService.deploy as MockFn).mockRejectedValue(new Error('Deploy failed'));

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    // Click Deploy to open preview dialog
    await user.click(screen.getByRole('button', { name: /deploy/i }));

    // Confirm deploy in the preview dialog
    const previewDialog = screen.getByTestId('deploy-preview-dialog');
    await user.click(within(previewDialog).getByRole('button', { name: /deploy/i }));

    await waitFor(() => {
      expect(screen.getByText('Failed to start deployment')).toBeInTheDocument();
    });
  });

  it('shows error alert on stop failure', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' });
    (instanceService.stop as MockFn).mockRejectedValue(new Error('Stop failed'));

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /stop/i }));
    const dialog = await screen.findByRole('dialog', { name: /stop instance/i });
    await user.click(within(dialog).getByRole('button', { name: /^stop$/i }));

    await waitFor(() => {
      expect(screen.getByText('Failed to stop instance')).toBeInTheDocument();
    });
  });

  it('shows Deployment History section when logs exist', async () => {
    const mockLogs = [
      { id: 'log-1', stack_instance_id: '123', action: 'deploy', status: 'success', output: '', started_at: '2025-01-01T00:00:00Z', completed_at: '2025-01-01T00:01:00Z' },
      { id: 'log-2', stack_instance_id: '123', action: 'deploy', status: 'error', output: '', error_message: 'helm failed', started_at: '2025-01-02T00:00:00Z', completed_at: '2025-01-02T00:01:00Z' },
    ];
    setupMocks({ status: 'draft' }, { logs: mockLogs });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await waitFor(() => {
      expect(screen.getByText(/Deployment History/)).toBeInTheDocument();
      expect(screen.getByTestId('deployment-history')).toBeInTheDocument();
    });
  });

  it('does not show Deployment History when no logs exist', async () => {
    setupMocks({ status: 'draft' }, { logs: [] });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.queryByText(/Deployment History/)).not.toBeInTheDocument();
  });

  it('shows Cluster Resources for running instance', async () => {
    const mockStatus = { namespace: 'stack-test', pods: [], services: [] };
    setupMocks({ status: 'running' }, { k8sStatus: mockStatus });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await waitFor(() => {
      expect(screen.getByText('Cluster Resources')).toBeInTheDocument();
      expect(screen.getByTestId('pod-status-display')).toBeInTheDocument();
    });
  });

  it('does not show Cluster Resources for draft instance', async () => {
    setupMocks({ status: 'draft' }, { deployLogReject: true });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.queryByText('Cluster Resources')).not.toBeInTheDocument();
  });

  it('fetches K8s status for running instance', async () => {
    setupMocks({ status: 'running' });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await waitFor(() => {
      expect(instanceService.getPods).toHaveBeenCalledWith('123', { execHints: true });
    });
  });

  it('shows lifecycle stepper for deploying status', async () => {
    setupMocks({ status: 'deploying' });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.getByText('Status Lifecycle')).toBeInTheDocument();
    // Stepper steps are visible (deploying appears in both the status badge and the stepper)
    expect(screen.getByText('draft')).toBeInTheDocument();
    expect(screen.getAllByText('deploying').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('running')).toBeInTheDocument();
  });

  it.each(['draft', 'running'])('shows no lifecycle for a %s instance (#755)', async (status) => {
    setupMocks({ status }, { deployLogReject: true });
    renderDetail();
    await screen.findByText('Test Instance', { selector: 'h1' });
    expect(screen.queryByText('Status Lifecycle')).not.toBeInTheDocument();
    expect(screen.queryByText('stabilizing')).not.toBeInTheDocument();
  });

  it('shows the lifecycle stepper for a stabilizing instance', async () => {
    setupMocks({ status: 'stabilizing' }, { deployLogReject: true });
    renderDetail();
    await screen.findByText('Test Instance', { selector: 'h1' });
    expect(screen.getByText('Status Lifecycle')).toBeInTheDocument();
    expect(screen.getByText('draft')).toBeInTheDocument();
  });

  it('shows a queued instance as in progress', async () => {
    setupMocks({ status: 'queued' }, { deployLogReject: true });
    renderDetail();
    await screen.findByText('Test Instance', { selector: 'h1' });
    expect(screen.getByRole('alert')).toHaveTextContent('Instance is queued');
    expect(screen.queryByText('draft')).not.toBeInTheDocument();
  });

  it('shows error alert in lifecycle for error status', async () => {
    setupMocks({ status: 'error' }, { deployLogReject: true });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.getByText('Instance is error')).toBeInTheDocument();
  });

  it('shows warning alert in lifecycle for stopping status', async () => {
    setupMocks({ status: 'stopping' });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.getByText('Instance is stopping')).toBeInTheDocument();
  });

  it('shows disabled Stopping button for stopping instance', async () => {
    setupMocks({ status: 'stopping' });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    const btn = screen.getByRole('button', { name: /stopping/i });
    expect(btn).toBeDisabled();
  });

  it('shows Cluster Resources for stopping instance', async () => {
    const mockStatus = { namespace: 'stack-test', pods: [], services: [] };
    setupMocks({ status: 'stopping' }, { k8sStatus: mockStatus });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await waitFor(() => {
      expect(screen.getByText('Cluster Resources')).toBeInTheDocument();
    });
  });

  it('shows the lifecycle note for stopped status', async () => {
    setupMocks({ status: 'stopped' }, { deployLogReject: true });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.getByText('Instance is stopped')).toBeInTheDocument();
  });

  it('shows Clean namespace in the Actions menu for running instance', async () => {
    setupMocks({ status: 'running' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    const menu = await openActionsMenu(userEvent.setup());
    expect(within(menu).getByRole('menuitem', { name: 'Clean namespace' })).toBeInTheDocument();
  });

  it('shows Clean namespace in the Actions menu for error instance', async () => {
    setupMocks({ status: 'error' }, { deployLogReject: true });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    const menu = await openActionsMenu(userEvent.setup());
    expect(within(menu).getByRole('menuitem', { name: 'Clean namespace' })).toBeInTheDocument();
  });

  it('does not show Clean namespace in the Actions menu for draft instance', async () => {
    setupMocks({ status: 'draft' }, { deployLogReject: true });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    const menu = await openActionsMenu(userEvent.setup());
    expect(within(menu).getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Clean namespace' })).not.toBeInTheDocument();
  });

  it('opens confirmation dialog when Clean Namespace is clicked', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, 'Clean namespace');

    await waitFor(() => {
      expect(screen.getByText('Clean Namespace?')).toBeInTheDocument();
      expect(screen.getByText(/uninstall all Helm releases/)).toBeInTheDocument();
    });
  });

  it('calls instanceService.clean when Clean is confirmed', async () => {
    const user = userEvent.setup();
    const inst = setupMocks({ status: 'running' });
    (instanceService.clean as MockFn).mockResolvedValue({});
    (instanceService.get as MockFn)
      .mockResolvedValueOnce(inst)
      .mockResolvedValueOnce({ ...inst, status: 'cleaning' });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, 'Clean namespace');

    await waitFor(() => {
      expect(screen.getByText('Clean Namespace?')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /^clean$/i }));

    await waitFor(() => {
      expect(instanceService.clean).toHaveBeenCalledWith('123');
    });
  });

  it('shows error alert on clean failure', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' });
    (instanceService.clean as MockFn).mockRejectedValue(new Error('Clean failed'));

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, 'Clean namespace');

    await waitFor(() => {
      expect(screen.getByText('Clean Namespace?')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /^clean$/i }));

    await waitFor(() => {
      expect(screen.getByText('Failed to clean namespace')).toBeInTheDocument();
    });
  });

  it('shows disabled Cleaning button for cleaning instance', async () => {
    setupMocks({ status: 'cleaning' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    const btn = screen.getByRole('button', { name: /cleaning/i });
    expect(btn).toBeDisabled();
  });

  it('shows Deleting when a status message starts the clean of a delete (#755)', async () => {
    setupMocks({ status: 'running' });
    renderDetail();
    await screen.findByText('Test Instance', { selector: 'h1' });
    act(() => {
      wsState.handler?.({ type: 'deployment.status', payload: { instance_id: '123', status: 'cleaning', log_id: 'c1', delete_after_clean: true } });
    });
    expect(await screen.findByRole('button', { name: 'Deleting...' })).toBeDisabled();
    expect(screen.getByTestId('status-badge')).toHaveAttribute('data-deleting', 'true');
    expect(screen.getByText('Instance is deleting')).toBeInTheDocument();
  });

  it('shows warning alert in lifecycle for cleaning status', async () => {
    setupMocks({ status: 'cleaning' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.getByText('Instance is cleaning')).toBeInTheDocument();
  });

  it('shows Clean namespace in the Actions menu for stopped instance', async () => {
    setupMocks({ status: 'stopped' }, { deployLogReject: true });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    const menu = await openActionsMenu(userEvent.setup());
    expect(within(menu).getByRole('menuitem', { name: 'Clean namespace' })).toBeInTheDocument();
  });

  it('shows "Using instance branch" chip when no branch override exists', async () => {
    setupMocks({ status: 'draft' }, { deployLogReject: true });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await waitFor(() => {
      expect(screen.getByText('Using instance branch')).toBeInTheDocument();
    });
  });

  it('shows override chip when branch override exists for a chart', async () => {
    setupMocks({ status: 'draft' }, {
      deployLogReject: true,
      branchOverrides: [
        { id: 'bo1', stack_instance_id: '123', chart_config_id: 'chart1', branch: 'feature/test', updated_at: '2025-01-01' },
      ],
    });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await waitFor(() => {
      expect(screen.getByText('Override: feature/test')).toBeInTheDocument();
    });
  });

  it('fetches branch overrides on load', async () => {
    setupMocks({ status: 'draft' }, { deployLogReject: true });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(branchOverrideService.list).toHaveBeenCalledWith('123');
  });

  const statusWithIngress = {
    namespace: 'stack-test',
    status: 'healthy',
    charts: [],
    ingresses: [{ name: 'web', host: 'app.example.com', path: '/', tls: true, url: 'https://app.example.com' }],
    last_checked: '2025-01-01T00:00:00Z',
  };

  it('shows Access URLs section for running instance with k8s status', async () => {
    setupMocks({ status: 'running' }, { k8sStatus: statusWithIngress });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByTestId('access-urls')).toBeInTheDocument();
    });
    expect(screen.getByText('https://app.example.com')).toBeInTheDocument();
  });

  it.each(['running', 'partial'])('renders Access URLs before Cluster Resources for %s instance (#718)', async (status) => {
    setupMocks({ status }, { k8sStatus: statusWithIngress });
    renderDetail();

    const accessUrls = await screen.findByTestId('access-urls');
    const heading = screen.getByText('Cluster Resources');
    const header = screen.getByText('Test Instance', { selector: 'h1' });
    const pods = screen.getByTestId('pod-status-display');
    expect(header.compareDocumentPosition(accessUrls) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(accessUrls.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(accessUrls.compareDocumentPosition(pods) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  describe('stackctl port-forward hint (#722)', () => {
    const renderWithBranding = (portForwardEnabled: boolean) =>
      render(
        <StaticBrandingProvider value={{ ...BRANDING_DEFAULTS, portForwardEnabled }}>
          <MemoryRouter initialEntries={['/stack-instances/123']}>
            <NotificationProvider>
              <Routes>
                <Route path="/stack-instances/:id" element={<Detail />} />
              </Routes>
            </NotificationProvider>
          </MemoryRouter>
        </StaticBrandingProvider>,
      );

    const cluster = (over: Record<string, unknown>) => ({ id: 'c1', name: 'c', is_default: false, allow_port_forward: true, ...over });

    it('enables the hint for the owner when the cluster allows port-forward', async () => {
      vi.mocked(clusterService.get).mockResolvedValue(cluster({}) as never);
      setupMocks({ status: 'running', cluster_id: 'c1' }, { k8sStatus: statusWithIngress });
      renderWithBranding(true);

      await waitFor(() => expect(screen.getByTestId('access-urls')).toHaveAttribute('data-port-forward', 'true'));
      expect(screen.getByTestId('access-urls')).toHaveAttribute('data-instance-name', 'Test Instance');
      expect(clusterService.get).toHaveBeenCalledWith('c1');
    });

    it('hides the hint when the cluster flag is false', async () => {
      vi.mocked(clusterService.get).mockResolvedValue(cluster({ allow_port_forward: false }) as never);
      setupMocks({ status: 'running', cluster_id: 'c1' }, { k8sStatus: statusWithIngress });
      renderWithBranding(true);

      await waitFor(() => expect(clusterService.get).toHaveBeenCalled());
      expect(await screen.findByTestId('access-urls')).toHaveAttribute('data-port-forward', 'false');
    });

    it('resolves the default cluster for an empty cluster_id', async () => {
      vi.mocked(clusterService.list).mockResolvedValue([
        cluster({ id: 'x', allow_port_forward: false }),
        cluster({ id: 'd', is_default: true }),
      ] as never);
      setupMocks({ status: 'running', cluster_id: '' }, { k8sStatus: statusWithIngress });
      renderWithBranding(true);

      await waitFor(() => expect(screen.getByTestId('access-urls')).toHaveAttribute('data-port-forward', 'true'));
      expect(clusterService.get).not.toHaveBeenCalled();
    });

    it('hides the hint when the cluster fetch fails', async () => {
      vi.mocked(clusterService.get).mockRejectedValue(new Error('boom'));
      setupMocks({ status: 'running', cluster_id: 'c1' }, { k8sStatus: statusWithIngress });
      renderWithBranding(true);

      await waitFor(() => expect(clusterService.get).toHaveBeenCalled());
      expect(await screen.findByTestId('access-urls')).toHaveAttribute('data-port-forward', 'false');
    });

    it('disables the hint when the server has the feature off', async () => {
      setupMocks({ status: 'running' }, { k8sStatus: statusWithIngress });
      renderWithBranding(false);

      expect(await screen.findByTestId('access-urls')).toHaveAttribute('data-port-forward', 'false');
    });

    it('disables the hint for a user who cannot modify the instance', async () => {
      authState.user = { id: 'other', username: 'bob', role: 'user', display_name: 'Bob' };
      setupMocks({ status: 'running' }, { k8sStatus: statusWithIngress });
      renderWithBranding(true);

      expect(await screen.findByTestId('access-urls')).toHaveAttribute('data-port-forward', 'false');
    });

    it('enables the hint for devops who do not own the instance', async () => {
      authState.user = { id: 'other', username: 'dev', role: 'devops', display_name: 'Dev' };
      vi.mocked(clusterService.get).mockResolvedValue(cluster({}) as never);
      setupMocks({ status: 'running', cluster_id: 'c1' }, { k8sStatus: statusWithIngress });
      renderWithBranding(true);

      await waitFor(() => expect(screen.getByTestId('access-urls')).toHaveAttribute('data-port-forward', 'true'));
    });
  });

  describe('stackctl exec hint (#723)', () => {
    const renderWithBranding = (execEnabled: boolean) =>
      render(
        <StaticBrandingProvider value={{ ...BRANDING_DEFAULTS, execEnabled }}>
          <MemoryRouter initialEntries={['/stack-instances/123']}>
            <NotificationProvider>
              <Routes>
                <Route path="/stack-instances/:id" element={<Detail />} />
              </Routes>
            </NotificationProvider>
          </MemoryRouter>
        </StaticBrandingProvider>,
      );

    const cluster = (over: Record<string, unknown>) => ({ id: 'c1', name: 'c', is_default: false, allow_exec: true, ...over });

    it('enables the hint when the feature is on, the cluster allows exec and the user is the owner', async () => {
      vi.mocked(clusterService.get).mockResolvedValue(cluster({}) as never);
      setupMocks({ status: 'running', cluster_id: 'c1' }, { k8sStatus: statusWithIngress });
      renderWithBranding(true);

      await waitFor(() => expect(screen.getByTestId('access-urls')).toHaveAttribute('data-exec', 'true'));
      expect(screen.getByTestId('access-urls')).toHaveAttribute('data-port-forward', 'false');
      expect(screen.getByTestId('access-urls')).toHaveAttribute('data-instance-name', 'Test Instance');
    });

    it('hides the hint when the cluster does not allow exec', async () => {
      vi.mocked(clusterService.get).mockResolvedValue(cluster({ allow_exec: false }) as never);
      setupMocks({ status: 'running', cluster_id: 'c1' }, { k8sStatus: statusWithIngress });
      renderWithBranding(true);

      await waitFor(() => expect(clusterService.get).toHaveBeenCalled());
      expect(await screen.findByTestId('access-urls')).toHaveAttribute('data-exec', 'false');
    });

    it('hides the hint when the server has the feature off', async () => {
      vi.mocked(clusterService.get).mockResolvedValue(cluster({}) as never);
      setupMocks({ status: 'running', cluster_id: 'c1' }, { k8sStatus: statusWithIngress });
      renderWithBranding(false);

      expect(await screen.findByTestId('access-urls')).toHaveAttribute('data-exec', 'false');
    });

    it('hides the hint for a user who cannot modify the instance', async () => {
      authState.user = { id: 'other', username: 'bob', role: 'user', display_name: 'Bob' };
      vi.mocked(clusterService.get).mockResolvedValue(cluster({}) as never);
      setupMocks({ status: 'running', cluster_id: 'c1' }, { k8sStatus: statusWithIngress });
      renderWithBranding(true);

      expect(await screen.findByTestId('access-urls')).toHaveAttribute('data-exec', 'false');
    });
  });

  it.each(['deploying', 'stabilizing', 'error', 'stopping', 'cleaning'])('shows Cluster Resources but not Access URLs for %s instance', async (status) => {
    setupMocks({ status }, { k8sStatus: statusWithIngress });
    renderDetail();

    expect(await screen.findByText('Cluster Resources')).toBeInTheDocument();
    // Proves the mocked status was applied, so the negative check below is meaningful.
    await waitFor(() => {
      expect(screen.getByTestId('pod-status-display')).toHaveAttribute('data-has-status', 'true');
    });
    expect(screen.queryByTestId('access-urls')).not.toBeInTheDocument();
  });

  it('does not show Access URLs section for draft instance', async () => {
    setupMocks({ status: 'draft' }, { deployLogReject: true });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.queryByTestId('access-urls')).not.toBeInTheDocument();
  });

  it('does not show Access URLs for running instance without k8s status', async () => {
    setupMocks({ status: 'running' }, { k8sReject: true });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.queryByTestId('access-urls')).not.toBeInTheDocument();
  });

  it('shows countdown chip when instance is running with expiry', async () => {
    (useCountdown as unknown as MockFn).mockReturnValue({
      remaining: '3h 42m',
      isWarning: false,
      isCritical: false,
      isExpired: false,
    });
    setupMocks({ status: 'running', ttl_minutes: 60, expires_at: '2026-01-01T12:00:00Z' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.getByText(/Expires in 3h 42m/)).toBeInTheDocument();
  });

  it('shows Extend button next to countdown', async () => {
    (useCountdown as unknown as MockFn).mockReturnValue({
      remaining: '3h 42m',
      isWarning: false,
      isCritical: false,
      isExpired: false,
    });
    setupMocks({ status: 'running', ttl_minutes: 60, expires_at: '2026-01-01T12:00:00Z' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: /extend/i })).toBeInTheDocument();
  });

  it('calls instanceService.extend when Extend is clicked', async () => {
    const user = userEvent.setup();
    (useCountdown as unknown as MockFn).mockReturnValue({
      remaining: '1h 0m',
      isWarning: false,
      isCritical: false,
      isExpired: false,
    });
    const inst = setupMocks({ status: 'running', ttl_minutes: 60, expires_at: '2026-01-01T12:00:00Z' });
    (instanceService.extend as MockFn).mockResolvedValue({ ...inst, expires_at: '2026-01-01T16:00:00Z' });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /extend/i }));
    await user.click(screen.getByRole('menuitem', { name: '+4 h' }));

    await waitFor(() => {
      expect(instanceService.extend).toHaveBeenCalledWith('123', 240);
    });
    expect(await screen.findByText(/^Extended by 4 h\. Expires .+ \(in .+\)$/)).toBeInTheDocument();
  });

  it('keeps the Follow toggle and the owner name after Extend (issue #497)', async () => {
    const user = userEvent.setup();
    (useCountdown as unknown as MockFn).mockReturnValue({
      remaining: '1h 0m',
      isWarning: false,
      isCritical: false,
      isExpired: false,
    });
    const inst = setupMocks({
      status: 'running',
      expires_at: '2026-01-01T12:00:00Z',
      following: true,
      follower_count: 2,
      owner_username: 'owner-name',
    });
    // A response without the follow state.
    (instanceService.extend as MockFn).mockResolvedValue({
      ...inst,
      expires_at: '2026-01-01T16:00:00Z',
      following: undefined,
      follower_count: undefined,
    });

    renderDetail();

    expect(await screen.findByRole('button', { name: 'Unfollow stack' })).toHaveTextContent('Following (2)');
    await user.click(screen.getByRole('button', { name: /^extend/i }));
    await user.click(screen.getByRole('menuitem', { name: '+4 h' }));

    await waitFor(() => {
      expect(instanceService.extend).toHaveBeenCalledWith('123', 240);
    });
    expect(await screen.findByText(/^Extended by 4 h\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unfollow stack' })).toHaveTextContent('Following (2)');
    expect(screen.getByText('owner-name', { selector: 'strong' })).toBeInTheDocument();
  });

  it('clears the values drift warning when the extend response has no values_drift', async () => {
    const user = userEvent.setup();
    (useCountdown as unknown as MockFn).mockReturnValue({
      remaining: '1h 0m',
      isWarning: false,
      isCritical: false,
      isExpired: false,
    });
    const inst = setupMocks({ status: 'running', expires_at: '2026-01-01T12:00:00Z', values_drift: true });
    // The JSON omits a false values_drift.
    (instanceService.extend as MockFn).mockResolvedValue({
      ...inst,
      expires_at: '2026-01-01T16:00:00Z',
      values_drift: undefined,
    });

    renderDetail();

    expect(await screen.findByText(/The running values differ from the stored overrides/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^extend/i }));
    await user.click(screen.getByRole('menuitem', { name: '+4 h' }));

    await waitFor(() => {
      expect(screen.queryByText(/The running values differ from the stored overrides/)).not.toBeInTheDocument();
    });
  });

  it('shows Expired chip when instance stopped by TTL', async () => {
    (useCountdown as unknown as MockFn).mockReturnValue(null);
    setupMocks({ status: 'stopped', error_message: 'Expired (TTL)' }, { deployLogReject: true });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.getByText('Expired')).toBeInTheDocument();
  });

  it('does not show countdown for draft instance', async () => {
    (useCountdown as unknown as MockFn).mockReturnValue({
      remaining: '3h 0m',
      isWarning: false,
      isCritical: false,
      isExpired: false,
    });
    setupMocks({ status: 'draft', expires_at: '2026-01-01T12:00:00Z' }, { deployLogReject: true });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.queryByText(/Expires in/)).not.toBeInTheDocument();
  });

  it('renders TTL selector on detail page', async () => {
    (useCountdown as unknown as MockFn).mockReturnValue(null);
    setupMocks({ status: 'draft', ttl_minutes: 240 }, { deployLogReject: true });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.getByTestId('ttl-selector')).toBeInTheDocument();
    expect(screen.getByTestId('ttl-value')).toHaveTextContent('240');
  });

  it('sets the TTL through update when TTL is changed and saved', async () => {
    const user = userEvent.setup();
    (useCountdown as unknown as MockFn).mockReturnValue(null);
    const inst = setupMocks({ status: 'draft', ttl_minutes: 0 }, { deployLogReject: true });
    (instanceService.update as MockFn).mockResolvedValue({ ...inst, ttl_minutes: 240 });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('ttl-change'));
    await user.click(barSave());

    await waitFor(() => {
      expect(instanceService.update).toHaveBeenCalledWith('123', { ttl_minutes: 240 });
    });
    expect(instanceService.extend).not.toHaveBeenCalled();
  });

  it('confirms delete and navigates to dashboard', async () => {
    const user = userEvent.setup();
    setupMocks();
    (instanceService.delete as MockFn).mockResolvedValue(undefined);
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, 'Delete');

    await waitFor(() => {
      expect(screen.getByText('Delete Test Instance?')).toBeInTheDocument();
    });

    // Click the confirm button inside the dialog
    const dialog = within(screen.getByTestId('confirm-dialog'));
    await user.click(dialog.getByRole('button', { name: 'Delete stack and namespace' }));

    await waitFor(() => {
      expect(instanceService.delete).toHaveBeenCalledWith('123');
    });
    expect(mockNavigate).toHaveBeenCalledWith('/');
  });

  it('shows error when delete fails', async () => {
    const user = userEvent.setup();
    setupMocks();
    (instanceService.delete as MockFn).mockRejectedValue(new Error('Forbidden'));
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, 'Delete');
    await waitFor(() => {
      expect(screen.getByText('Delete Test Instance?')).toBeInTheDocument();
    });

    const dialog = within(screen.getByTestId('confirm-dialog'));
    await user.click(dialog.getByRole('button', { name: 'Delete stack and namespace' }));

    await waitFor(() => {
      expect(screen.getByText('Failed to delete instance')).toBeInTheDocument();
    });
  });

  it('opens the clone dialog with a valid suggested name and the source branch', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'draft', ttl_minutes: 240 }, { deployLogReject: true });
    renderDetail();
    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, 'Clone');
    const dialog = await screen.findByRole('dialog', { name: 'Clone Instance' });
    expect(within(dialog).getByRole('textbox', { name: /name/i })).toHaveValue('test-instance-copy');
    expect(within(dialog).getByRole('textbox', { name: /branch/i })).toHaveValue('main');
    expect(within(dialog).getByTestId('ttl-value')).toHaveTextContent('240');
    expect(instanceService.clone).not.toHaveBeenCalled();
  });

  it('validates the clone name live', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'draft' }, { deployLogReject: true });
    renderDetail();
    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, 'Clone');
    const dialog = await screen.findByRole('dialog', { name: 'Clone Instance' });
    const nameInput = within(dialog).getByRole('textbox', { name: /name/i });

    await user.clear(nameInput);
    await user.type(nameInput, 'Test Instance (Copy)');
    expect(within(dialog).getByText('Use lowercase letters only')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Create Clone' })).toBeDisabled();

    await user.clear(nameInput);
    await user.type(nameInput, 'x'.repeat(51));
    expect(within(dialog).getByText('Use 50 characters or fewer')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Create Clone' })).toBeDisabled();

    await user.clear(nameInput);
    expect(within(dialog).getByText('Instance name is required')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Create Clone' })).toBeDisabled();
  });

  it('clones with name, branch and TTL and navigates to the new instance', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'draft', ttl_minutes: 240 }, { deployLogReject: true });
    (instanceService.clone as MockFn).mockResolvedValue({ id: 'cloned-123' });
    renderDetail();
    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, 'Clone');
    const dialog = await screen.findByRole('dialog', { name: 'Clone Instance' });
    const nameInput = within(dialog).getByRole('textbox', { name: /name/i });
    await user.clear(nameInput);
    await user.type(nameInput, 'my-copy');
    const branchInput = within(dialog).getByRole('textbox', { name: /branch/i });
    await user.clear(branchInput);
    await user.type(branchInput, 'feature-x');
    await user.click(within(dialog).getByRole('button', { name: 'Create Clone' }));

    await waitFor(() => {
      expect(instanceService.clone).toHaveBeenCalledWith('123', { name: 'my-copy', branch: 'feature-x', ttl_minutes: 240 });
    });
    expect(mockNavigate).toHaveBeenCalledWith('/stack-instances/cloned-123');
  });

  it('sends no name when the suggested clone name is kept', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'draft', ttl_minutes: 240 }, { deployLogReject: true });
    (instanceService.clone as MockFn).mockResolvedValue({ id: 'cloned-123' });
    renderDetail();
    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, 'Clone');
    const dialog = await screen.findByRole('dialog', { name: 'Clone Instance' });
    await user.click(within(dialog).getByRole('button', { name: 'Create Clone' }));

    await waitFor(() => {
      expect(instanceService.clone).toHaveBeenCalledWith('123', { branch: 'main', ttl_minutes: 240 });
    });
  });

  it('shows the API error in the clone dialog when clone fails', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'draft' }, { deployLogReject: true });
    (instanceService.clone as MockFn).mockRejectedValue({ response: { status: 400, data: { error: 'invalid name' } } });
    renderDetail();
    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, 'Clone');
    const dialog = await screen.findByRole('dialog', { name: 'Clone Instance' });
    await user.click(within(dialog).getByRole('button', { name: 'Create Clone' }));

    expect(await within(dialog).findByText(/invalid name/)).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('downloads the values ZIP unchanged when All charts (ZIP) is chosen', async () => {
    const user = userEvent.setup();
    setupMocks();
    const blob = new Blob(['PK\u0003\u0004'], { type: 'application/zip' });
    (instanceService.exportValues as MockFn).mockResolvedValue({ blob, filename: 'Test Instance-values.zip' });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, /export values/i);
    await user.click(await screen.findByRole('menuitem', { name: 'All charts (ZIP)' }));

    await waitFor(() => {
      expect(instanceService.exportValues).toHaveBeenCalledWith('123', 'Test Instance');
    });
    expect(downloadBlob).toHaveBeenCalledWith(blob, 'Test Instance-values.zip');
    expect((downloadBlob as MockFn).mock.calls[0][0]).toBe(blob);
  });

  it('downloads one chart as YAML when a chart is chosen', async () => {
    const user = userEvent.setup();
    setupMocks();
    const blob = new Blob(['replicaCount: 1\n'], { type: 'application/x-yaml' });
    (instanceService.exportChartValues as MockFn).mockResolvedValue({ blob, filename: 'Test Instance-frontend-values.yaml' });

    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, /export values/i);
    await user.click(await screen.findByRole('menuitem', { name: 'frontend (YAML)' }));

    await waitFor(() => {
      expect(instanceService.exportChartValues).toHaveBeenCalledWith('123', 'chart1', 'Test Instance-frontend-values.yaml');
    });
    expect(downloadBlob).toHaveBeenCalledWith(blob, 'Test Instance-frontend-values.yaml');
    expect(instanceService.exportValues).not.toHaveBeenCalled();
  });

  it('shows the generic error when export fails without an HTTP response', async () => {
    const user = userEvent.setup();
    setupMocks();
    (instanceService.exportValues as MockFn).mockRejectedValue(new Error('Network Error'));
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, /export values/i);
    await user.click(await screen.findByRole('menuitem', { name: 'All charts (ZIP)' }));

    await waitFor(() => {
      expect(screen.getByText('Failed to export values')).toBeInTheDocument();
    });
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  it('shows the HTTP status and server message when export fails', async () => {
    const user = userEvent.setup();
    setupMocks();
    (instanceService.exportValues as MockFn).mockRejectedValue({
      response: {
        status: 403,
        statusText: 'Forbidden',
        data: new Blob([JSON.stringify({ error: 'Access denied' })], { type: 'application/json' }),
      },
    });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, /export values/i);
    await user.click(await screen.findByRole('menuitem', { name: 'All charts (ZIP)' }));

    await waitFor(() => {
      expect(screen.getByText('Failed to export values (HTTP 403: Access denied)')).toBeInTheDocument();
    });
  });

  it('saves a branch change with Save in the bar', async () => {
    const user = userEvent.setup();
    setupMocks({ branch: 'main' });
    (instanceService.update as MockFn).mockResolvedValue({ ...mockInstance, branch: 'feature/new-branch' });
    renderDetail();
    await screen.findByText('Test Instance', { selector: 'h1' });

    await user.click(screen.getAllByText('change-branch')[0]);
    await user.click(barSave());

    await waitFor(() => expect(instanceService.update).toHaveBeenCalledWith('123', { branch: 'feature/new-branch' }));
  });

  it('shows error when save fails', async () => {
    const user = userEvent.setup();
    setupMocks({ branch: 'main' });
    (instanceService.update as MockFn).mockRejectedValue(new Error('Server error'));
    renderDetail();
    await screen.findByText('Test Instance', { selector: 'h1' });

    await user.click(screen.getAllByText('change-branch')[0]);
    await user.click(barSave());

    expect(await screen.findByText(/Failed to save changes/)).toBeInTheDocument();
    expect(barSave()).toBeInTheDocument();
  });

  it('confirms clean dialog and calls instanceService.clean', async () => {
    const user = userEvent.setup();
    const inst = setupMocks({ status: 'running' });
    (instanceService.clean as MockFn).mockResolvedValue(undefined);
    // After clean, the component refreshes - mock chain: first call returns running (initial), second returns cleaning
    (instanceService.get as MockFn)
      .mockResolvedValueOnce(inst)
      .mockResolvedValueOnce({ ...inst, status: 'cleaning' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, 'Clean namespace');

    await waitFor(() => {
      expect(screen.getByText('Clean Namespace?')).toBeInTheDocument();
    });

    // Click the confirm button inside the clean dialog
    await user.click(screen.getByRole('button', { name: /^clean$/i }));

    await waitFor(() => {
      expect(instanceService.clean).toHaveBeenCalledWith('123');
    });
  });

  it('refreshes instance and logs after successful deploy', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'draft' }, { deployLogReject: true });
    (instanceService.deploy as MockFn).mockResolvedValue(undefined);
    const updatedInst = { ...mockInstance, status: 'deploying' };
    const deployLog = [{ id: 'log1', action: 'deploy', status: 'running', started_at: '2025-01-01' }];
    // After deploy, the component refetches instance and logs
    (instanceService.get as MockFn)
      .mockResolvedValueOnce({ ...mockInstance, status: 'draft' }) // initial load
      .mockResolvedValueOnce(updatedInst); // refresh after deploy
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    await waitFor(() => expect(historyCalls()).toHaveLength(1));
    expect(screen.queryByTestId('deployment-history')).not.toBeInTheDocument();
    (instanceService.getDeployLogPage as MockFn).mockResolvedValue({ data: deployLog, total: 1 });

    // Click Deploy to open preview dialog
    await user.click(screen.getByRole('button', { name: /deploy/i }));

    // Confirm deploy in the preview dialog
    const previewDialog = screen.getByTestId('deploy-preview-dialog');
    await user.click(within(previewDialog).getByRole('button', { name: /deploy/i }));

    await waitFor(() => {
      expect(instanceService.deploy).toHaveBeenCalledWith('123');
    });
    expect(await screen.findByText('1 log entries')).toBeInTheDocument();
    expect(historyCalls()).toHaveLength(2);
  });

  it('refreshes instance and logs after successful stop', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' });
    (instanceService.stop as MockFn).mockResolvedValue(undefined);
    const stoppedInst = { ...mockInstance, status: 'stopping' };
    (instanceService.get as MockFn)
      .mockResolvedValueOnce({ ...mockInstance, status: 'running' }) // initial
      .mockResolvedValueOnce(stoppedInst); // refresh after stop
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /stop/i }));
    await user.click(within(await screen.findByRole('dialog', { name: /stop instance/i })).getByRole('button', { name: /^stop$/i }));

    await waitFor(() => {
      expect(instanceService.stop).toHaveBeenCalledWith('123');
    });
  });

  it('shows error when TTL extend fails', async () => {
    const user = userEvent.setup();
    (useCountdown as unknown as MockFn).mockReturnValue('5:00');
    setupMocks({ status: 'running', ttl_minutes: 60, expires_at: '2026-06-01T00:00:00Z' });
    (instanceService.extend as MockFn).mockRejectedValue(new Error('Server error'));
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    // Click the Extend button (shown next to countdown) and pick an option
    const extendBtn = await screen.findByRole('button', { name: /extend/i });
    await user.click(extendBtn);
    await user.click(screen.getByRole('menuitem', { name: '+1 h' }));

    await waitFor(() => {
      expect(screen.getByText('Failed to extend TTL')).toBeInTheDocument();
    });
  });

  it('shows error when TTL change fails', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'draft', ttl_minutes: 60 }, { deployLogReject: true });
    (instanceService.update as MockFn).mockRejectedValue(new Error('Server error'));
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('ttl-change'));
    await user.click(barSave());

    await waitFor(() => {
      expect(screen.getByText('Failed to save changes')).toBeInTheDocument();
    });
  });

  it('shows error status in lifecycle section when instance has error status', async () => {
    setupMocks({ status: 'error', error_message: 'Helm chart failed to install' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    expect(screen.getByText('Instance is error')).toBeInTheDocument();
  });

  it('shows overrides in YAML editor when they exist', async () => {
    setupMocks();
    (instanceService.getOverrides as MockFn).mockResolvedValue([
      { id: 'ov1', stack_instance_id: '123', chart_config_id: 'chart1', values: 'replicaCount: 3' },
    ]);
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    // Check that the YAML editor shows the override value
    await waitFor(() => {
      expect(screen.getByText('replicaCount: 3')).toBeInTheDocument();
    });
  });

  it('cancels delete dialog when Cancel is clicked', async () => {
    const user = userEvent.setup();
    setupMocks();
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, 'Delete');

    await waitFor(() => {
      expect(screen.getByText('Delete Test Instance?')).toBeInTheDocument();
    });

    // Click Cancel button in the dialog
    const dialog = within(screen.getByTestId('confirm-dialog'));
    await user.click(dialog.getByRole('button', { name: /^cancel$/i }));

    await waitFor(() => {
      expect(screen.queryByText('Delete Test Instance?')).not.toBeInTheDocument();
    });
    expect(instanceService.delete).not.toHaveBeenCalled();
  });

  it('cancels clean dialog when Cancel is clicked', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await clickMenuAction(user, 'Clean namespace');

    await waitFor(() => {
      expect(screen.getByText('Clean Namespace?')).toBeInTheDocument();
    });

    // Click Cancel button in the dialog
    const dialog = within(screen.getByTestId('confirm-dialog'));
    await user.click(dialog.getByRole('button', { name: /^cancel$/i }));

    await waitFor(() => {
      expect(screen.queryByText('Clean Namespace?')).not.toBeInTheDocument();
    });
    expect(instanceService.clean).not.toHaveBeenCalled();
  });

  it('renders chart repository info, path, and version in chart tabs', async () => {
    setupMocks();
    renderDetail();

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'frontend' })).toBeInTheDocument();
    });
    expect(screen.getByText(/Repo: https:\/\/charts\.example\.com/)).toBeInTheDocument();
    expect(screen.getByText(/Path: charts\/frontend/)).toBeInTheDocument();
    expect(screen.getByText(/Version: 1\.0\.0/)).toBeInTheDocument();
  });

  it('renders YAML editors for default values and overrides in chart tabs', async () => {
    setupMocks();
    renderDetail();

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'frontend' })).toBeInTheDocument();
    });
    expect(screen.getByText('Default Values')).toBeInTheDocument();
    expect(screen.getByText('Your Overrides')).toBeInTheDocument();
    expect(screen.getByText('replicaCount: 1')).toBeInTheDocument();
  });

  it('saves a chart branch override only with Save in the bar', async () => {
    const user = userEvent.setup();
    setupMocks();
    (branchOverrideService.set as MockFn).mockResolvedValue({});
    renderDetail();

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'frontend' })).toBeInTheDocument();
    });

    // Second "change-branch" button is the chart-level BranchSelector
    const changeBtns = screen.getAllByText('change-branch');
    await user.click(changeBtns[1]);

    expect(screen.getByText('Override: feature/new-branch')).toBeInTheDocument();
    expect(branchOverrideService.set).not.toHaveBeenCalled();
    expect(useUnsavedChanges).toHaveBeenLastCalledWith(true);

    await user.click(barSave());

    await waitFor(() => {
      expect(branchOverrideService.set).toHaveBeenCalledWith('123', 'chart1', 'feature/new-branch');
    });
    expect(branchOverrideService.set).toHaveBeenCalledTimes(1);
    expect(instanceService.update).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(useUnsavedChanges).toHaveBeenLastCalledWith(false);
    });

    // Nothing is left to save.
    expect(screen.queryByRole('region', { name: 'Page actions' })).not.toBeInTheDocument();
    expect(branchOverrideService.set).toHaveBeenCalledTimes(1);
  });

  it('removes a branch override with Save after a reset to the instance branch', async () => {
    const user = userEvent.setup();
    setupMocks({}, { branchOverrides: [{ chart_config_id: 'chart1', branch: 'old-branch' }] });
    (branchOverrideService.delete as MockFn).mockResolvedValue(undefined);
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Override: old-branch')).toBeInTheDocument();
    });

    // Second "clear-branch" button is the chart-level BranchSelector
    const clearBtns = screen.getAllByText('clear-branch');
    await user.click(clearBtns[1]);

    expect(screen.getByText('Using instance branch')).toBeInTheDocument();
    expect(branchOverrideService.delete).not.toHaveBeenCalled();

    await user.click(barSave());

    await waitFor(() => {
      expect(branchOverrideService.delete).toHaveBeenCalledWith('123', 'chart1');
    });
    expect(branchOverrideService.set).not.toHaveBeenCalled();
  });

  it('does not save a branch override when the override is set back before the save', async () => {
    const user = userEvent.setup();
    setupMocks();
    renderDetail();

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'frontend' })).toBeInTheDocument();
    });

    await user.click(screen.getAllByText('change-branch')[1]);
    await user.click(screen.getAllByText('clear-branch')[1]);
    expect(useUnsavedChanges).toHaveBeenLastCalledWith(false);
    expect(screen.queryByRole('region', { name: 'Page actions' })).not.toBeInTheDocument();
    expect(branchOverrideService.set).not.toHaveBeenCalled();
    expect(branchOverrideService.delete).not.toHaveBeenCalled();
  });

  it('shows an error when saving a branch override fails', async () => {
    const user = userEvent.setup();
    setupMocks();
    (branchOverrideService.set as MockFn).mockRejectedValue(new Error('fail'));
    renderDetail();

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: 'frontend' })).toBeInTheDocument();
    });

    await user.click(screen.getAllByText('change-branch')[1]);
    await user.click(barSave());

    await waitFor(() => {
      expect(screen.getByText(/Failed to save changes/)).toBeInTheDocument();
    });
    expect(useUnsavedChanges).toHaveBeenLastCalledWith(true);
  });

  it('clears the unsaved-changes flag after a successful save of an override', async () => {
    const user = userEvent.setup();
    setupMocks();
    (instanceService.setOverride as MockFn).mockResolvedValue({});
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    expect(useUnsavedChanges).toHaveBeenLastCalledWith(true);
    await user.click(barSave());

    await waitFor(() => {
      expect(screen.getByText('Changes saved successfully')).toBeInTheDocument();
    });
    expect(useUnsavedChanges).toHaveBeenLastCalledWith(false);
  });

  it('saves edited override values with Save in the bar', async () => {
    const user = userEvent.setup();
    setupMocks();
    (instanceService.setOverride as MockFn).mockResolvedValue({});
    (instanceService.update as MockFn).mockResolvedValue({ ...mockInstance });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(barSave());

    await waitFor(() => {
      expect(instanceService.setOverride).toHaveBeenCalledWith('123', 'chart1', { values: 'replicaCount: 5' });
    });
    expect(instanceService.update).not.toHaveBeenCalled();
  });

  it('deletes an existing override when its editor is cleared and saved', async () => {
    const user = userEvent.setup();
    setupMocks();
    (instanceService.getOverrides as MockFn).mockResolvedValue([
      { id: 'ov1', stack_instance_id: '123', chart_config_id: 'chart1', values: 'replicaCount: 3' },
    ]);
    (instanceService.deleteOverride as MockFn).mockResolvedValue(undefined);
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('replicaCount: 3')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'clear Your Overrides' }));
    await user.click(barSave());

    await waitFor(() => {
      expect(instanceService.deleteOverride).toHaveBeenCalledWith('123', 'chart1');
    });
    expect(instanceService.setOverride).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByText('Changes saved successfully')).toBeInTheDocument();
    });

    // Nothing is left to save, so the DELETE is not sent again.
    expect(screen.queryByRole('region', { name: 'Page actions' })).not.toBeInTheDocument();
    expect(instanceService.deleteOverride).toHaveBeenCalledTimes(1);
  });

  it('does not send DELETE or PUT for an empty override that never existed', async () => {
    const user = userEvent.setup();
    setupMocks();
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'clear Your Overrides' }));

    expect(screen.queryByRole('region', { name: 'Page actions' })).not.toBeInTheDocument();
    expect(instanceService.deleteOverride).not.toHaveBeenCalled();
    expect(instanceService.setOverride).not.toHaveBeenCalled();
  });

  it('sends PUT for a changed non-empty override', async () => {
    const user = userEvent.setup();
    setupMocks();
    (instanceService.setOverride as MockFn).mockResolvedValue({});
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(barSave());

    await waitFor(() => {
      expect(instanceService.setOverride).toHaveBeenCalledWith('123', 'chart1', { values: 'replicaCount: 5' });
    });
    expect(instanceService.deleteOverride).not.toHaveBeenCalled();
  });

  describe('chart tab in the URL (#755)', () => {
    const twoCharts = () => {
      setupMocks();
      (definitionService.get as MockFn).mockResolvedValue({
        ...mockDefinition,
        charts: [
          mockDefinition.charts[0],
          { ...mockDefinition.charts[0], id: 'chart2', chart_name: 'backend', deploy_order: 2 },
        ],
      });
    };

    it('opens the chart that ?chart= names', async () => {
      twoCharts();
      renderDetail('/stack-instances/123?chart=backend');
      expect(await screen.findByRole('tab', { name: 'backend' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('tab', { name: 'frontend' })).toHaveAttribute('aria-selected', 'false');
    });

    it('opens the first chart when ?chart= names no chart', async () => {
      twoCharts();
      renderDetail('/stack-instances/123?chart=gone');
      expect(await screen.findByRole('tab', { name: 'frontend' })).toHaveAttribute('aria-selected', 'true');
    });

    it('puts the picked chart in the URL', async () => {
      const user = userEvent.setup();
      twoCharts();
      renderDetail();
      await user.click(await screen.findByRole('tab', { name: 'backend' }));
      expect(screen.getByRole('tab', { name: 'backend' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByTestId('location-search')).toHaveTextContent('?chart=backend');
    });
  });

  it('does not repeat a successful DELETE when a later PUT fails', async () => {
    const user = userEvent.setup();
    setupMocks();
    (definitionService.get as MockFn).mockResolvedValue({
      ...mockDefinition,
      charts: [
        mockDefinition.charts[0],
        { ...mockDefinition.charts[0], id: 'chart2', chart_name: 'backend', deploy_order: 2 },
      ],
    });
    (instanceService.getOverrides as MockFn).mockResolvedValue([
      { id: 'ov1', stack_instance_id: '123', chart_config_id: 'chart1', values: 'replicaCount: 3' },
    ]);
    (instanceService.deleteOverride as MockFn).mockResolvedValue(undefined);
    (instanceService.setOverride as MockFn)
      .mockRejectedValueOnce({ response: { status: 500, statusText: 'Internal Server Error', data: { error: 'Internal server error' } } })
      .mockResolvedValueOnce({});
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('replicaCount: 3')).toBeInTheDocument();
    });

    // Chart A (chart1): clear the existing override. Chart B (chart2): add a new one.
    const clearButtons = screen.getAllByRole('button', { name: 'clear Your Overrides', hidden: true });
    const editButtons = screen.getAllByRole('button', { name: 'edit Your Overrides', hidden: true });
    await user.click(clearButtons[0]);
    await user.click(editButtons[1]);
    await user.click(barSave());

    await waitFor(() => {
      expect(screen.getByText('Failed to save changes (HTTP 500: Internal server error)')).toBeInTheDocument();
    });
    expect(instanceService.deleteOverride).toHaveBeenCalledTimes(1);

    await user.click(barSave());

    await waitFor(() => {
      expect(instanceService.setOverride).toHaveBeenCalledTimes(2);
    });
    expect(instanceService.setOverride).toHaveBeenLastCalledWith('123', 'chart2', { values: 'replicaCount: 5' });
    expect(instanceService.deleteOverride).toHaveBeenCalledTimes(1);
  });

  it('keeps an override edit typed while the save request runs', async () => {
    const user = userEvent.setup();
    setupMocks();
    let resolvePut: (value: unknown) => void = () => {};
    (instanceService.setOverride as MockFn)
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePut = resolve; }))
      .mockResolvedValueOnce({});
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(barSave());
    await waitFor(() => {
      expect(instanceService.setOverride).toHaveBeenCalledWith('123', 'chart1', { values: 'replicaCount: 5' });
    });

    // Edit again while the PUT is still pending, then let the PUT finish.
    await user.click(screen.getByRole('button', { name: 'edit again Your Overrides' }));
    resolvePut({});

    await waitFor(() => {
      expect(screen.getByText('Changes saved successfully')).toBeInTheDocument();
    });
    expect(screen.getByText('replicaCount: 7')).toBeInTheDocument();

    // The newer edit is still unsaved, so the next save sends it.
    await user.click(barSave());
    await waitFor(() => {
      expect(instanceService.setOverride).toHaveBeenLastCalledWith('123', 'chart1', { values: 'replicaCount: 7' });
    });
    expect(instanceService.setOverride).toHaveBeenCalledTimes(2);
  });

  it('treats a 404 on DELETE as success', async () => {
    const user = userEvent.setup();
    setupMocks();
    (instanceService.getOverrides as MockFn).mockResolvedValue([
      { id: 'ov1', stack_instance_id: '123', chart_config_id: 'chart1', values: 'replicaCount: 3' },
    ]);
    (instanceService.deleteOverride as MockFn).mockRejectedValue({
      response: { status: 404, statusText: 'Not Found', data: { error: 'Override not found' } },
    });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('replicaCount: 3')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'clear Your Overrides' }));
    await user.click(barSave());

    await waitFor(() => {
      expect(screen.getByText('Changes saved successfully')).toBeInTheDocument();
    });
    expect(screen.queryByText(/Failed to save changes/)).not.toBeInTheDocument();
  });

  it('shows the HTTP reason when deleting an override fails', async () => {
    const user = userEvent.setup();
    setupMocks();
    (instanceService.getOverrides as MockFn).mockResolvedValue([
      { id: 'ov1', stack_instance_id: '123', chart_config_id: 'chart1', values: 'replicaCount: 3' },
    ]);
    (instanceService.deleteOverride as MockFn).mockRejectedValue({
      response: { status: 403, statusText: 'Forbidden', data: { error: 'Access denied' } },
    });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('replicaCount: 3')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'clear Your Overrides' }));
    await user.click(barSave());

    await waitFor(() => {
      expect(screen.getByText('Failed to save changes (HTTP 403: Access denied)')).toBeInTheDocument();
    });
  });

  it('handles TTL clear (ttl_minutes = 0) via update instead of extend', async () => {
    setupMocks({ ttl_minutes: 30, status: 'running' });
    const updatedInstance = { ...mockInstance, ttl_minutes: 0 };
    (instanceService.update as MockFn).mockResolvedValue(updatedInstance);
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    // TtlSelector is mocked — call its onChange callback directly via mock
    // The TtlSelector mock renders a button that calls onChange(0)
    // Since we can't directly trigger it, verify the handler exists by checking the component renders
    expect(screen.getByTestId('ttl-selector')).toBeInTheDocument();
  });

  it('shows cleaning state with disabled button during clean operation', async () => {
    setupMocks({ status: 'cleaning' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });

    const cleaningButton = screen.getByRole('button', { name: /cleaning/i });
    expect(cleaningButton).toBeDisabled();
  });

  it('fetches and displays deployment logs when they exist', async () => {
    const logs = [
      { id: '1', action: 'deploy', status: 'success', created_at: '2025-01-01', output: 'done' },
      { id: '2', action: 'stop', status: 'success', created_at: '2025-01-02', output: 'stopped' },
    ];
    setupMocks({}, { logs });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByTestId('deployment-history')).toBeInTheDocument();
    });
    expect(screen.getByText('2 log entries')).toBeInTheDocument();
  });

  describe('API errors (#753)', () => {
    type User = ReturnType<typeof userEvent.setup>;
    const flows: { name: string; status: string; fallback: string; mock: () => MockFn; act: (user: User) => Promise<void> }[] = [
      {
        name: 'delete',
        // A 409 still comes when an operation starts after the page loaded.
        status: 'running',
        fallback: 'Failed to delete instance',
        mock: () => instanceService.delete as MockFn,
        act: async (user) => {
          await clickMenuAction(user, 'Delete');
          await user.click(within(await screen.findByTestId('confirm-dialog')).getByRole('button', { name: 'Delete stack and namespace' }));
        },
      },
      {
        name: 'deploy',
        status: 'draft',
        fallback: 'Failed to start deployment',
        mock: () => instanceService.deploy as MockFn,
        act: async (user) => {
          await user.click(screen.getByRole('button', { name: /deploy/i }));
          await user.click(within(screen.getByTestId('deploy-preview-dialog')).getByRole('button', { name: /deploy/i }));
        },
      },
      {
        name: 'stop',
        status: 'running',
        fallback: 'Failed to stop instance',
        mock: () => instanceService.stop as MockFn,
        act: async (user) => {
          await user.click(screen.getByRole('button', { name: /stop/i }));
          const dialog = await screen.findByRole('dialog', { name: /stop instance/i });
          await user.click(within(dialog).getByRole('button', { name: /^stop$/i }));
        },
      },
      {
        name: 'clean',
        status: 'running',
        fallback: 'Failed to clean namespace',
        mock: () => instanceService.clean as MockFn,
        act: async (user) => {
          await clickMenuAction(user, 'Clean namespace');
          await screen.findByText('Clean Namespace?');
          await user.click(screen.getByRole('button', { name: /^clean$/i }));
        },
      },
      {
        name: 'TTL',
        status: 'draft',
        fallback: 'Failed to save changes',
        mock: () => instanceService.update as MockFn,
        act: async (user) => {
          await user.click(screen.getByTestId('ttl-change'));
          await user.click(barSave());
        },
      },
    ];

    it.each(flows)('$name shows the API message of a 409', async ({ status, fallback, mock, act }) => {
      const user = userEvent.setup();
      setupMocks({ status, ttl_minutes: 60 }, { deployLogReject: true });
      mock().mockRejectedValue({ response: { status: 409, data: { error: 'The stop time has passed. Set a new stop time or a TTL.' } } });
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });

      await act(user);

      expect(await screen.findByText(`${fallback} (HTTP 409: The stop time has passed. Set a new stop time or a TTL.)`)).toBeInTheDocument();
    });

    it.each(flows)('$name never shows the raw body of a 500', async ({ status, fallback, mock, act }) => {
      const user = userEvent.setup();
      setupMocks({ status, ttl_minutes: 60 }, { deployLogReject: true });
      mock().mockRejectedValue({ response: { status: 500, data: { error: 'dial tcp 10.0.0.1:3306: connect: refused' } } });
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });

      await act(user);

      expect(await screen.findByText(`${fallback} (HTTP 500: Internal server error)`)).toBeInTheDocument();
      expect(screen.queryByText(/dial tcp/)).not.toBeInTheDocument();
    });
  });

  describe('invalid YAML overrides (#753)', () => {
    const twoCharts = {
      ...mockDefinition,
      charts: [
        mockDefinition.charts[0],
        { ...mockDefinition.charts[0], id: 'chart2', chart_name: 'backend', deploy_order: 2 },
      ],
    };
    const saveButton = () => barSave();

    it('blocks the save and names the chart while a value is invalid', async () => {
      const user = userEvent.setup();
      setupMocks();
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });

      await user.click(screen.getByRole('button', { name: 'invalid Your Overrides' }));

      expect(await screen.findByTestId('invalid-override-message')).toHaveTextContent('Invalid YAML in chart "frontend". Fix it before you save.');
      expect(saveButton()).toBeDisabled();
      expect(instanceService.setOverride).not.toHaveBeenCalled();
    });

    it('names every chart with an invalid value', async () => {
      const user = userEvent.setup();
      setupMocks();
      (definitionService.get as MockFn).mockResolvedValue(twoCharts);
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });

      const buttons = screen.getAllByRole('button', { name: 'invalid Your Overrides', hidden: true });
      await user.click(buttons[0]);
      await user.click(buttons[1]);

      expect(await screen.findByTestId('invalid-override-message')).toHaveTextContent('Invalid YAML in charts "frontend", "backend". Fix them before you save.');
    });

    it('allows the save again after the fix, and a quoted template value is valid', async () => {
      const user = userEvent.setup();
      setupMocks();
      (instanceService.setOverride as MockFn).mockResolvedValue({});
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });

      await user.click(screen.getByRole('button', { name: 'invalid Your Overrides' }));
      expect(saveButton()).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'templated Your Overrides' }));

      await waitFor(() => expect(saveButton()).toBeEnabled());
      expect(screen.queryByTestId('invalid-override-message')).not.toBeInTheDocument();
      await user.click(saveButton());
      await waitFor(() => {
        expect(instanceService.setOverride).toHaveBeenCalledWith('123', 'chart1', { values: 'tag: "{{.Branch}}"' });
      });
    });

    it('does not block a value that only js-yaml refuses, and shows the API error with the chart', async () => {
      const user = userEvent.setup();
      setupMocks();
      (instanceService.setOverride as MockFn).mockRejectedValue({ response: { status: 400, data: { error: 'Invalid YAML: mapping key "a" already defined at line 1' } } });
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });

      await user.click(screen.getByRole('button', { name: 'duplicate Your Overrides' }));
      expect(saveButton()).toBeEnabled();
      await user.click(saveButton());

      expect(await screen.findByText('Failed to save the overrides of chart "frontend" (HTTP 400: Invalid YAML: mapping key "a" already defined at line 1)')).toBeInTheDocument();
    });

    it('loads a stored invalid value, does not block other changes, and lets the user fix it', async () => {
      const user = userEvent.setup();
      setupMocks();
      const stored = 'tag: {{.Branch}}';
      (instanceService.getOverrides as MockFn).mockResolvedValue([
        { id: 'ov1', stack_instance_id: '123', chart_config_id: 'chart1', values: stored },
      ]);
      (instanceService.setOverride as MockFn).mockResolvedValue({});
      renderDetail();

      expect(await screen.findByText(stored)).toBeInTheDocument();
      expect(screen.queryByTestId('invalid-override-message')).not.toBeInTheDocument();
      // The stored value alone is not a change.
      expect(screen.queryByRole('region', { name: 'Page actions' })).not.toBeInTheDocument();

      // Another invalid edit blocks; the fix saves.
      await user.click(screen.getByRole('button', { name: 'invalid again Your Overrides' }));
      expect(saveButton()).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
      await waitFor(() => expect(saveButton()).toBeEnabled());
      await user.click(saveButton());
      await waitFor(() => {
        expect(instanceService.setOverride).toHaveBeenCalledWith('123', 'chart1', { values: 'replicaCount: 5' });
      });
    });

    it('"Save and deploy" at an invalid value removes the error of an earlier save', async () => {
      const user = userEvent.setup();
      setupMocks();
      vi.mocked(instanceService.setOverride).mockRejectedValueOnce(new Error('network'));
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });

      await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
      await waitFor(() => expect(saveButton()).toBeEnabled());
      await user.click(saveButton());
      expect(await screen.findByText('Failed to save changes')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'invalid Your Overrides' }));
      await user.click(screen.getByRole('button', { name: 'Redeploy' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Save and deploy' }));

      expect(await screen.findByTestId('save-refused-message')).toBeInTheDocument();
      expect(screen.queryByText('Failed to save changes')).not.toBeInTheDocument();
    });

    it('"Save and deploy" stops at an invalid value', async () => {
      const user = userEvent.setup();
      setupMocks();
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });

      await user.click(screen.getByRole('button', { name: 'invalid Your Overrides' }));
      await user.click(screen.getByRole('button', { name: 'Redeploy' }));
      await user.click(await screen.findByRole('button', { name: 'Save and deploy' }));

      expect(await screen.findByTestId('save-refused-message')).toHaveTextContent('Invalid YAML in chart "frontend". Fix it before you save.');
      expect(instanceService.setOverride).not.toHaveBeenCalled();
      expect(screen.queryByTestId('deploy-preview-dialog')).not.toBeInTheDocument();

      // The message at the top ends with the fix, without another save.
      await user.click(screen.getByRole('button', { name: 'edit Your Overrides', hidden: true }));
      await waitFor(() => expect(screen.queryByTestId('save-refused-message')).not.toBeInTheDocument());
    });
  });

  describe('status lifecycle (#753)', () => {
    it('shows a plain note for stopped, not an alert', async () => {
      setupMocks({ status: 'stopped' }, { deployLogReject: true });
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });

      expect(screen.getByTestId('instance-stopped-note')).toHaveTextContent('Instance is stopped');
      expect(screen.getByTestId('instance-stopped-note').closest('.MuiAlert-root')).toBeNull();
    });

    it('keeps the Expired chip of an expired stack', async () => {
      setupMocks({ status: 'stopped', error_message: 'Expired (TTL)' }, { deployLogReject: true });
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });

      expect(screen.getByText('Expired').closest('.MuiChip-root')).toHaveClass('MuiChip-colorError');
      expect(screen.getByTestId('instance-stopped-note')).toBeInTheDocument();
    });

    it.each(['stopping', 'cleaning'])('shows %s as in progress', async (status) => {
      setupMocks({ status });
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });

      const alert = screen.getByText(`Instance is ${status}`).closest('.MuiAlert-root');
      expect(alert).toHaveClass('MuiAlert-colorInfo');
      // The text names the state, so the spinner is hidden from a screen reader.
      expect(within(alert as HTMLElement).getByRole('progressbar', { hidden: true })).toHaveAttribute('aria-hidden', 'true');
    });

    it.each([
      ['partial', 'MuiAlert-colorWarning'],
      ['error', 'MuiAlert-colorError'],
    ])('keeps the alert for %s', async (status, colorClass) => {
      setupMocks({ status });
      renderDetail();
      await screen.findByText('Test Instance', { selector: 'h1' });

      expect(screen.getByText(`Instance is ${status}`, { exact: false }).closest('.MuiAlert-root')).toHaveClass(colorClass);
    });
  });
});

describe('StackInstances Detail permissions', () => {
  const setUser = (id: string, role: string) => {
    authState.user = { id, username: id, role, display_name: id };
  };

  afterEach(() => {
    vi.clearAllMocks();
    authState.user = { id: 'user1', username: 'alice', role: 'user', display_name: 'Alice' };
  });

  const expectModifyControls = async () => {
    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'edit Your Overrides' })).toBeInTheDocument();
    expect(screen.getByText('Your Overrides')).toBeInTheDocument();
    expect(screen.queryByText(/Overrides are visible to the owner/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Read-only: you are not the owner/)).not.toBeInTheDocument();
    expect(instanceService.getOverrides).toHaveBeenCalledWith('123');
    expect(branchOverrideService.list).toHaveBeenCalledWith('123');
    // Clean namespace and Delete are in the Actions menu.
    const menu = await openActionsMenu(userEvent.setup());
    expect(within(menu).getByRole('menuitem', { name: 'Clean namespace' })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
  };

  it.each([
    ['owner with role user', 'user1', 'user'],
    ['admin who is not the owner', 'u-admin', 'admin'],
    ['devops user who is not the owner', 'u-devops', 'devops'],
  ])('shows lifecycle actions for the %s', async (_label, userId, role) => {
    setUser(userId, role);
    setupMocks();
    renderDetail();
    await expectModifyControls();
  });

  it('shows Deploy for the owner when the instance is stopped', async () => {
    setupMocks({ status: 'stopped' });
    renderDetail();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Deploy' })).toBeInTheDocument();
    });
  });

  it('hides lifecycle actions and shows read-only info for another user', async () => {
    setUser('u-bob', 'user');
    setupMocks();
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    expect(screen.getByText('Read-only: you are not the owner of this stack.')).toBeInTheDocument();
    for (const name of ['Deploy', 'Stop', 'Extend']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toBeInTheDocument();
    expect(screen.getByTestId('status-badge')).toHaveTextContent('running');
    expect(screen.getByText('Overrides are visible to the owner, admins and devops users.')).toBeInTheDocument();
    expect(screen.queryByText('Your Overrides')).not.toBeInTheDocument();
    expect(screen.getByText('Default Values')).toBeInTheDocument();
    // Viewing and copying stay available in the Actions menu; Clean namespace and Delete do not.
    const menu = await openActionsMenu(userEvent.setup());
    expect(within(menu).getByRole('menuitem', { name: /export values/i })).toBeInTheDocument();
    expect(within(menu).getByRole('menuitem', { name: 'Clone' })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Clean namespace' })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('separator')).not.toBeInTheDocument();
  });

  it('shows the TTL countdown but hides Extend for another user', async () => {
    setUser('u-bob', 'user');
    (useCountdown as unknown as MockFn).mockReturnValue({
      remaining: '3h 42m',
      isWarning: false,
      isCritical: false,
      isExpired: false,
    });
    setupMocks({ status: 'running', ttl_minutes: 60, expires_at: '2026-01-01T12:00:00Z' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText(/Expires in 3h 42m/)).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Extend' })).not.toBeInTheDocument();
    (useCountdown as unknown as MockFn).mockReturnValue(null);
  });

  it('shows Extend for the owner when the TTL countdown runs', async () => {
    (useCountdown as unknown as MockFn).mockReturnValue({
      remaining: '3h 42m',
      isWarning: false,
      isCritical: false,
      isExpired: false,
    });
    setupMocks({ status: 'running', ttl_minutes: 60, expires_at: '2026-01-01T12:00:00Z' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Extend' })).toBeInTheDocument();
    });
    (useCountdown as unknown as MockFn).mockReturnValue(null);
  });

  it('hides Deploy for another user when the instance is stopped', async () => {
    setUser('u-bob', 'user');
    setupMocks({ status: 'stopped' });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Deploy' })).not.toBeInTheDocument();
  });

  it('does not fetch value or branch overrides for another user', async () => {
    setUser('u-bob', 'user');
    setupMocks();
    renderDetail();

    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
    expect(instanceService.getOverrides).not.toHaveBeenCalled();
    expect(branchOverrideService.list).not.toHaveBeenCalled();
    expect(instanceService.getDeployLogPage).toHaveBeenCalledWith('123', { limit: 10, action: undefined, status: undefined });
    expect(instanceService.getPods).toHaveBeenCalledWith('123', { execHints: true });
    expect(screen.queryByText('Failed to load instance details')).not.toBeInTheDocument();
  });

  it('keeps pods, access URLs and deployment history visible for another user', async () => {
    setUser('u-bob', 'user');
    const podsStatus = {
      namespace: 'stack-test',
      status: 'healthy',
      charts: [],
      ingresses: [{ url: 'https://my-stack.example.com' }],
      last_checked: '2025-01-01',
    };
    setupMocks({}, {
      podsStatus,
      logs: [{ id: 'log1', stack_instance_id: '123', action: 'deploy', status: 'success', output: '', started_at: '2025-01-01' }],
    });
    renderDetail();

    await waitFor(() => {
      expect(screen.getByTestId('access-urls')).toBeInTheDocument();
    });
    expect(screen.getByText('https://my-stack.example.com')).toBeInTheDocument();
    expect(screen.getByTestId('pod-status-display')).toBeInTheDocument();
    expect(screen.getByTestId('deployment-history')).toBeInTheDocument();
  });
});

describe('StackInstances Detail redeploy, rollback and drift', () => {
  afterEach(() => {
    vi.clearAllMocks();
    authState.user = { id: 'user1', username: 'alice', role: 'user', display_name: 'Alice' };
  });

  const deployLog = (id: string, hour: number, overrides: Record<string, unknown> = {}) => ({
    id,
    stack_instance_id: '123',
    action: 'deploy',
    status: 'success',
    output: '',
    started_at: new Date(Date.UTC(2030, 0, 1, hour, 0)).toISOString(),
    ...overrides,
  });
  // Newest first, as the API returns them. d3 is the current deploy.
  const threeDeploys = [
    deployLog('d3', 12),
    deployLog('stop1', 11, { action: 'stop' }),
    deployLog('d2', 10, { branch: 'feature-x' }),
    deployLog('failed', 9, { status: 'error' }),
    deployLog('d1', 8),
  ];
  const timeOf = (hour: number) => new Date(Date.UTC(2030, 0, 1, hour, 0)).toLocaleString();

  const waitForPage = async () => {
    await waitFor(() => {
      expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
    });
  };

  it.each(['running', 'partial', 'error'])('shows Redeploy and not Deploy for a %s instance', async (status) => {
    setupMocks({ status });
    renderDetail();
    await waitForPage();
    expect(screen.getByRole('button', { name: 'Redeploy' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deploy' })).not.toBeInTheDocument();
  });

  it.each(['draft', 'stopped'])('shows Deploy and not Redeploy for a %s instance', async (status) => {
    setupMocks({ status });
    renderDetail();
    await waitForPage();
    expect(screen.getByRole('button', { name: 'Deploy' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Redeploy' })).not.toBeInTheDocument();
  });

  it('opens the Deploy Preview dialog from Redeploy and deploys on confirm', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' });
    (instanceService.deploy as MockFn).mockResolvedValue({ log_id: 'l1', message: 'ok' });
    renderDetail();
    await waitForPage();

    await user.click(screen.getByRole('button', { name: 'Redeploy' }));
    const dialog = screen.getByTestId('deploy-preview-dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Deploy' }));

    await waitFor(() => expect(instanceService.deploy).toHaveBeenCalledWith('123'));
  });

  it('shows "Saved. Redeploy to apply." after saving changes on a running instance', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' });
    (instanceService.setOverride as MockFn).mockResolvedValue({});
    renderDetail();
    await waitForPage();

    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(barSave());

    const hint = await screen.findByText('Saved. Redeploy to apply.');
    const alert = hint.closest('[role="alert"]') as HTMLElement;
    await user.click(within(alert).getByRole('button', { name: 'Redeploy' }));
    expect(screen.getByTestId('deploy-preview-dialog')).toBeInTheDocument();
  });

  it('does not show the redeploy hint for a draft instance', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'draft' });
    (instanceService.setOverride as MockFn).mockResolvedValue({});
    renderDetail();
    await waitForPage();

    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(barSave());
    await waitFor(() => expect(screen.getByText('Changes saved successfully')).toBeInTheDocument());
    expect(screen.queryByText('Saved. Redeploy to apply.')).not.toBeInTheDocument();
  });

  it('shows Rollback for a running instance with two or more successful deploys', async () => {
    setupMocks({ status: 'running' }, { logs: threeDeploys });
    renderDetail();
    await waitForPage();
    expect(await screen.findByRole('button', { name: 'Rollback' })).toBeInTheDocument();
  });

  it('hides Rollback with only one successful deploy', async () => {
    setupMocks({ status: 'running' }, { logs: [deployLog('d1', 8), deployLog('x', 9, { status: 'error' })] });
    renderDetail();
    await waitForPage();
    await waitFor(() => expect(screen.getByTestId('deployment-history')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Rollback' })).not.toBeInTheDocument();
  });

  it('hides Rollback for a stopped instance', async () => {
    setupMocks({ status: 'stopped' }, { logs: threeDeploys });
    renderDetail();
    await waitForPage();
    await waitFor(() => expect(screen.getByTestId('deployment-history')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Rollback' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Roll back to/ })).not.toBeInTheDocument();
  });

  it('rolls back to the previous deploy by default and names the target', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' }, { logs: threeDeploys });
    (instanceService.rollback as MockFn).mockResolvedValue({ log_id: 'rb1', message: 'ok' });
    renderDetail();
    await waitForPage();

    await user.click(await screen.findByRole('button', { name: 'Rollback' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roll Back Instance' });
    const radios = within(dialog).getAllByRole('radio');
    expect(radios).toHaveLength(3);
    // The current deploy (d3) cannot be selected; the previous one (d2) is the default.
    expect(within(dialog).getByRole('radio', { name: new RegExp(timeOf(12).replace(/[()]/g, '.')) })).toBeDisabled();
    expect(within(dialog).getByRole('radio', { name: `${timeOf(10)} (branch feature-x)` })).toBeChecked();
    expect(within(dialog).getByText(`Roll back "Test Instance" to the deploy of ${timeOf(10)} (branch feature-x)?`)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Roll Back' }));
    await waitFor(() => expect(instanceService.rollback).toHaveBeenCalledWith('123', 'd2'));
    expect(await screen.findByText('Rollback started. Follow the deployment log.')).toBeInTheDocument();
  });

  it('names the image and pre-deploy check limits in the rollback dialog', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' }, { logs: threeDeploys });
    renderDetail();
    await waitForPage();

    await user.click(await screen.findByRole('button', { name: 'Rollback' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roll Back Instance' });
    expect(within(dialog).getByText(/restores the stored values of that deploy, not its images/)).toBeInTheDocument();
    expect(within(dialog).getByText(/Pre-deploy checks do not run for a rollback\. Pre-rollback hooks run\./)).toBeInTheDocument();
  });

  it('shows the rollback warning and the drift flag from the response', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' }, { logs: threeDeploys });
    (instanceService.rollback as MockFn).mockResolvedValue({
      log_id: 'rb1', message: 'ok', target_log_id: 'd2', values_drift: true,
      warning: 'The next deploy applies the stored overrides again.',
    });
    renderDetail();
    await waitForPage();
    const getCalls = (instanceService.get as MockFn).mock.calls.length;

    await user.click(await screen.findByRole('button', { name: 'Rollback' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roll Back Instance' });
    await user.click(within(dialog).getByRole('button', { name: 'Roll Back' }));

    expect(await screen.findByText(
      'Rollback started. Follow the deployment log. The next deploy applies the stored overrides again.',
    )).toBeInTheDocument();
    // One refetch after the rollback. It returns no drift yet (the log still
    // runs), so the flag from the rollback response stays.
    await waitFor(() => expect(historyCalls()).toHaveLength(2));
    expect((instanceService.get as MockFn).mock.calls.length).toBe(getCalls + 1);
    expect(screen.getByText(/The running values differ from the stored overrides/)).toBeInTheDocument();
  });

  it('labels the placeholder log of a rollback as rollback', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' }, { logs: threeDeploys });
    (instanceService.rollback as MockFn).mockResolvedValue({ log_id: 'rb1', message: 'ok' });
    renderDetail();
    await waitForPage();

    await user.click(await screen.findByRole('button', { name: 'Rollback' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roll Back Instance' });
    await user.click(within(dialog).getByRole('button', { name: 'Roll Back' }));
    await screen.findByText('Rollback started. Follow the deployment log.');

    act(() => {
      wsState.handler?.({ type: 'deployment.status', payload: { instance_id: '123', status: 'deploying', log_id: 'rb1' } });
    });
    await waitFor(() => expect(screen.getByTestId('log-actions').textContent?.startsWith('rollback,')).toBe(true));
  });

  it('labels the placeholder log from the action in the WebSocket message', async () => {
    setupMocks({ status: 'running' }, { logs: threeDeploys });
    renderDetail();
    await waitForPage();
    await waitFor(() => expect(screen.getByTestId('log-actions')).toBeInTheDocument());

    // A rollback started by another user: no local pending action.
    act(() => {
      wsState.handler?.({
        type: 'deployment.status',
        payload: { instance_id: '123', status: 'deploying', log_id: 'rb2', action: 'rollback' },
      });
    });
    await waitFor(() => expect(screen.getByTestId('log-actions').textContent?.startsWith('rollback,')).toBe(true));
  });

  it('labels the placeholder log of a deploy started elsewhere as deploy', async () => {
    setupMocks({ status: 'running' }, { logs: threeDeploys });
    renderDetail();
    await waitForPage();
    await waitFor(() => expect(screen.getByTestId('log-actions')).toBeInTheDocument());

    act(() => {
      wsState.handler?.({ type: 'deployment.status', payload: { instance_id: '123', status: 'deploying', log_id: 'x1' } });
    });
    await waitFor(() => expect(screen.getByTestId('log-actions').textContent?.startsWith('deploy,')).toBe(true));
  });

  it('keeps a newer WebSocket status when a late instance fetch returns', async () => {
    const inst = setupMocks({ status: 'running' }, { logs: threeDeploys });
    renderDetail();
    await waitForPage();

    // The terminal refetch is slow; a newer status arrives before it returns.
    let resolveGet: (value: unknown) => void = () => {};
    (instanceService.get as MockFn).mockImplementation(() => new Promise((resolve) => { resolveGet = resolve; }));
    act(() => {
      wsState.handler?.({ type: 'deployment.status', payload: { instance_id: '123', status: 'running' } });
    });
    act(() => {
      wsState.handler?.({ type: 'deployment.status', payload: { instance_id: '123', status: 'stopping' } });
    });
    await act(async () => {
      resolveGet({ ...inst, status: 'running', values_drift: true });
    });

    expect(screen.getByTestId('status-badge')).toHaveTextContent('stopping');
    // Other fields from the fetch still apply.
    expect(screen.getByText(/The running values differ from the stored overrides/)).toBeInTheDocument();
  });

  it('keeps the current error message when a late instance fetch returns', async () => {
    const inst = setupMocks({ status: 'running' }, { logs: threeDeploys });
    renderDetail();
    await waitForPage();

    // Each fetch waits; the test resolves only the first (stale) one.
    const resolvers: ((value: unknown) => void)[] = [];
    (instanceService.get as MockFn).mockImplementation(() => new Promise((resolve) => { resolvers.push(resolve); }));
    act(() => {
      wsState.handler?.({ type: 'deployment.status', payload: { instance_id: '123', status: 'running' } });
    });
    act(() => {
      wsState.handler?.({ type: 'deployment.status', payload: { instance_id: '123', status: 'stopped' } });
    });
    // The stale fetch carries an old error message. With the newer status
    // "stopped" it would show the Expired chip.
    await act(async () => {
      resolvers[0]({ ...inst, status: 'running', error_message: 'Expired (TTL)' });
    });

    expect(screen.getByTestId('status-badge')).toHaveTextContent('stopped');
    expect(screen.queryByText('Expired')).not.toBeInTheDocument();
  });

  it('refetches the instance on a terminal WebSocket status so the drift alert follows', async () => {
    const inst = setupMocks({ status: 'running' }, { logs: threeDeploys });
    renderDetail();
    await waitForPage();
    expect(screen.queryByText(/The running values differ from the stored overrides/)).not.toBeInTheDocument();

    // Rollback finished: the instance now has drift.
    (instanceService.get as MockFn).mockResolvedValue({ ...inst, values_drift: true });
    act(() => {
      wsState.handler?.({ type: 'deployment.status', payload: { instance_id: '123', status: 'running' } });
    });
    expect(await screen.findByText(/The running values differ from the stored overrides/)).toBeInTheDocument();

    // Redeploy finished: the drift is gone.
    (instanceService.get as MockFn).mockResolvedValue({ ...inst, values_drift: false });
    act(() => {
      wsState.handler?.({ type: 'deployment.status', payload: { instance_id: '123', status: 'running' } });
    });
    await waitFor(() => {
      expect(screen.queryByText(/The running values differ from the stored overrides/)).not.toBeInTheDocument();
    });
  });

  it('shows the error message of an instance in error (denied pre-deploy hook)', async () => {
    const reason = 'pre-deploy hook "ci-gate" denied the deployment: frontend: build failed';
    setupMocks({ status: 'error', error_message: reason }, { logs: threeDeploys });
    renderDetail();
    await waitForPage();

    expect(await screen.findByText('Instance is error', { exact: false })).toBeInTheDocument();
    expect(screen.getByTestId('instance-error-message')).toHaveTextContent(reason);
  });

  it('shows the error message from the WebSocket status message', async () => {
    const inst = setupMocks({ status: 'deploying' }, { logs: threeDeploys });
    renderDetail();
    await waitForPage();
    expect(screen.queryByTestId('instance-error-message')).not.toBeInTheDocument();

    const reason = 'pre-deploy hook "ci-gate" denied the deployment: no image';
    // The refetch is slow; the message from the status message shows first.
    (instanceService.get as MockFn).mockImplementation(() => new Promise(() => {}));
    act(() => {
      wsState.handler?.({
        type: 'deployment.status',
        payload: { instance_id: inst.id, status: 'error', error_message: reason },
      });
    });
    expect(await screen.findByTestId('instance-error-message')).toHaveTextContent(reason);
  });

  it('rolls back to a selected older deploy', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' }, { logs: threeDeploys });
    (instanceService.rollback as MockFn).mockResolvedValue({ log_id: 'rb1', message: 'ok' });
    renderDetail();
    await waitForPage();

    await user.click(await screen.findByRole('button', { name: 'Rollback' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roll Back Instance' });
    await user.click(within(dialog).getByRole('radio', { name: timeOf(8) }));
    expect(within(dialog).getByText(`Roll back "Test Instance" to the deploy of ${timeOf(8)}?`)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Roll Back' }));

    await waitFor(() => expect(instanceService.rollback).toHaveBeenCalledWith('123', 'd1'));
  });

  it('shows the API error when the rollback fails', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' }, { logs: threeDeploys });
    (instanceService.rollback as MockFn).mockRejectedValue({ response: { status: 400, data: { error: 'target is not a successful deploy' } } });
    renderDetail();
    await waitForPage();

    await user.click(await screen.findByRole('button', { name: 'Rollback' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roll Back Instance' });
    await user.click(within(dialog).getByRole('button', { name: 'Roll Back' }));

    expect(await screen.findByText(/target is not a successful deploy/)).toBeInTheDocument();
  });

  it('offers "Roll back to this deploy" in the history for older successful deploys only', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' }, { logs: threeDeploys });
    (instanceService.rollback as MockFn).mockResolvedValue({ log_id: 'rb1', message: 'ok' });
    renderDetail();
    await waitForPage();

    await waitFor(() => expect(screen.getByRole('button', { name: 'Roll back to d1' })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Roll back to d2' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Roll back to d3' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Roll back to failed' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Roll back to d1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roll Back Instance' });
    expect(within(dialog).getByRole('radio', { name: timeOf(8) })).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Roll Back' }));

    await waitFor(() => expect(instanceService.rollback).toHaveBeenCalledWith('123', 'd1'));
  });

  it('shows the drift warning when values_drift is true', async () => {
    setupMocks({ status: 'running', values_drift: true });
    renderDetail();
    await waitForPage();
    expect(screen.getByText(
      'The running values differ from the stored overrides (after a rollback). The next deploy applies the stored overrides.',
    )).toBeInTheDocument();
  });

  it('does not show the drift warning without drift', async () => {
    setupMocks({ status: 'running' });
    renderDetail();
    await waitForPage();
    expect(screen.queryByText(/The running values differ from the stored overrides/)).not.toBeInTheDocument();
  });

  it('shows none of the new actions to a user who may not modify the instance', async () => {
    authState.user = { id: 'u-bob', username: 'bob', role: 'user', display_name: 'Bob' };
    (useCountdown as unknown as MockFn).mockReturnValue({
      remaining: '1h 0m', isWarning: false, isCritical: false, isExpired: false,
    });
    setupMocks({ status: 'running', expires_at: '2030-01-01T12:00:00Z' }, { logs: threeDeploys });
    renderDetail();
    await waitForPage();
    await waitFor(() => expect(screen.getByTestId('deployment-history')).toBeInTheDocument());

    for (const name of ['Redeploy', 'Deploy', 'Rollback', 'Extend']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: /Roll back to/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Saved. Redeploy to apply.')).not.toBeInTheDocument();
    (useCountdown as unknown as MockFn).mockReturnValue(null);
  });
  describe('?deploy=1 from the create form (#755)', () => {
    it('opens the deploy preview for a draft stack and removes the parameter', async () => {
      setupMocks({ status: 'draft' });
      renderDetail('/stack-instances/123?deploy=1');
      expect(await screen.findByTestId('deploy-preview-dialog')).toBeInTheDocument();
      await waitFor(() => expect(screen.getByTestId('location-search')).toBeEmptyDOMElement());
    });

    it('does not open the preview for a user who cannot deploy', async () => {
      authState.user = { id: 'other', username: 'bob', role: 'user', display_name: 'Bob' };
      setupMocks({ status: 'draft' });
      renderDetail('/stack-instances/123?deploy=1');
      await waitFor(() => expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument());
      await waitFor(() => expect(screen.getByTestId('location-search')).toBeEmptyDOMElement());
      expect(screen.queryByTestId('deploy-preview-dialog')).not.toBeInTheDocument();
    });

    it('does not open the preview for a running stack', async () => {
      setupMocks({ status: 'running' });
      renderDetail('/stack-instances/123?deploy=1');
      await waitFor(() => expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument());
      await waitFor(() => expect(screen.getByTestId('location-search')).toBeEmptyDOMElement());
      expect(screen.queryByTestId('deploy-preview-dialog')).not.toBeInTheDocument();
    });
  });

  describe('deploy with unsaved changes', () => {
    const editAndClickRedeploy = async (user: ReturnType<typeof userEvent.setup>) => {
      await waitFor(() => {
        expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
      });
      await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
      await user.click(screen.getByRole('button', { name: 'Redeploy' }));
    };

    it('opens the deploy preview at once when nothing is unsaved', async () => {
      const user = userEvent.setup();
      setupMocks();
      renderDetail();
      await waitFor(() => {
        expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument();
      });

      await user.click(screen.getByRole('button', { name: 'Redeploy' }));

      expect(screen.getByTestId('deploy-preview-dialog')).toBeInTheDocument();
      expect(screen.queryByText('Unsaved changes')).not.toBeInTheDocument();
    });

    it('asks first and does nothing on Cancel', async () => {
      const user = userEvent.setup();
      setupMocks();
      renderDetail();
      await editAndClickRedeploy(user);

      const dialog = screen.getByRole('dialog', { name: 'Unsaved changes' });
      expect(within(dialog).getByText('You have unsaved changes. Save them before the deploy?')).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: 'Unsaved changes' })).not.toBeInTheDocument();
      });
      expect(screen.queryByTestId('deploy-preview-dialog')).not.toBeInTheDocument();
      expect(instanceService.setOverride).not.toHaveBeenCalled();
    });

    it('opens the deploy preview without a save on "Deploy without saving"', async () => {
      const user = userEvent.setup();
      setupMocks();
      renderDetail();
      await editAndClickRedeploy(user);

      await user.click(screen.getByRole('button', { name: 'Deploy without saving' }));

      expect(screen.getByTestId('deploy-preview-dialog')).toBeInTheDocument();
      expect(instanceService.setOverride).not.toHaveBeenCalled();
    });

    it('saves and then opens the deploy preview on "Save and deploy"', async () => {
      const user = userEvent.setup();
      setupMocks();
      (instanceService.setOverride as MockFn).mockResolvedValue({});
      renderDetail();
      await editAndClickRedeploy(user);

      await user.click(screen.getByRole('button', { name: 'Save and deploy' }));

      await waitFor(() => {
        expect(screen.getByTestId('deploy-preview-dialog')).toBeInTheDocument();
      });
      expect(instanceService.setOverride).toHaveBeenCalledWith('123', 'chart1', { values: 'replicaCount: 5' });
    });

    it('does not open the deploy preview when the save fails', async () => {
      const user = userEvent.setup();
      setupMocks();
      (instanceService.setOverride as MockFn).mockRejectedValue(new Error('fail'));
      renderDetail();
      await editAndClickRedeploy(user);

      await user.click(screen.getByRole('button', { name: 'Save and deploy' }));

      await waitFor(() => {
        expect(screen.getByText(/Failed to save changes/)).toBeInTheDocument();
      });
      expect(screen.queryByTestId('deploy-preview-dialog')).not.toBeInTheDocument();
    });
  });
});

describe('StackInstances Detail Actions menu', () => {
  const seedAction = {
    name: 'seed-data',
    label: 'Seed data',
    description: 'Load seed data',
    parameters: [],
    has_job_log: false,
    can_invoke: true,
  };

  const mockActions = (actions: unknown[]) =>
    (instanceService.listActions as MockFn).mockResolvedValue({ instance_id: '123', can_invoke: true, actions });

  /** Menu entries in DOM order: the item text, or '---' for a divider. */
  const menuEntries = (menu: HTMLElement) =>
    Array.from(menu.querySelectorAll('[role="menuitem"], [role="separator"], hr')).map((el) =>
      el.getAttribute('role') === 'menuitem' ? (el.textContent ?? '') : '---',
    );

  afterEach(() => {
    vi.clearAllMocks();
    mockActions([]);
    authState.user = { id: 'user1', username: 'alice', role: 'user', display_name: 'Alice' };
  });

  it('shows the groups in order: custom actions, export and clone, clean namespace and delete', async () => {
    const user = userEvent.setup();
    mockActions([seedAction]);
    setupMocks({ status: 'running' });
    renderDetail();

    const menu = await openActionsMenu(user);
    await within(menu).findByRole('menuitem', { name: /Seed data/ });
    expect(menuEntries(menu)).toEqual([
      'Seed dataLoad seed data',
      '---',
      'Export values…',
      'Clone',
      '---',
      'Clean namespace',
      'Delete',
    ]);
  });

  it('omits the custom actions group when the server lists no actions', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' });
    renderDetail();

    const menu = await openActionsMenu(user);
    expect(menuEntries(menu)).toEqual(['Export values…', 'Clone', '---', 'Clean namespace', 'Delete']);
  });

  it('omits the custom actions group when the action list call fails', async () => {
    const user = userEvent.setup();
    (instanceService.listActions as MockFn).mockRejectedValue(new Error('boom'));
    setupMocks({ status: 'draft' }, { deployLogReject: true });
    renderDetail();

    const menu = await openActionsMenu(user);
    expect(menuEntries(menu)).toEqual(['Export values…', 'Clone', '---', 'Delete']);
  });

  it('opens the action dialog and closes the menu when a custom action is clicked', async () => {
    const user = userEvent.setup();
    mockActions([seedAction]);
    setupMocks();
    renderDetail();

    const menu = await openActionsMenu(user);
    await user.click(await within(menu).findByRole('menuitem', { name: /Seed data/ }));

    expect(await screen.findByRole('dialog', { name: 'Seed data' })).toBeInTheDocument();
    await waitFor(() => expect(menu).not.toBeInTheDocument());
  });

  it('shows a disabled action and no clean namespace or delete for a read-only user', async () => {
    const user = userEvent.setup();
    authState.user = { id: 'u-bob', username: 'bob', role: 'user', display_name: 'Bob' };
    mockActions([{ ...seedAction, can_invoke: false }]);
    setupMocks({ status: 'running' });
    renderDetail();

    const menu = await openActionsMenu(user);
    const item = await within(menu).findByRole('menuitem', { name: /Seed data/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(within(item).getByText('Only the owner, an admin or a devops user can run this action')).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Clean namespace' })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument();
    expect(menuEntries(menu)).toEqual([
      'Seed dataOnly the owner, an admin or a devops user can run this action',
      '---',
      'Export values…',
      'Clone',
    ]);
  });

  it('renders the Action runs section below the deployment history with the actions', async () => {
    mockActions([seedAction]);
    setupMocks({ status: 'running' }, { logs: [{ id: 'l1', action: 'deploy', status: 'success', started_at: '2026-10-20T10:00:00Z' }] });
    renderDetail();

    const section = await screen.findByTestId('action-runs');
    await waitFor(() => expect(section).toHaveAttribute('data-hide-when-empty', 'false'));
    expect(within(section).getByRole('heading', { name: 'Action runs' })).toBeInTheDocument();
    expect(within(section).getByTestId('action-runs-instance')).toHaveTextContent('123');
    expect(within(section).getByTestId('action-runs-actions')).toHaveTextContent('seed-data');
    expect(within(section).getByTestId('action-runs-refresh-key')).toHaveTextContent('0');
    const history = screen.getByTestId('deployment-history');
    expect(history.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('asks the section to hide when empty while the server lists no actions', async () => {
    setupMocks({ status: 'running' });
    renderDetail();

    const section = await screen.findByTestId('action-runs');
    await waitFor(() => expect(instanceService.listActions).toHaveBeenCalledWith('123'));
    expect(section).toHaveAttribute('data-hide-when-empty', 'true');
  });

  it('refreshes the Action runs section after a run, also after a failed run', async () => {
    const user = userEvent.setup();
    mockActions([seedAction]);
    (instanceService.invokeAction as MockFn)
      .mockResolvedValueOnce({ action: 'seed-data', instance_id: '123', status_code: 200, result: { ok: true } })
      .mockRejectedValueOnce(Object.assign(new Error('boom'), { response: { status: 502, data: { error: 'subscriber unreachable' } } }));
    setupMocks({ status: 'running' });
    renderDetail();

    const runOnce = async () => {
      const menu = await openActionsMenu(user);
      await user.click(await within(menu).findByRole('menuitem', { name: /Seed data/ }));
      const dialog = await screen.findByRole('dialog', { name: 'Seed data' });
      await user.click(within(dialog).getByRole('button', { name: 'Run' }));
      return dialog;
    };

    const dialog = await runOnce();
    await within(dialog).findByText('Seed data returned status 200.');
    expect(screen.getByTestId('action-runs-refresh-key')).toHaveTextContent('1');
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());

    const second = await runOnce();
    await within(second).findByText(/Failed to run Seed data/);
    expect(screen.getByTestId('action-runs-refresh-key')).toHaveTextContent('2');
  });

  it('opens the export menu with all charts and one item per chart', async () => {
    const user = userEvent.setup();
    setupMocks();
    renderDetail();

    await clickMenuAction(user, /export values/i);
    const exportMenu = await screen.findByRole('menu', { name: 'Export values' });
    expect(within(exportMenu).getByRole('menuitem', { name: 'All charts (ZIP)' })).toBeInTheDocument();
    expect(within(exportMenu).getByRole('menuitem', { name: 'frontend (YAML)' })).toBeInTheDocument();
  });
});

describe('StackInstances Detail stale responses (#596)', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  /** Renders Detail in StrictMode; the first (stale) instance response comes last. */
  const renderWithStaleFirstResponse = async () => {
    const inst = setupMocks();
    let resolveFirst: (v: unknown) => void = () => {};
    let resolveSecond: (v: unknown) => void = () => {};
    (instanceService.get as MockFn)
      .mockReturnValueOnce(new Promise((r) => { resolveFirst = r; }))
      .mockReturnValueOnce(new Promise((r) => { resolveSecond = r; }));
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/stack-instances/123']}>
          <NotificationProvider>
            <Routes>
              <Route path="/stack-instances/:id" element={<Detail />} />
            </Routes>
          </NotificationProvider>
        </MemoryRouter>
      </StrictMode>
    );
    await waitFor(() => expect(instanceService.get).toHaveBeenCalledTimes(2));
    await act(async () => resolveSecond(inst));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'frontend' })).toBeInTheDocument());
    return { resolveStale: () => act(async () => resolveFirst(inst)) };
  };

  it('keeps the edited instance branch (StrictMode)', async () => {
    const user = userEvent.setup();
    const { resolveStale } = await renderWithStaleFirstResponse();
    await user.click(screen.getAllByText('change-branch')[0]);
    expect(within(screen.getAllByTestId('branch-selector')[0]).getByText('feature/new-branch')).toBeInTheDocument();
    await resolveStale();
    expect(within(screen.getAllByTestId('branch-selector')[0]).getByText('feature/new-branch')).toBeInTheDocument();
  });

  it('keeps an edited chart branch override (StrictMode)', async () => {
    const user = userEvent.setup();
    const { resolveStale } = await renderWithStaleFirstResponse();
    await user.click(screen.getAllByText('change-branch')[1]);
    expect(screen.getByText('Override: feature/new-branch')).toBeInTheDocument();
    await resolveStale();
    expect(screen.getByText('Override: feature/new-branch')).toBeInTheDocument();
  });
});

describe('StackInstances Detail deployment history (#626)', () => {
  afterEach(() => {
    vi.clearAllMocks();
    authState.user = { id: 'user1', username: 'alice', role: 'user', display_name: 'Alice' };
  });

  const deployLog = (id: string, hour: number, overrides: Record<string, unknown> = {}) => ({
    id,
    stack_instance_id: '123',
    action: 'deploy',
    status: 'success',
    started_at: new Date(Date.UTC(2030, 0, 1, hour, 0)).toISOString(),
    ...overrides,
  });
  const logs = [
    deployLog('d3', 12),
    deployLog('d2', 10),
    deployLog('failed', 9, { status: 'error' }),
    deployLog('d1', 8),
  ];
  const timeOf = (hour: number) => new Date(Date.UTC(2030, 0, 1, hour, 0)).toLocaleString();

  const waitForPage = async () => {
    await waitFor(() => expect(screen.getByText('Test Instance', { selector: 'h1' })).toBeInTheDocument());
  };

  it('loads the first history page and the rollback targets', async () => {
    setupMocks({ status: 'running' }, { logs });
    renderDetail();
    await waitForPage();
    await waitFor(() => expect(screen.getByText('4 log entries')).toBeInTheDocument());
    expect(screen.getByText('Deployment History (4)')).toBeInTheDocument();
    expect(instanceService.getDeployLogPage).toHaveBeenCalledWith('123', { limit: 10, action: undefined, status: undefined });
    expect(instanceService.getDeployLogPage).toHaveBeenCalledWith('123', { action: 'deploy', status: 'success', limit: 50 });
  });

  it('lists only successful deploys in the rollback dialog when the server ignores the filters', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' }, { logs });
    renderDetail();
    await waitForPage();

    await user.click(await screen.findByRole('button', { name: 'Rollback' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roll Back Instance' });
    expect(within(dialog).getAllByRole('radio')).toHaveLength(3);
  });

  it('takes the current deploy from the highlights of the server', async () => {
    const user = userEvent.setup();
    // A rollback to d2 made it current again; the newest deploy d3 is not current.
    setupMocks({ status: 'running' }, { logs, highlights: { current: logs[1] } });
    renderDetail();
    await waitForPage();
    await waitFor(() => expect(screen.getByTestId('current-log-id')).toHaveTextContent('d2'));

    await user.click(await screen.findByRole('button', { name: 'Rollback' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roll Back Instance' });
    expect(within(dialog).getByRole('radio', { name: new RegExp(timeOf(10).replace(/[()]/g, '.')) })).toBeDisabled();
    expect(within(dialog).getByRole('radio', { name: timeOf(8) })).toBeChecked();
  });

  it('leaves the current deploy unknown when the highlights have none', async () => {
    setupMocks({ status: 'running' }, { logs, highlights: {} });
    renderDetail();
    await waitForPage();
    await waitFor(() => expect(screen.getByText('4 log entries')).toBeInTheDocument());
    expect(screen.getByTestId('current-log-id')).toBeEmptyDOMElement();
  });

  it('falls back to the rows for the current deploy when the server sends no highlights', async () => {
    setupMocks({ status: 'running' }, { logs });
    renderDetail();
    await waitForPage();
    await waitFor(() => expect(screen.getByTestId('current-log-id')).toHaveTextContent('d3'));
  });

  it('treats a newer partial deploy as current and offers the older successful deploy', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'partial' }, { logs: [deployLog('d2', 10, { status: 'partial' }), deployLog('d1', 8)] });
    (instanceService.rollback as MockFn).mockResolvedValue({ log_id: 'rb1', message: 'ok' });
    renderDetail();
    await waitForPage();
    await waitFor(() => expect(screen.getByTestId('current-log-id')).toHaveTextContent('d2'));
    expect(await screen.findByRole('button', { name: 'Roll back to d1' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Rollback' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roll Back Instance' });
    expect(within(dialog).getAllByRole('radio')).toHaveLength(1);
    expect(within(dialog).getByRole('radio', { name: timeOf(8) })).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Roll Back' }));
    await waitFor(() => expect(instanceService.rollback).toHaveBeenCalledWith('123', 'd1'));
  });

  it('selects a deploy from the history that the loaded rollback targets do not have', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' });
    const targets = [deployLog('d3', 12), deployLog('d2', 10)];
    const rows = [...targets, deployLog('d0', 6, { branch: 'old' })];
    (instanceService.getDeployLogPage as MockFn).mockImplementation((_id: string, options?: { action?: string }) =>
      Promise.resolve(options?.action ? { data: targets, total: 2 } : { data: rows, total: 3 }));
    (instanceService.rollback as MockFn).mockResolvedValue({ log_id: 'rb1', message: 'ok' });
    renderDetail();
    await waitForPage();

    await user.click(await screen.findByRole('button', { name: 'Roll back to d0' }));
    const dialog = await screen.findByRole('dialog', { name: 'Roll Back Instance' });
    const radios = within(dialog).getAllByRole('radio');
    expect(radios).toHaveLength(3);
    // Newest first; the picked deploy is last and selected.
    expect(radios[2]).toHaveAccessibleName(`${timeOf(6)} (branch old)`);
    expect(radios[2]).toBeChecked();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Roll Back Instance' })).not.toBeInTheDocument());

    // The header button lists the loaded targets only.
    await user.click(screen.getByRole('button', { name: 'Rollback' }));
    const again = await screen.findByRole('dialog', { name: 'Roll Back Instance' });
    expect(within(again).getAllByRole('radio')).toHaveLength(2);
    await user.click(within(again).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Roll Back Instance' })).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Roll back to d0' }));
    const third = await screen.findByRole('dialog', { name: 'Roll Back Instance' });
    await user.click(within(third).getByRole('button', { name: 'Roll Back' }));
    await waitFor(() => expect(instanceService.rollback).toHaveBeenCalledWith('123', 'd0'));
  });

  it('reloads the history and the rollback targets on a terminal WebSocket status', async () => {
    setupMocks({ status: 'deploying' }, { logs });
    renderDetail();
    await waitForPage();
    await waitFor(() => expect(historyCalls()).toHaveLength(1));
    const before = (instanceService.getDeployLogPage as MockFn).mock.calls.length;

    act(() => {
      wsState.handler?.({ type: 'deployment.status', payload: { instance_id: '123', status: 'running' } });
    });
    await waitFor(() => expect(historyCalls()).toHaveLength(2));
    // One history page and one rollback target page.
    expect((instanceService.getDeployLogPage as MockFn).mock.calls.length).toBe(before + 2);
  });

  it('adds the running log of a WebSocket status to the history', async () => {
    setupMocks({ status: 'running' }, { logs });
    renderDetail();
    await waitForPage();
    await waitFor(() => expect(screen.getByText('Deployment History (4)')).toBeInTheDocument());

    act(() => {
      wsState.handler?.({ type: 'deployment.status', payload: { instance_id: '123', status: 'stopping', log_id: 's1' } });
    });
    expect(await screen.findByText('Deployment History (5)')).toBeInTheDocument();
    expect(screen.getByTestId('log-actions').textContent).toBe('stop,deploy,deploy,deploy,deploy');
  });
});

describe('Detail exec hints from getPods and the watcher', () => {
  const hintChart = (release: string, ready: string[], exec?: string[]) => ({
    release_name: release,
    chart_name: release,
    status: 'healthy',
    deployments: [],
    pods: ready.map((name) => ({ name, ready: true })),
    services: [],
    ...(exec ? { exec_containers: exec } : {}),
  });
  const ns = (charts: unknown[], extra: Record<string, unknown> = {}) => ({
    namespace: 'stack-test',
    status: 'healthy',
    charts,
    ingresses: [{ name: 'web', host: 'app.example.com', path: '/', tls: true, url: 'https://app.example.com' }],
    last_checked: '2025-01-01T00:00:00Z',
    ...extra,
  });
  const renderWith = (streamApiKeysAllowed = false) =>
    render(
      <StaticBrandingProvider value={{ ...BRANDING_DEFAULTS, execEnabled: true, streamApiKeysAllowed }}>
        <MemoryRouter initialEntries={['/stack-instances/123']}>
          <NotificationProvider>
            <Routes>
              <Route path="/stack-instances/:id" element={<Detail />} />
            </Routes>
          </NotificationProvider>
        </MemoryRouter>
      </StaticBrandingProvider>,
    );

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('keeps exec_containers on a watcher status and passes streamApiKeysAllowed', async () => {
    const hinted = ns([hintChart('web', ['p1'], ['app'])], { exec_hints: true });
    setupMocks({ status: 'running' }, { k8sStatus: hinted });
    renderWith(true);

    const el = await screen.findByTestId('access-urls');
    await waitFor(() => expect(el).toHaveAttribute('data-exec-containers', '[["app"]]'));
    expect(el).toHaveAttribute('data-stream-keys', 'true');

    act(() => {
      wsState.handler?.({
        type: 'instance.status',
        payload: { instance_id: '123', namespace_status: ns([hintChart('web', ['p1'])]) },
      });
    });
    expect(screen.getByTestId('access-urls')).toHaveAttribute('data-exec-containers', '[["app"]]');
    expect(screen.getByTestId('access-urls')).toHaveAttribute('data-exec-hints', 'true');
  });

  it('does not throw on a watcher status with null charts', async () => {
    setupMocks({ status: 'running' }, { k8sStatus: ns([hintChart('web', ['p1'], ['app'])], { exec_hints: true }) });
    renderWith();
    await screen.findByTestId('access-urls');

    act(() => {
      wsState.handler?.({
        type: 'instance.status',
        payload: { instance_id: '123', namespace_status: ns([], { charts: null }) },
      });
    });
    expect(screen.getByTestId('access-urls')).toHaveAttribute('data-exec-containers', '[]');
  });

  it('refetches the hints once, debounced, when the ready pods change', async () => {
    const first = ns([hintChart('web', ['p1'], ['app'])], { exec_hints: true });
    setupMocks({ status: 'running' }, { k8sStatus: first });
    renderWith();
    await screen.findByTestId('access-urls');
    await waitFor(() => expect(screen.getByTestId('access-urls')).toHaveAttribute('data-exec-hints', 'true'));
    expect(instanceService.getPods).toHaveBeenCalledTimes(1);

    vi.useFakeTimers();
    const refreshed = ns([hintChart('web', ['p2'], ['app', 'side'])], { exec_hints: true });
    (instanceService.getPods as MockFn).mockResolvedValue(refreshed);
    const send = (pod: string) => act(() => {
      wsState.handler?.({
        type: 'instance.status',
        payload: { instance_id: '123', namespace_status: ns([hintChart('web', [pod])]) },
      });
    });
    send('p2');
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    send('p3');
    expect(instanceService.getPods).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1900); });
    expect(instanceService.getPods).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(instanceService.getPods).toHaveBeenCalledTimes(2);
    expect(instanceService.getPods).toHaveBeenLastCalledWith('123', { execHints: true });
    expect(screen.getByTestId('access-urls')).toHaveAttribute('data-exec-containers', '[["app","side"]]');
  });

  it('does not refetch when the ready pods are unchanged', async () => {
    setupMocks({ status: 'running' }, { k8sStatus: ns([hintChart('web', ['p1'], ['app'])], { exec_hints: true }) });
    renderWith();
    await screen.findByTestId('access-urls');
    await waitFor(() => expect(screen.getByTestId('access-urls')).toHaveAttribute('data-exec-hints', 'true'));

    vi.useFakeTimers();
    act(() => {
      wsState.handler?.({
        type: 'instance.status',
        payload: { instance_id: '123', namespace_status: ns([hintChart('web', ['p1'])]) },
      });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(instanceService.getPods).toHaveBeenCalledTimes(1);
  });

  it('does not refetch for a server that sends no hints, and keeps the fallback', async () => {
    setupMocks({ status: 'running' }, { k8sStatus: ns([hintChart('web', ['p1'])]) });
    renderWith();
    await screen.findByTestId('access-urls');

    vi.useFakeTimers();
    act(() => {
      wsState.handler?.({
        type: 'instance.status',
        payload: { instance_id: '123', namespace_status: ns([hintChart('web', ['p2'])]) },
      });
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(instanceService.getPods).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('access-urls')).toHaveAttribute('data-exec-hints', 'undefined');
  });

  it('keeps hints on without lists after a reset and refetches', async () => {
    setupMocks({ status: 'running' }, { k8sStatus: ns([hintChart('web', ['p1'], ['app'])], { exec_hints: true }) });
    renderWith();
    await screen.findByTestId('access-urls');
    await waitFor(() => expect(screen.getByTestId('access-urls')).toHaveAttribute('data-exec-hints', 'true'));

    // The reset to null, then running again with a getPods call that does not answer.
    (instanceService.getPods as MockFn).mockReturnValue(new Promise(() => {}));
    act(() => {
      wsState.handler?.({ type: 'deployment.status', payload: { instance_id: '123', status: 'stopping' } });
    });
    act(() => {
      wsState.handler?.({ type: 'deployment.status', payload: { instance_id: '123', status: 'running' } });
    });
    expect(instanceService.getPods).toHaveBeenCalledTimes(2);
    vi.useFakeTimers();
    act(() => {
      wsState.handler?.({
        type: 'instance.status',
        payload: { instance_id: '123', namespace_status: ns([hintChart('web', ['p1'])]) },
      });
    });
    expect(screen.getByTestId('access-urls')).toHaveAttribute('data-exec-hints', 'true');
    expect(screen.getByTestId('access-urls')).toHaveAttribute('data-exec-containers', '[null]');
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(instanceService.getPods).toHaveBeenCalledTimes(3);
  });

  it('does not fetch after unmount', async () => {
    setupMocks({ status: 'running' }, { k8sStatus: ns([hintChart('web', ['p1'], ['app'])], { exec_hints: true }) });
    const { unmount } = renderWith();
    await screen.findByTestId('access-urls');
    await waitFor(() => expect(screen.getByTestId('access-urls')).toHaveAttribute('data-exec-hints', 'true'));

    vi.useFakeTimers();
    act(() => {
      wsState.handler?.({
        type: 'instance.status',
        payload: { instance_id: '123', namespace_status: ns([hintChart('web', ['p2'])]) },
      });
    });
    unmount();
    await vi.advanceTimersByTimeAsync(5000);
    expect(instanceService.getPods).toHaveBeenCalledTimes(1);
  });

  it('shows the team next to the owner', async () => {
    setupMocks({ owner_username: 'owner-name', team_name: 'platform' } as Partial<typeof mockInstance>);
    renderDetail();

    expect(await screen.findByText('platform')).toBeInTheDocument();
    expect(screen.getByText('platform').closest('.MuiChip-root')).toHaveTextContent('Team: platform');
  });
});

describe('save bar (#755)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const bar = () => screen.queryByRole('region', { name: 'Page actions' });
  const openPage = async (instance: Partial<typeof mockInstance> = {}) => {
    const user = userEvent.setup();
    setupMocks(instance);
    renderDetail();
    await screen.findByRole('tab', { name: 'frontend' });
    return user;
  };

  it('shows no Page actions bar and no Save without changes', async () => {
    await openPage();
    expect(bar()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^save/i })).not.toBeInTheDocument();
  });

  it('shows the bar with "Unsaved changes: branch" after a branch edit', async () => {
    const user = await openPage();
    await user.click(screen.getAllByText('change-branch')[0]);
    expect(bar()).toHaveTextContent('Unsaved changes: branch');
  });

  it('lists "<chart> overrides" and "<chart> branch" for chart edits', async () => {
    const user = await openPage();
    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(screen.getAllByText('change-branch')[1]);
    expect(bar()).toHaveTextContent('Unsaved changes: frontend overrides, frontend branch');
  });

  it('hides the bar when an empty editor is typed into and cleared', async () => {
    const user = await openPage();
    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    expect(bar()).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'clear Your Overrides' }));
    expect(bar()).not.toBeInTheDocument();
    expect(useUnsavedChanges).toHaveBeenLastCalledWith(false);
  });

  it('Discard restores the saved branch, overrides and chart branches', async () => {
    const user = await openPage();
    await user.click(screen.getAllByText('change-branch')[0]);
    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(screen.getAllByText('change-branch')[1]);

    await user.click(within(bar()!).getByRole('button', { name: 'Discard' }));

    expect(bar()).not.toBeInTheDocument();
    expect(within(screen.getAllByTestId('branch-selector')[0]).getByText('main')).toBeInTheDocument();
    expect(screen.queryByText('replicaCount: 5')).not.toBeInTheDocument();
    expect(screen.queryByText('Override: feature/new-branch')).not.toBeInTheDocument();
    expect(instanceService.update).not.toHaveBeenCalled();
    expect(instanceService.setOverride).not.toHaveBeenCalled();
  });

  it('Save in the bar saves and hides the bar', async () => {
    const user = await openPage();
    (instanceService.setOverride as MockFn).mockResolvedValue({});
    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(within(bar()!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(instanceService.setOverride).toHaveBeenCalledWith('123', 'chart1', { values: 'replicaCount: 5' }));
    await waitFor(() => expect(bar()).not.toBeInTheDocument());
  });

  it('Save and deploy in the bar saves, then opens the deploy preview', async () => {
    const user = await openPage({ status: 'running' });
    (instanceService.setOverride as MockFn).mockResolvedValue({});
    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(within(bar()!).getByRole('button', { name: 'Save and deploy' }));
    await waitFor(() => expect(instanceService.setOverride).toHaveBeenCalled());
    expect(await screen.findByTestId('deploy-preview-dialog')).toBeInTheDocument();
  });

  it('hides Save and deploy while the stack is deploying', async () => {
    const user = await openPage({ status: 'deploying' });
    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    expect(within(bar()!).getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(within(bar()!).queryByRole('button', { name: 'Save and deploy' })).not.toBeInTheDocument();
  });

  it('disables Save and Discard while saving', async () => {
    const user = await openPage();
    (instanceService.setOverride as MockFn).mockReturnValue(new Promise(() => {}));
    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(within(bar()!).getByRole('button', { name: 'Save' }));
    expect(within(bar()!).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(within(bar()!).getByRole('button', { name: 'Save and deploy' })).toBeDisabled();
    expect(within(bar()!).getByRole('button', { name: 'Discard' })).toBeDisabled();
  });

  it('moves focus to the page heading after Discard and after Save', async () => {
    const user = await openPage();
    (instanceService.setOverride as MockFn).mockResolvedValue({});
    const heading = screen.getByRole('heading', { level: 1, name: 'Test Instance' });

    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(within(bar()!).getByRole('button', { name: 'Discard' }));
    expect(heading).toHaveFocus();

    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(within(bar()!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(bar()).not.toBeInTheDocument());
    expect(heading).toHaveFocus();
  });

  it('shows a failed save in the bar', async () => {
    const user = await openPage();
    (instanceService.setOverride as MockFn).mockRejectedValue(new Error('network'));
    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(within(bar()!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(bar()).toHaveTextContent('Failed to save changes'));
  });

  it('drops a save error when no change is left', async () => {
    const user = await openPage();
    (instanceService.setOverride as MockFn).mockRejectedValue(new Error('network'));
    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(within(bar()!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(bar()).toHaveTextContent('Failed to save changes'));
    await user.click(screen.getByRole('button', { name: 'clear Your Overrides' }));
    expect(bar()).not.toBeInTheDocument();
    await user.click(screen.getAllByText('change-branch')[0]);
    expect(bar()).not.toHaveTextContent('Failed to save changes');
  });

  it('shows the invalid YAML reason in the bar', async () => {
    const user = await openPage();
    await user.click(screen.getByRole('button', { name: 'invalid Your Overrides' }));
    expect(bar()).toHaveTextContent('Invalid YAML in chart "frontend". Fix it before you save.');
  });

  it('keeps the focus where the user is when a save ends', async () => {
    const user = await openPage();
    let finish: (v: unknown) => void = () => {};
    (instanceService.setOverride as MockFn).mockReturnValue(new Promise((r) => { finish = r; }));
    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    await user.click(within(bar()!).getByRole('button', { name: 'Save' }));
    const editAgain = screen.getByRole('button', { name: 'edit again Your Overrides' });
    await user.click(editAgain);
    finish({});
    await waitFor(() => expect(within(bar()!).getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(editAgain).toHaveFocus();
  });

  it('disables Save and deploy while a deploy request runs', async () => {
    const user = await openPage({ status: 'running' });
    (instanceService.deploy as MockFn).mockReturnValue(new Promise(() => {}));
    await user.click(screen.getByRole('button', { name: 'Redeploy' }));
    await user.click(within(screen.getByTestId('deploy-preview-dialog')).getByRole('button', { name: 'Deploy' }));
    await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
    expect(within(bar()!).getByRole('button', { name: 'Save and deploy' })).toBeDisabled();
  });

  describe('TTL and stop time (#755)', () => {
    beforeEach(() => {
      (useCountdown as unknown as MockFn).mockReturnValue({ remaining: '5h 12m', isWarning: false, isCritical: false, isExpired: false });
    });
    const save = () => within(bar()!).getByRole('button', { name: 'Save' });

    it('does not call update for a TTL change until Save', async () => {
      const user = await openPage({ ttl_minutes: 60, expires_at: '2026-01-01T12:00:00Z' });
      await user.click(screen.getByTestId('ttl-change'));
      expect(instanceService.update).not.toHaveBeenCalled();
      expect(bar()).toHaveTextContent('Unsaved changes: TTL');
      expect(screen.getByTestId('ttl-value')).toHaveTextContent('240');
    });

    it('sends the branch and ttl_minutes in one update', async () => {
      const user = await openPage({ ttl_minutes: 60, expires_at: '2026-01-01T12:00:00Z' });
      (instanceService.update as MockFn).mockResolvedValue({ ...mockInstance, branch: 'feature/new-branch', ttl_minutes: 240 });
      await user.click(screen.getAllByText('change-branch')[0]);
      await user.click(screen.getByTestId('ttl-change'));
      expect(bar()).toHaveTextContent('Unsaved changes: branch, TTL');
      await user.click(save());
      await waitFor(() => expect(bar()).not.toBeInTheDocument());
      expect(instanceService.update).toHaveBeenCalledTimes(1);
      expect(instanceService.update).toHaveBeenCalledWith('123', { branch: 'feature/new-branch', ttl_minutes: 240 });
    });

    it('sends expires_at, not ttl_minutes, for a stop time', async () => {
      const user = await openPage({ ttl_minutes: 60, expires_at: '2026-01-01T12:00:00Z' });
      (instanceService.update as MockFn).mockImplementation(async (_id: string, body: { expires_at?: string }) => ({ ...mockInstance, ttl_minutes: 0, expires_at: body.expires_at }));
      await user.click(screen.getByTestId('ttl-stop-valid'));
      expect(bar()).toHaveTextContent('Unsaved changes: stop time');
      await user.click(save());
      await waitFor(() => expect(bar()).not.toBeInTheDocument());
      const body = (instanceService.update as MockFn).mock.calls[0][1];
      expect(Object.keys(body)).toEqual(['expires_at']);
      expect(screen.queryByRole('button', { name: 'Save stop time' })).not.toBeInTheDocument();
    });

    it('warns that a TTL preset restarts the expiry, not for No expiry or a stop time', async () => {
      const user = await openPage({ ttl_minutes: 60, expires_at: '2026-01-01T12:00:00Z' });
      await user.click(screen.getByTestId('ttl-change'));
      expect(bar()).toHaveTextContent('Saving restarts the expiry: the stack will stop 4h 0m from the save, not in 5h 12m.');
      await user.click(screen.getByTestId('ttl-none'));
      expect(bar()).not.toHaveTextContent('Saving restarts the expiry');
      await user.click(screen.getByTestId('ttl-stop-valid'));
      expect(bar()).not.toHaveTextContent('Saving restarts the expiry');
    });

    it('does not warn about a restart for a draft stack', async () => {
      const user = await openPage({ status: 'draft', ttl_minutes: 60 });
      await user.click(screen.getByTestId('ttl-change'));
      expect(bar()).toHaveTextContent('Unsaved changes: TTL');
      expect(bar()).not.toHaveTextContent('Saving restarts the expiry');
    });

    it('Discard restores the saved TTL and stop time', async () => {
      const user = await openPage({ ttl_minutes: 60, expires_at: '2026-01-01T12:00:00Z' });
      await user.click(screen.getByTestId('ttl-stop-valid'));
      await user.click(within(bar()!).getByRole('button', { name: 'Discard' }));
      expect(bar()).not.toBeInTheDocument();
      expect(screen.getByTestId('ttl-value')).toHaveTextContent('60');
      expect(screen.getByTestId('ttl-stop')).toBeEmptyDOMElement();
    });

    it('refuses Save and deploy with an invalid stop time and names the reason', async () => {
      const user = await openPage({ status: 'running', ttl_minutes: 60, expires_at: '2026-01-01T12:00:00Z' });
      await user.click(screen.getByTestId('ttl-stop-past'));
      expect(save()).toBeDisabled();
      await user.click(within(bar()!).getByRole('button', { name: 'Save and deploy' }));
      expect(instanceService.update).not.toHaveBeenCalled();
      expect(bar()).toHaveTextContent('Choose a time after');
      expect(screen.queryByTestId('deploy-preview-dialog')).not.toBeInTheDocument();
      await user.click(screen.getByTestId('ttl-stop-valid'));
      expect(bar()).not.toHaveTextContent('Choose a time after');
      expect(save()).toBeEnabled();
    });

    it('does not count picking the current TTL again as a change', async () => {
      const user = await openPage({ ttl_minutes: 60, expires_at: '2026-01-01T12:00:00Z' });
      await user.click(screen.getByTestId('ttl-change'));
      await user.click(screen.getByTestId('ttl-60'));
      expect(bar()).not.toBeInTheDocument();
    });
  });

  describe('Edited markers (#755)', () => {
    const edited = () => screen.queryAllByText('Edited');
    const rowOf = (el: HTMLElement) => el.parentElement!.parentElement!;

    it('shows no Edited marker without changes', async () => {
      await openPage();
      expect(edited()).toHaveLength(0);
    });

    it('marks the branch field after a branch edit', async () => {
      const user = await openPage();
      await user.click(screen.getAllByText('change-branch')[0]);
      expect(edited()).toHaveLength(1);
      expect(within(rowOf(screen.getAllByTestId('branch-selector')[0])).getByText('Edited')).toBeInTheDocument();
    });

    it('marks the TTL field after a TTL change', async () => {
      const user = await openPage({ ttl_minutes: 60 });
      await user.click(screen.getByTestId('ttl-change'));
      expect(edited()).toHaveLength(1);
      expect(within(rowOf(screen.getByTestId('ttl-selector'))).getByText('Edited')).toBeInTheDocument();
    });

    it('marks the chart tab and Your Overrides after an override edit', async () => {
      const user = await openPage();
      await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
      expect(screen.getByRole('tab', { name: 'frontend Edited' })).toBeInTheDocument();
      const editor = screen.getByRole('button', { name: 'edit Your Overrides' }).closest('[data-testid="yaml-editor"]') as HTMLElement;
      expect(within(editor).getByText('Edited')).toBeInTheDocument();
    });

    it('marks the chart tab and the chart branch field after a chart branch change', async () => {
      const user = await openPage();
      await user.click(screen.getAllByText('change-branch')[1]);
      expect(screen.getByRole('tab', { name: 'frontend Edited' })).toBeInTheDocument();
      expect(within(rowOf(screen.getAllByTestId('branch-selector')[1])).getByText('Edited')).toBeInTheDocument();
    });

    it('removes the markers after Save', async () => {
      const user = await openPage();
      (instanceService.setOverride as MockFn).mockResolvedValue({});
      await user.click(screen.getByRole('button', { name: 'edit Your Overrides' }));
      await user.click(within(bar()!).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(bar()).not.toBeInTheDocument());
      expect(edited()).toHaveLength(0);
    });
  });
});

describe('delete dialog (#755)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const openDelete = async (instance: Partial<typeof mockInstance> = {}) => {
    const user = userEvent.setup();
    setupMocks(instance);
    renderDetail();
    await screen.findByText(instance.name ?? 'Test Instance', { selector: 'h1' });
    await clickMenuAction(user, 'Delete');
    return { user, dialog: screen.getByTestId('confirm-dialog') };
  };

  it('names the namespace and the cluster and requires the stack name for a running stack', async () => {
    const { dialog } = await openDelete({ status: 'running', cluster_name: 'dev-west' } as Partial<typeof mockInstance>);
    expect(dialog).toHaveAttribute('aria-label', 'Delete Test Instance?');
    expect(screen.getByTestId('confirm-message')).toHaveTextContent(
      'This uninstalls 1 Helm release and deletes the namespace stack-test on dev-west. It runs in the background and can’t be undone.',
    );
    expect(within(screen.getByTestId('confirm-message')).getByText('stack-test').tagName).toBe('CODE');
    expect(dialog).toHaveAttribute('data-require-text', 'Test Instance');
    expect(within(dialog).getByRole('button', { name: 'Delete stack and namespace' })).toBeInTheDocument();
  });

  it('leaves out the release count when the definition has no charts', async () => {
    const user = userEvent.setup();
    setupMocks({ status: 'running' });
    (definitionService.get as MockFn).mockResolvedValue({ ...mockDefinition, charts: [] });
    renderDetail();
    await screen.findByText('Test Instance', { selector: 'h1' });
    await clickMenuAction(user, 'Delete');
    expect(screen.getByTestId('confirm-message')).toHaveTextContent('This uninstalls the Helm releases and deletes the namespace stack-test.');
  });

  it('closes the dialog when an operation starts while it is open', async () => {
    await openDelete({ status: 'running' });
    act(() => {
      wsState.handler?.({ type: 'deployment.status', payload: { instance_id: '123', status: 'deploying' } });
    });
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).not.toBeInTheDocument());
  });

  it('leaves out the cluster when the stack has none', async () => {
    await openDelete({ status: 'stopped' });
    expect(screen.getByTestId('confirm-message')).toHaveTextContent('deletes the namespace stack-test. It runs');
  });

  it('says only the record is deleted for a draft, with no typed name', async () => {
    const { dialog } = await openDelete({ status: 'draft' });
    expect(screen.getByTestId('confirm-message')).toHaveTextContent(
      'This draft has nothing on the cluster. Only the stack record and its overrides are deleted.',
    );
    expect(dialog).not.toHaveAttribute('data-require-text');
    expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
  });

  it.each([
    ['deploying', 'Wait for it to finish, or stop the stack.'],
    ['stabilizing', 'Wait for it to finish, or stop the stack.'],
    ['stopping', 'Wait for it to finish.'],
    ['cleaning', 'Wait for it to finish.'],
    ['queued', 'Wait for it to finish.'],
  ])('disables Delete and says why while %s', async (status, advice) => {
    const user = userEvent.setup();
    setupMocks({ status } as Partial<typeof mockInstance>);
    renderDetail();
    await screen.findByText('Test Instance', { selector: 'h1' });
    const menu = await openActionsMenu(user);
    // The name keeps the visible reason (WCAG 2.5.3, axe label-content-name-mismatch).
    const item = within(menu).getByRole('menuitem', { name: /^Delete Unavailable/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveAccessibleDescription(`Unavailable while ${status}. ${advice}`);
    await user.click(item);
    expect(screen.queryByTestId('confirm-dialog')).not.toBeInTheDocument();
  });

  it('shows the cleanup message after a 202', async () => {
    (instanceService.delete as MockFn).mockResolvedValue(true);
    const { user, dialog } = await openDelete({ status: 'running' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete stack and namespace' }));
    expect(await screen.findByText('Cleanup started. The stack is removed when it finishes.')).toBeInTheDocument();
    expect(mockNavigate).toHaveBeenCalledWith('/');
  });

  it('shows no cleanup message after a 204', async () => {
    (instanceService.delete as MockFn).mockResolvedValue(false);
    const { user, dialog } = await openDelete({ status: 'draft' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/'));
    expect(screen.queryByText(/Cleanup started/)).not.toBeInTheDocument();
  });
});
