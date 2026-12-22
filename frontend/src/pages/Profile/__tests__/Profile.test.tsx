import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Profile from '../index';

vi.mock('../../../api/client', () => ({
  apiKeyService: {
    list: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
  },
  notificationService: {
    getPreferences: vi.fn(),
    updatePreferences: vi.fn(),
  },
  teamService: {
    list: vi.fn(),
    listMine: vi.fn(),
  },
}));

vi.mock('../../../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../../../context/NotificationContext', () => ({
  useNotification: vi.fn().mockReturnValue({
    showSuccess: vi.fn(),
    showError: vi.fn(),
    showWarning: vi.fn(),
    showInfo: vi.fn(),
  }),
}));

import { apiKeyService, notificationService, teamService } from '../../../api/client';
import { useAuth } from '../../../context/AuthContext';
import { useNotification } from '../../../context/NotificationContext';

const currentUser = {
  id: 'u1',
  username: 'alice',
  role: 'devops',
  display_name: 'Alice Smith',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

const mockApiKeys = [
  {
    id: 'k1',
    user_id: 'u1',
    name: 'CI Key',
    prefix: 'a1b2c3d4',
    created_at: '2026-03-01T00:00:00Z',
    last_used_at: '2026-03-10T00:00:00Z',
    expires_at: undefined,
  },
  {
    id: 'k2',
    user_id: 'u1',
    name: 'Deploy Key',
    prefix: 'e5f6g7h8',
    created_at: '2026-03-05T00:00:00Z',
  },
];

describe('Profile Page', () => {
  beforeEach(() => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: currentUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });
    (notificationService.getPreferences as ReturnType<typeof vi.fn>).mockResolvedValue([
      { event_type: 'deployment.success', enabled: true },
      { event_type: 'deployment.error', enabled: true },
      { event_type: 'deployment.stopped', enabled: true },
      { event_type: 'instance.deleted', enabled: true },
    ]);
    (notificationService.updatePreferences as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);
    (teamService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (teamService.listMine as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('shows a loading spinner initially', () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );
    expect(screen.getAllByRole('progressbar').length).toBeGreaterThanOrEqual(1);
  });

  it('displays page heading and account details', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Profile' })).toBeInTheDocument();
      expect(screen.getByText('alice')).toBeInTheDocument();
      expect(screen.getByText('Alice Smith')).toBeInTheDocument();
    });
  });

  it('displays API keys when loaded', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockApiKeys);
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText('CI Key')).toBeInTheDocument();
      expect(screen.getByText('Deploy Key')).toBeInTheDocument();
      expect(screen.getByText('a1b2c3d4...')).toBeInTheDocument();
    });
  });

  it('shows empty state when no API keys exist', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByText(/no api keys yet/i)).toBeInTheDocument();
    });
  });

  it('shows error alert when API key fetch fails', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Network error'));
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText(/failed to load api keys/i)).toBeInTheDocument();
    });
  });

  it('renders Generate API Key button', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /generate api key/i })).toBeInTheDocument();
    });
  });

  it('opens generate dialog, submits, and calls apiKeyService.create', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (apiKeyService.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'k-new',
      name: 'Test Key',
      prefix: 'sk_test11',
      raw_key: 'sk_test11abcdef',
      created_at: '2026-03-18T00:00:00Z',
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /generate api key/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /generate api key/i }));
    expect(screen.getByRole('heading', { name: /generate api key/i })).toBeInTheDocument();

    await user.type(screen.getByLabelText(/key name/i), 'Test Key');
    await user.click(screen.getByRole('button', { name: /^generate$/i }));

    await waitFor(() => {
      expect(apiKeyService.create).toHaveBeenCalledWith('u1', { name: 'Test Key', expires_in_days: 90 });
    });
  });

  it('shows raw key modal with the generated key after successful creation', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (apiKeyService.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'k-new',
      name: 'Test Key',
      prefix: 'sk_test11',
      raw_key: 'sk_test11abcdef',
      created_at: '2026-03-18T00:00:00Z',
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /generate api key/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /generate api key/i }));
    await user.type(screen.getByLabelText(/key name/i), 'Test Key');
    await user.click(screen.getByRole('button', { name: /^generate$/i }));

    await waitFor(() => {
      expect(screen.getByText('API Key Generated')).toBeInTheDocument();
      expect(screen.getByText('sk_test11abcdef')).toBeInTheDocument();
    });
  });

  it('shows revoke confirmation dialog and calls apiKeyService.delete on confirm', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockApiKeys);
    (apiKeyService.delete as ReturnType<typeof vi.fn>).mockResolvedValue(undefined);

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('CI Key')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /^revoke ci key$/i }));
    expect(screen.getByText('Revoke API Key')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^revoke$/i }));

    await waitFor(() => {
      expect(apiKeyService.delete).toHaveBeenCalledWith('u1', 'k1');
    });
  });

  it('shows validation error when submitting empty key name', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /generate api key/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /generate api key/i }));
    // Submit without filling name
    await user.click(screen.getByRole('button', { name: /^generate$/i }));

    await waitFor(() => {
      expect(screen.getByText('Key name is required')).toBeInTheDocument();
    });
  });

  it('shows error when generate key API fails', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (apiKeyService.create as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Server error'));

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /generate api key/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /generate api key/i }));
    await user.type(screen.getByLabelText(/key name/i), 'Failing Key');
    await user.click(screen.getByRole('button', { name: /^generate$/i }));

    await waitFor(() => {
      expect(screen.getByText('Failed to generate API key')).toBeInTheDocument();
    });
  });

  it('shows error when revoking a key fails', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockApiKeys);
    (apiKeyService.delete as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Server error'));

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('CI Key')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /^revoke ci key$/i }));
    await user.click(screen.getByRole('button', { name: /^revoke$/i }));

    await waitFor(() => {
      expect(screen.getByText('Failed to revoke API key')).toBeInTheDocument();
    });
  });

  it('renders copy button in raw key modal', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (apiKeyService.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'k-copy',
      name: 'Copy Key',
      prefix: 'sk_copy11',
      raw_key: 'sk_copy11xyz',
      created_at: '2026-03-18T00:00:00Z',
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /generate api key/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /generate api key/i }));
    await user.type(screen.getByLabelText(/key name/i), 'Copy Key');
    await user.click(screen.getByRole('button', { name: /^generate$/i }));

    await waitFor(() => {
      expect(screen.getByText('sk_copy11xyz')).toBeInTheDocument();
    });

    // Copy button is rendered in the raw key modal
    expect(screen.getByRole('button', { name: /copy api key/i })).toBeInTheDocument();

    // Close modal via Done button
    await user.click(screen.getByRole('button', { name: /done/i }));

    await waitFor(() => {
      expect(screen.queryByText('sk_copy11xyz')).not.toBeInTheDocument();
    });
  });

  it('shows OIDC auth chip when authProvider is set', async () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: currentUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
      authProvider: 'azure-ad',
      oidcConfig: { provider_name: 'Azure AD' },
      authEmail: 'alice@example.com',
    });
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/SSO via Azure AD/)).toBeInTheDocument();
      expect(screen.getByText('alice@example.com')).toBeInTheDocument();
    });
  });

  it.each([
    ['local', 'local'],
    ['missing', null],
  ])('shows the Local account chip when authProvider is %s', async (_label, authProvider) => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: currentUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
      authProvider,
      oidcConfig: { enabled: true, provider_name: 'Example IdP', local_auth_enabled: true },
      authEmail: null,
    });
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Local account')).toBeInTheDocument();
    });
    expect(screen.queryByText(/SSO via/)).not.toBeInTheDocument();
  });

  it('shows the SSO chip with the provider name when authProvider is oidc', async () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: currentUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
      authProvider: 'oidc',
      oidcConfig: { enabled: true, provider_name: 'Example IdP', local_auth_enabled: true },
      authEmail: 'alice@example.com',
    });
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);

    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('SSO via Example IdP')).toBeInTheDocument();
    });
    expect(screen.queryByText('Local account')).not.toBeInTheDocument();
  });

  it('lists every event type a user or follower can get, with stored values', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (notificationService.getPreferences as ReturnType<typeof vi.fn>).mockResolvedValue([
      { event_type: 'stack.expiring', enabled: false },
    ]);
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    const expiring = await screen.findByRole('switch', { name: 'Notify me: Stack expiring soon' });
    expect(expiring).not.toBeChecked();
    for (const label of [
      'Deployment timed out',
      'Deployment partly failed',
      'Deployment warning (post-deploy step failed)',
      'Stack deleted',
      'Stack stopped by a cleanup policy',
      'Stack cleaned by a cleanup policy',
      'Cleanup policy ran (admin and devops)',
    ]) {
      expect(screen.getByRole('switch', { name: `Notify me: ${label}` })).toBeChecked();
    }
  });

  it('does not list system events for role user', async () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: { ...currentUser, role: 'user' },
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    expect(await screen.findByRole('switch', { name: 'Notify me: Stack expiring soon' })).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: 'Notify me: Cluster quota warning (admin and devops)' })).not.toBeInTheDocument();
  });

  it('sends expires_at when custom date mode is selected', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (apiKeyService.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'k-temp',
      name: 'Temp Key',
      prefix: 'sk_temp11',
      raw_key: 'sk_temp11abcdef',
      created_at: '2026-03-18T00:00:00Z',
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /generate api key/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /generate api key/i }));
    await user.type(screen.getByLabelText(/key name/i), 'Temp Key');

    // Select "Custom date" mode
    await user.click(screen.getByLabelText(/custom date/i));

    fireEvent.change(screen.getByLabelText(/expires at/i), {
      target: { value: '2026-12-31' },
    });

    await user.click(screen.getByRole('button', { name: /^generate$/i }));

    await waitFor(() => {
      expect(apiKeyService.create).toHaveBeenCalledWith('u1', {
        name: 'Temp Key',
        expires_at: '2026-12-31',
      });
    });
  });

  it('sends expires_in_days when preset duration is selected', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (apiKeyService.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'k-preset',
      name: 'Preset Key',
      prefix: 'sk_pre11',
      raw_key: 'sk_pre11xyz',
      created_at: '2026-03-18T00:00:00Z',
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /generate api key/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /generate api key/i }));
    await user.type(screen.getByLabelText(/key name/i), 'Preset Key');

    // Select "Preset duration" mode
    await user.click(screen.getByLabelText(/preset duration/i));

    // Default preset is 90 days — computed expiry date should be visible
    expect(screen.getByText(/expires:/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^generate$/i }));

    await waitFor(() => {
      expect(apiKeyService.create).toHaveBeenCalledWith('u1', {
        name: 'Preset Key',
        expires_in_days: 90,
      });
    });
  });

  it('defaults to 90-day preset expiry when submitting without changing mode', async () => {
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (apiKeyService.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'k-default',
      name: 'Default Key',
      prefix: 'sk_def123',
      raw_key: 'sk_def123xyz',
      created_at: '2026-03-18T00:00:00Z',
    });

    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /generate api key/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: /generate api key/i }));
    await user.type(screen.getByLabelText(/key name/i), 'Default Key');

    // "Preset duration" is the default mode — just submit
    await user.click(screen.getByRole('button', { name: /^generate$/i }));

    await waitFor(() => {
      expect(apiKeyService.create).toHaveBeenCalledWith('u1', { name: 'Default Key', expires_in_days: 90 });
    });
  });

  it('displays expired key with red chip indicator', async () => {
    const expiredKey = {
      id: 'k-expired',
      user_id: 'u1',
      name: 'Expired Key',
      prefix: 'exp12345',
      created_at: '2025-01-01T00:00:00Z',
      expires_at: '2025-06-01T00:00:00Z',
    };
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([expiredKey]);

    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Expired Key')).toBeInTheDocument();
    });

    // Expired chip should be present (label starts with "Expired" followed by a date)
    const expiredChip = screen.getByText(/^Expired \d/);
    expect(expiredChip.closest('[data-tone]')).toHaveAttribute('data-tone', 'error');
  });

  it('displays expiring-soon key with warning chip', async () => {
    // Set expiry to 15 days from now
    const soonDate = new Date();
    soonDate.setDate(soonDate.getDate() + 15);
    const soonKey = {
      id: 'k-soon',
      user_id: 'u1',
      name: 'Soon Key',
      prefix: 'soon1234',
      created_at: '2026-01-01T00:00:00Z',
      expires_at: soonDate.toISOString(),
    };
    (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([soonKey]);

    render(
      <MemoryRouter>
        <Profile />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Soon Key')).toBeInTheDocument();
    });

    // Warning chip should be present, and say it in words: not only by its colour.
    const chip = screen.getByText(/^Expires soon \(in 1[45] days\)$/);
    expect(chip.closest('[data-tone]')).toHaveAttribute('data-tone', 'warning');
  });

  describe('design A (#841)', () => {
    const renderPage = () => render(<MemoryRouter><Profile /></MemoryRouter>);
    const authAs = (extra: Record<string, unknown>) =>
      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
        user: currentUser, isAuthenticated: true, isLoading: false, login: vi.fn(), logout: vi.fn(), ...extra,
      });
    const row = (term: string) => screen.getByText(term, { selector: 'dt' }).nextElementSibling;

    beforeEach(() => {
      (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    });

    it('shows the purpose under the h1', async () => {
      renderPage();
      expect(await screen.findByText('Your account, your API keys for stackctl and scripts, and which events notify you.')).toBeInTheDocument();
    });

    it('lists the account of a local user', async () => {
      authAs({ authProvider: 'local', authEmail: null });
      renderPage();
      expect(await screen.findByRole('heading', { level: 2, name: 'Account' })).toBeInTheDocument();
      expect(row('Username')).toHaveTextContent('alice');
      expect(row('Name')).toHaveTextContent('Alice Smith');
      expect(row('Role')).toHaveTextContent(/^Devops$/);
      expect(row('Sign-in')).toHaveTextContent('Local account');
      expect(screen.queryByText('Email', { selector: 'dt' })).toBeNull();
    });

    it('says the role comes from SSO and shows the email of an SSO user', async () => {
      authAs({ authProvider: 'oidc', oidcConfig: { provider_name: 'Okta' }, authEmail: 'alice@example.com' });
      renderPage();
      await screen.findByRole('heading', { level: 2, name: 'Account' });
      expect(row('Role')).toHaveTextContent('Devops, from SSO');
      expect(row('Sign-in')).toHaveTextContent('SSO via Okta');
      expect(row('Email')).toHaveTextContent('alice@example.com');
    });

    it('shows the teams row only when teams exist', async () => {
      (teamService.list as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 't1', name: 'Platform' }, { id: 't2', name: 'Web' }]);
      (teamService.listMine as ReturnType<typeof vi.fn>).mockResolvedValue([{ id: 't1', name: 'Platform' }, { id: 't2', name: 'Web' }]);
      renderPage();
      await waitFor(() => expect(row('Teams')).toHaveTextContent('Platform, Web'));
    });

    it('leaves out the teams row without teams', async () => {
      renderPage();
      await screen.findByRole('heading', { level: 2, name: 'Account' });
      await waitFor(() => expect(teamService.listMine).toHaveBeenCalled());
      expect(screen.queryByText('Teams', { selector: 'dt' })).toBeNull();
    });

    it('puts the keys in a region with a Generate API key button and Revoke per row', async () => {
      (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue(mockApiKeys);
      renderPage();
      expect(await screen.findByRole('region', { name: 'API keys' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 2, name: 'API keys' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Generate API key' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Revoke Deploy Key' })).toBeInTheDocument();
    });

    it('shows a far expiry as days to go, without a chip', async () => {
      const far = new Date(Date.now() + 61 * 86_400_000 + 3_600_000).toISOString();
      (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...mockApiKeys[0], expires_at: far }]);
      renderPage();
      const cell = await screen.findByText('in 61 days');
      expect(cell.closest('[data-tone]')).toBeNull();
    });

    it('shows Never for a key without expiry', async () => {
      (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([mockApiKeys[0]]);
      renderPage();
      expect(await screen.findByText('Never')).toBeInTheDocument();
    });

    it('uses the singular for one day', async () => {
      const soon = new Date(Date.now() + 86_400_000 + 3_600_000).toISOString();
      (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...mockApiKeys[0], expires_at: soon }]);
      renderPage();
      expect(await screen.findByText('Expires soon (in 1 day)')).toBeInTheDocument();
    });
  });

  describe('notifications in design A (#841)', () => {
    const renderPage = () => render(<MemoryRouter><Profile /></MemoryRouter>);
    const sw = (label: string) => screen.getByRole('switch', { name: `Notify me: ${label}` });
    const bar = () => screen.queryByRole('region', { name: 'Page actions' });
    const asRole = (role: string) =>
      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
        user: { ...currentUser, role }, isAuthenticated: true, isLoading: false, login: vi.fn(), logout: vi.fn(),
      });

    beforeEach(() => {
      (apiKeyService.list as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    });

    it('groups the events under Deploys, Lifecycle and Expiry for role user', async () => {
      asRole('user');
      renderPage();
      await screen.findByRole('switch', { name: 'Notify me: Deployment succeeded' });
      for (const g of ['Deploys', 'Lifecycle', 'Expiry']) {
        expect(screen.getByRole('rowheader', { name: g })).toBeInTheDocument();
      }
      expect(screen.queryByRole('rowheader', { name: 'System' })).not.toBeInTheDocument();
      expect(screen.getAllByRole('switch')).toHaveLength(17);
    });

    it('adds the System group for devops', async () => {
      renderPage();
      await screen.findByRole('switch', { name: 'Notify me: Deployment succeeded' });
      expect(screen.getByRole('rowheader', { name: 'System' })).toBeInTheDocument();
      expect(screen.getAllByRole('switch')).toHaveLength(20);
    });

    it('has the Notifications heading and no Save button before a change', async () => {
      renderPage();
      await screen.findByRole('switch', { name: 'Notify me: Deployment succeeded' });
      expect(screen.getByRole('heading', { level: 2, name: 'Notifications' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
      expect(bar()).not.toBeInTheDocument();
    });

    it('shows the bar with a summary and Edited for each change, and hides it when the changes are undone', async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole('switch', { name: 'Notify me: Deployment succeeded' });
      await user.click(sw('Deployment succeeded'));
      expect(bar()).toHaveTextContent('Unsaved change: Deployment succeeded turned off');
      expect(screen.getAllByText('Edited')).toHaveLength(1);
      await user.click(sw('Stack deleted'));
      expect(bar()).toHaveTextContent('Unsaved changes: 2 notifications');
      expect(screen.getAllByText('Edited')).toHaveLength(2);
      await user.click(sw('Deployment succeeded'));
      await user.click(sw('Stack deleted'));
      expect(bar()).not.toBeInTheDocument();
      expect(screen.queryByText('Edited')).not.toBeInTheDocument();
    });

    it('saves only the changed rows in one request', async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole('switch', { name: 'Notify me: Deployment succeeded' });
      await user.click(sw('Deployment succeeded'));
      await user.click(within(bar()!).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(bar()).not.toBeInTheDocument());
      expect(notificationService.updatePreferences).toHaveBeenCalledTimes(1);
      expect(notificationService.updatePreferences).toHaveBeenCalledWith([
        { event_type: 'deployment.success', enabled: false },
      ]);
      expect(useNotification().showSuccess).toHaveBeenCalledWith('Notification preferences saved');
      expect(sw('Deployment succeeded')).not.toBeChecked();
      expect(screen.getByRole('heading', { level: 2, name: 'Notifications' })).toHaveFocus();
    });

    it('keeps the bar and the new value when the save fails', async () => {
      (notificationService.updatePreferences as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole('switch', { name: 'Notify me: Deployment succeeded' });
      await user.click(sw('Deployment succeeded'));
      await user.click(within(bar()!).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(useNotification().showError).toHaveBeenCalledWith('Failed to save notification preferences'));
      expect(bar()).toBeInTheDocument();
      expect(sw('Deployment succeeded')).not.toBeChecked();
    });

    it('Discard restores the saved values and focuses the heading', async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole('switch', { name: 'Notify me: Deployment succeeded' });
      await user.click(sw('Deployment succeeded'));
      await user.click(within(bar()!).getByRole('button', { name: 'Discard' }));
      expect(bar()).not.toBeInTheDocument();
      expect(sw('Deployment succeeded')).toBeChecked();
      expect(screen.getByRole('heading', { level: 2, name: 'Notifications' })).toHaveFocus();
      expect(notificationService.getPreferences).toHaveBeenCalledTimes(1);
    });

    it('Discard after a failed save loads the preferences again', async () => {
      (notificationService.updatePreferences as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole('switch', { name: 'Notify me: Deployment succeeded' });
      await user.click(sw('Deployment succeeded'));
      await user.click(within(bar()!).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(useNotification().showError).toHaveBeenCalled());
      await user.click(within(bar()!).getByRole('button', { name: 'Discard' }));
      await waitFor(() => expect(notificationService.getPreferences).toHaveBeenCalledTimes(2));
    });

    it('says so when the preferences do not load, and shows no switches', async () => {
      (notificationService.getPreferences as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('down'));
      renderPage();
      expect(await screen.findByText('Failed to load notification preferences')).toBeInTheDocument();
      expect(screen.queryAllByRole('switch')).toHaveLength(0);
      expect(bar()).not.toBeInTheDocument();
    });

    it('loads the preferences again when the user undoes a failed save by hand', async () => {
      (notificationService.updatePreferences as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole('switch', { name: 'Notify me: Deployment succeeded' });
      await user.click(sw('Deployment succeeded'));
      await user.click(within(bar()!).getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(useNotification().showError).toHaveBeenCalled());
      await user.click(sw('Deployment succeeded'));
      await waitFor(() => expect(notificationService.getPreferences).toHaveBeenCalledTimes(2));
    });

    it('warns before the tab closes while a change is unsaved', async () => {
      const user = userEvent.setup();
      renderPage();
      await screen.findByRole('switch', { name: 'Notify me: Deployment succeeded' });
      const leave = () => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        return event.defaultPrevented;
      };
      expect(leave()).toBe(false);
      await user.click(sw('Deployment succeeded'));
      expect(leave()).toBe(true);
    });
  });
});
