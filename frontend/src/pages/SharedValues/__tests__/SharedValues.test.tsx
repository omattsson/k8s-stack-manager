import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import SharedValuesPage from '../index';
import { NotificationProvider } from '../../../context/NotificationContext';

vi.mock('../../../api/client', () => ({
  clusterService: {
    list: vi.fn(),
  },
  sharedValuesService: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}));

import { clusterService, sharedValuesService } from '../../../api/client';

const mockClusters = [
  {
    id: 'c1',
    name: 'production',
    description: 'Production cluster',
    api_server_url: 'https://prod.example.com:6443',
    region: 'westeurope',
    health_status: 'healthy' as const,
    is_default: true,
    max_namespaces: 50,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
];

const mockSharedValues = [
  {
    id: 'sv1',
    cluster_id: 'c1',
    name: 'Base Config',
    description: 'Base configuration values',
    values: 'global:\n  env: production',
    priority: 0,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-15T00:00:00Z',
  },
  {
    id: 'sv2',
    cluster_id: 'c1',
    name: 'Monitoring Override',
    description: 'Monitoring settings',
    values: 'monitoring:\n  enabled: true',
    priority: 10,
    created_at: '2026-01-02T00:00:00Z',
    updated_at: '2026-01-16T00:00:00Z',
  },
];

const renderPage = async (list: typeof mockSharedValues = mockSharedValues) => {
  (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
  (sharedValuesService.list as ReturnType<typeof vi.fn>).mockResolvedValue(list);
  render(
    <MemoryRouter>
      <NotificationProvider>
        <SharedValuesPage />
      </NotificationProvider>
    </MemoryRouter>,
  );
  if (list.length) await screen.findByText(list[0].name);
};

describe('SharedValues Page', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders loading spinner initially', () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));

    render(
      <MemoryRouter>
        <NotificationProvider>
          <SharedValuesPage />
        </NotificationProvider>
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Shared values' })).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('renders table with shared values on success', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (sharedValuesService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockSharedValues);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <SharedValuesPage />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Base Config')).toBeInTheDocument();
    });

    expect(screen.getByText('Monitoring Override')).toBeInTheDocument();
    expect(screen.getByText('Base configuration values')).toBeInTheDocument();
    expect(screen.getByText('Monitoring settings')).toBeInTheDocument();

    // Verify priority column values
    const rows = screen.getAllByRole('row');
    // Header row + 2 data rows
    expect(rows).toHaveLength(3);

    // Check priority ordering (0 before 10)
    const firstDataRow = rows[1];
    expect(within(firstDataRow).getByText('0')).toBeInTheDocument();
    expect(within(firstDataRow).getByText('Base Config')).toBeInTheDocument();
  });

  it('opens create dialog and submits', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (sharedValuesService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (sharedValuesService.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'sv-new',
      cluster_id: 'c1',
      name: 'New Config',
      description: 'New desc',
      values: 'key: value',
      priority: 5,
      created_at: '2026-03-21T00:00:00Z',
      updated_at: '2026-03-21T00:00:00Z',
    });

    render(
      <MemoryRouter>
        <NotificationProvider>
          <SharedValuesPage />
        </NotificationProvider>
      </MemoryRouter>,
    );

    // Wait for loading to finish
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 2, name: 'No shared values on production' })).toBeInTheDocument();
    });

    // Click Add button
    await user.click(screen.getAllByRole('button', { name: 'Add shared values' })[0]);

    // Dialog should be open
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Fill in the form using fireEvent.change (faster than userEvent.type for long strings)
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'New Config' } });
    fireEvent.change(screen.getByLabelText(/Description/), { target: { value: 'New desc' } });
    fireEvent.change(screen.getByLabelText(/Priority/), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText(/Values \(YAML\)/), { target: { value: 'key: value' } });

    // After filling, re-mock list to return the new item
    (sharedValuesService.list as ReturnType<typeof vi.fn>).mockResolvedValue([{
      id: 'sv-new',
      cluster_id: 'c1',
      name: 'New Config',
      description: 'New desc',
      values: 'key: value',
      priority: 5,
      created_at: '2026-03-21T00:00:00Z',
      updated_at: '2026-03-21T00:00:00Z',
    }]);

    // Click Save
    await user.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => {
      expect(sharedValuesService.create).toHaveBeenCalledWith('c1', {
        name: 'New Config',
        description: 'New desc',
        priority: 5,
        values: 'key: value',
      });
    });
  });

  it('shows error alert on API failure', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network error'));

    render(
      <MemoryRouter>
        <NotificationProvider>
          <SharedValuesPage />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Failed to load clusters')).toBeInTheDocument();
    });
  });

  it('opens edit dialog with pre-filled form', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (sharedValuesService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockSharedValues);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <SharedValuesPage />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Base Config')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /edit base config/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Base Config')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Base configuration values')).toBeInTheDocument();
  });

  it('shows delete confirmation dialog and deletes', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (sharedValuesService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockSharedValues);
    (sharedValuesService.delete as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <SharedValuesPage />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('Base Config')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /delete base config/i }));
    expect(screen.getByRole('dialog', { name: 'Delete shared values' })).toHaveTextContent('Delete Base Config? Stacks on production no longer get these values at their next deploy.');

    // Re-mock for post-delete refresh
    (sharedValuesService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await user.click(screen.getByRole('button', { name: /^delete$/i }));

    await waitFor(() => {
      expect(sharedValuesService.delete).toHaveBeenCalledWith('c1', 'sv1');
    });
  });

  it('shows validation error for empty name on save', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (sharedValuesService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <SharedValuesPage />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 2, name: 'No shared values on production' })).toBeInTheDocument();
    });

    await user.click(screen.getAllByRole('button', { name: 'Add shared values' })[0]);
    // Submit without name
    await user.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => {
      expect(screen.getByText('Name is required')).toBeInTheDocument();
    });
  });

  it('shows validation error for invalid priority', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (sharedValuesService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <SharedValuesPage />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 2, name: 'No shared values on production' })).toBeInTheDocument();
    });

    await user.click(screen.getAllByRole('button', { name: 'Add shared values' })[0]);
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Test' } });
    fireEvent.change(screen.getByLabelText(/Priority/), { target: { value: 'abc' } });
    await user.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => {
      expect(screen.getByText('Priority must be a number')).toBeInTheDocument();
    });
  });

  it('shows error when save fails', async () => {
    const user = userEvent.setup();
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockClusters);
    (sharedValuesService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (sharedValuesService.create as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('fail'));

    render(
      <MemoryRouter>
        <NotificationProvider>
          <SharedValuesPage />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 2, name: 'No shared values on production' })).toBeInTheDocument();
    });

    await user.click(screen.getAllByRole('button', { name: 'Add shared values' })[0]);
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'Test Config' } });
    fireEvent.change(screen.getByLabelText(/Values \(YAML\)/), { target: { value: 'key: val' } });
    await user.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => {
      expect(screen.getByText('Failed to save shared values')).toBeInTheDocument();
    });
  });

  it('shows info message when no clusters exist', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <NotificationProvider>
          <SharedValuesPage />
        </NotificationProvider>
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByText('No clusters registered. Add a cluster first.')).toBeInTheDocument();
    });
  });
  describe('design A (#837)', () => {
    const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;

    it('shows the page header without a breadcrumb', async () => {
      await renderPage();
      expect(screen.getByRole('heading', { level: 1, name: 'Shared values' })).toBeInTheDocument();
      expect(screen.getByText("Values merged into every stack on a cluster, before the stack's own values. Lower priority applies first.")).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add shared values' })).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: 'Cluster' })).toBeInTheDocument();
      expect(screen.queryByRole('navigation')).toBeNull();
    });

    it('shows the secrets note', async () => {
      await renderPage();
      expect(screen.getByTestId('note')).toHaveTextContent(
        'Every user can read shared values in exported and compared stack values. Keep secrets in Kubernetes Secrets.',
      );
    });

    it('shows the columns in a labelled region', async () => {
      await renderPage();
      const region = screen.getByRole('region', { name: 'Shared values' });
      expect(within(region).getAllByRole('columnheader').map((h) => h.textContent))
        .toEqual(['Priority', 'Name', 'Values', 'Updated', 'Actions']);
    });

    it('shows the description under the name and the date only', async () => {
      await renderPage();
      expect(within(rowOf('Base Config')).getByText('Base configuration values')).toBeInTheDocument();
      const date = new Date('2026-01-15T00:00:00Z').toLocaleDateString();
      expect(within(rowOf('Base Config')).getByText(date)).toBeInTheDocument();
      expect(within(rowOf('Base Config')).queryByText(new Date('2026-01-15T00:00:00Z').toLocaleString())).toBeNull();
    });

    it('orders by priority, lowest first', async () => {
      await renderPage([mockSharedValues[1], mockSharedValues[0]]);
      const rows = within(screen.getByRole('region', { name: 'Shared values' })).getAllByRole('row');
      expect(within(rows[1]).getByText('Base Config')).toBeInTheDocument();
      expect(within(rows[2]).getByText('Monitoring Override')).toBeInTheDocument();
    });

    it('names the cluster in the empty state', async () => {
      const user = userEvent.setup();
      await renderPage([]);
      expect(await screen.findByRole('heading', { level: 2, name: 'No shared values on production' })).toBeInTheDocument();
      expect(screen.getByText('Shared values suit settings every stack needs, such as the ingress class.')).toBeInTheDocument();
      const adds = screen.getAllByRole('button', { name: 'Add shared values' });
      expect(adds).toHaveLength(2);
      await user.click(adds[1]);
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });

    it('has text row actions', async () => {
      await renderPage();
      expect(screen.getByRole('button', { name: 'Edit Base Config' })).toHaveTextContent('Edit');
      expect(screen.getByRole('button', { name: 'Delete Base Config' })).toHaveTextContent('Delete');
    });

    it('keeps the rows mounted on refresh and focuses Edit after a save', async () => {
      const user = userEvent.setup();
      (sharedValuesService.update as ReturnType<typeof vi.fn>).mockResolvedValue(mockSharedValues[0]);
      await renderPage();
      const before = rowOf('Base Config');
      await user.click(screen.getByRole('button', { name: 'Edit Base Config' }));
      const dialog = await screen.findByRole('dialog');
      let release: (v: typeof mockSharedValues) => void = () => {};
      (sharedValuesService.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise((r) => { release = r; }));
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(sharedValuesService.list).toHaveBeenCalledTimes(2));
      // While the refresh runs, the row stays.
      expect(before).toBeInTheDocument();
      release(mockSharedValues);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Edit Base Config' })).toHaveFocus());
      expect(rowOf('Base Config')).toBe(before);
    });
  });
  describe('design A values and dialogs (#837)', () => {
    const long = {
      ...mockSharedValues[1], id: 'sv3', name: 'Long', priority: 20,
      values: ['l1: 1', 'l2: 2', 'l3: 3', 'l4: 4', 'l5: 5', 'l6: 6', 'l7: 7', 'l8: 8'].join('\n'),
    };
    const empty = { ...mockSharedValues[1], id: 'sv4', name: 'Empty', priority: 30, values: '' };
    const all = [...mockSharedValues, long, empty];

    it('shows the values inline in a focusable region, without a tooltip', async () => {
      const user = userEvent.setup();
      await renderPage(all);
      const region = screen.getByRole('region', { name: 'Values of Base Config' });
      expect(region).toHaveTextContent('global:\n  env: production', { normalizeWhitespace: false });
      expect(region).toHaveAttribute('tabindex', '0');
      await user.hover(region);
      expect(screen.queryByRole('tooltip')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Show all Base Config' })).toBeNull();
    });

    it('shows the first 5 lines of long values and a Show all toggle', async () => {
      const user = userEvent.setup();
      await renderPage(all);
      const region = screen.getByRole('region', { name: 'Values of Long' });
      expect(region).toHaveTextContent('l5: 5');
      expect(region).not.toHaveTextContent('l6: 6');
      const toggle = screen.getByRole('button', { name: 'Show all Long' });
      expect(toggle).toHaveTextContent('Show all');
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(toggle).toHaveAttribute('aria-controls', region.id);
      await user.click(toggle);
      expect(region).toHaveTextContent('l8: 8');
      const less = screen.getByRole('button', { name: 'Show less Long' });
      expect(less).toHaveAttribute('aria-expanded', 'true');
      expect(less).toHaveTextContent('Show less');
    });

    it('shows None for empty values', async () => {
      await renderPage(all);
      const row = screen.getByText('Empty').closest('tr') as HTMLElement;
      expect(within(row).getByText('None')).toBeInTheDocument();
      expect(within(row).queryByRole('region')).toBeNull();
    });

    it('titles the add and edit dialogs', async () => {
      const user = userEvent.setup();
      await renderPage(all);
      await user.click(screen.getByRole('button', { name: 'Add shared values' }));
      expect(await screen.findByRole('dialog', { name: 'Add shared values' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await user.click(screen.getByRole('button', { name: 'Edit Base Config' }));
      const dialog = await screen.findByRole('dialog', { name: 'Edit Base Config' });
      expect(within(dialog).getByText('Lower priority applies first. A higher priority overrides it.')).toBeInTheDocument();
    });

    it('deletes after the confirm and focuses Add shared values', async () => {
      const user = userEvent.setup();
      (sharedValuesService.delete as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
      await renderPage(all);
      await user.click(screen.getByRole('button', { name: 'Delete Base Config' }));
      const confirm = await screen.findByRole('dialog', { name: 'Delete shared values' });
      (sharedValuesService.list as ReturnType<typeof vi.fn>).mockResolvedValue([mockSharedValues[1]]);
      await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(sharedValuesService.delete).toHaveBeenCalledWith('c1', 'sv1'));
      await waitFor(() => expect(screen.queryByText('Base Config')).toBeNull());
      await waitFor(() => expect(screen.getByRole('button', { name: 'Add shared values' })).toHaveFocus());
    });

    it('keeps the row when the delete fails', async () => {
      const user = userEvent.setup();
      (sharedValuesService.delete as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'));
      await renderPage(all);
      await user.click(screen.getByRole('button', { name: 'Delete Base Config' }));
      const confirm = await screen.findByRole('dialog', { name: 'Delete shared values' });
      await user.click(within(confirm).getByRole('button', { name: 'Delete' }));
      expect(await screen.findByText('Failed to delete shared values')).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.getByText('Base Config')).toBeInTheDocument();
    });

    it('keeps the confirm open and busy while the delete runs, and keeps the name while it closes', async () => {
      const user = userEvent.setup();
      let finish: () => void = () => {};
      (sharedValuesService.delete as ReturnType<typeof vi.fn>).mockReturnValue(new Promise<void>((r) => { finish = r; }));
      await renderPage(all);
      await user.click(screen.getByRole('button', { name: 'Delete Base Config' }));
      const confirm = await screen.findByRole('dialog', { name: 'Delete shared values' });
      const message = within(confirm).getByText('Base Config', { selector: 'strong' });
      const deleteButton = within(confirm).getByRole('button', { name: 'Delete' });
      await user.click(deleteButton);
      expect(deleteButton).toBeDisabled();
      expect(screen.getByRole('dialog', { name: 'Delete shared values' })).toBeInTheDocument();
      finish();
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(message).toHaveTextContent('Base Config');
    });

    it('keeps the edit title while the dialog closes', async () => {
      const user = userEvent.setup();
      (sharedValuesService.update as ReturnType<typeof vi.fn>).mockResolvedValue(mockSharedValues[0]);
      await renderPage(all);
      await user.click(screen.getByRole('button', { name: 'Edit Base Config' }));
      const dialog = await screen.findByRole('dialog', { name: 'Edit Base Config' });
      const title = within(dialog).getByRole('heading', { name: 'Edit Base Config' });
      await user.click(within(dialog).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(title).toHaveTextContent('Edit Base Config');
    });
  });
});
