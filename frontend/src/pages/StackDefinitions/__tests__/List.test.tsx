import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import List from '../List';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock('../../../api/client', () => ({
  definitionService: {
    listAll: vi.fn(),
    delete: vi.fn(),
    importDefinition: vi.fn(),
    exportDefinition: vi.fn(),
    checkUpgrade: vi.fn(),
  },
  templateService: {
    listAll: vi.fn().mockResolvedValue([]),
  },
  favoriteService: {
    list: vi.fn().mockResolvedValue([]),
  },
}));

const mockShowSuccess = vi.fn();
const mockShowError = vi.fn();
vi.mock('../../../context/NotificationContext', () => ({
  useNotification: () => ({
    showSuccess: mockShowSuccess,
    showError: mockShowError,
    showWarning: vi.fn(),
    showInfo: vi.fn(),
  }),
}));

const mockAuth = { role: 'admin' };
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: '1', username: 'admin', role: mockAuth.role, display_name: 'Admin' },
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

import { definitionService, templateService } from '../../../api/client';

const mockDefinitions = [
  {
    id: '1', name: 'My Stack', description: 'My description', default_branch: 'master',
    owner_id: '1', created_at: '2024-01-01T00:00:00Z', updated_at: '2024-01-01T00:00:00Z',
  },
  {
    id: '2', name: 'API Stack', description: 'Backend services', default_branch: 'main',
    owner_id: '1', source_template_id: 'tpl1', created_at: '2024-02-01T00:00:00Z', updated_at: '2024-02-01T00:00:00Z',
  },
];

describe('Stack Definitions List', () => {
  beforeEach(() => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
  });

  afterEach(() => {
    vi.clearAllMocks();
    mockAuth.role = 'admin';
  });

  it('hides Create Definition and Import for a user without devops role', async () => {
    mockAuth.role = 'user';
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Stack')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /create definition/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /import/i })).not.toBeInTheDocument();
  });

  it('shows loading spinner initially', () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('displays definitions in a table', async () => {
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Stack')).toBeInTheDocument();
    });
    expect(screen.getByText('API Stack')).toBeInTheDocument();
  });

  it('loads all definitions and all templates for the update check', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      ...mockDefinitions[1],
      id: `def-${i}`,
      name: `Definition ${String(i).padStart(2, '0')}`,
      source_template_id: i === 29 ? 'tpl-late' : undefined,
      source_template_version: i === 29 ? '1.0.0' : undefined,
    }));
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(many);
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'tpl-late', name: 'Late Template', version: '2.0.0' },
    ]);
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Definition 29')).toBeInTheDocument();
    });
    expect(screen.getByText('Update available')).toBeInTheDocument();
    expect(definitionService.listAll).toHaveBeenCalledTimes(1);
    expect(templateService.listAll).toHaveBeenCalledTimes(1);
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it('shows the chart count from the list response', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...mockDefinitions[0], chart_count: 8 },
      { ...mockDefinitions[1], chart_count: 0, owner_username: 'alice', instance_count: 3 },
    ]);
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    const firstRow = (await screen.findByText('My Stack')).closest('tr') as HTMLElement;
    expect(within(firstRow).getByText('8')).toBeInTheDocument();
    const secondRow = screen.getByText('API Stack').closest('tr') as HTMLElement;
    expect(within(secondRow).getByText('0')).toBeInTheDocument();
    expect(within(secondRow).queryByText('—')).not.toBeInTheDocument();
  });

  it('shows Import button', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /import/i })).toBeInTheDocument();
    });
  });

  it('shows error on failure', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('error'));
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
  });

  it('shows Create Definition button', async () => {
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Stack')).toBeInTheDocument();
    });
    const createButton = screen.getByRole('button', { name: /create definition/i });
    expect(createButton).toBeInTheDocument();
  });

  it('navigates to create form on Create Definition click', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Stack')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /create definition/i }));
    expect(mockNavigate).toHaveBeenCalledWith('/stack-definitions/new');
  });

  it('shows a labelled Create stack button for each definition', async () => {
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Stack')).toBeInTheDocument();
    });
    // The visible text is part of the accessible name (WCAG 2.5.3).
    const button = screen.getByRole('button', { name: 'Create stack from My Stack' });
    expect(button).toHaveTextContent('Create stack');
    expect(screen.getByRole('button', { name: 'Create stack from API Stack' })).toBeInTheDocument();
  });

  it('navigates to edit on row click', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Stack')).toBeInTheDocument();
    });
    await user.click(screen.getByText('My Stack'));
    expect(mockNavigate).toHaveBeenCalledWith('/stack-definitions/1/edit');
  });

  it('opens the create form from the Create stack button', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Stack')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Create stack from My Stack' }));
    expect(mockNavigate).toHaveBeenCalledWith('/stack-instances/new?definition=1');
  });

  it('shows empty state when no definitions exist', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });
    expect(screen.getByText(/no stack definitions/i)).toBeInTheDocument();
  });

  it('displays definition descriptions', async () => {
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My description')).toBeInTheDocument();
      expect(screen.getByText('Backend services')).toBeInTheDocument();
    });
  });

  it('displays default branch for each definition', async () => {
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Stack')).toBeInTheDocument();
    });
    expect(screen.getByText('master')).toBeInTheDocument();
    expect(screen.getByText('main')).toBeInTheDocument();
  });

  it('shows page heading', async () => {
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /stack definitions/i })).toBeInTheDocument();
    });
  });

  it('shows source template chip for template-based definition', async () => {
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('API Stack')).toBeInTheDocument();
    });
    expect(screen.getByText('Template')).toBeInTheDocument();
  });

  it('shows Import button and opens import dialog', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Stack')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /import/i }));
    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
  });

  it('shows the team badge in the definition row', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...mockDefinitions[0], team_name: 'platform' },
      mockDefinitions[1],
    ]);
    render(
      <MemoryRouter>
        <List />
      </MemoryRouter>
    );
    const badge = await screen.findByText('platform');
    expect(badge.closest('tr')).toHaveTextContent('My Stack');
    expect(screen.getAllByText(/^Team:/)).toHaveLength(1);
  });

  describe('search, owner and stack count (#754)', () => {
    const renderList = async (defs: object[] = mockDefinitions) => {
      (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(defs);
      render(
        <MemoryRouter>
          <List />
        </MemoryRouter>
      );
      await screen.findByText('My Stack');
    };
    const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;

    it('filters by name, ignoring case', async () => {
      await renderList();
      await userEvent.type(screen.getByRole('textbox', { name: 'Search definitions' }), 'api');
      expect(screen.getByText('API Stack')).toBeInTheDocument();
      expect(screen.queryByText('My Stack')).not.toBeInTheDocument();
    });

    it('filters by description', async () => {
      await renderList();
      await userEvent.type(screen.getByRole('textbox', { name: 'Search definitions' }), 'backend');
      expect(screen.getByText('API Stack')).toBeInTheDocument();
      expect(screen.queryByText('My Stack')).not.toBeInTheDocument();
    });

    it('filters by owner', async () => {
      await renderList([{ ...mockDefinitions[0], owner_username: 'alice' }, mockDefinitions[1]]);
      await userEvent.type(screen.getByRole('textbox', { name: 'Search definitions' }), 'ALICE');
      expect(screen.getByText('My Stack')).toBeInTheDocument();
      expect(screen.queryByText('API Stack')).not.toBeInTheDocument();
    });

    it('says so when no definition matches', async () => {
      await renderList();
      await userEvent.type(screen.getByRole('textbox', { name: 'Search definitions' }), 'nothing-like-this');
      expect(screen.getByText('No definitions match your search')).toBeInTheDocument();
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
    });

    it('shows the owner and the stack count', async () => {
      await renderList([
        { ...mockDefinitions[0], owner_username: 'alice', instance_count: 4 },
        mockDefinitions[1],
      ]);
      expect(screen.getByRole('columnheader', { name: 'Owner' })).toBeInTheDocument();
      expect(screen.getByRole('columnheader', { name: 'Stacks' })).toBeInTheDocument();
      expect(within(rowOf('My Stack')).getByText('alice')).toBeInTheDocument();
      expect(within(rowOf('My Stack')).getByText('4')).toBeInTheDocument();
    });

    it('shows a dash for a missing owner and a missing count', async () => {
      await renderList([{ ...mockDefinitions[0], source_template_id: 'tpl1', chart_count: 1 }]);
      // Owner and Stacks; the other cells have values.
      expect(within(rowOf('My Stack')).getAllByText('—')).toHaveLength(2);
    });
  });
});
