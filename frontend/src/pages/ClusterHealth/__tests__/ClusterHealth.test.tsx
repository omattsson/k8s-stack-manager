import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import ClusterHealth from '../index';

vi.mock('../../../api/client', () => ({
  clusterService: {
    list: vi.fn(),
    getHealthSummary: vi.fn(),
    getNodes: vi.fn(),
    getNamespaces: vi.fn(),
    getUtilization: vi.fn(),
  },
  instanceService: { listAll: vi.fn(() => Promise.resolve([])) },
  adminService: { listOrphanedNamespaces: vi.fn(() => Promise.resolve([])) },
}));

const authState = { role: 'admin' };
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u1', username: 'alice', role: authState.role } }),
}));

import { clusterService, instanceService, adminService } from '../../../api/client';

const mockClusters = [
  {
    id: 'c1',
    name: 'production',
    description: 'Production cluster',
    api_server_url: 'https://prod.example.com:6443',
    region: 'westeurope',
    health_status: 'healthy',
    is_default: true,
    max_namespaces: 50,
    max_instances_per_user: 0,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
];

const mockSummary = {
  node_count: 3,
  ready_node_count: 3,
  total_cpu: '8000m',
  total_memory: '31.4Gi',
  allocatable_cpu: '7200m',
  allocatable_memory: '28.5Gi',
  namespace_count: 12,
};

const mockNodes = [
  {
    name: 'node-1',
    status: 'Ready',
    conditions: [{ type: 'Ready', status: 'True' }],
    capacity: { cpu: '4000m', memory: '16Gi', pods: '110' },
    allocatable: { cpu: '3600m', memory: '14.5Gi', pods: '110' },
    pod_count: 25,
  },
];

const mockNamespaces = [
  { name: 'default', phase: 'Active', created_at: '2026-01-01T00:00:00Z' },
  { name: 'kube-system', phase: 'Active', created_at: '2026-01-01T00:00:00Z' },
  { name: 'stack-myapp-dev', phase: 'Active', created_at: '2026-01-01T00:00:00Z' },
  { name: 'stack-api-staging', phase: 'Active', created_at: '2026-01-01T00:00:00Z' },
  { name: 'stack-big-quota', phase: 'Active', created_at: '2026-01-01T00:00:00Z' },
];

const stack = (i: number) => ({ id: `i${i}`, name: `app-${i}`, namespace: `stack-app-${i}` });
const nsRow = (name: string) => screen.getAllByRole('row').find((r) => within(r).queryByText(name, { exact: true }))!;

const mockUtilization = {
  namespaces: [
    {
      namespace: 'stack-myapp-dev',
      cpu_used: '200m',
      cpu_limit: '2000m',
      memory_used: '128Mi',
      memory_limit: '1Gi',
      pod_count: 5,
      pod_limit: 50,
    },
    {
      namespace: 'stack-api-staging',
      cpu_used: '1800m',
      cpu_limit: '2000m',
      memory_used: '900Mi',
      memory_limit: '1Gi',
      pod_count: 48,
      pod_limit: 50,
    },
  ],
};

describe('ClusterHealth Page', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    authState.role = 'admin';
  });

  const mockLoad = (summary: object = mockSummary) => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (clusterService.getHealthSummary as ReturnType<typeof vi.fn>).mockResolvedValue(summary);
    (clusterService.getNodes as ReturnType<typeof vi.fn>).mockResolvedValue(mockNodes);
    (clusterService.getNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockNamespaces);
    (clusterService.getUtilization as ReturnType<typeof vi.fn>).mockResolvedValue({ namespaces: [] });
  };

  it('shows the header with the time of the last successful load', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    mockLoad();
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    expect(screen.getByRole('heading', { level: 1, name: 'Cluster health' })).toBeInTheDocument();
    expect(await screen.findByText('Nodes, capacity and namespaces of one cluster. Updated 0 s ago.')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(screen.getByText(/Updated 20 s ago\./)).toBeInTheDocument();
    expect(clusterService.getHealthSummary).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(100_000); });
    expect(screen.getByText(/Updated 2 min ago\./)).toBeInTheDocument();
  });

  it('keeps the time of the last successful load when a refresh fails', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    mockLoad();
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    await screen.findByText(/Updated 0 s ago/);
    fireEvent.click(screen.getByRole('switch', { name: 'Refresh every 30 s' }));
    (clusterService.getHealthSummary as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('down'));
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(await screen.findByText('Failed to load cluster health data')).toBeInTheDocument();
    expect(screen.getByText(/Updated 30 s ago/)).toBeInTheDocument();
  });

  it('shows the four summary numbers with the board wording', async () => {
    mockLoad({ ...mockSummary, ready_node_count: 2, requested_cpu: '3600m', requested_memory: '14.25Gi' });
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    expect(await screen.findByText('2 of 3')).toBeInTheDocument();
    expect(screen.getByText('Nodes ready')).toBeInTheDocument();
    expect(screen.getByText('Degraded')).toBeInTheDocument();
    expect(screen.getByText('CPU requested')).toBeInTheDocument();
    expect(screen.getByText('3.6 of 7.2 cores')).toBeInTheDocument();
    expect(screen.getByText('Memory requested')).toBeInTheDocument();
    expect(screen.getByText('Stack namespaces')).toBeInTheDocument();
    expect(screen.queryByText(/Above 90%/)).not.toBeInTheDocument();
  });

  it('says in words when a resource is requested above 90%', async () => {
    mockLoad({ ...mockSummary, requested_cpu: '6840m', requested_memory: '25.65Gi' });
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    // CPU is 95%: the text shows. Memory is 90% exactly: no text.
    expect(await screen.findByText('Above 90%: new stacks may not schedule')).toBeInTheDocument();
    expect(screen.getAllByText('Above 90%: new stacks may not schedule')).toHaveLength(1);
    expect(screen.getByRole('progressbar', { name: 'CPU requested 95%' })).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Memory requested 90%' })).toBeInTheDocument();
  });

  it('renders loading spinner initially', () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));

    render(
      <MemoryRouter>
        <ClusterHealth />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Cluster health' })).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('renders health data after loading', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (clusterService.getHealthSummary as ReturnType<typeof vi.fn>).mockResolvedValue(mockSummary);
    (clusterService.getNodes as ReturnType<typeof vi.fn>).mockResolvedValue(mockNodes);
    (clusterService.getNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockNamespaces);
    (clusterService.getUtilization as ReturnType<typeof vi.fn>).mockResolvedValue({ namespaces: [] });

    render(
      <MemoryRouter>
        <ClusterHealth />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('3 of 3')).toBeInTheDocument();
    });

    expect(screen.getByText('node-1')).toBeInTheDocument();
    expect(screen.getByText('default')).toBeInTheDocument();
    expect(screen.getByText('kube-system')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
  });

  it('renders namespace resource utilization table', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (clusterService.getHealthSummary as ReturnType<typeof vi.fn>).mockResolvedValue(mockSummary);
    (clusterService.getNodes as ReturnType<typeof vi.fn>).mockResolvedValue(mockNodes);
    (clusterService.getNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockNamespaces);
    (clusterService.getUtilization as ReturnType<typeof vi.fn>).mockResolvedValue(mockUtilization);

    render(
      <MemoryRouter>
        <ClusterHealth />
      </MemoryRouter>,
    );

    await screen.findByText('stack-myapp-dev');
    expect(screen.queryByText('Namespace Resource Usage')).not.toBeInTheDocument();
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(expect.arrayContaining([
      'Namespace', 'Stack', 'Phase', 'CPU requests / quota', 'Memory requests / quota', 'Pods / limit',
    ]));
    const dev = nsRow('stack-myapp-dev');
    expect(dev).toHaveTextContent('0.2 / 2 cores');
    expect(dev).toHaveTextContent('128 MiB / 1 GiB');
    expect(dev).toHaveTextContent('5 / 50');
    expect(within(dev).queryByRole('progressbar')).not.toBeInTheDocument();
    expect(nsRow('stack-api-staging')).toHaveTextContent('48 / 50');
    expect(nsRow('default')).toHaveTextContent('No quota');
  });

  it('joins each namespace to its stack with one list call', async () => {
    mockLoad();
    const stacks = Array.from({ length: 150 }, (_, i) => stack(i));
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(stacks);
    (clusterService.getNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue([
      { name: 'stack-app-149', phase: 'Active', created_at: '' },
      { name: 'stack-gone', phase: 'Terminating', created_at: '' },
    ]);
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    const link = await screen.findByRole('link', { name: 'app-149' });
    expect(link).toHaveAttribute('href', '/stack-instances/i149');
    // One call: listAll reads the pages (pageSize 100), never one call per namespace.
    expect(instanceService.listAll).toHaveBeenCalledTimes(1);
    expect(instanceService.listAll).toHaveBeenCalledWith({ cluster_id: 'c1' });
    const gone = nsRow('stack-gone');
    expect(gone).toHaveTextContent('None');
    expect(gone).toHaveTextContent('Terminating');
    // Problems first: the terminating namespace leads.
    const names = screen.getAllByRole('row').slice(1).map((r) => r.textContent ?? '');
    expect(names.findIndex((t) => t.includes('stack-gone'))).toBeLessThan(names.findIndex((t) => t.includes('stack-app-149')));
  });

  it('marks orphaned namespaces for an admin on the default cluster only', async () => {
    mockLoad();
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue([
      { name: 'stack-myapp-dev', created_at: '', phase: 'Active', helm_releases: null, managed: true },
    ]);
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    await screen.findByText('stack-myapp-dev');
    expect(adminService.listOrphanedNamespaces).toHaveBeenCalledWith(false);
    expect(within(nsRow('stack-myapp-dev')).getByRole('link', { name: 'Orphaned' })).toHaveAttribute('href', '/admin/orphaned-namespaces');
    expect(nsRow('stack-api-staging')).not.toHaveTextContent('Orphaned');
    expect(screen.getByRole('link', { name: '1 orphaned' })).toHaveAttribute('href', '/admin/orphaned-namespaces');
  });

  it('asks for no orphaned list for a devops user', async () => {
    authState.role = 'devops';
    mockLoad();
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    await screen.findByText('stack-myapp-dev');
    expect(adminService.listOrphanedNamespaces).not.toHaveBeenCalled();
    expect(screen.queryByText(/orphaned/i)).not.toBeInTheDocument();
  });

  it('asks for no orphaned list on a cluster that is not the default', async () => {
    mockLoad();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...mockClusters[0], is_default: false }]);
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    await screen.findByText('stack-myapp-dev');
    expect(adminService.listOrphanedNamespaces).not.toHaveBeenCalled();
  });

  it('filters the namespaces', async () => {
    mockLoad();
    const user = userEvent.setup();
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    await screen.findByText('stack-myapp-dev');
    await user.type(screen.getByRole('textbox', { name: 'Filter namespaces' }), 'myapp');
    expect(screen.getByText('stack-myapp-dev')).toBeInTheDocument();
    expect(screen.queryByText('stack-api-staging')).not.toBeInTheDocument();
  });

  it('lists nodes with problems first and names the failing condition', async () => {
    mockLoad();
    (clusterService.getNodes as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...mockNodes[0], name: 'a-ok' },
      { ...mockNodes[0], name: 'b-pressure', conditions: [{ type: 'Ready', status: 'True' }, { type: 'MemoryPressure', status: 'True' }] },
      { ...mockNodes[0], name: 'c-down', status: 'NotReady', conditions: [{ type: 'Ready', status: 'False', message: 'kubelet stopped' }] },
      { ...mockNodes[0], name: 'd-disk', status: 'NotReady', conditions: [{ type: 'Ready', status: 'False' }, { type: 'DiskPressure', status: 'True' }] },
    ]);
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    const region = await screen.findByRole('region', { name: 'Nodes' });
    const rows = within(region).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.querySelector('td')?.textContent)).toEqual(['c-down', 'd-disk', 'b-pressure', 'a-ok']);
    expect(rows[0]).toHaveTextContent('Not ready');
    expect(rows[0]).toHaveTextContent('kubelet stopped');
    expect(rows[1]).toHaveTextContent('Disk pressure');
    expect(rows[2]).toHaveTextContent('Memory pressure');
    expect(rows[3]).toHaveTextContent('Ready');
    expect(within(region).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Name', 'Status', 'CPU', 'Memory', 'Pods']);
  });

  it('splits an acronym in a condition name', async () => {
    mockLoad();
    (clusterService.getNodes as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...mockNodes[0], conditions: [{ type: 'Ready', status: 'True' }, { type: 'PIDPressure', status: 'True' }] },
    ]);
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    const region = await screen.findByRole('region', { name: 'Nodes' });
    expect(within(region).getByText('PID pressure')).toBeInTheDocument();
  });

  it('says when the orphaned list did not load', async () => {
    mockLoad();
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'));
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    expect(await screen.findByText('Orphaned namespaces could not load.')).toBeInTheDocument();
  });

  it('marks an orphaned namespace when the stacks did not load', async () => {
    mockLoad();
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'));
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue([
      { name: 'stack-myapp-dev', created_at: '', phase: 'Active', helm_releases: null, managed: true },
    ]);
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    await screen.findByText('Stacks could not load.');
    expect(within(nsRow('stack-myapp-dev')).getByRole('link', { name: 'Orphaned' })).toBeInTheDocument();
  });

  it('keeps the page and the filter focus during an auto-refresh', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    mockLoad();
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    const filter = await screen.findByRole('textbox', { name: 'Filter namespaces' });
    (clusterService.getHealthSummary as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole('switch', { name: 'Refresh every 30 s' }));
    filter.focus();
    act(() => { vi.advanceTimersByTime(30_000); });
    expect(clusterService.getHealthSummary).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('textbox', { name: 'Filter namespaces' })).toBe(filter);
    expect(filter).toHaveFocus();
  });

  it('ignores a slow answer for a cluster that is no longer selected', async () => {
    mockLoad();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      mockClusters[0],
      { ...mockClusters[0], id: 'c2', name: 'staging', is_default: false },
    ]);
    let finishC1: (v: unknown) => void = () => {};
    (clusterService.getNodes as ReturnType<typeof vi.fn>).mockImplementation((id: string) =>
      id === 'c1'
        ? new Promise((r) => { finishC1 = r; })
        : Promise.resolve([{ ...mockNodes[0], name: 'node-c2' }]),
    );
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    await waitFor(() => expect(clusterService.getNodes).toHaveBeenCalledWith('c1'));
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Cluster' }));
    fireEvent.click(await screen.findByRole('option', { name: 'staging' }));
    expect(await screen.findByText('node-c2')).toBeInTheDocument();
    await act(async () => { finishC1([{ ...mockNodes[0], name: 'node-c1' }]); });
    expect(screen.getByText('node-c2')).toBeInTheDocument();
    expect(screen.queryByText('node-c1')).not.toBeInTheDocument();
  });

  it('keeps the page when the quota use or the stacks fail to load', async () => {
    mockLoad();
    (clusterService.getUtilization as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'));
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'));
    render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
    expect(await screen.findByText('Quota use could not load.')).toBeInTheDocument();
    expect(screen.getByText('Stacks could not load.')).toBeInTheDocument();
    const row = nsRow('stack-myapp-dev');
    expect(within(row).getAllByText('Unknown').length).toBe(4);
  });

  describe('on a phone', () => {
    const original = window.matchMedia;
    beforeEach(() => {
      window.matchMedia = ((query: string) => ({
        matches: query.includes('max-width'),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })) as unknown as typeof window.matchMedia;
    });
    afterEach(() => {
      window.matchMedia = original;
    });

    it('shows lists in place of tables, problems first', async () => {
      mockLoad();
      (clusterService.getNodes as ReturnType<typeof vi.fn>).mockResolvedValue([
        { ...mockNodes[0], name: 'a-ok' },
        { ...mockNodes[0], name: 'b-down', status: 'NotReady', conditions: [{ type: 'Ready', status: 'False' }] },
      ]);
      render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
      const nodes = await screen.findByRole('list', { name: 'Nodes' });
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      const items = within(nodes).getAllByRole('listitem');
      expect(items[0]).toHaveTextContent('b-down');
      expect(items[0]).toHaveTextContent('Not ready');
      expect(items[1]).toHaveTextContent('a-okReady');
      expect(items[1]).toHaveTextContent('4 cores, 16 GiB, 25 pods');
    });

    it('says the stack and the quota use of each namespace in words', async () => {
      mockLoad();
      (clusterService.getUtilization as ReturnType<typeof vi.fn>).mockResolvedValue(mockUtilization);
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 'i1', name: 'myapp', namespace: 'stack-myapp-dev' }]);
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue([
        { name: 'stack-api-staging', created_at: '', phase: 'Active', helm_releases: null, managed: true },
      ]);
      render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
      const list = await screen.findByRole('list', { name: 'Namespaces' });
      const item = (name: string) => within(list).getAllByRole('listitem').find((li) => within(li).queryByText(name, { exact: true }))!;
      await waitFor(() => expect(item('stack-myapp-dev')).toHaveTextContent('Stack myapp'));
      expect(within(item('stack-myapp-dev')).getByRole('link', { name: 'myapp' })).toHaveAttribute('href', '/stack-instances/i1');
      expect(item('stack-myapp-dev')).toHaveTextContent('CPU 0.2 of 2 cores, memory 128 MiB of 1 GiB, 5 of 50 pods');
      expect(item('stack-api-staging')).toHaveTextContent('No stack. Orphaned');
      expect(within(item('stack-api-staging')).getByRole('link', { name: 'Orphaned' })).toHaveAttribute('href', '/admin/orphaned-namespaces');
      expect(item('default')).toHaveTextContent('No quota');
      // Orphaned leads the Active namespaces.
      expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent('stack-api-staging');
    });

    it('says when the quota use or the stacks did not load', async () => {
      mockLoad();
      (clusterService.getUtilization as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'));
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'));
      render(<MemoryRouter><ClusterHealth /></MemoryRouter>);
      const list = await screen.findByRole('list', { name: 'Namespaces' });
      const li = within(list).getAllByRole('listitem').find((l) => within(l).queryByText('stack-myapp-dev', { exact: true }))!;
      expect(li).toHaveTextContent('Stack unknown');
      expect(li).toHaveTextContent('Quota use unknown');
    });
  });

  it('renders error state', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network error'));

    render(
      <MemoryRouter>
        <ClusterHealth />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Failed to load clusters')).toBeInTheDocument();
    });
  });

  it('renders info message when no clusters exist', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <ClusterHealth />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('No clusters registered. Add a cluster first.')).toBeInTheDocument();
    });
  });

  it('calculates percentages across units and shows readable memory', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (clusterService.getHealthSummary as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...mockSummary,
      total_cpu: '192000m',
      allocatable_cpu: '192000m',
      total_memory: '741.1Gi',
      allocatable_memory: '740.8Gi',
      requested_cpu: '19200m',
      requested_memory: '74.1Gi',
    });
    (clusterService.getNodes as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...mockNodes[0], capacity: { cpu: '64', memory: '259033492Ki', pods: '110' } },
    ]);
    (clusterService.getNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockNamespaces);
    (clusterService.getUtilization as ReturnType<typeof vi.fn>).mockResolvedValue({
      namespaces: [
        {
          namespace: 'stack-big-quota',
          cpu_used: '1620m',
          cpu_limit: '16',
          memory_used: '2560Mi',
          memory_limit: '24Gi',
          pod_count: 3,
          pod_limit: 0,
        },
      ],
    });

    render(
      <MemoryRouter>
        <ClusterHealth />
      </MemoryRouter>,
    );

    expect(await screen.findByText('1.62 / 16 cores')).toBeInTheDocument();
    expect(screen.getByText('2.5 / 24 GiB')).toBeInTheDocument();
    expect(screen.getByText('3 pods')).toBeInTheDocument();
    // Node capacity in readable units, not raw Ki.
    expect(screen.getByText('64 cores')).toBeInTheDocument();
    expect(screen.getByText('247 GiB')).toBeInTheDocument();
    expect(screen.queryByText('259033492Ki')).not.toBeInTheDocument();
    // Summary shows requests against allocatable, not allocatable against capacity.
    expect(screen.getByText('19.2 of 192 cores')).toBeInTheDocument();
    expect(screen.getByText('74 of 741 GiB')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'CPU requested 10%' })).toHaveAttribute('aria-valuenow', '10');
    expect(screen.getByRole('progressbar', { name: 'Memory requested 10%' })).toHaveAttribute('aria-valuenow', '10');
  });

  it('shows allocatable without a bar when the API sends no requests', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (clusterService.getHealthSummary as ReturnType<typeof vi.fn>).mockResolvedValue(mockSummary);
    (clusterService.getNodes as ReturnType<typeof vi.fn>).mockResolvedValue(mockNodes);
    (clusterService.getNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockNamespaces);
    (clusterService.getUtilization as ReturnType<typeof vi.fn>).mockResolvedValue({ namespaces: [] });

    render(
      <MemoryRouter>
        <ClusterHealth />
      </MemoryRouter>,
    );

    expect(await screen.findByText('7.2 cores')).toBeInTheDocument();
    expect(screen.getByText('Allocatable. Capacity 8 cores.')).toBeInTheDocument();
    expect(screen.getByText('CPU allocatable', { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole('progressbar', { name: /requested/ })).not.toBeInTheDocument();
  });
});
