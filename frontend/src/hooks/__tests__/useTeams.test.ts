import { useEffect } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useTeams } from '../useTeams';
import type { Team } from '../../types';

vi.mock('../../api/client', () => ({
  teamService: {
    list: vi.fn(),
    listMine: vi.fn(),
  },
}));

import { teamService } from '../../api/client';

const list = teamService.list as ReturnType<typeof vi.fn>;
const listMine = teamService.listMine as ReturnType<typeof vi.fn>;

const team = (id: string): Team => ({
  id,
  name: `Team ${id}`,
  description: '',
  created_at: '2030-01-01T00:00:00Z',
  updated_at: '2030-01-01T00:00:00Z',
});

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

afterEach(() => {
  list.mockReset();
  listMine.mockReset();
});

describe('useTeams', () => {
  it('loads both lists and shows the team field', async () => {
    list.mockResolvedValue([team('a'), team('b')]);
    listMine.mockResolvedValue([team('a')]);
    const { result } = renderHook(() => useTeams());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.teams).toEqual([team('a'), team('b')]);
    expect(result.current.myTeams).toEqual([team('a')]);
    expect(result.current.showTeam).toBe(true);
  });

  it('gives null teams and hides the field when the list request fails', async () => {
    list.mockRejectedValue(new Error('404'));
    listMine.mockResolvedValue([]);
    const { result } = renderHook(() => useTeams());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.teams).toBeNull();
    expect(result.current.showTeam).toBe(false);
  });

  it('gives null myTeams and hides the field when the own-teams request fails', async () => {
    list.mockResolvedValue([team('a')]);
    listMine.mockRejectedValue(new Error('500'));
    const { result } = renderHook(() => useTeams());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.myTeams).toBeNull();
    expect(result.current.showTeam).toBe(false);
  });

  it('hides the field when the server has no teams', async () => {
    list.mockResolvedValue([]);
    listMine.mockResolvedValue([]);
    const { result } = renderHook(() => useTeams());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.teams).toEqual([]);
    expect(result.current.showTeam).toBe(false);
  });

  it('does not load the own teams with mine false', async () => {
    list.mockResolvedValue([team('a')]);
    const { result } = renderHook(() => useTeams({ mine: false }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(listMine).not.toHaveBeenCalled();
    expect(result.current.myTeams).toEqual([]);
    expect(result.current.showTeam).toBe(true);
  });

  it('sends no request while disabled', () => {
    const { result } = renderHook(() => useTeams({ enabled: false }));
    expect(list).not.toHaveBeenCalled();
    expect(listMine).not.toHaveBeenCalled();
    expect(result.current.teams).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it('resets to null and loads again when it is enabled again', async () => {
    list.mockResolvedValueOnce([team('a')]);
    listMine.mockResolvedValueOnce([]);
    const { result, rerender } = renderHook(({ enabled }) => useTeams({ enabled }), { initialProps: { enabled: true } });
    await waitFor(() => expect(result.current.teams).toEqual([team('a')]));

    rerender({ enabled: false });
    const second = deferred<Team[]>();
    list.mockReturnValueOnce(second.promise);
    listMine.mockResolvedValueOnce([]);
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.teams).toBeNull());
    expect(result.current.loading).toBe(true);

    await act(async () => { second.resolve([team('b')]); });
    await waitFor(() => expect(result.current.teams).toEqual([team('b')]));
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('never renders the old lists as loaded after it is enabled again', async () => {
    list.mockResolvedValueOnce([team('a')]);
    listMine.mockResolvedValueOnce([]);
    const renders: { teams: Team[] | null; loading: boolean }[] = [];
    const { result, rerender } = renderHook(
      ({ enabled }) => {
        const r = useTeams({ enabled });
        // Committed renders only: a render that React discards is never shown.
        useEffect(() => {
          renders.push({ teams: r.teams, loading: r.loading });
        });
        return r;
      },
      { initialProps: { enabled: true } },
    );
    await waitFor(() => expect(result.current.teams).toEqual([team('a')]));

    rerender({ enabled: false });
    list.mockReturnValueOnce(deferred<Team[]>().promise);
    listMine.mockResolvedValueOnce([]);
    const before = renders.length;
    rerender({ enabled: true });
    expect(renders.slice(before).every((r) => r.teams === null && r.loading)).toBe(true);
  });

  it('keeps the loaded lists while disabled', async () => {
    list.mockResolvedValue([team('a')]);
    listMine.mockResolvedValue([]);
    const { result, rerender } = renderHook(({ enabled }) => useTeams({ enabled }), { initialProps: { enabled: true } });
    await waitFor(() => expect(result.current.showTeam).toBe(true));
    rerender({ enabled: false });
    expect(result.current.teams).toEqual([team('a')]);
    expect(result.current.showTeam).toBe(true);
    expect(result.current.loading).toBe(false);
  });

  it('never renders the old lists as loaded after mine changes', async () => {
    list.mockResolvedValue([team('a')]);
    listMine.mockResolvedValue([team('a')]);
    const renders: { teams: Team[] | null; loading: boolean }[] = [];
    const { result, rerender } = renderHook(
      ({ mine }) => {
        const r = useTeams({ mine });
        useEffect(() => {
          renders.push({ teams: r.teams, loading: r.loading });
        });
        return r;
      },
      { initialProps: { mine: true } },
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    list.mockReturnValue(deferred<Team[]>().promise);
    const before = renders.length;
    rerender({ mine: false });
    expect(renders.slice(before).every((r) => r.teams === null && r.loading)).toBe(true);
  });

  it('ignores a response that arrives after the hook is disabled', async () => {
    const late = deferred<Team[]>();
    list.mockReturnValue(late.promise);
    listMine.mockResolvedValue([]);
    const { result, rerender } = renderHook(({ enabled }) => useTeams({ enabled }), { initialProps: { enabled: true } });
    rerender({ enabled: false });
    await act(async () => { late.resolve([team('a')]); });
    expect(result.current.teams).toBeNull();
  });

  it('stays loading until both requests settle', async () => {
    const mine = deferred<Team[]>();
    list.mockResolvedValue([team('a')]);
    listMine.mockReturnValue(mine.promise);
    const { result } = renderHook(() => useTeams());
    await act(async () => { await Promise.resolve(); });
    expect(result.current.loading).toBe(true);
    expect(result.current.teams).toBeNull();

    await act(async () => { mine.resolve([team('a')]); });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.teams).toEqual([team('a')]);
  });
});
