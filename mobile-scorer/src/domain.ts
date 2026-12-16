export type DocumentBucket = "players" | "teams" | "tournaments" | "matches";

export interface ArchivedPlayerTournamentStats {
  matchMvpCount: number;
  turfMvpCount: number;
  mvpPoints: number;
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
  };
  bowling: {
    wickets: number;
    maidens: number;
    hatTricks: number;
    innings: number;
    noBalls: number;
    wideRuns: number;
    ballsBowled: number;
    runsConceded: number;
    dots: number;
  };
}

export interface Player {
  _id: string;
  name: string;
  role: "Batsmen" | "Bowler" | "All Rounder";
  handed: "Right Handed" | "Left Handed";
  image?: string | null;
  image2?: string | null;
  archivedTurfStats?: Record<string, ArchivedPlayerTournamentStats>;
  createdAt: string;
}

export interface Team {
  _id: string;
  name: string;
  logo?: string | null;
  players: string[];
  captain: string;
  createdAt: string;
}

export interface Tournament {
  _id: string;
  name: string;
  date: string | null;
  overs: number;
  allowSuperOver: boolean;
  totalFixtures: number | null;
  status: "active" | "ended";
  turfMvpAwarded?: boolean;
  turfMvpWinners?: string[];
  createdAt: string;
}

export interface BattingPlayer {
  id: string;
  name: string;
  image?: string | null;
  isCaptain?: boolean;
  runs: number;
  balls: number;
  dots: number;
  fours: number;
  sixes: number;
  status: "yet_to_bat" | "batting" | "out" | "retired";
  dismissalText: string | null;
  battingOrder: number | null;
  isSubstitute?: boolean;
  inSubstitution?: boolean;
  inningsCount?: number;
  outCount?: number;
  reentryEligible?: boolean;
  reentryWaitForId?: string | null;
}

export interface BowlingPlayer {
  id: string;
  name: string;
  image?: string | null;
  isCaptain?: boolean;
  balls: number;
  noBalls: number;
  wideRuns: number;
  dots: number;
  overs: number;
  maidens: number;
  runs: number;
  wickets: number;
  wicketStreak?: number;
  hatTrick?: boolean;
  isSubstitute?: boolean;
  inSubstitution?: boolean;
  wrongBowlerOnly?: boolean;
}

export interface OverBowlerBase {
  over: number;
  bowlerId: string;
  balls: number;
  runs: number;
  wickets: number;
  dots: number;
  noBalls: number;
  wideRuns: number;
  wicketStreak: number;
  hatTrick: boolean;
  outIds: string[];
}

export interface MatchTeam {
  name: string;
  captainId: string | null;
  captainName: string | null;
  captainImage: string | null;
  batting: BattingPlayer[];
  bowling: BowlingPlayer[];
  strikerId: string | null;
  nonStrikerId: string | null;
  currentBowlerId: string | null;
  currentOverBowlerId: string | null;
  keeperId: string | null;
  keeperName: string | null;
  legalBalls: number;
  currentOverBalls: string[];
  currentOverRuns: number;
  overStarted: boolean;
  overBowlerBase: OverBowlerBase | null;
  overSplit: boolean;
  totalRuns: number;
  wickets: number;
  wicketLimit: number | null;
  extraWides: number;
  extraNoBalls: number;
  endedEarly: boolean;
  statsAggregated: boolean;
}

export interface BallEvent {
  kind?: string;
  source?: string;
  role?: string;
  askedPlayer?: string | null;
  answer?: "yes" | "no" | null;
  strikeRotated?: boolean;
  previousStriker?: string;
  previousNonStriker?: string;
  previousBatter?: string;
  previousBowler?: string;
  batter?: string;
  strikerId?: string | null;
  nonStrikerId?: string | null;
  eventId: string;
  innings: "team1" | "team2";
  over: number;
  ball: number | null;
  legal: boolean;
  delivery: boolean;
  sentence: string;
  payload: Record<string, unknown>;
  wideCount?: number;
  striker: string;
  nonStriker: string;
  bowler: string;
  createdAt: string;
}

export interface Match {
  _id: string;
  overs: number;
  battingFirst: "team1" | "team2";
  currentInnings: "team1" | "team2";
  team1: MatchTeam;
  team2: MatchTeam;
  status: "live" | "completed";
  result: string | null;
  winnerKey: "team1" | "team2" | null;
  tournamentId: string;
  team1TeamId: string | null;
  team2TeamId: string | null;
  lastBallSnapshots: Match[];
  redoBallSnapshots: Match[];
  processedBallActionIds: string[];
  ballEvents: BallEvent[];
  stage: "fixture" | "semifinal" | "final" | "superover";
  isSuperOver: boolean;
  isTemporary?: boolean;
  superOverParentId: string | null;
  superOverMatchId: string | null;
  createdAt: string;
}

export interface BallRulesResult {
  ok: boolean;
  error?: string;
}
