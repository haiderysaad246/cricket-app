import assert from "node:assert/strict";
import test from "node:test";
import { createTournamentArchive } from "../src/tournamentArchive.ts";

const tournament = {
  _id: "tournament-1",
  name: "Local Cup",
  date: "2026-01-01",
  overs: 6,
  allowSuperOver: true,
  totalFixtures: 4,
  status: "active",
  turfMvpAwarded: false,
  turfMvpWinners: [],
  createdAt: "2026-01-01T10:00:00.000Z",
};

const players = [
  {
    _id: "player-1",
    name: "Alex",
    role: "Batsmen",
    handed: "Right Handed",
    createdAt: "2026-01-01T10:00:00.000Z",
  },
];

const teams = [
  {
    _id: "team-1",
    name: "Rovers",
    logo: null,
    players: ["player-1"],
    captain: "player-1",
    createdAt: "2026-01-01T10:00:00.000Z",
  },
];

function makeMatch(id, createdAt, tournamentId) {
  return {
    _id: id,
    overs: 6,
    battingFirst: "team1",
    currentInnings: "team1",
    team1: { name: "Rovers", batting: [], bowling: [] },
    team2: { name: "Rivals", batting: [], bowling: [] },
    status: "live",
    result: null,
    winnerKey: null,
    tournamentId,
    team1TeamId: "team-1",
    team2TeamId: null,
    lastBallSnapshots: [],
    redoBallSnapshots: [],
    processedBallActionIds: [],
    ballEvents: [],
    stage: "fixture",
    isSuperOver: false,
    superOverParentId: null,
    superOverMatchId: null,
    createdAt,
  };
}

test("archive contains the selected tournament's ordered matches and full scoring history", () => {
  const first = makeMatch("match-1", "2026-01-02T10:00:00.000Z", tournament._id);
  first.ballEvents = [
    {
      eventId: "event-1",
      innings: "team1",
      over: 1,
      ball: 1,
      payload: { type: "out", fielderId: "player-1" },
      sentence: "Alex is out",
    },
  ];
  first.lastBallSnapshots = [{ team1: { batting: [{ id: "player-1" }] } }];
  const second = makeMatch("match-2", "2026-01-03T10:00:00.000Z", tournament._id);
  const unrelated = makeMatch("match-3", "2026-01-01T10:00:00.000Z", "other-tournament");

  const archive = createTournamentArchive(
    tournament,
    players,
    teams,
    [second, unrelated, first],
  );

  assert.equal(archive.format, "cricket-offline-tournament");
  assert.equal(archive.version, 1);
  assert.equal(archive.tournament._id, tournament._id);
  assert.deepEqual(archive.matches.map((match) => match._id), ["match-1", "match-2"]);
  assert.deepEqual(archive.matches[0].ballEvents, first.ballEvents);
  assert.deepEqual(archive.matches[0].lastBallSnapshots, first.lastBallSnapshots);
  assert.deepEqual(archive.players, players);
  assert.deepEqual(archive.teams, teams);
  assert.notEqual(archive.exportedAt, "");
});
