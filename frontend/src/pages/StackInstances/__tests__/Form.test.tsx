import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import axios from 'axios';
import Form from '../Form';
import { BRANDING_DEFAULTS, StaticBrandingProvider } from '../../../context/BrandingContext';
import { toLocalInputValue } from '../../../utils/stopTime';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'user1', username: 'alice', role: 'user', display_name: 'Alice' },
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock('../../../api/client', () => ({
  instanceService: {
    create: vi.fn(),
    listAll: vi.fn().mockResolvedValue([]),
  },
  definitionService: {
    listAll: vi.fn(),
    get: vi.fn().mockResolvedValue({ charts: [] }),
  },
  clusterService: {
    list: vi.fn().mockResolvedValue([]),
  },
  gitService: {
    branches: vi.fn().mockResolvedValue([]),
    providers: vi.fn().mockResolvedValue([]),
  },
  teamService: {
    list: vi.fn().mockResolvedValue([]),
    listMine: vi.fn().mockResolvedValue([]),
  },
}));

import { instanceService, definitionService, clusterService, teamService, gitService } from '../../../api/client';

const mockDefinitions = [
  {
    id: 'def1',
    name: 'Web Stack',
    description: 'A web stack definition',
    default_branch: 'main',
    created_at: '',
    updated_at: '',
  },
  {
    id: 'def2',
    name: 'API Stack',
    description: '',
    default_branch: 'develop',
    created_at: '',
    updated_at: '',
  },
];

describe('StackInstances Form', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('shows loading spinner while fetching definitions', () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('displays the form when definitions load', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });
    expect(screen.getByRole('textbox', { name: /instance name/i })).toBeInTheDocument();
  });

  it('shows error alert when definitions fetch fails', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network'));
    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText('Failed to load form data')).toBeInTheDocument();
    });
  });

  it('offers all definitions, also past the first API page', async () => {
    const user = userEvent.setup();
    const many = Array.from({ length: 30 }, (_, i) => ({
      ...mockDefinitions[0],
      id: `def-${i}`,
      name: `Definition ${String(i).padStart(2, '0')}`,
    }));
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(many);
    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('combobox', { name: /stack definition/i }));
    expect(screen.getByRole('option', { name: /Definition 29/ })).toBeInTheDocument();
    expect(definitionService.listAll).toHaveBeenCalledTimes(1);
  });

  it('preselects the definition of the ?definition= URL parameter', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    render(
      <MemoryRouter initialEntries={['/stack-instances/new?definition=def2']}>
        <Form />
      </MemoryRouter>
    );
    const select = await screen.findByRole('combobox', { name: /stack definition/i });
    await waitFor(() => {
      expect(select).toHaveTextContent('API Stack');
    });
    // The branch follows the default branch of the selected definition
    expect(screen.getByDisplayValue('develop')).toBeInTheDocument();
  });

  it('ignores a ?definition= value that is not in the list', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    render(
      <MemoryRouter initialEntries={['/stack-instances/new?definition=missing']}>
        <Form />
      </MemoryRouter>
    );
    const select = await screen.findByRole('combobox', { name: /stack definition/i });
    expect(select).not.toHaveTextContent('Web Stack');
    expect(select).not.toHaveTextContent('API Stack');
    expect(screen.getByRole('button', { name: /create instance/i })).toBeDisabled();
  });

  it('shows helper text about auto-generated namespace', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });

    expect(screen.getByText(/namespace is generated from the name and the owner/i)).toBeInTheDocument();
  });

  it('previews the namespace from the name and the current user (#755)', async () => {
    const user = userEvent.setup();
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    const nameInput = await screen.findByRole('textbox', { name: /instance name/i });
    await user.type(nameInput, 'web');
    expect(screen.getByText(/Namespace: stack-web-alice/)).toBeInTheDocument();
  });

  it('shows no namespace preview when the backend would change the name (#755)', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    const nameInput = await screen.findByRole('textbox', { name: /instance name/i });
    fireEvent.change(nameInput, { target: { value: 'a--b' } });
    expect(screen.queryByText(/Namespace: /)).not.toBeInTheDocument();
    expect(screen.getByText(/namespace is generated from the name and the owner/i)).toBeInTheDocument();
  });

  describe('create form (#755)', () => {
    const pickWebStack = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(await screen.findByRole('combobox', { name: /stack definition/i }));
      await user.click(screen.getByRole('option', { name: /Web Stack/ }));
    };
    const renderForm = () => render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );

    it('loads the branches of the repositories of the picked definition', async () => {
      const user = userEvent.setup();
      (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
      (definitionService.get as ReturnType<typeof vi.fn>).mockResolvedValue({
        ...mockDefinitions[0],
        charts: [{ source_repo_url: 'https://github.com/acme/web' }, { source_repo_url: '' }],
      });
      renderForm();
      expect(await screen.findByRole('combobox', { name: 'Branch' })).toBeDisabled();

      await pickWebStack(user);

      expect(definitionService.get).toHaveBeenCalledWith('def1');
      await waitFor(() => expect(gitService.branches).toHaveBeenCalledWith('https://github.com/acme/web', expect.anything()));
      expect(screen.getByRole('combobox', { name: 'Branch' })).toBeEnabled();
      expect(screen.getByRole('combobox', { name: 'Branch' })).toHaveValue('main');
    });

    it('creates and opens the deploy on "Create and deploy"', async () => {
      const user = userEvent.setup();
      (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
      (instanceService.create as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'inst-new', name: 'web' });
      renderForm();
      await pickWebStack(user);
      await user.type(screen.getByRole('textbox', { name: /instance name/i }), 'web');

      expect(screen.getByRole('button', { name: 'Create Instance' })).toHaveClass('MuiButton-outlined');
      await user.click(screen.getByRole('button', { name: 'Create and deploy' }));

      await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/stack-instances/inst-new?deploy=1'));
      expect(instanceService.create).toHaveBeenCalledTimes(1);
    });

    it('shows the progress on the button the user clicked', async () => {
      const user = userEvent.setup();
      (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
      (instanceService.create as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
      renderForm();
      await pickWebStack(user);
      await user.type(screen.getByRole('textbox', { name: /instance name/i }), 'web');
      await user.click(screen.getByRole('button', { name: 'Create and deploy' }));

      expect(screen.getByRole('button', { name: 'Creating...' })).toHaveClass('MuiButton-contained');
      expect(screen.getByRole('button', { name: 'Create Instance' })).toBeDisabled();
    });

    it('warns on reload only after the user has changed the form', async () => {
      const user = userEvent.setup();
      (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
      renderForm();
      const unload = () => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      };
      const nameInput = await screen.findByRole('textbox', { name: /instance name/i });
      expect(unload()).toBe(false);

      await user.type(nameInput, 'web');
      expect(unload()).toBe(true);
    });
  });

  it('creates an instance on form submit', async () => {
    const user = userEvent.setup();
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    (instanceService.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'inst-new',
      name: 'My App',
    });

    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });

    // Select a definition
    const defSelect = screen.getByRole('combobox', { name: /stack definition/i });
    await user.click(defSelect);
    await user.click(screen.getByText(/Web Stack/));

    // Type instance name
    const nameInput = screen.getByRole('textbox', { name: /instance name/i });
    await user.type(nameInput, 'my-app');

    // Click create
    await user.click(screen.getByRole('button', { name: /create instance/i }));

    await waitFor(() => {
      expect(instanceService.create).toHaveBeenCalled();
    });
    expect(mockNavigate).toHaveBeenCalledWith('/stack-instances/inst-new');
  });

  it('navigates home when Cancel is clicked', async () => {
    const user = userEvent.setup();
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /cancel/i }));
    expect(mockNavigate).toHaveBeenCalledWith('/');
  });

  it('shows error on generic create failure', async () => {
    const user = userEvent.setup();
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    (instanceService.create as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Server error'));

    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });

    // Select a definition and type name
    const defSelect = screen.getByRole('combobox', { name: /stack definition/i });
    await user.click(defSelect);
    await user.click(screen.getByText(/Web Stack/));
    const nameInput = screen.getByRole('textbox', { name: /instance name/i });
    await user.type(nameInput, 'my-app');

    await user.click(screen.getByRole('button', { name: /create instance/i }));

    await waitFor(() => {
      expect(screen.getByText('Failed to create instance')).toBeInTheDocument();
    });
  });

  it.each([
    [400, 'Branch is required', 'Failed to create instance (HTTP 400: Branch is required)'],
    [403, 'Access denied', 'Failed to create instance (HTTP 403: Access denied)'],
    [500, 'dial tcp 10.0.0.1:3306: refused', 'Failed to create instance (HTTP 500: Internal server error)'],
  ])('shows the API message of a %i, and no raw error for a 500', async (status, message, shown) => {
    const user = userEvent.setup();
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    (instanceService.create as ReturnType<typeof vi.fn>).mockRejectedValue({ response: { status, data: { error: message } } });

    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await screen.findByText('Create Stack Instance');
    await user.click(screen.getByRole('combobox', { name: /stack definition/i }));
    await user.click(screen.getByText(/Web Stack/));
    await user.type(screen.getByRole('textbox', { name: /instance name/i }), 'my-app');
    await user.click(screen.getByRole('button', { name: /create instance/i }));

    expect(await screen.findByText(shown)).toBeInTheDocument();
    expect(screen.queryByText(/dial tcp/)).not.toBeInTheDocument();
  });

  it('shows name conflict error with suggestions on 409 response', async () => {
    const user = userEvent.setup();
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);

    const axiosError = new Error('Conflict') as Error & {
      isAxiosError: boolean;
      response: { status: number; data: { error: string; message: string; suggestions: string[] } };
    };
    axiosError.isAxiosError = true;
    axiosError.response = {
      status: 409,
      data: {
        error: 'Conflict',
        message: 'Name already taken',
        suggestions: ['my-app-2', 'my-app-3'],
      },
    };
    // Mock axios.isAxiosError to return true for our error
    vi.spyOn(axios, 'isAxiosError').mockReturnValue(true);
    (instanceService.create as ReturnType<typeof vi.fn>).mockRejectedValue(axiosError);

    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });

    const defSelect = screen.getByRole('combobox', { name: /stack definition/i });
    await user.click(defSelect);
    await user.click(screen.getByText(/Web Stack/));
    const nameInput = screen.getByRole('textbox', { name: /instance name/i });
    await user.type(nameInput, 'my-app');

    await user.click(screen.getByRole('button', { name: /create instance/i }));

    await waitFor(() => {
      expect(screen.getByText('Name already taken')).toBeInTheDocument();
    });
    expect(screen.getByText('my-app-2')).toBeInTheDocument();
    expect(screen.getByText('my-app-3')).toBeInTheDocument();
  });

  it('applies suggestion name when suggestion chip is clicked', async () => {
    const user = userEvent.setup();
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);

    const axiosError = new Error('Conflict') as Error & {
      isAxiosError: boolean;
      response: { status: number; data: { error: string; message: string; suggestions: string[] } };
    };
    axiosError.isAxiosError = true;
    axiosError.response = {
      status: 409,
      data: {
        error: 'Conflict',
        message: 'Name already taken',
        suggestions: ['my-app-2'],
      },
    };
    vi.spyOn(axios, 'isAxiosError').mockReturnValue(true);
    (instanceService.create as ReturnType<typeof vi.fn>).mockRejectedValue(axiosError);

    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });

    const defSelect = screen.getByRole('combobox', { name: /stack definition/i });
    await user.click(defSelect);
    await user.click(screen.getByText(/Web Stack/));
    const nameInput = screen.getByRole('textbox', { name: /instance name/i });
    await user.type(nameInput, 'my-app');

    await user.click(screen.getByRole('button', { name: /create instance/i }));

    await waitFor(() => {
      expect(screen.getByText('my-app-2')).toBeInTheDocument();
    });

    await user.click(screen.getByText('my-app-2'));

    // Error and suggestions should be cleared
    await waitFor(() => {
      expect(screen.queryByText('Name already taken')).not.toBeInTheDocument();
    });
    // Name field should have the suggestion
    expect(screen.getByRole('textbox', { name: /instance name/i })).toHaveValue('my-app-2');
  });

  it('shows 409 error without suggestions when no suggestions returned', async () => {
    const user = userEvent.setup();
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);

    const axiosError = new Error('Conflict') as Error & {
      isAxiosError: boolean;
      response: { status: number; data: { error: string; message: string; suggestions: string[] } };
    };
    axiosError.isAxiosError = true;
    axiosError.response = {
      status: 409,
      data: {
        error: 'Conflict',
        message: 'You have reached the instance limit for this cluster',
        suggestions: [],
      },
    };
    vi.spyOn(axios, 'isAxiosError').mockReturnValue(true);
    (instanceService.create as ReturnType<typeof vi.fn>).mockRejectedValue(axiosError);

    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });

    const defSelect = screen.getByRole('combobox', { name: /stack definition/i });
    await user.click(defSelect);
    await user.click(screen.getByText(/Web Stack/));
    const nameInput = screen.getByRole('textbox', { name: /instance name/i });
    await user.type(nameInput, 'my-app');

    await user.click(screen.getByRole('button', { name: /create instance/i }));

    await waitFor(() => {
      expect(screen.getByText('You have reached the instance limit for this cluster')).toBeInTheDocument();
    });
    expect(screen.queryByText('Try:')).not.toBeInTheDocument();
  });

  it('updates branch when definition changes', async () => {
    const user = userEvent.setup();
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);

    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });

    // Select API Stack which has default_branch: 'develop'
    const defSelect = screen.getByRole('combobox', { name: /stack definition/i });
    await user.click(defSelect);
    await user.click(screen.getByText(/API Stack/));

    // Branch field should update to the definition's default branch
    await waitFor(() => {
      const branchInput = screen.getByRole('combobox', { name: /branch/i });
      expect(branchInput).toHaveValue('develop');
    });
  });

  it('displays cluster selector when clusters are available', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 'c1',
        name: 'production',
        health_status: 'healthy',
        is_default: true,
        region: 'westeurope',
        max_instances_per_user: 10,
      },
      {
        id: 'c2',
        name: 'staging',
        health_status: 'degraded',
        is_default: false,
        region: '',
        max_instances_per_user: 0,
      },
    ]);

    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });

    // Cluster selector should be visible
    expect(screen.getByRole('combobox', { name: /cluster/i })).toBeInTheDocument();
  });

  it('shows instance limit info when cluster with limit is selected', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 'c1',
        name: 'production',
        health_status: 'healthy',
        is_default: true,
        region: 'westeurope',
        max_instances_per_user: 5,
      },
    ]);

    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });

    // The default cluster has max_instances_per_user: 5, so info should show
    await waitFor(() => {
      expect(screen.getByText(/maximum of 5 instances per user/)).toBeInTheDocument();
    });
  });

  describe('cluster limit for role user (#755)', () => {
    const summary = { id: 'c1', name: 'production', is_default: true, allow_port_forward: false, allow_exec: false, max_instances_per_user: 5 };
    const show = async (mine: Promise<unknown>) => {
      (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
      (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([summary, { ...summary, id: 'c2', name: 'staging', is_default: false }]);
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockReturnValue(mine);
      render(<MemoryRouter><Form /></MemoryRouter>);
      await screen.findByText(/maximum of 5 instances per user/);
    };

    it('counts the own stacks on the cluster, with the unassigned ones on the default cluster', async () => {
      await show(Promise.resolve([{ cluster_id: 'c1' }, { cluster_id: '' }, { cluster_id: 'c2' }]));
      expect(await screen.findByText(/You use 2 of 5\./)).toBeInTheDocument();
      expect(instanceService.listAll).toHaveBeenCalledWith({ owner: 'me' });
    });

    it('still shows the limit when the own stacks fail to load', async () => {
      await show(Promise.reject(new Error('down')));
      await waitFor(() => expect(instanceService.listAll).toHaveBeenCalled());
      expect(screen.queryByText(/You use/)).not.toBeInTheDocument();
    });

    it('shows no health chip when the summary has no health', async () => {
      const user = userEvent.setup();
      await show(Promise.resolve([]));
      await user.click(screen.getByRole('combobox', { name: /cluster/i }));
      expect(await screen.findByRole('option', { name: /staging/ })).toBeInTheDocument();
      expect(screen.queryByText('unknown')).not.toBeInTheDocument();
    });
  });

  it('disables Create button when name is empty', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });

    // Select a definition but don't type a name
    const defSelect = screen.getByRole('combobox', { name: /stack definition/i });
    await user.click(defSelect);
    await user.click(screen.getByText(/Web Stack/));

    expect(screen.getByRole('button', { name: /create instance/i })).toBeDisabled();
  });

  it('disables Create button when no definition is selected', async () => {
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });

    // Type name but don't select a definition
    const nameInput = screen.getByRole('textbox', { name: /instance name/i });
    await user.type(nameInput, 'my-app');

    expect(screen.getByRole('button', { name: /create instance/i })).toBeDisabled();
  });

  it('shows the name rule and blocks an invalid name', async () => {
    const user = userEvent.setup();
    (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
    render(
      <MemoryRouter>
        <Form />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('Create Stack Instance')).toBeInTheDocument();
    });
    expect(screen.getByText(/Use lowercase letters \(a-z\), digits \(0-9\) and hyphens/)).toBeInTheDocument();

    const defSelect = screen.getByRole('combobox', { name: /stack definition/i });
    await user.click(defSelect);
    await user.click(screen.getByText(/Web Stack/));

    const nameInput = screen.getByRole('textbox', { name: /instance name/i });
    await user.type(nameInput, 'My App');
    expect(screen.getByText('Use lowercase letters only')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create instance/i })).toBeDisabled();

    await user.clear(nameInput);
    await user.type(nameInput, 'my-app-');
    expect(screen.getByText('Start and end with a letter or a digit')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create instance/i })).toBeDisabled();

    await user.type(nameInput, '1');
    expect(screen.getByRole('button', { name: /create instance/i })).toBeEnabled();
  });

  describe('TTL default from the UI config', () => {
    const renderWithDefault = async (defaultTtlMinutes: number) => {
      (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockDefinitions);
      (instanceService.create as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'inst-new', name: 'my-app' });
      render(
        <MemoryRouter>
          <StaticBrandingProvider value={{ ...BRANDING_DEFAULTS, defaultTtlMinutes }}>
            <Form />
          </StaticBrandingProvider>
        </MemoryRouter>
      );
      await waitFor(() => expect(screen.getByText('Create Stack Instance')).toBeInTheDocument());
    };

    const create = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('combobox', { name: /stack definition/i }));
      await user.click(screen.getByText(/Web Stack/));
      await user.type(screen.getByRole('textbox', { name: /instance name/i }), 'my-app');
      await user.click(screen.getByRole('button', { name: /create instance/i }));
      await waitFor(() => expect(instanceService.create).toHaveBeenCalledTimes(1));
      return (instanceService.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    };

    it('shows the server default and leaves out ttl_minutes when the user does not change it', async () => {
      const user = userEvent.setup();
      await renderWithDefault(480);
      expect(screen.getByRole('combobox', { name: /ttl/i })).toHaveTextContent('8 hours');
      const body = await create(user);
      expect(body).not.toHaveProperty('ttl_minutes');
    });

    it('shows "No expiry" when the server default is 0', async () => {
      await renderWithDefault(0);
      expect(screen.getByRole('combobox', { name: /ttl/i })).toHaveTextContent('No expiry');
    });

    it('sends the TTL that the user picks, also "No expiry"', async () => {
      const user = userEvent.setup();
      await renderWithDefault(480);
      await user.click(screen.getByRole('combobox', { name: /ttl/i }));
      await user.click(screen.getByRole('option', { name: 'No expiry' }));
      const body = await create(user);
      expect(body).toHaveProperty('ttl_minutes', 0);
    });

    it('sends a custom stop time as expires_at, without ttl_minutes', async () => {
      const user = userEvent.setup();
      await renderWithDefault(480);
      await user.click(screen.getByRole('combobox', { name: /ttl/i }));
      await user.click(screen.getByRole('option', { name: 'Custom stop time' }));
      const stop = new Date(Date.now() + 3 * 86_400_000);
      stop.setSeconds(0, 0);
      fireEvent.change(screen.getByLabelText('Stop at'), { target: { value: toLocalInputValue(stop) } });
      const body = await create(user);
      expect(body).toHaveProperty('expires_at', stop.toISOString());
      expect(body).not.toHaveProperty('ttl_minutes');
    });

    it('blocks Create for a stop time after the limit', async () => {
      const user = userEvent.setup();
      await renderWithDefault(480);
      await user.click(screen.getByRole('combobox', { name: /stack definition/i }));
      await user.click(screen.getByText(/Web Stack/));
      await user.type(screen.getByRole('textbox', { name: /instance name/i }), 'my-app');
      await user.click(screen.getByRole('combobox', { name: /ttl/i }));
      await user.click(screen.getByRole('option', { name: 'Custom stop time' }));
      fireEvent.change(screen.getByLabelText('Stop at'), {
        target: { value: toLocalInputValue(new Date(Date.now() + 40 * 86_400_000)) },
      });
      expect(screen.getByText(/^Choose a time before /)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /create instance/i })).toBeDisabled();
    });
  });

  it('keeps the chosen definition and branch when a late, stale list arrives (StrictMode, #596)', async () => {
    // StrictMode runs the load effect twice. The first (stale) response comes last.
    let resolveFirst: (v: unknown) => void = () => {};
    let resolveSecond: (v: unknown) => void = () => {};
    (definitionService.listAll as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(new Promise((r) => { resolveFirst = r; }))
      .mockReturnValueOnce(new Promise((r) => { resolveSecond = r; }));
    const user = userEvent.setup();
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/stack-instances/new?definition=def1']}>
          <Form />
        </MemoryRouter>
      </StrictMode>
    );
    await waitFor(() => expect(definitionService.listAll).toHaveBeenCalledTimes(2));
    await act(async () => resolveSecond(mockDefinitions));
    const select = await screen.findByRole('combobox', { name: /stack definition/i });
    await waitFor(() => expect(select).toHaveTextContent('Web Stack'));
    // The user picks another definition and changes its branch.
    await user.click(select);
    await user.click(screen.getByRole('option', { name: /API Stack/ }));
    const branch = screen.getByRole('combobox', { name: 'Branch' });
    await user.clear(branch);
    await user.type(branch, 'feature/x{Enter}');
    await act(async () => resolveFirst(mockDefinitions));
    expect(select).toHaveTextContent('API Stack');
    expect(branch).toHaveValue('feature/x');
  });

  describe('Team field', () => {
    const team = (id: string, name: string) => ({ id, name, description: '', created_at: '', updated_at: '' });
    afterEach(() => {
      (teamService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      (teamService.listMine as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    });
    const alpha = team('t-alpha', 'Alpha');
    const beta = team('t-beta', 'Beta');
    const defs = [
      { ...mockDefinitions[0], team_id: 't-beta' },
      { ...mockDefinitions[1] },
    ];

    const setup = async (opts: { teams?: unknown; mine?: unknown; url?: string } = {}) => {
      (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(defs);
      (instanceService.create as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'inst-new', name: 'my-app' });
      const mockList = teamService.list as ReturnType<typeof vi.fn>;
      const mockMine = teamService.listMine as ReturnType<typeof vi.fn>;
      if (opts.teams instanceof Error) mockList.mockRejectedValue(opts.teams);
      else mockList.mockResolvedValue(opts.teams ?? [alpha, beta]);
      if (opts.mine instanceof Error) mockMine.mockRejectedValue(opts.mine);
      else mockMine.mockResolvedValue(opts.mine ?? []);
      render(
        <MemoryRouter initialEntries={[opts.url ?? '/stack-instances/new']}>
          <Form />
        </MemoryRouter>
      );
      await waitFor(() => expect(screen.getByText('Create Stack Instance')).toBeInTheDocument());
    };

    const pickDefinition = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
      await user.click(screen.getByRole('combobox', { name: /stack definition/i }));
      await user.click(screen.getByRole('option', { name }));
    };

    const submit = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.type(screen.getByRole('textbox', { name: /instance name/i }), 'my-app');
      await user.click(screen.getByRole('button', { name: /create instance/i }));
      await waitFor(() => expect(instanceService.create).toHaveBeenCalledTimes(1));
      return (instanceService.create as ReturnType<typeof vi.fn>).mock.calls[0][0];
    };

    it('prefills the team of the definition and sends it', async () => {
      const user = userEvent.setup();
      await setup({ url: '/stack-instances/new?definition=def1' });
      await waitFor(() => expect(screen.getByRole('combobox', { name: /^team/i })).toHaveTextContent('Beta'));
      expect((await submit(user)).team_id).toBe('t-beta');
    });

    it('falls back to the only team of the user when the definition has no team', async () => {
      const user = userEvent.setup();
      await setup({ mine: [alpha], url: '/stack-instances/new?definition=def2' });
      await waitFor(() => expect(screen.getByRole('combobox', { name: /^team/i })).toHaveTextContent('Alpha'));
      expect((await submit(user)).team_id).toBe('t-alpha');
    });

    it('shows "No team" when the user is in two teams and the definition has no team', async () => {
      const user = userEvent.setup();
      await setup({ mine: [alpha, beta], url: '/stack-instances/new?definition=def2' });
      await waitFor(() => expect(screen.getByRole('combobox', { name: /^team/i })).toHaveTextContent('No team'));
      expect((await submit(user)).team_id).toBe('');
    });

    it('keeps the team that the user picked when the definition changes', async () => {
      const user = userEvent.setup();
      await setup({ url: '/stack-instances/new?definition=def1' });
      await waitFor(() => expect(screen.getByRole('combobox', { name: /^team/i })).toHaveTextContent('Beta'));
      await user.click(screen.getByRole('combobox', { name: /^team/i }));
      await user.click(screen.getByRole('option', { name: 'Alpha' }));
      await pickDefinition(user, /API Stack/);
      expect(screen.getByRole('combobox', { name: /^team/i })).toHaveTextContent('Alpha');
      expect((await submit(user)).team_id).toBe('t-alpha');
    });

    it('sends an empty team_id when the user picks "No team"', async () => {
      const user = userEvent.setup();
      await setup({ url: '/stack-instances/new?definition=def1' });
      await waitFor(() => expect(screen.getByRole('combobox', { name: /^team/i })).toHaveTextContent('Beta'));
      await user.click(screen.getByRole('combobox', { name: /^team/i }));
      await user.click(screen.getByRole('option', { name: 'No team' }));
      expect((await submit(user)).team_id).toBe('');
    });

    it.each([
      ['the team list fails', { teams: new Error('x') }],
      ['the list of my teams fails', { mine: new Error('x') }],
      ['no team exists', { teams: [] }],
    ])('hides the field and omits team_id when %s', async (_label, opts) => {
      const user = userEvent.setup();
      await setup({ ...opts, url: '/stack-instances/new?definition=def1' });
      expect(screen.queryByRole('combobox', { name: /^team/i })).not.toBeInTheDocument();
      expect(await submit(user)).not.toHaveProperty('team_id');
    });

    it('does not show the form before the team lists settle', async () => {
      (definitionService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(defs);
      (teamService.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
      render(
        <MemoryRouter>
          <Form />
        </MemoryRouter>
      );
      await waitFor(() => expect(definitionService.listAll).toHaveBeenCalled());
      await act(async () => {});
      expect(screen.getByRole('progressbar')).toBeInTheDocument();
      expect(screen.queryByText('Create Stack Instance')).not.toBeInTheDocument();
    });

    it('shows the load error without waiting for a slow team list', async () => {
      (definitionService.listAll as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'));
      (teamService.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
      render(
        <MemoryRouter>
          <Form />
        </MemoryRouter>
      );
      expect(await screen.findByText('Failed to load form data')).toBeInTheDocument();
    });

    it('shows the team field next to the load error when the definitions fail', async () => {
      (definitionService.listAll as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('x'));
      (teamService.list as ReturnType<typeof vi.fn>).mockResolvedValue([alpha, beta]);
      render(
        <MemoryRouter>
          <Form />
        </MemoryRouter>
      );
      expect(await screen.findByText('Failed to load form data')).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: /^team/i })).toBeInTheDocument();
    });
  });
});
