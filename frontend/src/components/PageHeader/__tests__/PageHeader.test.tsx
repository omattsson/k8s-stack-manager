import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Button } from '@mui/material';
import PageHeader from '../index';

describe('PageHeader', () => {
  it('renders one h1 with the title and the description', () => {
    render(<PageHeader title="Clusters" description="Where stacks are deployed." />, { wrapper: MemoryRouter });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Clusters' })).toBeInTheDocument();
    expect(screen.getByText('Where stacks are deployed.')).toBeInTheDocument();
  });

  it('renders breadcrumbs: links for earlier levels, text for the current one', () => {
    render(
      <PageHeader title="dev-east" breadcrumbs={[{ label: 'Stacks', to: '/' }, { label: 'dev-east' }]} />,
      { wrapper: MemoryRouter },
    );
    const nav = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(nav).toContainElement(screen.getByRole('link', { name: 'Stacks' }));
    expect(screen.getByRole('link', { name: 'Stacks' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('link', { name: 'dev-east' })).not.toBeInTheDocument();
  });

  it('renders no breadcrumb navigation for an empty list', () => {
    render(<PageHeader title="Clusters" breadcrumbs={[]} />, { wrapper: MemoryRouter });
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('renders the actions', () => {
    render(<PageHeader title="Clusters" actions={<Button>Add cluster</Button>} />, { wrapper: MemoryRouter });
    expect(screen.getByRole('button', { name: 'Add cluster' })).toBeInTheDocument();
  });
});
