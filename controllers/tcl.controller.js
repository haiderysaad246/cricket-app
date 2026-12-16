const Team = require("../models/team.model");
const Match = require("../models/matches");
const Tournament = require("../models/tcl.model");
const Player = require("../models/player.model");
const mongoose = require("mongoose");
const { computeMVP, computeSessionMVP } = require("../utils/mvp");

function playerReferenceId(value) {
    if (!value) return null;
    return String(value._id || value);
}

// ---- Points table computation (shared with points.controller.js) ----
// Ranks teams by points (2 per win, 1 per tie), then NRR, then wins.
// Returns an array of { id, name, logo, points, nrr, wins, ... } sorted
// best-to-worst. Used to decide which teams qualify for semifinals.
async function computePointsTable(tournamentId) {
    // Super Over matches are their own Match doc (for reusing the scoring
    // engine) but must never count as a played fixture for points/NRR —
    // the tied parent match already counted itself as a tie.
    const matches = await Match.find({
        tournamentId, status: "completed", stage: { $ne: "superover" }, isTemporary: { $ne: true },
    })
        .populate("team1TeamId", "name logo")
        .populate("team2TeamId", "name logo")
        .lean();

    const allTeams = await Team.find({}).lean();
    const teamsByName = new Map(allTeams.map((t) => [t.name, t]));

    const stats = new Map();
    const ensureTeam = (id, name, logo) => {
        const key = id ? String(id) : name;
        if (!stats.has(key)) stats.set(key, {
            id: id || null, name: name || "Unknown", logo: logo || null,
            played: 0, wins: 0, losses: 0, ties: 0,
            runsFor: 0, ballsFaced: 0, runsAgainst: 0, ballsBowled: 0,
        });
        if (logo) stats.get(key).logo = logo;
        return stats.get(key);
    };

    allTeams.forEach((t) => ensureTeam(String(t._id), t.name, t.logo));

    for (const m of matches) {
        let team1Doc = m.team1TeamId && m.team1TeamId._id ? m.team1TeamId : null;
        let team2Doc = m.team2TeamId && m.team2TeamId._id ? m.team2TeamId : null;
        if (!team1Doc) team1Doc = teamsByName.get(m.team1.name) || null;
        if (!team2Doc) team2Doc = teamsByName.get(m.team2.name) || null;
        if (!team1Doc || !team2Doc) continue;

        const t1Key = String(team1Doc._id);
        const t2Key = String(team2Doc._id);
        const team1 = ensureTeam(t1Key, team1Doc.name, team1Doc.logo);
        const team2 = ensureTeam(t2Key, team2Doc.name, team2Doc.logo);

        team1.played += 1;
        team2.played += 1;

        if (m.winnerKey === "team1") { team1.wins += 1; team2.losses += 1; }
        else if (m.winnerKey === "team2") { team2.wins += 1; team1.losses += 1; }
        else { team1.ties += 1; team2.ties += 1; }

        const t1Runs = m.team1.totalRuns || 0;
        const t2Runs = m.team2.totalRuns || 0;
        const allOut = (team) => (team.wickets || 0) >= ((team.batting?.length || 0) - 1);
        const t1Balls = (m.team1.endedEarly || allOut(m.team1)) ? (m.overs * 6) : (m.team1.legalBalls || 0);
        const t2Balls = (m.team2.endedEarly || allOut(m.team2)) ? (m.overs * 6) : (m.team2.legalBalls || 0);

        team1.runsFor += t1Runs; team1.ballsFaced += t1Balls;
        team1.runsAgainst += t2Runs; team1.ballsBowled += t2Balls;
        team2.runsFor += t2Runs; team2.ballsFaced += t2Balls;
        team2.runsAgainst += t1Runs; team2.ballsBowled += t1Balls;
    }

    const table = Array.from(stats.values()).map((t) => {
        const points = (t.wins * 2) + (t.ties * 1);
        const oversFaced = t.ballsFaced / 6;
        const oversBowled = t.ballsBowled / 6;
        const nrr = ((oversFaced > 0 ? t.runsFor / oversFaced : 0) - (oversBowled > 0 ? t.runsAgainst / oversBowled : 0));
        return { ...t, points, nrr: Number.isFinite(nrr) ? Number(nrr.toFixed(3)) : 0 };
    });

    table.sort((a, b) => {
        if (b.points !== a.points) return b.points - a.points;
        if (b.nrr !== a.nrr) return b.nrr - a.nrr;
        return b.wins - a.wins;
    });

    return table;
}

// ---- Playoff auto-creation ----
// Called after any TCL match completes. When all fixtures are done it
// creates 2 semifinal matches (1st vs 4th, 2nd vs 3rd from the points
// table). When both semifinals are done it creates 1 final match with
// the two winners. Each stage only fires once — existing matches of that
// stage prevent re-creation.
const toBattingRow = (p, captainId) => ({
    id: p._id, name: p.name, image: p.image,
    isCaptain: captainId ? String(p._id) === String(captainId) : false,
    runs: 0, balls: 0, fours: 0, sixes: 0,
});
const toBowlingRow = (p, captainId) => ({
    id: p._id, name: p.name, image: p.image,
    isCaptain: captainId ? String(p._id) === String(captainId) : false,
    overs: 0, maidens: 0, runs: 0, wickets: 0,
});

async function createPlayoffMatch(tournamentId, team1Id, team2Id, overs, stage, extra = {}) {
    const [team1, team2] = await Promise.all([
        Team.findById(team1Id).populate("players").populate("captain"),
        Team.findById(team2Id).populate("players").populate("captain"),
    ]);
    if (!team1 || !team2) return null;

    const battingFirstKey = extra.battingFirst === "team2" ? "team2" : "team1";
    return Match.create({
        overs,
        battingFirst: battingFirstKey,
        currentInnings: battingFirstKey,
        tournamentId,
        team1TeamId: team1._id,
        team2TeamId: team2._id,
        stage,
        isSuperOver: !!extra.isSuperOver,
        superOverParentId: extra.superOverParentId || null,
        team1: {
            name: team1.name,
            captainId: team1.captain?._id || null,
            captainName: team1.captain?.name || null,
            captainImage: team1.captain?.image || null,
            batting: team1.players.map((p) => toBattingRow(p, team1.captain?._id)),
            bowling: team2.players.map((p) => toBowlingRow(p, team2.captain?._id)),
        },
        team2: {
            name: team2.name,
            captainId: team2.captain?._id || null,
            captainName: team2.captain?.name || null,
            captainImage: team2.captain?.image || null,
            batting: team2.players.map((p) => toBattingRow(p, team2.captain?._id)),
            bowling: team1.players.map((p) => toBowlingRow(p, team1.captain?._id)),
        },
    });
}

function resetTemporaryBattingRow(row) {
    return {
        id: row.id,
        name: row.name,
        image: row.image,
        isCaptain: false,
        runs: 0,
        balls: 0,
        dots: 0,
        fours: 0,
        sixes: 0,
        status: "yet_to_bat",
        dismissalText: null,
        battingOrder: null,
        isSubstitute: true,
        inSubstitution: true,
        inningsCount: 1,
        outCount: 0,
        reentryEligible: false,
        reentryWaitForId: null,
    };
}

function resetTemporaryBowlingRow(row) {
    return {
        id: row.id,
        name: row.name,
        image: row.image,
        isCaptain: false,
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
        isSubstitute: true,
        inSubstitution: true,
        wrongBowlerOnly: false,
    };
}

function resetTemporaryTeam(team, batting, bowling) {
    return {
        name: team.name,
        captainId: null,
        captainName: null,
        captainImage: null,
        batting: batting.map(resetTemporaryBattingRow),
        bowling: bowling.map(resetTemporaryBowlingRow),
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

async function createTemporarySuperOver(match) {
    const battingFirst = match.battingFirst === "team1" ? "team2" : "team1";
    return Match.create({
        overs: 1,
        battingFirst,
        currentInnings: battingFirst,
        tournamentId: match.tournamentId,
        isTemporary: true,
        stage: "superover",
        isSuperOver: true,
        superOverParentId: match._id,
        team1: resetTemporaryTeam(match.team1, match.team1.batting, match.team1.bowling),
        team2: resetTemporaryTeam(match.team2, match.team2.batting, match.team2.bowling),
    });
}

// ---- Playoff format config ----
// Defines how the semifinal stage is shaped based on how many teams
// qualified (played >= 1 match) in the league stage. To change the
// rules later, just edit this table — nothing else needs to change.
//   "none"        -> not enough teams, no playoff stage created
//   "topper_bye"  -> #1 gets a bye straight to the final; #2 vs #3 play
//                    a single semifinal for the 2nd final spot
//   "top4_bracket"-> standard bracket: #1 vs #4 and #2 vs #3 (2 semifinals),
//                    winners meet in the final
const PLAYOFF_FORMAT_RULES = [
    { minTeams: 6, maxTeams: Infinity, type: "top4_bracket" },
    { minTeams: 4, maxTeams: 5, type: "topper_bye" },
    { minTeams: 0, maxTeams: 3, type: "none" },
];

function getPlayoffFormat(qualifiedCount) {
    const rule = PLAYOFF_FORMAT_RULES.find((r) => qualifiedCount >= r.minTeams && qualifiedCount <= r.maxTeams);
    return rule ? rule.type : "none";
}

// ---- Super Over ----
// A tied TCL match (any stage) auto-spawns a linked Super Over: another
// Match doc, overs=1, 2-wicket cap, same two teams/squads, batting order
// reversed (team that batted second in the tied match bats first). It
// reuses team1/team2TeamId with the SAME team1/team2 mapping as the
// parent, so a Super Over's winnerKey is directly comparable to its
// parent's. If the Super Over itself ties, it chains to another Super
// Over the same way — real Super Overs repeat until decided.
// Turf-only matches (no tournamentId) never get one; they just stay tied.
async function maybeCreateSuperOver(match) {
    if (!match || !match.tournamentId) return;
    if (match.status !== "completed" || match.result !== "Match Tied") return;
    if (match.superOverMatchId) return;
    const tournament = await Tournament.findById(match.tournamentId).select("allowSuperOver").lean();
    if (!tournament || !tournament.allowSuperOver) return;
    const secondBattingKey = match.battingFirst === "team1" ? "team2" : "team1";
    const created = match.isTemporary
        ? await createTemporarySuperOver(match)
        : await createPlayoffMatch(
            match.tournamentId, match.team1TeamId, match.team2TeamId, 1, "superover",
            { battingFirst: secondBattingKey, isSuperOver: true, superOverParentId: match._id }
        );
    if (created) {
        match.superOverMatchId = created._id;
        await match.save();
    }
}
exports.maybeCreateSuperOver = maybeCreateSuperOver;

// Resolves who actually won a match for playoff-progression purposes:
// its own winnerKey if decided outright, otherwise its Super Over's
// winner (recursing through a chain of tied Super Overs). Returns null
// while a tie is still awaiting its Super Over result.
async function resolveWinner(match) {
    if (!match) return null;
    if (match.winnerKey) return match.winnerKey;
    if (match.result === "Match Tied" && match.superOverMatchId) {
        const so = await Match.findById(match.superOverMatchId).lean();
        return resolveWinner(so);
    }
    return null;
}

exports.maybeCreatePlayoffMatches = async (tournamentId) => {
    if (!tournamentId) return;
    const tournament = await Tournament.findOne({ _id: tournamentId, status: "active" });
    if (!tournament) return;

    const allMatches = await Match.find({ tournamentId }).lean();

    // ---- Semifinals: create when all fixtures are completed ----
    const fixtures = allMatches.filter((m) => m.stage === "fixture" && !m.isTemporary);
    const existingSemis = allMatches.filter((m) => m.stage === "semifinal");
    const existingFinal = allMatches.filter((m) => m.stage === "final");

    if (fixtures.length > 0 && fixtures.every((m) => m.status === "completed") && existingSemis.length === 0 && existingFinal.length === 0) {
        const table = await computePointsTable(tournamentId);
        const qualified = table.filter((t) => t.played > 0);
        const overs = tournament.overs || fixtures[0].overs;
        const format = getPlayoffFormat(qualified.length);

        if (format === "topper_bye") {
            // #1 gets a bye to the final. #2 vs #3 play the only semifinal.
            await createPlayoffMatch(tournamentId, qualified[1].id, qualified[2].id, overs, "semifinal");
        } else if (format === "top4_bracket") {
            await createPlayoffMatch(tournamentId, qualified[0].id, qualified[3].id, overs, "semifinal");
            await createPlayoffMatch(tournamentId, qualified[1].id, qualified[2].id, overs, "semifinal");
        }
        // format === "none": not enough qualified teams, no playoff stage.
        return;
    }

    // ---- Final: create when all semifinals are completed AND decided ----
    // "Decided" accounts for a tied semifinal still waiting on its Super
    // Over — the final must not be created until that's resolved.
    const semis = allMatches.filter((m) => m.stage === "semifinal");
    if (semis.length === 0 || existingFinal.length > 0 || !semis.every((m) => m.status === "completed")) return;
    const semiWinners = await Promise.all(semis.map((m) => resolveWinner(m)));
    if (!semiWinners.every(Boolean)) return;

    const overs = tournament.overs || semis[0].overs;

    const table = await computePointsTable(tournamentId);
    const qualified = table.filter((t) => t.played > 0);
    const format = getPlayoffFormat(qualified.length);

    if (format === "topper_bye") {
        const topper = qualified[0];
        const semiWinnerTeamId = semiWinners[0] === "team1" ? semis[0].team1TeamId : semis[0].team2TeamId;
        if (topper && semiWinnerTeamId) {
            await createPlayoffMatch(tournamentId, topper.id, semiWinnerTeamId, overs, "final");
        }
        return;
    }

    if (format === "top4_bracket") {
        const winnerTeamIds = semis.map((m, i) => semiWinners[i] === "team1" ? m.team1TeamId : m.team2TeamId);
        if (winnerTeamIds[0] && winnerTeamIds[1]) {
            await createPlayoffMatch(tournamentId, winnerTeamIds[0], winnerTeamIds[1], overs, "final");
        }
    }
};

exports.index = async (req, res) => {
    try {
        const tournaments = await Tournament.find({ status: "active" }).sort({ createdAt: -1 });
        res.render("tcl/index.ejs", { tournaments });
    } catch (err) {
        console.log(err);
        res.render("tcl/index.ejs", { tournaments: [] });
    }
};

// Creates an empty tournament folder — fixtures (team vs team) get added
// afterwards from the session page using these tournament-wide settings.
exports.createTournament = async (req, res) => {
    try {
        const name = (req.body.name || "").trim();
        if (!name) return res.redirect("/tcl?error=name_required");
        const totalFixturesRaw = (req.body.totalFixtures || '').toString().trim();
        const totalFixturesNum = totalFixturesRaw ? Number(totalFixturesRaw) : null;
        const overs = Number(req.body.overs);
        if (!Number.isInteger(overs) || overs < 1) return res.redirect("/tcl?error=invalid_overs");
        const tournament = await Tournament.create({
            name,
            date: (req.body.date || "").trim() || null,
            overs,
            allowSuperOver: req.body.allowSuperOver === "on",
            totalFixtures: Number.isFinite(totalFixturesNum) && totalFixturesNum > 0 ? totalFixturesNum : null,
        });
        res.redirect("/tcl/session/" + tournament._id);
    } catch (err) {
        console.log(err);
        res.redirect("/tcl?error=create_failed");
    }
};

function matchHasStarted(match) {
    return !!(
        match.team1.strikerId || match.team2.strikerId ||
        match.team1.legalBalls || match.team2.legalBalls
    );
}

exports.updateTournamentSettings = async (req, res) => {
    const tournamentId = req.params.id;
    try {
        const tournament = await Tournament.findOne({ _id: tournamentId, status: "active" });
        if (!tournament) return res.redirect("/tcl?error=not_found");
        const overs = Number(req.body.overs);
        if (!Number.isInteger(overs) || overs < 1) {
            return res.redirect("/tcl/session/" + tournamentId + "?error=invalid_overs");
        }
        const totalFixturesRaw = (req.body.totalFixtures || "").toString().trim();
        const totalFixtures = totalFixturesRaw ? Number(totalFixturesRaw) : null;
        if (totalFixturesRaw && (!Number.isInteger(totalFixtures) || totalFixtures < 1)) {
            return res.redirect("/tcl/session/" + tournamentId + "?error=invalid_total_fixtures");
        }
        if (totalFixtures !== null) {
            const fixtures = await Match.find({ tournamentId, stage: "fixture", isTemporary: { $ne: true } });
            const completedOrStartedCount = fixtures.filter((match) =>
                !match.isTemporary && (match.status === "completed" || matchHasStarted(match))
            ).length;
            if (totalFixtures < completedOrStartedCount) {
                return res.redirect("/tcl/session/" + tournamentId + "?error=fixtures_limit_too_low");
            }
        }

        tournament.overs = overs;
        tournament.allowSuperOver = req.body.allowSuperOver === "on";
        tournament.totalFixtures = totalFixtures;
        await tournament.save();

        const matches = await Match.find({ tournamentId, status: "live" });
        await Promise.all(matches.map(async (match) => {
            if (matchHasStarted(match)) return;
            match.overs = overs;
            await match.save();
        }));
        res.redirect("/tcl/session/" + tournamentId);
    } catch (err) {
        console.log(err);
        res.redirect("/tcl/session/" + tournamentId + "?error=settings_failed");
    }
};

// Ranks a match for the session-page ordering below:
//   0 = in progress (started but not yet completed) — shown first
//   1 = upcoming (not started yet)                  — shown in the middle
//   2 = completed                                    — shown last
// Within each rank matches keep their original fixture order (createdAt).
// Net effect: whichever match is currently live always floats to the top,
// finished matches sink to the bottom, and once every match is completed
// the whole list naturally settles back into the original 1,2,3... order.
const matchRank = (m) => {
    if (m.status === "completed") return 2;
    const started = matchHasStarted(m);
    return started ? 0 : 1;
};

exports.showSession = async (req, res) => {
    try {
        const tournament = await Tournament.findOne({ _id: req.params.id, status: "active" });
        if (!tournament) return res.redirect("/tcl?error=not_found");
        const [teams, matches, fieldingMatches] = await Promise.all([
            Team.find({}).populate("captain", "name image"),
            // Super Over matches are only ever reached via the dropdown on
            // their parent's live card — they never get their own card here.
            Match.find({ tournamentId: tournament._id, stage: { $ne: "superover" } })
                .populate("team1TeamId", "logo")
                .populate("team2TeamId", "logo")
                .sort({ createdAt: 1 }),
            Match.find({ tournamentId: tournament._id })
                .select("stage ballEvents team1.name team1.batting.id team1.batting.name team1.batting.image team1.bowling.id team1.bowling.name team1.bowling.image team2.name team2.batting.id team2.batting.name team2.batting.image team2.bowling.id team2.bowling.name team2.bowling.image")
                .sort({ createdAt: 1 })
                .lean(),
        ]);

        const tournamentPlayersById = new Map();
        fieldingMatches.forEach((match) => {
            ["team1", "team2"].forEach((teamKey) => {
                const team = match[teamKey];
                const otherTeam = match[teamKey === "team1" ? "team2" : "team1"];
                const players = [
                    ...(team.batting || []).map((player) => ({ player, teamName: team.name })),
                    ...(team.bowling || []).map((player) => ({ player, teamName: otherTeam.name })),
                ];
                players.forEach(({ player, teamName }) => {
                    if (!player.id) return;
                    const id = String(player.id);
                    if (!tournamentPlayersById.has(id)) {
                        tournamentPlayersById.set(id, {
                            id,
                            name: player.name || "Unknown player",
                            image: player.image || "",
                            teamNames: [],
                        });
                    }
                    const tournamentPlayer = tournamentPlayersById.get(id);
                    if (teamName && !tournamentPlayer.teamNames.includes(teamName)) {
                        tournamentPlayer.teamNames.push(teamName);
                    }
                });
            });
        });
        const tournamentPlayers = [...tournamentPlayersById.values()]
            .sort((a, b) => a.name.localeCompare(b.name));

        matches.sort((a, b) => {
            const ra = matchRank(a);
            const rb = matchRank(b);
            if (ra !== rb) return ra - rb;
            return new Date(a.createdAt) - new Date(b.createdAt);
        });

        const protectedFixtureCount = matches.filter((match) =>
            match.stage === "fixture" && !match.isTemporary
            && (match.status === "completed" || matchHasStarted(match))
        ).length;
        const sessionError = {
            match_in_progress: "This tournament cannot be deleted while a match has recorded scoring activity.",
            delete_failed: "The tournament could not be deleted. Please try again; if the problem continues, check the server logs.",
            fixtures_full: "The tournament has reached its total fixture limit.",
            invalid_overs: "Overs per innings must be a positive whole number.",
            invalid_total_fixtures: "Total fixtures must be blank or a positive whole number.",
            fixtures_limit_too_low: "Total fixtures cannot be lower than the number of completed or in-progress matches.",
            temporary_match_needs_players: "A temporary match needs at least three players assigned to teams.",
        }[req.query.error] || null;
        res.render("tcl/session.ejs", {
            tournament, teams, matches, fieldingMatches, tournamentPlayers, sessionError, protectedFixtureCount,
        });
    } catch (err) {
        console.log(err);
        res.redirect("/tcl?error=session_failed");
    }
};

exports.assignFieldingAttribution = async (req, res) => {
    try {
        const { matchId, fielderId, eventId } = req.body;
        let eventIndex = Number(req.body.eventIndex);
        if (!mongoose.isValidObjectId(req.params.id)
            || !mongoose.isValidObjectId(matchId)
            || !Number.isInteger(eventIndex)
            || eventIndex < 0
            || typeof fielderId !== "string") {
            return res.status(400).json({ ok: false, error: "invalid_fielding_assignment" });
        }

        const match = await Match.findOne({ _id: matchId, tournamentId: req.params.id });
        if (!match) return res.status(404).json({ ok: false, error: "match_not_found" });
        const events = match.ballEvents || [];
        let event = events[eventIndex];
        if (typeof eventId === "string" && eventId) {
            eventIndex = events.findIndex((item) => item.eventId === eventId);
            event = events[eventIndex];
        }
        const payload = event && event.payload;
        if (!event || !payload || payload.type !== "out"
            || !["catch", "runout", "stumping"].includes(payload.outType)
            || payload.fielderId) {
            return res.status(409).json({ ok: false, error: "fielding_event_changed" });
        }

        const battingTeam = match[event.innings];
        if (!battingTeam || !["team1", "team2"].includes(event.innings)) {
            return res.status(409).json({ ok: false, error: "fielding_event_changed" });
        }
        const fielder = (battingTeam.bowling || []).find((player) => String(player.id) === fielderId);
        if (!fielder) return res.status(400).json({ ok: false, error: "fielder_not_in_match" });
        if (payload.outType === "stumping" && event.bowler === fielder.name) {
            return res.status(400).json({ ok: false, error: "stumper_cannot_be_bowler" });
        }

        const dismissedBatter = (battingTeam.batting || []).find(
            (player) => String(player.id) === String(payload.outPlayerId)
        );
        if (!dismissedBatter) {
            return res.status(409).json({ ok: false, error: "fielding_event_changed" });
        }

        const previousMvp = match.mvpAwarded ? computeMVP(match)[0] : null;
        payload.fielderId = fielder.id;
        if (typeof event.sentence === "string") {
            event.sentence = event.sentence.replace(/the fielder/gi, fielder.name);
        }
        let dismissalText;
        let genericDismissalText;
        if (payload.outType === "runout") {
            dismissalText = `Run Out (${fielder.name})`;
            genericDismissalText = "Run Out";
        } else if (payload.outType === "catch") {
            dismissalText = `c ${fielder.name} b ${event.bowler}`;
            genericDismissalText = `Caught b ${event.bowler}`;
        } else {
            const wideText = payload.isWide ? " (Wide)" : "";
            dismissalText = `St. ${fielder.name} b ${event.bowler}${wideText}`;
            genericDismissalText = `St. Keeper b ${event.bowler}${wideText}`;
        }
        const isLaterDismissalOfBatter = (laterEvent) => laterEvent
            && laterEvent.innings === event.innings
            && laterEvent.payload
            && laterEvent.payload.type === "out"
            && String(laterEvent.payload.outPlayerId) === String(payload.outPlayerId);
        const hasLaterDismissal = events.slice(eventIndex + 1).some(isLaterDismissalOfBatter);
        if (dismissedBatter.status === "out" && !hasLaterDismissal) {
            dismissedBatter.dismissalText = dismissalText;
        }
        const updateSnapshotDismissal = (snapshot, snapshotEventIndex, includeSnapshotEvent) => {
            if (!snapshot || snapshot.innings !== event.innings || !snapshot.team
                || snapshotEventIndex <= eventIndex) return false;
            const endIndex = includeSnapshotEvent ? snapshotEventIndex + 1 : snapshotEventIndex;
            if (events.slice(eventIndex + 1, endIndex).some(isLaterDismissalOfBatter)
                || (includeSnapshotEvent && isLaterDismissalOfBatter(snapshot.ballEvent))) return false;
            const snapshotBatter = (snapshot.team.batting || []).find(
                (player) => String(player.id) === String(payload.outPlayerId)
            );
            if (!snapshotBatter || snapshotBatter.status !== "out"
                || snapshotBatter.dismissalText !== genericDismissalText) return false;
            snapshotBatter.dismissalText = dismissalText;
            return true;
        };
        let lastSnapshotsChanged = false;
        for (const snapshot of match.lastBallSnapshots || []) {
            const snapshotEventIndex = events.findIndex((item) => item.eventId === snapshot.ballEventId);
            if (snapshotEventIndex >= 0
                && updateSnapshotDismissal(snapshot, snapshotEventIndex, false)) lastSnapshotsChanged = true;
        }
        let redoSnapshotsChanged = false;
        for (const snapshot of match.redoBallSnapshots || []) {
            const snapshotEventIndex = Number(snapshot.ballEventIndex);
            if (updateSnapshotDismissal(snapshot, snapshotEventIndex, true)) redoSnapshotsChanged = true;
        }
        match.markModified("ballEvents");
        match.markModified(event.innings);
        if (lastSnapshotsChanged) match.markModified("lastBallSnapshots");
        if (redoSnapshotsChanged) match.markModified("redoBallSnapshots");
        await match.save();

        if (match.mvpAwarded) {
            const nextMvp = computeMVP(match)[0] || null;
            const previousId = previousMvp ? String(previousMvp.id) : null;
            const nextId = nextMvp ? String(nextMvp.id) : null;
            if (previousId !== nextId) {
                if (previousId) {
                    await Player.updateOne(
                        { _id: previousId, matchMvpCount: { $gt: 0 } },
                        { $inc: { matchMvpCount: -1 } }
                    );
                }
                if (nextId) await Player.findByIdAndUpdate(nextId, { $inc: { matchMvpCount: 1 } });
            }
        }

        return res.json({ ok: true });
    } catch (err) {
        console.error("fielding_attribution_failed", {
            tournamentId: req.params.id,
            matchId: req.body && req.body.matchId,
            eventIndex: req.body && req.body.eventIndex,
            message: err.message,
            stack: err.stack,
        });
        return res.status(500).json({ ok: false, error: "fielding_attribution_failed" });
    }
};

// Adds a fixture inside a tournament. Unlike Turf matches, the full
// squad from each picked Team is loaded straight in — there's no
// per-match player-picking step. The match is created immediately
// (status "live", 0/0) so it shows on the session page as an
// "Upcoming" card; it only actually becomes "In Progress" once the
// admin opens it and hits Start (see /turfs/live/:id).
exports.createMatch = async (req, res) => {
    const tournamentId = req.params.id;
    try {
        const tournament = await Tournament.findOne({ _id: tournamentId, status: "active" });
        if (!tournament) return res.redirect("/tcl?error=not_found");

        // Enforce fixed number of fixtures when `totalFixtures` is set.
        // Only counts fixture-stage matches — auto-created semifinal/final
        // matches don't count against the fixture limit.
        if (Number.isFinite(tournament.totalFixtures) && tournament.totalFixtures !== null) {
            const existingCount = await Match.countDocuments({
                tournamentId: tournament._id, stage: "fixture", isTemporary: { $ne: true },
            });
            if (existingCount >= tournament.totalFixtures) {
                return res.redirect("/tcl/session/" + tournamentId + "?error=fixtures_full");
            }
        }

        const { team1Id, team2Id, battingFirst } = req.body;
        if (!team1Id || !team2Id || team1Id === team2Id) {
            return res.redirect("/tcl/session/" + tournamentId + "?error=teams_required");
        }

        const [team1, team2] = await Promise.all([
            Team.findById(team1Id).populate("players").populate("captain"),
            Team.findById(team2Id).populate("players").populate("captain"),
        ]);
        if (!team1 || !team2) {
            return res.redirect("/tcl/session/" + tournamentId + "?error=teams_required");
        }

        const existingFixture = tournament.overs ? null : await Match.findOne({
            tournamentId: tournament._id,
            stage: "fixture",
            isTemporary: { $ne: true },
        }).sort({ createdAt: 1 }).select("overs").lean();
        const overs = tournament.overs || existingFixture?.overs || 6;
        const battingFirstKey = battingFirst === "team2" ? "team2" : "team1";
        const match = await Match.create({
            overs,
            battingFirst: battingFirstKey,
            currentInnings: battingFirstKey,
            tournamentId: tournament._id,
            team1TeamId: team1._id,
            team2TeamId: team2._id,
            team1: {
                name: team1.name,
                captainId: team1.captain?._id || null,
                captainName: team1.captain?.name || null,
                captainImage: team1.captain?.image || null,
                batting: team1.players.map((p) => toBattingRow(p, team1.captain?._id)),
                bowling: team2.players.map((p) => toBowlingRow(p, team2.captain?._id)),
            },
            team2: {
                name: team2.name,
                captainId: team2.captain?._id || null,
                captainName: team2.captain?.name || null,
                captainImage: team2.captain?.image || null,
                batting: team2.players.map((p) => toBattingRow(p, team2.captain?._id)),
                bowling: team1.players.map((p) => toBowlingRow(p, team1.captain?._id)),
            },
        });
        res.redirect("/turfs/live/" + match._id);
    } catch (err) {
        console.log(err);
        res.redirect("/tcl/session/" + tournamentId + "?error=create_match_failed");
    }
};

exports.createTemporaryMatch = async (req, res) => {
    const tournamentId = req.params.id;
    try {
        const tournament = await Tournament.findOne({ _id: tournamentId, status: "active" });
        if (!tournament) return res.redirect("/tcl?error=not_found");

        const teams = await Team.find({}).select("players").lean();
        const playerIds = [...new Set((teams || []).flatMap((team) =>
            (team.players || []).map(playerReferenceId).filter(Boolean)
        ))];
        const players = playerIds.length
            ? await Player.find({ _id: { $in: playerIds } }).select("_id")
            : [];
        if (players.length < 3) {
            return res.redirect("/tcl/session/" + tournamentId + "?error=temporary_match_needs_players");
        }

        const firstFixture = tournament.overs ? null : await Match.findOne({
            tournamentId: tournament._id,
            stage: "fixture",
            isTemporary: { $ne: true },
        }).sort({ createdAt: 1 }).select("overs").lean();
        const overs = tournament.overs || firstFixture?.overs || 6;
        const battingFirst = req.body.battingFirst === "team2" ? "team2" : "team1";
        const match = await Match.create({
            overs,
            battingFirst,
            currentInnings: battingFirst,
            tournamentId: tournament._id,
            isTemporary: true,
            stage: "fixture",
            team1: { name: "Temporary Team 1", batting: [], bowling: [] },
            team2: { name: "Temporary Team 2", batting: [], bowling: [] },
        });
        res.redirect("/turfs/live/" + match._id);
    } catch (err) {
        console.log(err);
        res.redirect("/tcl/session/" + tournamentId + "?error=create_match_failed");
    }
};

// Lets the admin fix who bats first on a fixture, but only until scoring
// starts so no scored balls can end up out of sync. Overs are tournament-wide.
exports.editMatch = async (req, res) => {
    const tournamentId = req.params.id;
    try {
        const match = await Match.findOne({ _id: req.params.matchId, tournamentId });
        if (!match) return res.redirect("/tcl/session/" + tournamentId + "?error=not_found");

        const started = !!(match.team1.strikerId || match.team2.strikerId || match.team1.legalBalls || match.team2.legalBalls);
        if (match.status !== "live" || started) {
            return res.redirect("/tcl/session/" + tournamentId + "?error=match_started");
        }

        const battingFirstKey = req.body.battingFirst === "team2" ? "team2" : "team1";
        match.battingFirst = battingFirstKey;
        match.currentInnings = battingFirstKey;
        await match.save();
        res.redirect("/tcl/session/" + tournamentId);
    } catch (err) {
        console.log(err);
        res.redirect("/tcl/session/" + tournamentId + "?error=edit_match_failed");
    }
};

exports.awardTournamentTurfMVP = async (req, res) => {
    const tournamentId = req.params.id;
    try {
        const tournament = await Tournament.findById(tournamentId);
        if (!tournament) return res.redirect("/tcl?error=not_found");
        if (tournament.turfMvpAwarded) {
            return res.redirect("/tcl/session/" + tournamentId + "?error=turf_mvp_already_awarded");
        }

        const matches = await Match.find({ tournamentId, status: "completed" }).lean();
        const allMatches = await Match.countDocuments({ tournamentId });
        if (!allMatches || matches.length !== allMatches) {
            return res.redirect("/tcl/session/" + tournamentId + "?error=matches_incomplete");
        }

        const winner = computeSessionMVP(matches)[0];
        if (!winner) {
            return res.redirect("/tcl/session/" + tournamentId + "?error=turf_mvp_unavailable");
        }

        const claimed = await Tournament.findOneAndUpdate(
            { _id: tournamentId, turfMvpAwarded: { $ne: true } },
            { $set: { turfMvpAwarded: true } },
            { new: true },
        );
        if (!claimed) {
            return res.redirect("/tcl/session/" + tournamentId + "?error=turf_mvp_already_awarded");
        }

        const player = await Player.findByIdAndUpdate(winner.id, { $inc: { turfMvpCount: 1 } });
        if (!player) {
            await Tournament.updateOne({ _id: tournamentId, turfMvpAwarded: true }, { $set: { turfMvpAwarded: false } });
            throw new Error(`turf_mvp_player_not_found:${winner.id}`);
        }
        res.redirect("/tcl/session/" + tournamentId + "?turf_mvp=awarded");
    } catch (err) {
        console.log(err);
        res.redirect("/tcl/session/" + tournamentId + "?error=turf_mvp_failed");
    }
};

// Permanently removes a tournament and every match scheduled inside it.
// Teams and players are untouched — only the tournament "folder" and its
// fixtures go away.
exports.deleteTournament = async (req, res) => {
    try {
        const tournament = await Tournament.findById(req.params.id);
        if (!tournament) return res.redirect("/tcl?error=not_found");

        // A scheduled or merely set-up fixture is still safe to remove.
        // Protect tournaments only after scoring activity has been recorded.
        const liveMatches = await Match.find({ tournamentId: tournament._id, status: "live" });
        const inProgress = liveMatches.some(
            (m) => (m.ballEvents || []).length > 0
                || m.team1.legalBalls || m.team2.legalBalls
                || m.team1.totalRuns || m.team2.totalRuns
                || m.team1.wickets || m.team2.wickets
        );
        if (inProgress) {
            return res.redirect("/tcl/session/" + tournament._id + "?error=match_in_progress");
        }

        // Persist completed match innings before deleting the tournament folder.
        // The statsAggregated flag makes this safe when scoring already folded
        // one or both innings into player profiles.
        const { aggregateTeamStats } = require("./turf.controller");
        const completedMatches = await Match.find({
            tournamentId: tournament._id,
            status: "completed",
        });
        for (const match of completedMatches) {
            await aggregateTeamStats(match, "team1");
            await aggregateTeamStats(match, "team2");
            await match.save();
        }

        await Match.deleteMany({ tournamentId: tournament._id });
        await Tournament.findByIdAndDelete(tournament._id);
        res.redirect("/tcl");
    } catch (err) {
        console.error("tournament_delete_failed", {
            tournamentId: req.params.id,
            message: err.message,
            stack: err.stack,
        });
        res.redirect("/tcl/session/" + req.params.id + "?error=delete_failed");
    }
};
