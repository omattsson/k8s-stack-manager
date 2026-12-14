import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CloneDialog from '../CloneDialog';
import { instanceService, teamService } from '../../../api/client';
import type { StackInstance } from '../../../types';

vi.mock('../../../api/client', () => ({
  instanceService: {
    clone: vi.fn(),
  },
  teamService: {
    list: vi.fn(),
    listMine: vi.fn(),
  },
}));

const source = {
  id: 'inst-1',
  name: 'demo',
  branch: 'main',
  ttl_minutes: 0,
} as StackInstance;

describe('CloneDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (teamService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it('renders the suggested clone name', () => {
    render(<CloneDialog open={true} source={source} onClose={vi.fn()} onCloned={vi.fn()} />);
    expect(screen.getByLabelText(/name/i, { selector: 'input' })).toHaveValue('demo-copy');
  });

  it('shows the owner and the free names of a 409 name conflict', async () => {
    const user = userEvent.setup();
    (instanceService.clone as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: {
        status: 409,
        data: {
          error: 'instance name already exists',
          message: 'A stack named "demo-copy" already exists on this cluster (owner: carol)',
          suggestions: ['demo-copy-3'],
        },
      },
    });

    render(<CloneDialog open={true} source={source} onClose={vi.fn()} onCloned={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /create clone/i }));

    await waitFor(() => {
      expect(
        screen.getByText('A stack named "demo-copy" already exists on this cluster (owner: carol). Free names: demo-copy-3.'),
      ).toBeInTheDocument();
    });
  });

  describe('Team field', () => {
    const team = (id: string, name: string) => ({ id, name, description: '', created_at: '', updated_at: '' });
    const alpha = team('t-alpha', 'Alpha');
    const beta = team('t-beta', 'Beta');
    const mockClone = instanceService.clone as ReturnType<typeof vi.fn>;
    const mockList = teamService.list as ReturnType<typeof vi.fn>;

    const setup = (opts: { teams?: unknown; teamId?: string } = {}) => {
      mockClone.mockResolvedValue({ id: 'inst-2', name: 'demo-copy' });
      if (opts.teams instanceof Error) mockList.mockRejectedValue(opts.teams);
      else mockList.mockResolvedValue(opts.teams ?? [alpha, beta]);
      const src = { ...source, team_id: opts.teamId } as StackInstance;
      return render(<CloneDialog open={true} source={src} onClose={vi.fn()} onCloned={vi.fn()} />);
    };

    const teamBox = () => screen.getByRole('combobox', { name: /^team/i });

    const submit = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(screen.getByRole('button', { name: /create clone/i }));
      await waitFor(() => expect(mockClone).toHaveBeenCalledTimes(1));
      return mockClone.mock.calls[0][1];
    };

    it('prefills the team of the source and sends it', async () => {
      const user = userEvent.setup();
      setup({ teamId: 't-beta' });
      await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
      expect((await submit(user)).team_id).toBe('t-beta');
    });

    it('shows "No team" when the source has no team, and does not load the teams of the user', async () => {
      const user = userEvent.setup();
      setup();
      await waitFor(() => expect(teamBox()).toHaveTextContent('No team'));
      expect(teamService.listMine).not.toHaveBeenCalled();
      expect((await submit(user)).team_id).toBe('');
    });

    it('shows "No team" when the team of the source no longer exists', async () => {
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
      await waitFor(() => expect(teamService.list).toHaveBeenCalled());
      await act(async () => {});
      expect(screen.queryByRole('combobox', { name: /^team/i })).not.toBeInTheDocument();
      expect(await submit(user)).not.toHaveProperty('team_id');
    });

    it('omits team_id on reopen until the fresh team list has loaded', async () => {
      const user = userEvent.setup();
      const src = { ...source, team_id: 't-beta' } as StackInstance;
      mockClone.mockResolvedValue({ id: 'inst-2', name: 'demo-copy' });
      mockList.mockResolvedValueOnce([alpha]);
      const { rerender } = render(<CloneDialog open={true} source={src} onClose={vi.fn()} onCloned={vi.fn()} />);
      await waitFor(() => expect(teamBox()).toHaveTextContent('No team'));
      rerender(<CloneDialog open={false} source={src} onClose={vi.fn()} onCloned={vi.fn()} />);
      mockList.mockReturnValueOnce(new Promise(() => {}));
      rerender(<CloneDialog open={true} source={src} onClose={vi.fn()} onCloned={vi.fn()} />);
      expect(screen.queryByRole('combobox', { name: /^team/i })).not.toBeInTheDocument();
      expect(await submit(user)).not.toHaveProperty('team_id');
    });

    it('shows the team of the source again when the dialog opens again', async () => {
      const user = userEvent.setup();
      const src = { ...source, team_id: 't-beta' } as StackInstance;
      mockList.mockResolvedValue([alpha, beta]);
      const { rerender } = render(<CloneDialog open={true} source={src} onClose={vi.fn()} onCloned={vi.fn()} />);
      await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
      await user.click(teamBox());
      await user.click(screen.getByRole('option', { name: 'Alpha' }));
      expect(teamBox()).toHaveTextContent('Alpha');
      rerender(<CloneDialog open={false} source={src} onClose={vi.fn()} onCloned={vi.fn()} />);
      rerender(<CloneDialog open={true} source={src} onClose={vi.fn()} onCloned={vi.fn()} />);
      await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
    });
  });
});
