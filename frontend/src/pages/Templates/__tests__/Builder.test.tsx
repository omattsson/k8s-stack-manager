import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import Builder from '../Builder';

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
    create: vi.fn(),
    update: vi.fn(),
    addChart: vi.fn(),
    updateChart: vi.fn(),
    deleteChart: vi.fn(),
    publish: vi.fn(),
  },
  teamService: {
    list: vi.fn().mockResolvedValue([]),
    listMine: vi.fn().mockResolvedValue([]),
  },
}));

const mockShowInfo = vi.fn();
const mockShowSuccess = vi.fn();
vi.mock('../../../context/NotificationContext', () => ({
  useNotification: () => ({
    showSuccess: mockShowSuccess,
    showError: vi.fn(),
    showWarning: vi.fn(),
    showInfo: mockShowInfo,
  }),
}));

vi.mock('../../../components/YamlEditor', async () => {
  const { useEffect } = await import('react');
  const { checkYamlValues } = await import('../../../utils/yamlValidation');
  const MockYamlEditor = (props: {
    label?: string;
    labelEnd?: import('react').ReactNode;
    value: string;
    readOnly?: boolean;
    onChange?: (val: string) => void;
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
        {props.readOnly && <span>read-only</span>}
        {!props.readOnly && props.onChange && (
          <>
            <button type="button" onClick={() => props.onChange!('new: value')}>change-yaml</button>
            <button type="button" onClick={() => props.onChange!('tag: {{.Branch}}')}>break {props.label}</button>
            <button type="button" onClick={() => props.onChange!('tag: main')}>fix {props.label}</button>
            <button type="button" onClick={() => props.onChange!('tag: {{.Other}}')}>other {props.label}</button>
            <button type="button" onClick={() => props.onChange!('a: 1\na: 2')}>duplicate {props.label}</button>
          </>
        )}
      </div>
    );
  };
  return { default: MockYamlEditor };
});

import { templateService, teamService } from '../../../api/client';

describe('Templates Builder', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('shows the New template header in create mode', () => {
    render(
      <MemoryRouter initialEntries={['/templates/new']}>
        <Routes>
          <Route path="/templates/new" element={<Builder />} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByRole('heading', { level: 1, name: 'New template' })).toBeInTheDocument();
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(crumbs).getByRole('link', { name: 'Templates' })).toHaveAttribute('href', '/templates');
    expect(screen.getByText('Save creates a draft. Publish to make it available to definitions.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Details' })).toBeInTheDocument();
  });

  it('shows loading spinner in edit mode while fetching', () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter initialEntries={['/templates/t1/edit']}>
        <Routes>
          <Route path="/templates/:id/edit" element={<Builder />} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('populates form fields in edit mode', async () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 't1',
      name: 'My Template',
      description: 'A cool template',
      category: 'Web',
      version: '2.0',
      default_branch: 'develop',
      is_published: true,
      charts: [],
    });
    render(
      <MemoryRouter initialEntries={['/templates/t1/edit']}>
        <Routes>
          <Route path="/templates/:id/edit" element={<Builder />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Edit template' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('My Template')).toBeInTheDocument();
    expect(screen.getByDisplayValue('A cool template')).toBeInTheDocument();
    expect(screen.getByDisplayValue('2.0')).toBeInTheDocument();
    expect(screen.getByDisplayValue('develop')).toBeInTheDocument();
  });

  it('shows error alert when fetch fails in edit mode', async () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Not found'));
    render(
      <MemoryRouter initialEntries={['/templates/t1/edit']}>
        <Routes>
          <Route path="/templates/:id/edit" element={<Builder />} />
        </Routes>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText('Failed to load template')).toBeInTheDocument();
    });
  });

  it('creates a new template on save', async () => {
    const user = userEvent.setup();
    (templateService.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'new-t',
      name: 'New Template',
    });
    render(
      <MemoryRouter initialEntries={['/templates/new']}>
        <Routes>
          <Route path="/templates/new" element={<Builder />} />
        </Routes>
      </MemoryRouter>
    );

    const nameInput = screen.getByRole('textbox', { name: /^name$/i });
    await user.type(nameInput, 'New Template');

    await user.click(screen.getByRole('button', { name: /save draft/i }));

    await waitFor(() => {
      expect(templateService.create).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'New Template' })
      );
    });
  }, 15000);

  it('adds a chart when Add Chart is clicked', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/templates/new']}>
        <Routes>
          <Route path="/templates/new" element={<Builder />} />
        </Routes>
      </MemoryRouter>
    );

    await user.click(screen.getByRole('button', { name: /add chart/i }));

    await waitFor(() => {
      // A new chart is an edit: its title carries the tag.
      expect(screen.getByRole('heading', { level: 3, name: '1. New chart Edited' })).toBeInTheDocument();
    });
  });

  it('has no Cancel button and no bar before the first edit', () => {
    render(
      <MemoryRouter initialEntries={['/templates/new']}>
        <Routes>
          <Route path="/templates/new" element={<Builder />} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.queryByRole('button', { name: /cancel/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Page actions' })).not.toBeInTheDocument();
  });

  const publishedTemplate = {
    id: 't1',
    name: 'My Template',
    description: '',
    category: 'Web',
    version: '1.0.0',
    default_branch: 'main',
    is_published: true,
    published_version: '1.0.0',
    has_unpublished_changes: false,
    charts: [],
  };

  const renderEdit = () =>
    render(
      <MemoryRouter initialEntries={['/templates/t1/edit']}>
        <Routes>
          <Route path="/templates/:id/edit" element={<Builder />} />
        </Routes>
      </MemoryRouter>
    );

  /** The bar shows from the first edit: change the description. */
  const editDescription = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.type(screen.getByRole('textbox', { name: /^description/i }), ' x');
  };

  it('tells what a save does for a released template, in the header and the bar', async () => {
    const user = userEvent.setup();
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...publishedTemplate, version: '1.1.0' });
    renderEdit();
    expect(await screen.findByText('Changes go into the working copy (v1.1.0). Stacks keep using v1.0.0 until you publish.')).toBeInTheDocument();
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(crumbs).getByRole('link', { name: 'My Template' })).toHaveAttribute('href', '/templates/t1');
    expect(within(crumbs).getByText('Edit template')).toBeInTheDocument();
    await editDescription(user);
    const bar = screen.getByRole('region', { name: 'Page actions' });
    expect(within(bar).getByText('Publishing makes v1.1.0 the version new definitions get. Existing definitions are offered an upgrade.')).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: /save and publish/i })).toBeInTheDocument();
  });

  it('tells what a save does for a template without a release', async () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...publishedTemplate, is_published: false, published_version: null });
    renderEdit();
    expect(await screen.findByText('Changes go into the working copy (v1.0.0). Publish to make it available to definitions.')).toBeInTheDocument();
  });

  it('shows the bar from the first edit with a summary, and marks the field Edited until the value returns', async () => {
    const user = userEvent.setup();
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(publishedTemplate);
    renderEdit();
    await screen.findByDisplayValue('My Template');
    expect(screen.queryByRole('region', { name: 'Page actions' })).not.toBeInTheDocument();
    const field = screen.getByRole('textbox', { name: /^description/i });
    await user.type(field, 'x');
    expect(screen.getByRole('region', { name: 'Page actions' })).toHaveTextContent('Unsaved changes: description');
    expect(screen.getByRole('textbox', { name: 'Description Edited' })).toBe(field);
    await user.clear(field);
    expect(screen.queryByRole('region', { name: 'Page actions' })).not.toBeInTheDocument();
    expect(screen.queryByText('Edited')).not.toBeInTheDocument();
  });

  it('Discard restores the loaded values and hides the bar', async () => {
    const user = userEvent.setup();
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...publishedTemplate, charts: twoCharts });
    renderEdit();
    await screen.findByDisplayValue('My Template');
    await user.type(screen.getByRole('textbox', { name: /^name/i }), ' 2');
    await user.click(screen.getByRole('button', { name: 'Remove 1. api' }));
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByDisplayValue('My Template')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['1. api', '2. web']);
    expect(screen.queryByRole('region', { name: 'Page actions' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Details' })).toHaveFocus();
    expect(templateService.update).not.toHaveBeenCalled();
  });

  it('lists changed chart fields, chart order, added and removed charts in the summary', async () => {
    const user = userEvent.setup();
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...publishedTemplate,
      charts: [...twoCharts, { ...twoCharts[1], id: 'c3', chart_name: 'db', deploy_order: 3 }],
    });
    renderEdit();
    await screen.findByDisplayValue('My Template');
    await user.type(screen.getByRole('textbox', { name: /^chart version/i }), '2');
    expect(screen.getByRole('textbox', { name: /^chart version Edited/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Move down 1. api' }));
    await user.click(screen.getByRole('button', { name: 'Remove 3. db' }));
    await user.click(screen.getByRole('button', { name: /add chart/i }));
    expect(screen.getByRole('heading', { level: 3, name: '3. New chart Edited' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Page actions' })).toHaveTextContent(
      'Unsaved changes: api chart version, chart order, added new chart, removed db',
    );
  });

  it('shows the YAML error hint as the bar warning', async () => {
    const user = userEvent.setup();
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...publishedTemplate, charts: twoCharts });
    renderEdit();
    await screen.findByDisplayValue('My Template');
    await user.click(screen.getByRole('button', { name: /break default values/i }));
    const bar = await screen.findByRole('region', { name: 'Page actions' });
    expect(within(bar).getByText('Fix the YAML errors before you save.')).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: /save draft/i })).toBeDisabled();
    expect(screen.getByText('Default values (YAML)').closest('[data-testid="yaml-editor"]')).toHaveTextContent('Edited');
  });

  it('warns on leave only while there are unsaved changes', async () => {
    const user = userEvent.setup();
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(publishedTemplate);
    renderEdit();
    await screen.findByDisplayValue('My Template');
    const leave = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    await editDescription(user);
    expect(leave()).toBe(true);
  });

  it('saves a released template as a draft and tells the user', async () => {
    const user = userEvent.setup();
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(publishedTemplate);
    (templateService.update as ReturnType<typeof vi.fn>).mockResolvedValue(publishedTemplate);
    renderEdit();
    await waitFor(() => {
      expect(screen.getByDisplayValue('My Template')).toBeInTheDocument();
    });

    await editDescription(user);
    await user.click(screen.getByRole('button', { name: /save draft/i }));

    await waitFor(() => {
      expect(mockShowInfo).toHaveBeenCalledWith('Saved as draft. Publish a new version to release the changes.');
    });
    const payload = (templateService.update as ReturnType<typeof vi.fn>).mock.calls[0][1];
    expect(payload).not.toHaveProperty('is_published');
    expect(mockNavigate).toHaveBeenCalledWith('/templates/t1');
  });

  it('does not show the draft message for a template without a release', async () => {
    const user = userEvent.setup();
    const draft = { ...publishedTemplate, is_published: false, published_version: null };
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(draft);
    (templateService.update as ReturnType<typeof vi.fn>).mockResolvedValue(draft);
    renderEdit();
    await waitFor(() => {
      expect(screen.getByDisplayValue('My Template')).toBeInTheDocument();
    });

    await editDescription(user);
    await user.click(screen.getByRole('button', { name: /save draft/i }));

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/templates/t1');
    });
    expect(mockShowInfo).not.toHaveBeenCalled();
  });

  it('saves and then publishes through the publish dialog', async () => {
    const user = userEvent.setup();
    // After the save the working copy differs from the release.
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...publishedTemplate, has_unpublished_changes: true });
    (templateService.update as ReturnType<typeof vi.fn>).mockResolvedValue(publishedTemplate);
    (templateService.publish as ReturnType<typeof vi.fn>).mockResolvedValue({
      template: { ...publishedTemplate, published_version: '1.0.1' },
      snapshotCreated: true,
    });
    renderEdit();
    await waitFor(() => {
      expect(screen.getByDisplayValue('My Template')).toBeInTheDocument();
    });

    await editDescription(user);
    await user.click(screen.getByRole('button', { name: /save and publish/i }));

    const dialog = await screen.findByRole('dialog');
    expect(screen.getByRole('textbox', { name: /^version/i })).toHaveValue('1.0.1');
    await user.click(within(dialog).getByRole('button', { name: /^publish$/i }));

    await waitFor(() => {
      expect(templateService.publish).toHaveBeenCalledWith('t1', { version: '1.0.1', change_summary: undefined });
      expect(mockShowSuccess).toHaveBeenCalledWith('Published version 1.0.1.');
      expect(mockNavigate).toHaveBeenCalledWith('/templates/t1');
    });
  }, 15000);

  const twoCharts = [
    {
      id: 'c1', stack_template_id: 't1', chart_name: 'api', repository_url: '', source_repo_url: '',
      chart_path: '', chart_version: '', default_values: '', locked_values: '', deploy_order: 1,
      required: false, created_at: '',
    },
    {
      id: 'c2', stack_template_id: 't1', chart_name: 'web', repository_url: '', source_repo_url: '',
      chart_path: '', chart_version: '', default_values: '', locked_values: '', deploy_order: 2,
      required: false, created_at: '',
    },
  ];

  it('deletes a removed chart on the server when saving', async () => {
    const user = userEvent.setup();
    const tmpl = { ...publishedTemplate, charts: twoCharts };
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(tmpl);
    (templateService.update as ReturnType<typeof vi.fn>).mockResolvedValue(tmpl);
    (templateService.deleteChart as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    renderEdit();
    await waitFor(() => {
      expect(screen.getByDisplayValue('api')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Remove 1. api' }));
    await user.click(screen.getByRole('button', { name: /save draft/i }));

    await waitFor(() => {
      expect(templateService.deleteChart).toHaveBeenCalledWith('t1', 'c1');
    });
    expect(templateService.deleteChart).toHaveBeenCalledTimes(1);
    expect(templateService.updateChart).toHaveBeenCalledTimes(1);
    expect(templateService.updateChart).toHaveBeenCalledWith('t1', 'c2', expect.objectContaining({ chart_name: 'web' }));
  });

  it('deletes a removed chart before Save and Publish releases the template', async () => {
    const user = userEvent.setup();
    const tmpl = { ...publishedTemplate, charts: twoCharts, has_unpublished_changes: true };
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(tmpl);
    (templateService.update as ReturnType<typeof vi.fn>).mockResolvedValue(tmpl);
    (templateService.deleteChart as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    (templateService.publish as ReturnType<typeof vi.fn>).mockResolvedValue({
      template: { ...tmpl, published_version: '1.0.1' },
      snapshotCreated: true,
    });
    renderEdit();
    await waitFor(() => {
      expect(screen.getByDisplayValue('api')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Remove 1. api' }));
    await user.click(screen.getByRole('button', { name: /save and publish/i }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /^publish$/i }));

    await waitFor(() => {
      expect(templateService.publish).toHaveBeenCalled();
    });
    const deleteOrder = (templateService.deleteChart as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const publishOrder = (templateService.publish as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    expect(deleteOrder).toBeLessThan(publishOrder);
  }, 15000);

  it('shows an error and does not navigate when deleting a chart fails', async () => {
    const user = userEvent.setup();
    const tmpl = { ...publishedTemplate, charts: twoCharts };
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(tmpl);
    (templateService.update as ReturnType<typeof vi.fn>).mockResolvedValue(tmpl);
    (templateService.deleteChart as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));
    renderEdit();
    await waitFor(() => {
      expect(screen.getByDisplayValue('api')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Remove 1. api' }));
    await user.click(screen.getByRole('button', { name: /save draft/i }));

    expect(await screen.findByText('Failed to save template')).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('keeps an edit when a late, stale template response arrives (StrictMode, #596)', async () => {
    // StrictMode runs the load effect twice. The first (stale) response comes last.
    let resolveFirst: (v: unknown) => void = () => {};
    let resolveSecond: (v: unknown) => void = () => {};
    (templateService.get as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(new Promise((r) => { resolveFirst = r; }))
      .mockReturnValueOnce(new Promise((r) => { resolveSecond = r; }));
    const user = userEvent.setup();
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/templates/t1/edit']}>
          <Routes>
            <Route path="/templates/:id/edit" element={<Builder />} />
          </Routes>
        </MemoryRouter>
      </StrictMode>
    );
    await waitFor(() => expect(templateService.get).toHaveBeenCalledTimes(2));
    await act(async () => resolveSecond({ id: 't1', name: 'My Template', description: '', category: 'Web', version: '1.0.0', default_branch: 'main', charts: [] }));
    const field = await screen.findByDisplayValue('My Template');
    await user.clear(field);
    await user.type(field, 'Renamed Template');
    await act(async () => resolveFirst({ id: 't1', name: 'My Template', description: '', category: 'Web', version: '1.0.0', default_branch: 'main', charts: [] }));
    expect(screen.getByDisplayValue('Renamed Template')).toBeInTheDocument();
  });

  describe('chart values validation (#756)', () => {
    const templateWithChart = {
      id: 't1',
      name: 'My Template',
      description: '',
      category: '',
      version: '1.0',
      default_branch: 'main',
      is_published: false,
      charts: [
        {
          id: 'c1',
          chart_name: 'web',
          repository_url: '',
          source_repo_url: '',
          chart_path: '',
          chart_version: '',
          default_values: 'a: 1',
          locked_values: 'b: 2',
          deploy_order: 1,
          required: false,
        },
      ],
    };

    const renderChart = async () => {
      (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(templateWithChart);
      render(
        <MemoryRouter initialEntries={['/templates/t1/edit']}>
          <Routes>
            <Route path="/templates/:id/edit" element={<Builder />} />
          </Routes>
        </MemoryRouter>
      );
      await screen.findByRole('heading', { level: 1, name: 'Edit template' });
    };

    it('blocks both save buttons for a default values error and for a locked values error', async () => {
      const user = userEvent.setup();
      await renderChart();
      await user.click(screen.getByRole('button', { name: /break default values/i }));
      const save = await screen.findByRole('button', { name: /save draft/i });
      const publish = screen.getByRole('button', { name: /save and publish/i });
      await waitFor(() => expect(save).toBeDisabled());
      expect(publish).toBeDisabled();
      await user.click(screen.getByRole('button', { name: /break locked values/i }));
      await user.click(screen.getByRole('button', { name: /fix default values/i }));
      expect(save).toBeDisabled();
      await user.click(screen.getByRole('button', { name: /fix locked values/i }));
      await waitFor(() => expect(save).toBeEnabled());
      expect(publish).toBeEnabled();
    });

    it('does not block the save for a warning only', async () => {
      const user = userEvent.setup();
      await renderChart();
      await user.click(screen.getByRole('button', { name: /duplicate locked values/i }));
      expect(screen.getByRole('button', { name: /save draft/i })).toBeEnabled();
    });

    it('clears the error when the chart is removed', async () => {
      const user = userEvent.setup();
      await renderChart();
      await user.click(screen.getByRole('button', { name: /break locked values/i }));
      const save = screen.getByRole('button', { name: /save draft/i });
      await waitFor(() => expect(save).toBeDisabled());
      await user.click(screen.getByRole('button', { name: 'Remove 1. web' }));
      await waitFor(() => expect(save).toBeEnabled());
    });

    it('shows the API 400 message', async () => {
      const user = userEvent.setup();
      await renderChart();
      (templateService.update as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 't1', name: 'My Template' });
      (templateService.updateChart as ReturnType<typeof vi.fn>).mockRejectedValue({
        response: { status: 400, data: { error: 'Invalid YAML in chart "web" locked_values: bad' } },
      });
      await user.type(screen.getByRole('textbox', { name: /^description/i }), 'x');
      await user.click(screen.getByRole('button', { name: /save draft/i }));
      expect(await screen.findByText(/Invalid YAML in chart "web" locked_values: bad/)).toBeInTheDocument();
    });
  });

  describe('stored values and partial saves (#756)', () => {
    const renderAt = (path: string) =>
      render(
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/templates/new" element={<Builder />} />
            <Route path="/templates/:id/edit" element={<Builder />} />
          </Routes>
        </MemoryRouter>
      );
    const baseTemplate = {
      id: 't1',
      name: 'My Template',
      description: '',
      category: '',
      version: '1.0',
      default_branch: 'main',
      is_published: false,
    };
    const chart = {
      id: 'c1',
      chart_name: 'web',
      repository_url: '',
      source_repo_url: '',
      chart_path: '',
      chart_version: '',
      default_values: 'a: 1',
      locked_values: 'tag: {{.Branch}}',
      deploy_order: 1,
      required: false,
    };

    it('does not block a rename while the stored value is unchanged, and blocks another invalid value', async () => {
      const user = userEvent.setup();
      (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...baseTemplate, charts: [chart] });
      renderAt('/templates/t1/edit');
      await screen.findByRole('heading', { level: 1, name: 'Edit template' });
      await user.type(screen.getByRole('textbox', { name: /^name$/i }), ' 2');
      const save = screen.getByRole('button', { name: /save draft/i });
      expect(save).toBeEnabled();
      await user.click(screen.getByRole('button', { name: /other locked values/i }));
      await waitFor(() => expect(save).toBeDisabled());
      await user.click(screen.getByRole('button', { name: /fix locked values/i }));
      await waitFor(() => expect(save).toBeEnabled());
    });

    it('creates the template with its charts in one request', async () => {
      const user = userEvent.setup();
      (templateService.create as ReturnType<typeof vi.fn>)
        .mockRejectedValueOnce({ response: { status: 400, data: { error: 'Invalid YAML in chart "a" default_values: bad' } } })
        .mockResolvedValueOnce({ id: 'new-t', name: 'T' });
      renderAt('/templates/new');
      await user.type(screen.getByRole('textbox', { name: /^name$/i }), 'T');
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      await user.type(screen.getByLabelText(/chart name/i), 'a');
      await user.click(screen.getByRole('button', { name: /save draft/i }));
      expect(await screen.findByText(/Invalid YAML in chart "a"/)).toBeInTheDocument();
      expect(templateService.create).toHaveBeenCalledWith(
        expect.objectContaining({ charts: [expect.objectContaining({ chart_name: 'a' })] })
      );
      await user.click(screen.getByRole('button', { name: /save draft/i }));
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/templates/new-t'));
      expect(templateService.addChart).not.toHaveBeenCalled();
      expect(templateService.update).not.toHaveBeenCalled();
    });

    it('updates an added chart on a retry after a chart 400: no duplicate chart', async () => {
      const user = userEvent.setup();
      (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...baseTemplate, charts: [] });
      (templateService.update as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 't1', name: 'My Template' });
      (templateService.updateChart as ReturnType<typeof vi.fn>).mockResolvedValue({});
      (templateService.addChart as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ id: 'n1' })
        .mockRejectedValueOnce({ response: { status: 400, data: { error: 'Invalid YAML in chart "b" locked_values: bad' } } })
        .mockResolvedValueOnce({ id: 'n2' });
      renderAt('/templates/t1/edit');
      await screen.findByRole('heading', { level: 1, name: 'Edit template' });
      // Add chart opens the new card and closes the others.
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      await user.type(screen.getByLabelText(/chart name/i), 'a');
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      await user.type(screen.getByLabelText(/chart name/i), 'b');
      await user.click(screen.getByRole('button', { name: /save draft/i }));
      expect(await screen.findByText(/Invalid YAML in chart "b"/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /save draft/i }));
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/templates/t1'));
      expect(templateService.create).not.toHaveBeenCalled();
      expect(templateService.updateChart).toHaveBeenCalledWith('t1', 'n1', expect.anything());
      expect(templateService.addChart).toHaveBeenCalledTimes(3);
    });

    it('keeps remove disabled during the save, and deletes a chart removed after a failed save', async () => {
      const user = userEvent.setup();
      (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...baseTemplate, charts: [] });
      (templateService.update as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 't1', name: 'My Template' });
      (templateService.updateChart as ReturnType<typeof vi.fn>).mockResolvedValue({});
      (templateService.deleteChart as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
      let resolveA: (value: { id: string }) => void = () => {};
      (templateService.addChart as ReturnType<typeof vi.fn>)
        .mockReturnValueOnce(new Promise((resolve) => { resolveA = resolve; }))
        .mockRejectedValueOnce({ response: { status: 400, data: { error: 'Invalid YAML in chart "b" locked_values: bad' } } })
        .mockResolvedValueOnce({ id: 'n2' });
      renderAt('/templates/t1/edit');
      await screen.findByRole('heading', { level: 1, name: 'Edit template' });
      // Add chart opens the new card and closes the others.
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      await user.type(screen.getByLabelText(/chart name/i), 'a');
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      await user.type(screen.getByLabelText(/chart name/i), 'b');
      await user.click(screen.getByRole('button', { name: /save draft/i }));
      await waitFor(() => expect(templateService.addChart).toHaveBeenCalledTimes(1));
      expect(screen.getByRole('button', { name: 'Remove 1. a' })).toBeDisabled();
      await act(async () => { resolveA({ id: 'n1' }); });
      expect(await screen.findByText(/Invalid YAML in chart "b"/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Remove 1. a' }));
      await user.click(screen.getByRole('button', { name: /save draft/i }));
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/templates/t1'));
      expect(templateService.deleteChart).toHaveBeenCalledWith('t1', 'n1');
      expect(templateService.updateChart).not.toHaveBeenCalled();
      expect(templateService.addChart).toHaveBeenLastCalledWith('t1', expect.objectContaining({ chart_name: 'b' }));
    });
  });
  describe('Team field (#120)', () => {
    const team = (id: string, name: string) => ({ id, name, description: '', created_at: '', updated_at: '' });
    const alpha = team('t-alpha', 'Alpha');
    const beta = team('t-beta', 'Beta');
    const mockList = teamService.list as ReturnType<typeof vi.fn>;
    const teamBox = () => screen.getByRole('combobox', { name: /^team/i });
    const pick = async (user: ReturnType<typeof userEvent.setup>, option: string) => {
      await user.click(teamBox());
      await user.click(screen.getByRole('option', { name: option }));
    };
    const save = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: /save draft/i }));

    const setupCreate = async (teams: unknown[] = [alpha, beta]) => {
      mockList.mockResolvedValue(teams);
      (templateService.create as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'new-t', name: 'T' });
      render(
        <MemoryRouter initialEntries={['/templates/new']}>
          <Routes>
            <Route path="/templates/new" element={<Builder />} />
          </Routes>
        </MemoryRouter>
      );
      await userEvent.type(screen.getByRole('textbox', { name: /^name$/i }), 'T');
    };

    const setupEdit = async (teamId?: string, charts: unknown[] = []) => {
      mockList.mockResolvedValue([alpha, beta]);
      (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: 't1', name: 'T', description: '', category: 'Web', version: '1.0.0', default_branch: 'main',
        is_published: false, charts, team_id: teamId,
      });
      (templateService.update as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 't1', name: 'T' });
      render(
        <MemoryRouter initialEntries={['/templates/t1/edit']}>
          <Routes>
            <Route path="/templates/:id/edit" element={<Builder />} />
          </Routes>
        </MemoryRouter>
      );
      await screen.findByRole('heading', { level: 1, name: 'Edit template' });
    };

    it('creates a template with the chosen team', async () => {
      const user = userEvent.setup();
      await setupCreate();
      await waitFor(() => expect(teamBox()).toBeInTheDocument());
      await pick(user, 'Beta');
      await save(user);
      await waitFor(() => expect(templateService.create).toHaveBeenCalledTimes(1));
      expect((templateService.create as ReturnType<typeof vi.fn>).mock.calls[0][0].team_id).toBe('t-beta');
    });

    it('creates a template without a team when none is chosen', async () => {
      const user = userEvent.setup();
      await setupCreate();
      await waitFor(() => expect(teamBox()).toBeInTheDocument());
      await save(user);
      await waitFor(() => expect(templateService.create).toHaveBeenCalledTimes(1));
      expect((templateService.create as ReturnType<typeof vi.fn>).mock.calls[0][0]).not.toHaveProperty('team_id');
    });

    it('hides the field when no team exists', async () => {
      await setupCreate([]);
      await waitFor(() => expect(mockList).toHaveBeenCalled());
      expect(screen.queryByRole('combobox', { name: /^team/i })).not.toBeInTheDocument();
    });

    it('shows the stored team on edit and leaves it out of a save that does not change it', async () => {
      const user = userEvent.setup();
      await setupEdit('t-alpha');
      await waitFor(() => expect(teamBox()).toHaveTextContent('Alpha'));
      await user.type(screen.getByRole('textbox', { name: /^description/i }), 'x');
      await save(user);
      await waitFor(() => expect(templateService.update).toHaveBeenCalledTimes(1));
      expect((templateService.update as ReturnType<typeof vi.fn>).mock.calls[0][1]).not.toHaveProperty('team_id');
    });

    it('sends the new team on edit', async () => {
      const user = userEvent.setup();
      await setupEdit('t-alpha');
      await waitFor(() => expect(teamBox()).toHaveTextContent('Alpha'));
      await pick(user, 'Beta');
      await save(user);
      await waitFor(() => expect(templateService.update).toHaveBeenCalledTimes(1));
      expect((templateService.update as ReturnType<typeof vi.fn>).mock.calls[0][1].team_id).toBe('t-beta');
    });

    it('sends the stored team again after a save that stopped at a chart request', async () => {
      const user = userEvent.setup();
      const chart = { id: 'c1', chart_name: 'a', repository_url: '', source_repo_url: '', chart_path: '', chart_version: '', default_values: '', locked_values: '', deploy_order: 0, required: false };
      await setupEdit('t-alpha', [chart]);
      (templateService.deleteChart as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('x'));
      await waitFor(() => expect(teamBox()).toHaveTextContent('Alpha'));
      await user.click(screen.getByRole('button', { name: 'Remove 1. a' }));
      await pick(user, 'Beta');
      await save(user);
      await waitFor(() => expect(templateService.update).toHaveBeenCalledTimes(1));
      await screen.findByRole('alert');
      await pick(user, 'Alpha');
      await save(user);
      await waitFor(() => expect(templateService.update).toHaveBeenCalledTimes(2));
      expect((templateService.update as ReturnType<typeof vi.fn>).mock.calls[1][1].team_id).toBe('t-alpha');
    });

    it('sends an empty team_id to remove the team on edit', async () => {
      const user = userEvent.setup();
      await setupEdit('t-alpha');
      await waitFor(() => expect(teamBox()).toHaveTextContent('Alpha'));
      await pick(user, 'No team');
      await save(user);
      await waitFor(() => expect(templateService.update).toHaveBeenCalledTimes(1));
      expect((templateService.update as ReturnType<typeof vi.fn>).mock.calls[0][1].team_id).toBe('');
    });
  });

  describe('chart cards in deploy order (#828)', () => {
    const chartRow = (id: string, name: string, order: number, extra: Record<string, unknown> = {}) => ({
      id, stack_template_id: 't1', chart_name: name, repository_url: 'oci://registry/charts', source_repo_url: '',
      chart_path: name, chart_version: '1.0.0', default_values: '', locked_values: '', deploy_order: order,
      required: false, created_at: '', ...extra,
    });
    const tmpl = (charts: unknown[]) => ({
      id: 't1', name: 'T', description: '', category: 'Web', version: '1.0.0', default_branch: 'main',
      is_published: false, charts,
    });
    const renderEditWith = async (charts: unknown[]) => {
      (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(tmpl(charts));
      (templateService.update as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 't1', name: 'T' });
      (templateService.updateChart as ReturnType<typeof vi.fn>).mockResolvedValue({});
      render(
        <MemoryRouter initialEntries={['/templates/t1/edit']}>
          <Routes>
            <Route path="/templates/:id/edit" element={<Builder />} />
          </Routes>
        </MemoryRouter>
      );
      await screen.findByDisplayValue('T');
    };
    const cardTitles = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);

    it('sorts the charts by deploy_order, ties by name, on load', async () => {
      await renderEditWith([chartRow('c1', 'web', 2), chartRow('c2', 'db', 1), chartRow('c3', 'api', 2)]);
      expect(cardTitles()).toEqual(['1. db', '2. api', '3. web']);
    });

    it('has no Deploy Order field', async () => {
      await renderEditWith([chartRow('c1', 'web', 1)]);
      expect(screen.queryByLabelText(/deploy order/i)).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 2, name: 'Charts, in deploy order' })).toBeInTheDocument();
    });

    it('opens only the first card; the others show a one-line summary', async () => {
      await renderEditWith([chartRow('c1', 'api', 1), chartRow('c2', 'web', 2, { chart_version: '2.0.0' })]);
      expect(screen.getAllByLabelText(/chart name/i)).toHaveLength(1);
      expect(screen.getByLabelText(/chart name/i)).toHaveValue('api');
      expect(screen.getByText('oci://registry/charts/web, version 2.0.0')).toBeInTheDocument();
    });

    it('Edit opens a closed card and closes the open one', async () => {
      const user = userEvent.setup();
      await renderEditWith([chartRow('c1', 'api', 1), chartRow('c2', 'web', 2)]);
      expect(screen.queryByRole('button', { name: 'Edit 1. api' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Edit 2. web' }));
      expect(screen.getByLabelText(/chart name/i)).toHaveValue('web');
      expect(screen.getByRole('button', { name: 'Edit 1. api' })).toBeInTheDocument();
    });

    it('Move up and Move down reorder the cards; the first has no Move up, the last no Move down', async () => {
      const user = userEvent.setup();
      await renderEditWith([chartRow('c1', 'api', 1), chartRow('c2', 'web', 2), chartRow('c3', 'db', 3)]);
      expect(screen.queryByRole('button', { name: 'Move up 1. api' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Move down 3. db' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Move down 1. api' }));
      expect(cardTitles()).toEqual(['1. web', '2. api', '3. db']);
      // Focus follows the moved card: its button can be gone at the end of the list.
      expect(screen.getByRole('heading', { level: 3, name: '2. api' })).toHaveFocus();
      await user.click(screen.getByRole('button', { name: 'Move up 3. db' }));
      expect(cardTitles()).toEqual(['1. web', '2. db', '3. api']);
    });

    it('saves deploy_order 1 to N in the order shown', async () => {
      const user = userEvent.setup();
      await renderEditWith([chartRow('c1', 'api', 5), chartRow('c2', 'web', 5)]);
      await user.click(screen.getByRole('button', { name: 'Move down 1. api' }));
      await user.click(screen.getByRole('button', { name: /save draft/i }));
      await waitFor(() => expect(templateService.updateChart).toHaveBeenCalledTimes(2));
      expect(templateService.updateChart).toHaveBeenCalledWith('t1', 'c2', expect.objectContaining({ deploy_order: 1 }));
      expect(templateService.updateChart).toHaveBeenCalledWith('t1', 'c1', expect.objectContaining({ deploy_order: 2 }));
    });

    it('creates a template with deploy_order 1 to N', async () => {
      const user = userEvent.setup();
      (templateService.create as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'new-t', name: 'T' });
      render(
        <MemoryRouter initialEntries={['/templates/new']}>
          <Routes>
            <Route path="/templates/new" element={<Builder />} />
          </Routes>
        </MemoryRouter>
      );
      await user.type(screen.getByRole('textbox', { name: /^name$/i }), 'T');
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      await user.type(screen.getByLabelText(/chart name/i), 'a');
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      expect(screen.getByRole('heading', { level: 3, name: '2. New chart Edited' })).toBeInTheDocument();
      await user.type(screen.getByLabelText(/chart name/i), 'b');
      await user.click(screen.getByRole('button', { name: /save draft/i }));
      await waitFor(() => expect(templateService.create).toHaveBeenCalledTimes(1));
      expect((templateService.create as ReturnType<typeof vi.fn>).mock.calls[0][0].charts.map(
        (c: { chart_name: string; deploy_order: number }) => [c.chart_name, c.deploy_order],
      )).toEqual([['a', 1], ['b', 2]]);
    });

    it('keeps a YAML error with its chart after a move and shows it on the closed card', async () => {
      const user = userEvent.setup();
      await renderEditWith([chartRow('c1', 'api', 1), chartRow('c2', 'web', 2)]);
      await user.click(screen.getByRole('button', { name: /break default values/i }));
      const save = await screen.findByRole('button', { name: /save draft/i });
      await waitFor(() => expect(save).toBeDisabled());
      await user.click(screen.getByRole('button', { name: 'Move down 1. api' }));
      await user.click(screen.getByRole('button', { name: 'Edit 1. web' }));
      // api is closed now: its summary names the error, and the save stays blocked.
      expect(screen.getByText('YAML error')).toBeInTheDocument();
      expect(save).toBeDisabled();
      await user.click(screen.getByRole('button', { name: 'Remove 2. api' }));
      await waitFor(() => expect(save).toBeEnabled());
    });

    it('labels the fields as the design does', async () => {
      await renderEditWith([chartRow('c1', 'api', 1)]);
      for (const label of ['Chart name', 'Repository URL', 'Chart version', 'Chart path', 'Source repo URL']) {
        // A required field adds an asterisk to its label.
        expect(screen.getByLabelText(new RegExp(`^${label}`))).toBeInTheDocument();
      }
      expect(screen.getByRole('checkbox', { name: 'Required: definitions cannot remove this chart' })).not.toBeChecked();
      expect(screen.getByText('Default values (YAML)')).toBeInTheDocument();
      expect(screen.getByText('Locked values (YAML)')).toBeInTheDocument();
    });

    it('moves focus to the opened card heading after Edit', async () => {
      const user = userEvent.setup();
      await renderEditWith([chartRow('c1', 'api', 1), chartRow('c2', 'web', 2)]);
      await user.click(screen.getByRole('button', { name: 'Edit 2. web' }));
      expect(screen.getByRole('heading', { level: 3, name: '2. web' })).toHaveFocus();
    });

    it('moves focus to the next card heading after Remove, and to Add chart when no card is left', async () => {
      const user = userEvent.setup();
      await renderEditWith([chartRow('c1', 'api', 1), chartRow('c2', 'web', 2)]);
      await user.click(screen.getByRole('button', { name: 'Remove 1. api' }));
      expect(screen.getByRole('heading', { level: 3, name: '1. web' })).toHaveFocus();
      await user.click(screen.getByRole('button', { name: 'Remove 1. web' }));
      expect(screen.getByRole('button', { name: 'Add chart' })).toHaveFocus();
    });

    it('disables Add chart while a save runs', async () => {
      const user = userEvent.setup();
      await renderEditWith([chartRow('c1', 'api', 1)]);
      (templateService.update as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
      await user.type(screen.getByRole('textbox', { name: /^description/i }), 'x');
      await user.click(screen.getByRole('button', { name: /save draft/i }));
      expect(screen.getByRole('button', { name: 'Add chart' })).toBeDisabled();
    });

    it('Discard after a partly failed save reloads the template from the server', async () => {
      const user = userEvent.setup();
      await renderEditWith([chartRow('c1', 'api', 1), chartRow('c2', 'web', 2)]);
      (templateService.deleteChart as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
      (templateService.updateChart as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));
      await user.click(screen.getByRole('button', { name: 'Remove 2. web' }));
      await user.click(screen.getByRole('button', { name: /save draft/i }));
      await screen.findByRole('alert');
      // The server deleted web before the chart update failed.
      (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(tmpl([chartRow('c1', 'api', 1)]));
      await user.click(screen.getByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(templateService.get).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(cardTitles()).toEqual(['1. api']));
      expect(screen.queryByRole('region', { name: 'Page actions' })).not.toBeInTheDocument();
    });

    it('Discard without a failed save does not reload', async () => {
      const user = userEvent.setup();
      await renderEditWith([chartRow('c1', 'api', 1)]);
      await user.type(screen.getByRole('textbox', { name: /^description/i }), 'x');
      await user.click(screen.getByRole('button', { name: 'Discard' }));
      expect(templateService.get).toHaveBeenCalledTimes(1);
    });
  });
});
