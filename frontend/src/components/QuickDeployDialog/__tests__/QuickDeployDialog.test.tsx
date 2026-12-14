import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import QuickDeployDialog from '../index';
import type { StackTemplate } from '../../../types';
import { BRANDING_DEFAULTS, StaticBrandingProvider } from '../../../context/BrandingContext';

const mockNavigate = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return { ...actual, useNavigate: () => mockNavigate };
});

vi.mock('../../../api/client', () => ({
  templateService: {
    quickDeploy: vi.fn(),
  },
  clusterService: {
    list: vi.fn().mockResolvedValue([]),
  },
  teamService: {
    list: vi.fn().mockResolvedValue([]),
    listMine: vi.fn().mockResolvedValue([]),
  },
}));

import { templateService, clusterService, teamService } from '../../../api/client';

const template: StackTemplate = {
  id: 'tpl-1',
  name: 'Test Template',
  description: 'A template',
  category: 'Web',
  version: '1.0',
  owner_id: '1',
  default_branch: 'main',
  is_published: true,
  created_at: '',
  updated_at: '',
};

describe('QuickDeployDialog', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders form fields when open', async () => {
    render(
      <MemoryRouter>
        <QuickDeployDialog open={true} onClose={vi.fn()} template={template} />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/instance name/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/description/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/branch/i)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /deploy/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
  });

  it('defaults branch to template default_branch', async () => {
    render(
      <MemoryRouter>
        <QuickDeployDialog open={true} onClose={vi.fn()} template={template} />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByLabelText(/branch/i)).toHaveValue('main');
    });
  });

  it('shows validation error when instance name is empty', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <QuickDeployDialog open={true} onClose={vi.fn()} template={template} />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /deploy/i })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: /deploy/i }));
    expect(screen.getByText(/instance name is required/i)).toBeInTheDocument();
    expect(templateService.quickDeploy).not.toHaveBeenCalled();
  });

  it('calls quickDeploy and navigates on success', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    (templateService.quickDeploy as ReturnType<typeof vi.fn>).mockResolvedValue({
      instance: { id: 'inst-42', name: 'my-instance' },
      definition: { id: 'def-1' },
      log_id: 'log-1',
    });

    render(
      <MemoryRouter>
        <QuickDeployDialog open={true} onClose={onClose} template={template} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/instance name/i)).toBeInTheDocument();
    });

    await user.type(screen.getByLabelText(/instance name/i), 'my-instance');
    await user.click(screen.getByRole('button', { name: /deploy/i }));

    await waitFor(() => {
      expect(templateService.quickDeploy).toHaveBeenCalledWith('tpl-1', expect.objectContaining({
        instance_name: 'my-instance',
        branch: 'main',
      }));
      expect(onClose).toHaveBeenCalled();
      expect(mockNavigate).toHaveBeenCalledWith('/stack-instances/inst-42');
    });
  }, 15_000);

  it('shows error alert on API failure', async () => {
    const user = userEvent.setup();
    (templateService.quickDeploy as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { data: { error: 'Deployment failed: no charts' } },
    });

    render(
      <MemoryRouter>
        <QuickDeployDialog open={true} onClose={vi.fn()} template={template} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/instance name/i)).toBeInTheDocument();
    });

    await user.type(screen.getByLabelText(/instance name/i), 'fail-instance');
    await user.click(screen.getByRole('button', { name: /deploy/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Deployment failed: no charts');
    });
  }, 15_000);

  it('explains a 409 for a template without a published version', async () => {
    const user = userEvent.setup();
    (templateService.quickDeploy as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 409, data: { error: 'Template has no published version' } },
    });

    render(
      <MemoryRouter>
        <QuickDeployDialog open={true} onClose={vi.fn()} template={template} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/instance name/i)).toBeInTheDocument();
    });

    await user.type(screen.getByLabelText(/instance name/i), 'new-instance');
    await user.click(screen.getByRole('button', { name: /deploy/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/has no published version\. ask the template owner to publish/i);
    });
  }, 15_000);

  it('shows the owner and the free names of a 409 name conflict', async () => {
    const user = userEvent.setup();
    (templateService.quickDeploy as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: {
        status: 409,
        data: {
          error: 'instance name already exists',
          message: 'A stack named "demo" already exists on this cluster (owner: carol)',
          suggestions: ['demo-3', 'demo-4'],
        },
      },
    });

    render(
      <MemoryRouter>
        <QuickDeployDialog open={true} onClose={vi.fn()} template={template} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/instance name/i)).toBeInTheDocument();
    });

    await user.type(screen.getByLabelText(/instance name/i), 'demo');
    await user.click(screen.getByRole('button', { name: /deploy/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(
        'A stack named "demo" already exists on this cluster (owner: carol). Free names: demo-3, demo-4.',
      );
    });
  }, 15_000);

  it('validates the instance name live and blocks an invalid name', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <QuickDeployDialog open={true} onClose={vi.fn()} template={template} />
      </MemoryRouter>
    );

    const input = await screen.findByLabelText(/instance name/i);
    expect(screen.getByText(/Use lowercase letters \(a-z\), digits/)).toBeInTheDocument();

    await user.type(input, 'My Stack');
    expect(screen.getByText('Use lowercase letters only')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /deploy/i }));
    expect(templateService.quickDeploy).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, 'my-stack');
    expect(screen.queryByText('Use lowercase letters only')).not.toBeInTheDocument();
  }, 15_000);

  it('shows cluster dropdown when multiple clusters exist', async () => {
    (clusterService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'c1', name: 'Cluster A', is_default: true },
      { id: 'c2', name: 'Cluster B', is_default: false },
    ]);

    render(
      <MemoryRouter>
        <QuickDeployDialog open={true} onClose={vi.fn()} template={template} />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByLabelText(/cluster/i)).toBeInTheDocument();
    });
  });

  it('does not render when closed', () => {
    const { container } = render(
      <MemoryRouter>
        <QuickDeployDialog open={false} onClose={vi.fn()} template={null} />
      </MemoryRouter>
    );
    expect(container.querySelector('[role="dialog"]')).not.toBeInTheDocument();
  });

  describe('TTL default from the UI config', () => {
    const renderWithDefault = (defaultTtlMinutes: number) =>
      render(
        <MemoryRouter>
          <StaticBrandingProvider value={{ ...BRANDING_DEFAULTS, defaultTtlMinutes }}>
            <QuickDeployDialog open={true} onClose={vi.fn()} template={template} />
          </StaticBrandingProvider>
        </MemoryRouter>
      );

    const deploy = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.type(screen.getByLabelText(/instance name/i), 'my-instance');
      await user.click(screen.getByRole('button', { name: /deploy/i }));
      await waitFor(() => expect(templateService.quickDeploy).toHaveBeenCalledTimes(1));
      return (templateService.quickDeploy as ReturnType<typeof vi.fn>).mock.calls[0][1];
    };

    it('shows the server default and leaves out ttl_minutes when the user does not change it', async () => {
      const user = userEvent.setup();
      (templateService.quickDeploy as ReturnType<typeof vi.fn>).mockResolvedValue({
        instance: { id: 'inst-1' }, definition: { id: 'def-1' }, log_id: 'log-1',
      });
      renderWithDefault(240);
      expect(screen.getByRole('combobox', { name: /ttl/i })).toHaveTextContent('4 hours');
      const body = await deploy(user);
      expect(body).not.toHaveProperty('ttl_minutes');
    }, 15_000);

    it('shows "No expiry" when the server default is 0', () => {
      renderWithDefault(0);
      expect(screen.getByRole('combobox', { name: /ttl/i })).toHaveTextContent('No expiry');
    });

    it('sends the TTL that the user picks, also "No expiry"', async () => {
      const user = userEvent.setup();
      (templateService.quickDeploy as ReturnType<typeof vi.fn>).mockResolvedValue({
        instance: { id: 'inst-1' }, definition: { id: 'def-1' }, log_id: 'log-1',
      });
      renderWithDefault(480);
      await user.click(screen.getByRole('combobox', { name: /ttl/i }));
      await user.click(screen.getByRole('option', { name: 'No expiry' }));
      const body = await deploy(user);
      expect(body).toHaveProperty('ttl_minutes', 0);
    }, 15_000);
  });

  describe('Team field', () => {
    const team = (id: string, name: string) => ({ id, name, description: '', created_at: '', updated_at: '' });
    const alpha = team('t-alpha', 'Alpha');
    const beta = team('t-beta', 'Beta');
    const mockDeploy = templateService.quickDeploy as ReturnType<typeof vi.fn>;
    const mockList = teamService.list as ReturnType<typeof vi.fn>;
    const mockMine = teamService.listMine as ReturnType<typeof vi.fn>;

    afterEach(() => {
      mockList.mockResolvedValue([]);
      mockMine.mockResolvedValue([]);
    });

    const setup = (opts: { teams?: unknown; mine?: unknown; teamId?: string } = {}) => {
      mockDeploy.mockResolvedValue({ instance: { id: 'inst-1' }, definition: { id: 'def-1' }, log_id: 'log-1' });
      if (opts.teams instanceof Error) mockList.mockRejectedValue(opts.teams);
      else mockList.mockResolvedValue(opts.teams ?? [alpha, beta]);
      if (opts.mine instanceof Error) mockMine.mockRejectedValue(opts.mine);
      else mockMine.mockResolvedValue(opts.mine ?? []);
      const tpl = { ...template, team_id: opts.teamId } as StackTemplate;
      render(
        <MemoryRouter>
          <QuickDeployDialog open={true} onClose={vi.fn()} template={tpl} />
        </MemoryRouter>
      );
    };

    const teamBox = () => screen.getByRole('combobox', { name: /^team/i });

    const deploy = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.type(screen.getByLabelText(/instance name/i), 'my-instance');
      await user.click(screen.getByRole('button', { name: /deploy/i }));
      await waitFor(() => expect(mockDeploy).toHaveBeenCalledTimes(1));
      return mockDeploy.mock.calls[0][1];
    };

    it('prefills the team of the template and sends it', async () => {
      const user = userEvent.setup();
      setup({ teamId: 't-beta' });
      await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
      expect((await deploy(user)).team_id).toBe('t-beta');
    }, 15_000);

    it('falls back to the only team of the user when the template has no team', async () => {
      const user = userEvent.setup();
      setup({ mine: [alpha] });
      await waitFor(() => expect(teamBox()).toHaveTextContent('Alpha'));
      expect((await deploy(user)).team_id).toBe('t-alpha');
    }, 15_000);

    it('shows "No team" when the user is in two teams and the template has no team', async () => {
      const user = userEvent.setup();
      setup({ mine: [alpha, beta] });
      await waitFor(() => expect(teamBox()).toHaveTextContent('No team'));
      expect((await deploy(user)).team_id).toBe('');
    }, 15_000);

    it('sends the team that the user picks', async () => {
      const user = userEvent.setup();
      setup({ teamId: 't-beta' });
      await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
      await user.click(teamBox());
      await user.click(screen.getByRole('option', { name: 'Alpha' }));
      expect((await deploy(user)).team_id).toBe('t-alpha');
    }, 15_000);

    it('sends an empty team_id when the user picks "No team"', async () => {
      const user = userEvent.setup();
      setup({ teamId: 't-beta' });
      await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
      await user.click(teamBox());
      await user.click(screen.getByRole('option', { name: 'No team' }));
      expect((await deploy(user)).team_id).toBe('');
    }, 15_000);

    it('omits team_id on reopen until the fresh team lists have loaded', async () => {
      const user = userEvent.setup();
      mockDeploy.mockResolvedValue({ instance: { id: 'inst-1' }, definition: { id: 'def-1' }, log_id: 'log-1' });
      mockList.mockResolvedValueOnce([alpha]);
      mockMine.mockResolvedValueOnce([alpha]);
      const ui = (open: boolean) => (
        <MemoryRouter>
          <QuickDeployDialog open={open} onClose={vi.fn()} template={template} />
        </MemoryRouter>
      );
      const { rerender } = render(ui(true));
      await waitFor(() => expect(teamBox()).toHaveTextContent('Alpha'));
      rerender(ui(false));
      mockList.mockReturnValueOnce(new Promise(() => {}));
      mockMine.mockReturnValueOnce(new Promise(() => {}));
      rerender(ui(true));
      expect(screen.queryByRole('combobox', { name: /^team/i })).not.toBeInTheDocument();
      expect(await deploy(user)).not.toHaveProperty('team_id');
    }, 15_000);

    it.each([
      ['the team list fails', { teams: new Error('x') }],
      ['the list of my teams fails', { mine: new Error('x') }],
      ['no team exists', { teams: [] }],
    ])('hides the field and omits team_id when %s', async (_label, opts) => {
      const user = userEvent.setup();
      setup({ ...opts, teamId: 't-beta' });
      await waitFor(() => expect(mockMine).toHaveBeenCalled());
      await act(async () => {});
      expect(screen.queryByRole('combobox', { name: /^team/i })).not.toBeInTheDocument();
      expect(await deploy(user)).not.toHaveProperty('team_id');
    }, 15_000);
  });
});
