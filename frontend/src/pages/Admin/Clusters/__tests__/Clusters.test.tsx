import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Clusters from '../index';
import { NotificationProvider } from '../../../../context/NotificationContext';

vi.mock('../../../../api/client', () => ({
  clusterService: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    testConnection: vi.fn(),
    setDefault: vi.fn(),
    getQuotas: vi.fn(),
    updateQuotas: vi.fn(),
    deleteQuotas: vi.fn(),
  },
}));

vi.mock('../../../../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

import { clusterService } from '../../../../api/client';
import { useAuth } from '../../../../context/AuthContext';

const adminUser = {
  id: '1',
  username: 'admin',
  role: 'admin',
  display_name: 'Admin User',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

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
    max_instances_per_user: 10,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'c2',
    name: 'staging',
    description: '',
    api_server_url: 'https://staging.example.com:6443',
    region: '',
    health_status: 'unreachable',
    is_default: false,
    max_namespaces: 0,
    max_instances_per_user: 0,
    created_at: '2026-01-02T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
  },
];

describe('Clusters Page', () => {
  beforeEach(() => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: adminUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders loading spinner initially', () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    expect(screen.getByRole('progressbar')).toBeTruthy();
  });

  it('renders error alert on fetch failure', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('fetch failed'));

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
    });
  });

  it('renders empty state when no clusters exist', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/no clusters configured/i)).toBeTruthy();
    });
  });

  it('renders clusters in a table', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('production')).toBeTruthy();
      expect(screen.getByText('staging')).toBeTruthy();
    });

    expect(screen.getByText('https://prod.example.com:6443')).toBeTruthy();
    expect(screen.getByText('westeurope')).toBeTruthy();
  });

  it('shows default chip for the default cluster', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getAllByText('Default')).toHaveLength(1);
    });
  });

  it('has accessible action buttons including resource quotas', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Quotas production' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Quotas staging' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Test production' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Edit production' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Make default staging' })).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: 'Make default production' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete production' })).toBeNull();
  });

  it('opens create dialog when Add Cluster button is clicked', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('production')).toBeTruthy();
    });

    await user.click(screen.getByRole('button', { name: /add cluster/i }));

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(within(screen.getByRole('dialog')).getByRole('textbox', { name: /^name/i })).toBeTruthy();
    });

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('textbox', { name: /description/i })).toBeTruthy();
    expect(within(dialog).getByRole('textbox', { name: /api server url/i })).toBeTruthy();
  });

  it('opens edit dialog pre-filled with cluster data', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('production')).toBeTruthy();
    });

    await user.click(screen.getByLabelText('Edit production'));

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeTruthy();
    });

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('textbox', { name: /^name/i })).toHaveValue('production');
    expect(within(dialog).getByRole('textbox', { name: /description/i })).toHaveValue('Production cluster');
  });

  it('creates a cluster and refreshes list', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (clusterService.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'c3',
      name: 'dev-cluster',
    });

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('production')).toBeTruthy();
    });

    await user.click(screen.getByRole('button', { name: /add cluster/i }));

    await waitFor(() => {
      expect(within(screen.getByRole('dialog')).getByRole('textbox', { name: /^name/i })).toBeTruthy();
    });

    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /^name/i }), 'dev-cluster');
    await user.type(within(dialog).getByRole('textbox', { name: /api server url/i }), 'https://dev.example.com');
    await user.type(within(dialog).getByRole('textbox', { name: /kubeconfig data/i }), 'apiVersion: v1');

    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      ...mockClusters,
      { id: 'c3', name: 'dev-cluster' },
    ]);

    await user.click(within(dialog).getByRole('button', { name: 'Add cluster' }));

    await waitFor(() => {
      expect(clusterService.create).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'dev-cluster', api_server_url: 'https://dev.example.com' })
      );
    });
  });

  it('shows dialog error when create fails', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('production')).toBeTruthy();
    });

    await user.click(screen.getByRole('button', { name: /add cluster/i }));

    await waitFor(() => {
      expect(within(screen.getByRole('dialog')).getByRole('textbox', { name: /^name/i })).toBeTruthy();
    });

    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /^name/i }), 'production');
    await user.type(within(dialog).getByRole('textbox', { name: /api server url/i }), 'https://x.example.com');

    // No kubeconfig data or path provided — triggers client-side validation
    await user.click(within(dialog).getByRole('button', { name: 'Add cluster' }));

    await waitFor(() => {
      expect(screen.getByText(/kubeconfig data or kubeconfig path is required/i)).toBeTruthy();
    });
  });

  it('opens delete confirmation and deletes cluster', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (clusterService.delete as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('staging')).toBeTruthy();
    });

    expect(screen.queryByRole('button', { name: 'Delete staging' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Edit staging' }));
    const edit = await screen.findByRole('dialog', { name: 'Edit staging' });
    await user.click(within(edit).getByRole('button', { name: 'Delete cluster' }));

    const confirm = await screen.findByRole('dialog', { name: 'Delete cluster' });
    // The confirm does not stack over a visible edit dialog (axe bgOverlap, #836).
    expect(screen.getByText('Edit staging', { selector: 'h2' })).not.toBeVisible();
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete cluster' })).toBeNull());
    expect(await screen.findByRole('dialog', { name: 'Edit staging' })).toBeVisible();
    expect(clusterService.delete).not.toHaveBeenCalled();

    await user.click(within(screen.getByRole('dialog', { name: 'Edit staging' })).getByRole('button', { name: 'Delete cluster' }));
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([mockClusters[0]]);
    const confirm2 = await screen.findByRole('dialog', { name: 'Delete cluster' });
    await user.click(within(confirm2).getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(clusterService.delete).toHaveBeenCalledWith('c2');
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add cluster' })).toHaveFocus());
  });

  it('tests cluster connection and shows success notification', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (clusterService.testConnection as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      message: 'Connection successful',
      server_version: 'v1.28.0',
    });

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('production')).toBeTruthy();
    });

    await user.click(screen.getByRole('button', { name: 'Test production' }));

    await waitFor(() => {
      expect(clusterService.testConnection).toHaveBeenCalledWith('c1');
    });
  });

  it('sets a cluster as default', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (clusterService.setDefault as ReturnType<typeof vi.fn>).mockResolvedValue({ message: 'ok' });

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('staging')).toBeTruthy();
    });

    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...mockClusters[0], is_default: false },
      { ...mockClusters[1], is_default: true },
    ]);

    await user.click(screen.getByRole('button', { name: 'Make default staging' }));

    await waitFor(() => {
      expect(clusterService.setDefault).toHaveBeenCalledWith('c2');
    });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Edit staging' })).toHaveFocus();
    });
    expect(screen.getByRole('heading', { level: 1, name: 'Clusters' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make default staging' })).toBeNull();
  });

  it('updates an existing cluster via edit dialog', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (clusterService.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...mockClusters[0],
      description: 'Updated desc',
    });

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('production')).toBeTruthy();
    });

    await user.click(screen.getByLabelText('Edit production'));

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeTruthy();
    });

    const dialog = screen.getByRole('dialog');
    const descField = within(dialog).getByRole('textbox', { name: /description/i });
    await user.clear(descField);
    await user.type(descField, 'Updated desc');

    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(clusterService.update).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({ description: 'Updated desc' })
      );
    });
  });

  it('shows the Allow port-forward switch off by default and sends it on create', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (clusterService.create as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'c3', name: 'dev-cluster' });

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );
    await screen.findByText('production');
    await user.click(screen.getByRole('button', { name: /add cluster/i }));

    const dialog = await screen.findByRole('dialog');
    const toggle = within(dialog).getByRole('checkbox', { name: 'Allow port-forward' });
    expect(toggle).not.toBeChecked();
    expect(within(dialog).getByText(/STACK_PORT_FORWARD_ENABLED/)).toBeInTheDocument();
    expect(within(dialog).getByText(/bypasses NetworkPolicies and ingress authentication/)).toBeInTheDocument();

    await user.type(within(dialog).getByRole('textbox', { name: /^name/i }), 'dev-cluster');
    await user.type(within(dialog).getByRole('textbox', { name: /api server url/i }), 'https://dev.example.com');
    await user.type(within(dialog).getByRole('textbox', { name: /kubeconfig data/i }), 'apiVersion: v1');
    await user.click(toggle);
    await user.click(within(dialog).getByRole('button', { name: 'Add cluster' }));

    await waitFor(() => {
      expect(clusterService.create).toHaveBeenCalledWith(expect.objectContaining({ allow_port_forward: true }));
    });
  });

  it('loads allow_port_forward into the edit dialog and sends it on update', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...mockClusters[0], allow_port_forward: true },
    ]);
    (clusterService.update as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters[0]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );
    await screen.findByText('production');
    await user.click(screen.getByLabelText('Edit production'));

    const dialog = await screen.findByRole('dialog');
    const toggle = within(dialog).getByRole('checkbox', { name: 'Allow port-forward' });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(clusterService.update).toHaveBeenCalledWith('c1', expect.objectContaining({ allow_port_forward: false }));
    });
  });

  it('shows the Allow exec switch off by default with a warning and sends it on create (#723)', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (clusterService.create as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'c3', name: 'dev-cluster' });

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );
    await screen.findByText('production');
    await user.click(screen.getByRole('button', { name: /add cluster/i }));

    const dialog = await screen.findByRole('dialog');
    const toggle = within(dialog).getByRole('checkbox', { name: 'Allow exec into pods' });
    expect(toggle).not.toBeChecked();
    expect(within(dialog).getByText(/STACK_EXEC_ENABLED/)).toBeInTheDocument();
    expect(within(dialog).getByText(/including secrets/)).toBeInTheDocument();
    expect(within(dialog).getByText(/STACK_EXEC_ALLOWED_CONTAINERS/)).toBeInTheDocument();

    await user.type(within(dialog).getByRole('textbox', { name: /^name/i }), 'dev-cluster');
    await user.type(within(dialog).getByRole('textbox', { name: /api server url/i }), 'https://dev.example.com');
    await user.type(within(dialog).getByRole('textbox', { name: /kubeconfig data/i }), 'apiVersion: v1');
    await user.click(toggle);
    await user.click(within(dialog).getByRole('button', { name: 'Add cluster' }));

    await waitFor(() => {
      expect(clusterService.create).toHaveBeenCalledWith(expect.objectContaining({ allow_exec: true }));
    });
  });

  it('loads allow_exec into the edit dialog and sends it on update (#723)', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...mockClusters[0], allow_exec: true },
    ]);
    (clusterService.update as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters[0]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );
    await screen.findByText('production');
    await user.click(screen.getByLabelText('Edit production'));

    const dialog = await screen.findByRole('dialog');
    const toggle = within(dialog).getByRole('checkbox', { name: 'Allow exec into pods' });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(clusterService.update).toHaveBeenCalledWith('c1', expect.objectContaining({ allow_exec: false }));
    });
  });

  it('edits an in-cluster cluster without an API Server URL', async () => {
    const user = userEvent.setup();
    const inCluster = { ...mockClusters[0], id: 'c-in', name: 'local', api_server_url: '', use_in_cluster: true };
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([inCluster]);
    (clusterService.update as ReturnType<typeof vi.fn>).mockResolvedValue(inCluster);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    expect((await screen.findAllByText('in-cluster')).length).toBeGreaterThan(0);
    await user.click(screen.getByLabelText('Edit local'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('checkbox', { name: /in-cluster configuration/i })).toBeChecked();
    expect(within(dialog).queryByLabelText(/kubeconfig data/i)).not.toBeInTheDocument();

    const maxField = within(dialog).getByRole('spinbutton', { name: /stacks per user/i });
    await user.clear(maxField);
    await user.type(maxField, '3');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(clusterService.update).toHaveBeenCalledWith(
        'c-in',
        expect.objectContaining({ max_instances_per_user: 3, use_in_cluster: true, api_server_url: '' }),
      );
    });
    const sent = (clusterService.update as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(sent).not.toHaveProperty('kubeconfig_data');
    expect(sent).not.toHaveProperty('kubeconfig_path');
  });

  it('still requires the API Server URL when in-cluster is off', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <Clusters />
        </NotificationProvider>
      </MemoryRouter>
    );

    await user.click(await screen.findByRole('button', { name: /add cluster/i }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /^name/i }), 'remote');
    await user.click(within(dialog).getByRole('button', { name: 'Add cluster' }));

    expect(await within(dialog).findByText(/API Server URL is required unless/)).toBeInTheDocument();
    expect(clusterService.create).not.toHaveBeenCalled();

    // With in-cluster on, neither URL nor kubeconfig is required.
    (clusterService.create as ReturnType<typeof vi.fn>).mockResolvedValue({});
    await user.click(within(dialog).getByRole('checkbox', { name: /in-cluster configuration/i }));
    await user.click(within(dialog).getByRole('button', { name: 'Add cluster' }));
    await waitFor(() => {
      expect(clusterService.create).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'remote', use_in_cluster: true, kubeconfig_data: '', kubeconfig_path: '' }),
      );
    });
  });
  describe('design A table (#836)', () => {
    const rows = [
      { ...mockClusters[0], use_in_cluster: false, allow_exec: true, allow_port_forward: true },
      { ...mockClusters[1], health_status: 'degraded', allow_exec: true, allow_port_forward: false },
      { ...mockClusters[1], id: 'c3', name: 'local', api_server_url: 'https://local.example.com:6443', use_in_cluster: true, region: 'westeurope', health_status: 'unreachable', allow_port_forward: true },
      { ...mockClusters[1], id: 'c4', name: 'edge', api_server_url: '', use_in_cluster: true, region: '', health_status: '', max_instances_per_user: 4 },
    ];
    const renderPage = async () => {
      (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(rows);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Clusters />
          </NotificationProvider>
        </MemoryRouter>
      );
      await screen.findByText('production');
    };
    const rowOf = (name: string) => screen.getByText(name, { selector: 'p, span' }).closest('tr') as HTMLElement;

    it('shows the page header without a breadcrumb', async () => {
      await renderPage();
      expect(screen.getByRole('heading', { level: 1, name: 'Clusters' })).toBeInTheDocument();
      expect(screen.getByText('Where stacks run. Each cluster has its own limits and access rules.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add cluster' })).toBeInTheDocument();
      expect(screen.queryByRole('navigation')).toBeNull();
    });

    it('shows the columns in a labelled region', async () => {
      await renderPage();
      const region = screen.getByRole('region', { name: 'Clusters' });
      const headers = within(region).getAllByRole('columnheader').map((h) => h.textContent);
      expect(headers).toEqual(['Cluster', 'Health', 'API server', 'Stacks per user', 'Access', 'Actions']);
    });

    it('shows health as a word with a tone', async () => {
      await renderPage();
      const chip = (name: string, word: string) => within(rowOf(name)).getByText(word).closest('[data-tone]');
      expect(chip('production', 'Healthy')).toHaveAttribute('data-tone', 'ok');
      expect(chip('staging', 'Degraded')).toHaveAttribute('data-tone', 'warning');
      expect(chip('local', 'Unreachable')).toHaveAttribute('data-tone', 'error');
      expect(chip('edge', 'Unknown')).toHaveAttribute('data-tone', 'neutral');
    });

    it('shows the default tag, the sub-line and the API server', async () => {
      await renderPage();
      expect(within(rowOf('production')).getByText('Default')).toBeInTheDocument();
      expect(within(rowOf('staging')).queryByText('Default')).toBeNull();
      expect(within(rowOf('production')).getByText('westeurope')).toBeInTheDocument();
      expect(within(rowOf('local')).getByText('westeurope, in-cluster')).toBeInTheDocument();
      // The API server column already says in-cluster, so the sub-line does not repeat it.
      expect(within(rowOf('edge')).getAllByText('in-cluster')).toHaveLength(1);
      expect(within(rowOf('production')).getByText('https://prod.example.com:6443')).toBeInTheDocument();
    });

    it('shows stacks per user and access in words', async () => {
      await renderPage();
      expect(within(rowOf('production')).getByText('10')).toBeInTheDocument();
      expect(within(rowOf('staging')).getByText('No limit')).toBeInTheDocument();
      expect(within(rowOf('edge')).getByText('4')).toBeInTheDocument();
      expect(within(rowOf('production')).getByText('Exec, port-forward')).toBeInTheDocument();
      expect(within(rowOf('staging')).getByText('Exec')).toBeInTheDocument();
      expect(within(rowOf('local')).getByText('Port-forward')).toBeInTheDocument();
      expect(within(rowOf('edge')).getByText('None')).toBeInTheDocument();
    });

    it('keeps the header when the list fails to load', async () => {
      (clusterService.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'));
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Clusters />
          </NotificationProvider>
        </MemoryRouter>
      );
      expect(await screen.findByText('Failed to load clusters')).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1, name: 'Clusters' })).toBeInTheDocument();
    });
  });
  describe('design A dialog (#836)', () => {
    const renderPage = async (list = mockClusters) => {
      (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(list);
      render(
        <MemoryRouter>
          <NotificationProvider>
            <Clusters />
          </NotificationProvider>
        </MemoryRouter>
      );
      await screen.findByText(list[0].name);
    };
    const section = (dialog: HTMLElement, name: string) =>
      within(dialog).getByRole('heading', { level: 3, name }).closest('section') as HTMLElement;

    it('groups the add dialog and has no default or delete control', async () => {
      const user = userEvent.setup();
      await renderPage();
      await user.click(screen.getByRole('button', { name: 'Add cluster' }));
      const dialog = await screen.findByRole('dialog', { name: 'Add cluster' });
      expect(within(dialog).getAllByRole('heading', { level: 3 }).map((h) => h.textContent))
        .toEqual(['Details', 'Connection', 'Limits', 'Access']);
      expect(within(section(dialog, 'Details')).getByRole('textbox', { name: /^name/i })).toBeInTheDocument();
      expect(within(section(dialog, 'Details')).getByRole('textbox', { name: /region/i })).toBeInTheDocument();
      const connection = section(dialog, 'Connection');
      const checks = within(connection).getAllByRole('checkbox');
      expect(checks[0]).toHaveAccessibleName(/in-cluster configuration/i);
      expect(within(connection).getByRole('textbox', { name: /kubeconfig data/i })).toBeInTheDocument();
      expect(within(connection).getByText(/Needs KUBECONFIG_ENCRYPTION_KEY on the server\. Without it, use a kubeconfig path\. It is never shown again\./)).toBeInTheDocument();
      expect(within(section(dialog, 'Limits')).getByRole('spinbutton', { name: /stacks per user/i })).toBeInTheDocument();
      expect(within(section(dialog, 'Limits')).getByRole('spinbutton', { name: /namespaces/i })).toBeInTheDocument();
      expect(within(section(dialog, 'Limits')).getAllByText('0 means no limit')).toHaveLength(2);
      expect(within(section(dialog, 'Access')).getByRole('checkbox', { name: 'Allow exec into pods' })).toBeInTheDocument();
      expect(within(section(dialog, 'Access')).getByRole('checkbox', { name: 'Allow port-forward' })).toBeInTheDocument();
      expect(within(dialog).queryByRole('checkbox', { name: /default/i })).toBeNull();
      expect(within(dialog).queryByRole('button', { name: 'Delete cluster' })).toBeNull();
      expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

      (clusterService.create as ReturnType<typeof vi.fn>).mockResolvedValue({});
      await user.type(within(dialog).getByRole('textbox', { name: /^name/i }), 'new');
      await user.click(within(dialog).getByRole('checkbox', { name: /in-cluster configuration/i }));
      await user.click(within(dialog).getByRole('button', { name: 'Add cluster' }));
      await waitFor(() => expect(clusterService.create).toHaveBeenCalled());
      expect((clusterService.create as ReturnType<typeof vi.fn>).mock.calls[0][0]).not.toHaveProperty('is_default');
    });

    it('titles the edit dialog with the name and keeps the stored kubeconfig', async () => {
      const user = userEvent.setup();
      (clusterService.update as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters[0]);
      await renderPage();
      await user.click(screen.getByRole('button', { name: 'Edit production' }));
      const dialog = await screen.findByRole('dialog', { name: 'Edit production' });
      const connection = section(dialog, 'Connection');
      expect(within(connection).getByText(/^Leave empty to keep the stored kubeconfig\. Needs KUBECONFIG_ENCRYPTION_KEY/)).toBeInTheDocument();
      expect(within(connection).getByText('Leave empty to keep the stored path.')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Delete cluster' })).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(clusterService.update).toHaveBeenCalled());
      const sent = (clusterService.update as ReturnType<typeof vi.fn>).mock.calls[0][1];
      expect(sent).not.toHaveProperty('is_default');
      expect(sent).not.toHaveProperty('kubeconfig_data');
      expect(sent).not.toHaveProperty('kubeconfig_path');
    });

    it('shows a failed delete in the edit dialog', async () => {
      const user = userEvent.setup();
      (clusterService.delete as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('409'));
      await renderPage();
      await user.click(screen.getByRole('button', { name: 'Edit staging' }));
      const dialog = await screen.findByRole('dialog', { name: 'Edit staging' });
      await user.click(within(dialog).getByRole('button', { name: 'Delete cluster' }));
      const confirm = await screen.findByRole('dialog', { name: 'Delete cluster' });
      await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete cluster' })).toBeNull());
      const edit = screen.getByRole('dialog', { name: 'Edit staging' });
      expect(within(edit).getByText(/Failed to delete cluster\. It may still have stacks\./)).toBeInTheDocument();
    });
  });
});
