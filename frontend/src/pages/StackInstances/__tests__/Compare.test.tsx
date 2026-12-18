import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import Compare from '../Compare';
import { NotificationProvider } from '../../../context/NotificationContext';
import type { StackInstance, CompareInstancesResponse } from '../../../types';

vi.mock('../../../api/client', () => ({
  instanceService: {
    listAll: vi.fn(),
    compareInstances: vi.fn(),
  },
}));

vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: '1', username: 'admin', role: 'admin', display_name: 'Admin' },
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock('react-diff-viewer-continued', () => ({
  default: ({ oldValue, newValue, leftTitle, rightTitle, splitView, showDiffOnly }: {
    oldValue: string;
    newValue: string;
    leftTitle?: string;
    rightTitle?: string;
    splitView?: boolean;
    showDiffOnly?: boolean;
  }) => (
    <div data-testid="diff-viewer" data-split={String(splitView)} data-diff-only={String(showDiffOnly)}>
      <span>{leftTitle}</span>
      <span>{rightTitle}</span>
      <pre>{oldValue}</pre>
      <pre>{newValue}</pre>
    </div>
  ),
}));

import { instanceService } from '../../../api/client';

const mockInstances: StackInstance[] = [
  {
    id: 'inst-1',
    name: 'Instance Alpha',
    status: 'running',
    branch: 'main',
    namespace: 'stack-alpha',
    owner_id: '1',
    owner_username: 'admin',
    stack_definition_id: 'def-1',
    definition_name: 'My Def',
    created_at: '',
    updated_at: '',
  },
  {
    id: 'inst-2',
    name: 'Instance Beta',
    status: 'stopped',
    branch: 'develop',
    namespace: 'stack-beta',
    owner_id: '2',
    owner_username: 'dev',
    stack_definition_id: 'def-1',
    definition_name: 'My Def',
    created_at: '',
    updated_at: '',
  },
];

const mockCompareResponse: CompareInstancesResponse = {
  left: { id: 'inst-1', name: 'Instance Alpha', definition_name: 'My Def', branch: 'main', owner: 'admin' },
  right: { id: 'inst-2', name: 'Instance Beta', definition_name: 'My Def', branch: 'develop', owner: 'dev' },
  charts: [
    {
      chart_name: 'frontend-chart',
      left_values: 'replicas: 2\nimage: nginx:latest',
      right_values: 'replicas: 3\nimage: nginx:1.25',
      has_differences: true,
    },
    {
      chart_name: 'backend-chart',
      left_values: 'port: 8080',
      right_values: 'port: 8080',
      has_differences: false,
    },
    {
      chart_name: 'worker-chart',
      left_values: null,
      right_values: 'queue: jobs',
      has_differences: true,
    },
    {
      chart_name: 'cron-chart',
      left_values: 'schedule: daily',
      right_values: null,
      has_differences: true,
    },
  ],
};

const LocationProbe = () => <div data-testid="location">{useLocation().search}</div>;

const renderCompare = (initialEntries: string[] = ['/stack-instances/compare']) => {
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <NotificationProvider>
        <Compare />
        <LocationProbe />
      </NotificationProvider>
    </MemoryRouter>
  );
};

describe('Compare', () => {
  beforeEach(() => {
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(mockInstances);
    (instanceService.compareInstances as ReturnType<typeof vi.fn>).mockResolvedValue(mockCompareResponse);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('shows loading spinner while fetching instances', () => {
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    renderCompare();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
  });

  it('renders the header, breadcrumbs and selectors after loading', async () => {
    renderCompare();
    expect(await screen.findByRole('heading', { level: 1, name: 'Compare stacks' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Stacks' })).toHaveAttribute('href', '/');
    expect(screen.getByLabelText('Left')).toBeInTheDocument();
    expect(screen.getByLabelText('Right')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Compare' })).toBeInTheDocument();
  });

  it('tells apart two stacks with the same name and owner', async () => {
    const user = userEvent.setup({ delay: null });
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      mockInstances[0],
      { ...mockInstances[0], id: 'inst-9', branch: 'feature', namespace: 'stack-alpha-2' },
    ]);
    renderCompare();
    await user.click(await screen.findByLabelText('Left'));
    expect(await screen.findByRole('option', { name: /stack-alpha-2/ })).toBeInTheDocument();
    expect(screen.getAllByRole('option', { name: /Instance Alpha \(admin\)/ })).toHaveLength(2);
  });

  it('names each option with the stack and its owner', async () => {
    const user = userEvent.setup({ delay: null });
    renderCompare();
    await user.click(await screen.findByLabelText('Left'));
    expect(await screen.findByRole('option', { name: /Instance Alpha \(admin\)/ })).toBeInTheDocument();
  });

  it('shows definition, branch and owner under each picked stack before Compare', async () => {
    (instanceService.compareInstances as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    renderCompare(['/stack-instances/compare?left=inst-1&right=inst-2']);
    expect(await screen.findByText('My Def · main · admin')).toBeInTheDocument();
    expect(screen.getByText('My Def · develop · dev')).toBeInTheDocument();
  });

  it('offers all instances in the selectors, also past the first API page', async () => {
    const user = userEvent.setup();
    const many: StackInstance[] = Array.from({ length: 30 }, (_, i) => ({
      ...mockInstances[0],
      id: `inst-${i}`,
      name: `Instance ${String(i).padStart(2, '0')}`,
    }));
    (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue(many);
    renderCompare();

    const left = await screen.findByLabelText('Left');
    await user.type(left, 'Instance 29');
    expect(await screen.findByRole('option', { name: /Instance 29/ })).toBeInTheDocument();
    expect(instanceService.listAll).toHaveBeenCalledTimes(1);
  });

  it('shows the empty state when no comparison ran', async () => {
    renderCompare();
    expect(await screen.findByText('Pick two stacks to compare')).toBeInTheDocument();
  });

  it('shows comparison results after selecting instances and clicking compare', async () => {
    const user = userEvent.setup({ delay: null });
    renderCompare();

    await waitFor(() => {
      expect(screen.getByLabelText('Left')).toBeInTheDocument();
    });

    // Select left instance
    const leftInput = screen.getByLabelText('Left');
    await user.click(leftInput);
    await user.type(leftInput, 'Alpha');
    const alphaOption = await screen.findByRole('option', { name: /Instance Alpha/ });
    await user.click(alphaOption);

    // Select right instance
    const rightInput = screen.getByLabelText('Right');
    await user.click(rightInput);
    await user.type(rightInput, 'Beta');
    const betaOption = await screen.findByRole('option', { name: /Instance Beta/ });
    await user.click(betaOption);

    // Click compare
    const compareButton = screen.getByRole('button', { name: 'Compare' });
    await waitFor(() => {
      expect(compareButton).toBeEnabled();
    });
    await user.click(compareButton);

    await waitFor(() => {
      expect(instanceService.compareInstances).toHaveBeenCalledWith('inst-1', 'inst-2');
    });

    expect(await screen.findByRole('tab', { name: /frontend-chart/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /backend-chart/i })).toBeInTheDocument();
  });

  describe('chart tabs (#824)', () => {
    const open = (query = '') => renderCompare([`/stack-instances/compare?left=inst-1&right=inst-2${query}`]);

    it('states the number of changed lines, no changes, left only or right only', async () => {
      open();
      // Two replaced lines: two removed and two added.
      expect(await screen.findByRole('tab', { name: 'frontend-chart (4 changes)' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'backend-chart (no changes)' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'worker-chart (right only)' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'cron-chart (left only)' })).toBeInTheDocument();
    });

    it('uses the singular for one changed line', async () => {
      (instanceService.compareInstances as ReturnType<typeof vi.fn>).mockResolvedValue({
        ...mockCompareResponse,
        charts: [{ chart_name: 'one', left_values: 'a: 1\n', right_values: 'a: 1\nb: 2\n', has_differences: true }],
      });
      open();
      expect(await screen.findByRole('tab', { name: 'one (1 change)' })).toBeInTheDocument();
    });

    it('counts a chart with empty values on one side as on both sides', async () => {
      (instanceService.compareInstances as ReturnType<typeof vi.fn>).mockResolvedValue({
        ...mockCompareResponse,
        charts: [{ chart_name: 'blank', left_values: '', right_values: 'a: 1\n', has_differences: true }],
      });
      open();
      expect(await screen.findByRole('tab', { name: 'blank (1 change)' })).toBeInTheDocument();
    });

    it('names both stacks above the one-column diff', async () => {
      open();
      expect(await screen.findByText('Left: Instance Alpha · Right: Instance Beta')).toBeInTheDocument();
    });

    it('drops the old result when a picker changes', async () => {
      const user = userEvent.setup({ delay: null });
      open();
      await screen.findByTestId('diff-viewer');
      await user.click(screen.getByLabelText('Left'));
      await user.click(await screen.findByRole('option', { name: /Instance Beta/ }));
      expect(screen.queryByTestId('diff-viewer')).not.toBeInTheDocument();
      expect(screen.getByText('Pick two stacks to compare')).toBeInTheDocument();
    });

    it('selects the chart in the URL', async () => {
      open('&chart=backend-chart');
      expect(await screen.findByRole('tab', { name: /backend-chart/ })).toHaveAttribute('aria-selected', 'true');
    });

    it('selects the first chart for an unknown chart in the URL', async () => {
      open('&chart=gone');
      expect(await screen.findByRole('tab', { name: /frontend-chart/ })).toHaveAttribute('aria-selected', 'true');
    });

    it('writes the selected chart to the URL', async () => {
      const user = userEvent.setup({ delay: null });
      open();
      await user.click(await screen.findByRole('tab', { name: /backend-chart/ }));
      expect(screen.getByTestId('location')).toHaveTextContent('chart=backend-chart');
      expect(screen.getByTestId('location')).toHaveTextContent('left=inst-1');
    });

    it('shows one column with only the changed lines, and a switch shows the unchanged lines', async () => {
      const user = userEvent.setup({ delay: null });
      open();
      const viewer = await screen.findByTestId('diff-viewer');
      expect(viewer).toHaveAttribute('data-split', 'false');
      expect(viewer).toHaveAttribute('data-diff-only', 'true');
      expect(screen.getByText(/shared values, then chart defaults, then stack overrides, then locked template values/)).toBeInTheDocument();
      await user.click(screen.getByRole('switch', { name: 'Show unchanged lines' }));
      expect(screen.getByTestId('diff-viewer')).toHaveAttribute('data-diff-only', 'false');
    });
  });

  describe('Team (#120)', () => {
    const open = () => renderCompare(['/stack-instances/compare?left=inst-1&right=inst-2']);

    it('shows the team of each side next to the owner', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        { ...mockInstances[0], team_id: 't-a', team_name: 'Alpha' },
        { ...mockInstances[1], team_id: 't-b', team_name: 'Beta' },
      ]);
      open();
      expect((await screen.findByText('Alpha')).closest('.MuiChip-root')).toHaveTextContent('Team: Alpha');
      expect(screen.getByText('Beta').closest('.MuiChip-root')).toHaveTextContent('Team: Beta');
    });

    it('shows no team badge for a side without a team', async () => {
      (instanceService.listAll as ReturnType<typeof vi.fn>).mockResolvedValue([
        { ...mockInstances[0], team_id: 't-a', team_name: 'Alpha' },
        mockInstances[1],
      ]);
      open();
      expect(await screen.findByText('Alpha')).toBeInTheDocument();
      expect(screen.getAllByText(/^Team:/)).toHaveLength(1);
    });
  });

  it('shows error alert when comparison fails', async () => {
    (instanceService.compareInstances as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Server error'));
    const user = userEvent.setup({ delay: null });
    renderCompare();

    await waitFor(() => {
      expect(screen.getByLabelText('Left')).toBeInTheDocument();
    });

    // Select instances
    const leftInput = screen.getByLabelText('Left');
    await user.click(leftInput);
    await user.type(leftInput, 'Alpha');
    const alphaOption = await screen.findByRole('option', { name: /Instance Alpha/ });
    await user.click(alphaOption);

    const rightInput = screen.getByLabelText('Right');
    await user.click(rightInput);
    await user.type(rightInput, 'Beta');
    const betaOption = await screen.findByRole('option', { name: /Instance Beta/ });
    await user.click(betaOption);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Compare' })).toBeEnabled();
    });
    await user.click(screen.getByRole('button', { name: 'Compare' }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/failed to compare/i);
    });
  });

  it('shows loading spinner during comparison', async () => {
    (instanceService.compareInstances as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    const user = userEvent.setup({ delay: null });
    renderCompare();

    await waitFor(() => {
      expect(screen.getByLabelText('Left')).toBeInTheDocument();
    });

    const leftInput = screen.getByLabelText('Left');
    await user.click(leftInput);
    await user.type(leftInput, 'Alpha');
    const alphaOption = await screen.findByRole('option', { name: /Instance Alpha/ });
    await user.click(alphaOption);

    const rightInput = screen.getByLabelText('Right');
    await user.click(rightInput);
    await user.type(rightInput, 'Beta');
    const betaOption = await screen.findByRole('option', { name: /Instance Beta/ });
    await user.click(betaOption);

    // Auto-trigger fires once both IDs are set; compareInstances never resolves so
    // comparing stays true and the spinner remains visible — no button click needed.
    await waitFor(() => {
      expect(screen.getByRole('progressbar')).toBeInTheDocument();
    });
  });
});
