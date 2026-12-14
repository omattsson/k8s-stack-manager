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
  /** True from the start of a load until both requests settle. Not while disabled. */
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
}

const EMPTY: State = { teams: null, myTeams: null, settled: false };

/** Loads the team lists of the team field (#120). A failed request gives null, not an error (for example on a server without teams). */
export function useTeams({ enabled = true, mine = true }: Options = {}): TeamLists {
  const [state, setState] = useState<State>(EMPTY);
  const [prev, setPrev] = useState({ enabled, mine });

  // A new load starts: drop the lists of the last one in this render, so no render shows them
  // as loaded. While disabled the lists stay, so a closing dialog does not change in its exit
  // transition.
  if (prev.enabled !== enabled || prev.mine !== mine) {
    setPrev({ enabled, mine });
    if (enabled) setState(EMPTY);
  }

  useEffect(() => {
    if (!enabled) return;
    let stale = false;
    Promise.all([
      teamService.list().catch(() => null),
      mine ? teamService.listMine().catch(() => null) : Promise.resolve<Team[]>([]),
    ]).then(([teams, myTeams]) => {
      if (!stale) setState({ teams, myTeams, settled: true });
    });
    return () => {
      stale = true;
    };
  }, [enabled, mine]);

  return {
    teams: state.teams,
    myTeams: state.myTeams,
    showTeam: state.teams !== null && state.myTeams !== null && state.teams.length > 0,
    loading: enabled && !state.settled,
  };
}
