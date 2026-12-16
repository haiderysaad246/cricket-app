import type {
  ArchivedPlayerTournamentStats,
  Match,
  Player,
  Team,
  Tournament,
} from "./domain";
import { computeMVP, computeSessionMVP, getMatchMVPs } from "./mvp";

export interface PointsRow {
  key: string;
  id: string | null;
  name: string;
  logo: string | null;
  played: number;
  wins: number;
  losses: number;
  ties: number;
  runsFor: number;
  ballsFaced: number;
  runsAgainst: number;
  ballsBowled: number;
  points: number;
  netRuns: number;
  nrr: number;
}

export function computePointsTable(
  allMatches: Match[],
  allTeams: Team[],
  tournamentId: string | null = null,
): PointsRow[] {
  const matches = allMatches.filter(
    (m) =>
      m.status === "completed" &&
      m.stage !== "superover" &&
      !m.isTemporary &&
      (!tournamentId || m.tournamentId === tournamentId),
  );

  const teamsByName = new Map(allTeams.map((t) => [t.name, t]));
  const teamsById = new Map(allTeams.map((t) => [String(t._id), t]));
  const tournamentTeamKeys = new Set<string>();

  if (tournamentId) {
    const tournamentMatches = allMatches.filter(
      (m) =>
        m.tournamentId === tournamentId &&
        m.stage !== "superover" &&
        !m.isTemporary,
    );
    for (const match of tournamentMatches) {
      for (const [teamKey, teamIdKey] of [
        ["team1", "team1TeamId"],
        ["team2", "team2TeamId"],
      ] as const) {
        const teamId = match[teamIdKey];
        const teamName = match[teamKey]?.name;
        const team = teamId
          ? teamsById.get(String(teamId))
          : teamsByName.get(teamName);
        if (team) tournamentTeamKeys.add(String(team._id));
        else if (teamId) tournamentTeamKeys.add(String(teamId));
        else if (teamName) tournamentTeamKeys.add(teamName);
      }
    }
  }

  const stats = new Map<
    string,
    Omit<PointsRow, "key" | "points" | "netRuns" | "nrr">
  >();

  const ensureTeam = (
    key: string,
    id: string | null,
    name: string,
    logo: string | null,
  ) => {
    if (!stats.has(key)) {
      stats.set(key, {
        id: id || null,
        name: name || "Unknown",
        logo: logo || null,
        played: 0,
        wins: 0,
        losses: 0,
        ties: 0,
        runsFor: 0,
        ballsFaced: 0,
        runsAgainst: 0,
        ballsBowled: 0,
      });
    }
    const obj = stats.get(key)!;
    if (logo) obj.logo = logo;
    return obj;
  };

  allTeams.forEach((t) => {
    ensureTeam(String(t._id), String(t._id), t.name, t.logo ?? null);
  });

  for (const m of matches) {
    const team1Doc = m.team1TeamId
      ? teamsById.get(String(m.team1TeamId)) ?? null
      : teamsByName.get(m.team1.name) ?? null;
    const team2Doc = m.team2TeamId
      ? teamsById.get(String(m.team2TeamId)) ?? null
      : teamsByName.get(m.team2.name) ?? null;

    const team1Name = team1Doc ? team1Doc.name || m.team1.name : m.team1.name;
    const team2Name = team2Doc ? team2Doc.name || m.team2.name : m.team2.name;
    const team1Logo = team1Doc ? team1Doc.logo ?? null : null;
    const team2Logo = team2Doc ? team2Doc.logo ?? null : null;

    const t1KeyFinal = team1Doc
      ? String(team1Doc._id)
      : m.team1TeamId
      ? String(m.team1TeamId)
      : team1Name;
    const t2KeyFinal = team2Doc
      ? String(team2Doc._id)
      : m.team2TeamId
      ? String(m.team2TeamId)
      : team2Name;

    const team1 = ensureTeam(
      t1KeyFinal,
      team1Doc ? String(team1Doc._id) : null,
      team1Name,
      team1Logo,
    );
    const team2 = ensureTeam(
      t2KeyFinal,
      team2Doc ? String(team2Doc._id) : null,
      team2Name,
      team2Logo,
    );

    team1.played += 1;
    team2.played += 1;

    if (m.winnerKey === "team1") {
      team1.wins += 1;
      team2.losses += 1;
    } else if (m.winnerKey === "team2") {
      team2.wins += 1;
      team1.losses += 1;
    } else {
      team1.ties += 1;
      team2.ties += 1;
    }

    const t1Runs = m.team1.totalRuns || 0;
    const t2Runs = m.team2.totalRuns || 0;
    const allOut = (team: Match["team1"]) =>
      (team.wickets || 0) >= Math.max(0, (team.batting?.length || 0) - 1);
    const t1Balls =
      m.team1.endedEarly || allOut(m.team1)
        ? m.overs * 6
        : m.team1.legalBalls || 0;
    const t2Balls =
      m.team2.endedEarly || allOut(m.team2)
        ? m.overs * 6
        : m.team2.legalBalls || 0;

    team1.runsFor += t1Runs;
    team1.ballsFaced += t1Balls;
    team1.runsAgainst += t2Runs;
    team1.ballsBowled += t2Balls;

    team2.runsFor += t2Runs;
    team2.ballsFaced += t2Balls;
    team2.runsAgainst += t1Runs;
    team2.ballsBowled += t1Balls;
  }

  const table: PointsRow[] = Array.from(stats.entries())
    .filter(([key]) => !tournamentId || tournamentTeamKeys.has(key))
    .map(([key, t]) => {
      const points = t.wins * 2 + t.ties * 1;
      const oversFaced = t.ballsFaced / 6;
      const oversBowled = t.ballsBowled / 6;
      const nrr =
        (oversFaced > 0 ? t.runsFor / oversFaced : 0) -
        (oversBowled > 0 ? t.runsAgainst / oversBowled : 0);
      return {
        key,
        ...t,
        points,
        netRuns: t.runsFor - t.runsAgainst,
        nrr: Number.isFinite(nrr) ? Number(nrr.toFixed(3)) : 0,
      };
    });

  table.sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.nrr !== a.nrr) return b.nrr - a.nrr;
    return b.wins - a.wins;
  });

  return table;
}

export interface SessionPlayerStat {
  id: string;
  name: string;
  image?: string | null;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  dismissals: number;
  highestScore: number;
  highestScoreBalls: number;
  wickets: number;
  ballsBowled: number;
  runsConceded: number;
  wideCount: number;
  noBallCount: number;
  catches: number;
  mvpPts: number;
  matchMvpCount: number;
  battingMvpPts: number;
  bowlingMvpPts: number;
  fieldingMvpPts: number;
}

function parseCatcher(
  text: string | null | undefined,
  fieldingRoster: Match["team1"]["bowling"],
) {
  if (!text || !text.startsWith("c ")) return null;
  const m = text.match(/^c (.+?) b /);
  if (!m) return null;
  return fieldingRoster.find((r) => r.name === m[1]) || null;
}

export function aggregateSessionPlayers(
  matches: Match[],
  allPlayers: Player[] = [],
): SessionPlayerStat[] {
  const imageMap = new Map(allPlayers.map((p) => [p._id, p.image ?? null]));
  const players = new Map<string, SessionPlayerStat>();

  const bucket = (
    id: string,
    name: string,
    image?: string | null,
  ): SessionPlayerStat => {
    const key = String(id);
    if (!players.has(key)) {
      players.set(key, {
        id: key,
        name,
        image: imageMap.get(key) ?? image ?? null,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        dismissals: 0,
        highestScore: 0,
        highestScoreBalls: 0,
        wickets: 0,
        ballsBowled: 0,
        runsConceded: 0,
        wideCount: 0,
        noBallCount: 0,
        catches: 0,
        mvpPts: 0,
        matchMvpCount: 0,
        battingMvpPts: 0,
        bowlingMvpPts: 0,
        fieldingMvpPts: 0,
      });
    }
    return players.get(key)!;
  };

  matches.forEach((match) => {
    if (match.status !== "completed") return;
    (["team1", "team2"] as const).forEach((key) => {
      const team = match[key];
      if (!team) return;
      (team.batting || []).forEach((row) => {
        if (row.status === "yet_to_bat" || !row.id) return;
        const p = bucket(row.id, row.name, row.image);
        p.runs += row.runs || 0;
        p.balls += row.balls || 0;
        p.fours += row.fours || 0;
        p.sixes += row.sixes || 0;
        if ((row.runs || 0) > p.highestScore) {
          p.highestScore = row.runs || 0;
          p.highestScoreBalls = row.balls || 0;
        }
        if (row.status === "out") {
          p.dismissals += 1;
          const catcher = parseCatcher(row.dismissalText, team.bowling || []);
          if (catcher && catcher.id) {
            bucket(catcher.id, catcher.name, catcher.image).catches += 1;
          }
        }
      });
      (team.bowling || []).forEach((row) => {
        if (!row.id || (!row.balls && !row.runs && !row.wickets)) return;
        const p = bucket(row.id, row.name, row.image);
        p.wickets += row.wickets || 0;
        p.ballsBowled += row.balls || 0;
        p.runsConceded += row.runs || 0;
      });
    });

    (match.ballEvents || []).forEach((event) => {
      if (!event || !event.payload || !event.innings || !event.bowler) return;
      const payload = event.payload;
      const isWide =
        payload.type === "wide" ||
        (payload.type === "out" && payload.isWide === true);
      const isNoBall =
        payload.type === "noball" ||
        (payload.type === "out" && payload.isNoBall === true);
      if (!isWide && !isNoBall) return;
      const bowlingTeam = match[event.innings];
      const bowler = (bowlingTeam?.bowling || []).find(
        (row) => row.name === event.bowler,
      );
      if (!bowler || !bowler.id) return;
      const p = bucket(bowler.id, bowler.name, bowler.image);
      if (isWide) p.wideCount += 1;
      if (isNoBall) p.noBallCount += 1;
    });

    try {
      const ranked = computeMVP(match);
      ranked.forEach((mp) => {
        const p = bucket(mp.id, mp.name, mp.image);
        p.mvpPts += mp.totalPts;
      });
      getMatchMVPs(match, ranked).forEach((matchMvp) => {
        bucket(matchMvp.id, matchMvp.name, matchMvp.image).matchMvpCount += 1;
      });
    } catch {
      // skip malformed match
    }
  });

  try {
    const session = new Map(
      computeSessionMVP(matches).map((s) => [s.id, s]),
    );
    players.forEach((p, id) => {
      const s = session.get(id);
      p.mvpPts = s ? s.totalPts : 0;
      p.matchMvpCount = s ? s.matchMvpCount : 0;
      p.battingMvpPts = s ? s.battingPts : 0;
      p.bowlingMvpPts = s ? s.bowlingPts : 0;
      p.fieldingMvpPts = s ? s.fieldingPts : 0;
    });
  } catch {
    // keep per-match totals if session calculation fails
  }

  return Array.from(players.values());
}

export interface SessionStatColumn {
  header: string;
  value: (p: SessionPlayerStat) => string | number;
}

export interface SessionStatDef {
  title: string;
  unit: string;
  filter: (p: SessionPlayerStat) => boolean;
  sort: (a: SessionPlayerStat, b: SessionPlayerStat) => number;
  value: (p: SessionPlayerStat) => string | number;
  leadingColumns?: SessionStatColumn[];
  extraColumns?: SessionStatColumn[];
}

export type SessionStatKind =
  | "matches"
  | "mvp"
  | "runs"
  | "highestscore"
  | "sixes"
  | "fours"
  | "wickets"
  | "runsconceded"
  | "leastconceded"
  | "extras"
  | "catches"
  | "average"
  | "strikerate"
  | "economy";

const MIN_BALLS_FACED = 6;
const MIN_BALLS_BOWLED = 6;
export const fmtStatNum = (n: number) => String(Math.round(n * 100) / 100);

export const SESSION_STAT_DEFS: Record<
  Exclude<SessionStatKind, "matches">,
  SessionStatDef
> = {
  mvp: {
    title: "MVP Leaderboard",
    unit: "Pts",
    filter: (p) => p.mvpPts !== 0 || p.matchMvpCount > 0,
    sort: (a, b) =>
      b.mvpPts - a.mvpPts || b.matchMvpCount - a.matchMvpCount,
    value: (p) => fmtStatNum(p.mvpPts),
  },
  runs: {
    title: "Most Runs",
    unit: "Runs",
    filter: (p) => p.runs > 0,
    sort: (a, b) => b.runs - a.runs,
    value: (p) => p.runs,
    leadingColumns: [{ header: "Balls Faced", value: (p) => p.balls }],
  },
  highestscore: {
    title: "Highest Individual Batting Score",
    unit: "Runs",
    filter: (p) => p.highestScore > 0,
    sort: (a, b) => b.highestScore - a.highestScore,
    value: (p) => p.highestScore,
    extraColumns: [
      { header: "Balls Faced", value: (p) => p.highestScoreBalls },
    ],
  },
  sixes: {
    title: "Most Sixes",
    unit: "Sixes",
    filter: (p) => p.sixes > 0,
    sort: (a, b) => b.sixes - a.sixes,
    value: (p) => p.sixes,
  },
  fours: {
    title: "Most Fours",
    unit: "Fours",
    filter: (p) => p.fours > 0,
    sort: (a, b) => b.fours - a.fours,
    value: (p) => p.fours,
  },
  wickets: {
    title: "Most Wickets",
    unit: "Wkts",
    filter: (p) => p.wickets > 0,
    sort: (a, b) => b.wickets - a.wickets,
    value: (p) => p.wickets,
  },
  runsconceded: {
    title: "Most Runs Conceded by Bowlers (including wides and no-balls)",
    unit: "Runs",
    filter: (p) => p.runsConceded > 0,
    sort: (a, b) => b.runsConceded - a.runsConceded,
    value: (p) => p.runsConceded,
    extraColumns: [
      {
        header: "Overs",
        value: (p) => `${Math.floor(p.ballsBowled / 6)}.${p.ballsBowled % 6}`,
      },
      { header: "Wkts", value: (p) => p.wickets },
    ],
  },
  leastconceded: {
    title: "Least Runs Conceded by Bowlers",
    unit: "Runs",
    filter: (p) => p.ballsBowled > 0,
    sort: (a, b) =>
      a.runsConceded - b.runsConceded || b.ballsBowled - a.ballsBowled,
    value: (p) => p.runsConceded,
    extraColumns: [{ header: "Balls Bowled", value: (p) => p.ballsBowled }],
  },
  extras: {
    title: "Most Extras by Bowlers",
    unit: "Extras",
    filter: (p) => p.wideCount + p.noBallCount > 0,
    sort: (a, b) =>
      b.wideCount + b.noBallCount - (a.wideCount + a.noBallCount),
    value: (p) => p.wideCount + p.noBallCount,
    extraColumns: [
      { header: "Wides", value: (p) => p.wideCount },
      { header: "No Balls", value: (p) => p.noBallCount },
    ],
  },
  catches: {
    title: "Most Catches",
    unit: "Catches",
    filter: (p) => p.catches > 0,
    sort: (a, b) => b.catches - a.catches,
    value: (p) => p.catches,
  },
  average: {
    title: "Best Batting Average",
    unit: "Avg",
    filter: (p) => p.dismissals > 0 && p.balls >= MIN_BALLS_FACED,
    sort: (a, b) => b.runs / b.dismissals - a.runs / a.dismissals,
    value: (p) => fmtStatNum(p.runs / p.dismissals),
  },
  strikerate: {
    title: "Best Strike Rate",
    unit: "SR",
    filter: (p) => p.balls >= MIN_BALLS_FACED,
    sort: (a, b) => b.runs / b.balls - a.runs / a.balls,
    value: (p) => fmtStatNum((p.runs / p.balls) * 100),
  },
  economy: {
    title: "Best Bowling Economy",
    unit: "Econ",
    filter: (p) => p.ballsBowled >= MIN_BALLS_BOWLED,
    sort: (a, b) =>
      a.runsConceded / (a.ballsBowled / 6) -
      b.runsConceded / (b.ballsBowled / 6),
    value: (p) => fmtStatNum(p.runsConceded / (p.ballsBowled / 6)),
  },
};

export interface PlayerProfileStats {
  matchMvpCount: number;
  turfMvpCount: number;
  turfStats: {
    batting: {
      runs: number;
      matches: number;
      innings: number;
      ballsFaced: number;
      dots: number;
      fours: number;
      sixes: number;
      timesOut: number;
      highest: number;
      highestBalls: number;
      average: number;
      strikeRate: number;
    };
    bowling: {
      wickets: number;
      maidens: number;
      hatTricks: number;
      innings: number;
      noBalls: number;
      overs: string;
      wideRuns: number;
      ballsBowled: number;
      runsConceded: number;
      dots: number;
      average: number;
      economyRate: number;
      strikeRate: number;
    };
  };
}

export function computePlayerProfileStats(
  playerId: string,
  allMatches: Match[],
  tournaments: Tournament[],
  player?: Player,
): PlayerProfileStats {
  let runs = 0;
  let matches = 0;
  let batInnings = 0;
  let ballsFaced = 0;
  let batDots = 0;
  let fours = 0;
  let sixes = 0;
  let highest = 0;
  let highestBalls = 0;
  let timesOut = 0;

  let wickets = 0;
  let maidens = 0;
  let hatTricks = 0;
  let bowlInnings = 0;
  let noBalls = 0;
  let wideRuns = 0;
  let ballsBowled = 0;
  let runsConceded = 0;
  let bowlDots = 0;
  const archived: Record<string, ArchivedPlayerTournamentStats> =
    player?.archivedTurfStats ?? {};
  let matchMvpCount = 0;
  let turfMvpCount = 0;
  for (const summary of Object.values(archived)) {
    matchMvpCount += summary.matchMvpCount;
    turfMvpCount += summary.turfMvpCount;
    runs += summary.batting.runs;
    matches += summary.batting.matches;
    batInnings += summary.batting.innings;
    ballsFaced += summary.batting.ballsFaced;
    batDots += summary.batting.dots;
    fours += summary.batting.fours;
    sixes += summary.batting.sixes;
    timesOut += summary.batting.timesOut;
    if (
      summary.batting.highest > highest ||
      (summary.batting.highest === highest &&
        highest > 0 &&
        summary.batting.highestBalls < highestBalls)
    ) {
      highest = summary.batting.highest;
      highestBalls = summary.batting.highestBalls;
    }
    wickets += summary.bowling.wickets;
    maidens += summary.bowling.maidens;
    hatTricks += summary.bowling.hatTricks;
    bowlInnings += summary.bowling.innings;
    noBalls += summary.bowling.noBalls;
    wideRuns += summary.bowling.wideRuns;
    ballsBowled += summary.bowling.ballsBowled;
    runsConceded += summary.bowling.runsConceded;
    bowlDots += summary.bowling.dots;
  }

  const pid = String(playerId);

  for (const match of allMatches) {
    if (match.status !== "completed") continue;
    if (match.tournamentId && archived[match.tournamentId]) continue;

    for (const key of ["team1", "team2"] as const) {
      const team = match[key];
      const bat = (team.batting || []).find((b) => String(b.id) === pid);
      if (bat && bat.status !== "yet_to_bat") {
        matches += 1;
        batInnings += bat.inningsCount || 1;
        runs += bat.runs || 0;
        ballsFaced += bat.balls || 0;
        batDots += bat.dots || 0;
        fours += bat.fours || 0;
        sixes += bat.sixes || 0;
        timesOut += (bat.status === "out" ? 1 : 0) + (bat.outCount || 0);
        if (
          (bat.runs || 0) > highest ||
          ((bat.runs || 0) === highest &&
            highest > 0 &&
            (bat.balls || 0) < (highestBalls || Infinity))
        ) {
          highest = bat.runs || 0;
          highestBalls = bat.balls || 0;
        }
      }

      const bowl = (team.bowling || []).find((b) => String(b.id) === pid);
      if (bowl && ((bowl.balls || 0) > 0 || (bowl.runs || 0) > 0 || (bowl.wickets || 0) > 0)) {
        bowlInnings += 1;
        wickets += bowl.wickets || 0;
        maidens += bowl.maidens || 0;
        if (bowl.hatTrick) hatTricks += 1;
        noBalls += bowl.noBalls || 0;
        wideRuns += bowl.wideRuns || 0;
        ballsBowled += bowl.balls || 0;
        runsConceded += bowl.runs || 0;
        bowlDots += bowl.dots || 0;
      }
    }

    try {
      const potms = getMatchMVPs(match);
      if (potms.some((p) => String(p.id) === pid)) matchMvpCount += 1;
    } catch {
      // ignore
    }
  }

  for (const t of tournaments) {
    if (archived[t._id]) continue;
    if (t.turfMvpAwarded && Array.isArray(t.turfMvpWinners)) {
      if (t.turfMvpWinners.includes(pid)) turfMvpCount += 1;
    }
  }

  const batAvg =
    timesOut > 0
      ? Number((runs / timesOut).toFixed(2))
      : runs > 0
      ? runs
      : 0;
  const batSr =
    ballsFaced > 0 ? Number(((runs / ballsFaced) * 100).toFixed(2)) : 0;

  const bowlAvg =
    wickets > 0 ? Number((runsConceded / wickets).toFixed(2)) : 0;
  const econ =
    ballsBowled > 0
      ? Number((runsConceded / (ballsBowled / 6)).toFixed(2))
      : 0;
  const bowlSr =
    wickets > 0 ? Number((ballsBowled / wickets).toFixed(2)) : 0;
  const oversStr = `${Math.floor(ballsBowled / 6)}.${ballsBowled % 6}`;

  return {
    matchMvpCount,
    turfMvpCount,
    turfStats: {
      batting: {
        runs,
        matches,
        innings: batInnings,
        ballsFaced,
        dots: batDots,
        fours,
        sixes,
        timesOut,
        highest,
        highestBalls,
        average: batAvg,
        strikeRate: batSr,
      },
      bowling: {
        wickets,
        maidens,
        hatTricks,
        innings: bowlInnings,
        noBalls,
        overs: oversStr,
        wideRuns,
        ballsBowled,
        runsConceded,
        dots: bowlDots,
        average: bowlAvg,
        economyRate: econ,
        strikeRate: bowlSr,
      },
    },
  };
}

export function computePlayerRanks(
  players: Player[],
  matches: Match[],
): Map<string, number> {
  const session = computeSessionMVP(matches);
  const totals = new Map(
    session.map((row) => [
      row.id,
      { totalPts: row.totalPts, matchMvpCount: row.matchMvpCount },
    ]),
  );
  for (const player of players) {
    for (const summary of Object.values(player.archivedTurfStats ?? {})) {
      const current = totals.get(player._id) ?? {
        totalPts: 0,
        matchMvpCount: 0,
      };
      current.totalPts += summary.mvpPoints;
      current.matchMvpCount += summary.matchMvpCount;
      totals.set(player._id, current);
    }
  }
  const ranked = [...totals.entries()].sort(
    (a, b) =>
      b[1].totalPts - a[1].totalPts ||
      b[1].matchMvpCount - a[1].matchMvpCount,
  );
  const ranks = new Map<string, number>();
  const playerIds = new Set(players.map((p) => p._id));
  let rank = 1;
  for (const [id, row] of ranked) {
    if (playerIds.has(id) && row.totalPts > 0) {
      ranks.set(id, rank++);
    }
  }
  return ranks;
}
