import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import InstanceTable from '../InstanceTable';
import { NotificationProvider } from '../../../context/NotificationContext';
import type { StackInstance } from '../../../types';

vi.mock('../../../api/client', () => ({
  instanceService: { extend: vi.fn(), extendUntil: vi.fn() },
  favoriteService: { check: vi.fn(), add: vi.fn().mockResolvedValue({}), remove: vi.fn() },
}));

const inst = (o: Partial<StackInstance>): StackInstance => ({
  id: '1', name: 'Alpha', status: 'running', branch: 'main', namespace: 'stack-alpha',
  owner_id: 'u1', stack_definition_id: 'd1', created_at: '', updated_at: '', ...o,
} as StackInstance);

const renderTable = (props: Partial<Parameters<typeof InstanceTable>[0]> = {}) => {
  const handlers = { onFavoriteChange: vi.fn(), onToggleSelect: vi.fn(), onDeploy: vi.fn(), onStop: vi.fn(), onExtended: vi.fn() };
  render(
    <MemoryRouter>
      <NotificationProvider>
        <InstanceTable
          instances={[
            inst({ id: 'a', name: 'Alpha', owner_username: 'carol', cluster_id: 'c1' }),
            inst({ id: 'b', name: 'Beta', status: 'draft' }),
            inst({ id: 'e', name: 'Gamma', status: 'error', error_message: 'image pull failed' }),
          ]}
          selectedIds={new Set(['a'])}
          selectableIds={new Set(['a', 'b'])}
          clusterNames={new Map([['c1', 'Cluster One']])}
          urls={{ a: 'https://alpha.example.test' }}
          canModify={() => true}
          busyIds={new Set()}
          favoriteIds={new Set(['a'])}
          health={{ a: 'healthy', b: 'degraded' }}
          {...handlers}
          {...props}
        />
      </NotificationProvider>
    </MemoryRouter>,
  );
  return handlers;
};

describe('InstanceTable (#754)', () => {
  it('shows the favorite toggle and the pod health of a deployed stack, like the cards', async () => {
    const user = userEvent.setup();
    const { onFavoriteChange } = renderTable();
    const rows = screen.getAllByRole('row');
    expect(within(rows[1]).getByRole('button', { name: 'Remove from favorites' })).toBeInTheDocument();
    expect(within(rows[1]).getByRole('img', { name: 'Pod health: healthy' })).toBeInTheDocument();
    // A draft stack has no pods to report.
    expect(within(rows[2]).queryByRole('img', { name: /Pod health/ })).not.toBeInTheDocument();
    await user.click(within(rows[2]).getByRole('button', { name: 'Add to favorites' }));
    expect(onFavoriteChange).toHaveBeenCalledWith('b', true);
  });

  it('shows one row per stack in a scrollable region named Stacks', () => {
    renderTable();
    const table = within(screen.getByRole('region', { name: 'Stacks' })).getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(within(table).getByRole('columnheader', { name: 'Name' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Alpha' })).toHaveAttribute('href', '/stack-instances/a');
    expect(screen.getByText('carol')).toBeInTheDocument();
    expect(screen.getByText('Cluster One')).toBeInTheDocument();
    expect(screen.getByText('image pull failed')).toBeInTheDocument();
  });

  it('uses the card checkbox names and reports a toggle', async () => {
    const user = userEvent.setup();
    const { onToggleSelect } = renderTable();
    expect(screen.getByRole('checkbox', { name: 'Select Alpha' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Select Beta' })).not.toBeChecked();
    expect(screen.queryByRole('checkbox', { name: 'Select Gamma' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select Beta' }));
    expect(onToggleSelect).toHaveBeenCalledWith('b');
  });

  it('opens the stack URL in a new tab, also for a user who may not modify it', () => {
    renderTable({ canModify: () => false });
    const open = screen.getByRole('link', { name: 'Open Alpha (new tab)' });
    expect(open).toHaveAttribute('href', 'https://alpha.example.test');
    expect(open).toHaveAttribute('target', '_blank');
    expect(screen.queryByRole('button', { name: 'Deploy Beta' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop Alpha' })).not.toBeInTheDocument();
  });

  it('offers the quick actions to a user who may modify the stack', async () => {
    const user = userEvent.setup();
    const { onDeploy } = renderTable({ busyIds: new Set(['a']) });
    expect(screen.getByRole('button', { name: 'Stop Alpha' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Deploy Beta' }));
    expect(onDeploy).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }));
  });
});
