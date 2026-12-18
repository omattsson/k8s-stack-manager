import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import Instantiate from '../Instantiate';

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
    instantiate: vi.fn(),
  },
  teamService: {
    list: vi.fn(),
    listMine: vi.fn(),
  },
}));

vi.mock('../../../components/YamlEditor', async () => {
  const { useEffect } = await import('react');
  const { checkYamlValues } = await import('../../../utils/yamlValidation');
  const MockYamlEditor = (props: {
    label?: string;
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
        <span>{props.label}</span>
        <pre>{props.value}</pre>
        {props.readOnly && <span>read-only</span>}
        {!props.readOnly && props.onChange && (
          <>
            <button type="button" onClick={() => props.onChange!('new: value')}>change-yaml</button>
            <button type="button" onClick={() => props.onChange!('tag: {{.Branch}}')}>break {props.label}</button>
            <button type="button" onClick={() => props.onChange!('tag: main')}>fix {props.label}</button>
            <button type="button" onClick={() => props.onChange!('a: 1\na: 2')}>duplicate {props.label}</button>
          </>
        )}
      </div>
    );
  };
  return { default: MockYamlEditor };
});

import { templateService, teamService } from '../../../api/client';

const mockTemplate = {
  id: 't1',
  name: 'Web Stack Template',
  description: 'A web stack',
  category: 'Web',
  version: '1.0',
  owner_id: 'user1',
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
    {
      id: 'tc2',
      stack_template_id: 't1',
      chart_name: 'monitoring',
      repository_url: '',
      source_repo_url: '',
      chart_path: '',
      chart_version: '',
      default_values: 'enabled: true',
      locked_values: '',
      deploy_order: 2,
      required: false,
      created_at: '',
    },
  ],
};

describe('Templates Instantiate', () => {
  beforeEach(() => {
    (teamService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('shows loading spinner while fetching template', () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter initialEntries={['/templates/t1/use']}>
        <Routes>
          <Route path="/templates/:id/use" element={<Instantiate />} />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('displays template data and pre-filled form', async () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockTemplate);
    render(
      <MemoryRouter initialEntries={['/templates/t1/use']}>
        <Routes>
          <Route path="/templates/:id/use" element={<Instantiate />} />
        </Routes>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Use Web Stack Template' })).toBeInTheDocument();
    });
    // Pre-filled definition name
    expect(screen.getByDisplayValue('Web Stack Template - My Stack')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '1. frontend' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: '2. monitoring' })).toBeInTheDocument();
    expect(screen.queryByText('Required')).not.toBeInTheDocument();
  });

  it('shows error alert when template fetch fails', async () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Not found'));
    render(
      <MemoryRouter initialEntries={['/templates/t1/use']}>
        <Routes>
          <Route path="/templates/:id/use" element={<Instantiate />} />
        </Routes>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText('Failed to load template')).toBeInTheDocument();
    });
  });

  it('creates stack definition on instantiate', async () => {
    const user = userEvent.setup();
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockTemplate);
    (templateService.instantiate as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'def-new',
      name: 'Web Stack Template - My Stack',
    });

    render(
      <MemoryRouter initialEntries={['/templates/t1/use']}>
        <Routes>
          <Route path="/templates/:id/use" element={<Instantiate />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Use Web Stack Template' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Create definition' }));

    await waitFor(() => {
      expect(templateService.instantiate).toHaveBeenCalledWith('t1', expect.objectContaining({
        name: 'Web Stack Template - My Stack',
      }));
    });
    expect(mockNavigate).toHaveBeenCalledWith('/stack-definitions/def-new/edit');
  });

  it('explains a 409 for a template without a published version', async () => {
    const user = userEvent.setup();
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockTemplate);
    (templateService.instantiate as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 409, data: { error: 'Template has no published version' } },
    });

    render(
      <MemoryRouter initialEntries={['/templates/t1/use']}>
        <Routes>
          <Route path="/templates/:id/use" element={<Instantiate />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Use Web Stack Template' })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Create definition' }));

    expect(await screen.findByText(/has no published version\. ask the template owner to publish/i)).toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('warns up front and blocks submit when the template has no published version', async () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...mockTemplate,
      published_version: null,
      published_charts: null,
    });
    render(
      <MemoryRouter initialEntries={['/templates/t1/use']}>
        <Routes>
          <Route path="/templates/:id/use" element={<Instantiate />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByText(/has no published version/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create definition' })).toBeDisabled();
  });

  it('shows the published charts and keys overrides by chart name', async () => {
    const user = userEvent.setup();
    const workingChart = mockTemplate.charts[0];
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...mockTemplate,
      published_version: '1.0.0',
      published_charts: [
        { ...workingChart, id: 'pub-1', chart_name: 'released-chart', default_values: 'released: true' },
      ],
    });
    (templateService.instantiate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'def-new' });

    render(
      <MemoryRouter initialEntries={['/templates/t1/use']}>
        <Routes>
          <Route path="/templates/:id/use" element={<Instantiate />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { level: 2, name: '1. released-chart' })).toBeInTheDocument();
    expect(screen.queryByText(workingChart.chart_name)).not.toBeInTheDocument();
    expect(screen.getByText('released: true')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /change-yaml/i }));
    await user.click(screen.getByRole('button', { name: 'Create definition' }));

    await waitFor(() => {
      expect(templateService.instantiate).toHaveBeenCalledWith('t1', expect.objectContaining({
        chart_overrides: { 'released-chart': 'new: value' },
      }));
    });
  });

  it('warns and blocks submit when the template is unpublished', async () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...mockTemplate,
      is_published: false,
      published_version: '1.0.0',
      published_charts: mockTemplate.charts,
    });
    render(
      <MemoryRouter initialEntries={['/templates/t1/use']}>
        <Routes>
          <Route path="/templates/:id/use" element={<Instantiate />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByText(/this template is unpublished/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create definition' })).toBeDisabled();
  });

  it('says it creates a definition from the release, with breadcrumbs', async () => {
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockTemplate, published_version: '1.2.0' });
    render(
      <MemoryRouter initialEntries={['/templates/t1/use']}>
        <Routes>
          <Route path="/templates/:id/use" element={<Instantiate />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByText('This creates a stack definition from template v1.2.0. You then create stacks from the definition.')).toBeInTheDocument();
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(crumbs).getByRole('link', { name: 'Templates' })).toHaveAttribute('href', '/templates');
    expect(within(crumbs).getByRole('link', { name: 'Web Stack Template' })).toHaveAttribute('href', '/templates/t1');
    expect(within(crumbs).getByText('Use Web Stack Template')).toBeInTheDocument();
    expect(screen.queryByText(/Creates a definition from version/)).not.toBeInTheDocument();
  });

  it('navigates back when Cancel is clicked', async () => {
    const user = userEvent.setup();
    (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockTemplate);

    render(
      <MemoryRouter initialEntries={['/templates/t1/use']}>
        <Routes>
          <Route path="/templates/:id/use" element={<Instantiate />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Use Web Stack Template' })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /cancel/i }));
    expect(mockNavigate).toHaveBeenCalledWith('/templates/t1');
  });

  it('keeps a typed name when a late, stale template response arrives (StrictMode)', async () => {
    // StrictMode runs the load effect twice. The first (stale) response comes last.
    let resolveFirst: (v: unknown) => void = () => {};
    let resolveSecond: (v: unknown) => void = () => {};
    (templateService.get as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(new Promise((r) => { resolveFirst = r; }))
      .mockReturnValueOnce(new Promise((r) => { resolveSecond = r; }));
    const user = userEvent.setup();
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/templates/t1/use']}>
          <Routes>
            <Route path="/templates/:id/use" element={<Instantiate />} />
          </Routes>
        </MemoryRouter>
      </StrictMode>
    );
    await waitFor(() => expect(templateService.get).toHaveBeenCalledTimes(2));

    await act(async () => resolveSecond(mockTemplate));
    const field = await screen.findByDisplayValue('Web Stack Template - My Stack');
    await user.clear(field);
    await user.type(field, 'my-own-name');

    await act(async () => resolveFirst(mockTemplate));
    expect(screen.getByDisplayValue('my-own-name')).toBeInTheDocument();
  });

  /** The card of a chart, found by its heading. */
  const section = (title: string) => screen.getByRole('region', { name: title });

  describe('design A (#829)', () => {
    const renderUse = async (tmpl: object = mockTemplate) => {
      (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(tmpl);
      render(
        <MemoryRouter initialEntries={['/templates/t1/use']}>
          <Routes>
            <Route path="/templates/:id/use" element={<Instantiate />} />
          </Routes>
        </MemoryRouter>
      );
      await screen.findByRole('heading', { level: 1, name: 'Use Web Stack Template' });
    };
    const bar = () => screen.getByRole('region', { name: 'Page actions' });

    it('shows the switch of a required chart on and disabled, with the reason', async () => {
      await renderUse();
      const required = within(section('1. frontend')).getByRole('switch', { name: 'Include' });
      expect(required).toBeChecked();
      expect(required).toBeDisabled();
      expect(within(section('1. frontend')).getByText('Required by the template')).toBeInTheDocument();
      const optional = within(section('2. monitoring')).getByRole('switch', { name: 'Include' });
      expect(optional).toBeChecked();
      expect(optional).toBeEnabled();
      expect(within(section('2. monitoring')).queryByText('Required by the template')).not.toBeInTheDocument();
    });

    it('sends the charts that are switched off as excluded_charts, and omits the field when all are included', async () => {
      const user = userEvent.setup();
      (templateService.instantiate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'def-new', name: 'x' });
      await renderUse();
      await user.click(within(bar()).getByRole('button', { name: 'Create definition' }));
      await waitFor(() => expect(templateService.instantiate).toHaveBeenCalledTimes(1));
      expect((templateService.instantiate as ReturnType<typeof vi.fn>).mock.calls[0][1]).not.toHaveProperty('excluded_charts');

      await user.click(within(section('2. monitoring')).getByRole('switch', { name: 'Include' }));
      await user.click(within(bar()).getByRole('button', { name: 'Create definition' }));
      await waitFor(() => expect(templateService.instantiate).toHaveBeenCalledTimes(2));
      expect((templateService.instantiate as ReturnType<typeof vi.fn>).mock.calls[1][1]).toMatchObject({ excluded_charts: ['monitoring'] });
    });

    it('describes the disabled switch of a required chart with its reason', async () => {
      await renderUse();
      expect(within(section('1. frontend')).getByRole('switch', { name: 'Include' })).toHaveAccessibleDescription('Required by the template');
      expect(within(section('2. monitoring')).getByRole('switch', { name: 'Include' })).not.toHaveAccessibleDescription();
    });

    it('shows the locked values read-only with the template note', async () => {
      await renderUse();
      const card = within(section('1. frontend'));
      expect(card.getByText('Locked values')).toBeInTheDocument();
      expect(card.getByText('read-only')).toBeInTheDocument();
      expect(card.getByText('Set by the template. Stacks cannot change these.')).toBeInTheDocument();
      expect(within(section('2. monitoring')).queryByText('Locked values')).not.toBeInTheDocument();
    });

    it('updates the bar summary with the name and the number of included charts', async () => {
      const user = userEvent.setup();
      await renderUse();
      expect(bar()).toHaveTextContent('Create definition “Web Stack Template - My Stack” with 2 charts');
      await user.click(within(section('2. monitoring')).getByRole('switch', { name: 'Include' }));
      expect(bar()).toHaveTextContent('Create definition “Web Stack Template - My Stack” with 1 chart');
      const name = screen.getByRole('textbox', { name: /^definition name/i });
      await user.clear(name);
      await user.type(name, 'Checkout web');
      expect(bar()).toHaveTextContent('Create definition “Checkout web” with 1 chart');
    });

    it('Create and add a stack opens New stack with the new definition', async () => {
      const user = userEvent.setup();
      (templateService.instantiate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'def-new', name: 'x' });
      await renderUse();
      await user.click(within(bar()).getByRole('button', { name: 'Create and add a stack' }));
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/stack-instances/new?definition=def-new'));
      expect(templateService.instantiate).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['no release', { published_version: null, published_charts: null }],
      ['unpublished', { is_published: false, published_version: '1.0.0', published_charts: mockTemplate.charts }],
    ])('disables both create actions for a template with %s', async (_label, extra) => {
      await renderUse({ ...mockTemplate, ...extra });
      expect(within(bar()).getByRole('button', { name: 'Create definition' })).toBeDisabled();
      expect(within(bar()).getByRole('button', { name: 'Create and add a stack' })).toBeDisabled();
    });

    it('disables both create actions while a YAML error blocks', async () => {
      const user = userEvent.setup();
      await renderUse();
      await user.click(screen.getAllByRole('button', { name: /break values/i })[0]);
      await waitFor(() => expect(within(bar()).getByRole('button', { name: 'Create and add a stack' })).toBeDisabled());
      expect(within(bar()).getByRole('button', { name: 'Create definition' })).toBeDisabled();
    });

    it('sends a long description in full and shows no character counter', async () => {
      const user = userEvent.setup();
      (templateService.instantiate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'def-new', name: 'x' });
      await renderUse({ ...mockTemplate, description: '' });
      const long = 'x'.repeat(300);
      await user.type(screen.getByRole('textbox', { name: /^description/i }), long);
      expect(screen.queryByText(/\/200$/)).not.toBeInTheDocument();
      await user.click(within(bar()).getByRole('button', { name: 'Create definition' }));
      await waitFor(() => expect(templateService.instantiate).toHaveBeenCalledWith('t1', expect.objectContaining({ description: long })));
    });
  });

  describe('chart values validation (#756)', () => {
    const renderUse = async () => {
      (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockTemplate);
      render(
        <MemoryRouter initialEntries={['/templates/t1/use']}>
          <Routes>
            <Route path="/templates/:id/use" element={<Instantiate />} />
          </Routes>
        </MemoryRouter>
      );
      await screen.findByRole('heading', { level: 1, name: 'Use Web Stack Template' });
    };

    it('disables create while an editor reports an error and enables it after the fix', async () => {
      const user = userEvent.setup();
      await renderUse();
      const create = screen.getByRole('button', { name: 'Create definition' });
      await user.click(screen.getAllByRole('button', { name: /break values/i })[0]);
      await waitFor(() => expect(create).toBeDisabled());
      expect(within(screen.getByRole('region', { name: 'Page actions' })).getByText('Fix the YAML errors before you save.')).toBeInTheDocument();
      await user.click(screen.getAllByRole('button', { name: /fix values/i })[0]);
      await waitFor(() => expect(create).toBeEnabled());
    });

    it('does not block the create for a warning only', async () => {
      const user = userEvent.setup();
      await renderUse();
      await user.click(screen.getAllByRole('button', { name: /duplicate values/i })[0]);
      expect(screen.getByRole('button', { name: 'Create definition' })).toBeEnabled();
    });

    it('ignores the error of a chart that is not included', async () => {
      const user = userEvent.setup();
      await renderUse();
      const create = screen.getByRole('button', { name: 'Create definition' });
      await user.click(screen.getAllByRole('button', { name: /break values/i })[1]);
      await waitFor(() => expect(create).toBeDisabled());
      await user.click(within(section('2. monitoring')).getByRole('switch', { name: 'Include' }));
      await waitFor(() => expect(create).toBeEnabled());
    });

    it('does not block the create for an unchanged stored default, and blocks a changed one', async () => {
      const user = userEvent.setup();
      const stored = {
        ...mockTemplate,
        charts: [{ ...mockTemplate.charts[0], default_values: 'tag: {{.Commit}}' }],
      };
      (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue(stored);
      render(
        <MemoryRouter initialEntries={['/templates/t1/use']}>
          <Routes>
            <Route path="/templates/:id/use" element={<Instantiate />} />
          </Routes>
        </MemoryRouter>
      );
      await screen.findByRole('heading', { level: 1, name: 'Use Web Stack Template' });
      const create = screen.getByRole('button', { name: 'Create definition' });
      expect(create).toBeEnabled();
      expect(screen.queryByText('Fix the YAML errors before you save.')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /break values/i }));
      await waitFor(() => expect(create).toBeDisabled());
      await user.click(screen.getByRole('button', { name: /fix values/i }));
      await waitFor(() => expect(create).toBeEnabled());
    });

    it('shows the API 400 message', async () => {
      const user = userEvent.setup();
      await renderUse();
      (templateService.instantiate as ReturnType<typeof vi.fn>).mockRejectedValue({
        response: { status: 400, data: { error: 'Invalid YAML in chart "frontend" default_values: bad' } },
      });
      await user.click(screen.getByRole('button', { name: 'Create definition' }));
      expect(await screen.findByText(/Invalid YAML in chart "frontend" default_values: bad/)).toBeInTheDocument();
    });
  });

  describe('Team field (#120)', () => {
    const team = (id: string, name: string) => ({ id, name, description: '', created_at: '', updated_at: '' });
    const alpha = team('t-alpha', 'Alpha');
    const beta = team('t-beta', 'Beta');
    const mockList = teamService.list as ReturnType<typeof vi.fn>;
    const mockInstantiate = templateService.instantiate as ReturnType<typeof vi.fn>;

    const setup = (opts: { teams?: unknown; teamId?: string } = {}) => {
      (templateService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockTemplate, team_id: opts.teamId });
      mockInstantiate.mockResolvedValue({ id: 'def-new', name: 'x' });
      if (opts.teams instanceof Error) mockList.mockRejectedValue(opts.teams);
      else mockList.mockResolvedValue(opts.teams ?? [alpha, beta]);
      return render(
        <MemoryRouter initialEntries={['/templates/t1/use']}>
          <Routes>
            <Route path="/templates/:id/use" element={<Instantiate />} />
          </Routes>
        </MemoryRouter>,
      );
    };

    const teamBox = () => screen.getByRole('combobox', { name: /^team/i });

    const submit = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(await screen.findByRole('button', { name: 'Create definition' }));
      await waitFor(() => expect(mockInstantiate).toHaveBeenCalledTimes(1));
      return mockInstantiate.mock.calls[0][1];
    };

    it('prefills the team of the template and sends it', async () => {
      const user = userEvent.setup();
      setup({ teamId: 't-beta' });
      await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
      expect((await submit(user)).team_id).toBe('t-beta');
    });

    it('shows "No team" when the template has no team, and does not load the teams of the user', async () => {
      const user = userEvent.setup();
      setup();
      await waitFor(() => expect(teamBox()).toHaveTextContent('No team'));
      expect(teamService.listMine).not.toHaveBeenCalled();
      expect((await submit(user)).team_id).toBe('');
    });

    it('shows "No team" when the team of the template no longer exists', async () => {
      const user = userEvent.setup();
      setup({ teamId: 't-gone' });
      await waitFor(() => expect(teamBox()).toHaveTextContent('No team'));
      expect((await submit(user)).team_id).toBe('');
    });

    it('sends the team that the user picks', async () => {
      const user = userEvent.setup();
      setup({ teamId: 't-beta' });
      await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
      await user.click(teamBox());
      await user.click(screen.getByRole('option', { name: 'Alpha' }));
      expect((await submit(user)).team_id).toBe('t-alpha');
    });

    it('sends an empty team_id when the user picks "No team"', async () => {
      const user = userEvent.setup();
      setup({ teamId: 't-beta' });
      await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
      await user.click(teamBox());
      await user.click(screen.getByRole('option', { name: 'No team' }));
      expect((await submit(user)).team_id).toBe('');
    });

    it.each([
      ['the team list fails', { teams: new Error('x') }],
      ['no team exists', { teams: [] }],
    ])('hides the field and omits team_id when %s', async (_label, opts) => {
      const user = userEvent.setup();
      setup({ ...opts, teamId: 't-beta' });
      await screen.findByRole('button', { name: 'Create definition' });
      await waitFor(() => expect(teamService.list).toHaveBeenCalled());
      await act(async () => {});
      expect(screen.queryByRole('combobox', { name: /^team/i })).not.toBeInTheDocument();
      expect(await submit(user)).not.toHaveProperty('team_id');
    });
  });
});
