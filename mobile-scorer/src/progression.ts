import type { Match, Player, Team, Tournament } from "./domain";
import { createMatch } from "./helpers";
import { computePointsTable } from "./stats";

function resolveWinner(
  match: Match | undefined,
  matchesById: Map<string, Match>,
  visited = new Set<string>(),
): "team1" | "team2" | null {
  if (!match || visited.has(match._id)) return null;
  visited.add(match._id);
  if (match.winnerKey) return match.winnerKey;
  if (match.result !== "Match Tied" || !match.superOverMatchId) return null;
  return resolveWinner(matchesById.get(match.superOverMatchId), matchesById, visited);
}

export function createAutomaticPlayoffMatches(
  tournament: Tournament,
  matches: Match[],
  teams: Team[],
  players: Player[],
): Match[] {
  const tournamentMatches = matches.filter((match) => match.tournamentId === tournament._id);
  const fixtures = tournamentMatches.filter(
    (match) => match.stage === "fixture" && !match.isTemporary,
  );
  const semifinals = tournamentMatches.filter((match) => match.stage === "semifinal");
  const finals = tournamentMatches.filter((match) => match.stage === "final");
  const table = computePointsTable(matches, teams, tournament._id);
  const qualified = table.filter((team) => team.played > 0 && team.id);
  const overs = tournament.overs || fixtures[0]?.overs || 6;

  if (
    fixtures.length > 0 &&
    fixtures.every((match) => match.status === "completed") &&
    semifinals.length === 0 &&
    finals.length === 0
  ) {
    const makeMatch = (team1Rank: number, team2Rank: number) => {
      const team1 = teams.find((team) => team._id === qualified[team1Rank]?.id);
      const team2 = teams.find((team) => team._id === qualified[team2Rank]?.id);
      if (!team1 || !team2) return null;
      return createMatch(tournament, team1, team2, players, "team1", {
        stage: "semifinal",
        overs,
      });
    };

    if (qualified.length >= 6) {
      return [makeMatch(0, 3), makeMatch(1, 2)].filter(
        (match): match is Match => match !== null,
      );
    }
    if (qualified.length >= 4) {
      const semifinal = makeMatch(1, 2);
      return semifinal ? [semifinal] : [];
    }
    return [];
  }

  if (
    semifinals.length === 0 ||
    finals.length > 0 ||
    !semifinals.every((match) => match.status === "completed")
  ) {
    return [];
  }

  const matchesById = new Map(tournamentMatches.map((match) => [match._id, match]));
  const winners = semifinals.map((match) => {
    const winner = resolveWinner(match, matchesById);
    if (!winner) return null;
    return winner === "team1" ? match.team1TeamId ?? null : match.team2TeamId ?? null;
  });
  if (winners.some((id) => !id)) return [];

  let finalTeamIds: [string, string] | null = null;
  if (qualified.length >= 6 && semifinals.length === 2) {
    finalTeamIds = [winners[0]!, winners[1]!];
  } else if (qualified.length >= 4 && qualified.length <= 5 && semifinals.length === 1) {
    const topTeamId = qualified[0].id;
    if (topTeamId) finalTeamIds = [topTeamId, winners[0]!];
  }
  if (!finalTeamIds) return [];

  const team1 = teams.find((team) => team._id === finalTeamIds![0]);
  const team2 = teams.find((team) => team._id === finalTeamIds![1]);
  if (!team1 || !team2) return [];
  return [
    createMatch(tournament, team1, team2, players, "team1", {
      stage: "final",
      overs,
    }),
  ];
}
