import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import AuditLog from '../index';
import { localDayBoundary } from '../../../utils/localDates';

vi.mock('../../../api/client', () => ({
  auditService: {
    list: vi.fn(),
    export: vi.fn(),
  },
}));

const authState = { role: 'admin' };
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: '1', username: 'admin', role: authState.role, display_name: 'Admin' },
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

import { auditService } from '../../../api/client';

const mockAuditData = {
  data: [
    { id: '1', user_id: '1', username: 'admin', action: 'create', entity_type: 'stack_instance', entity_id: '123', details: 'Created instance', timestamp: '2024-01-01T00:00:00Z' },
    { id: '2', user_id: '1', username: 'admin', action: 'delete', entity_type: 'stack_template', entity_id: '456', details: 'Deleted template', timestamp: '2024-01-02T00:00:00Z' },
  ],
  total: 50,
  limit: 25,
  offset: 0,
};

describe('Audit Log Page', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    authState.role = 'admin';
  });

  it('shows the page header with its purpose', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);
    render(<MemoryRouter><AuditLog /></MemoryRouter>);
    expect(screen.getByRole('heading', { level: 1, name: 'Audit log' })).toBeInTheDocument();
    expect(screen.getByText('Every change made through the UI, the API and stackctl.')).toBeInTheDocument();
  });

  it('shows no export buttons to a devops user', async () => {
    authState.role = 'devops';
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);
    render(<MemoryRouter><AuditLog /></MemoryRouter>);
    await waitFor(() => expect(screen.queryByRole('progressbar')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /export/i })).not.toBeInTheDocument();
  });

  it('shows loading spinner initially', () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('displays audit log entries', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: [
        { id: '1', user_id: '1', username: 'admin', action: 'create', entity_type: 'stack_instance', entity_id: '123', details: 'Created instance', timestamp: '2024-01-01T00:00:00Z' },
      ],
      total: 1,
      limit: 25,
      offset: 0,
    });
    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('admin')).toBeInTheDocument();
      expect(screen.getByText('create')).toBeInTheDocument();
    });
  });

  it('shows error on failure', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('error'));
    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
  });

  it('shows the server message of a failed load', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 400, data: { error: 'Invalid end_date format (use YYYY-MM-DD or RFC3339)' } },
    });
    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to load audit logs (HTTP 400: Invalid end_date format (use YYYY-MM-DD or RFC3339))',
    );
  });

  it('shows empty state when no entries', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: [],
      total: 0,
      limit: 25,
      offset: 0,
    });
    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText(/no audit log entries found/i)).toBeInTheDocument();
    });
  });

  it('renders filter controls', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);

    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    expect(screen.getByLabelText('User')).toBeInTheDocument();
    expect(screen.getByLabelText('Entity type')).toBeInTheDocument();
    expect(screen.getByLabelText('Action')).toBeInTheDocument();
    const range = screen.getByRole('group', { name: 'Range' });
    for (const r of ['24 h', '7 days', '30 days', 'Custom']) {
      expect(within(range).getByRole('button', { name: r })).toHaveAttribute('aria-pressed', 'false');
    }
    expect(screen.getByRole('button', { name: 'Filters' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Filter' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('From')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('To')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Entity ID')).not.toBeInTheDocument();
    expect(auditService.list).toHaveBeenCalledWith(expect.not.objectContaining({ start_date: expect.anything() }));
  });

  it('puts every filter in the Filters dialog on a phone', async () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width'), media: query, onchange: null,
      addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;
    try {
      (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);
      const user = userEvent.setup();
      render(<MemoryRouter><AuditLog /></MemoryRouter>);
      expect(screen.queryByLabelText('User')).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Range' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Filters' }));
      const dialog = screen.getByRole('dialog', { name: 'Filters' });
      for (const l of ['User', 'Action', 'Entity type', 'Entity ID']) expect(within(dialog).getByLabelText(l)).toBeInTheDocument();
      expect(within(dialog).getByRole('group', { name: 'Range' })).toBeInTheDocument();
      // Full screen, so the four range buttons fit on a 320 px phone.
      expect(dialog).toHaveClass('MuiDialog-paperFullScreen');

      // The button counts the filters that are set in the dialog.
      await user.type(within(dialog).getByLabelText('User'), 'bob');
      await user.click(within(dialog).getByRole('button', { name: '7 days' }));
      await user.click(within(dialog).getByRole('button', { name: 'Done' }));
      expect(await screen.findByRole('button', { name: 'Filters (2)' })).toBeInTheDocument();
    } finally {
      window.matchMedia = original;
    }
  });

  it('handles pagination display', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);

    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    // Pagination should be rendered
    expect(screen.getByRole('combobox', { name: /rows per page/i })).toBeInTheDocument();
    expect(screen.getByText('1 to 25 of 50')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
  });

  it('applies a quick range', async () => {
    // Only Date is faked, so the chip and the test read the same clock.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 11, 0, 30));
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: '7 days' }));

    await waitFor(() => {
      expect(auditService.list).toHaveBeenCalledWith(
        expect.objectContaining({
          start_date: localDayBoundary('2026-12-04', false),
          end_date: localDayBoundary('2026-12-11', true),
        }),
      );
    });
    expect(screen.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'true');

    // The pressed button again clears the dates.
    await user.click(screen.getByRole('button', { name: '7 days' }));
    await waitFor(() => {
      expect(auditService.list).toHaveBeenLastCalledWith(expect.not.objectContaining({ start_date: expect.anything() }));
    });
    expect(auditService.list).toHaveBeenLastCalledWith(expect.not.objectContaining({ end_date: expect.anything() }));
    expect(screen.getByRole('button', { name: '7 days' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('sends typed dates as local day boundaries', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);
    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-04' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-11' } });

    await waitFor(() => {
      expect(auditService.list).toHaveBeenLastCalledWith(
        expect.objectContaining({
          start_date: localDayBoundary('2026-12-04', false),
          end_date: localDayBoundary('2026-12-11', true),
        }),
      );
    });
  });

  it('exports typed dates as local day boundaries', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);
    (auditService.export as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-04' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-11' } });
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));

    await waitFor(() => {
      expect(auditService.export).toHaveBeenCalledWith(
        expect.objectContaining({
          start_date: expect.stringMatching(/^2026-12-04T00:00:00[+-]\d{2}:\d{2}$/),
          end_date: expect.stringMatching(/^2026-12-11T23:59:59\.999999[+-]\d{2}:\d{2}$/),
        }),
        'csv',
      );
    });
  });

  it('shows the server message of a failed export', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);
    (auditService.export as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 400, data: new Blob([JSON.stringify({ error: 'Invalid start_date format (use YYYY-MM-DD or RFC3339)' })]) },
    });
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Export CSV' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Failed to export audit logs (HTTP 400: Invalid start_date format (use YYYY-MM-DD or RFC3339))',
    );
  });

  it('shows export button for admin users', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);

    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export JSON' })).toBeInTheDocument();
  });

  it('exports as JSON with the Export JSON button', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);
    (auditService.export as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Export JSON' }));

    await waitFor(() => {
      expect(auditService.export).toHaveBeenCalledWith(expect.any(Object), 'json');
    });
  });

  it('calls list with user ID filter', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    await user.type(screen.getByLabelText('User'), 'u123');

    await waitFor(() => {
      expect(auditService.list).toHaveBeenCalledWith(
        expect.objectContaining({ username: 'u123' }),
      );
    });
  });

  it('filters on entity type, entity ID and a lifecycle action', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    await user.click(screen.getByLabelText('Entity type'));
    await user.click(await screen.findByRole('option', { name: 'stack_instance' }));
    await user.click(screen.getByLabelText('Action'));
    await user.click(await screen.findByRole('option', { name: 'deploy' }));
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    await user.type(screen.getByLabelText('Entity ID'), 'inst-1');
    await user.click(screen.getByRole('button', { name: 'Done' }));

    await waitFor(() => {
      expect(auditService.list).toHaveBeenLastCalledWith(
        expect.objectContaining({ entity_type: 'stack_instance', action: 'deploy', entity_id: 'inst-1' }),
      );
    });
  });

  it('offers the operation actions and singular entity types as filter options', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    await user.click(screen.getByLabelText('Action'));
    for (const action of ['deploy', 'stop', 'clean', 'rollback', 'extend_ttl', 'invoke_action', 'publish', 'expired', 'port_forward', 'port_forward_end', 'exec', 'exec_end', 'add_member', 'remove_member']) {
      expect(await screen.findByRole('option', { name: action })).toBeInTheDocument();
    }
    await user.keyboard('{Escape}');

    await user.click(screen.getByLabelText('Entity type'));
    for (const entity of ['cluster', 'cleanup_policy', 'notification_channel', 'api_key', 'quota', 'team']) {
      expect(await screen.findByRole('option', { name: entity })).toBeInTheDocument();
    }
  });

  it('counts an Entity ID filter on the Filters button', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);
    const user = userEvent.setup();
    render(<MemoryRouter><AuditLog /></MemoryRouter>);
    await user.type(screen.getByLabelText('User'), 'bob');
    expect(screen.getByRole('button', { name: 'Filters' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    expect(screen.getByRole('dialog', { name: 'Filters' })).not.toHaveClass('MuiDialog-paperFullScreen');
    await user.type(screen.getByLabelText('Entity ID'), 'inst-1');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByRole('button', { name: 'Filters (1)' })).toBeInTheDocument();
  });

  it('passes the entity ID filter to the export', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockAuditData);
    (auditService.export as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <AuditLog />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Filters' }));
    await user.type(screen.getByLabelText('Entity ID'), 'inst-1');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(await screen.findByRole('button', { name: 'Export CSV' }));

    await waitFor(() => {
      expect(auditService.export).toHaveBeenCalledWith(
        expect.objectContaining({ entity_id: 'inst-1' }),
        'csv',
      );
    });
  });

  it('expands a row to show the details', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: [{ id: '9', user_id: '1', username: 'admin', action: 'update', entity_type: 'cluster', entity_id: 'c1',
        entity_name: 'prod', request_id: 'req-9', details: '{"changes":[{"field":"allow_exec","old":false,"new":true}]}',
        timestamp: '2024-01-01T00:00:00Z' }],
      total: 1, limit: 25, offset: 0,
    });
    const user = userEvent.setup();
    render(<MemoryRouter><AuditLog /></MemoryRouter>);
    await waitFor(() => expect(screen.getByText('prod')).toBeInTheDocument());
    expect(screen.queryByText('req-9')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /show details/i }));
    expect(await screen.findByText('req-9')).toBeInTheDocument();
    expect(screen.getByText('false to true')).toBeInTheDocument();
    expect(screen.getByText('Entity ID', { selector: 'dt' })).toBeInTheDocument();
    expect(screen.getByText('c1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide details' })).toHaveTextContent('Hide');
  });

  it('shows the entity as type and name, and the ID only without a name', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: [
        { id: '1', user_id: '1', username: 'admin', action: 'deploy', entity_type: 'stack_instance', entity_id: 'i-123',
          entity_name: 'hello', details: '', timestamp: '2024-01-01T00:00:00Z' },
        { id: '2', user_id: '1', username: 'admin', action: 'update', entity_type: 'cluster', entity_id: 'c-old',
          details: '', timestamp: '2024-01-01T00:00:00Z' },
      ],
      total: 2, limit: 25, offset: 0,
    });
    render(<MemoryRouter><AuditLog /></MemoryRouter>);
    await screen.findByText('hello');
    const rows = screen.getAllByRole('row').filter((r) => r.querySelector('button'));
    expect(rows[0]).toHaveTextContent('Stack hello');
    expect(rows[0]).not.toHaveTextContent('i-123');
    expect(rows[1]).toHaveTextContent('Cluster c-old');
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['When', 'User', 'Action', 'Entity', 'Details']);
    expect(screen.getByText('deploy').closest('.MuiChip-root')).toHaveAttribute('data-tone', 'info');
    expect(screen.getByText('update').closest('.MuiChip-root')).toBeNull();
  });

  it('offers the sign-in actions', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [], total: 0, limit: 25, offset: 0 });
    const user = userEvent.setup();
    render(<MemoryRouter><AuditLog /></MemoryRouter>);
    await user.click(screen.getByLabelText('Action'));
    for (const a of ['login', 'login_failed', 'oidc_login', 'logout', 'logout_all', 'refresh_reuse_revoked']) {
      expect(screen.getByRole('option', { name: a })).toBeInTheDocument();
    }
  });

  it('keeps a space inside the username and trims it when sent', async () => {
    (auditService.list as ReturnType<typeof vi.fn>).mockResolvedValue({ data: [], total: 0, limit: 25, offset: 0 });
    const user = userEvent.setup();
    render(<MemoryRouter><AuditLog /></MemoryRouter>);
    await user.type(screen.getByLabelText('User'), ' john doe ');
    await waitFor(() => {
      expect(auditService.list).toHaveBeenLastCalledWith(expect.objectContaining({ username: 'john doe' }));
    });
  });
});
