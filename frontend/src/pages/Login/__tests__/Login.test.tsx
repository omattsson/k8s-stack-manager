import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Login from '../index';
import { StaticBrandingProvider } from '../../../context/BrandingContext';

const mockNavigate = vi.fn();
const mockLogin = vi.fn();
const mockLoginWithOIDC = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

let mockIsAuthenticated = false;
let mockOidcLoading = false;
let mockOidcConfig: {
  enabled: boolean;
  provider_name: string;
  local_auth_enabled: boolean;
} | null = null;

vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({
    login: mockLogin,
    loginWithOIDC: mockLoginWithOIDC,
    handleOIDCCallback: vi.fn(),
    user: mockIsAuthenticated ? { id: '1', username: 'admin' } : null,
    isAuthenticated: mockIsAuthenticated,
    isLoading: false,
    oidcConfig: mockOidcConfig,
    oidcLoading: mockOidcLoading,
    logout: vi.fn(),
  }),
}));

/** An axios-like error with an HTTP response. */
function httpError(status: number, error?: string, headers: Record<string, string> = {}) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    response: { status, data: error ? { error } : {}, headers },
  });
}

/** An axios-like network error (no response). */
function networkError() {
  return Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' });
}

function renderLogin() {
  return render(
    <MemoryRouter>
      <Login />
    </MemoryRouter>
  );
}

describe('Login Page', () => {
  afterEach(() => {
    vi.clearAllMocks();
    mockIsAuthenticated = false;
  });

  it('renders the login form', () => {
    renderLogin();
    expect(screen.getByRole('heading', { name: /sign in/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/username/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/password/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument();
  });

  it('calls login and navigates on success', async () => {
    mockLogin.mockImplementation(async () => {
      mockIsAuthenticated = true;
    });
    const user = userEvent.setup();

    renderLogin();

    await user.type(screen.getByLabelText(/username/i), 'admin');
    await user.type(screen.getByLabelText(/password/i), 'password');
    await user.click(screen.getByRole('button', { name: /sign in/i }));

    await waitFor(() => {
      expect(mockLogin).toHaveBeenCalledWith('admin', 'password');
      expect(mockNavigate).toHaveBeenCalledWith('/', { replace: true });
    });
  });
});

describe('Login Page — branding', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('shows the built-in title and logo by default', () => {
    renderLogin();
    const header = screen.getByTestId('login-branding');
    expect(header).toHaveTextContent('K8s Stack Manager');
    expect(screen.getByTestId('brand-logo')).toHaveAttribute('src', '/logo.svg');
  });

  it('shows the configured title and logo before sign-in', () => {
    render(
      <StaticBrandingProvider value={{ title: 'Platform Portal', logoUrl: 'https://cdn.example.com/logo.png', faviconUrl: '/favicon.svg', defaultTtlMinutes: 0, maxTtlDays: 30, portForwardEnabled: false, execEnabled: false, streamApiKeysAllowed: false }}>
        <MemoryRouter>
          <Login />
        </MemoryRouter>
      </StaticBrandingProvider>,
    );
    expect(screen.getByTestId('login-branding')).toHaveTextContent('Platform Portal');
    expect(screen.getByTestId('brand-logo')).toHaveAttribute('src', 'https://cdn.example.com/logo.png');
    expect(screen.getByRole('heading', { name: /sign in/i })).toBeInTheDocument();
  });
});

describe('Login Page — OIDC modes', () => {
  beforeEach(() => {
    mockOidcLoading = false;
    mockOidcConfig = null;
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  describe('OIDC disabled', () => {
    it('shows only local login form when oidcConfig is null', () => {
      renderLogin();

      expect(screen.getByLabelText(/username/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/password/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /sign in with/i })).not.toBeInTheDocument();
    });

    it('shows only local login form when oidcConfig.enabled is false', () => {
      mockOidcConfig = { enabled: false, provider_name: '', local_auth_enabled: true };
      renderLogin();

      expect(screen.getByLabelText(/username/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/password/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /sign in with/i })).not.toBeInTheDocument();
    });

    it('does not show divider or SSO section when OIDC is disabled', () => {
      mockOidcConfig = { enabled: false, provider_name: '', local_auth_enabled: true };
      renderLogin();

      expect(screen.queryByText(/or with a local account/i)).not.toBeInTheDocument();
    });
  });

  describe('OIDC enabled with local auth', () => {
    beforeEach(() => {
      mockOidcConfig = { enabled: true, provider_name: 'Microsoft', local_auth_enabled: true };
    });

    it('shows SSO button, divider, and local login form', () => {
      renderLogin();

      expect(screen.getByRole('button', { name: /sign in with microsoft/i })).toBeInTheDocument();
      expect(screen.getByText(/or with a local account/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/username/i)).toBeInTheDocument();
      expect(screen.getByLabelText(/password/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    });

    it('uses provider name fallback "SSO" when provider_name is empty', () => {
      mockOidcConfig = { enabled: true, provider_name: '', local_auth_enabled: true };
      renderLogin();

      expect(screen.getByRole('button', { name: /sign in with sso/i })).toBeInTheDocument();
    });
  });

  describe('OIDC only (local auth disabled)', () => {
    beforeEach(() => {
      mockOidcConfig = { enabled: true, provider_name: 'Microsoft', local_auth_enabled: false };
    });

    it('shows only the SSO button, no local login form', () => {
      renderLogin();

      expect(screen.getByRole('button', { name: /sign in with microsoft/i })).toBeInTheDocument();
      expect(screen.queryByLabelText(/username/i)).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    });

    it('does not show the divider when local auth is disabled', () => {
      renderLogin();

      expect(screen.queryByText(/or with a local account/i)).not.toBeInTheDocument();
    });

    it('shows organization account hint text', () => {
      renderLogin();

      expect(screen.getByText(/sign in with your organization account/i)).toBeInTheDocument();
    });
  });

  describe('Loading state', () => {
    it('shows spinner and hides form while OIDC config is loading', () => {
      mockOidcLoading = true;
      renderLogin();

      expect(screen.getByRole('progressbar')).toBeInTheDocument();
      expect(screen.queryByLabelText(/username/i)).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument();
    });
  });

  describe('SSO button interaction', () => {
    beforeEach(() => {
      mockOidcConfig = { enabled: true, provider_name: 'Microsoft', local_auth_enabled: true };
    });

    it('calls loginWithOIDC when SSO button is clicked', async () => {
      mockLoginWithOIDC.mockResolvedValue(undefined);
      const user = userEvent.setup();

      renderLogin();

      await user.click(screen.getByRole('button', { name: /sign in with microsoft/i }));

      expect(mockLoginWithOIDC).toHaveBeenCalledOnce();
    });

    it('shows error message when SSO login throws', async () => {
      mockLoginWithOIDC.mockRejectedValue(new Error('Network failure'));
      const user = userEvent.setup();

      renderLogin();

      await user.click(screen.getByRole('button', { name: /sign in with microsoft/i }));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeInTheDocument();
        expect(screen.getByText(/failed to initiate sso login/i)).toBeInTheDocument();
      });
    });
  });

  describe('Local login form', () => {
    it('calls login with credentials when local form is submitted', async () => {
      mockOidcConfig = { enabled: true, provider_name: 'Microsoft', local_auth_enabled: true };
      mockLogin.mockResolvedValue(undefined);
      const user = userEvent.setup();

      renderLogin();

      await user.type(screen.getByLabelText(/username/i), 'testuser');
      await user.type(screen.getByLabelText(/password/i), 'testpass');
      await user.click(screen.getByRole('button', { name: 'Sign in' }));

      await waitFor(() => {
        expect(mockLogin).toHaveBeenCalledWith('testuser', 'testpass');
      });
    });

    it('shows error message when local login fails', async () => {
      mockOidcConfig = null;
      mockLogin.mockRejectedValue(httpError(401, 'Invalid credentials'));
      const user = userEvent.setup();

      renderLogin();

      await user.type(screen.getByLabelText(/username/i), 'bad');
      await user.type(screen.getByLabelText(/password/i), 'wrong');
      await user.click(screen.getByRole('button', { name: 'Sign in' }));

      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeInTheDocument();
        expect(screen.getByText('Wrong username or password.')).toBeInTheDocument();
      });
    });
  });
});

describe('Login Page — sign-in error messages', () => {
  beforeEach(() => {
    mockOidcLoading = false;
    mockOidcConfig = null;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  async function submitWithError(error: unknown) {
    mockLogin.mockRejectedValue(error);
    const user = userEvent.setup();
    renderLogin();
    await user.type(screen.getByLabelText(/username/i), 'admin');
    await user.type(screen.getByLabelText(/password/i), 'secret');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    return waitFor(() => screen.getByRole('alert'));
  }

  it('shows "Wrong username or password." for a 401', async () => {
    const alert = await submitWithError(httpError(401, 'Invalid credentials'));
    expect(alert).toHaveTextContent('Wrong username or password.');
  });

  it('shows the server message for a 403 (disabled account)', async () => {
    const alert = await submitWithError(httpError(403, 'Account disabled'));
    expect(alert).toHaveTextContent('Account disabled');
    expect(alert).not.toHaveTextContent(/wrong username or password/i);
  });

  it('shows a rate limit message for a 429 without Retry-After', async () => {
    const alert = await submitWithError(httpError(429, 'Too many requests'));
    expect(alert).toHaveTextContent('Too many sign-in attempts. Wait a minute and try again.');
  });

  it('names the Retry-After delay for a 429', async () => {
    const alert = await submitWithError(httpError(429, 'Too many requests', { 'retry-after': '30' }));
    expect(alert).toHaveTextContent('Too many sign-in attempts. Wait 30 seconds and try again.');
  });

  it('shows a server error message for a 500, not the credentials message', async () => {
    const alert = await submitWithError(httpError(500, 'Internal server error'));
    expect(alert).toHaveTextContent('Sign-in failed because of a server error. Try again later.');
    expect(alert).not.toHaveTextContent(/wrong username or password/i);
  });

  it('shows a server error message for a 503', async () => {
    const alert = await submitWithError(httpError(503));
    expect(alert).toHaveTextContent('Sign-in failed because of a server error. Try again later.');
  });

  it('shows a connection message for a network error', async () => {
    const alert = await submitWithError(networkError());
    expect(alert).toHaveTextContent('Cannot reach the server. Check your connection and try again.');
  });

  it('shows a server error message when the SSO start fails with a 500', async () => {
    mockOidcConfig = { enabled: true, provider_name: 'Microsoft', local_auth_enabled: true };
    mockLoginWithOIDC.mockRejectedValue(httpError(500, 'Internal server error'));
    const user = userEvent.setup();
    renderLogin();
    await user.click(screen.getByRole('button', { name: /sign in with microsoft/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Sign-in failed because of a server error. Try again later.');
    });
  });

  it('shows a connection message when the SSO start has a network error', async () => {
    mockOidcConfig = { enabled: true, provider_name: 'Microsoft', local_auth_enabled: true };
    mockLoginWithOIDC.mockRejectedValue(networkError());
    const user = userEvent.setup();
    renderLogin();
    await user.click(screen.getByRole('button', { name: /sign in with microsoft/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Cannot reach the server. Check your connection and try again.');
    });
  });
});

describe('Login Page — design A (#840)', () => {
  beforeEach(() => {
    mockOidcLoading = false;
    mockOidcConfig = null;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('has the h1 "Sign in"', () => {
    renderLogin();
    expect(screen.getByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
  });

  it('puts visible labels above the fields, with autocomplete', () => {
    renderLogin();
    expect(document.querySelector('label[for="login-username"]')).toHaveTextContent(/^Username\s*\*$/);
    expect(document.querySelector('label[for="login-password"]')).toHaveTextContent(/^Password\s*\*$/);
    expect(screen.getByLabelText(/username/i)).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByLabelText(/password/i)).toHaveAttribute('autocomplete', 'current-password');
    expect(screen.getByLabelText(/username/i)).toBeRequired();
    expect(screen.getByLabelText(/password/i)).toBeRequired();
  });

  it('puts the SSO button before the local form, with an outlined submit', () => {
    mockOidcConfig = { enabled: true, provider_name: 'Microsoft', local_auth_enabled: true };
    renderLogin();
    const sso = screen.getByRole('button', { name: /sign in with microsoft/i });
    const username = screen.getByLabelText(/username/i);
    expect(sso.compareDocumentPosition(username) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in' })).toHaveClass('MuiButton-outlined');
  });

  it('gives the SSO button a name while it loads', async () => {
    mockOidcConfig = { enabled: true, provider_name: 'Microsoft', local_auth_enabled: true };
    mockLoginWithOIDC.mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup();
    renderLogin();
    await user.click(screen.getByRole('button', { name: /sign in with microsoft/i }));
    expect(screen.getByRole('button', { name: 'Signing in with Microsoft' })).toBeDisabled();
  });

  it('uses a contained submit without SSO', () => {
    renderLogin();
    expect(screen.getByRole('button', { name: 'Sign in' })).toHaveClass('MuiButton-contained');
  });

  it('shows no lockout text after a failed sign-in', async () => {
    mockLogin.mockRejectedValue({ response: { status: 401, data: {} } });
    const user = userEvent.setup();
    renderLogin();
    await user.type(screen.getByLabelText(/username/i), 'admin');
    await user.type(screen.getByLabelText(/password/i), 'nope');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Wrong username or password.');
    expect(screen.queryByText(/lock/i)).toBeNull();
  });
});
