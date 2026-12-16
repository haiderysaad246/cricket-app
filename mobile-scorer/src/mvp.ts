import type { BowlingPlayer, Match } from "./domain";

export interface MvpPlayerRow {
  id: string;
  name: string;
  image?: string | null;
  isCaptain?: boolean;
  teamName: string;
  battingPts: number;
  bowlingPts: number;
  fieldingPts: number;
  totalPts: number;
}

export interface SessionMvpRow {
  id: string;
  name: string;
  image?: string | null;
  matchMvpCount: number;
  battingPts: number;
  bowlingPts: number;
  fieldingPts: number;
  totalPts: number;
}

function bracket(overs: number, table: Array<[number, number]>, fallback: number): number {
  for (const [max, val] of table) if (overs <= max) return val;
  return fallback;
}

const baseRunsPerWicket = (overs: number) =>
  bracket(
    overs,
    [
      [7, 12],
      [12, 14],
      [16, 16],
      [20, 18],
      [26, 20],
      [40, 22],
      [50, 25],
    ],
    27,
  );

const maidensPerWicket = (overs: number) =>
  bracket(
    overs,
    [
      [7, 1],
      [12, 2],
      [16, 2],
      [20, 2],
      [26, 2],
      [40, 3],
      [50, 3],
    ],
    6,
  );

const srBonusPct = (overs: number) =>
  bracket(
    overs,
    [
      [20, 0.08],
      [35, 0.06],
      [50, 0.04],
    ],
    0.02,
  );

const orderMultiplier = (position: number) =>
  position <= 4 ? 1.0 : position <= 8 ? 0.8 : 0.6;

function parseDismissal(
  text: string | null | undefined,
  fieldingRoster: BowlingPlayer[],
): { bowlerId?: string | null; fielderId?: string | null; fielderFullCredit?: boolean } {
  const findByName = (name: string) => fieldingRoster.find((r) => r.name === name) || null;
  if (!text || text === "Retired Out" || text === "Obstructing the Field") return {};

  const runoutMatch = text.match(/^Run Out(?: \((.+)\))?$/);
  if (runoutMatch) {
    const fielder = runoutMatch[1] ? findByName(runoutMatch[1]) : null;
    return { fielderId: fielder ? fielder.id : null, fielderFullCredit: true };
  }

  const bowlerMatch = text.match(/ b (.+?)(?: \(Wide\))?$/);
  const bowler = bowlerMatch ? findByName(bowlerMatch[1]) : null;
  const result: { bowlerId?: string | null; fielderId?: string | null; fielderFullCredit?: boolean } = {
    bowlerId: bowler ? bowler.id : null,
  };

  if (text.startsWith("c ")) {
    const m = text.match(/^c (.+?) b /);
    const fielder = m ? findByName(m[1]) : null;
    if (fielder) {
      result.fielderId = fielder.id;
      result.fielderFullCredit = false;
    }
  } else if (text.startsWith("St. ")) {
    const m = text.match(/^St\. (.+?) b /);
    const fielder = m ? findByName(m[1]) : null;
    if (fielder) {
      result.fielderId = fielder.id;
      result.fielderFullCredit = false;
    }
  }
  return result;
}

export function computeMVP(match: Match): MvpPlayerRow[] {
  const players = new Map<string, Omit<MvpPlayerRow, "totalPts">>();
  const bucket = (
    id: string,
    name: string,
    image: string | null | undefined,
    isCaptain: boolean | undefined,
    teamName: string,
  ) => {
    const key = String(id);
    if (!players.has(key)) {
      players.set(key, {
        id: key,
        name,
        image,
        isCaptain,
        teamName,
        battingPts: 0,
        bowlingPts: 0,
        fieldingPts: 0,
      });
    }
    return players.get(key)!;
  };

  (["team1", "team2"] as const).forEach((teamKey) => {
    const team = match[teamKey];
    const fieldingTeamName = teamKey === "team1" ? match.team2.name : match.team1.name;
    const overs = match.overs || 6;
    const teamSR = team.legalBalls > 0 ? (team.totalRuns / team.legalBalls) * 100 : 0;
    const srPct = srBonusPct(overs);
    const baseWkt = baseRunsPerWicket(overs);
    const maidensPerWkt = maidensPerWicket(overs);

    team.batting.forEach((row) => {
      const p = bucket(row.id, row.name, row.image, row.isCaptain, team.name);
      const basic = row.runs / 10;
      let sr = 0;
      if (row.balls > 0 && teamSR > 0) {
        const playerSR = (row.runs / row.balls) * 100;
        if (playerSR >= teamSR) sr = (playerSR / teamSR) * srPct * basic;
      }
      let slowPenalty = 0;
      if (row.balls > 0 && teamSR > 0) {
        const parRuns = (row.balls * teamSR) / 100;
        if (row.runs < parRuns) slowPenalty = (parRuns - row.runs) / 10;
      }
      let outPenalty = 0;
      if (row.status === "out" && row.dismissalText !== "Retired Out" && row.balls > 0) {
        if (row.runs === 0) outPenalty = 0.25;
        else if (row.runs < 5) outPenalty = 0.1;
      }
      p.battingPts += basic + sr - slowPenalty - outPenalty;
    });

    team.batting.forEach((row, idx) => {
      if (row.status !== "out" || !row.dismissalText) return;
      const position = row.battingOrder != null ? row.battingOrder : idx + 1;
      const wicketPts = (baseWkt * orderMultiplier(position)) / 10;
      const { bowlerId, fielderId, fielderFullCredit } = parseDismissal(
        row.dismissalText,
        team.bowling,
      );

      if (bowlerId) {
        const bowlerRow = team.bowling.find((r) => String(r.id) === String(bowlerId));
        if (bowlerRow) {
          const p = bucket(
            bowlerRow.id,
            bowlerRow.name,
            bowlerRow.image,
            bowlerRow.isCaptain,
            fieldingTeamName,
          );
          p.bowlingPts += wicketPts;
        }
      }
      if (fielderId) {
        const fielderRow = team.bowling.find((r) => String(r.id) === String(fielderId));
        if (fielderRow) {
          const p = bucket(
            fielderRow.id,
            fielderRow.name,
            fielderRow.image,
            fielderRow.isCaptain,
            fieldingTeamName,
          );
          p.fieldingPts += fielderFullCredit ? wicketPts : wicketPts * 0.2;
        }
      }
    });

    team.bowling.forEach((row) => {
      if (!row.balls && !row.wickets && !row.maidens) return;
      const p = bucket(row.id, row.name, row.image, row.isCaptain, fieldingTeamName);

      if (row.wickets >= 10) p.bowlingPts += 1.5;
      else if (row.wickets >= 5) p.bowlingPts += 1.0;
      else if (row.wickets >= 3) p.bowlingPts += 0.5;

      const teamBowlSR = team.wickets > 0 ? team.legalBalls / team.wickets : 0;
      if (row.wickets > 0 && teamBowlSR > 0) {
        const playerSR = row.balls / row.wickets;
        if (teamBowlSR - playerSR >= 0) {
          p.bowlingPts += (teamBowlSR / playerSR) * (teamBowlSR - playerSR) * srPct;
        }
      }
      if (row.maidens > 0) {
        p.bowlingPts += (row.maidens / maidensPerWkt) * (baseWkt / 10);
      }

      const otherBowlers = team.bowling.filter((other) => other !== row && other.balls > 0);
      const otherBalls = otherBowlers.reduce((sum, other) => sum + other.balls, 0);
      const otherRuns = otherBowlers.reduce((sum, other) => sum + other.runs, 0);
      const parRunsPerBall = otherBalls > 0 ? otherRuns / otherBalls : 1;
      if (row.balls > 0) {
        const parConceded = row.balls * parRunsPerBall;
        if (row.runs > parConceded) p.bowlingPts -= (row.runs - parConceded) / 10;
      }
    });
  });

  return Array.from(players.values())
    .map((p) => ({ ...p, totalPts: p.battingPts + p.bowlingPts + p.fieldingPts }))
    .sort((a, b) => b.totalPts - a.totalPts);
}

export function pickTrophies(
  match: Match,
  ranked: MvpPlayerRow[] = computeMVP(match),
): { potm: MvpPlayerRow | null; fotm: MvpPlayerRow | null } {
  if (!match.result || !match.winnerKey) return { potm: null, fotm: null };
  const winnerName = match[match.winnerKey].name;
  const top3 = ranked.slice(0, 3);
  const potm = top3.find((p) => p.teamName === winnerName) || ranked[0] || null;
  const fotm =
    top3.find((p) => p.teamName !== winnerName && (!potm || p.id !== potm.id)) || null;
  return { potm, fotm };
}

export function getMatchMVPs(
  match: Match,
  ranked: MvpPlayerRow[] = computeMVP(match),
): MvpPlayerRow[] {
  const { potm } = pickTrophies(match, ranked);
  return potm ? [potm] : [];
}

export function computeSessionMVP(matches: Match[]): SessionMvpRow[] {
  const totals = new Map<
    string,
    {
      id: string;
      name: string;
      image?: string | null;
      battingPts: number;
      bowlingPts: number;
      fieldingPts: number;
      matchMvpCount: number;
    }
  >();

  const ordered = matches
    .filter((match) => match.status === "completed")
    .sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));

  for (const match of ordered) {
    const ranked = computeMVP(match);
    const potm = getMatchMVPs(match, ranked)[0] || null;
    ranked.forEach((player) => {
      if (!totals.has(player.id)) {
        totals.set(player.id, {
          id: player.id,
          name: player.name,
          image: player.image,
          battingPts: 0,
          bowlingPts: 0,
          fieldingPts: 0,
          matchMvpCount: 0,
        });
      }
      const t = totals.get(player.id)!;
      t.battingPts += player.battingPts;
      t.bowlingPts += player.bowlingPts;
      t.fieldingPts += player.fieldingPts;
      if (potm && potm.id === player.id) t.matchMvpCount += 1;
    });
  }

  return Array.from(totals.values())
    .map((t) => ({
      ...t,
      totalPts: t.battingPts + t.bowlingPts + t.fieldingPts,
    }))
    .sort((a, b) => b.totalPts - a.totalPts || b.matchMvpCount - a.matchMvpCount);
}
