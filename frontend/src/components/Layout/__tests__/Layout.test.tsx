import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Layout from '../index';
import { StaticBrandingProvider } from '../../../context/BrandingContext';

vi.mock('../../../context/AuthContext', () => ({
  useAuth: vi.fn(),
}));

vi.mock('../../../api/client', () => ({
  notificationService: { countUnread: vi.fn(() => new Promise(() => {})) },
}));

vi.mock('../../../hooks/useWebSocket', () => ({
  useWebSocket: vi.fn(),
}));

vi.mock('../../NotificationCenter', () => ({
  default: ({ variant }: { variant?: string }) => (
    <div data-testid="notification-center" data-variant={variant}>NotificationCenter</div>
  ),
}));

vi.mock('../../../context/ThemeContext', () => ({
  useThemeMode: () => ({
    mode: 'light' as const,
    toggleMode: vi.fn(),
  }),
}));

import { useAuth } from '../../../context/AuthContext';

const authenticatedUser = {
  id: '1',
  username: 'testuser',
  role: 'admin',
  display_name: 'Test User',
  created_at: '',
  updated_at: '',
};

describe('Layout', () => {
  afterEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('renders children in the main content area when not authenticated', () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <MemoryRouter>
        <Layout>
          <div>Page content</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.getByText('Page content')).toBeInTheDocument();
  });

  it('does not render navigation when not authenticated', () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: null,
      isAuthenticated: false,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <MemoryRouter>
        <Layout>
          <div>Content</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument();
  });

  it('renders navigation when authenticated', () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: authenticatedUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <MemoryRouter>
        <Layout>
          <div>Content</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Sidebar' })).toBeInTheDocument();
  });

  it('renders main nav links when authenticated', () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: authenticatedUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <MemoryRouter>
        <Layout>
          <div>Content</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: 'Stacks' })).toBeInTheDocument();
    expect(screen.getByText('Templates')).toBeInTheDocument();
    expect(screen.getByText('Definitions')).toBeInTheDocument();
    expect(screen.getByText('Audit log')).toBeInTheDocument();
  });

  it.each([
    ['the page itself', '/stack-definitions', 'page'],
    ['a child route', '/stack-definitions/abc/edit', 'true'],
    ['another page', '/templates', null],
    ['a path that only starts the same', '/stack-definitions-other', null],
  ])('marks the Definitions link as current on %s', (_name, path, expected) => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: authenticatedUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <MemoryRouter initialEntries={[path]}>
        <Layout>
          <div>Content</div>
        </Layout>
      </MemoryRouter>,
    );

    const link = screen.getAllByRole('link', { name: 'Definitions' })[0];
    if (expected === null) {
      expect(link).not.toHaveAttribute('aria-current');
    } else {
      expect(link).toHaveAttribute('aria-current', expected);
    }
  });

  it('renders admin nav links for admin users', () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: authenticatedUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <MemoryRouter>
        <Layout>
          <div>Content</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.getByText('Users')).toBeInTheDocument();
    expect(screen.getByText('Teams')).toBeInTheDocument();
    expect(screen.getByText('Clusters')).toBeInTheDocument();
  });

  it('does not render admin nav links for regular users', () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: { ...authenticatedUser, role: 'user' },
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <MemoryRouter>
        <Layout>
          <div>Content</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.queryByText('Users')).not.toBeInTheDocument();
    expect(screen.queryByText('Teams')).not.toBeInTheDocument();
    expect(screen.queryByText('Clusters')).not.toBeInTheDocument();
  });

  it('shows operations nav for devops users', () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: { ...authenticatedUser, role: 'devops' },
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <MemoryRouter>
        <Layout>
          <div>Content</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.getByText('Cluster health')).toBeInTheDocument();
    expect(screen.getByText('Analytics')).toBeInTheDocument();
  });

  it.each([
    ['user', false],
    ['devops', true],
    ['admin', true],
  ])('shows the Audit log nav item for role %s: %s', (role, visible) => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: { ...authenticatedUser, role },
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <MemoryRouter>
        <Layout>
          <div>Content</div>
        </Layout>
      </MemoryRouter>,
    );

    // The Stacks item has no role limit and is always present.
    expect(screen.getByRole('link', { name: 'Stacks' })).toBeInTheDocument();
    if (visible) {
      expect(screen.getByText('Audit log')).toBeInTheDocument();
    } else {
      expect(screen.queryByText('Audit log')).not.toBeInTheDocument();
    }
  });

  it('renders the section headings as divs, with no li directly under the nav', () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: authenticatedUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <MemoryRouter>
        <Layout>
          <div>Content</div>
        </Layout>
      </MemoryRouter>,
    );

    const nav = screen.getByRole('navigation', { name: 'Main navigation' });
    const headings = Array.from(nav.querySelectorAll('.MuiListSubheader-root'));
    expect(headings.map((el) => el.textContent)).toEqual(['Stacks', 'Operations', 'Admin']);
    for (const el of headings) {
      expect(el.tagName).toBe('DIV');
    }
    expect(nav.querySelector(':scope > li')).toBeNull();
  });

  const signIn = (role: string) =>
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: { ...authenticatedUser, role },
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

  const renderShell = () =>
    render(
      <MemoryRouter>
        <Layout>
          <div>Content</div>
        </Layout>
      </MemoryRouter>,
    );

  const navLinks = () =>
    within(screen.getByRole('navigation', { name: 'Main navigation' }))
      .getAllByRole('link')
      .map((link) => link.getAttribute('aria-label') ?? link.textContent);

  it.each([
    ['user', ['Stacks', 'Templates', 'Definitions']],
    ['devops', ['Stacks', 'Templates', 'Definitions', 'Audit log', 'Cluster health', 'Analytics', 'Notification channels']],
    ['admin', [
      'Stacks', 'Templates', 'Definitions', 'Audit log',
      'Cluster health', 'Analytics', 'Notification channels',
      'Users', 'Teams', 'Clusters', 'Shared values', 'Cleanup policies', 'Orphaned namespaces',
    ]],
  ])('lists the nav items for role %s in order', (role, expected) => {
    signIn(role);
    renderShell();
    expect(navLinks()).toEqual(expected);
  });

  it('says "Sign out", not "Logout", and has no "Dashboard" item', () => {
    signIn('admin');
    renderShell();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.queryByText('Logout')).not.toBeInTheDocument();
    expect(screen.getByTestId('notification-center')).toHaveAttribute('data-variant', 'row');
    expect(screen.queryByText('Dashboard')).not.toBeInTheDocument();
  });

  it('names each link of the collapsed rail and the sign out button', () => {
    localStorage.setItem('sidebar-open', 'false');
    signIn('admin');
    renderShell();
    expect(navLinks()).toContain('Orphaned namespaces');
    expect(navLinks().every((name) => name)).toBe(true);
    expect(screen.getByTestId('notification-center')).toHaveAttribute('data-variant', 'rail');
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  describe('below md', () => {
    let restore: () => void;
    beforeEach(() => {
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
      restore = () => { window.matchMedia = original; };
    });
    afterEach(() => restore());

    it('opens the drawer from "Open navigation", closes it with Escape and returns focus', async () => {
      const user = userEvent.setup();
      signIn('user');
      renderShell();
      expect(screen.getByTestId('notification-center')).toHaveAttribute('data-variant', 'bar');
      const opener = screen.getByRole('button', { name: 'Open navigation' });
      await user.click(opener);
      expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
      await user.keyboard('{Escape}');
      await waitFor(() =>
        expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument(),
      );
      expect(opener).toHaveFocus();
    });
  });

  it('renders the username when authenticated', () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: authenticatedUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <MemoryRouter>
        <Layout>
          <div>Content</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.getByText('testuser')).toBeInTheDocument();
  });

  it('renders children in the main content area when authenticated', () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: authenticatedUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <MemoryRouter>
        <Layout>
          <div>Authenticated page content</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.getByText('Authenticated page content')).toBeInTheDocument();
  });

  it('renders the app title link', () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: authenticatedUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <MemoryRouter>
        <Layout>
          <div>Content</div>
        </Layout>
      </MemoryRouter>,
    );

    expect(screen.getByText('K8s Stack Manager')).toBeInTheDocument();
  });

  it('shows the configured title and logo in the sidebar', () => {
    (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
      user: authenticatedUser,
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      logout: vi.fn(),
    });

    render(
      <StaticBrandingProvider value={{ title: 'Platform Portal', logoUrl: '/branding/logo.svg', faviconUrl: '/f.svg', defaultTtlMinutes: 0, maxTtlDays: 30, portForwardEnabled: false, execEnabled: false, streamApiKeysAllowed: false }}>
        <MemoryRouter>
          <Layout>
            <div>Content</div>
          </Layout>
        </MemoryRouter>
      </StaticBrandingProvider>,
    );

    expect(screen.getByText('Platform Portal')).toBeInTheDocument();
    expect(screen.queryByText('K8s Stack Manager')).not.toBeInTheDocument();
    const logos = screen.getAllByTestId('brand-logo');
    expect(logos.length).toBeGreaterThan(0);
    logos.forEach((logo) => expect(logo).toHaveAttribute('src', '/branding/logo.svg'));
  });
});
