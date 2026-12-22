import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import OrphanedNamespaces from '../index';
import { NotificationProvider } from '../../../../context/NotificationContext';

vi.mock('../../../../api/client', () => ({
  adminService: {
    listOrphanedNamespaces: vi.fn(),
    deleteOrphanedNamespace: vi.fn(),
  },
  clusterService: {
    list: vi.fn(),
  },
}));

vi.mock('../../../../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

import { adminService, clusterService } from '../../../../api/client';
import { timeAgo } from '../../../../utils/timeAgo';
import { useAuth } from '../../../../context/AuthContext';

const adminUser = {
  id: '1',
  username: 'admin',
  role: 'admin',
  display_name: 'Admin User',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

const mockOrphaned = [
  {
    name: 'stack-orphan-bob',
    created_at: '2026-01-15T10:00:00Z',
    phase: 'Active',
    resource_counts: { pods: 2, deployments: 1, services: 1 },
    helm_releases: ['nginx', 'redis'],
    managed: true,
  },
  {
    name: 'stack-old-alice',
    created_at: '2025-12-01T08:00:00Z',
    phase: 'Active',
    resource_counts: { pods: 0, deployments: 0, services: 0 },
    helm_releases: [],
    managed: true,
  },
];

/** Types the name in the open delete dialog and confirms. */
const confirmDelete = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  const dialog = screen.getByRole('dialog', { name: 'Delete namespace' });
  await user.type(within(dialog).getByLabelText(`Type "${name}" to confirm`), name);
  await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
};

const renderPage = () =>
  render(
    <MemoryRouter>
      <NotificationProvider>
        <OrphanedNamespaces />
      </NotificationProvider>
    </MemoryRouter>
  );

describe('OrphanedNamespaces Page', () => {
  beforeEach(() => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: adminUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'c1', name: 'kvk-dev', is_default: true },
      { id: 'c2', name: 'other', is_default: false },
    ]);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders loading spinner initially', () => {
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockReturnValue(
      new Promise(() => {})
    );

    render(
      <MemoryRouter>
        <NotificationProvider>
          <OrphanedNamespaces />
        </NotificationProvider>
      </MemoryRouter>
    );

    expect(screen.getByRole('progressbar')).toBeTruthy();
  });

  it('renders orphaned namespaces in a table', async () => {
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockOrphaned);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <OrphanedNamespaces />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('stack-orphan-bob')).toBeTruthy();
    });

    expect(screen.getByText('stack-old-alice')).toBeTruthy();
    expect(screen.getByText('nginx, redis')).toBeTruthy();
  });

  it('shows empty state when no orphaned namespaces exist', async () => {
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <OrphanedNamespaces />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 2, name: 'No orphaned namespaces found' })).toBeTruthy();
    });
  });

  it('shows error state when fetch fails', async () => {
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('Network error')
    );

    render(
      <MemoryRouter>
        <NotificationProvider>
          <OrphanedNamespaces />
        </NotificationProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Failed to load orphaned namespaces')).toBeTruthy();
    });
  });

  it('shows access denied for non-admin users', () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: { ...adminUser, role: 'user' },
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <MemoryRouter>
        <NotificationProvider>
          <OrphanedNamespaces />
        </NotificationProvider>
      </MemoryRouter>
    );

    expect(screen.getByText(/Admin role required/)).toBeTruthy();
  });

  it('requests details and shows zero counts as 0', async () => {
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue([mockOrphaned[1]]);
    renderPage();

    const row = (await screen.findByText('stack-old-alice')).closest('tr') as HTMLElement;
    expect(adminService.listOrphanedNamespaces).toHaveBeenCalledWith();
    expect(within(row).getAllByText('0')).toHaveLength(3);
    expect(within(row).queryByText('-')).toBeNull();
  });

  it('treats helm_releases null and resource_counts null as empty (rc.2 crash)', async () => {
    // Exact payload of the live API for a namespace without Helm releases.
    const payload = JSON.parse(
      '[{"created_at":"2026-10-09T12:00:00Z","name":"stack-retest2-se-stackctl-tester","phase":"Active",'
      + '"helm_releases":null,"resource_counts":{"pods":0,"deployments":0,"services":0},"managed":true},'
      + '{"created_at":"2026-10-09T12:00:00Z","name":"stack-nocounts","phase":"Active",'
      + '"helm_releases":null,"resource_counts":null,"managed":true}]',
    );
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(payload);
    const user = userEvent.setup();
    renderPage();

    const row = (await screen.findByText('stack-retest2-se-stackctl-tester')).closest('tr') as HTMLElement;
    expect(within(row).getAllByText('0')).toHaveLength(3);
    expect(within(row).getByText('None')).toBeTruthy();
    const noCounts = screen.getByText('stack-nocounts').closest('tr') as HTMLElement;
    expect(within(noCounts).getAllByText('-')).toHaveLength(3);

    await user.click(screen.getByRole('button', { name: 'Delete stack-retest2-se-stackctl-tester' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete namespace' });
    expect(within(dialog).queryByText(/Helm releases/)).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeTruthy();
  });

  it('removes the row after a successful delete without a refetch', async () => {
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockOrphaned);
    (adminService.deleteOrphanedNamespace as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Delete stack-orphan-bob' }));
    await confirmDelete(user, 'stack-orphan-bob');

    await waitFor(() => {
      expect(screen.queryByText('stack-orphan-bob')).toBeNull();
    });
    expect(adminService.deleteOrphanedNamespace).toHaveBeenCalledWith('stack-orphan-bob', undefined);
    expect(adminService.listOrphanedNamespaces).toHaveBeenCalledTimes(1);
    expect(screen.getByText('stack-old-alice')).toBeTruthy();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toHaveFocus());
  });

  it('keeps the row and shows an error when the delete fails', async () => {
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockOrphaned);
    (adminService.deleteOrphanedNamespace as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Delete stack-orphan-bob' }));
    await confirmDelete(user, 'stack-orphan-bob');

    expect(await screen.findByText('Failed to delete namespace "stack-orphan-bob"')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(screen.getByRole('region', { name: 'Managed by Stack Manager, no stack' })).getByText('stack-orphan-bob')).toBeTruthy();
  });

  it('lists unmanaged namespaces apart and requires the full name to delete one', async () => {
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue([
      mockOrphaned[0],
      { ...mockOrphaned[1], name: 'stack-foreign-team', managed: false },
    ]);
    (adminService.deleteOrphanedNamespace as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderPage();

    const unmanagedTable = await screen.findByRole('region', { name: 'Unmanaged' });
    expect(within(unmanagedTable).getByText('stack-foreign-team')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Managed by Stack Manager, no stack' })).queryByText('stack-foreign-team')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Delete stack-foreign-team' }));
    const confirmButton = screen.getByRole('button', { name: 'Delete' });
    expect(confirmButton).toBeDisabled();

    const input = screen.getByLabelText('Type "stack-foreign-team" to confirm');
    await user.type(input, 'stack-foreign');
    expect(confirmButton).toBeDisabled();
    await user.type(input, '-team');
    expect(confirmButton).toBeEnabled();

    await user.click(confirmButton);
    await waitFor(() => {
      expect(adminService.deleteOrphanedNamespace).toHaveBeenCalledWith('stack-foreign-team', 'stack-foreign-team');
    });
  });

  it('shows Deleting and no Delete action for a terminating namespace', async () => {
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...mockOrphaned[0], phase: 'Terminating' },
      mockOrphaned[1],
    ]);
    renderPage();

    const row = (await screen.findByText('stack-orphan-bob')).closest('tr') as HTMLElement;
    expect(within(row).getByText('Deleting')).toBeTruthy();
    expect(within(row).queryByRole('button')).toBeNull();
    expect(within(row).getByText('Terminating').closest('[data-tone]')).toHaveAttribute('data-tone', 'neutral');
    const active = screen.getByText('stack-old-alice').closest('tr') as HTMLElement;
    expect(within(active).getByText('Active').closest('[data-tone]')).toHaveAttribute('data-tone', 'ok');
  });

  it('shows the API error text for a 409 and keeps the row', async () => {
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockOrphaned);
    (adminService.deleteOrphanedNamespace as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 409, data: { error: 'Namespace is not orphaned — a matching stack instance exists' } },
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Delete stack-orphan-bob' }));
    await confirmDelete(user, 'stack-orphan-bob');

    expect(await screen.findByText(
      'Failed to delete namespace "stack-orphan-bob": Namespace is not orphaned — a matching stack instance exists',
    )).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(screen.getByRole('region', { name: 'Managed by Stack Manager, no stack' })).getByText('stack-orphan-bob')).toBeTruthy();
  });

  it('shows the API error text for a 404 and removes the row', async () => {
    (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockOrphaned);
    (adminService.deleteOrphanedNamespace as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 404, data: { error: 'Namespace not found' } },
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Delete stack-orphan-bob' }));
    await confirmDelete(user, 'stack-orphan-bob');

    expect(await screen.findByText('Failed to delete namespace "stack-orphan-bob": Namespace not found')).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Delete stack-orphan-bob' })).toBeNull();
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toHaveFocus());
  });

  describe('design A (#839)', () => {
    it('shows the header with the purpose and the default cluster, and no breadcrumb', async () => {
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockOrphaned);
      renderPage();

      expect(screen.getByRole('heading', { level: 1, name: 'Orphaned namespaces' })).toBeTruthy();
      expect(screen.getByText('Namespaces named stack-… that no stack owns. Usually left behind by a failed delete.')).toBeTruthy();
      expect(await screen.findByText('Cluster: kvk-dev')).toBeTruthy();
      expect(screen.queryByRole('navigation', { name: /breadcrumb/i })).toBeNull();
    });

    it('leaves out the cluster when none is default', async () => {
      (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 'c2', name: 'other', is_default: false }]);
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockOrphaned);
      renderPage();

      expect(await screen.findByText('stack-orphan-bob')).toBeTruthy();
      expect(screen.queryByText(/^Cluster:/)).toBeNull();
    });

    it('leaves out the cluster and shows no error when the cluster list fails', async () => {
      (clusterService.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('down'));
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockOrphaned);
      renderPage();

      expect(await screen.findByText('stack-orphan-bob')).toBeTruthy();
      expect(screen.queryByText(/^Cluster:/)).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('shows each list in its own section with its sentence', async () => {
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockOrphaned[0],
        { ...mockOrphaned[1], name: 'stack-foreign-team', managed: false },
      ]);
      renderPage();

      const managed = await screen.findByRole('region', { name: 'Managed by Stack Manager, no stack' });
      expect(within(managed).getByText('stack-orphan-bob')).toBeTruthy();
      expect(screen.getByRole('heading', { level: 2, name: 'Managed by Stack Manager, no stack' })).toBeTruthy();
      expect(screen.getByText('Carries the managed-by label. Safe to delete once you have checked nobody uses it.')).toBeTruthy();
      expect(screen.getByRole('heading', { level: 2, name: 'Unmanaged' })).toBeTruthy();
      expect(screen.getByText('Has the stack- prefix but not our label: another team or tool may own it.')).toBeTruthy();
    });

    it('does not show a section with no rows', async () => {
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockOrphaned);
      renderPage();

      expect(await screen.findByRole('region', { name: 'Managed by Stack Manager, no stack' })).toBeTruthy();
      expect(screen.queryByRole('heading', { name: 'Unmanaged' })).toBeNull();
    });

    it('shows the load error without the empty state', async () => {
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));
      renderPage();

      expect(await screen.findByText('Failed to load orphaned namespaces')).toBeTruthy();
      expect(screen.queryByText(/No orphaned namespaces found/)).toBeNull();
    });

    it('loads the cluster list once, not on each Refresh', async () => {
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockOrphaned);
      const user = userEvent.setup();
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Refresh' }));
      await waitFor(() => expect(adminService.listOrphanedNamespaces).toHaveBeenCalledTimes(2));
      expect(clusterService.list).toHaveBeenCalledTimes(1);
    });

    it('clears the rows when a Refresh fails', async () => {
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce(mockOrphaned)
        .mockRejectedValueOnce(new Error('boom'));
      const user = userEvent.setup();
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Refresh' }));
      expect(await screen.findByText('Failed to load orphaned namespaces')).toBeTruthy();
      expect(screen.queryByText('stack-orphan-bob')).toBeNull();
    });

    it('shows the age as relative time in a time element', async () => {
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue([mockOrphaned[0]]);
      renderPage();

      const row = (await screen.findByText('stack-orphan-bob')).closest('tr') as HTMLElement;
      const time = row.querySelector('time');
      expect(time).toHaveAttribute('datetime', mockOrphaned[0].created_at);
      expect(time).toHaveTextContent(timeAgo(mockOrphaned[0].created_at));
    });

    it('names the columns, with Actions as the last header', async () => {
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockOrphaned);
      renderPage();

      const region = await screen.findByRole('region', { name: 'Managed by Stack Manager, no stack' });
      const headers = within(region).getAllByRole('columnheader').map((h) => h.textContent);
      expect(headers).toEqual(['Namespace', 'Age', 'Phase', 'Pods', 'Deployments', 'Services', 'Helm releases', 'Actions']);
    });
  });

  describe('design A delete (#839)', () => {
    it('needs the typed name for a managed namespace too', async () => {
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockOrphaned);
      const user = userEvent.setup();
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Delete stack-orphan-bob' }));
      const dialog = screen.getByRole('dialog', { name: 'Delete namespace' });
      const confirm = within(dialog).getByRole('button', { name: 'Delete' });
      expect(confirm).toBeDisabled();
      await user.type(within(dialog).getByLabelText('Type "stack-orphan-bob" to confirm'), 'stack-orphan-bob');
      expect(confirm).toBeEnabled();
    });

    it('names the Helm releases and says it cannot be undone', async () => {
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockOrphaned);
      const user = userEvent.setup();
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Delete stack-orphan-bob' }));
      const dialog = screen.getByRole('dialog', { name: 'Delete namespace' });
      expect(dialog).toHaveTextContent('Delete stack-orphan-bob? Its Helm releases nginx, redis are uninstalled first. You cannot undo this.');
    });

    it('uses the singular for one Helm release', async () => {
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue([
        { ...mockOrphaned[0], helm_releases: ['web'] },
      ]);
      const user = userEvent.setup();
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Delete stack-orphan-bob' }));
      expect(screen.getByRole('dialog', { name: 'Delete namespace' })).toHaveTextContent(
        'Delete stack-orphan-bob? Its Helm release web is uninstalled first. You cannot undo this.',
      );
    });

    it('says when Stack Manager did not create the namespace', async () => {
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue([
        { ...mockOrphaned[1], name: 'stack-foreign-team', managed: false },
      ]);
      const user = userEvent.setup();
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Delete stack-foreign-team' }));
      expect(screen.getByRole('dialog', { name: 'Delete namespace' })).toHaveTextContent(
        'Delete stack-foreign-team? Stack Manager did not create this namespace. You cannot undo this.',
      );
    });

    it('disables confirm while the delete runs and lets Cancel close the dialog', async () => {
      (adminService.listOrphanedNamespaces as ReturnType<typeof vi.fn>).mockResolvedValue(mockOrphaned);
      let finish: () => void = () => {};
      (adminService.deleteOrphanedNamespace as ReturnType<typeof vi.fn>).mockReturnValue(
        new Promise<void>((resolve) => { finish = resolve; }),
      );
      const user = userEvent.setup();
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Delete stack-orphan-bob' }));
      await confirmDelete(user, 'stack-orphan-bob');
      const dialog = screen.getByRole('dialog', { name: 'Delete namespace' });
      expect(within(dialog).getByRole('button', { name: 'Delete' })).toBeDisabled();
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

      finish();
      expect(await screen.findByText('Namespace "stack-orphan-bob" deleted successfully')).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete stack-orphan-bob' })).toBeNull());
    });
  });
});
