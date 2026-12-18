import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import Preview from '../Preview';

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
    get: vi.fn(),
    clone: vi.fn(),
    publish: vi.fn(),
    unpublish: vi.fn(),
    listVersions: vi.fn(),
    getVersion: vi.fn(),
    diffVersions: vi.fn(),
  },
  teamService: {
    list: vi.fn().mockResolvedValue([]),
    listMine: vi.fn().mockResolvedValue([]),
  },
  clusterService: {
    list: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('react-diff-viewer-continued', () => ({
  default: ({ oldValue, newValue, leftTitle, rightTitle }: {
    oldValue: string; newValue: string; leftTitle: string; rightTitle: string;
  }) => (
    <div data-testid="diff-viewer">
      <span>{leftTitle}</span>
      <span>{rightTitle}</span>
      <span>{oldValue}</span>
      <span>{newValue}</span>
    </div>
  ),
  DiffMethod: { LINES: 'diffLines' },
}));

const authState = vi.hoisted(() => ({
  user: { id: '1', username: 'admin', role: 'admin', display_name: 'Admin' },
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

import { templateService } from '../../../api/client';

const mockTemplate = {
  id: 't1',
  name: 'Web Stack Template',
  description: 'A modern web stack',
  category: 'Web',
  version: '1.0',
  owner_id: '1',
  default_branch: 'main',
  is_published: true,
  created_at: '',
  updated_at: '',
  charts: [
    {
      id: 'tc1',
      stack_template_id: 't1',
      chart_name: 'frontend',
      repository_url: 'https://charts.example.com',
      source_repo_url: '',
      chart_path: 'charts/frontend',
      chart_version: '1.0.0',
      default_values: 'replicaCount: 2',
      locked_values: 'image: nginx',
      deploy_order: 1,
      required: true,
      created_at: '',
    },
  ],
};

/** A status line item, for example "Released v1.0.0": its label and value are separate elements. */
const metaItem = (text: string) => screen.getByText((_c, el) => el?.tagName === 'SPAN' && el.textContent === text);
const queryMetaItem = (text: string) => screen.queryByText((_c, el) => el?.tagName === 'SPAN' && el.textContent === text);

const fromMore = async (user: ReturnType<typeof userEvent.setup>, name: RegExp | string) => {
  await user.click(await screen.findByRole('button', { name: 'More' }));
  await user.click(await screen.findByRole('menuitem', { name }));
};

const moreItems = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: 'More' }));
  const items = within(await screen.findByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent);
  await user.keyboard('{Escape}');
  return items;
};

describe('Templates Preview', () => {
  afterEach(() => {
    vi.clearAllMocks();
    authState.user = { id: '1', username: 'admin', role: 'admin', display_name: 'Admin' };
  });

  it('shows loading spinner while fetching', () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter initialEntries={['/templates/t1']}>
        <Routes>
          <Route path="/templates/:id" element={<Preview />} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('displays template details when loaded', async () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockTemplate);
    render(
      <MemoryRouter initialEntries={['/templates/t1']}>
        <Routes>
          <Route path="/templates/:id" element={<Preview />} />
        </Routes>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Web Stack Template' })).toBeInTheDocument();
    });
    expect(screen.getByText('A modern web stack')).toBeInTheDocument();
    expect(screen.getByText('Published')).toBeInTheDocument();
    expect(screen.getByText('Web')).toBeInTheDocument();
    expect(metaItem('Working copy v1.0 (draft)')).toBeInTheDocument();
    expect(screen.getByText('Charts (1)')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '1. frontend' })).toBeInTheDocument();
  });

  it('shows error alert when fetch fails', async () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Not found'));
    render(
      <MemoryRouter initialEntries={['/templates/t1']}>
        <Routes>
          <Route path="/templates/:id" element={<Preview />} />
        </Routes>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText('Failed to load template')).toBeInTheDocument();
    });
  });

  it('shows Use Template button for published templates', async () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockTemplate);
    render(
      <MemoryRouter initialEntries={['/templates/t1']}>
        <Routes>
          <Route path="/templates/:id" element={<Preview />} />
        </Routes>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /use template/i })).toBeInTheDocument();
    });
  });

  it('shows Edit and Clone buttons for admin users who own the template', async () => {
    const user = userEvent.setup();
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockTemplate);
    render(
      <MemoryRouter initialEntries={['/templates/t1']}>
        <Routes>
          <Route path="/templates/:id" element={<Preview />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByRole('button', { name: /edit/i })).toBeInTheDocument();
    expect(await moreItems(user)).toContain('Clone as template');
  });

  it('displays chart default values and locked values', async () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockTemplate);
    render(
      <MemoryRouter initialEntries={['/templates/t1']}>
        <Routes>
          <Route path="/templates/:id" element={<Preview />} />
        </Routes>
      </MemoryRouter>
    );
    const card = await screen.findByRole('region', { name: '1. frontend' });
    expect(within(card).getByRole('heading', { level: 2, name: '1. frontend' })).toBeInTheDocument();
    expect(within(card).getByText('Default values')).toBeInTheDocument();
    expect(within(card).getByText('Locked values (stacks cannot change these)')).toBeInTheDocument();
    const defaults = within(card).getByRole('region', { name: 'Default values of frontend' });
    expect(defaults).toHaveTextContent('replicaCount: 2');
    expect(defaults).toHaveAttribute('tabindex', '0');
    expect(within(card).getByRole('region', { name: 'Locked values of frontend' })).toHaveTextContent('image: nginx');
    expect(screen.queryByText(/^Order/)).not.toBeInTheDocument();
  });

  it('lists the chart, source repo and required flag of each chart', async () => {
    mockGet().mockResolvedValue({
      ...mockTemplate,
      charts: [
        { ...mockTemplate.charts[0], source_repo_url: 'https://dev.azure.com/org/proj/_git/web' },
        { ...mockTemplate.charts[0], id: 'tc2', chart_name: 'backend', deploy_order: 2, required: false, chart_version: '', source_repo_url: 'git@example.com:org/web.git' },
      ],
    });
    renderPreview();
    const first = await screen.findByRole('region', { name: '1. frontend' });
    expect(within(first).getByText('https://charts.example.com/charts/frontend')).toBeInTheDocument();
    expect(within(first).getByText(/version 1\.0\.0/)).toBeInTheDocument();
    expect(within(first).getByRole('link', { name: 'https://dev.azure.com/org/proj/_git/web' })).toHaveAttribute('href', 'https://dev.azure.com/org/proj/_git/web');
    expect(within(first).getByText('Yes, definitions cannot remove it')).toBeInTheDocument();
    const second = screen.getByRole('region', { name: '2. backend' });
    expect(within(second).queryByText(/version/)).not.toBeInTheDocument();
    // Only http(s) addresses become links.
    expect(within(second).getByText('git@example.com:org/web.git')).toBeInTheDocument();
    expect(within(second).queryByRole('link')).not.toBeInTheDocument();
    expect(within(second).getByText('No')).toBeInTheDocument();
  });

  it('collapses the values of the charts after the first', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue({
      ...mockTemplate,
      charts: [mockTemplate.charts[0], { ...mockTemplate.charts[0], id: 'tc2', chart_name: 'backend', default_values: 'port: 80' }],
    });
    renderPreview();
    const second = await screen.findByRole('region', { name: '2. backend' });
    expect(within(second).queryByText('port: 80')).not.toBeInTheDocument();
    const toggle = within(second).getByRole('button', { name: 'Show values' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    // No reference to an element that is not rendered.
    expect(toggle).not.toHaveAttribute('aria-controls');
    await user.click(toggle);
    expect(within(second).getByRole('region', { name: 'Default values of backend' })).toHaveTextContent('port: 80');
    const hide = within(second).getByRole('button', { name: 'Hide values' });
    expect(hide).toHaveAttribute('aria-expanded', 'true');
    expect(document.getElementById(hide.getAttribute('aria-controls') as string)).not.toBeNull();
    expect(within(screen.getByRole('region', { name: '1. frontend' })).queryByRole('button', { name: /values/ })).not.toBeInTheDocument();
  });

  it('clones template and navigates to edit', async () => {
    const user = userEvent.setup();
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockTemplate);
    (templateService.clone as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 't-clone' });

    render(
      <MemoryRouter initialEntries={['/templates/t1']}>
        <Routes>
          <Route path="/templates/:id" element={<Preview />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Web Stack Template' })).toBeInTheDocument();
    });

    await fromMore(user, /clone as template/i);

    // The dialog asks for the name first; nothing is created yet
    const dialog = await screen.findByRole('dialog', { name: /clone as template/i });
    const nameInput = within(dialog).getByRole('textbox', { name: /name/i });
    expect(nameInput).toHaveValue('Web Stack Template (Copy)');
    expect(templateService.clone).not.toHaveBeenCalled();

    await user.clear(nameInput);
    await user.type(nameInput, '  My Copy ');
    await user.click(within(dialog).getByRole('button', { name: /^clone$/i }));

    await waitFor(() => {
      expect(templateService.clone).toHaveBeenCalledWith('t1', { name: 'My Copy' });
    });
    expect(mockNavigate).toHaveBeenCalledWith('/templates/t-clone/edit');
  });

  it('creates nothing when the clone dialog is cancelled', async () => {
    const user = userEvent.setup();
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockTemplate);

    render(
      <MemoryRouter initialEntries={['/templates/t1']}>
        <Routes>
          <Route path="/templates/:id" element={<Preview />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Web Stack Template' })).toBeInTheDocument();
    });

    await fromMore(user, /clone as template/i);
    const dialog = await screen.findByRole('dialog', { name: /clone as template/i });
    const nameInput = within(dialog).getByRole('textbox', { name: /name/i });
    await user.clear(nameInput);
    expect(within(dialog).getByRole('button', { name: /^clone$/i })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: /cancel/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /clone as template/i })).not.toBeInTheDocument();
    });
    expect(templateService.clone).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalledWith(expect.stringMatching(/edit$/));
  });

  it('shows the API error in the clone dialog', async () => {
    const user = userEvent.setup();
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockTemplate);
    (templateService.clone as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 400, data: { error: 'name is required' } },
    });

    render(
      <MemoryRouter initialEntries={['/templates/t1']}>
        <Routes>
          <Route path="/templates/:id" element={<Preview />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Web Stack Template' })).toBeInTheDocument();
    });

    await fromMore(user, /clone as template/i);
    const dialog = await screen.findByRole('dialog', { name: /clone as template/i });
    await user.click(within(dialog).getByRole('button', { name: /^clone$/i }));

    expect(await within(dialog).findByText('Failed to clone template (HTTP 400: name is required)')).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalledWith(expect.stringMatching(/edit$/));
  });

  it('links back to the gallery in the breadcrumb', async () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockTemplate);
    render(
      <MemoryRouter initialEntries={['/templates/t1']}>
        <Routes>
          <Route path="/templates/:id" element={<Preview />} />
        </Routes>
      </MemoryRouter>
    );
    const crumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(within(crumbs).getByRole('link', { name: 'Templates' })).toHaveAttribute('href', '/templates');
    expect(within(crumbs).getByText('Web Stack Template')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Web Stack Template' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /back to gallery/i })).not.toBeInTheDocument();
  });

  const releasedTemplate = {
    ...mockTemplate,
    version: '1.1.0',
    published_version: '1.0.0',
    has_unpublished_changes: true,
  };

  const renderPreview = () =>
    render(
      <MemoryRouter initialEntries={['/templates/t1']}>
        <Routes>
          <Route path="/templates/:id" element={<Preview />} />
        </Routes>
      </MemoryRouter>
    );

  const mockGet = () => templateService.get as ReturnType<typeof vi.fn>;

  it('shows Publish, Unpublish, Clone and Quick deploy in More for the owner', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue(releasedTemplate);
    renderPreview();
    expect(await screen.findByRole('button', { name: 'Use template' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(await moreItems(user)).toEqual(['Publish', 'Unpublish', 'Clone as template', 'Quick deploy']);
  });

  it('shows only Quick deploy in More for a non-devops user', async () => {
    const user = userEvent.setup();
    authState.user = { id: '2', username: 'dev', role: 'user', display_name: 'Dev' };
    mockGet().mockResolvedValue(releasedTemplate);
    renderPreview();
    await screen.findByRole('heading', { level: 1, name: 'Web Stack Template' });
    expect(screen.queryByRole('button', { name: /^edit$/i })).not.toBeInTheDocument();
    expect(await moreItems(user)).toEqual(['Quick deploy']);
  });

  it('shows no More menu and no Use template to a non-devops user on a draft', async () => {
    authState.user = { id: '2', username: 'dev', role: 'user', display_name: 'Dev' };
    mockGet().mockResolvedValue({ ...releasedTemplate, is_published: false });
    renderPreview();
    await screen.findByRole('heading', { level: 1, name: 'Web Stack Template' });
    expect(screen.queryByRole('button', { name: 'More' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use template' })).not.toBeInTheDocument();
  });

  it('shows Clone and Quick deploy, not Publish, to a devops user who does not own the template', async () => {
    const user = userEvent.setup();
    authState.user = { id: '2', username: 'ops', role: 'devops', display_name: 'Ops' };
    mockGet().mockResolvedValue(releasedTemplate);
    renderPreview();
    await screen.findByRole('heading', { level: 1, name: 'Web Stack Template' });
    expect(await moreItems(user)).toEqual(['Clone as template', 'Quick deploy']);
  });

  it('opens the Quick deploy dialog from More', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue(releasedTemplate);
    renderPreview();
    await fromMore(user, 'Quick deploy');
    expect(await screen.findByText('Quick Deploy: Web Stack Template')).toBeInTheDocument();
  });

  it('shows the status line with versions, category, branch and use count', async () => {
    mockGet().mockResolvedValue({ ...releasedTemplate, definition_count: 2 });
    renderPreview();
    await screen.findByRole('heading', { level: 1, name: 'Web Stack Template' });
    expect(screen.getByText('Published')).toBeInTheDocument();
    expect(metaItem('Released v1.0.0')).toBeInTheDocument();
    expect(metaItem('Working copy v1.1.0 (draft)')).toBeInTheDocument();
    expect(metaItem('Category Web')).toBeInTheDocument();
    expect(metaItem('Default branch main')).toBeInTheDocument();
    expect(metaItem('Used by 2 definitions')).toBeInTheDocument();
  });

  it('leaves out the working copy without unpublished changes and the use count when unknown', async () => {
    mockGet().mockResolvedValue({ ...releasedTemplate, has_unpublished_changes: false });
    renderPreview();
    await screen.findByRole('heading', { level: 1, name: 'Web Stack Template' });
    expect(metaItem('Released v1.0.0')).toBeInTheDocument();
    expect(queryMetaItem('Working copy v1.1.0 (draft)')).not.toBeInTheDocument();
    expect(screen.queryByText(/^Used by/)).not.toBeInTheDocument();
  });

  it('counts the versions in the tab label with one request', async () => {
    mockGet().mockResolvedValue(releasedTemplate);
    (templateService.listVersions as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'v2', template_id: 't1', version: '1.0.0', change_summary: '', created_by: '1', created_at: '' },
      { id: 'v1', template_id: 't1', version: '0.9.0', change_summary: '', created_by: '1', created_at: '' },
    ]);
    const user = userEvent.setup();
    renderPreview();
    expect(await screen.findByRole('tab', { name: 'Versions (2)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Charts (1)' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Versions (2)' }));
    expect(await screen.findByText('v0.9.0')).toBeInTheDocument();
    expect(templateService.listVersions).toHaveBeenCalledTimes(1);
  });

  it('names the tab Versions and shows an error when the version list fails', async () => {
    mockGet().mockResolvedValue(releasedTemplate);
    (templateService.listVersions as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('fail'));
    const user = userEvent.setup();
    renderPreview();
    await screen.findByRole('heading', { level: 1, name: 'Web Stack Template' });
    await waitFor(() => expect(templateService.listVersions).toHaveBeenCalled());
    await user.click(screen.getByRole('tab', { name: 'Versions' }));
    expect(await screen.findByText('Failed to load version history')).toBeInTheDocument();
  });

  it('shows the released version chip and the unpublished changes banner', async () => {
    mockGet().mockResolvedValue(releasedTemplate);
    renderPreview();
    await screen.findByRole('heading', { level: 1, name: 'Web Stack Template' });
    expect(metaItem('Released v1.0.0')).toBeInTheDocument();
    expect(screen.getByText(/unpublished changes\. users get version 1\.0\.0/i)).toBeInTheDocument();
  });

  it('does not show the banner without unpublished changes', async () => {
    mockGet().mockResolvedValue({ ...releasedTemplate, has_unpublished_changes: false });
    renderPreview();
    await screen.findByRole('heading', { level: 1, name: 'Web Stack Template' });
    expect(screen.queryByText(/unpublished changes/i)).not.toBeInTheDocument();
  });

  it('shows the diff between the release and the working copy', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue(releasedTemplate);
    (templateService.listVersions as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'ver-1', template_id: 't1', version: '1.0.0', change_summary: '', created_by: '1', created_at: '' },
    ]);
    (templateService.diffVersions as ReturnType<typeof vi.fn>).mockResolvedValue({
      left: { version: '1.0.0', snapshot: { template: {}, charts: [] } },
      right: { version: '1.1.0', snapshot: { template: {}, charts: [] } },
      chart_diffs: [
        { chart_name: 'frontend', left_values: 'replicaCount: 2', right_values: 'replicaCount: 3', has_differences: true, change_type: 'modified' },
      ],
    });
    renderPreview();

    await user.click(await screen.findByRole('button', { name: /show changes/i }));

    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(templateService.diffVersions).toHaveBeenCalledWith('t1', 'ver-1');
      expect(within(dialog).getByText('replicaCount: 3')).toBeInTheDocument();
    });
    expect(within(dialog).getByText('v1.0.0')).toBeInTheDocument();
    expect(within(dialog).getByText('Working copy')).toBeInTheDocument();
    // The page already holds the versions.
    expect(templateService.listVersions).toHaveBeenCalledTimes(1);
  });

  it('uses published_version_id for the diff without listing versions', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue({ ...releasedTemplate, published_version_id: 'ver-9' });
    (templateService.diffVersions as ReturnType<typeof vi.fn>).mockResolvedValue({
      left: { id: 'ver-9', version: '1.0.0', snapshot: { template: {}, charts: [] } },
      right: { id: 'working', version: '1.1.0', snapshot: { template: {}, charts: [] }, is_working_copy: true },
      chart_diffs: [],
    });
    renderPreview();

    await user.click(await screen.findByRole('button', { name: /show changes/i }));

    expect(await screen.findByText(/no chart changes/i)).toBeInTheDocument();
    expect(templateService.diffVersions).toHaveBeenCalledWith('t1', 'ver-9');
    // Only the page load lists the versions.
    expect(templateService.listVersions).toHaveBeenCalledTimes(1);
  });

  it('shows changed template fields in the changes dialog (#499)', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue({ ...releasedTemplate, published_version_id: 'ver-9' });
    (templateService.diffVersions as ReturnType<typeof vi.fn>).mockResolvedValue({
      left: { id: 'ver-9', version: '1.0.0', snapshot: { template: {}, charts: [] } },
      right: { id: 'working', version: '1.0.0', snapshot: { template: {}, charts: [] }, is_working_copy: true },
      template_diffs: [
        { field: 'description', left: 'Old text', right: 'New text' },
        { field: 'category', left: '', right: 'Web' },
      ],
      chart_diffs: [
        { chart_name: 'frontend', left_values: 'a: 1', right_values: 'a: 1', has_differences: false, change_type: 'unchanged' },
      ],
    });
    renderPreview();

    await user.click(await screen.findByRole('button', { name: /show changes/i }));

    const fields = await screen.findByRole('table', { name: 'Template details' });
    const description = within(fields).getByRole('row', { name: /description/i });
    expect(within(description).getByText('Old text')).toBeInTheDocument();
    expect(within(description).getByText('New text')).toBeInTheDocument();
    const category = within(fields).getByRole('row', { name: /category/i });
    expect(within(category).getByText('(empty)')).toBeInTheDocument();
    expect(within(category).getByText('Web')).toBeInTheDocument();
  });

  it('shows an error in the changes dialog when the diff fails', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue(releasedTemplate);
    (templateService.listVersions as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));
    renderPreview();

    await user.click(await screen.findByRole('button', { name: /show changes/i }));

    expect(await screen.findByText('Failed to load changes')).toBeInTheDocument();
  });

  it('prefills the publish dialog with the working copy version when it is newer', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue(releasedTemplate);
    renderPreview();

    await fromMore(user, /^publish$/i);

    await screen.findByRole('dialog');
    expect(screen.getByRole('textbox', { name: /^version/i })).toHaveValue('1.1.0');
  });

  it('prefills the next patch version when the working copy version is already released', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue({ ...releasedTemplate, version: '1.0.0' });
    renderPreview();

    await fromMore(user, /^publish$/i);

    await screen.findByRole('dialog');
    expect(screen.getByRole('textbox', { name: /^version/i })).toHaveValue('1.0.1');
  });

  it('prefills the released version when there are no unpublished changes', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue({ ...releasedTemplate, version: '1.0.0', has_unpublished_changes: false });
    renderPreview();

    await fromMore(user, /^publish$/i);

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('textbox', { name: /^version/i })).toHaveValue('1.0.0');
    expect(within(dialog).getByText(/no changes since version 1\.0\.0/i)).toBeInTheDocument();
  });

  it('publishes a version with a change summary and reloads the template', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue(releasedTemplate);
    (templateService.publish as ReturnType<typeof vi.fn>).mockResolvedValue({
      template: { ...releasedTemplate, published_version: '1.1.0', has_unpublished_changes: false },
      snapshotCreated: true,
    });
    renderPreview();

    await fromMore(user, /^publish$/i);
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: /change summary/i }), 'More replicas');
    await user.click(within(dialog).getByRole('button', { name: /^publish$/i }));

    await waitFor(() => {
      expect(templateService.publish).toHaveBeenCalledWith('t1', { version: '1.1.0', change_summary: 'More replicas' });
      expect(screen.getByText('Published version 1.1.0.')).toBeInTheDocument();
    });
    expect(templateService.get).toHaveBeenCalledTimes(2);
  }, 15000);

  it('shows an inline error when the version already exists (409)', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue(releasedTemplate);
    (templateService.publish as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 409, data: { error: 'Version 1.1.0 already exists' } },
    });
    renderPreview();

    await fromMore(user, /^publish$/i);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /^publish$/i }));

    expect(await within(dialog).findByText(/version 1\.1\.0 already exists/i)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('tells the user when nothing changed since the latest release', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue({ ...releasedTemplate, version: '1.0.0', has_unpublished_changes: false });
    (templateService.publish as ReturnType<typeof vi.fn>).mockResolvedValue({
      template: { ...releasedTemplate, published_version: '1.0.0' },
      snapshotCreated: false,
    });
    renderPreview();

    await fromMore(user, /^publish$/i);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /^publish$/i }));

    expect(await screen.findByText(/no changes since version 1\.0\.0/i)).toBeInTheDocument();
  });

  it('unpublishes the template', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue(releasedTemplate);
    (templateService.unpublish as ReturnType<typeof vi.fn>).mockResolvedValue({ ...releasedTemplate, is_published: false });
    renderPreview();

    await fromMore(user, /^unpublish$/i);
    // Confirmation is required: nothing happens before confirm.
    const confirm = await screen.findByRole('dialog');
    expect(within(confirm).getByText(/use template and quick deploy/i)).toBeInTheDocument();
    expect(templateService.unpublish).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: /^unpublish$/i }));

    await waitFor(() => {
      expect(templateService.unpublish).toHaveBeenCalledWith('t1');
      expect(screen.getByText(/template unpublished/i)).toBeInTheDocument();
    });
  });

  it('shows an error when unpublish fails', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue(releasedTemplate);
    (templateService.unpublish as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));
    renderPreview();

    await fromMore(user, /^unpublish$/i);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^unpublish$/i }));

    expect(await screen.findByText('Failed to unpublish template')).toBeInTheDocument();
  });

  it('does not unpublish when the confirmation is cancelled', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue(releasedTemplate);
    renderPreview();

    await fromMore(user, /^unpublish$/i);
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /cancel/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(templateService.unpublish).not.toHaveBeenCalled();
  });

  it('shows the server message for any publish 409', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue(releasedTemplate);
    (templateService.publish as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 409, data: { error: 'Template is being changed by another request' } },
    });
    renderPreview();

    await fromMore(user, /^publish$/i);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /^publish$/i }));

    expect(await within(dialog).findByText('Template is being changed by another request')).toBeInTheDocument();
  });

  const withReleasedCharts = {
    ...releasedTemplate,
    published_charts: [
      { ...mockTemplate.charts[0], id: 'pub-1', chart_name: 'released-frontend', default_values: 'replicaCount: 1' },
    ],
  };

  it('shows the released charts to users who cannot manage the template', async () => {
    authState.user = { id: '2', username: 'dev', role: 'user', display_name: 'Dev' };
    mockGet().mockResolvedValue(withReleasedCharts);
    renderPreview();

    expect(await screen.findByRole('heading', { level: 2, name: '1. released-frontend' })).toBeInTheDocument();
    expect(screen.getByText('Released (v1.0.0)')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: '1. frontend' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /working copy/i })).not.toBeInTheDocument();
  });

  it('shows the working copy to managers and lets them switch to the release', async () => {
    const user = userEvent.setup();
    mockGet().mockResolvedValue(withReleasedCharts);
    renderPreview();

    expect(await screen.findByRole('heading', { level: 2, name: '1. frontend' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Working copy' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'Released (v1.0.0)' }));

    expect(await screen.findByRole('heading', { level: 2, name: '1. released-frontend' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: '1. frontend' })).not.toBeInTheDocument();
  });

  it('shows only the released version chip to users who cannot manage the template', async () => {
    authState.user = { id: '2', username: 'dev', role: 'user', display_name: 'Dev' };
    // The API gives non-managers charts = published_charts.
    mockGet().mockResolvedValue({ ...withReleasedCharts, charts: withReleasedCharts.published_charts });
    renderPreview();

    await screen.findByRole('heading', { level: 1, name: 'Web Stack Template' });
    expect(metaItem('Released v1.0.0')).toBeInTheDocument();
    expect(screen.queryByText(/working copy/i)).not.toBeInTheDocument();
    expect(screen.queryByText('v1.1.0')).not.toBeInTheDocument();
    expect(screen.queryByText(/unpublished changes/i)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '1. released-frontend' })).toBeInTheDocument();
  });

  it('shows both labelled version chips to managers', async () => {
    mockGet().mockResolvedValue(releasedTemplate);
    renderPreview();

    await screen.findByRole('heading', { level: 1, name: 'Web Stack Template' });
    expect(metaItem('Working copy v1.1.0 (draft)')).toBeInTheDocument();
    expect(metaItem('Released v1.0.0')).toBeInTheDocument();
  });
});
