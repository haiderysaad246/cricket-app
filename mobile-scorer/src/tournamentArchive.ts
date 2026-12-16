import type { Match, Player, Team, Tournament } from "./domain";

export const TOURNAMENT_ARCHIVE_FORMAT = "cricket-offline-tournament";
export const TOURNAMENT_ARCHIVE_VERSION = 1;

export interface TournamentArchive {
  format: typeof TOURNAMENT_ARCHIVE_FORMAT;
  version: typeof TOURNAMENT_ARCHIVE_VERSION;
  exportedAt: string;
  tournament: Tournament;
  players: Player[];
  teams: Team[];
  matches: Match[];
}

export function createTournamentArchive(
  tournament: Tournament,
  players: Player[],
  teams: Team[],
  matches: Match[],
): TournamentArchive {
  return {
    format: TOURNAMENT_ARCHIVE_FORMAT,
    version: TOURNAMENT_ARCHIVE_VERSION,
    exportedAt: new Date().toISOString(),
    tournament: structuredClone(tournament),
    players: structuredClone(players),
    teams: structuredClone(teams),
    matches: structuredClone(
      matches
        .filter((match) => match.tournamentId === tournament._id)
        .sort(
          (a, b) =>
            (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0),
        ),
    ),
  };
}
