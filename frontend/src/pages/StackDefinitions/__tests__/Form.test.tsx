import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, RouterProvider, createMemoryRouter } from 'react-router-dom';
import Form from '../Form';
import { NotificationProvider } from '../../../context/NotificationContext';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

const mockAuth = { role: 'admin' };
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: '1', username: 'tester', role: mockAuth.role, display_name: 'Tester' },
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock('../../../hooks/useUnsavedChanges', () => ({
  useUnsavedChanges: vi.fn(),
}));

vi.mock('../../../api/client', () => ({
  definitionService: {
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    addChart: vi.fn(),
    updateChart: vi.fn(),
    deleteChart: vi.fn(),
    exportDefinition: vi.fn(),
    setTemplateLink: vi.fn(),
    checkUpgrade: vi.fn(),
  },
  templateService: {
    get: vi.fn(),
    listAll: vi.fn(),
    listVersions: vi.fn(),
    getVersion: vi.fn(),
  },
  teamService: {
    list: vi.fn().mockResolvedValue([]),
    listMine: vi.fn().mockResolvedValue([]),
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
            <button type="button" onClick={() => props.onChange!('tag: {{.Other}}')}>other {props.label}</button>
            <button type="button" onClick={() => props.onChange!('a: 1\na: 2')}>duplicate {props.label}</button>
          </>
        )}
      </div>
    );
  };
  return { default: MockYamlEditor };
});

import { definitionService, templateService, teamService } from '../../../api/client';
import { useUnsavedChanges } from '../../../hooks/useUnsavedChanges';

const mockDefinitionWithCharts = {
  id: '123',
  name: 'Test Def',
  description: 'A test definition',
  default_branch: 'develop',
  charts: [
    {
      id: 'chart1',
      stack_definition_id: '123',
      chart_name: 'frontend',
      repository_url: 'https://charts.example.com',
      source_repo_url: 'https://git.example.com/frontend',
      chart_path: './chart',
      chart_version: '1.0.0',
      default_values: 'replicaCount: 2',
      deploy_order: 1,
      created_at: '2026-01-01T00:00:00Z',
    },
  ],
};

describe('StackDefinitions Form', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockAuth.role = 'admin';
  });

  it('shows the New definition heading in create mode', () => {
    render(
      <MemoryRouter initialEntries={['/stack-definitions/new']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/new" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );
    expect(screen.getByRole('heading', { level: 1, name: 'New definition' })).toBeInTheDocument();
  });

  it('shows loading spinner in edit mode while fetching', () => {
    (definitionService.get as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter initialEntries={['/stack-definitions/123/edit']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/:id/edit" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('populates form fields in edit mode', async () => {
    (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: '123',
      name: 'Test Def',
      description: 'A test definition',
      default_branch: 'develop',
      charts: [],
    });
    render(
      <MemoryRouter initialEntries={['/stack-definitions/123/edit']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/:id/edit" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Edit definition')).toBeInTheDocument();
    });
    expect(screen.getByDisplayValue('Test Def')).toBeInTheDocument();
    expect(screen.getByDisplayValue('A test definition')).toBeInTheDocument();
    expect(screen.getByDisplayValue('develop')).toBeInTheDocument();
  });

  it('shows error alert when fetch fails in edit mode', async () => {
    (definitionService.get as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Not found'));
    render(
      <MemoryRouter initialEntries={['/stack-definitions/123/edit']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/:id/edit" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText('Failed to load definition')).toBeInTheDocument();
    });
  });

  it('creates a new definition on save', async () => {
    const user = userEvent.setup();
    (definitionService.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'new-id',
      name: 'New Def',
    });
    render(
      <MemoryRouter initialEntries={['/stack-definitions/new']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/new" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );

    const nameInput = screen.getByRole('textbox', { name: /^name$/i });
    await user.type(nameInput, 'New Def');

    const saveButton = screen.getByRole('button', { name: 'Save' });
    await user.click(saveButton);

    await waitFor(() => {
      expect(definitionService.create).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'New Def' })
      );
    });
    expect(mockNavigate).toHaveBeenCalledWith('/stack-definitions/new-id/edit', { replace: true });
  }, 15000);

  it('shows Export button in edit mode', async () => {
    (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: '123',
      name: 'Test Def',
      description: 'A test definition',
      default_branch: 'develop',
      charts: [],
    });
    render(
      <MemoryRouter initialEntries={['/stack-definitions/123/edit']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/:id/edit" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Edit definition')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /export/i })).toBeInTheDocument();
  });

  it('does not show Export button in create mode', () => {
    render(
      <MemoryRouter initialEntries={['/stack-definitions/new']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/new" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );
    expect(screen.queryByRole('button', { name: /export/i })).not.toBeInTheDocument();
  });

  it('adds a chart when Add chart is clicked', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/stack-definitions/new']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/new" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );

    await user.click(screen.getByRole('button', { name: /add chart/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 3, name: /^1\. New chart/ })).toBeInTheDocument();
    });
  });

  it('adds multiple charts', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/stack-definitions/new']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/new" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );

    await user.click(screen.getByRole('button', { name: /add chart/i }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 3, name: /^1\. New chart/ })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /add chart/i }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 3, name: /^2\. New chart/ })).toBeInTheDocument();
    });
  });

  it('removes a chart when remove button is clicked', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/stack-definitions/new']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/new" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );

    await user.click(screen.getByRole('button', { name: /add chart/i }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 3, name: /^1\. New chart/ })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Remove 1. New chart' }));
    await waitFor(() => {
      expect(screen.queryByRole('heading', { level: 3, name: /^1\. New chart/ })).not.toBeInTheDocument();
    });
  });

  it('displays existing charts in edit mode', async () => {
    (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);
    render(
      <MemoryRouter initialEntries={['/stack-definitions/123/edit']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/:id/edit" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Edit definition')).toBeInTheDocument();
    });
    expect(screen.getByDisplayValue('frontend')).toBeInTheDocument();
    expect(screen.getByDisplayValue('https://charts.example.com')).toBeInTheDocument();
  });

  it('updates an existing definition on save', async () => {
    const user = userEvent.setup();
    (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: '123',
      name: 'Test Def',
      description: 'A test definition',
      default_branch: 'develop',
      charts: [],
    });
    (definitionService.update as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: '123',
      name: 'Updated Def',
    });
    render(
      <MemoryRouter initialEntries={['/stack-definitions/123/edit']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/:id/edit" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Edit definition')).toBeInTheDocument();
    });

    const nameInput = screen.getByDisplayValue('Test Def');
    await user.clear(nameInput);
    await user.type(nameInput, 'Updated Def');

    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(definitionService.update).toHaveBeenCalledWith(
        '123',
        expect.objectContaining({ name: 'Updated Def' })
      );
    });
    expect(mockNavigate).toHaveBeenCalledWith('/stack-definitions');
  }, 15000);

  it('shows save error notification on create failure', async () => {
    const user = userEvent.setup();
    (definitionService.create as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Server error'));
    render(
      <MemoryRouter initialEntries={['/stack-definitions/new']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/new" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );

    const nameInput = screen.getByRole('textbox', { name: /^name$/i });
    await user.type(nameInput, 'Broken Def');

    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(definitionService.create).toHaveBeenCalled();
    });
    // Should not navigate on error
    expect(mockNavigate).not.toHaveBeenCalledWith('/stack-definitions');
  }, 15000);

  it('exports definition when Export button is clicked', async () => {
    const user = userEvent.setup();
    const mockExportData = {
      definition: { name: 'Test Def', description: 'A test definition', default_branch: 'develop' },
      charts: [],
    };
    (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: '123',
      name: 'Test Def',
      description: 'A test definition',
      default_branch: 'develop',
      charts: [],
    });
    (definitionService.exportDefinition as ReturnType<typeof vi.fn>).mockResolvedValue(mockExportData);

    // Mock URL.createObjectURL and link click
    const createObjectURLMock = vi.fn().mockReturnValue('blob:test');
    const revokeObjectURLMock = vi.fn();
    global.URL.createObjectURL = createObjectURLMock;
    global.URL.revokeObjectURL = revokeObjectURLMock;

    render(
      <MemoryRouter initialEntries={['/stack-definitions/123/edit']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/:id/edit" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Edit definition')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /export/i }));

    await waitFor(() => {
      expect(definitionService.exportDefinition).toHaveBeenCalledWith('123');
    });
  });

  it('shows description and default branch fields in create mode', () => {
    render(
      <MemoryRouter initialEntries={['/stack-definitions/new']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/new" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );
    expect(screen.getByRole('textbox', { name: /^name$/i })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /description/i })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /default branch/i })).toBeInTheDocument();
  });

  const lastDirtyFlag = () => {
    const calls = (useUnsavedChanges as ReturnType<typeof vi.fn>).mock.calls;
    return calls[calls.length - 1]?.[0];
  };

  const renderEdit = () =>
    render(
      <MemoryRouter initialEntries={['/stack-definitions/123/edit']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/:id/edit" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );

  it('is not dirty after loading a definition created from a template', async () => {
    // Shape after Use Template: source template set, some fields null.
    (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...mockDefinitionWithCharts,
      description: null,
      source_template_id: 't1',
      source_template_version: '1.0.0',
      charts: [{ ...mockDefinitionWithCharts.charts[0], source_repo_url: null, chart_path: null }],
    });
    (templateService.listVersions as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 'v1', template_id: 't1', version: '1.0.0' }]);
    (templateService.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'v1', snapshot: { template: { name: 'Web stack' }, charts: [] } });

    renderEdit();

    await waitFor(() => {
      expect(screen.getByDisplayValue('Test Def')).toBeInTheDocument();
      expect(templateService.getVersion).toHaveBeenCalledWith('t1', 'v1');
    });
    await waitFor(() => {
      expect(lastDirtyFlag()).toBe(false);
    });
  });

  it('is dirty after a change to a loaded definition', async () => {
    const user = userEvent.setup();
    (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);

    renderEdit();

    await waitFor(() => {
      expect(screen.getByDisplayValue('Test Def')).toBeInTheDocument();
    });
    expect(lastDirtyFlag()).toBe(false);

    await user.type(screen.getByDisplayValue('Test Def'), ' changed');

    await waitFor(() => {
      expect(lastDirtyFlag()).toBe(true);
    });
  });

  it('tells a user without devops role to start from a template in create mode', () => {
    mockAuth.role = 'user';
    render(
      <MemoryRouter initialEntries={['/stack-definitions/new']}>
        <NotificationProvider>
          <Routes>
            <Route path="/stack-definitions/new" element={<Form />} />
          </Routes>
        </NotificationProvider>
      </MemoryRouter>
    );
    expect(screen.getByText(/Only devops and admin users can create a definition/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /name/i })).not.toBeInTheDocument();
  });

  it('locks the chart source and hides add and remove for a user without devops role', async () => {
    mockAuth.role = 'user';
    (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);
    renderEdit();

    await waitFor(() => {
      expect(screen.getByDisplayValue('Test Def')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: /add chart/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /chart name/i })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: /repository url/i })).toBeDisabled();
    expect(screen.getByText(/Only devops and admin users can add or remove charts/)).toBeInTheDocument();
  });

  it('allows chart management for a devops user', async () => {
    mockAuth.role = 'devops';
    (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);
    renderEdit();

    await waitFor(() => {
      expect(screen.getByDisplayValue('Test Def')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /add chart/i })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /chart name/i })).not.toBeDisabled();
  });

  it('offers a template link to a devops user, not to a user', async () => {
    (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);
    mockAuth.role = 'devops';
    const user = userEvent.setup();
    const { unmount } = renderEdit();
    await user.click(await screen.findByRole('button', { name: 'More' }));
    expect(await screen.findByRole('menuitem', { name: 'Link to a template' })).toBeInTheDocument();
    unmount();

    mockAuth.role = 'user';
    renderEdit();
    await waitFor(() => {
      expect(screen.getByDisplayValue('Test Def')).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'More' })).not.toBeInTheDocument();
  });

  it('links the definition and shows the template name', async () => {
    const user = userEvent.setup();
    mockAuth.role = 'devops';
    (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);
    (templateService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 't1', name: 'Web stack', is_published: true }]);
    (templateService.listVersions as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 'v1', template_id: 't1', version: '1.0.0' }]);
    (templateService.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'v1', snapshot: { template: { name: 'Web stack' }, charts: [] } });
    (definitionService.setTemplateLink as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...mockDefinitionWithCharts,
      source_template_id: 't1',
      source_template_version: '1.0.0',
    });
    renderEdit();

    await user.click(await screen.findByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Link to a template' }));
    await user.click(await screen.findByRole('combobox', { name: 'Template' }));
    await user.click(await screen.findByRole('option', { name: 'Web stack' }));
    await waitFor(() => expect(templateService.listVersions).toHaveBeenCalledWith('t1'));
    await user.click(screen.getByRole('button', { name: 'Save link' }));

    await waitFor(() => expect(definitionService.setTemplateLink).toHaveBeenCalledWith('123', 't1', ''));
    expect(await screen.findByRole('link', { name: 'Web stack' })).toHaveAttribute('href', '/templates/t1');
    expect(screen.getByTestId('note')).toHaveTextContent('From template Web stack v1.0.0.');
    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('menuitem', { name: 'Link to a template' })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Change link' })).toBeInTheDocument();
  });

  it('keeps an edit when a late, stale definition response arrives (StrictMode, #596)', async () => {
    // StrictMode runs the load effect twice. The first (stale) response comes last.
    let resolveFirst: (v: unknown) => void = () => {};
    let resolveSecond: (v: unknown) => void = () => {};
    const def = { id: '123', name: 'Test Def', description: 'A test definition', default_branch: 'develop', charts: [] };
    (definitionService.get as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(new Promise((r) => { resolveFirst = r; }))
      .mockReturnValueOnce(new Promise((r) => { resolveSecond = r; }));
    const user = userEvent.setup();
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/stack-definitions/123/edit']}>
          <NotificationProvider>
            <Routes>
              <Route path="/stack-definitions/:id/edit" element={<Form />} />
            </Routes>
          </NotificationProvider>
        </MemoryRouter>
      </StrictMode>
    );
    await waitFor(() => expect(definitionService.get).toHaveBeenCalledTimes(2));
    await act(async () => resolveSecond(def));
    const field = await screen.findByDisplayValue('Test Def');
    await user.clear(field);
    await user.type(field, 'Renamed Def');
    await act(async () => resolveFirst(def));
    expect(screen.getByDisplayValue('Renamed Def')).toBeInTheDocument();
  });

  describe('chart values validation (#756)', () => {
    const renderEdit = async () => {
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);
      render(
        <MemoryRouter initialEntries={['/stack-definitions/123/edit']}>
          <NotificationProvider>
            <Routes>
              <Route path="/stack-definitions/:id/edit" element={<Form />} />
            </Routes>
          </NotificationProvider>
        </MemoryRouter>
      );
      await screen.findByText('Edit definition');
    };

    it('disables save while an editor reports an error and enables it after the fix', async () => {
      const user = userEvent.setup();
      await renderEdit();
      await user.click(screen.getByRole('button', { name: /break default values/i }));
      const save = screen.getByRole('button', { name: 'Save' });
      await waitFor(() => expect(save).toBeDisabled());
      expect(screen.getByText('Fix the YAML errors before you save.')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /fix default values/i }));
      await waitFor(() => expect(save).toBeEnabled());
      expect(screen.queryByText('Fix the YAML errors before you save.')).not.toBeInTheDocument();
    });

    it('does not block the save for a warning only', async () => {
      const user = userEvent.setup();
      await renderEdit();
      await user.click(screen.getByRole('button', { name: /duplicate default values/i }));
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    });

    it('clears the error when the chart is removed', async () => {
      const user = userEvent.setup();
      await renderEdit();
      await user.click(screen.getByRole('button', { name: /break default values/i }));
      const save = screen.getByRole('button', { name: 'Save' });
      await waitFor(() => expect(save).toBeDisabled());
      await user.click(screen.getByRole('button', { name: 'Remove 1. frontend' }));
      await waitFor(() => expect(save).toBeEnabled());
    });

    it('shows the API 400 message', async () => {
      const user = userEvent.setup();
      await renderEdit();
      await user.type(screen.getByLabelText(/^name/i), ' 2');
      (definitionService.update as ReturnType<typeof vi.fn>).mockRejectedValue({
        response: { status: 400, data: { error: 'Invalid YAML in chart "frontend" default_values: bad' } },
      });
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByText(/Invalid YAML in chart "frontend" default_values: bad/)).toBeInTheDocument();
    });
  });

  describe('stored values and partial saves (#756)', () => {
    const renderAt = (path: string) =>
      render(
        <MemoryRouter initialEntries={[path]}>
          <NotificationProvider>
            <Routes>
              <Route path="/stack-definitions/new" element={<Form />} />
              <Route path="/stack-definitions/:id/edit" element={<Form />} />
            </Routes>
          </NotificationProvider>
        </MemoryRouter>
      );

    it('does not block a rename while the stored value is unchanged, and blocks another invalid value', async () => {
      const user = userEvent.setup();
      const stored = { ...mockDefinitionWithCharts.charts[0], default_values: 'tag: {{.Branch}}' };
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockDefinitionWithCharts, charts: [stored] });
      (definitionService.update as ReturnType<typeof vi.fn>).mockResolvedValue({ id: '123' });
      (definitionService.updateChart as ReturnType<typeof vi.fn>).mockResolvedValue({});
      renderAt('/stack-definitions/123/edit');
      await screen.findByText('Edit definition');
      await user.type(screen.getByLabelText(/^name/i), ' 2');
      const save = screen.getByRole('button', { name: 'Save' });
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
      await user.click(screen.getByRole('button', { name: /other default values/i }));
      await waitFor(() => expect(save).toBeDisabled());
      await user.click(screen.getByRole('button', { name: /fix default values/i }));
      await waitFor(() => expect(save).toBeEnabled());
    });

    it('updates on a retry after a chart 400: no second definition, no duplicate chart', async () => {
      const user = userEvent.setup();
      (definitionService.create as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'new-def' });
      (definitionService.update as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'new-def' });
      (definitionService.updateChart as ReturnType<typeof vi.fn>).mockResolvedValue({});
      (definitionService.addChart as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ id: 'c1' })
        .mockRejectedValueOnce({ response: { status: 400, data: { error: 'Invalid YAML in chart "b" default_values: bad' } } })
        .mockResolvedValueOnce({ id: 'c2' });
      renderAt('/stack-definitions/new');
      await user.type(screen.getByLabelText(/^name/i), 'Def');
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      await user.type(screen.getByLabelText(/chart name/i), 'a');
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      await user.type(screen.getByLabelText(/chart name/i), 'b');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByText(/Invalid YAML in chart "b"/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/stack-definitions/new-def/edit', { replace: true }));
      expect(definitionService.create).toHaveBeenCalledTimes(1);
      expect(definitionService.update).toHaveBeenCalledWith('new-def', expect.anything());
      expect(definitionService.updateChart).toHaveBeenCalledWith('new-def', 'c1', expect.anything());
      expect(definitionService.addChart).toHaveBeenCalledTimes(3);
    });

    it('deletes a saved chart that the user removes after a failed save', async () => {
      const user = userEvent.setup();
      (definitionService.create as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'new-def' });
      (definitionService.update as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'new-def' });
      (definitionService.deleteChart as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
      (definitionService.addChart as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ id: 'c1' })
        .mockRejectedValueOnce({ response: { status: 400, data: { error: 'Invalid YAML in chart "b" default_values: bad' } } })
        .mockResolvedValueOnce({ id: 'c2' });
      renderAt('/stack-definitions/new');
      await user.type(screen.getByLabelText(/^name/i), 'Def');
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      await user.type(screen.getByLabelText(/chart name/i), 'a');
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      await user.type(screen.getByLabelText(/chart name/i), 'b');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByText(/Invalid YAML in chart "b"/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Remove 1. a' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/stack-definitions/new-def/edit', { replace: true }));
      expect(definitionService.deleteChart).toHaveBeenCalledWith('new-def', 'c1');
      expect(definitionService.updateChart).not.toHaveBeenCalled();
    });

    it('keeps remove disabled during the save, and deletes a chart removed after a failed save', async () => {
      const user = userEvent.setup();
      (definitionService.create as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'new-def' });
      (definitionService.update as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'new-def' });
      (definitionService.updateChart as ReturnType<typeof vi.fn>).mockResolvedValue({});
      (definitionService.deleteChart as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
      let resolveA: (value: { id: string }) => void = () => {};
      (definitionService.addChart as ReturnType<typeof vi.fn>)
        .mockReturnValueOnce(new Promise((resolve) => { resolveA = resolve; }))
        .mockRejectedValueOnce({ response: { status: 400, data: { error: 'Invalid YAML in chart "b" default_values: bad' } } })
        .mockResolvedValueOnce({ id: 'c2' });
      renderAt('/stack-definitions/new');
      await user.type(screen.getByLabelText(/^name/i), 'Def');
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      await user.type(screen.getByLabelText(/chart name/i), 'a');
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      await user.type(screen.getByLabelText(/chart name/i), 'b');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(definitionService.addChart).toHaveBeenCalledTimes(1));
      expect(screen.getByRole('button', { name: 'Remove 1. a' })).toBeDisabled();
      await act(async () => { resolveA({ id: 'c1' }); });
      expect(await screen.findByText(/Invalid YAML in chart "b"/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Remove 1. a' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/stack-definitions/new-def/edit', { replace: true }));
      expect(definitionService.deleteChart).toHaveBeenCalledWith('new-def', 'c1');
      expect(definitionService.updateChart).not.toHaveBeenCalled();
      expect(definitionService.addChart).toHaveBeenLastCalledWith('new-def', expect.objectContaining({ chart_name: 'b' }));
    });
  });

  describe('Team field (#120)', () => {
    const team = (id: string, name: string) => ({ id, name, description: '', created_at: '', updated_at: '' });
    const alpha = team('t-alpha', 'Alpha');
    const beta = team('t-beta', 'Beta');
    const mockList = teamService.list as ReturnType<typeof vi.fn>;
    const mockMine = teamService.listMine as ReturnType<typeof vi.fn>;
    const mockCreate = definitionService.create as ReturnType<typeof vi.fn>;
    const mockUpdate = definitionService.update as ReturnType<typeof vi.fn>;

    const teamBox = () => screen.getByRole('combobox', { name: /^team/i });
    const pick = async (user: ReturnType<typeof userEvent.setup>, option: string) => {
      await user.click(teamBox());
      await user.click(screen.getByRole('option', { name: option }));
    };
    const save = async (user: ReturnType<typeof userEvent.setup>) => {
      // The save bar shows only with a change: make one that leaves the team alone.
      if (!screen.queryByRole('button', { name: 'Save' })) await user.type(screen.getByRole('textbox', { name: /^description/i }), ' x');
      await user.click(screen.getByRole('button', { name: 'Save' }));
    };
    const failing = () => new Error('x');

    const setupCreate = async (opts: { teams?: unknown; mine?: unknown } = {}) => {
      mockCreate.mockResolvedValue({ id: 'new-id', name: 'D' });
      if (opts.teams instanceof Error) mockList.mockRejectedValue(opts.teams);
      else mockList.mockResolvedValue(opts.teams ?? [alpha, beta]);
      if (opts.mine instanceof Error) mockMine.mockRejectedValue(opts.mine);
      else mockMine.mockResolvedValue(opts.mine ?? []);
      render(
        <MemoryRouter initialEntries={['/stack-definitions/new']}>
          <NotificationProvider>
            <Routes>
              <Route path="/stack-definitions/new" element={<Form />} />
            </Routes>
          </NotificationProvider>
        </MemoryRouter>,
      );
      await userEvent.type(screen.getByRole('textbox', { name: /^name$/i }), 'D');
    };

    const setupEdit = async (opts: { teams?: unknown; teamId?: string } = {}) => {
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        ...mockDefinitionWithCharts,
        charts: [],
        team_id: opts.teamId,
      });
      mockUpdate.mockResolvedValue({ id: '123', name: 'Test Def' });
      if (opts.teams instanceof Error) mockList.mockRejectedValue(opts.teams);
      else mockList.mockResolvedValue(opts.teams ?? [alpha, beta]);
      render(
        <MemoryRouter initialEntries={['/stack-definitions/123/edit']}>
          <NotificationProvider>
            <Routes>
              <Route path="/stack-definitions/:id/edit" element={<Form />} />
            </Routes>
          </NotificationProvider>
        </MemoryRouter>,
      );
      await screen.findByText('Edit definition');
    };

    describe('create', () => {
      it('prefills the only team of the creator and sends it', async () => {
        const user = userEvent.setup();
        await setupCreate({ mine: [beta] });
        await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
        await save(user);
        await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
        expect(mockCreate.mock.calls[0][0].team_id).toBe('t-beta');
      });

      it('shows "No team" when the creator is in no team or in more than one', async () => {
        const user = userEvent.setup();
        await setupCreate({ mine: [alpha, beta] });
        await waitFor(() => expect(teamBox()).toHaveTextContent('No team'));
        await save(user);
        await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
        expect(mockCreate.mock.calls[0][0].team_id).toBe('');
      });

      it('sends the team that the user picks', async () => {
        const user = userEvent.setup();
        await setupCreate({ mine: [beta] });
        await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
        await pick(user, 'Alpha');
        await save(user);
        await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
        expect(mockCreate.mock.calls[0][0].team_id).toBe('t-alpha');
      });

      it('sends an empty team_id when the user picks "No team"', async () => {
        const user = userEvent.setup();
        await setupCreate({ mine: [beta] });
        await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
        await pick(user, 'No team');
        await save(user);
        await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
        expect(mockCreate.mock.calls[0][0].team_id).toBe('');
      });

      it.each([
        ['the team list fails', { teams: failing() }],
        ['the own team list fails', { mine: failing() }],
        ['no team exists', { teams: [] }],
      ])('hides the field and omits team_id when %s', async (_label, opts) => {
        const user = userEvent.setup();
        await setupCreate(opts);
        await waitFor(() => expect(mockMine).toHaveBeenCalled());
        await act(async () => {});
        expect(screen.queryByRole('combobox', { name: /^team/i })).not.toBeInTheDocument();
        await save(user);
        await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
        expect(mockCreate.mock.calls[0][0]).not.toHaveProperty('team_id');
      });

      it('is not dirty because of the prefilled team', async () => {
        await setupCreate({ mine: [beta] });
        await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
        expect(lastDirtyFlag()).toBe(true); // the typed name
        await userEvent.clear(screen.getByRole('textbox', { name: /^name/i }));
        await waitFor(() => expect(lastDirtyFlag()).toBe(false));
      });
    });

    describe('edit', () => {
      it('shows the stored team, does not load the own teams, and omits team_id when the user does not change it', async () => {
        const user = userEvent.setup();
        mockMine.mockClear();
        await setupEdit({ teamId: 't-beta' });
        await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
        expect(mockMine).not.toHaveBeenCalled();
        await save(user);
        await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
        expect(mockUpdate.mock.calls[0][1]).not.toHaveProperty('team_id');
      });

      it('sends the team that the user picks', async () => {
        const user = userEvent.setup();
        await setupEdit({ teamId: 't-beta' });
        await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
        await pick(user, 'Alpha');
        await save(user);
        await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
        expect(mockUpdate.mock.calls[0][1].team_id).toBe('t-alpha');
      });

      it('sends an empty team_id when the user picks "No team"', async () => {
        const user = userEvent.setup();
        await setupEdit({ teamId: 't-beta' });
        await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
        await pick(user, 'No team');
        await save(user);
        await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
        expect(mockUpdate.mock.calls[0][1].team_id).toBe('');
      });

      it('shows "No team" when the stored team no longer exists, and keeps the stored value on save', async () => {
        const user = userEvent.setup();
        await setupEdit({ teamId: 't-gone' });
        await waitFor(() => expect(teamBox()).toHaveTextContent('No team'));
        await save(user);
        await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
        expect(mockUpdate.mock.calls[0][1]).not.toHaveProperty('team_id');
      });

      it('sends no team_id when the user picks a team and then goes back to the shown value', async () => {
        const user = userEvent.setup();
        await setupEdit({ teamId: 't-gone' });
        await waitFor(() => expect(teamBox()).toHaveTextContent('No team'));
        await pick(user, 'Alpha');
        await pick(user, 'No team');
        await save(user);
        await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
        expect(mockUpdate.mock.calls[0][1]).not.toHaveProperty('team_id');
      });

      it('sends the team again after a partial save, when the user picks the first team back', async () => {
        const user = userEvent.setup();
        (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
          ...mockDefinitionWithCharts,
          team_id: 't-beta',
        });
        mockUpdate.mockResolvedValue({ id: '123', name: 'Test Def' });
        (definitionService.updateChart as ReturnType<typeof vi.fn>)
          .mockRejectedValueOnce({ response: { status: 500, data: { error: 'boom' } } })
          .mockResolvedValue({});
        mockList.mockResolvedValue([alpha, beta]);
        render(
          <MemoryRouter initialEntries={['/stack-definitions/123/edit']}>
            <NotificationProvider>
              <Routes>
                <Route path="/stack-definitions/:id/edit" element={<Form />} />
              </Routes>
            </NotificationProvider>
          </MemoryRouter>,
        );
        await screen.findByText('Edit definition');
        await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
        await pick(user, 'Alpha');
        await save(user);
        await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
        expect(mockUpdate.mock.calls[0][1].team_id).toBe('t-alpha');
        await screen.findByText(/boom|Failed to save definition/);
        await pick(user, 'Beta');
        await save(user);
        await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(2));
        expect(mockUpdate.mock.calls[1][1].team_id).toBe('t-beta');
      });

      it('is dirty after a team change only', async () => {
        const user = userEvent.setup();
        await setupEdit({ teamId: 't-beta' });
        await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
        expect(lastDirtyFlag()).toBe(false);
        await pick(user, 'Alpha');
        await waitFor(() => expect(lastDirtyFlag()).toBe(true));
        await pick(user, 'Beta');
        await waitFor(() => expect(lastDirtyFlag()).toBe(false));
      });

      it('hides the field and omits team_id when the team list fails', async () => {
        const user = userEvent.setup();
        await setupEdit({ teams: failing(), teamId: 't-beta' });
        await waitFor(() => expect(mockList).toHaveBeenCalled());
        await act(async () => {});
        expect(screen.queryByRole('combobox', { name: /^team/i })).not.toBeInTheDocument();
        await save(user);
        await waitFor(() => expect(mockUpdate).toHaveBeenCalledTimes(1));
        expect(mockUpdate.mock.calls[0][1]).not.toHaveProperty('team_id');
      });
    });
  });

  describe('review fixes (#830)', () => {
    const renderAt = (path = '/stack-definitions/123/edit') =>
      render(
        <MemoryRouter initialEntries={[path]}>
          <NotificationProvider>
            <Routes>
              <Route path="/stack-definitions/new" element={<Form />} />
              <Route path="/stack-definitions/:id/edit" element={<Form />} />
            </Routes>
          </NotificationProvider>
        </MemoryRouter>,
      );

    it('starts a fresh form when the route goes from new to edit', async () => {
      const user = userEvent.setup();
      const router = createMemoryRouter(
        [
          { path: '/stack-definitions/new', element: <NotificationProvider><Form /></NotificationProvider> },
          { path: '/stack-definitions/:id/edit', element: <NotificationProvider><Form /></NotificationProvider> },
        ],
        { initialEntries: ['/stack-definitions/new'] },
      );
      let resolveGet: (value: unknown) => void = () => {};
      (definitionService.get as ReturnType<typeof vi.fn>).mockReturnValue(new Promise((resolve) => { resolveGet = resolve; }));
      render(<RouterProvider router={router} />);
      await user.type(screen.getByLabelText(/^name/i), 'Draft');
      expect(screen.getByRole('region', { name: 'Page actions' })).toBeInTheDocument();
      await act(async () => { await router.navigate('/stack-definitions/123/edit', { replace: true }); });
      expect(screen.queryByRole('region', { name: 'Page actions' })).not.toBeInTheDocument();
      expect(screen.queryByDisplayValue('Draft')).not.toBeInTheDocument();
      await act(async () => resolveGet(mockDefinitionWithCharts));
      expect(await screen.findByDisplayValue('Test Def')).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Page actions' })).not.toBeInTheDocument();
    });

    it('takes required and locked values from the latest version, and the pin from the linked one', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        ...mockDefinitionWithCharts, source_template_id: 't1', source_template_version: '3',
      });
      (definitionService.checkUpgrade as ReturnType<typeof vi.fn>).mockResolvedValue({ upgrade_available: false });
      (templateService.listVersions as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: 'v4', template_id: 't1', version: '4' },
        { id: 'v3', template_id: 't1', version: '3' },
      ]);
      const snap = (name: string, chart: object) => ({ snapshot: { template: { name }, charts: [{
        chart_name: 'frontend', repo_url: '', default_values: '', locked_values: '', is_required: false, sort_order: 0, ...chart,
      }] } });
      (templateService.getVersion as ReturnType<typeof vi.fn>).mockImplementation((_t: string, v: string) => Promise.resolve(v === 'v4'
        ? { id: 'v4', ...snap('Web App new', { is_required: true, locked_values: 'replicas: 5', chart_version: '9.9.9' }) }
        : { id: 'v3', ...snap('Web App', { chart_version: '1.0.0' }) }));
      renderAt();
      expect(await screen.findByText('Required by template')).toBeInTheDocument();
      expect(screen.getByText('replicas: 5')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Web App' })).toBeInTheDocument();
      const version = screen.getByRole('textbox', { name: /chart version/i });
      await user.clear(version);
      await user.type(version, '1.1.0');
      expect(screen.getByText('Template v3 pins 1.0.0')).toBeInTheDocument();
    });

    it('moves the focus to the new chart heading after Add chart', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);
      renderAt();
      await screen.findByDisplayValue('Test Def');
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      expect(screen.getByRole('heading', { level: 3, name: /^2\. New chart/ })).toHaveFocus();
    });

    it('Discard clears a save error', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);
      (definitionService.update as ReturnType<typeof vi.fn>).mockRejectedValue({ response: { status: 400, data: { error: 'Name is taken' } } });
      renderAt();
      await screen.findByDisplayValue('Test Def');
      await user.type(screen.getByLabelText(/^name/i), ' 2');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByText(/Name is taken/)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(screen.queryByText(/Name is taken/)).not.toBeInTheDocument());
    });
  });

  describe('save bar (#830)', () => {
    const renderAt = (path = '/stack-definitions/123/edit') =>
      render(
        <MemoryRouter initialEntries={[path]}>
          <NotificationProvider>
            <Routes>
              <Route path="/stack-definitions/new" element={<Form />} />
              <Route path="/stack-definitions/:id/edit" element={<Form />} />
            </Routes>
          </NotificationProvider>
        </MemoryRouter>,
      );
    const twoCharts = {
      ...mockDefinitionWithCharts,
      charts: [
        mockDefinitionWithCharts.charts[0],
        { ...mockDefinitionWithCharts.charts[0], id: 'chart2', chart_name: 'backend', deploy_order: 2 },
      ],
    };
    const bar = () => screen.queryByRole('region', { name: 'Page actions' });

    it('shows no bar until a change, then names the change and marks the field', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);
      renderAt();
      await screen.findByDisplayValue('Test Def');
      expect(bar()).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
      await user.type(screen.getByRole('textbox', { name: /^default branch/i }), 'x');
      expect(bar()).toHaveTextContent('Unsaved changes: default branch');
      expect(screen.getByRole('textbox', { name: 'Default branch Edited' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
    });

    it('lists chart changes, order, added and removed charts', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(twoCharts);
      renderAt();
      await screen.findByDisplayValue('Test Def');
      const version = screen.getByRole('textbox', { name: /^chart version/i });
      await user.clear(version);
      await user.type(version, '2.0.0');
      expect(screen.getByRole('textbox', { name: 'Chart version Edited' })).toBeInTheDocument();
      expect(bar()).toHaveTextContent('Unsaved changes: frontend chart version');
      await user.click(screen.getByRole('button', { name: 'Move down 1. frontend' }));
      expect(bar()).toHaveTextContent('frontend chart version, chart order');
      // A closed card with a change carries the tag on its title.
      await user.click(screen.getByRole('button', { name: 'Edit 1. backend' }));
      expect(screen.getByRole('heading', { level: 3, name: '2. frontend Edited' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Remove 1. backend' }));
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      await user.type(screen.getByLabelText(/^chart name/i), 'cron');
      expect(bar()).toHaveTextContent('Unsaved changes: frontend chart version, added cron, removed backend');
    });

    it('is not dirty for a line-ending or trailing-space change in values', async () => {
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        ...mockDefinitionWithCharts,
        charts: [{ ...mockDefinitionWithCharts.charts[0], default_values: 'a: 1\r\nb: 2\n' }],
      });
      renderAt();
      await screen.findByDisplayValue('Test Def');
      expect(bar()).not.toBeInTheDocument();
    });

    it('warns how many stacks use the definition, and shows the YAML hint first', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockDefinitionWithCharts, instance_count: 2 });
      renderAt();
      await screen.findByDisplayValue('Test Def');
      await user.type(screen.getByLabelText(/^name/i), ' 2');
      expect(bar()).toHaveTextContent('2 stacks use this definition. Running stacks change only when they deploy again.');
      await user.click(screen.getByRole('button', { name: /break default values/i }));
      await waitFor(() => expect(bar()).toHaveTextContent('Fix the YAML errors before you save.'));
      expect(bar()).not.toHaveTextContent('stacks use this definition');
    });

    it('uses the singular for one stack', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockDefinitionWithCharts, instance_count: 1 });
      renderAt();
      await screen.findByDisplayValue('Test Def');
      await user.type(screen.getByLabelText(/^name/i), ' 2');
      expect(bar()).toHaveTextContent('1 stack uses this definition. Running stacks change only when they deploy again.');
    });

    it('Discard restores the loaded values, hides the bar and focuses Details', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(twoCharts);
      renderAt();
      await screen.findByDisplayValue('Test Def');
      await user.type(screen.getByLabelText(/^name/i), ' 2');
      await user.click(screen.getByRole('button', { name: 'Remove 2. backend' }));
      await user.click(screen.getByRole('button', { name: 'Discard' }));
      expect(screen.getByDisplayValue('Test Def')).toBeInTheDocument();
      expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['1. frontend', '2. backend']);
      expect(bar()).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 2, name: 'Details' })).toHaveFocus();
      expect(definitionService.get).toHaveBeenCalledTimes(1);
    });

    it('Discard after a partial save loads what the server holds', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);
      (definitionService.update as ReturnType<typeof vi.fn>).mockResolvedValue({ id: '123' });
      (definitionService.updateChart as ReturnType<typeof vi.fn>).mockRejectedValueOnce({ response: { status: 500, data: { error: 'boom' } } });
      renderAt();
      await screen.findByDisplayValue('Test Def');
      await user.type(screen.getByLabelText(/^name/i), ' 2');
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockDefinitionWithCharts, name: 'Test Def 2' });
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByText(/boom|Failed to save definition/);
      await user.click(screen.getByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(definitionService.get).toHaveBeenCalledTimes(2));
      expect(await screen.findByDisplayValue('Test Def 2')).toBeInTheDocument();
      await waitFor(() => expect(bar()).not.toBeInTheDocument());
    });

    it('Discard after a partial create opens the created definition', async () => {
      const user = userEvent.setup();
      (definitionService.create as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'new-def' });
      (definitionService.addChart as ReturnType<typeof vi.fn>).mockRejectedValueOnce({ response: { status: 500, data: { error: 'boom' } } });
      renderAt('/stack-definitions/new');
      await user.type(screen.getByLabelText(/^name/i), 'Def');
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      await user.type(screen.getByLabelText(/^chart name/i), 'a');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await screen.findByText(/boom|Failed to save definition/);
      await user.click(screen.getByRole('button', { name: 'Discard' }));
      expect(mockNavigate).toHaveBeenCalledWith('/stack-definitions/new-def/edit', { replace: true });
    });

    it('stays on the list after an update', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);
      (definitionService.update as ReturnType<typeof vi.fn>).mockResolvedValue({ id: '123' });
      (definitionService.updateChart as ReturnType<typeof vi.fn>).mockResolvedValue({});
      renderAt();
      await screen.findByDisplayValue('Test Def');
      await user.type(screen.getByLabelText(/^name/i), ' 2');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/stack-definitions'));
    });
  });

  describe('chart cards (#830)', () => {
    const chart = (id: string, chart_name: string, deploy_order: number, extra: object = {}) => ({
      ...mockDefinitionWithCharts.charts[0], id, chart_name, deploy_order, ...extra,
    });
    const threeCharts = {
      ...mockDefinitionWithCharts,
      charts: [chart('c3', 'worker', 2), chart('c1', 'frontend', 1), chart('c2', 'api', 2)],
    };
    const renderAt = (path = '/stack-definitions/123/edit') =>
      render(
        <MemoryRouter initialEntries={[path]}>
          <NotificationProvider>
            <Routes>
              <Route path="/stack-definitions/new" element={<Form />} />
              <Route path="/stack-definitions/:id/edit" element={<Form />} />
            </Routes>
          </NotificationProvider>
        </MemoryRouter>,
      );
    const headings = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    const mockSnapshot = (charts: object[]) => {
      (templateService.listVersions as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 'v3', template_id: 't1', version: '3' }]);
      (templateService.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: 'v3', template_id: 't1', version: '3', snapshot: { template: { name: 'Web App' }, charts },
      });
      (definitionService.checkUpgrade as ReturnType<typeof vi.fn>).mockResolvedValue({ upgrade_available: false });
    };
    const snapChart = (chart_name: string, extra: object = {}) => ({
      chart_name, repo_url: '', default_values: '', locked_values: '', is_required: false, sort_order: 0, ...extra,
    });

    it('sorts the charts by deploy order, then name, and opens the first one', async () => {
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(threeCharts);
      renderAt();
      await screen.findByDisplayValue('Test Def');
      expect(screen.getByRole('heading', { level: 2, name: 'Charts, in deploy order' })).toBeInTheDocument();
      expect(headings()).toEqual(['1. frontend', '2. api', '3. worker']);
      expect(screen.getByLabelText(/chart name/i)).toHaveValue('frontend');
      expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
      expect(screen.getAllByText('https://charts.example.com/./chart, version 1.0.0')).toHaveLength(2);
    });

    it('opens one card at a time', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(threeCharts);
      renderAt();
      await screen.findByDisplayValue('Test Def');
      await user.click(screen.getByRole('button', { name: 'Edit 2. api' }));
      expect(screen.getByLabelText(/chart name/i)).toHaveValue('api');
      expect(screen.getByRole('heading', { level: 3, name: '2. api' })).toHaveFocus();
      expect(screen.getByRole('button', { name: 'Edit 1. frontend' })).toBeInTheDocument();
    });

    it('saves deploy_order from the card order after a move', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(threeCharts);
      (definitionService.update as ReturnType<typeof vi.fn>).mockResolvedValue({ id: '123' });
      (definitionService.updateChart as ReturnType<typeof vi.fn>).mockResolvedValue({});
      renderAt();
      await screen.findByDisplayValue('Test Def');
      await user.click(screen.getByRole('button', { name: 'Move down 1. frontend' }));
      expect(headings()).toEqual(['1. api', '2. frontend', '3. worker']);
      expect(screen.getByRole('heading', { level: 3, name: '2. frontend' })).toHaveFocus();
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(definitionService.updateChart).toHaveBeenCalledTimes(3));
      const orders = Object.fromEntries((definitionService.updateChart as ReturnType<typeof vi.fn>).mock.calls.map((c) => [c[1], c[2].deploy_order]));
      expect(orders).toEqual({ c2: 1, c1: 2, c3: 3 });
    });

    it('moves the focus to the next chart heading after a remove', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(threeCharts);
      renderAt();
      await screen.findByDisplayValue('Test Def');
      await user.click(screen.getByRole('button', { name: 'Remove 2. api' }));
      expect(headings()).toEqual(['1. frontend', '2. worker']);
      expect(screen.getByRole('heading', { level: 3, name: '2. worker' })).toHaveFocus();
    });

    it('keeps Move but hides Add and Remove for a user without devops role', async () => {
      mockAuth.role = 'user';
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(threeCharts);
      renderAt();
      await screen.findByDisplayValue('Test Def');
      expect(screen.getByRole('button', { name: 'Move down 1. frontend' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /add chart/i })).not.toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: /chart version/i })).toBeDisabled();
      expect(screen.getByRole('textbox', { name: /chart path/i })).toBeDisabled();
    });

    it('marks a required chart, hides its Remove and shows the locked values read-only', async () => {
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        ...threeCharts, source_template_id: 't1', source_template_version: '3',
      });
      mockSnapshot([snapChart('frontend', { is_required: true, locked_values: 'replicas: 3' })]);
      renderAt();
      expect(await screen.findByText('Required by template')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Remove 1. frontend' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Remove 2. api' })).toBeInTheDocument();
      expect(screen.getByText('Locked by the template')).toBeInTheDocument();
      expect(screen.getByText('replicas: 3')).toBeInTheDocument();
      expect(screen.getByText('read-only')).toBeInTheDocument();
    });

    it('tells the version the template pins when the chart version differs', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        ...threeCharts, source_template_id: 't1', source_template_version: '3',
      });
      mockSnapshot([snapChart('frontend', { chart_version: '1.0.0' })]);
      renderAt();
      await screen.findByRole('link', { name: 'Web App' });
      expect(screen.queryByText(/pins/)).not.toBeInTheDocument();
      const version = screen.getByRole('textbox', { name: /chart version/i });
      await user.clear(version);
      await user.type(version, '1.1.0');
      expect(screen.getByText('Template v3 pins 1.0.0')).toBeInTheDocument();
    });

    it('shows YAML error on a closed card with an invalid value', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(threeCharts);
      renderAt();
      await screen.findByDisplayValue('Test Def');
      await user.click(screen.getByRole('button', { name: /break default values/i }));
      await user.click(screen.getByRole('button', { name: 'Edit 2. api' }));
      expect(screen.getByText('YAML error')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('opens a new chart and gives it the next deploy order', async () => {
      const user = userEvent.setup();
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(threeCharts);
      (definitionService.update as ReturnType<typeof vi.fn>).mockResolvedValue({ id: '123' });
      (definitionService.updateChart as ReturnType<typeof vi.fn>).mockResolvedValue({});
      (definitionService.addChart as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'c4' });
      renderAt();
      await screen.findByDisplayValue('Test Def');
      await user.click(screen.getByRole('button', { name: /add chart/i }));
      expect(screen.getByLabelText(/chart name/i)).toHaveValue('');
      await user.type(screen.getByLabelText(/chart name/i), 'cron');
      await user.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(definitionService.addChart).toHaveBeenCalledWith('123', expect.objectContaining({ chart_name: 'cron', deploy_order: 4 })));
    });
  });

  describe('header and template line (#830)', () => {
    const renderAt = (path: string) =>
      render(
        <MemoryRouter initialEntries={[path]}>
          <NotificationProvider>
            <Routes>
              <Route path="/stack-definitions/new" element={<Form />} />
              <Route path="/stack-definitions/:id/edit" element={<Form />} />
            </Routes>
          </NotificationProvider>
        </MemoryRouter>,
      );
    const linked = { ...mockDefinitionWithCharts, source_template_id: 't1', source_template_version: '3' };
    const mockLinked = (upgrade: object = { upgrade_available: false }) => {
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(linked);
      (templateService.listVersions as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: 'v3', template_id: 't1', version: '3' },
        { id: 'v2', template_id: 't1', version: '2' },
      ]);
      (templateService.getVersion as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: 'v3', template_id: 't1', version: '3',
        snapshot: { template: { name: 'Web App' }, charts: [] },
      });
      (definitionService.checkUpgrade as ReturnType<typeof vi.fn>).mockResolvedValue(upgrade);
    };

    it('shows Edit definition with breadcrumbs in edit mode', async () => {
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);
      renderAt('/stack-definitions/123/edit');
      expect(await screen.findByRole('heading', { level: 1, name: 'Edit definition' })).toBeInTheDocument();
      const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
      expect(crumbs).toHaveTextContent('Definitions');
      expect(crumbs).toHaveTextContent('Test Def');
    });

    it('tells how many stacks use the definition', async () => {
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockDefinitionWithCharts, instance_count: 2 });
      const { unmount } = renderAt('/stack-definitions/123/edit');
      expect(await screen.findByText('Used by 2 stacks. They get the change on their next deploy.')).toBeInTheDocument();
      unmount();

      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockDefinitionWithCharts, instance_count: 1 });
      renderAt('/stack-definitions/123/edit');
      expect(await screen.findByText('Used by 1 stack. It gets the change on its next deploy.')).toBeInTheDocument();
    });

    it('shows no usage line at 0 stacks or without a count', async () => {
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockDefinitionWithCharts, instance_count: 0 });
      const { unmount } = renderAt('/stack-definitions/123/edit');
      await screen.findByDisplayValue('Test Def');
      expect(screen.queryByText(/^Used by/)).not.toBeInTheDocument();
      unmount();

      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);
      renderAt('/stack-definitions/123/edit');
      await screen.findByDisplayValue('Test Def');
      expect(screen.queryByText(/^Used by/)).not.toBeInTheDocument();
    });

    it('names the template and the version from the snapshot', async () => {
      mockLinked();
      renderAt('/stack-definitions/123/edit');
      expect(await screen.findByRole('link', { name: 'Web App' })).toHaveAttribute('href', '/templates/t1');
      expect(screen.getByTestId('note')).toHaveTextContent(/^From template Web App v3\.$/);
      expect(templateService.getVersion).toHaveBeenCalledWith('t1', 'v3');
      expect(screen.queryByRole('button', { name: 'Review upgrade' })).not.toBeInTheDocument();
    });

    it('tells what an available upgrade changes and opens the upgrade dialog', async () => {
      const user = userEvent.setup();
      mockLinked({
        upgrade_available: true, current_version: '3', latest_version: '4',
        changes: { charts_added: ['worker'], charts_removed: ['legacy'], charts_modified: ['backend'], charts_unchanged: [] },
      });
      renderAt('/stack-definitions/123/edit');
      expect(await screen.findByText(/Version 4 is available\. It changes backend, adds worker and removes legacy\./)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Review upgrade' }));
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });

    it('offers Change link and Remove link for a linked definition; Remove link clears it', async () => {
      const user = userEvent.setup();
      mockAuth.role = 'devops';
      mockLinked();
      (definitionService.setTemplateLink as ReturnType<typeof vi.fn>).mockResolvedValue({
        ...mockDefinitionWithCharts, source_template_id: '', source_template_version: '',
      });
      renderAt('/stack-definitions/123/edit');
      await screen.findByRole('link', { name: 'Web App' });
      await user.click(screen.getByRole('button', { name: 'More' }));
      expect(screen.getByRole('menuitem', { name: 'Change link' })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Link to a template' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('menuitem', { name: 'Remove link' }));
      await waitFor(() => expect(definitionService.setTemplateLink).toHaveBeenCalledWith('123', '', ''));
      await waitFor(() => expect(screen.queryByText(/From template/)).not.toBeInTheDocument());
    });

    it('shows no More menu, Export, usage or template line in new mode', () => {
      renderAt('/stack-definitions/new');
      expect(screen.getByRole('heading', { level: 1, name: 'New definition' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'More' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /export/i })).not.toBeInTheDocument();
      expect(screen.queryByTestId('note')).not.toBeInTheDocument();
    });

    it('keeps the New definition heading for a user without devops role', () => {
      mockAuth.role = 'user';
      renderAt('/stack-definitions/new');
      expect(screen.getByRole('heading', { level: 1, name: 'New definition' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Browse Templates' })).toBeInTheDocument();
    });

    it('accepts a description longer than 200 characters', async () => {
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mockDefinitionWithCharts, description: 'x'.repeat(250) });
      renderAt('/stack-definitions/123/edit');
      const field = await screen.findByLabelText('Description');
      expect(field).toHaveValue('x'.repeat(250));
      expect(field).not.toHaveAttribute('maxlength');
      expect(screen.queryByText('250/200')).not.toBeInTheDocument();
    });

    it('puts the details in a Details section', async () => {
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitionWithCharts);
      renderAt('/stack-definitions/123/edit');
      expect(await screen.findByRole('heading', { level: 2, name: 'Details' })).toBeInTheDocument();
      expect(screen.getByLabelText('Default branch')).toHaveValue('develop');
    });
  });
});
