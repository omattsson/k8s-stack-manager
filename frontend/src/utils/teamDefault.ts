import type { Team } from '../types';

/** The team that POST /stack-instances picks when `team_id` is omitted (#120). '' is no team. */
export const defaultTeamId = (defTeamId: string | undefined, teams: Team[], myTeams: Team[]): string => {
  if (defTeamId && teams.some((t) => t.id === defTeamId)) return defTeamId;
  return myTeams.length === 1 ? myTeams[0].id : '';
};
