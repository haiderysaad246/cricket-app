import type {
  BallEvent,
  BallRulesResult,
  BattingPlayer,
  BowlingPlayer,
  Match,
  MatchTeam,
  OverBowlerBase,
  Player,
  Team,
  Tournament,
} from "./domain";

export function createId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const PLACEHOLDER_IMAGE = "/images/placeholder-player.svg";

export function resolveImage(src?: string | null): string {
  return src && src.trim() ? src : PLACEHOLDER_IMAGE;
}

export function resizeImageToDataUrl(file: File, maxSize = 360): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Unsupported image file."));
      img.onload = () => {
        const scale = Math.min(1, maxSize / Math.max(img.width || 1, img.height || 1));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function createTournament(
  name: string,
  date: string | null,
  overs: number,
  allowSuperOver: boolean,
  totalFixtures: number | null,
): Tournament {
  return {
    _id: createId(),
    name: name.trim(),
    date: date ? date.trim() : null,
    overs: Math.max(1, overs || 6),
    allowSuperOver,
    totalFixtures: totalFixtures && totalFixtures > 0 ? totalFixtures : null,
    status: "active",
    turfMvpAwarded: false,
    turfMvpWinners: [],
    createdAt: new Date().toISOString(),
  };
}

function battingRows(players: Player[], captainId: string | null): BattingPlayer[] {
  return players.map((player) => ({
    id: player._id,
    name: player.name,
    image: player.image ?? null,
    isCaptain: captainId ? player._id === captainId : false,
    runs: 0,
    balls: 0,
    dots: 0,
    fours: 0,
    sixes: 0,
    status: "yet_to_bat",
    dismissalText: null,
    battingOrder: null,
    isSubstitute: false,
    inSubstitution: false,
    inningsCount: 1,
    outCount: 0,
    reentryEligible: false,
    reentryWaitForId: null,
  }));
}

function bowlingRows(players: Player[], captainId: string | null): BowlingPlayer[] {
  return players.map((player) => ({
    id: player._id,
    name: player.name,
    image: player.image ?? null,
    isCaptain: captainId ? player._id === captainId : false,
    balls: 0,
    noBalls: 0,
    wideRuns: 0,
    dots: 0,
    overs: 0,
    maidens: 0,
    runs: 0,
    wickets: 0,
    wicketStreak: 0,
    hatTrick: false,
    isSubstitute: false,
    inSubstitution: false,
    wrongBowlerOnly: false,
  }));
}

function matchTeam(
  name: string,
  captainId: string | null,
  roster: Player[],
  oppositeRoster: Player[],
  oppositeCaptainId: string | null,
): MatchTeam {
  const captain = roster.find((player) => player._id === captainId);
  return {
    name,
    captainId,
    captainName: captain?.name ?? null,
    captainImage: captain?.image ?? null,
    batting: battingRows(roster, captainId),
    bowling: bowlingRows(oppositeRoster, oppositeCaptainId),
    strikerId: null,
    nonStrikerId: null,
    currentBowlerId: null,
    currentOverBowlerId: null,
    keeperId: null,
    keeperName: null,
    legalBalls: 0,
    currentOverBalls: [],
    currentOverRuns: 0,
    overStarted: false,
    overBowlerBase: null,
    overSplit: false,
    totalRuns: 0,
    wickets: 0,
    wicketLimit: null,
    extraWides: 0,
    extraNoBalls: 0,
    endedEarly: false,
    statsAggregated: false,
  };
}

export function createMatch(
  tournament: Tournament,
  team1: Team,
  team2: Team,
  players: Player[],
  battingFirst: "team1" | "team2",
  options: {
    stage?: Match["stage"];
    isSuperOver?: boolean;
    parentId?: string | null;
    overs?: number;
  } = {},
): Match {
  const playerById = new Map(players.map((player) => [player._id, player]));
  const team1Roster = team1.players
    .map((id) => playerById.get(id))
    .filter((player): player is Player => !!player);
  const team2Roster = team2.players
    .map((id) => playerById.get(id))
    .filter((player): player is Player => !!player);

  return {
    _id: createId(),
    overs: options.overs ?? tournament.overs,
    battingFirst,
    currentInnings: battingFirst,
    team1: matchTeam(
      team1.name,
      team1.captain,
      team1Roster,
      team2Roster,
      team2.captain,
    ),
    team2: matchTeam(
      team2.name,
      team2.captain,
      team2Roster,
      team1Roster,
      team1.captain,
    ),
    status: "live",
    result: null,
    winnerKey: null,
    tournamentId: tournament._id,
    team1TeamId: team1._id,
    team2TeamId: team2._id,
    lastBallSnapshots: [],
    redoBallSnapshots: [],
    processedBallActionIds: [],
    ballEvents: [],
    stage: options.stage ?? "fixture",
    isSuperOver: options.isSuperOver ?? false,
    superOverParentId: options.parentId ?? null,
    superOverMatchId: null,
    createdAt: new Date().toISOString(),
  };
}

export function createTemporaryMatch(
  tournament: Tournament,
  battingFirst: "team1" | "team2",
): Match {
  return {
    _id: createId(),
    overs: tournament.overs || 6,
    battingFirst,
    currentInnings: battingFirst,
    status: "live",
    result: null,
    winnerKey: null,
    tournamentId: tournament._id,
    team1TeamId: null,
    team2TeamId: null,
    lastBallSnapshots: [],
    redoBallSnapshots: [],
    processedBallActionIds: [],
    ballEvents: [],
    stage: "fixture",
    isSuperOver: false,
    isTemporary: true,
    superOverParentId: null,
    superOverMatchId: null,
    createdAt: new Date().toISOString(),
    team1: {
      name: "Temporary Team 1",
      captainId: null,
      captainName: null,
      captainImage: null,
      batting: [],
      bowling: [],
      strikerId: null,
      nonStrikerId: null,
      currentBowlerId: null,
      currentOverBowlerId: null,
      keeperId: null,
      keeperName: null,
      legalBalls: 0,
      currentOverBalls: [],
      currentOverRuns: 0,
      overStarted: false,
      overBowlerBase: null,
      overSplit: false,
      totalRuns: 0,
      wickets: 0,
      wicketLimit: null,
      extraWides: 0,
      extraNoBalls: 0,
      endedEarly: false,
      statsAggregated: false,
    },
    team2: {
      name: "Temporary Team 2",
      captainId: null,
      captainName: null,
      captainImage: null,
      batting: [],
      bowling: [],
      strikerId: null,
      nonStrikerId: null,
      currentBowlerId: null,
      currentOverBowlerId: null,
      keeperId: null,
      keeperName: null,
      legalBalls: 0,
      currentOverBalls: [],
      currentOverRuns: 0,
      overStarted: false,
      overBowlerBase: null,
      overSplit: false,
      totalRuns: 0,
      wickets: 0,
      wicketLimit: null,
      extraWides: 0,
      extraNoBalls: 0,
      endedEarly: false,
      statsAggregated: false,
    },
  };
}

export function createSuperOver(parent: Match): Match {
  const battingFirst = parent.battingFirst === "team1" ? "team2" : "team1";
  const resetBatting = (rows: BattingPlayer[]): BattingPlayer[] =>
    rows.map((row) => ({
      ...row,
      runs: 0,
      balls: 0,
      dots: 0,
      fours: 0,
      sixes: 0,
      status: "yet_to_bat",
      dismissalText: null,
      battingOrder: null,
      inSubstitution: false,
    }));
  const resetBowling = (rows: BowlingPlayer[]): BowlingPlayer[] =>
    rows.map((row) => ({
      ...row,
      balls: 0,
      noBalls: 0,
      wideRuns: 0,
      dots: 0,
      overs: 0,
      maidens: 0,
      runs: 0,
      wickets: 0,
      wicketStreak: 0,
      hatTrick: false,
      inSubstitution: false,
    }));

  const resetTeam = (source: MatchTeam): MatchTeam => ({
    ...source,
    batting: resetBatting(source.batting),
    bowling: resetBowling(source.bowling),
    strikerId: null,
    nonStrikerId: null,
    currentBowlerId: null,
    currentOverBowlerId: null,
    keeperId: null,
    keeperName: null,
    legalBalls: 0,
    currentOverBalls: [],
    currentOverRuns: 0,
    overStarted: false,
    overBowlerBase: null,
    overSplit: false,
    totalRuns: 0,
    wickets: 0,
    wicketLimit: 2,
    extraWides: 0,
    extraNoBalls: 0,
    endedEarly: false,
    statsAggregated: false,
  });

  return {
    _id: createId(),
    overs: 1,
    battingFirst,
    currentInnings: battingFirst,
    team1: resetTeam(parent.team1),
    team2: resetTeam(parent.team2),
    status: "live",
    result: null,
    winnerKey: null,
    tournamentId: parent.tournamentId,
    team1TeamId: parent.team1TeamId,
    team2TeamId: parent.team2TeamId,
    lastBallSnapshots: [],
    redoBallSnapshots: [],
    processedBallActionIds: [],
    ballEvents: [],
    stage: "superover",
    isSuperOver: true,
    isTemporary: parent.isTemporary,
    superOverParentId: parent._id,
    superOverMatchId: null,
    createdAt: new Date().toISOString(),
  };
}

function findBatter(team: MatchTeam, id: string | null): BattingPlayer | undefined {
  if (!id) return undefined;
  return team.batting.find((row) => String(row.id) === String(id));
}

function findBowler(team: MatchTeam, id: string | null): BowlingPlayer | undefined {
  if (!id) return undefined;
  return team.bowling.find((row) => String(row.id) === String(id));
}

function markPlayerInSubstitution(match: Match, id: string, inSubstitution: boolean): void {
  (["team1", "team2"] as const).forEach((key) => {
    (["batting", "bowling"] as const).forEach((role) => {
      const row = match[key][role].find((p) => String(p.id) === String(id));
      if (row) row.inSubstitution = inSubstitution;
    });
  });
}

function stampBattingOrder(row: BattingPlayer, team: MatchTeam): void {
  if (row.battingOrder != null) return;
  const used = team.batting.map((r) => r.battingOrder).filter((n): n is number => n != null);
  row.battingOrder = used.length ? Math.max(...used) + 1 : 1;
}

function markDismissed(row: BattingPlayer): void {
  row.status = "out";
  row.inSubstitution = true;
  row.reentryEligible = true;
  row.reentryWaitForId = null;
}

function bowlerBase(team: MatchTeam, row: BowlingPlayer, over: number): OverBowlerBase {
  return {
    over,
    bowlerId: String(row.id),
    balls: row.balls || 0,
    runs: row.runs || 0,
    wickets: row.wickets || 0,
    dots: row.dots || 0,
    noBalls: row.noBalls || 0,
    wideRuns: row.wideRuns || 0,
    wicketStreak: row.wicketStreak || 0,
    hatTrick: !!row.hatTrick,
    outIds: team.batting
      .filter((r) => r.status === "out" || r.status === "retired")
      .map((r) => String(r.id)),
  };
}

export function inningsComplete(match: Match, innings: "team1" | "team2"): boolean {
  const team = match[innings];
  if (!team) return false;
  const wicketCap = match.isSuperOver
    ? 2
    : team.wicketLimit || Math.max(0, team.batting.length - 1);
  return (
    team.legalBalls >= match.overs * 6 ||
    (!match.isTemporary && team.batting.length > 0 && team.wickets >= wicketCap) ||
    !!team.endedEarly
  );
}

export function rotateStrike(team: MatchTeam): void {
  const striker = team.strikerId;
  team.strikerId = team.nonStrikerId;
  team.nonStrikerId = striker;
}

function autoSwitchInnings(match: Match): void {
  if (
    match.currentInnings === match.battingFirst &&
    inningsComplete(match, match.currentInnings)
  ) {
    match.currentInnings = match.battingFirst === "team1" ? "team2" : "team1";
  }
}

export function maybeDeclareResult(match: Match): void {
  if (match.result) return;
  const firstKey = match.battingFirst;
  const secondKey = firstKey === "team1" ? "team2" : "team1";
  if (match.currentInnings !== secondKey) return;
  const first = match[firstKey];
  const second = match[secondKey];
  const target = first.totalRuns + 1;
  const secondWicketCap = match.isSuperOver
    ? 2
    : second.wicketLimit || Math.max(0, second.batting.length - 1);
  const finished =
    second.totalRuns >= target ||
    second.legalBalls >= match.overs * 6 ||
    (!match.isTemporary && second.batting.length > 0 && second.wickets >= secondWicketCap) ||
    !!second.endedEarly;
  if (!finished) return;

  if (second.totalRuns > first.totalRuns) {
    const wicketsLeft = Math.max(0, secondWicketCap - second.wickets);
    match.result = `${second.name} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? "" : "s"}`;
    match.winnerKey = secondKey;
  } else if (first.totalRuns > second.totalRuns) {
    const runs = first.totalRuns - second.totalRuns;
    match.result = `${first.name} won by ${runs} run${runs === 1 ? "" : "s"}`;
    match.winnerKey = firstKey;
  } else {
    match.result = "Match Tied";
    match.winnerKey = null;
  }
  match.status = "completed";
}

export function applyBall(
  match: Match,
  innings: "team1" | "team2",
  body: Record<string, unknown>,
): BallRulesResult {
  const team = match[innings];
  if (!team) return { ok: false, error: "invalid_innings" };
  const type = String(body.type ?? "");

  if (type === "mankad") {
    const outRow = findBatter(team, team.nonStrikerId);
    if (!outRow || outRow.status === "out" || outRow.status === "retired") {
      return { ok: false, error: "invalid_non_striker" };
    }
  }

  const overIndex = Math.floor((team.legalBalls || 0) / 6);
  const spellBowler = findBowler(team, team.currentBowlerId);
  if (
    spellBowler &&
    (!team.overBowlerBase ||
      team.overBowlerBase.over !== overIndex ||
      String(team.overBowlerBase.bowlerId) !== String(spellBowler.id))
  ) {
    team.overBowlerBase = bowlerBase(team, spellBowler, overIndex);
  }

  if (!team.overStarted && type !== "retire") {
    team.currentOverBalls = [];
    team.currentOverRuns = 0;
    team.overStarted = true;
  }

  if (type === "retire") {
    const outRow = findBatter(team, String(body.outPlayerId ?? ""));
    if (!outRow) return { ok: false, error: "invalid_player" };
    outRow.status = "retired";
    outRow.inSubstitution = true;
    outRow.dismissalText = "Retired Out";
    team.wickets += 1;
    const newId = body.newBatsmanId ? String(body.newBatsmanId) : null;
    if (String(team.strikerId) === String(body.outPlayerId)) team.strikerId = newId;
    else team.nonStrikerId = newId;
    const newRow = findBatter(team, newId);
    if (newRow && newRow.status === "yet_to_bat") {
      newRow.status = "batting";
      newRow.inSubstitution = false;
      stampBattingOrder(newRow, team);
    } else if (newRow && match.isTemporary && newRow.status === "out") {
      newRow.status = "batting";
      newRow.dismissalText = null;
      newRow.inSubstitution = false;
      newRow.outCount = (newRow.outCount || 0) + 1;
      newRow.reentryEligible = false;
      newRow.inningsCount = (newRow.inningsCount || 1) + 1;
    }
    autoSwitchInnings(match);
    maybeDeclareResult(match);
    return { ok: true };
  }

  const striker = findBatter(team, team.strikerId);
  const nonStriker = findBatter(team, team.nonStrikerId);
  const bowler = findBowler(team, team.currentBowlerId);
  if (!striker || !nonStriker || !bowler) return { ok: false, error: "players_not_set" };

  let legal = false;
  let creditedWicket = false;
  const runValues: Record<string, number> = {
    dot: 0,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    one_nr: 1,
  };

  if (type === "mankad") {
    team.wickets += 1;
    markDismissed(nonStriker);
    nonStriker.dismissalText = `Run Out (${bowler.name})`;
    const newId = body.newBatsmanId ? String(body.newBatsmanId) : null;
    team.nonStrikerId = newId;
    const newRow = findBatter(team, newId);
    if (newRow && newRow.status === "yet_to_bat") {
      newRow.status = "batting";
      newRow.inSubstitution = false;
      stampBattingOrder(newRow, team);
    } else if (newRow && match.isTemporary && newRow.status === "out") {
      newRow.status = "batting";
      newRow.dismissalText = null;
      newRow.inSubstitution = false;
      newRow.outCount = (newRow.outCount || 0) + 1;
      newRow.reentryEligible = false;
      newRow.inningsCount = (newRow.inningsCount || 1) + 1;
    }
    legal = true;
    team.legalBalls += 1;
    bowler.balls += 1;
    team.currentOverBalls.push("W");
  } else if (Object.prototype.hasOwnProperty.call(runValues, type)) {
    const runs = runValues[type];
    legal = true;
    striker.runs += runs;
    striker.balls += 1;
    if (!runs) {
      striker.dots += 1;
      bowler.dots += 1;
    }
    if (type === "four") striker.fours += 1;
    if (type === "six") striker.sixes += 1;
    team.totalRuns += runs;
    team.legalBalls += 1;
    bowler.balls += 1;
    bowler.runs += runs;
    team.currentOverBalls.push(String(runs));
    team.currentOverRuns += runs;
    if (type !== "one_nr" && runs % 2 === 1) rotateStrike(team);
  } else if (type === "runs_extra") {
    const runs = Math.max(0, Number(body.runs || 0));
    legal = true;
    striker.runs += runs;
    striker.balls += 1;
    if (!runs) {
      striker.dots += 1;
      bowler.dots += 1;
    }
    team.totalRuns += runs;
    team.legalBalls += 1;
    bowler.balls += 1;
    bowler.runs += runs;
    team.currentOverBalls.push(String(runs));
    team.currentOverRuns += runs;
    if (runs % 2 === 1) rotateStrike(team);
  } else if (type === "wide") {
    const wideRuns = Math.max(0, Number(body.wideRuns || 0));
    const total = 1 + wideRuns;
    team.totalRuns += total;
    team.extraWides += total;
    bowler.runs += total;
    bowler.wideRuns = (bowler.wideRuns || 0) + total;
    team.currentOverBalls.push(wideRuns ? `wd+${wideRuns}` : "wd");
    team.currentOverRuns += total;
    if (wideRuns % 2 === 1) rotateStrike(team);
  } else if (type === "noball") {
    const nbRuns = Math.max(0, Number(body.noballRuns || 0));
    const boundary = body.noballBoundary === "four" || body.noballBoundary === "six";
    const total = 1 + nbRuns;
    team.totalRuns += total;
    team.extraNoBalls += 1;
    bowler.noBalls = (bowler.noBalls || 0) + 1;
    bowler.runs += total;
    striker.balls += 1;
    team.currentOverBalls.push(nbRuns ? `nb+${nbRuns}` : "nb");
    team.currentOverRuns += total;
    if (nbRuns) {
      striker.runs += nbRuns;
      if (boundary && body.noballBoundary === "four") striker.fours += 1;
      if (boundary && body.noballBoundary === "six") striker.sixes += 1;
    }
    if (!boundary && nbRuns % 2 === 1) rotateStrike(team);
  } else if (type === "out") {
    const outType = String(body.outType ?? "");
    team.wickets += 1;
    if (outType === "runout") {
      const runs = Math.max(0, Number(body.runoutRuns || 0));
      const noBall = !!body.isNoBall;
      const total = noBall ? runs + 1 : runs;
      if (noBall) {
        team.extraNoBalls += 1;
        bowler.noBalls = (bowler.noBalls || 0) + 1;
      }
      legal = true;
      team.legalBalls += 1;
      bowler.balls += 1;
      team.totalRuns += total;
      bowler.runs += total;
      striker.runs += runs;
      striker.balls += 1;
      team.currentOverBalls.push(
        noBall ? (runs ? `nb+${runs}W` : "nb+W") : runs ? `${runs}W` : "W",
      );
      team.currentOverRuns += total;
      if (runs % 2 === 1) rotateStrike(team);
      const fielder = body.fielderId ? findBowler(team, String(body.fielderId)) : null;
      const outRow = findBatter(team, String(body.outPlayerId ?? ""));
      if (outRow) {
        markDismissed(outRow);
        outRow.dismissalText = fielder ? `Run Out (${fielder.name})` : "Run Out";
      }
      const newId = body.newBatsmanId ? String(body.newBatsmanId) : null;
      if (String(team.strikerId) === String(body.outPlayerId)) team.strikerId = newId;
      else team.nonStrikerId = newId;
    } else {
      const wideStumping = outType === "stumping" && !!body.isWide;
      if (wideStumping) {
        team.totalRuns += 1;
        team.extraWides += 1;
        bowler.runs += 1;
        bowler.wideRuns = (bowler.wideRuns || 0) + 1;
        team.currentOverBalls.push("wd+W");
        team.currentOverRuns += 1;
      } else {
        legal = true;
        striker.balls += 1;
        team.legalBalls += 1;
        bowler.balls += 1;
        team.currentOverBalls.push("W");
      }
      if (outType !== "obstructing") {
        bowler.wickets += 1;
        creditedWicket = true;
      }
      const outPlayerId = String(body.outPlayerId || team.strikerId);
      const outRow = findBatter(team, outPlayerId);
      if (outRow) {
        markDismissed(outRow);
        if (outType === "catch") {
          const fielder = body.fielderId ? findBowler(team, String(body.fielderId)) : null;
          outRow.dismissalText = fielder
            ? `c ${fielder.name} b ${bowler.name}`
            : `Caught b ${bowler.name}`;
        } else if (outType === "bowled") outRow.dismissalText = `Bowled b ${bowler.name}`;
        else if (outType === "hitwicket") outRow.dismissalText = `Hit Wicket b ${bowler.name}`;
        else if (outType === "stumping") {
          const stumper =
            body.fielderId && String(body.fielderId) !== String(team.currentBowlerId)
              ? findBowler(team, String(body.fielderId))
              : null;
          outRow.dismissalText = `St. ${stumper ? stumper.name : "Keeper"} b ${bowler.name}${wideStumping ? " (Wide)" : ""}`;
        } else if (outType === "obstructing") outRow.dismissalText = "Obstructing the Field";
      }
      const newId = body.newBatsmanId ? String(body.newBatsmanId) : null;
      if (String(team.strikerId) === String(outPlayerId)) team.strikerId = newId;
      else team.nonStrikerId = newId;
    }
    const newId = body.newBatsmanId ? String(body.newBatsmanId) : null;
    const newRow = findBatter(team, newId);
    if (newRow && newRow.status === "yet_to_bat") {
      newRow.status = "batting";
      newRow.inSubstitution = false;
      stampBattingOrder(newRow, team);
    }
  } else {
    return { ok: false, error: "invalid_ball_type" };
  }

  if (legal) {
    if (!team.currentOverBowlerId) team.currentOverBowlerId = bowler.id;
    if (creditedWicket) {
      bowler.wicketStreak = (bowler.wicketStreak || 0) + 1;
      if (bowler.wicketStreak >= 3) bowler.hatTrick = true;
    } else bowler.wicketStreak = 0;
  }
  if (legal && team.legalBalls % 6 === 0) {
    if (team.currentOverRuns === 0 && !team.overSplit) bowler.maidens += 1;
    const overBowler = findBowler(team, team.currentOverBowlerId);
    if (overBowler && !team.overSplit) {
      overBowler.overs = (overBowler.overs || 0) + 1;
      markPlayerInSubstitution(match, overBowler.id, true);
    }
    team.overStarted = false;
    team.overSplit = false;
    team.currentOverBowlerId = null;
    rotateStrike(team);
  }
  autoSwitchInnings(match);
  maybeDeclareResult(match);
  return { ok: true };
}

export function transferBatter(team: MatchTeam, fromId: string, toId: string): boolean {
  const from = findBatter(team, fromId);
  const to = findBatter(team, toId);
  if (!from || !to || from.status !== "batting") return false;
  if (to.status !== "yet_to_bat" || to.balls > 0 || to.runs > 0) return false;
  const keys = ["runs", "balls", "dots", "fours", "sixes"] as const;
  keys.forEach((key) => {
    to[key] = from[key] || 0;
    from[key] = 0;
  });
  to.status = "batting";
  to.inSubstitution = false;
  to.battingOrder = from.battingOrder;
  from.status = "yet_to_bat";
  from.inSubstitution = true;
  from.battingOrder = null;
  if (String(team.strikerId) === String(fromId)) team.strikerId = toId;
  else if (String(team.nonStrikerId) === String(fromId)) team.nonStrikerId = toId;
  return true;
}

export function transferBowlerSpell(
  team: MatchTeam,
  fromId: string,
  toId: string,
): boolean {
  const base = team.overBowlerBase;
  const from = findBowler(team, fromId);
  const to = findBowler(team, toId);
  if (!team.overStarted || !base || !from || !to) return false;
  if (String(fromId) === String(toId) || String(team.currentBowlerId) !== String(fromId))
    return false;
  if (
    base.over !== Math.floor((team.legalBalls || 0) / 6) ||
    String(base.bowlerId) !== String(fromId)
  )
    return false;

  const toBefore = bowlerBase(team, to, base.over);
  const moved: Record<string, number> = {};
  const keys = ["balls", "runs", "wickets", "dots", "noBalls", "wideRuns"] as const;
  keys.forEach((key) => {
    moved[key] = (from[key] || 0) - (base[key] || 0);
    from[key] = base[key] || 0;
    to[key] = (to[key] || 0) + moved[key];
  });
  if (moved.balls > 0 || moved.wickets > 0) {
    to.wicketStreak = from.wicketStreak || 0;
    to.hatTrick = !!to.hatTrick || to.wicketStreak >= 3;
    from.wicketStreak = base.wicketStreak || 0;
    from.hatTrick = !!base.hatTrick;
  }
  const earlierOut = new Set(base.outIds || []);
  team.batting.forEach((row) => {
    if (
      row.status === "out" &&
      !earlierOut.has(String(row.id)) &&
      typeof row.dismissalText === "string"
    ) {
      row.dismissalText = row.dismissalText.split(` b ${from.name}`).join(` b ${to.name}`);
    }
  });
  if (String(team.currentOverBowlerId) === String(fromId)) team.currentOverBowlerId = toId;
  team.currentBowlerId = toId;
  team.overBowlerBase = { ...toBefore, bowlerId: String(toId) };
  return true;
}

export function recordBallEvent(
  innings: "team1" | "team2",
  before: MatchTeam,
  payload: Record<string, unknown>,
): BallEvent {
  const legalBalls = before.legalBalls || 0;
  const isNoBallRunout =
    payload.type === "out" &&
    payload.outType === "runout" &&
    payload.isNoBall === true;
  const isWideDismissal = payload.type === "out" && payload.isWide === true;
  const isNoBallDismissal = payload.type === "out" && payload.isNoBall === true;
  const legal =
    isNoBallRunout ||
    (payload.type !== "retire" &&
      payload.type !== "wide" &&
      payload.type !== "noball" &&
      !isWideDismissal &&
      !isNoBallDismissal);
  const delivery = payload.type !== "retire";

  return {
    eventId: createId(),
    innings,
    over: Math.floor(legalBalls / 6) + 1,
    ball: (legalBalls % 6) + 1,
    legal,
    delivery,
    sentence: describeBall(before, payload),
    payload: structuredClone(payload),
    striker: playerName(before, before.strikerId),
    nonStriker: playerName(before, before.nonStrikerId),
    bowler: playerName(before, before.currentBowlerId),
    createdAt: new Date().toISOString(),
  };
}

function playerName(team: MatchTeam, playerId: string | null): string {
  if (!playerId) return "Batter";
  return (
    team.batting.find((player) => String(player.id) === String(playerId))?.name ??
    team.bowling.find((player) => String(player.id) === String(playerId))?.name ??
    "Player"
  );
}

export function describeBall(
  team: MatchTeam,
  payload: Record<string, unknown>,
  recordedNames?: { striker?: string; nonStriker?: string; bowler?: string },
): string {
  const name = (id: unknown) =>
    [...team.batting, ...team.bowling].find(
      (player) => String(player.id) === String(id),
    )?.name ?? "Unknown player";
  const striker = recordedNames?.striker ?? name(team.strikerId);
  const nonStriker = recordedNames?.nonStriker ?? name(team.nonStrikerId);
  const bowler = recordedNames?.bowler ?? name(team.currentBowlerId);
  const type = String(payload.type ?? "");
  const ordinal = (number: number) => {
    const last = number % 10;
    const lastTwo = number % 100;
    if (last === 1 && lastTwo !== 11) return `${number}st`;
    if (last === 2 && lastTwo !== 12) return `${number}nd`;
    if (last === 3 && lastTwo !== 13) return `${number}rd`;
    return `${number}th`;
  };
  const runAttempt = (number: number) =>
    number === 1 ? "a run" : `${ordinal(number)} run`;
  const runningSentence = (runs: number, batter = striker) => {
    if (runs === 1)
      return `${batter} hits 1 run by running and gave strike to ${nonStriker}`;
    if (runs % 2 === 0)
      return `${batter} hits ${runs} runs by running and keep the strike`;
    return `${batter} hits ${runs} runs by running and gave the strike to ${nonStriker}`;
  };
  const numberWord = (number: number) =>
    ({ 1: "one", 2: "two", 3: "three", 4: "four", 5: "five" })[number] ??
    String(number);
  const noBallRunningSentence = (runs: number) => {
    const amount = numberWord(runs);
    if (runs % 2 === 0)
      return `${striker} hits ${amount} runs and keep the strike`;
    return `${striker} hits ${amount} run${runs === 1 ? "" : "s"} and gave strike to ${nonStriker}`;
  };

  if (type === "retire")
    return `${name(payload.outPlayerId)} was retired out by the captain ${team.captainName || "captain"}`;
  if (type === "mankad")
    return `${nonStriker} was run out by ${bowler} (Mankad)`;
  if (type === "wide") {
    const runs = 1 + Math.max(0, Number(payload.wideRuns || 0));
    return `${bowler} bowls a ${runs} wide${runs === 1 ? "" : "s"}`;
  }
  if (type === "noball") {
    const runs = Math.max(0, Number(payload.noballRuns || 0));
    if (payload.noballBoundary === "four")
      return `${bowler} bowls a no ball and ${striker} hits a four`;
    if (payload.noballBoundary === "six")
      return `${bowler} bowls a no ball and ${striker} hits a six`;
    if (runs === 0) return `${bowler} bowls a dot with no ball`;
    return `${bowler} bowls a no ball and ${noBallRunningSentence(runs)}`;
  }
  if (type === "out") {
    const out = name(payload.outPlayerId || team.strikerId);
    const fielder = payload.fielderId ? name(payload.fielderId) : "the fielder";
    const runs = Math.max(0, Number(payload.runoutRuns || 0));
    if (payload.outType === "runout") {
      const runningFor = `while they were running for ${runAttempt(
        payload.isNoBall ? runs + 1 : Math.max(1, runs),
      )}`;
      return `${payload.isNoBall ? `${bowler} bowls a no ball and ` : ""}${out} was run out by ${fielder} ${runningFor}`;
    }
    if (payload.outType === "catch")
      return `${out} hits a shot and caught by ${fielder} and ${bowler} got a wicket`;
    if (payload.outType === "stumping") {
      if (payload.isWide)
        return `${bowler} bowls a wide and ${fielder} stumped him and ${bowler} got a wicket with wide`;
      return `${out} got stumped by ${fielder} and ${bowler} got a wicket`;
    }
    if (payload.outType === "bowled") return `${out} bowled by ${bowler}`;
    if (payload.outType === "hitwicket")
      return `${out} was given out for hit wicket`;
    if (payload.outType === "obstructing")
      return `${out} was given out for obstructing the field`;
    return `${out} was given out`;
  }
  if (type === "runs_extra")
    return runningSentence(Number(payload.runs || 0));
  const runs: Record<string, number> = {
    dot: 0,
    one: 1,
    two: 2,
    three: 3,
    five: 5,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
  };
  if (type === "four") return `${striker} hits four to ${bowler}`;
  if (type === "six") return `${striker} hits six to ${bowler}`;
  if (type === "one_nr") return `${striker} hits one D to ${bowler}`;
  if (Object.prototype.hasOwnProperty.call(runs, type)) {
    const count = runs[type];
    return count === 0
      ? `${bowler} bowled a dot ball to ${striker}`
      : runningSentence(count);
  }
  return `${striker}: ${String(type || "unknown").replace(/_/g, " ")}`;
}

export function overText(team: MatchTeam): string {
  return `${Math.floor(team.legalBalls / 6)}.${team.legalBalls % 6}`;
}
