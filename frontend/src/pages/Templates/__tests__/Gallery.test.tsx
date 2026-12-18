import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Gallery, { describeBulkDeleteError } from '../Gallery';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock('../../../api/client', () => ({
  templateService: {
    listAll: vi.fn(),
    publish: vi.fn(),
    unpublish: vi.fn(),
    quickDeploy: vi.fn(),
    bulkDelete: vi.fn(),
    bulkPublish: vi.fn(),
    bulkUnpublish: vi.fn(),
  },
  clusterService: {
    list: vi.fn().mockResolvedValue([]),
  },
  teamService: {
    list: vi.fn().mockResolvedValue([]),
    listMine: vi.fn().mockResolvedValue([]),
  },
  favoriteService: {
    list: vi.fn().mockResolvedValue([]),
    add: vi.fn().mockResolvedValue({}),
    remove: vi.fn().mockResolvedValue({}),
    check: vi.fn().mockResolvedValue(false),
  },
}));

const auth = vi.hoisted(() => ({ role: 'admin' }));
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: '1', username: 'admin', role: auth.role, display_name: 'Admin' },
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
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

vi.mock('../../../utils/recentTemplates', () => ({
  getRecentTemplates: vi.fn().mockReturnValue([]),
}));

import { templateService, favoriteService } from '../../../api/client';

const publishedTemplate = {
  id: '1', name: 'My Template', description: 'A test template', category: 'Web',
  version: '1.0', is_published: true, owner_id: '1', default_branch: 'main',
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
};

const draftTemplate = {
  id: '2', name: 'Draft Template', description: 'Work in progress', category: 'API',
  version: '0.1', is_published: false, owner_id: '1', default_branch: 'develop',
  created_at: '2026-02-01T00:00:00Z', updated_at: '2026-02-01T00:00:00Z',
};

const apiTemplate = {
  id: '3', name: 'API Service', description: 'Backend API', category: 'API',
  version: '2.0', is_published: true, owner_id: '2', default_branch: 'main',
  created_at: '2026-01-15T00:00:00Z', updated_at: '2026-01-15T00:00:00Z',
};

describe('Template Gallery', () => {
  beforeEach(() => {
    (favoriteService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  afterEach(() => {
    vi.clearAllMocks();
    auth.role = 'admin';
  });

  it('shows loading spinner initially', () => {
    (templateService.listAll as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('displays published templates', async () => {
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Template')).toBeInTheDocument();
      expect(screen.getByText('A test template')).toBeInTheDocument();
    });
  });

  it('shows all templates, also past the first API page', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      ...publishedTemplate,
      id: `tpl-${i}`,
      name: `Template ${String(i).padStart(2, '0')}`,
    }));
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(many);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Template 29')).toBeInTheDocument();
    });
    expect(templateService.listAll).toHaveBeenCalledTimes(1);
  });

  it('does not show "No description" when the list omits the description', async () => {
    const { description: _omitted, ...withoutDescription } = publishedTemplate;
    void _omitted;
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      withoutDescription,
      { ...apiTemplate, description: '' },
    ]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Template')).toBeInTheDocument();
      expect(screen.getByText('API Service')).toBeInTheDocument();
    });
    expect(screen.queryByText('No description')).not.toBeInTheDocument();
  });

  it('shows error on fetch failure', async () => {
    (templateService.listAll as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('error'));
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
    });
  });

  it('shows empty state when no templates match', async () => {
    const user = userEvent.setup();
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await user.type(await screen.findByRole('textbox', { name: 'Search name or description' }), 'zzz');
    expect(screen.getByText(/no templates found/i)).toBeInTheDocument();
  });

  it('filters templates by search text', async () => {
    const user = userEvent.setup();
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate, apiTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Template')).toBeInTheDocument();
    });
    const searchInput = screen.getByPlaceholderText('Search name or description');
    await user.type(searchInput, 'API');
    await waitFor(() => {
      expect(screen.queryByText('My Template')).not.toBeInTheDocument();
      expect(screen.getByText('API Service')).toBeInTheDocument();
    });
  });

  it('filters templates by category chip', async () => {
    const user = userEvent.setup();
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate, apiTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Template')).toBeInTheDocument();
    });
    const group = screen.getByRole('group', { name: 'Category' });
    await user.click(within(group).getByRole('button', { name: 'API' }));
    expect(within(group).getByRole('button', { name: 'API' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => {
      expect(screen.queryByText('My Template')).not.toBeInTheDocument();
      expect(screen.getByText('API Service')).toBeInTheDocument();
    });
  });

  it('switches between Published and My Templates tabs', async () => {
    const user = userEvent.setup();
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate, draftTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Template')).toBeInTheDocument();
    });
    // Draft template should not show on Published tab
    expect(screen.queryByText('Draft Template')).not.toBeInTheDocument();

    // Switch to My Templates tab
    await user.click(screen.getByRole('tab', { name: /my templates/i }));
    await waitFor(() => {
      expect(screen.getByText('Draft Template')).toBeInTheDocument();
    });
  });

  it('shows Quick Deploy button on published templates', async () => {
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /quick deploy/i })).toBeInTheDocument();
    });
  });

  it('opens Quick Deploy dialog when button is clicked', async () => {
    const user = userEvent.setup();
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /quick deploy/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /quick deploy/i }));
    await waitFor(() => {
      expect(screen.getByText(/quick deploy: my template/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/instance name/i)).toBeInTheDocument();
    });
  });

  it('shows Use Template button on published templates', async () => {
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Template')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /use template/i })).toBeInTheDocument();
  });

  it('shows favorite button on templates', async () => {
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Template')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /add to favorites/i })).toBeInTheDocument();
  });

  it('selects templates for bulk operations on All Drafts tab', async () => {
    const user = userEvent.setup();
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([draftTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /all drafts/i })).toBeInTheDocument();
    });
    // Switch to All Drafts tab where bulk selection is enabled
    await user.click(screen.getByRole('tab', { name: /all drafts/i }));
    await waitFor(() => {
      expect(screen.getByText('Draft Template')).toBeInTheDocument();
    });
    // Check the checkbox for the draft template
    const checkbox = screen.getByRole('checkbox', { name: /select draft template/i });
    await user.click(checkbox);
    // Should show bulk action toolbar
    await waitFor(() => {
      expect(screen.getByText(/1 selected/i)).toBeInTheDocument();
    });
  });

  it('executes bulk delete on selected templates', async () => {
    const user = userEvent.setup();
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([draftTemplate]);
    (templateService.bulkDelete as ReturnType<typeof vi.fn>).mockResolvedValue({
      total: 1, succeeded: 1, failed: 0, results: [{ template_id: '2', template_name: 'Draft Template', status: 'success' }],
    });
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    // Go to All Drafts tab
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /all drafts/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('tab', { name: /all drafts/i }));
    await waitFor(() => {
      expect(screen.getByText('Draft Template')).toBeInTheDocument();
    });
    // Select the template
    const checkbox = screen.getByRole('checkbox', { name: /select draft template/i });
    await user.click(checkbox);
    await waitFor(() => {
      expect(screen.getByText(/1 selected/i)).toBeInTheDocument();
    });
    // Click bulk delete
    await user.click(screen.getByRole('button', { name: /delete/i }));
    // Confirm dialog
    await waitFor(() => {
      expect(screen.getByText(/confirm bulk/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /delete/i }));
    await waitFor(() => {
      expect(templateService.bulkDelete).toHaveBeenCalledWith(['2']);
    });
  });

  it('clears the selection after a bulk action with a partial failure', async () => {
    const user = userEvent.setup();
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([draftTemplate]);
    (templateService.bulkDelete as ReturnType<typeof vi.fn>).mockResolvedValue({
      total: 1, succeeded: 0, failed: 1,
      results: [{ template_id: '2', template_name: 'Draft Template', status: 'error', error: 'template is in use' }],
    });
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /all drafts/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('tab', { name: /all drafts/i }));
    await waitFor(() => {
      expect(screen.getByText('Draft Template')).toBeInTheDocument();
    });
    await user.click(screen.getByRole('checkbox', { name: /select draft template/i }));
    await waitFor(() => {
      expect(screen.getByText(/1 selected/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /delete \(1\)/i }));
    await waitFor(() => {
      expect(screen.getByText(/confirm bulk/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /^delete$/i }));
    await waitFor(() => {
      expect(screen.getByText('Bulk Operation Results')).toBeInTheDocument();
    });
    expect(screen.queryByText(/1 selected/i)).not.toBeInTheDocument();
  });

  it('executes bulk publish on selected templates', async () => {
    const user = userEvent.setup();
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([draftTemplate]);
    (templateService.bulkPublish as ReturnType<typeof vi.fn>).mockResolvedValue({
      total: 1, succeeded: 1, failed: 0, results: [{ template_id: '2', template_name: 'Draft Template', status: 'success' }],
    });
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    // All Drafts tab has publish button
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /all drafts/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('tab', { name: /all drafts/i }));
    await waitFor(() => {
      expect(screen.getByText('Draft Template')).toBeInTheDocument();
    });
    const checkbox = screen.getByRole('checkbox', { name: /select draft template/i });
    await user.click(checkbox);
    await waitFor(() => {
      expect(screen.getByText(/1 selected/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /publish/i }));
    await waitFor(() => {
      expect(screen.getByText(/confirm bulk/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /publish/i }));
    await waitFor(() => {
      expect(templateService.bulkPublish).toHaveBeenCalledWith(['2']);
    });
  });

  it('shows bulk result dialog after operation completes', async () => {
    const user = userEvent.setup();
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([draftTemplate]);
    (templateService.bulkDelete as ReturnType<typeof vi.fn>).mockResolvedValue({
      total: 1, succeeded: 1, failed: 0,
      results: [{ template_id: '2', template_name: 'Draft Template', status: 'success' }],
    });
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /all drafts/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('tab', { name: /all drafts/i }));
    await waitFor(() => {
      expect(screen.getByText('Draft Template')).toBeInTheDocument();
    });
    const checkbox = screen.getByRole('checkbox', { name: /select draft template/i });
    await user.click(checkbox);
    await user.click(screen.getByRole('button', { name: /delete/i }));
    await waitFor(() => {
      expect(screen.getByText(/confirm bulk/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /delete/i }));
    // Result dialog should appear
    await waitFor(() => {
      expect(screen.getByText(/bulk operation results/i)).toBeInTheDocument();
    });
    expect(screen.getAllByText('Draft Template').length).toBeGreaterThanOrEqual(1);
  });

  it('warns about published templates in the bulk delete dialog and explains the result', async () => {
    const user = userEvent.setup();
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate]);
    (templateService.bulkDelete as ReturnType<typeof vi.fn>).mockResolvedValue({
      total: 1, succeeded: 0, failed: 1,
      results: [{ template_id: '1', template_name: 'My Template', status: 'error', error: 'template is published' }],
    });
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await user.click(await screen.findByRole('tab', { name: /my templates/i }));
    await user.click(await screen.findByRole('checkbox', { name: /select my template/i }));
    await user.click(screen.getByRole('button', { name: /delete/i }));

    const confirm = await screen.findByRole('dialog', { name: /confirm bulk delete/i });
    expect(confirm).toHaveTextContent('Published templates cannot be deleted. Unpublish them first: My Template.');
    await user.click(within(confirm).getByRole('button', { name: /delete/i }));

    const result = await screen.findByRole('dialog', { name: /bulk operation results/i });
    expect(within(result).getByText('The template is published. Unpublish it first, then delete it.')).toBeInTheDocument();
  });

  it('describes known bulk delete errors', () => {
    expect(describeBulkDeleteError('template is published')).toMatch(/Unpublish it first/);
    expect(describeBulkDeleteError('template is used by 2 definition(s)')).toBe(
      'The template is used by 2 definition(s). Delete these definitions first.',
    );
    expect(describeBulkDeleteError('failed to delete template')).toBe('failed to delete template');
    expect(describeBulkDeleteError(undefined)).toBe('Failed');
  });

  it('shows select all checkbox on bulk-enabled tabs', async () => {
    const user = userEvent.setup();
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([draftTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /all drafts/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('tab', { name: /all drafts/i }));
    await waitFor(() => {
      expect(screen.getByText('Draft Template')).toBeInTheDocument();
    });
    // Select All checkbox should be present
    const selectAllCheckbox = screen.getByRole('checkbox', { name: /select all/i });
    expect(selectAllCheckbox).toBeInTheDocument();
    await user.click(selectAllCheckbox);
    await waitFor(() => {
      expect(screen.getByText(/1 selected/i)).toBeInTheDocument();
    });
  });

  it('shows All Drafts tab for devops/admin users', async () => {
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate, draftTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Template')).toBeInTheDocument();
    });
    expect(screen.getByRole('tab', { name: /all drafts/i })).toBeInTheDocument();
  });

  it('displays template category chips', async () => {
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Template')).toBeInTheDocument();
    });
    const group = screen.getByRole('group', { name: 'Category' });
    expect(within(group).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: 'Web' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(group).getByRole('button', { name: 'API' })).toBeInTheDocument();
  });

  it('shows template version badge', async () => {
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('v1.0')).toBeInTheDocument();
    });
  });

  it('shows favorite templates in favorites tab when favorites exist', async () => {
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate]);
    (favoriteService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'f1', user_id: '1', entity_type: 'template', entity_id: '1' },
    ]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('My Template')).toBeInTheDocument();
    });
  });

  it('handles bulk operation error gracefully', async () => {
    const user = userEvent.setup();
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([draftTemplate]);
    (templateService.bulkDelete as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Bulk op failed'));
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /all drafts/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('tab', { name: /all drafts/i }));
    await waitFor(() => {
      expect(screen.getByText('Draft Template')).toBeInTheDocument();
    });
    const checkbox = screen.getByRole('checkbox', { name: /select draft template/i });
    await user.click(checkbox);
    await user.click(screen.getByRole('button', { name: /delete/i }));
    await waitFor(() => {
      expect(screen.getByText(/confirm bulk/i)).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /delete/i }));
    await waitFor(() => {
      expect(mockShowError).toHaveBeenCalled();
    });
  });

  it('displays templates with draft status on My Templates tab', async () => {
    const user = userEvent.setup();
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([draftTemplate]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /my templates/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('tab', { name: /my templates/i }));
    await waitFor(() => {
      expect(screen.getByText('Draft Template')).toBeInTheDocument();
      expect(screen.getByText('Draft')).toBeInTheDocument();
    });
  });

  it('shows the New template button', async () => {
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });
    expect(within(screen.getByRole('banner')).getByRole('button', { name: 'New template' })).toBeInTheDocument();
  });

  it('shows the team badge on a template card', async () => {
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...publishedTemplate, team_name: 'platform' },
      apiTemplate,
    ]);
    render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>
    );
    expect(await screen.findByText('platform')).toBeInTheDocument();
    expect(screen.getAllByText(/^Team:/)).toHaveLength(1);
  });
  describe('design A (#826)', () => {
    const renderGallery = () => render(
      <MemoryRouter>
        <Gallery />
      </MemoryRouter>,
    );

    it('shows the page title and its purpose', async () => {
      (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate]);
      renderGallery();
      expect(await screen.findByRole('heading', { level: 1, name: 'Templates' })).toBeInTheDocument();
      expect(screen.getByText('Ready-made stacks published by your platform team. Use one to create a definition.')).toBeInTheDocument();
    });

    it('counts the templates of each tab from the loaded list, not the search', async () => {
      const user = userEvent.setup();
      (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate, draftTemplate, apiTemplate]);
      renderGallery();
      expect(await screen.findByRole('tab', { name: 'Published (2)' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'My templates (2)' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'All drafts (1)' })).toBeInTheDocument();
      await user.type(screen.getByRole('textbox', { name: 'Search name or description' }), 'API');
      expect(screen.getByRole('tab', { name: 'Published (2)' })).toBeInTheDocument();
    });

    it('shows the version, the chart count, the use count and the card actions', async () => {
      (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        { ...publishedTemplate, chart_count: 2, definition_count: 1 },
        { ...apiTemplate, chart_count: 1, definition_count: 3 },
      ]);
      renderGallery();
      expect(await screen.findByText('2 charts')).toBeInTheDocument();
      expect(screen.getByText('1 chart')).toBeInTheDocument();
      expect(screen.getByText('Used by 1 definition')).toBeInTheDocument();
      expect(screen.getByText('Used by 3 definitions')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'My Template' })).toHaveAttribute('href', '/templates/1');
      expect(screen.getAllByRole('button', { name: 'Use template' })).toHaveLength(2);
      expect(screen.getAllByRole('button', { name: 'Quick deploy' })).toHaveLength(2);
      expect(screen.getAllByRole('button', { name: 'Preview' })).toHaveLength(2);
      expect(screen.queryByRole('button', { name: /^edit$/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^view$/i })).not.toBeInTheDocument();
    });

    it('opens the template page from Preview', async () => {
      const user = userEvent.setup();
      (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate]);
      renderGallery();
      await user.click(await screen.findByRole('button', { name: 'Preview' }));
      expect(mockNavigate).toHaveBeenCalledWith('/templates/1');
    });

    it('keeps the owner line, the star and the Draft chip', async () => {
      const user = userEvent.setup();
      (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...draftTemplate, owner_username: 'alice' }]);
      renderGallery();
      await user.click(await screen.findByRole('tab', { name: /all drafts/i }));
      expect(screen.getByText('By alice')).toBeInTheDocument();
      expect(screen.getByText('Draft')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /add to favorites/i })).toBeInTheDocument();
    });

    it('explains an empty tab and offers New template and the import link to devops', async () => {
      (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      renderGallery();
      expect(await screen.findByRole('heading', { name: 'No published templates yet' })).toBeInTheDocument();
      expect(screen.getByText(/A template is a reusable starting point: charts, default values and locked values\./)).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'New template' })).toHaveLength(2);
      expect(screen.getByRole('link', { name: 'Import a definition instead' })).toHaveAttribute('href', '/stack-definitions');
    });

    it('names the empty My templates and All drafts tabs', async () => {
      const user = userEvent.setup();
      (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([apiTemplate]);
      renderGallery();
      await user.click(await screen.findByRole('tab', { name: /my templates/i }));
      expect(screen.getByRole('heading', { name: 'No templates yet' })).toBeInTheDocument();
      await user.click(screen.getByRole('tab', { name: /all drafts/i }));
      expect(screen.getByRole('heading', { name: 'No drafts yet' })).toBeInTheDocument();
    });

    it('shows no New template, tabs, drafts or import link to a user', async () => {
      auth.role = 'user';
      (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([draftTemplate]);
      renderGallery();
      expect(await screen.findByRole('heading', { name: 'No published templates yet' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'New template' })).not.toBeInTheDocument();
      expect(screen.queryByRole('tab')).not.toBeInTheDocument();
      expect(screen.queryByText('Draft Template')).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Import a definition instead' })).not.toBeInTheDocument();
    });

    it('puts the bulk actions in a bottom bar', async () => {
      const user = userEvent.setup();
      (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate, draftTemplate]);
      renderGallery();
      await user.click(await screen.findByRole('tab', { name: /all drafts/i }));
      expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('checkbox', { name: 'Select Draft Template' }));
      const bar = screen.getByRole('region', { name: 'Bulk actions' });
      expect(within(bar).getByText('1 selected')).toBeInTheDocument();
      expect(within(bar).getByRole('button', { name: 'Publish (1)' })).toBeInTheDocument();
      expect(within(bar).queryByRole('button', { name: /unpublish/i })).not.toBeInTheDocument();
      const buttons = within(bar).getAllByRole('button');
      expect(buttons[buttons.length - 1]).toHaveTextContent('Delete (1)');
      await user.click(within(bar).getByRole('button', { name: 'Clear selection' }));
      expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('tab', { name: /my templates/i }));
      await user.click(screen.getByRole('checkbox', { name: 'Select My Template' }));
      const mine = screen.getByRole('region', { name: 'Bulk actions' });
      expect(within(mine).getByRole('button', { name: 'Unpublish (1)' })).toBeInTheDocument();
      expect(within(mine).queryByRole('button', { name: /^publish/i })).not.toBeInTheDocument();
    });

    it('disables the bulk actions while a bulk request runs', async () => {
      const user = userEvent.setup();
      (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([draftTemplate]);
      (templateService.bulkDelete as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
      renderGallery();
      await user.click(await screen.findByRole('tab', { name: /all drafts/i }));
      await user.click(screen.getByRole('checkbox', { name: 'Select Draft Template' }));
      const bar = screen.getByRole('region', { name: 'Bulk actions' });
      await user.click(within(bar).getByRole('button', { name: 'Delete (1)' }));
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(within(bar).getByRole('button', { name: 'Delete (1)' })).toBeDisabled());
      expect(within(bar).getByRole('button', { name: 'Publish (1)' })).toBeDisabled();
      expect(within(bar).getByRole('button', { name: 'Clear selection' })).toBeDisabled();
    });

    it('closes the Filters dialog when the screen grows past the phone width', async () => {
      const original = window.matchMedia;
      let wide = false;
      const listeners = new Set<() => void>();
      window.matchMedia = ((query: string) => ({
        get matches() { return query.includes('max-width') ? !wide : wide; },
        media: query,
        onchange: null,
        addListener: (l: () => void) => listeners.add(l),
        removeListener: (l: () => void) => listeners.delete(l),
        addEventListener: (_e: string, l: () => void) => listeners.add(l),
        removeEventListener: (_e: string, l: () => void) => listeners.delete(l),
        dispatchEvent: vi.fn(),
      })) as unknown as typeof window.matchMedia;
      const resize = (toWide: boolean) => act(() => { wide = toWide; listeners.forEach((l) => l()); });
      try {
        const user = userEvent.setup();
        (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate]);
        renderGallery();
        await user.click(await screen.findByRole('button', { name: 'Filters' }));
        expect(screen.getByRole('dialog', { name: 'Filters' })).toBeInTheDocument();
        resize(true);
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Filters' })).not.toBeInTheDocument());
        resize(false);
        expect(await screen.findByRole('button', { name: 'Filters' })).toBeInTheDocument();
        expect(screen.queryByRole('dialog', { name: 'Filters' })).not.toBeInTheDocument();
      } finally {
        window.matchMedia = original;
      }
    });

    it('folds the category into a Filters dialog on a phone', async () => {
      const original = window.matchMedia;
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
      try {
        const user = userEvent.setup();
        (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([publishedTemplate, apiTemplate]);
        renderGallery();
        const filters = await screen.findByRole('button', { name: 'Filters' });
        expect(filters).toHaveAttribute('aria-haspopup', 'dialog');
        expect(screen.queryByRole('group', { name: 'Category' })).not.toBeInTheDocument();
        await user.click(filters);
        const dialog = screen.getByRole('dialog', { name: 'Filters' });
        await user.click(within(within(dialog).getByRole('group', { name: 'Category' })).getByRole('button', { name: 'API' }));
        await user.click(within(dialog).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(screen.queryByText('My Template')).not.toBeInTheDocument());
        expect(screen.getByText('API Service')).toBeInTheDocument();
        // The active category shows on the button.
        expect(await screen.findByRole('button', { name: 'Filters: API' })).toHaveAttribute('aria-haspopup', 'dialog');
      } finally {
        window.matchMedia = original;
      }
    });
  });
});
