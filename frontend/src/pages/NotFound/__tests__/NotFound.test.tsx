import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import NotFound from '../index';

const auth = { isAuthenticated: true, isLoading: false };
vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => auth,
}));

const renderPage = () => render(<MemoryRouter><NotFound /></MemoryRouter>);

describe('NotFound (#842)', () => {
  beforeEach(() => {
    auth.isAuthenticated = true;
    auth.isLoading = false;
  });

  it('has one h1 "Page not found"', () => {
    renderPage();
    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toHaveTextContent('Page not found');
  });

  it('says why and what to do', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 2, name: 'This page does not exist' })).toBeInTheDocument();
    expect(screen.getByText('The link may be old, or the stack or template was deleted. Check the address, or start again from your stacks.')).toBeInTheDocument();
  });

  it('links to the stacks and to a search of all stacks', () => {
    renderPage();
    expect(screen.getByRole('link', { name: 'Go to your stacks' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: 'Search all stacks' })).toHaveAttribute('href', '/?scope=all&focus=search');
  });

  it('shows only "Go to your stacks" to a signed-out visitor', () => {
    auth.isAuthenticated = false;
    renderPage();
    expect(screen.getByRole('link', { name: 'Go to your stacks' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('link', { name: 'Search all stacks' })).not.toBeInTheDocument();
  });

  it('shows no links while the sign-in check runs, so the row does not change later', () => {
    auth.isAuthenticated = false;
    auth.isLoading = true;
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
  });

  it('has no 404 number and no Back to Dashboard', () => {
    renderPage();
    expect(screen.queryByText('404')).not.toBeInTheDocument();
    expect(screen.queryByText('Back to Dashboard')).not.toBeInTheDocument();
  });
});
