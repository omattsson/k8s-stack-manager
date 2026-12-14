import type { Team } from '../types';

/** The team that POST /stack-instances picks when `team_id` is omitted (#120). '' is no team. */
export const defaultTeamId = (defTeamId: string | undefined, teams: Team[], myTeams: Team[]): string => {
  // MySQL compares IDs without case; return the stored spelling, as the backend does.
  const own = defTeamId ? teams.find((t) => t.id.toLowerCase() === defTeamId.toLowerCase()) : undefined;
  if (own) return own.id;
  return myTeams.length === 1 ? myTeams[0].id : '';
};
