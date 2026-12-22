import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import AdminUsers from '../index';

vi.mock('../../../../api/client', () => ({
  userService: {
    list: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    resetPassword: vi.fn(),
    disable: vi.fn(),
    enable: vi.fn(),
    changeRole: vi.fn(),
  },
  apiKeyService: {
    list: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('../../../../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

import { userService, apiKeyService } from '../../../../api/client';
import { useAuth } from '../../../../context/AuthContext';

const adminUser = {
  id: '1',
  username: 'admin',
  role: 'admin',
  display_name: 'Admin User',
  auth_provider: 'local',
  disabled: false,
  service_account: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

const mockUsers = [
  adminUser,
  {
    id: '2',
    username: 'alice',
    role: 'devops',
    display_name: 'Alice',
    auth_provider: 'local',
    disabled: false,
    service_account: false,
    created_at: '2026-02-01T00:00:00Z',
    updated_at: '2026-02-01T00:00:00Z',
  },
  {
    id: '3',
    username: 'oidc-bob',
    role: 'user',
    display_name: 'Bob (OIDC)',
    auth_provider: 'oidc',
    disabled: false,
    service_account: false,
    created_at: '2026-03-01T00:00:00Z',
    updated_at: '2026-03-01T00:00:00Z',
  },
];

describe('AdminUsers Page', () => {
  beforeEach(() => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: adminUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('shows a loading spinner initially', () => {
    (userService.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter>
        <AdminUsers />
      </MemoryRouter>
    );
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('shows the page header with the title, the purpose and the New local user button', async () => {
    (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
    render(
      <MemoryRouter>
        <AdminUsers />
      </MemoryRouter>
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Users' })).toBeInTheDocument();
    expect(screen.getByText(/their role follows the role claim of the identity provider/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New local user' })).toBeInTheDocument();
    expect(screen.queryByText('User Management')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /add user/i })).not.toBeInTheDocument();
  });

  it('displays the user list on success', async () => {
    (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
    render(
      <MemoryRouter>
        <AdminUsers />
      </MemoryRouter>
    );
    await waitFor(() => {
      // username column cells
      expect(screen.getAllByText('admin').length).toBeGreaterThan(0);
      expect(screen.getByText('alice')).toBeInTheDocument();
      // role chips
      expect(within(screen.getByText('alice').closest('tr') as HTMLElement).getByText('Devops')).toBeInTheDocument();
    });
  });

  it('shows an error alert when user fetch fails', async () => {
    (userService.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network error'));
    render(
      <MemoryRouter>
        <AdminUsers />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText(/failed to load users/i)).toBeInTheDocument();
    });
  });

  it('shows empty state when no users exist', async () => {
    (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    render(
      <MemoryRouter>
        <AdminUsers />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText(/no users found/i)).toBeInTheDocument();
    });
  });

  it('shows access denied for non-admin users', async () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: { id: '3', username: 'bob', role: 'user', display_name: 'Bob', created_at: '', updated_at: '' },
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });
    (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    render(
      <MemoryRouter>
        <AdminUsers />
      </MemoryRouter>
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(/you do not have permission/i)).toBeInTheDocument();
  });

  it('shows only API keys on the own row', async () => {
    (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
    render(
      <MemoryRouter>
        <AdminUsers />
      </MemoryRouter>
    );
    const adminRow = (await screen.findAllByText('admin')).map((el) => el.closest('tr')).find(Boolean) as HTMLElement;
    expect(within(adminRow).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['API keys admin']);
  });

  it('shows the row actions of a local user in order', async () => {
    (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
    render(
      <MemoryRouter>
        <AdminUsers />
      </MemoryRouter>
    );
    const aliceRow = (await screen.findByText('alice')).closest('tr') as HTMLElement;
    expect(within(aliceRow).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Change role alice', 'Reset password alice', 'API keys alice', 'Disable alice', 'Delete alice',
    ]);
  });

  it('shows Role from SSO in place of the role actions of an SSO user', async () => {
    (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
    render(
      <MemoryRouter>
        <AdminUsers />
      </MemoryRouter>
    );
    const bobRow = (await screen.findByText('oidc-bob')).closest('tr') as HTMLElement;
    expect(within(bobRow).getByText('Role from SSO')).toBeInTheDocument();
    expect(within(bobRow).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'API keys oidc-bob', 'Disable oidc-bob', 'Delete oidc-bob',
    ]);
    expect(screen.queryByRole('columnheader', { name: 'API keys' })).not.toBeInTheDocument();
  });

  it('displays role chips with correct labels', async () => {
    (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
    render(
      <MemoryRouter>
        <AdminUsers />
      </MemoryRouter>
    );
    await waitFor(() => {
      // role chips are rendered as text within the table
      const roleOf = (username: string) => within(screen.getByText(username).closest('tr') as HTMLElement);
      expect(roleOf('admin').getByText('Admin')).toBeInTheDocument();
      expect(roleOf('alice').getByText('Devops')).toBeInTheDocument();
      expect(roleOf('oidc-bob').getByText('User')).toBeInTheDocument();
    });
  });

  describe('Password Reset', () => {
    it('shows reset password button for local users only', async () => {
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
      render(
        <MemoryRouter>
          <AdminUsers />
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('alice')).toBeInTheDocument();
      });
      expect(screen.queryByRole('button', { name: 'Reset password admin' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Reset password alice' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Reset password oidc-bob' })).not.toBeInTheDocument();
    });

    it('opens password reset dialog when button is clicked', async () => {
      const user = userEvent.setup();
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
      render(
        <MemoryRouter>
          <AdminUsers />
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('alice')).toBeInTheDocument();
      });
      await user.click(screen.getByRole('button', { name: 'Reset password alice' }));
      expect(screen.getByRole('heading', { name: 'Reset Password' })).toBeInTheDocument();
      expect(screen.getByText(/set a new password for/i)).toBeInTheDocument();
    });

    it('disables submit when password is too short', async () => {
      const user = userEvent.setup();
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
      render(
        <MemoryRouter>
          <AdminUsers />
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('alice')).toBeInTheDocument();
      });
      await user.click(screen.getByRole('button', { name: 'Reset password alice' }));
      const submitBtn = screen.getByRole('button', { name: /reset password$/i });
      expect(submitBtn).toBeDisabled();
      await user.type(screen.getByLabelText(/new password/i), 'short');
      expect(submitBtn).toBeDisabled();
    });

    it('enables submit when password meets minimum length', async () => {
      const user = userEvent.setup();
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
      render(
        <MemoryRouter>
          <AdminUsers />
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('alice')).toBeInTheDocument();
      });
      await user.click(screen.getByRole('button', { name: 'Reset password alice' }));
      await user.type(screen.getByLabelText(/new password/i), 'longenough');
      expect(screen.getByRole('button', { name: /reset password$/i })).toBeEnabled();
    });

    it('calls resetPassword API and closes dialog on success', async () => {
      const user = userEvent.setup();
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
      (userService.resetPassword as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
      render(
        <MemoryRouter>
          <AdminUsers />
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('alice')).toBeInTheDocument();
      });
      await user.click(screen.getByRole('button', { name: 'Reset password alice' }));
      await user.type(screen.getByLabelText(/new password/i), 'newsecurepass');
      await user.click(screen.getByRole('button', { name: /reset password$/i }));
      await waitFor(() => {
        expect(userService.resetPassword).toHaveBeenCalledWith('2', 'newsecurepass');
      });
      await waitFor(() => {
        expect(screen.queryByText('Reset Password')).not.toBeInTheDocument();
      });
    });

    it('shows error when API call fails', async () => {
      const user = userEvent.setup();
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
      (userService.resetPassword as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('fail'));
      render(
        <MemoryRouter>
          <AdminUsers />
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('alice')).toBeInTheDocument();
      });
      await user.click(screen.getByRole('button', { name: 'Reset password alice' }));
      await user.type(screen.getByLabelText(/new password/i), 'newsecurepass');
      await user.click(screen.getByRole('button', { name: /reset password$/i }));
      await waitFor(() => {
        expect(screen.getByText(/failed to reset password/i)).toBeInTheDocument();
      });
    });

    it('closes dialog when cancel is clicked', async () => {
      const user = userEvent.setup();
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
      render(
        <MemoryRouter>
          <AdminUsers />
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(screen.getByText('alice')).toBeInTheDocument();
      });
      await user.click(screen.getByRole('button', { name: 'Reset password alice' }));
      expect(screen.getByRole('heading', { name: 'Reset Password' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /cancel/i }));
      await waitFor(() => {
        expect(screen.queryByRole('heading', { name: 'Reset Password' })).not.toBeInTheDocument();
      });
    });
  });

  describe('account status and sign-in method', () => {
    const renderPage = () =>
      render(
        <MemoryRouter>
          <AdminUsers />
        </MemoryRouter>
      );

    it('shows the sign-in method and the status of each user', async () => {
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue([
        mockUsers[0],
        mockUsers[1],
        { ...mockUsers[2], disabled: true },
      ]);
      renderPage();

      const aliceRow = (await screen.findByText('alice')).closest('tr') as HTMLElement;
      expect(within(aliceRow).getByText('Local')).toBeInTheDocument();
      expect(within(aliceRow).getByText('Active')).toBeInTheDocument();
      const bobRow = screen.getByText('oidc-bob').closest('tr') as HTMLElement;
      expect(within(bobRow).getByText('SSO')).toBeInTheDocument();
      expect(within(bobRow).getByText('Disabled')).toBeInTheDocument();
    });

    it('disables a user after confirmation', async () => {
      const user = userEvent.setup();
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
      (userService.disable as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Disable alice' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(/cannot sign in/)).toBeInTheDocument();
      expect(within(dialog).getByText(/The user keeps all stacks and data\./)).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Disable' }));

      await waitFor(() => {
        expect(userService.disable).toHaveBeenCalledWith('2');
      });
      const aliceRow = screen.getByText('alice').closest('tr') as HTMLElement;
      expect(await within(aliceRow).findByText('Disabled')).toBeInTheDocument();
      expect(await within(aliceRow).findByRole('button', { name: 'Enable alice' })).toBeInTheDocument();
    });

    it('enables a disabled user without a dialog', async () => {
      const user = userEvent.setup();
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue([mockUsers[0], { ...mockUsers[1], disabled: true }]);
      (userService.enable as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Enable alice' }));
      await waitFor(() => {
        expect(userService.enable).toHaveBeenCalledWith('2');
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      const aliceRow = screen.getByText('alice').closest('tr') as HTMLElement;
      expect(await within(aliceRow).findByText('Active')).toBeInTheDocument();
    });

    it('shows an error when the status change fails', async () => {
      const user = userEvent.setup();
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue([mockUsers[0], { ...mockUsers[1], disabled: true }]);
      (userService.enable as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));
      renderPage();

      await user.click(await screen.findByRole('button', { name: 'Enable alice' }));
      expect(await screen.findByText('Failed to enable user alice')).toBeInTheDocument();
    });

    it('keeps the focus on Enable while the change runs', async () => {
      const user = userEvent.setup();
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue([mockUsers[0], { ...mockUsers[1], disabled: true }]);
      (userService.enable as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
      renderPage();

      const enable = await screen.findByRole('button', { name: 'Enable alice' });
      await user.click(enable);
      expect(enable).toHaveAttribute('aria-disabled', 'true');
      expect(enable).toHaveFocus();
      await user.click(enable);
      expect(userService.enable).toHaveBeenCalledTimes(1);
    });
  });

  it('shows the server message when a delete is refused', async () => {
    const user = userEvent.setup();
    (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
    (userService.delete as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 409, data: { error: 'The last enabled admin cannot be demoted, disabled or deleted' } },
    });
    render(
      <MemoryRouter>
        <AdminUsers />
      </MemoryRouter>
    );
    await user.click(await screen.findByRole('button', { name: 'Delete alice' }));
    await user.click(screen.getByRole('button', { name: /^delete$/i }));
    expect(await screen.findByText('The last enabled admin cannot be demoted, disabled or deleted')).toBeInTheDocument();
  });

  describe('Role change', () => {
    /** Table row of a user (the dialog also shows the username). */
    const rowOf = (username: string): HTMLElement =>
      screen.getAllByText(username).map((el) => el.closest('tr')).find(Boolean) as HTMLElement;

    const renderPage = async () => {
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
      render(
        <MemoryRouter>
          <AdminUsers />
        </MemoryRouter>
      );
      await screen.findByText('alice');
    };

    it('shows Change role for local users other than the own account', async () => {
      await renderPage();
      expect(screen.getByRole('button', { name: 'Change role alice' })).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Change role admin' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Change role oidc-bob' })).not.toBeInTheDocument();
    });

    it('shows the role of an SSO user read-only with a hint', async () => {
      await renderPage();
      const row = rowOf('oidc-bob');
      expect(within(row).getByText('User')).toBeInTheDocument();
      expect(within(row).getByText('Role from SSO')).toBeInTheDocument();
      const aliceRow = rowOf('alice');
      expect(within(aliceRow).queryByText('Role from SSO')).not.toBeInTheDocument();
    });

    it('changes the role after confirmation and updates the row', async () => {
      const user = userEvent.setup();
      (userService.changeRole as ReturnType<typeof vi.fn>).mockResolvedValue({
        id: '2', old_role: 'devops', new_role: 'admin', changed: true, message: 'Role changed',
      });
      await renderPage();

      await user.click(screen.getByRole('button', { name: 'Change role alice' }));
      expect(screen.getByRole('heading', { name: 'Edit Role' })).toBeInTheDocument();
      const submit = screen.getByRole('button', { name: 'Change Role' });
      expect(submit).toBeDisabled(); // unchanged role

      await user.click(screen.getByRole('combobox', { name: /role/i }));
      expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['User', 'Devops', 'Admin']);
      await user.click(screen.getByRole('option', { name: 'Admin' }));
      expect(screen.getByRole('alert')).toHaveTextContent('The role changes from Devops to Admin.');
      expect(screen.getByText(/must sign in again/i)).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Change Role' }));

      await waitFor(() => {
        expect(userService.changeRole).toHaveBeenCalledWith('2', 'admin');
      });
      await waitFor(() => {
        expect(screen.queryByRole('heading', { name: 'Edit Role' })).not.toBeInTheDocument();
      });
      const aliceRow = rowOf('alice');
      expect(within(aliceRow).getByText('Admin')).toBeInTheDocument();
    });

    it('shows the server message when the change is refused', async () => {
      const user = userEvent.setup();
      (userService.changeRole as ReturnType<typeof vi.fn>).mockRejectedValue({
        response: { status: 409, data: { error: 'Cannot remove the admin role from the last enabled admin' } },
      });
      await renderPage();

      await user.click(screen.getByRole('button', { name: 'Change role alice' }));
      await user.click(screen.getByRole('combobox', { name: /role/i }));
      await user.click(screen.getByRole('option', { name: 'User' }));
      await user.click(screen.getByRole('button', { name: 'Change Role' }));

      expect(await screen.findByText('Cannot remove the admin role from the last enabled admin')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Edit Role' })).toBeInTheDocument();
      const aliceRow = rowOf('alice');
      expect(within(aliceRow).getByText('Devops')).toBeInTheDocument();
    });
  });

  describe('Create and delete', () => {
    const renderPage = async () => {
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockUsers);
      render(
        <MemoryRouter>
          <AdminUsers />
        </MemoryRouter>
      );
      await screen.findByText('alice');
    };

    it('opens the New local user dialog', async () => {
      const user = userEvent.setup();
      await renderPage();
      await user.click(screen.getByRole('button', { name: 'New local user' }));
      const dialog = await screen.findByRole('dialog', { name: 'New local user' });
      expect(within(dialog).getByRole('textbox', { name: /username/i })).toBeInTheDocument();
    });

    it('shows the roles as words in the New local user dialog', async () => {
      const user = userEvent.setup();
      await renderPage();
      await user.click(screen.getByRole('button', { name: 'New local user' }));
      const dialog = await screen.findByRole('dialog', { name: 'New local user' });
      await user.click(within(dialog).getByRole('combobox', { name: /role/i }));
      expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['User', 'Devops', 'Admin']);
    });

    it('names the key dialog Generate API key, like its button', async () => {
      const user = userEvent.setup();
      (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      await renderPage();
      await user.click(screen.getByRole('button', { name: 'API keys alice' }));
      await user.click(await screen.findByRole('button', { name: 'Generate API key' }));
      expect(await screen.findByRole('dialog', { name: 'Generate API key' })).toBeInTheDocument();
    });

    it('creates a user through the dialog', async () => {
      const user = userEvent.setup();
      (userService.create as ReturnType<typeof vi.fn>).mockResolvedValue({ id: '4', username: 'newuser', role: 'user' });
      await renderPage();
      await user.click(screen.getByRole('button', { name: 'New local user' }));
      const dialog = await screen.findByRole('dialog', { name: 'New local user' });
      await user.type(within(dialog).getByRole('textbox', { name: /username/i }), 'newuser');
      await user.type(within(dialog).getByLabelText(/password/i), 'secretpass');
      await user.click(within(dialog).getByRole('button', { name: /create/i }));
      await waitFor(() => {
        expect(userService.create).toHaveBeenCalledWith(
          expect.objectContaining({ username: 'newuser', password: 'secretpass' })
        );
      });
    });

    it('shows an error when the create fails', async () => {
      const user = userEvent.setup();
      (userService.create as ReturnType<typeof vi.fn>).mockRejectedValue({
        response: { data: { error: 'Username already exists' } },
      });
      await renderPage();
      await user.click(screen.getByRole('button', { name: 'New local user' }));
      const dialog = await screen.findByRole('dialog', { name: 'New local user' });
      await user.type(within(dialog).getByRole('textbox', { name: /username/i }), 'duplicate');
      await user.type(within(dialog).getByLabelText(/password/i), 'pass');
      await user.click(within(dialog).getByRole('button', { name: /create/i }));
      expect(await screen.findByText('Failed to create user')).toBeInTheDocument();
    });

    it('asks for confirmation before a delete', async () => {
      const user = userEvent.setup();
      await renderPage();
      await user.click(screen.getByRole('button', { name: 'Delete alice' }));
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
    });

    it('loads the API keys when a row opens', async () => {
      const user = userEvent.setup();
      (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
      await renderPage();
      await user.click(screen.getByRole('button', { name: 'API keys alice' }));
      await waitFor(() => expect(apiKeyService.list).toHaveBeenCalledWith('2'));
    });

    it('opens and closes the API keys row', async () => {
      const user = userEvent.setup();
      (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([{
        id: 'k1', user_id: '2', name: 'ci-key', prefix: 'sk_ab12', created_at: '2026-05-01T00:00:00Z',
      }]);
      await renderPage();
      const toggle = screen.getByRole('button', { name: 'API keys alice' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await user.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(toggle).toHaveAccessibleName('Hide keys alice');
      const detail = document.getElementById(toggle.getAttribute('aria-controls') as string) as HTMLElement;
      expect(detail).toBeInTheDocument();
      expect(await within(detail).findByRole('heading', { level: 2, name: 'API keys (1)' })).toBeInTheDocument();
      for (const name of ['Key', 'Prefix', 'Created', 'Last used', 'Expires']) {
        expect(within(detail).getByRole('columnheader', { name })).toBeInTheDocument();
      }
      expect(within(detail).getByRole('button', { name: 'Revoke ci-key' })).toBeInTheDocument();
      expect(within(detail).getByRole('button', { name: 'Generate API key' })).toBeInTheDocument();
      await user.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(document.getElementById('user-keys-2')).not.toBeInTheDocument();
    });
  });

  describe('Table and filters', () => {
    const makeUser = (i: number) => ({
      id: `u${i}`,
      username: `user${String(i).padStart(2, '0')}`,
      role: 'user',
      display_name: '',
      auth_provider: 'local',
      disabled: false,
      service_account: false,
      created_at: '2026-04-01T00:00:00Z',
      updated_at: '2026-04-01T00:00:00Z',
    });

    const renderWith = async (list: unknown[]) => {
      (userService.list as ReturnType<typeof vi.fn>).mockResolvedValue(list);
      render(
        <MemoryRouter>
          <AdminUsers />
        </MemoryRouter>
      );
      await screen.findByRole('heading', { level: 1 });
      await waitFor(() => expect(screen.queryByRole('progressbar')).not.toBeInTheDocument());
    };

    const usernamesShown = () =>
      screen.queryAllByTestId('user-username').map((el) => el.textContent);

    it('shows the design A columns', async () => {
      await renderWith(mockUsers);
      for (const name of ['User', 'Role', 'Sign-in', 'Status', 'Created', 'Actions']) {
        expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
      }
      expect(screen.queryByRole('columnheader', { name: 'Username' })).not.toBeInTheDocument();
      expect(screen.queryByRole('columnheader', { name: 'Display Name' })).not.toBeInTheDocument();
      expect(screen.queryByRole('columnheader', { name: 'Created At' })).not.toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Users' })).toBeInTheDocument();
    });

    it('shows the username and the display name in the User cell', async () => {
      await renderWith([
        ...mockUsers,
        { ...makeUser(90), username: 'ci-bot', display_name: 'CI bot', service_account: true },
        { ...makeUser(91), username: 'deploy-bot', display_name: '', service_account: true },
      ]);
      const aliceCell = screen.getByText('alice').closest('td') as HTMLElement;
      expect(within(aliceCell).getByText('Alice')).toBeInTheDocument();
      const botCell = screen.getByText('ci-bot').closest('td') as HTMLElement;
      expect(within(botCell).getByText('CI bot, service account')).toBeInTheDocument();
      const deployCell = screen.getByText('deploy-bot').closest('td') as HTMLElement;
      expect(within(deployCell).getByText('Service account')).toBeInTheDocument();
    });

    it('shows the sign-in method as SSO or Local', async () => {
      await renderWith(mockUsers);
      const bobRow = screen.getByText('oidc-bob').closest('tr') as HTMLElement;
      expect(within(bobRow).getByText('SSO')).toBeInTheDocument();
      const aliceRow = screen.getByText('alice').closest('tr') as HTMLElement;
      expect(within(aliceRow).getByText('Local')).toBeInTheDocument();
    });

    it('filters on the username or the display name, without case', async () => {
      const user = userEvent.setup();
      await renderWith(mockUsers);
      const search = screen.getByRole('textbox', { name: 'Search username or name' });
      await user.type(search, 'ALI');
      expect(usernamesShown()).toEqual(['alice']);
      await user.clear(search);
      await user.type(search, 'bob (oidc');
      expect(usernamesShown()).toEqual(['oidc-bob']);
    });

    it('filters on the role, with All pressed by default', async () => {
      const user = userEvent.setup();
      await renderWith(mockUsers);
      const group = screen.getByRole('group', { name: 'Role' });
      expect(within(group).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
      await user.click(within(group).getByRole('button', { name: 'Devops' }));
      expect(within(group).getByRole('button', { name: 'Devops' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(group).getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'false');
      expect(usernamesShown()).toEqual(['alice']);
      await user.click(within(group).getByRole('button', { name: 'All' }));
      expect(usernamesShown()).toHaveLength(3);
    });

    it('filters on the status, none pressed by default, and a second click clears it', async () => {
      const user = userEvent.setup();
      await renderWith([...mockUsers, { ...makeUser(5), username: 'zed', disabled: true }]);
      const group = screen.getByRole('group', { name: 'Status' });
      const active = within(group).getByRole('button', { name: 'Active' });
      const disabled = within(group).getByRole('button', { name: 'Disabled' });
      expect(active).toHaveAttribute('aria-pressed', 'false');
      expect(disabled).toHaveAttribute('aria-pressed', 'false');
      expect(usernamesShown()).toHaveLength(4);
      await user.click(disabled);
      expect(disabled).toHaveAttribute('aria-pressed', 'true');
      expect(usernamesShown()).toEqual(['zed']);
      await user.click(active);
      expect(usernamesShown()).toEqual(['admin', 'alice', 'oidc-bob']);
      await user.click(active);
      expect(active).toHaveAttribute('aria-pressed', 'false');
      expect(usernamesShown()).toHaveLength(4);
    });

    it('says when no user matches the filters', async () => {
      const user = userEvent.setup();
      await renderWith(mockUsers);
      await user.type(screen.getByRole('textbox', { name: 'Search username or name' }), 'nobody');
      expect(screen.getByText('No users match the filters.')).toBeInTheDocument();
      expect(screen.queryByText('No users found.')).not.toBeInTheDocument();
    });

    it('says when there are no users at all', async () => {
      await renderWith([]);
      expect(screen.getByText('No users found.')).toBeInTheDocument();
      expect(screen.queryByText(/ to .* of /)).not.toBeInTheDocument();
    });

    it('goes back a page when a delete empties the last page', async () => {
      const user = userEvent.setup();
      const many = Array.from({ length: 26 }, (_, i) => makeUser(i + 1));
      (userService.list as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce(many)
        .mockResolvedValue(many.slice(0, 25));
      (userService.delete as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
      render(
        <MemoryRouter>
          <AdminUsers />
        </MemoryRouter>
      );
      await user.click(await screen.findByRole('button', { name: 'Next' }));
      expect(usernamesShown()).toEqual(['user26']);
      await user.click(screen.getByRole('button', { name: 'Delete user26' }));
      await user.click(screen.getByRole('button', { name: /^delete$/i }));
      expect(await screen.findByText('1 to 25 of 25')).toBeInTheDocument();
      expect(usernamesShown()).toHaveLength(25);
    });

    it('sorts by username and shows 25 rows per page', async () => {
      const user = userEvent.setup();
      const many = Array.from({ length: 30 }, (_, i) => makeUser(30 - i));
      await renderWith(many);
      expect(screen.getByText('1 to 25 of 30')).toBeInTheDocument();
      const first = usernamesShown();
      expect(first).toHaveLength(25);
      expect(first[0]).toBe('user01');
      expect(first[24]).toBe('user25');
      await user.click(screen.getByRole('button', { name: 'Next' }));
      expect(screen.getByText('26 to 30 of 30')).toBeInTheDocument();
      expect(usernamesShown()).toEqual(['user26', 'user27', 'user28', 'user29', 'user30']);
      await user.type(screen.getByRole('textbox', { name: 'Search username or name' }), 'user');
      expect(screen.getByText('1 to 25 of 30')).toBeInTheDocument();
    });

    it('moves the filters to a dialog on a phone', async () => {
      const original = window.matchMedia;
      window.matchMedia = ((query: string) => ({
        matches: query.includes('max-width'),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })) as unknown as typeof window.matchMedia;
      try {
        const user = userEvent.setup();
        await renderWith(mockUsers);
        expect(screen.queryByRole('group', { name: 'Role' })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Filters' }));
        const dialog = screen.getByRole('dialog', { name: 'Filters' });
        expect(within(dialog).getByRole('group', { name: 'Status' })).toBeInTheDocument();
        await user.click(within(within(dialog).getByRole('group', { name: 'Role' })).getByRole('button', { name: 'Admin' }));
        await user.click(within(dialog).getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Filters' })).not.toBeInTheDocument());
        expect(screen.getByRole('button', { name: 'Filters (1)' })).toHaveAttribute('aria-haspopup', 'dialog');
        expect(usernamesShown()).toEqual(['admin']);
      } finally {
        act(() => { window.matchMedia = original; });
      }
    });
  });
});
