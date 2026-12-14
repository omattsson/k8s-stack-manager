import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MembersDialog from '../MembersDialog';
import { NotificationProvider } from '../../../../context/NotificationContext';

vi.mock('../../../../api/client', () => ({
  teamService: {
    listMembers: vi.fn(),
    addMember: vi.fn(),
    removeMember: vi.fn(),
  },
  userService: {
    list: vi.fn(),
  },
}));

import { teamService, userService } from '../../../../api/client';

const teamApi = teamService as unknown as Record<string, ReturnType<typeof vi.fn>>;
const userApi = userService as unknown as Record<string, ReturnType<typeof vi.fn>>;

const team = { id: 't1', name: 'Payments', description: '', created_at: '', updated_at: '' };

const members = [
  { user_id: 'u1', username: 'alice', display_name: 'Alice A', managed_by_idp: false },
  { user_id: 'u2', username: 'bob', display_name: 'Bob B', managed_by_idp: true },
];

const user = (id: string, username: string, display_name: string) => ({
  id,
  username,
  display_name,
  role: 'user',
  auth_provider: 'local',
  disabled: false,
  service_account: false,
  created_at: '',
  updated_at: '',
});

const users = [user('u1', 'alice', 'Alice A'), user('u2', 'bob', 'Bob B'), user('u3', 'carol', 'Carol C')];

const httpError = (status: number, error: string) => ({ response: { status, data: { error } } });

const renderDialog = (onClose = vi.fn()) =>
  render(
    <NotificationProvider>
      <MembersDialog open team={team} onClose={onClose} />
    </NotificationProvider>,
  );

const pickUser = async (label: RegExp) => {
  await userEvent.click(screen.getByRole('combobox', { name: 'User' }));
  await userEvent.click(await screen.findByRole('option', { name: label }));
};

describe('MembersDialog', () => {
  beforeEach(() => {
    teamApi.listMembers.mockResolvedValue(members);
    teamApi.addMember.mockResolvedValue(undefined);
    teamApi.removeMember.mockResolvedValue(undefined);
    userApi.list.mockResolvedValue(users);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('lists members and marks SSO group rows', async () => {
    renderDialog();

    expect(screen.getByRole('dialog', { name: /Payments/ })).toBeInTheDocument();
    const alice = (await screen.findByText('Alice A')).closest('li')!;
    expect(within(alice).getByText('alice')).toBeInTheDocument();
    expect(within(alice).queryByText('SSO group')).not.toBeInTheDocument();
    const bob = screen.getByText('Bob B').closest('li')!;
    expect(within(bob).getByText('SSO group')).toBeInTheDocument();
    expect(teamApi.listMembers).toHaveBeenCalledWith('t1');
  });

  it('shows an empty list', async () => {
    teamApi.listMembers.mockResolvedValue([]);
    renderDialog();

    expect(await screen.findByText('No members yet')).toBeInTheDocument();
  });

  it('shows a load error', async () => {
    teamApi.listMembers.mockRejectedValue(httpError(500, 'boom'));
    renderDialog();

    expect(await screen.findByText(/Failed to load the members/)).toBeInTheDocument();
    expect(screen.queryByText('No members yet')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'User' })).not.toBeInTheDocument();
  });

  it('reports a failed reload apart from the add', async () => {
    renderDialog();
    await screen.findByText('Alice A');
    teamApi.listMembers.mockRejectedValue(httpError(500, 'boom'));
    await pickUser(/Carol C/);
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(await screen.findByText(/Failed to load the members/)).toBeInTheDocument();
    expect(screen.queryByText(/Failed to add the member/)).not.toBeInTheDocument();
  });

  it('offers only users that are not members', async () => {
    renderDialog();
    await screen.findByText('Alice A');
    await userEvent.click(screen.getByRole('combobox', { name: 'User' }));

    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['Carol C (carol)']);
  });

  it('adds a member and reloads the list', async () => {
    renderDialog();
    await screen.findByText('Alice A');
    await pickUser(/Carol C/);
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => expect(teamApi.addMember).toHaveBeenCalledWith('t1', 'u3'));
    await waitFor(() => expect(teamApi.listMembers).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('Member added')).toBeInTheDocument();
  });

  it('disables Add without a user', async () => {
    renderDialog();
    await screen.findByText('Alice A');

    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
  });

  it('shows the error when the identity provider manages the membership', async () => {
    teamApi.addMember.mockRejectedValue(httpError(409, 'Team membership is managed by the identity provider'));
    renderDialog();
    await screen.findByText('Alice A');
    await pickUser(/Carol C/);
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(await screen.findByText(/Team membership is managed by the identity provider/)).toBeInTheDocument();
  });

  it('removes a member and reloads the list', async () => {
    renderDialog();
    await screen.findByText('Alice A');
    teamApi.listMembers.mockResolvedValue([members[1]]);
    await userEvent.click(screen.getByRole('button', { name: 'Remove alice' }));

    await waitFor(() => expect(teamApi.removeMember).toHaveBeenCalledWith('t1', 'u1'));
    await waitFor(() => expect(screen.queryByText('Alice A')).not.toBeInTheDocument());
  });

  it('shows a remove error', async () => {
    teamApi.removeMember.mockRejectedValue(httpError(404, 'Team not found'));
    renderDialog();
    await screen.findByText('Alice A');
    await userEvent.click(screen.getByRole('button', { name: 'Remove alice' }));

    expect(await screen.findByText(/Team not found/)).toBeInTheDocument();
  });

  it('calls onClose from the Close button', async () => {
    const onClose = vi.fn();
    renderDialog(onClose);
    await screen.findByText('Alice A');
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(onClose).toHaveBeenCalled();
  });

  it('blocks Close while a change runs', async () => {
    let resolve!: () => void;
    teamApi.addMember.mockReturnValue(new Promise<void>((r) => { resolve = r; }));
    const onClose = vi.fn();
    renderDialog(onClose);
    await screen.findByText('Alice A');
    await pickUser(/Carol C/);
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));

    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    resolve();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toBeEnabled());
  });
});
