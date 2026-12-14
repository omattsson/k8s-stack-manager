import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Teams from '../index';
import { NotificationProvider } from '../../../../context/NotificationContext';

vi.mock('../../../../api/client', () => ({
  teamService: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    listMembers: vi.fn(),
  },
  userService: {
    list: vi.fn(),
  },
}));

import { teamService, userService } from '../../../../api/client';

const mocked = teamService as unknown as Record<string, ReturnType<typeof vi.fn>>;

const teams = [
  { id: 't1', name: 'Payments', description: 'Payment stacks', oidc_group: 'grp-payments', created_at: '', updated_at: '' },
  { id: 't2', name: 'Search', description: '', created_at: '', updated_at: '' },
];

const httpError = (status: number, error: string) => ({ response: { status, data: { error } } });

const renderPage = () =>
  render(
    <MemoryRouter>
      <NotificationProvider>
        <Teams />
      </NotificationProvider>
    </MemoryRouter>,
  );

const openCreate = async () => {
  await screen.findByText('Payments');
  await userEvent.click(screen.getByRole('button', { name: 'New team' }));
  return screen.getByRole('dialog');
};

describe('Teams admin page', () => {
  beforeEach(() => {
    mocked.list.mockResolvedValue(teams);
    mocked.create.mockResolvedValue(teams[0]);
    mocked.update.mockResolvedValue(teams[0]);
    mocked.delete.mockResolvedValue(undefined);
    mocked.listMembers.mockResolvedValue([]);
    (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('lists teams', async () => {
    renderPage();

    expect(screen.getByRole('heading', { name: 'Teams' })).toBeInTheDocument();
    const row = (await screen.findByText('Payments')).closest('tr')!;
    expect(within(row).getByText('Payment stacks')).toBeInTheDocument();
    expect(within(row).getByText('grp-payments')).toBeInTheDocument();
    expect(screen.getByText('Search')).toBeInTheDocument();
  });

  it('shows an empty state without teams', async () => {
    mocked.list.mockResolvedValue([]);
    renderPage();

    expect(await screen.findByText('No teams yet')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows a load error', async () => {
    mocked.list.mockRejectedValue(httpError(500, 'boom'));
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load teams');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('creates a team', async () => {
    renderPage();
    const dialog = await openCreate();

    await userEvent.type(within(dialog).getByLabelText(/Name/), ' Infra ');
    await userEvent.type(within(dialog).getByLabelText('Description'), 'Platform');
    await userEvent.type(within(dialog).getByLabelText('OIDC group'), 'grp-infra');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(mocked.create).toHaveBeenCalledWith({ name: 'Infra', description: 'Platform', oidc_group: 'grp-infra' }),
    );
    expect(await screen.findByText('Team created')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocked.list).toHaveBeenCalledTimes(2);
  });

  it('creates a team without a group', async () => {
    renderPage();
    const dialog = await openCreate();

    await userEvent.type(within(dialog).getByLabelText(/Name/), 'Infra');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocked.create).toHaveBeenCalledWith({ name: 'Infra', description: '' }));
  });

  it('blocks a blank name', async () => {
    renderPage();
    const dialog = await openCreate();

    await userEvent.type(within(dialog).getByLabelText(/Name/), '   ');

    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(mocked.create).not.toHaveBeenCalled();
  });

  it.each([
    ['a duplicate name', 'Team name already exists'],
    ['a mapped group', 'OIDC group already mapped'],
  ])('shows the server error for %s and keeps the dialog open', async (_case, message) => {
    mocked.create.mockRejectedValue(httpError(409, message));
    renderPage();
    const dialog = await openCreate();

    await userEvent.type(within(dialog).getByLabelText(/Name/), 'Payments');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByText(new RegExp(message))).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('edits a team', async () => {
    renderPage();
    await screen.findByText('Payments');
    await userEvent.click(screen.getByRole('button', { name: 'Edit Payments' }));
    const dialog = screen.getByRole('dialog');

    expect(within(dialog).getByLabelText(/Name/)).toHaveValue('Payments');
    expect(within(dialog).getByLabelText('Description')).toHaveValue('Payment stacks');
    expect(within(dialog).getByLabelText('OIDC group')).toHaveValue('grp-payments');
    await userEvent.clear(within(dialog).getByLabelText('Description'));
    await userEvent.type(within(dialog).getByLabelText('Description'), 'Cards');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(mocked.update).toHaveBeenCalledWith('t1', { name: 'Payments', description: 'Cards', oidc_group: 'grp-payments' }),
    );
    expect(await screen.findByText('Team updated')).toBeInTheDocument();
  });

  it('clears the group of a team', async () => {
    renderPage();
    await screen.findByText('Payments');
    await userEvent.click(screen.getByRole('button', { name: 'Edit Payments' }));
    const dialog = screen.getByRole('dialog');

    await userEvent.clear(within(dialog).getByLabelText('OIDC group'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(mocked.update).toHaveBeenCalledWith('t1', { name: 'Payments', description: 'Payment stacks', oidc_group: '' }),
    );
  });

  it('deletes a team after the confirm', async () => {
    renderPage();
    await screen.findByText('Payments');
    await userEvent.click(screen.getByRole('button', { name: 'Delete Payments' }));
    const dialog = screen.getByRole('dialog');

    expect(dialog).toHaveTextContent(/stacks, definitions and templates/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(mocked.delete).toHaveBeenCalledWith('t1'));
    expect(await screen.findByText('Team deleted')).toBeInTheDocument();
  });

  it('does not delete on cancel', async () => {
    renderPage();
    await screen.findByText('Payments');
    await userEvent.click(screen.getByRole('button', { name: 'Delete Payments' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mocked.delete).not.toHaveBeenCalled();
  });

  it('shows a delete error', async () => {
    mocked.delete.mockRejectedValue(httpError(404, 'Team not found'));
    renderPage();
    await screen.findByText('Payments');
    await userEvent.click(screen.getByRole('button', { name: 'Delete Payments' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));

    expect(await screen.findByText(/Team not found/)).toBeInTheDocument();
  });

  it('keeps the dialog open while a save runs', async () => {
    let resolve!: (v: unknown) => void;
    mocked.create.mockReturnValue(new Promise((r) => { resolve = r; }));
    renderPage();
    const dialog = await openCreate();
    await userEvent.type(within(dialog).getByLabelText(/Name/), 'Infra');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    resolve(teams[0]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps the edit dialog open on a conflict', async () => {
    mocked.update.mockRejectedValue(httpError(409, 'Team name already exists'));
    renderPage();
    await screen.findByText('Payments');
    await userEvent.click(screen.getByRole('button', { name: 'Edit Payments' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByText(/Team name already exists/)).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('says group sync can add and remove members', async () => {
    renderPage();
    const dialog = await openCreate();
    expect(dialog).toHaveTextContent(/join or leave the team at SSO login/);
  });

  it('keeps the team name in the confirm text while it closes', async () => {
    renderPage();
    await screen.findByText('Payments');
    await userEvent.click(screen.getByRole('button', { name: 'Delete Payments' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));

    expect(screen.queryByText(/Delete the team ""/)).not.toBeInTheDocument();
  });

  it('reloads the list after a failed delete', async () => {
    mocked.delete.mockRejectedValue(httpError(404, 'Team not found'));
    renderPage();
    await screen.findByText('Payments');
    await userEvent.click(screen.getByRole('button', { name: 'Delete Payments' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(mocked.list).toHaveBeenCalledTimes(2));
  });

  it('opens the members of a team', async () => {
    renderPage();
    await screen.findByText('Payments');
    await userEvent.click(screen.getByRole('button', { name: 'Manage members of Payments' }));

    expect(await screen.findByRole('dialog', { name: 'Members of Payments' })).toBeInTheDocument();
    await waitFor(() => expect(mocked.listMembers).toHaveBeenCalledWith('t1'));
  });

  it('does not show the members of the last team for another team', async () => {
    mocked.listMembers.mockResolvedValueOnce([
      { user_id: 'u1', username: 'alice', display_name: 'Alice A', managed_by_idp: false },
    ]);
    renderPage();
    await screen.findByText('Payments');
    await userEvent.click(screen.getByRole('button', { name: 'Manage members of Payments' }));
    expect(await screen.findByText('Alice A')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    mocked.listMembers.mockRejectedValueOnce(httpError(500, 'boom'));
    await userEvent.click(screen.getByRole('button', { name: 'Manage members of Search' }));
    expect(await screen.findByText(/Failed to load the members/)).toBeInTheDocument();
    expect(screen.queryByText('Alice A')).not.toBeInTheDocument();
  });

  it('keeps a new team when an older list request ends last', async () => {
    let resolveFirst!: (v: unknown) => void;
    mocked.list
      .mockReturnValueOnce(new Promise((r) => { resolveFirst = r; }))
      .mockResolvedValueOnce([...teams, { id: 't3', name: 'Infra', description: '', created_at: '', updated_at: '' }]);
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'New team' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText(/Name/), 'Infra');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Infra')).toBeInTheDocument();

    resolveFirst(teams);
    await waitFor(() => expect(screen.getByText('Payments')).toBeInTheDocument());
    expect(screen.getByText('Infra')).toBeInTheDocument();
  });
});
