import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CloneTemplateDialog from '../CloneTemplateDialog';
import { templateService, teamService } from '../../../api/client';
import type { StackTemplate } from '../../../types';

vi.mock('../../../api/client', () => ({
  templateService: {
    clone: vi.fn(),
  },
  teamService: {
    list: vi.fn(),
    listMine: vi.fn(),
  },
}));

const team = (id: string, name: string) => ({ id, name, description: '', created_at: '', updated_at: '' });
const alpha = team('t-alpha', 'Alpha');
const beta = team('t-beta', 'Beta');
const mockClone = templateService.clone as ReturnType<typeof vi.fn>;
const mockList = teamService.list as ReturnType<typeof vi.fn>;

const source = { id: 'tpl-1', name: 'Web' } as StackTemplate;

const renderDialog = (teamId?: string, open = true) =>
  render(
    <CloneTemplateDialog
      open={open}
      template={{ ...source, team_id: teamId } as StackTemplate}
      onClose={vi.fn()}
      onCloned={vi.fn()}
    />,
  );

const teamBox = () => screen.getByRole('combobox', { name: /^team/i });

const submit = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: /^clone$/i }));
  await waitFor(() => expect(mockClone).toHaveBeenCalledTimes(1));
  return mockClone.mock.calls[0][1];
};

describe('CloneTemplateDialog Team field (#120)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockClone.mockResolvedValue({ id: 'tpl-2', name: 'Web (Copy)' });
    mockList.mockResolvedValue([alpha, beta]);
  });

  it('prefills the team of the source and sends it', async () => {
    const user = userEvent.setup();
    renderDialog('t-beta');
    await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
    expect(await submit(user)).toEqual({ name: 'Web (Copy)', team_id: 't-beta' });
  });

  it('shows "No team" when the source has no team, and does not load the teams of the user', async () => {
    const user = userEvent.setup();
    renderDialog();
    await waitFor(() => expect(teamBox()).toHaveTextContent('No team'));
    expect(teamService.listMine).not.toHaveBeenCalled();
    expect((await submit(user)).team_id).toBe('');
  });

  it('shows "No team" when the team of the source no longer exists', async () => {
    const user = userEvent.setup();
    renderDialog('t-gone');
    await waitFor(() => expect(teamBox()).toHaveTextContent('No team'));
    expect((await submit(user)).team_id).toBe('');
  });

  it('sends the team that the user picks', async () => {
    const user = userEvent.setup();
    renderDialog('t-beta');
    await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
    await user.click(teamBox());
    await user.click(screen.getByRole('option', { name: 'Alpha' }));
    expect((await submit(user)).team_id).toBe('t-alpha');
  });

  it('sends an empty team_id when the user picks "No team"', async () => {
    const user = userEvent.setup();
    renderDialog('t-beta');
    await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
    await user.click(teamBox());
    await user.click(screen.getByRole('option', { name: 'No team' }));
    expect((await submit(user)).team_id).toBe('');
  });

  it.each([
    ['the team list fails', new Error('x')],
    ['no team exists', []],
  ])('hides the field and omits team_id when %s', async (_label, result) => {
    const user = userEvent.setup();
    if (result instanceof Error) mockList.mockRejectedValue(result);
    else mockList.mockResolvedValue(result);
    renderDialog('t-beta');
    await waitFor(() => expect(teamService.list).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole('combobox', { name: /^team/i })).not.toBeInTheDocument();
    expect(await submit(user)).not.toHaveProperty('team_id');
  });

  it('shows the team of the source again when the dialog opens again', async () => {
    const user = userEvent.setup();
    const tpl = { ...source, team_id: 't-beta' } as StackTemplate;
    const ui = (open: boolean) => (
      <CloneTemplateDialog open={open} template={tpl} onClose={vi.fn()} onCloned={vi.fn()} />
    );
    const { rerender } = render(ui(true));
    await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
    await user.click(teamBox());
    await user.click(screen.getByRole('option', { name: 'Alpha' }));
    expect(teamBox()).toHaveTextContent('Alpha');
    rerender(ui(false));
    rerender(ui(true));
    await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
  });

  it('omits team_id on reopen until the fresh team list has loaded', async () => {
    const user = userEvent.setup();
    const tpl = { ...source, team_id: 't-beta' } as StackTemplate;
    const ui = (open: boolean) => (
      <CloneTemplateDialog open={open} template={tpl} onClose={vi.fn()} onCloned={vi.fn()} />
    );
    const { rerender } = render(ui(true));
    await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
    rerender(ui(false));
    mockList.mockReturnValueOnce(new Promise(() => {}));
    rerender(ui(true));
    expect(screen.queryByRole('combobox', { name: /^team/i })).not.toBeInTheDocument();
    expect(await submit(user)).not.toHaveProperty('team_id');
  });

  it('keeps the team field while the dialog closes', async () => {
    const tpl = { ...source, team_id: 't-beta' } as StackTemplate;
    const ui = (open: boolean) => (
      <CloneTemplateDialog open={open} template={tpl} onClose={vi.fn()} onCloned={vi.fn()} />
    );
    const { rerender } = render(ui(true));
    await waitFor(() => expect(teamBox()).toHaveTextContent('Beta'));
    rerender(ui(false));
    expect(screen.getByRole('combobox', { name: /^team/i, hidden: true })).toHaveTextContent('Beta');
  });
});
