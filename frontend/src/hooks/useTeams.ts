import { useEffect, useState } from 'react';
import { teamService } from '../api/client';
import type { Team } from '../types';

export interface TeamLists {
  /** All teams. null: not loaded yet, or the request failed (a server without teams, #120). */
  teams: Team[] | null;
  /** Teams of the user. [] when `mine` is false. null: not loaded yet, or the request failed. */
  myTeams: Team[] | null;
  /** True when both lists loaded and at least one team exists. */
  showTeam: boolean;
  /** True from the start of a load until both requests settle. */
  loading: boolean;
}

interface Options {
  /** Load only while true. Each change to true, and each change of `mine`, loads the lists again. Default true. */
  enabled?: boolean;
  /** Load the teams of the user too. Default true. */
  mine?: boolean;
}

interface State {
  teams: Team[] | null;
  myTeams: Team[] | null;
  settled: boolean;
  /** The `mine` option of the load. */
  mine: boolean;
}

const EMPTY: State = { teams: null, myTeams: null, settled: false, mine: true };

/** Loads the team lists of the team field (#120). A failed request gives null, not an error (for example on a server without teams). */
export function useTeams({ enabled = true, mine = true }: Options = {}): TeamLists {
  const [state, setState] = useState<State>(EMPTY);

  useEffect(() => {
    if (!enabled) return;
    let stale = false;
    Promise.all([
      teamService.list().catch(() => null),
      mine ? teamService.listMine().catch(() => null) : Promise.resolve<Team[]>([]),
    ]).then(([teams, myTeams]) => {
      if (!stale) setState({ teams, myTeams, settled: true, mine });
    });
    return () => {
      stale = true;
      setState(EMPTY);
    };
  }, [enabled, mine]);

  // The state of an earlier load (other `mine`, or before a disable) is not shown for one render.
  const ready = enabled && state.settled && state.mine === mine;
  const { teams, myTeams } = ready ? state : EMPTY;
  return {
    teams,
    myTeams,
    showTeam: teams !== null && myTeams !== null && teams.length > 0,
    loading: enabled && !ready,
  };
}
