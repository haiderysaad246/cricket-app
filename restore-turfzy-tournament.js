require("dotenv").config();
const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const Match = require("./models/matches");
const Player = require("./models/player.model");
const Team = require("./models/team.model");
const Tournament = require("./models/tcl.model");
const { computeMVP } = require("./utils/mvp");

const BACKUP_PATH = path.join(__dirname, "turfzy-full-records-backup.json");
const EXPECTED_TOURNAMENT_ID = "6b0ad5f7172158d6f43cf82a";
const CORRECTED_MATCH_ID = "6b0af2d138fb04c9549c70f1";
const ABIDEEN_BOUNDARY_MATCH_ID = "6b0ae4f838fb04c9549c70ee";
const ABIDEEN_ID = "6a78c758e7d868b7ff02a12f";
const SOURCE_BATTER = "Zaid Ansari";
const CREDITED_BATTER = "Faraz";
const BOUNDARY_CORRECTED_BATTER = "Abideen";
const APPLY = process.argv.includes("--apply");
const BATTING_FIELDS = [
    "runs", "matches", "innings", "ballsFaced", "dots", "fours", "sixes",
    "ducks", "highest", "highestBalls",
];
const BOWLING_FIELDS = [
    ["bowlingInnings", "innings"], ["wickets", "wickets"],
    ["ballsBowled", "ballsBowled"], ["bowlingDots", "dots"],
    ["noBalls", "noBalls"], ["wideRuns", "wideRuns"],
    ["runsConceded", "runsConceded"], ["maidens", "maidens"],
    ["overs", "overs"], ["hatTricks", "hatTricks"],
];

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function isSix(event) {
    return event?.payload?.type === "six"
        || (event?.payload?.type === "noball" && event.payload.noballBoundary === "six");
}

function applySixAttribution(matches) {
    const changes = [];

    for (const match of matches) {
        for (const innings of ["team1", "team2"]) {
            const events = (match.ballEvents || []).filter((event) =>
                event.innings === innings && event.striker === SOURCE_BATTER && isSix(event)
            );
            if (!events.length) continue;

            const batting = match[innings].batting || [];
            const source = batting.find((row) => row.name === SOURCE_BATTER);
            const target = batting.find((row) => row.name === CREDITED_BATTER);
            assert(source && target, `Missing ${SOURCE_BATTER} or ${CREDITED_BATTER} batting row in ${match._id}/${innings}`);
            assert(source.sixes === events.length, `Unexpected six count for ${SOURCE_BATTER} in ${match._id}/${innings}`);
            assert(source.runs >= events.length * 6 && source.balls >= events.length,
                `Insufficient batting figures to transfer in ${match._id}/${innings}`);

            source.runs -= events.length * 6;
            source.balls -= events.length;
            source.sixes -= events.length;
            target.runs += events.length * 6;
            target.balls += events.length;
            target.sixes += events.length;
            changes.push({ matchId: String(match._id), innings, sixes: events.length });
        }
    }

    const total = changes.reduce((sum, change) => sum + change.sixes, 0);
    assert(total === 2, `Expected exactly 2 Zaid Ansari sixes to transfer; found ${total}`);
    assert(changes.length === 1 && changes[0].matchId === CORRECTED_MATCH_ID,
        "Unexpected matches contain Zaid Ansari sixes");
    return changes;
}

function correctAbideenBoundaries(matches) {
    const match = matches.find((item) => String(item._id) === ABIDEEN_BOUNDARY_MATCH_ID);
    assert(match, `Missing boundary correction match ${ABIDEEN_BOUNDARY_MATCH_ID}`);
    const batting = match.team2.batting || [];
    const row = batting.find((item) => String(item.id) === ABIDEEN_ID);
    assert(row && row.name === BOUNDARY_CORRECTED_BATTER, "Missing Abideen's Match 3 batting row");
    assert(row.runs === 23 && row.balls === 8 && row.fours === 0 && row.sixes === 0,
        "Unexpected original Abideen score in Match 3");

    const expected = [
        { over: 2, ball: 3, runs: 4, bowler: "Anas Haidery" },
        { over: 2, ball: 5, runs: 6, bowler: "Anas Haidery" },
        { over: 4, ball: 5, runs: 6, bowler: "Abdullah Haidery" },
        { over: 4, ball: 6, runs: 6, bowler: "Abdullah Haidery" },
    ];
    for (const delivery of expected) {
        const event = (match.ballEvents || []).find((item) =>
            item.innings === "team2"
            && item.over === delivery.over
            && item.ball === delivery.ball
            && item.striker === BOUNDARY_CORRECTED_BATTER
        );
        assert(event && event.bowler === delivery.bowler
            && event.payload?.type === "runs_extra"
            && event.payload.runs === delivery.runs,
        `Unexpected Match 3 delivery at ${delivery.over}.${delivery.ball}`);
        const type = delivery.runs === 4 ? "four" : "six";
        event.payload.type = type;
        delete event.payload.runs;
        event.sentence = `${BOUNDARY_CORRECTED_BATTER} hits ${type} to ${event.bowler}`;
    }

    row.fours += 1;
    row.sixes += 3;
    return {
        matchId: ABIDEEN_BOUNDARY_MATCH_ID,
        player: BOUNDARY_CORRECTED_BATTER,
        fours: 1,
        sixes: 3,
        deliveries: expected.map(({ over, ball, runs }) => ({ over, ball, runs })),
    };
}

function isAbideenBoundaryEvent(event, delivery) {
    return event?.innings === "team2"
        && event.over === delivery.over
        && event.ball === delivery.ball
        && event.striker === BOUNDARY_CORRECTED_BATTER;
}

function existingAbideenCorrectionState(currentMatch, originalMatch, correctedMatch) {
    const currentRow = currentMatch.team2.batting.find((row) => String(row.id) === ABIDEEN_ID);
    const originalRow = originalMatch.team2.batting.find((row) => String(row.id) === ABIDEEN_ID);
    const correctedRow = correctedMatch.team2.batting.find((row) => String(row.id) === ABIDEEN_ID);
    const originalState = currentRow?.runs === originalRow.runs
        && currentRow?.balls === originalRow.balls
        && currentRow?.fours === originalRow.fours
        && currentRow?.sixes === originalRow.sixes;
    const correctedState = currentRow?.runs === correctedRow.runs
        && currentRow?.balls === correctedRow.balls
        && currentRow?.fours === correctedRow.fours
        && currentRow?.sixes === correctedRow.sixes;
    const deliveries = [
        { over: 2, ball: 3 }, { over: 2, ball: 5 },
        { over: 4, ball: 5 }, { over: 4, ball: 6 },
    ];
    const eventsMatch = (expectedMatch) => deliveries.every((delivery) => {
        const current = currentMatch.ballEvents.find((event) => isAbideenBoundaryEvent(event, delivery));
        const expected = expectedMatch.ballEvents.find((event) => isAbideenBoundaryEvent(event, delivery));
        return current && expected
            && current.bowler === expected.bowler
            && current.sentence === expected.sentence
            && current.payload?.type === expected.payload?.type
            && current.payload?.runs === expected.payload?.runs;
    });

    if (originalState && eventsMatch(originalMatch)) return "pending";
    if (correctedState && eventsMatch(correctedMatch)) return "corrected";
    throw new Error("Existing Match 3 has unexpected Abideen batting figures or delivery records");
}

function emptyTotals() {
    return {
        runs: 0, matches: 0, innings: 0, ballsFaced: 0, dots: 0, fours: 0,
        sixes: 0, ducks: 0, timesOut: 0, highest: 0, highestBalls: 0,
        bowlingInnings: 0, wickets: 0, ballsBowled: 0, bowlingDots: 0,
        noBalls: 0, wideRuns: 0, runsConceded: 0, maidens: 0, overs: 0,
        hatTricks: 0,
    };
}

function addMatchTotals(totalsByPlayer, match) {
    for (const teamKey of ["team1", "team2"]) {
        const team = match[teamKey];
        if (!team) continue;

        for (const row of team.batting || []) {
            if (!row.id || row.status === "yet_to_bat") continue;
            const id = String(row.id);
            if (!totalsByPlayer.has(id)) totalsByPlayer.set(id, emptyTotals());
            const total = totalsByPlayer.get(id);
            total.runs += row.runs || 0;
            total.matches += 1;
            total.innings += 1;
            total.ballsFaced += row.balls || 0;
            total.dots += row.dots || 0;
            total.fours += row.fours || 0;
            total.sixes += row.sixes || 0;
            if (row.status === "out") {
                total.timesOut += 1;
                if (!row.runs) total.ducks += 1;
            }
            if ((row.runs || 0) > total.highest
                || (row.runs > 0 && row.runs === total.highest
                    && (!total.highestBalls || row.balls < total.highestBalls))) {
                total.highest = row.runs || 0;
                total.highestBalls = row.balls || 0;
            }
        }

        for (const row of team.bowling || []) {
            if (!row.id || (!row.balls && !row.runs && !row.wickets)) continue;
            const id = String(row.id);
            if (!totalsByPlayer.has(id)) totalsByPlayer.set(id, emptyTotals());
            const total = totalsByPlayer.get(id);
            total.bowlingInnings += 1;
            total.wickets += row.wickets || 0;
            total.ballsBowled += row.balls || 0;
            total.bowlingDots += row.dots || 0;
            total.noBalls += row.noBalls || 0;
            total.wideRuns += row.wideRuns || 0;
            total.runsConceded += row.runs || 0;
            total.maidens += row.maidens || 0;
            total.overs += row.overs || 0;
            total.hatTricks += row.hatTrick ? 1 : 0;
        }
    }
}

function getTotals(matches) {
    const totals = new Map();
    matches.forEach((match) => addMatchTotals(totals, match));
    return totals;
}

function participantIds(match) {
    return [...new Set(["team1", "team2"].flatMap((teamKey) =>
        [...(match[teamKey].batting || []), ...(match[teamKey].bowling || [])]
            .map((row) => row.id)
            .filter(Boolean)
            .map(String)
    ))];
}

function verifyProfileTotals(playersById, totals, correctedTotals, participantIdSet) {
    const mismatches = [];
    for (const id of participantIdSet) {
        const player = playersById.get(id);
        assert(player, `Missing player document: ${id}`);
        const batting = player.turfStats?.batting || {};
        const bowling = player.turfStats?.bowling || {};
        const original = totals.get(id) || emptyTotals();
        const corrected = correctedTotals.get(id) || emptyTotals();

        const expectedValue = (field) => {
            const actual = field.startsWith("bowling:")
                ? (bowling[field.slice(8)] || 0)
                : (batting[field] || 0);
            const key = field.startsWith("bowling:") ? field.slice(8) : field;
            const originalValue = field.startsWith("bowling:")
                ? original[BOWLING_FIELDS.find(([, target]) => target === key)[0]]
                : original[key];
            const correctedValue = field.startsWith("bowling:")
                ? corrected[BOWLING_FIELDS.find(([, target]) => target === key)[0]]
                : corrected[key];
            return actual === originalValue || actual === correctedValue;
        };

        const battingOk = BATTING_FIELDS.every(expectedValue);
        const bowlingOk = BOWLING_FIELDS.every(([, field]) => expectedValue(`bowling:${field}`));
        if (!battingOk || !bowlingOk) mismatches.push(player.name);
    }
    assert(!mismatches.length,
        `Player profile totals do not reconcile with current matches plus Turfzy backup: ${mismatches.join(", ")}`);
}

function creditMarkers(matches, markerByPlayer) {
    for (const match of matches) {
        const matchId = String(match._id);
        for (const id of participantIds(match)) {
            if (!markerByPlayer.has(id)) markerByPlayer.set(id, { stats: new Set(), mvp: new Set() });
            markerByPlayer.get(id).stats.add(matchId);
        }
        const winner = computeMVP(match)[0];
        assert(winner, `No MVP candidate for ${matchId}`);
        if (!markerByPlayer.has(String(winner.id))) {
            markerByPlayer.set(String(winner.id), { stats: new Set(), mvp: new Set() });
        }
        markerByPlayer.get(String(winner.id)).mvp.add(matchId);
    }
}

function toTournamentDocument(data) {
    return new Tournament(data).toObject({ depopulate: true, minimize: false });
}

function toMatchDocument(data) {
    const prepared = clone(data);
    prepared.ballEvents = (prepared.ballEvents || []).map((event) => ({
        ...event,
        createdAt: event.createdAt ? new Date(event.createdAt) : event.createdAt,
    }));
    return new Match(prepared).toObject({ depopulate: true, minimize: false });
}

async function run() {
    const backup = JSON.parse(fs.readFileSync(BACKUP_PATH, "utf8"));
    assert(String(backup.sourceTournamentId) === EXPECTED_TOURNAMENT_ID, "Unexpected Turfzy tournament ID in backup");
    assert(backup.matches.length === 7 && backup.totalBallEvents === 433, "Unexpected backup match/event counts");
    assert(backup.matches.every((match) => String(match.tournamentId) === EXPECTED_TOURNAMENT_ID),
        "Backup contains a match from another tournament");
    assert(backup.matches.every((match) => match.status === "completed" && match.mvpAwarded),
        "Backup must contain completed matches with already-awarded MVPs");
    assert(backup.matches.every((match) => match.team1.statsAggregated && match.team2.statsAggregated),
        "Backup must show both innings' profile stats were already aggregated");

    const originalMatches = clone(backup.matches);
    const correctedMatches = clone(backup.matches);
    const changes = applySixAttribution(correctedMatches);
    const boundaryCorrection = correctAbideenBoundaries(correctedMatches);
    const originalWinners = originalMatches.map((match) => String(computeMVP(match)[0]?.id));
    const correctedWinners = correctedMatches.map((match) => String(computeMVP(match)[0]?.id));
    assert(JSON.stringify(originalWinners) === JSON.stringify(correctedWinners),
        "The six attribution changes a historical Match MVP award; manual review is required");

    await mongoose.connect(process.env.MONGO_URL || "mongodb://127.0.0.1:27017/cricket", {
        serverSelectionTimeoutMS: 10000,
    });

    try {
        const matchIds = backup.matches.map((match) => match._id);
        const participantIdSet = new Set(backup.matches.flatMap(participantIds));
        const teamIds = [...new Set(backup.matches.flatMap((match) =>
            [match.team1TeamId, match.team2TeamId].filter(Boolean).map(String)
        ))];
        const [tournament, existingMatches, existingTeams, playerDocs, currentMatches] = await Promise.all([
            Tournament.findById(EXPECTED_TOURNAMENT_ID).lean(),
            Match.find({ _id: { $in: matchIds } }).lean(),
            Team.find({ _id: { $in: teamIds } }).select("_id").lean(),
            Player.find({ _id: { $in: [...participantIdSet] } }).select(
                "_id name turfStats matchMvpCount statsAppliedMatchIds mvpAppliedMatchIds"
            ).lean(),
            Match.find({ status: "completed", _id: { $nin: matchIds } }).lean(),
        ]);

        assert(existingTeams.length === teamIds.length, "One or more referenced Teams are missing");
        assert(playerDocs.length === participantIdSet.size, "One or more referenced Players are missing");
        assert(existingMatches.length === 0 || existingMatches.length === backup.matches.length,
            "Only some backed-up matches exist; refusing a partial restore");
        if (tournament) {
            assert(tournament.name === backup.tournament.name
                && tournament.date === backup.tournament.date
                && tournament.overs === backup.tournament.overs,
            "A different tournament already uses the backup ID");
            assert(existingMatches.length === backup.matches.length,
                "Tournament exists without all seven backed-up matches");
        } else {
            assert(existingMatches.length === 0, "Backed-up match IDs exist without their tournament");
        }

        const existingIds = new Set(existingMatches.map((match) => String(match._id)));
        const otherMatches = currentMatches.filter((match) => !existingIds.has(String(match._id)));
        const originalTotals = getTotals([...otherMatches, ...originalMatches]);
        const correctedTotals = getTotals([...otherMatches, ...correctedMatches]);
        const playersById = new Map(playerDocs.map((player) => [String(player._id), player]));
        verifyProfileTotals(playersById, originalTotals, correctedTotals, participantIdSet);

        const expectedMvpCounts = new Map();
        for (const match of [...otherMatches, ...originalMatches]) {
            const winner = computeMVP(match)[0];
            assert(winner, `No MVP candidate for ${match._id}`);
            const id = String(winner.id);
            expectedMvpCounts.set(id, (expectedMvpCounts.get(id) || 0) + 1);
        }
        for (const id of participantIdSet) {
            const player = playersById.get(id);
            const expected = expectedMvpCounts.get(id) || 0;
            assert((player.matchMvpCount || 0) === expected,
                `Match MVP count does not reconcile for ${player.name}`);
        }

        const existingById = new Map(existingMatches.map((match) => [String(match._id), match]));
        let boundaryCorrectionState = existingMatches.length ? "corrected" : "new";
        if (existingMatches.length) {
            for (const match of correctedMatches) {
                const current = existingById.get(String(match._id));
                assert(current.status === "completed" && String(current.tournamentId) === EXPECTED_TOURNAMENT_ID,
                    `Existing match ${match._id} does not match the backup`);
                assert((current.ballEvents || []).length === (match.ballEvents || []).length,
                    `Existing match ${match._id} has a different event count`);
                assert(current.mvpAwarded === true, `Existing match ${match._id} has not awarded its MVP`);
            }
            boundaryCorrectionState = existingAbideenCorrectionState(
                existingById.get(ABIDEEN_BOUNDARY_MATCH_ID),
                originalMatches.find((match) => String(match._id) === ABIDEEN_BOUNDARY_MATCH_ID),
                correctedMatches.find((match) => String(match._id) === ABIDEEN_BOUNDARY_MATCH_ID)
            );
        }

        const markerByPlayer = new Map();
        creditMarkers(correctedMatches, markerByPlayer);
        if (!APPLY) {
            console.log(JSON.stringify({
                mode: "dry-run",
                tournamentId: EXPECTED_TOURNAMENT_ID,
                tournamentExists: !!tournament,
                completedMatchesToRestore: backup.matches.length,
                ballEvents: backup.totalBallEvents,
                attributionChanges: changes,
                boundaryCorrection,
                boundaryCorrectionState,
                playersVerified: participantIdSet.size,
                profileStatsReconcile: true,
                matchMvpWinnersUnchanged: true,
                nextStep: "Re-run with --apply to restore the tournament and its matches.",
            }, null, 2));
            return;
        }

        if (!tournament) {
            await Tournament.collection.insertOne(toTournamentDocument(backup.tournament));
        }
        if (!existingMatches.length) {
            await Match.collection.insertMany(correctedMatches.map(toMatchDocument), { ordered: true });
        } else if (boundaryCorrectionState === "pending") {
            const storedMatch = await Match.findById(ABIDEEN_BOUNDARY_MATCH_ID);
            const correctedMatch = correctedMatches.find((match) =>
                String(match._id) === ABIDEEN_BOUNDARY_MATCH_ID
            );
            const row = storedMatch.team2.batting.find((item) => String(item.id) === ABIDEEN_ID);
            const correctedRow = correctedMatch.team2.batting.find((item) => String(item.id) === ABIDEEN_ID);
            const correctedEvents = new Map(correctedMatch.ballEvents
                .filter((event) => event.innings === "team2"
                    && event.striker === BOUNDARY_CORRECTED_BATTER
                    && ["four", "six"].includes(event.payload?.type))
                .map((event) => [`${event.over}.${event.ball}`, event]));
            storedMatch.ballEvents = storedMatch.ballEvents.map((event) => {
                const correctedEvent = correctedEvents.get(`${event.over}.${event.ball}`);
                if (!correctedEvent || !isAbideenBoundaryEvent(event, correctedEvent)) return event;
                return {
                    ...event,
                    payload: correctedEvent.payload,
                    sentence: correctedEvent.sentence,
                };
            });
            row.fours = correctedRow.fours;
            row.sixes = correctedRow.sixes;
            storedMatch.markModified("team2");
            storedMatch.markModified("ballEvents");
            await storedMatch.save({ timestamps: false });
        }

        for (const [id, player] of playersById) {
            const total = correctedTotals.get(id);
            const marker = markerByPlayer.get(id);
            const update = { $addToSet: {} };
            if (marker?.stats.size) {
                update.$addToSet.statsAppliedMatchIds = { $each: [...marker.stats] };
            }
            if (marker?.mvp.size) {
                update.$addToSet.mvpAppliedMatchIds = { $each: [...marker.mvp] };
            }

            if (player.name === SOURCE_BATTER || player.name === CREDITED_BATTER) {
                const batting = player.turfStats?.batting || {};
                const average = (batting.timesOut || 0) > 0
                    ? Number((total.runs / batting.timesOut).toFixed(2))
                    : total.runs;
                const strikeRate = total.ballsFaced > 0
                    ? Number(((total.runs / total.ballsFaced) * 100).toFixed(2))
                    : 0;
                update.$set = {
                    "turfStats.batting.runs": total.runs,
                    "turfStats.batting.ballsFaced": total.ballsFaced,
                    "turfStats.batting.sixes": total.sixes,
                    "turfStats.batting.highest": total.highest,
                    "turfStats.batting.highestBalls": total.highestBalls,
                    "turfStats.batting.average": average,
                    "turfStats.batting.strikeRate": strikeRate,
                };
            }
            if (player.name === BOUNDARY_CORRECTED_BATTER && String(player._id) === ABIDEEN_ID) {
                update.$set = {
                    ...(update.$set || {}),
                    "turfStats.batting.fours": total.fours,
                    "turfStats.batting.sixes": total.sixes,
                };
            }

            if (Object.keys(update.$addToSet).length || update.$set) {
                const result = await Player.updateOne({ _id: id }, update);
                assert(result.matchedCount === 1, `Could not update player ${player.name}`);
            }
        }

        const [restoredTournament, restoredMatches, correctedPlayerDocs] = await Promise.all([
            Tournament.findById(EXPECTED_TOURNAMENT_ID).lean(),
            Match.find({ tournamentId: EXPECTED_TOURNAMENT_ID, status: "completed" }).lean(),
            Player.find({ _id: { $in: [...participantIdSet] } }).select(
                "_id name turfStats.batting matchMvpCount statsAppliedMatchIds mvpAppliedMatchIds"
            ).lean(),
        ]);
        assert(restoredTournament && restoredMatches.length === backup.matches.length,
            "Post-restore tournament or match count verification failed");
        assert(restoredMatches.reduce((sum, match) => sum + (match.ballEvents || []).length, 0) === backup.totalBallEvents,
            "Post-restore ball-event count verification failed");
        const correctedMatch = restoredMatches.find((match) => String(match._id) === CORRECTED_MATCH_ID);
        const zaid = correctedMatch.team2.batting.find((row) => row.name === SOURCE_BATTER);
        const faraz = correctedMatch.team2.batting.find((row) => row.name === CREDITED_BATTER);
        assert(zaid.runs === 4 && zaid.balls === 3 && zaid.sixes === 0
            && faraz.runs === 23 && faraz.balls === 11 && faraz.sixes === 2,
        "Post-restore Zaid/Faraz scorecard verification failed");
        const abideenMatch = restoredMatches.find((match) =>
            String(match._id) === ABIDEEN_BOUNDARY_MATCH_ID
        );
        const abideenRow = abideenMatch.team2.batting.find((row) => String(row.id) === ABIDEEN_ID);
        const abideenBoundaryEvents = abideenMatch.ballEvents.filter((event) =>
            event.innings === "team2"
            && event.striker === BOUNDARY_CORRECTED_BATTER
            && (event.payload?.type === "four" || event.payload?.type === "six")
        );
        assert(abideenRow.runs === 23 && abideenRow.balls === 8
            && abideenRow.fours === 1 && abideenRow.sixes === 3
            && abideenBoundaryEvents.length === 4,
        "Post-restore Abideen boundary verification failed");
        const restoredPlayersById = new Map(correctedPlayerDocs.map((player) => [String(player._id), player]));
        for (const name of [SOURCE_BATTER, CREDITED_BATTER, BOUNDARY_CORRECTED_BATTER]) {
            const player = correctedPlayerDocs.find((candidate) => candidate.name === name);
            const total = correctedTotals.get(String(player._id));
            const batting = player.turfStats.batting;
            const profileMatches = name === BOUNDARY_CORRECTED_BATTER
                ? batting.fours === total.fours && batting.sixes === total.sixes
                : batting.runs === total.runs
                    && batting.ballsFaced === total.ballsFaced
                    && batting.sixes === total.sixes
                    && batting.highest === total.highest
                    && batting.highestBalls === total.highestBalls;
            assert(profileMatches,
            `Post-restore profile verification failed for ${name}`);
        }
        for (const match of correctedMatches) {
            const matchId = String(match._id);
            for (const id of participantIds(match)) {
                assert(restoredPlayersById.get(id)?.statsAppliedMatchIds?.includes(matchId),
                    `Missing stats idempotency marker for ${matchId}/${id}`);
            }
            const winner = computeMVP(match)[0];
            assert(restoredPlayersById.get(String(winner.id))?.mvpAppliedMatchIds?.includes(matchId),
                `Missing Match MVP idempotency marker for ${matchId}`);
        }
        console.log(JSON.stringify({
            mode: "applied",
            tournament: restoredTournament.name,
            tournamentId: String(restoredTournament._id),
            matchesRestored: restoredMatches.length,
            ballEventsRestored: backup.totalBallEvents,
            attribution: { source: SOURCE_BATTER, creditedTo: CREDITED_BATTER, sixes: 2 },
            boundaryCorrection,
            playerProfilesCorrected: [SOURCE_BATTER, CREDITED_BATTER, BOUNDARY_CORRECTED_BATTER],
            matchMvpWinnersUnchanged: true,
        }, null, 2));
    } finally {
        await mongoose.disconnect();
    }
}

run().catch((error) => {
    console.error("Turfzy restore failed:", error.message);
    process.exitCode = 1;
});
