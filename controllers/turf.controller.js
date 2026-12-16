const Player = require("../models/player.model");
const Match = require("../models/matches");
const Turf = require("../models/turfs");
const Counter = require("../models/counters");
const { computeMVP, computeSessionMVP } = require("../utils/mvp");
const Team = require("../models/team.model");
const Tournament = require("../models/tcl.model");
const { maybeCreatePlayoffMatches, maybeCreateSuperOver } = require("./tcl.controller");
const { applyBall } = require("../public/js/ballRules");
const transferBatter = applyBall.transferBatter;
const transferBowlerSpell = applyBall.transferBowlerSpell;
const MAX_UNDO_REDO_SNAPSHOTS = 6;
// Wraps maybeCreatePlayoffMatches/maybeCreateSuperOver so a failure never
// breaks the match flow — both are nice-to-haves, not blockers for scoring.
// Super Over check runs first since a freshly-created Super Over match
// must NOT be mistaken for a completed fixture by the playoff logic.
async function tryCreatePlayoffs(match) {
    if (!match) return;
    try { await propagateSuperOverResult(match); } catch (e) { console.log("super_over_propagate_failed", e); }
    try { await maybeCreateSuperOver(match); } catch (e) { console.log("super_over_create_failed", e); }
    if (!match.tournamentId) return;
    try { await maybeCreatePlayoffMatches(match.tournamentId); } catch (e) { console.log("playoff_create_failed", e); }
}
// After a Super Over (or a chain of them) finishes with a decisive result,
// push that result back up to every tied ancestor match so the fixture
// cards and the points table reflect the real winner. The tied parent's own
// scorecard stays "Match Tied" (its scores are still level), but its
// result/winnerKey now record who the Super Over crowned.
async function propagateSuperOverResult(match) {
    if (!match || !match.isSuperOver || !match.superOverParentId) return;
    if (match.status !== "completed" || match.result === "Match Tied") return;
    const result = match.result;
    const winnerKey = match.winnerKey;
    let parentId = match.superOverParentId;
    while (parentId) {
        const parent = await Match.findById(parentId);
        if (!parent) break;
        // Only overwrite an ancestor that's still showing a tie; if it
        // already has a decided result, leave it untouched.
        if (parent.result === "Match Tied") {
            parent.result = result;
            parent.winnerKey = winnerKey;
            await parent.save();
        }
        parentId = parent.superOverParentId;
    }
}
// Existing EJS pages use res.redirect on success/error; the React
// frontend calls the same endpoints expecting JSON. One function picks
// the right response so none of the business logic below is duplicated.
function respond(req, res, { json, redirect, status = 200 }) {
    if (req.headers.accept?.includes("application/json")) {
        return res.status(json?.error ? (status === 200 ? 400 : status) : status).json(json ?? { ok: true });
    }
    return res.redirect(redirect);
}
function matchForBallResponse(match) {
    const json = match.toObject ? match.toObject() : JSON.parse(JSON.stringify(match));
    json.lastBallSnapshotCount = (json.lastBallSnapshots || []).length;
    json.redoBallSnapshotCount = (json.redoBallSnapshots || []).length;
    delete json.lastBallSnapshots;
    delete json.redoBallSnapshots;
    delete json.processedBallActionIds;
    return json;
}
function referenceId(value) {
    if (!value) return null;
    if (typeof value.toHexString === "function") return String(value.toHexString());
    if (typeof value === "object" && value._id && value._id !== value) return referenceId(value._id);
    if (typeof value === "object" && value.id && value.id !== value) {
        if (typeof value.id === "string" || typeof value.id === "number") return String(value.id);
    }
    return String(value);
}
async function getMatchSubstitutes(match) {
    if (match.isTemporary) {
        const teams = await Team.find({});
        const playerIds = [...new Set((teams || []).flatMap((team) =>
            (team.players || []).map(referenceId).filter(Boolean)
        ))];
        if (!playerIds.length) return [];
        const players = await Player.find({ _id: { $in: playerIds } });
        return players.map((player) => ({
            id: String(player._id),
            name: player.name,
            image: player.image,
        })).sort((a, b) => a.name.localeCompare(b.name));
    }

    const playingIds = new Set();
    ["team1", "team2"].forEach((key) => {
        [...(match[key].batting || []), ...(match[key].bowling || [])]
            .forEach((row) => playingIds.add(String(row.id)));
    });

    if (typeof Team.find !== "function") return [];
    const playingTeamIds = new Set([match.team1TeamId, match.team2TeamId]
        .map(referenceId)
        .filter(Boolean));
    const teams = await Team.find({});
    const reserveTeams = (teams || []).filter((team) =>
        !playingTeamIds.has(referenceId(team._id)));
    // In a three-team TCL tournament there is exactly one team that is not
    // playing this match. Only use that team's squad; never union in every
    // other team, since deleted/other tournament teams must not be offered.
    if (reserveTeams.length !== 1) return [];

    const availablePlayerIds = new Set();
    for (const player of reserveTeams[0].players || []) {
        const playerId = referenceId(player);
        if (playerId && !playingIds.has(playerId)) availablePlayerIds.add(playerId);
    }
    if (!availablePlayerIds.size) return [];
    const players = await Player.find({ _id: { $in: [...availablePlayerIds] } });
    return players.map((player) => ({
        id: String(player._id),
        name: player.name,
        image: player.image,
    })).sort((a, b) => a.name.localeCompare(b.name));
}
function clearRedoSnapshots(match) {
    match.redoBallSnapshots = [];
    match.markModified("redoBallSnapshots");
}
function playerName(team, id) {
    const row = (team.batting || []).concat(team.bowling || []).find((p) => String(p.id) === String(id));
    return row ? row.name : "Unknown player";
}
function ballSentence(team, body) {
    const striker = playerName(team, team.strikerId);
    const nonStriker = playerName(team, team.nonStrikerId);
    const bowler = playerName(team, team.currentBowlerId);
    const type = body.type;
    const ordinal = (number) => {
        const last = number % 10;
        const lastTwo = number % 100;
        if (last === 1 && lastTwo !== 11) return `${number}st`;
        if (last === 2 && lastTwo !== 12) return `${number}nd`;
        if (last === 3 && lastTwo !== 13) return `${number}rd`;
        return `${number}th`;
    };
    const runAttempt = (number) => number === 1 ? "a run" : `${ordinal(number)} run`;
    const runningSentence = (runs, name = striker) => {
        if (runs === 1) return `${name} hits 1 run by running and gave strike to ${nonStriker}`;
        if (runs % 2 === 0) return `${name} hits ${runs} runs by running and keep the strike`;
        return `${name} hits ${runs} runs by running and gave the strike to ${nonStriker}`;
    };
    const numberWord = (number) => ({
        1: "one", 2: "two", 3: "three", 4: "four", 5: "five",
    }[number] || String(number));
    const noBallRunningSentence = (runs) => {
        const amount = numberWord(runs);
        if (runs % 2 === 0) return `${striker} hits ${amount} runs and keep the strike`;
        return `${striker} hits ${amount} run${runs === 1 ? "" : "s"} and gave strike to ${nonStriker}`;
    };
    if (type === "retire") {
        return `${playerName(team, body.outPlayerId)} was retired out by the captain ${team.captainName || "captain"}`;
    }
    if (type === "mankad") {
        return `${playerName(team, team.nonStrikerId)} was run out by ${bowler} (Mankad)`;
    }
    if (type === "wide") {
        const runs = 1 + Math.max(0, Number(body.wideRuns || 0));
        return `${bowler} bowls a ${runs} wide${runs === 1 ? "" : "s"}`;
    }
    if (type === "noball") {
        const runs = Math.max(0, Number(body.noballRuns || 0));
        if (body.noballBoundary === "four") return `${bowler} bowls a no ball and ${striker} hits a four`;
        if (body.noballBoundary === "six") return `${bowler} bowls a no ball and ${striker} hits a six`;
        if (runs === 0) return `${bowler} bowls a dot with no ball`;
        return `${bowler} bowls a no ball and ${noBallRunningSentence(runs)}`;
    }
    if (type === "out") {
        const out = playerName(team, body.outPlayerId || team.strikerId);
        const fielder = body.fielderId ? playerName(team, body.fielderId) : "the fielder";
        const runs = Math.max(0, Number(body.runoutRuns || 0));
        if (body.outType === "runout") {
            const runningFor = `while they were running for ${runAttempt(body.isNoBall ? runs + 1 : Math.max(1, runs))}`;
            return `${body.isNoBall ? `${bowler} bowls a no ball and ` : ""}${out} was run out by ${fielder} ${runningFor}`;
        }
        if (body.outType === "catch") return `${out} hits a shot and caught by ${fielder} and ${bowler} got a wicket`;
        if (body.outType === "stumping") {
            if (body.isWide) return `${bowler} bowls a wide and ${fielder} stumped him and ${bowler} got a wicket with wide`;
            return `${out} got stumped by ${fielder} and ${bowler} got a wicket`;
        }
        if (body.outType === "bowled") return `${out} bowled by ${bowler}`;
        if (body.outType === "hitwicket") return `${out} was given out for hit wicket`;
        if (body.outType === "obstructing") return `${out} was given out for obstructing the field`;
        return `${out} was given out`;
    }
    if (type === "runs_extra") return runningSentence(Number(body.runs || 0));
    const runs = { dot: 0, one: 1, two: 2, three: 3, five: 5, seven: 7, eight: 8, nine: 9, ten: 10 }[type];
    if (type === "four") return `${striker} hits four to ${bowler}`;
    if (type === "six") return `${striker} hits six to ${bowler}`;
    if (type === "one_nr") return `${striker} hits one D to ${bowler}`;
    if (runs != null) return runs === 0 ? `${bowler} bowled a dot ball to ${striker}` : runningSentence(runs);
    return `${striker}: ${String(type || "unknown").replace(/_/g, " ")}`;
}
function appendBallEvent(match, innings, body, beforeTeam) {
    if (!match.ballEvents) match.ballEvents = [];
    const legalBalls = beforeTeam.legalBalls || 0;
    const noBallRunoutCountsAsBall = body.type === "out" && body.outType === "runout" && !!body.isNoBall;
    const recordedPayload = { ...body };
    delete recordedPayload.clientActionId;
    match.ballEvents.push({
        eventId: body.clientActionId || `${Date.now().toString(36)}-${match.ballEvents.length.toString(36)}`,
        innings,
        over: Math.floor(legalBalls / 6) + 1,
        ball: legalBalls % 6 + 1,
        legal: noBallRunoutCountsAsBall || (body.type !== "retire" && body.type !== "wide" && body.type !== "noball" &&
            !(body.type === "out" && body.isWide) && !(body.type === "out" && body.isNoBall)),
        delivery: body.type !== "retire",
        sentence: ballSentence(beforeTeam, body),
        payload: JSON.parse(JSON.stringify(recordedPayload)),
        striker: playerName(beforeTeam, beforeTeam.strikerId),
        nonStriker: playerName(beforeTeam, beforeTeam.nonStrikerId),
        bowler: playerName(beforeTeam, beforeTeam.currentBowlerId),
        createdAt: new Date(),
    });
    match.markModified("ballEvents");
}
function appendStrikeActionEvent(match, innings, team, action, previousStrikerId, previousNonStrikerId) {
    if (!match.ballEvents) match.ballEvents = [];
    const previousStriker = playerName(team, previousStrikerId);
    const previousNonStriker = playerName(team, previousNonStrikerId);
    const striker = playerName(team, team.strikerId);
    const nonStriker = playerName(team, team.nonStrikerId);
    const isConfirmation = action.type === "confirmation";
    const askedPlayer = isConfirmation ? playerName(team, action.playerId) : null;
    const answer = isConfirmation ? action.answer : null;
    match.ballEvents.push({
        kind: isConfirmation ? "strike_confirmation" : "strike_rotation",
        innings,
        over: Math.floor((team.legalBalls || 0) / 6) + 1,
        ball: null,
        legal: false,
        delivery: false,
        source: isConfirmation ? "runout_strike_prompt" : "rotate_strike_button",
        askedPlayer,
        answer,
        strikeRotated: isConfirmation ? answer === "no" : true,
        previousStriker,
        previousNonStriker,
        striker,
        nonStriker,
        strikerId: team.strikerId,
        nonStrikerId: team.nonStrikerId,
        sentence: isConfirmation
            ? `${askedPlayer} is on strike? ${answer === "yes" ? "Yes" : "No; strike rotated."}`
            : `Strike rotated: ${previousStriker} and ${previousNonStriker} swapped positions`,
        createdAt: new Date(),
    });
    match.markModified("ballEvents");
}
exports.index = async (req, res) => {
    const wantsJson = req.headers.accept?.includes("application/json");
    try {
        const [allPlayers, turfs] = await Promise.all([
            Player.find({}),
            Turf.find({ status: "active" }).sort({ createdAt: -1 }),
        ]);
        if (wantsJson) return res.json({ allPlayers, turfs });
        res.render("turfs/index.ejs", { allPlayers, turfs });
    } catch (err) {
        console.log(err);
        if (wantsJson) return res.status(500).json({ error: "load_failed" });
        res.render("turfs/index.ejs", { allPlayers: [], turfs: [] });
    }
};
// Creates an empty turf folder -- just name/date/timing. Team roster,
// overs, and toss are picked later, the first time a match is added
// inside it (see startLive isFirstMatch branch below).
exports.createTurf = async (req, res) => {
    try {
        const name = (req.body.name || "").trim();
        if (!name) {
            return respond(req, res, { json: { error: "name_required" }, redirect: "/turfs?error=name_required" });
        }
        const turf = await Turf.create({
            name,
            date: (req.body.date || "").trim() || null,
            timing: (req.body.timing || "").trim() || null,
        });
        respond(req, res, { json: { ok: true, turfId: turf._id }, redirect: "/turfs/session/" + turf._id });
    } catch (err) {
        console.log(err);
        respond(req, res, { json: { error: "create_turf_failed" }, redirect: "/turfs?error=create_turf_failed" });
    }
};
exports.startLive = async (req, res) => {
    try {
        const turfId = req.body.turfId;
        if (!turfId) {
            return respond(req, res, { json: { error: "turf_required" }, redirect: "/turfs?error=turf_required" });
        }
        const turf = await Turf.findOne({ _id: turfId, status: "active" })
            .select("_id overs battingFirst team1Name team2Name team1PlayerIds team2PlayerIds team1CaptainId team2CaptainId");
        if (!turf) return respond(req, res, { json: { error: "turf_not_found" }, redirect: "/turfs?error=turf_not_found" });
        // A turf can now stay "active" with several matches inside it, so
        // the live-match guard is scoped per turf instead of globally.
        const isFirstMatch = !turf.overs;
        const [existingLive, prevMatch] = await Promise.all([
            Match.findOne({ status: "live", turfId: turf._id }).select("_id"),
            isFirstMatch ? Promise.resolve(null) : Match.findOne({ turfId: turf._id })
                .sort({ createdAt: -1 })
                .select("winnerKey"),
        ]);
        if (existingLive) {
            return respond(req, res, { json: { ok: true, matchId: existingLive._id }, redirect: "/turfs/live/" + existingLive._id });
        }
        // First match ever played in this turf: overs/team names/toss/roster
        // all come from the form and get locked onto the turf. Every match
        // after that reuses whatever's already on the turf -- no re-picking.
        if (isFirstMatch) {
            const overs = Number(req.body.overs);
            if (!Number.isFinite(overs) || overs < 1) {
                return respond(req, res, { json: { error: "invalid_overs" }, redirect: "/turfs/session/" + turf._id + "?error=invalid_overs" });
            }
            turf.overs = overs;
            turf.battingFirst = req.body.battingFirst === "team2" ? "team2" : "team1";
            turf.team1Name = (req.body.team1Name || "Team 1").trim();
            turf.team2Name = (req.body.team2Name || "Team 2").trim();
        }
        // First match in the turf uses the toss picked on the setup form.
        // Every match after that has no toss -- whoever won the previous
        // match bats first. A tied previous match falls back to the turf's
        // original toss result.
        let battingFirst = turf.battingFirst;
        if (!isFirstMatch) {
            if (prevMatch && prevMatch.winnerKey) {
                battingFirst = prevMatch.winnerKey;
            }
        }
        let team1PlayerIds, team2PlayerIds, team1Captain, team2Captain;
        if (isFirstMatch) {
            team1PlayerIds = req.body.team1Players || [];
            team2PlayerIds = req.body.team2Players || [];
            if (!Array.isArray(team1PlayerIds)) team1PlayerIds = [team1PlayerIds];
            if (!Array.isArray(team2PlayerIds)) team2PlayerIds = [team2PlayerIds];
            team1Captain = req.body.team1Captain || null;
            team2Captain = req.body.team2Captain || null;
            turf.team1PlayerIds = team1PlayerIds;
            turf.team2PlayerIds = team2PlayerIds;
            turf.team1CaptainId = team1Captain;
            turf.team2CaptainId = team2Captain;
            await turf.save();
        } else {
            team1PlayerIds = turf.team1PlayerIds;
            team2PlayerIds = turf.team2PlayerIds;
            team1Captain = turf.team1CaptainId;
            team2Captain = turf.team2CaptainId;
        }
        if (!team1PlayerIds.length || !team2PlayerIds.length) {
            return respond(req, res, { json: { error: "players_required" }, redirect: "/turfs/session/" + turf._id + "?error=players_required" });
        }
        const [team1PlayerDocs, team2PlayerDocs] = await Promise.all([
            Player.find({ _id: { $in: team1PlayerIds } }).select("_id name image image2"),
            Player.find({ _id: { $in: team2PlayerIds } }).select("_id name image image2"),
        ]);
        const toBattingRow = (p, captainId) => ({
            id: p._id,
            name: p.name,
            image: p.image,
            isCaptain: captainId ? String(p._id) === String(captainId) : false,
            runs: 0,
            balls: 0,
            dots: 0,
            fours: 0,
            sixes: 0,
        });
        const toBowlingRow = (p, captainId) => ({
            id: p._id,
            name: p.name,
            image: p.image,
            isCaptain: captainId ? String(p._id) === String(captainId) : false,
            overs: 0,
            dots: 0,
            maidens: 0,
            runs: 0,
            wickets: 0,
        });
        const findCaptainDoc = (docs, captainId) => captainId ? docs.find((p) => String(p._id) === String(captainId)) : null;
        const team1CaptainDoc = findCaptainDoc(team1PlayerDocs, team1Captain);
        const team2CaptainDoc = findCaptainDoc(team2PlayerDocs, team2Captain);
        const match = {
            overs: turf.overs,
            turfId: turf._id,
            battingFirst,
            currentInnings: battingFirst,
            team1: {
                name: turf.team1Name,
                captainId: team1Captain || null,
                captainName: team1CaptainDoc ? team1CaptainDoc.name : null,
                captainImage: team1CaptainDoc ? (team1CaptainDoc.image2 || team1CaptainDoc.image) : null,
                batting: team1PlayerDocs.map((p) => toBattingRow(p, team1Captain)),
                bowling: team2PlayerDocs.map((p) => toBowlingRow(p, team2Captain)),
            },
            team2: {
                name: turf.team2Name,
                captainId: team2Captain || null,
                captainName: team2CaptainDoc ? team2CaptainDoc.name : null,
                captainImage: team2CaptainDoc ? (team2CaptainDoc.image2 || team2CaptainDoc.image) : null,
                batting: team2PlayerDocs.map((p) => toBattingRow(p, team2Captain)),
                bowling: team1PlayerDocs.map((p) => toBowlingRow(p, team1Captain)),
            },
        };
        const savedMatch = await Match.create(match);
        respond(req, res, { json: { ok: true, matchId: savedMatch._id }, redirect: "/turfs/live/" + savedMatch._id });
    } catch (err) {
        console.log(err);
        respond(req, res, { json: { error: "create_failed" }, redirect: "/turfs?error=create_failed" });
    }
};
// Builds the ordered "Match -> SupOv-1 -> SupOv-2 -> ..." chain used by
// the switcher dropdown on the live page. Walks superOverParentId back
// to the root tied match, then superOverMatchId forward through every
// linked Super Over. Returns null when this match was never tied (no
// chain at all), so the dropdown stays hidden for ordinary matches.
async function buildMatchChain(match) {
    if (!match.superOverParentId && !match.superOverMatchId) return null;
    let rootId = match._id;
    let cursor = match.superOverParentId;
    while (cursor) {
        const parent = await Match.findById(cursor).select("_id superOverParentId").lean();
        if (!parent) break;
        rootId = parent._id;
        cursor = parent.superOverParentId;
    }
    const chain = [];
    let nextId = rootId;
    while (nextId) {
        const m = await Match.findById(nextId).select("_id superOverMatchId status").lean();
        if (!m) break;
        chain.push(m);
        nextId = m.superOverMatchId || null;
    }
    if (chain.length < 2) return null;
    return chain.map((m, i) => ({
        id: String(m._id),
        label: i === 0 ? "Match" : `SupOv-${i}`,
        isCurrent: String(m._id) === String(match._id),
        status: m.status,
    }));
}
exports.showLive = async (req, res) => {
    const wantsJson = req.headers.accept?.includes("application/json");
    try {
        const match = await Match.findById(req.params.id)
            .populate("team1TeamId", "logo")
            .populate("team2TeamId", "logo");
        if (!match) {
            return respond(req, res, { json: { error: "match_not_found" }, redirect: "/turfs?error=match_not_found" });
        }
        const chain = await buildMatchChain(match);
        // Auto-follow to whichever leg is currently in progress — e.g.
        // reopening the original (now tied) match's card jumps straight to
        // the live Super Over instead of showing the tied scorecard. Never
        // leaves /turfs/live/*. The dropdown's own links add ?leg=1 to skip
        // this, so picking an older/tied leg from it actually stays there.
        if (chain && chain.length > 1 && !req.query.leg) {
            const latest = chain[chain.length - 1];
            if (latest.id !== String(match._id) && latest.status === "live") {
                return res.redirect("/turfs/live/" + latest.id);
            }
        }
        if (wantsJson) return res.json({ match, chain });
        const substitutePlayers = match.tournamentId ? await getMatchSubstitutes(match) : [];
        res.render("turfs/live.ejs", { match, chain, substitutePlayers });
    } catch (err) {
        console.log(err);
        respond(req, res, { json: { error: "match_not_found" }, redirect: "/turfs?error=match_not_found" });
    }
};
// Dedicated full-page scoring view — kept separate from showLive so the
// score summary + input pad get the whole viewport instead of competing
// with the scorecard tables for space inside a small modal.
exports.showScorePad = async (req, res) => {
    const wantsJson = req.headers.accept?.includes("application/json");
    try {
        const match = await Match.findById(req.params.id)
            .populate("team1TeamId", "logo")
            .populate("team2TeamId", "logo");
        if (!match || match.status !== "live") {
            // Finished matches can't be edited or undone, so send them
            // back to the session page.
            const redirectUrl = match && match.tournamentId
                ? "/tcl/session/" + match.tournamentId + "?addMatch=1"
                : (match && match.turfId ? "/turfs/session/" + match.turfId : "/turfs");
            return respond(req, res, { json: { error: "match_not_found" }, redirect: redirectUrl });
        }
        const team = match[match.currentInnings];
        const isFullySetUp = !!(team.strikerId && team.nonStrikerId && team.currentBowlerId);
        if (!isFullySetUp && match.status === "live") {
            // Players haven't been picked for this innings yet — bounce
            // back to the match page where that setup modal lives.
            return respond(req, res, { json: { error: "innings_not_set_up", matchId: match._id }, redirect: "/turfs/live/" + match._id });
        }
        if (wantsJson) return res.json({ match });
        const substitutePlayers = match.tournamentId ? await getMatchSubstitutes(match) : [];
        res.render("turfs/score.ejs", { match, substitutePlayers });
    } catch (err) {
        console.log(err);
        respond(req, res, { json: { error: "match_not_found" }, redirect: "/turfs/live/" + req.params.id });
    }
};
exports.endMatch = async (req, res) => {
    try {
        // Fetch the match regardless of current status so we can still
        // redirect to the right place even if it already auto-completed
        // (maybeDeclareResult flips status to "completed" during scoring).
        // The status === "live" guard below keeps stats from being
        // double-counted if the match already completed.
        const match = await Match.findById(req.params.id);
        if (match && match.status === "live") {
            match.status = "completed";
            // An early/abandoned end with no decided result is simply marked
            // as no result — no winner is crowned.
            if (!match.result) {
                match.result = "No Result";
                match.winnerKey = null;
            }
            await aggregatePendingInningsStats(match);
            await awardMatchMVP(match);
            await match.save();
        }
        const redirectUrl = match && match.tournamentId
            ? "/tcl/session/" + match.tournamentId + "?addMatch=1"
            : (match && match.turfId ? "/turfs/session/" + match.turfId : "/turfs");
        await tryCreatePlayoffs(match);
        respond(req, res, { json: { ok: true }, redirect: redirectUrl });
    } catch (err) {
        console.log(err);
        respond(req, res, { json: { error: "end_match_failed" }, redirect: "/turfs" });
    }
};
exports.cancelMatch = async (req, res) => {
    try {
        const match = await Match.findByIdAndDelete(req.params.id);
        const redirectUrl = match && match.turfId
            ? "/turfs/session/" + match.turfId
            : (match && match.tournamentId ? "/tcl/session/" + match.tournamentId : "/turfs");
        respond(req, res, { json: { ok: true, turfId: match?.turfId || null }, redirect: redirectUrl });
    } catch (err) {
        console.log(err);
        respond(req, res, { json: { error: "cancel_failed" }, redirect: "/turfs" });
    }
};
exports.updateLive = async (req, res) => {
    try {
        const match = await Match.findOne({ _id: req.params.id, status: "live" });
        if (!match) {
            return res.status(404).json({ error: "match_not_found_or_completed" });
        }
        Object.assign(match, req.body);
        clearRedoSnapshots(match);
        await match.save();
        res.json({ ok: true, match });
    } catch (err) {
        console.log(err);
        res.status(400).json({ error: "update_failed" });
    }
};
exports.setWicketLimit = async (req, res) => {
    try {
        const match = await Match.findOne({ _id: req.params.id, status: "live" });
        if (!match) return res.status(404).json({ error: "match_not_found_or_completed" });
        const { innings, wicketLimit } = req.body;
        if (!["team1", "team2"].includes(innings) || innings !== match.currentInnings) {
            return res.status(400).json({ error: "invalid_innings" });
        }
        const team = match[innings];
        const maxLimit = match.isSuperOver ? 2 : Math.max(1, team.batting.length - 1);
        if (isInningsComplete(match, innings)) {
            return res.status(400).json({ error: "innings_already_complete" });
        }
        if (wicketLimit === null || wicketLimit === "") {
            team.wicketLimit = null;
        } else {
            const value = Number(wicketLimit);
            if (!Number.isInteger(value) || value < 1 || value > maxLimit || value < team.wickets) {
                return res.status(400).json({ error: "invalid_wicket_limit", maxLimit });
            }
            team.wicketLimit = value;
        }
        autoSwitchInnings(match);
        maybeDeclareResult(match);
        clearRedoSnapshots(match);
        await aggregatePendingInningsStats(match);
        await awardMatchMVP(match);
        const justCompleted = match.status === "completed";
        await match.save();
        if (justCompleted) await tryCreatePlayoffs(match);
        res.json({ ok: true, match: matchForBallResponse(match) });
    } catch (err) {
        console.error("set_wicket_limit_failed", err);
        res.status(500).json({ error: "wicket_limit_failed" });
    }
};
function findRow(list, id) {
    return list.find((p) => String(p.id) === String(id));
}
function markPlayerInSubstitution(match, id, inSubstitution) {
    ["team1", "team2"].forEach((key) => {
        [...(match[key].batting || []), ...(match[key].bowling || [])].forEach((row) => {
            if (String(row.id) === String(id)) row.inSubstitution = inSubstitution;
        });
    });
}
// Stamps a batsman's real entry order (1st in, 2nd in, ...) the moment they
// actually start batting, instead of relying on their position in the
// squad array (which comes from an unordered $in query and doesn't
// reflect who actually opened or came in at #7).
function stampBattingOrder(row, team) {
    if (!row || row.battingOrder != null) return;
    const used = team.batting.map((r) => r.battingOrder).filter((n) => n != null);
    row.battingOrder = used.length > 0 ? Math.max(...used) + 1 : 1;
}
function isInningsComplete(match, innings) {
    const team = match[innings];
    const oversDone = team.legalBalls >= match.overs * 6;
    // Standard Super Over rule: innings ends after 2 wickets, not a full
    // all-out — regardless of how many players are in the squad.
    const wicketCap = match.isSuperOver ? 2 : (team.wicketLimit || team.batting.length - 1);
    const allOut = !match.isTemporary && team.wickets >= wicketCap;
    return oversDone || allOut || team.endedEarly;
}
function autoSwitchInnings(match) {
    // Only auto-advance out of the FIRST innings. Once the second innings
    // wraps up, leave currentInnings as-is — the user ends the match manually.
    if (match.currentInnings === match.battingFirst && isInningsComplete(match, match.currentInnings)) {
        match.currentInnings = match.currentInnings === "team1" ? "team2" : "team1";
    }
}
// Declares the result as soon as the chase is decided — either the target
// is reached (match ends immediately, doesn't wait for overs/all-out) or
// the second innings ends level, short, or is manually ended. Runs after
// every ball; a no-op once match.result is already set, or before the
// second innings starts.
function maybeDeclareResult(match) {
    if (match.result) return;
    const firstKey = match.battingFirst;
    const secondKey = firstKey === "team1" ? "team2" : "team1";
    if (match.currentInnings !== secondKey) return;
    const first = match[firstKey];
    const second = match[secondKey];
    const target = first.totalRuns + 1;
    const chased = second.totalRuns >= target;
    const oversDone = second.legalBalls >= match.overs * 6;
    const wicketCap = match.isSuperOver ? 2 : (second.wicketLimit || second.batting.length - 1);
    const allOut = !match.isTemporary && second.wickets >= wicketCap;
    if (!chased && !oversDone && !allOut && !second.endedEarly) return;
    if (second.totalRuns > first.totalRuns) {
        const wicketsLeft = wicketCap - second.wickets;
        match.result = `${second.name} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? "" : "s"}`;
        match.winnerKey = secondKey;
    } else if (first.totalRuns > second.totalRuns) {
        const runMargin = first.totalRuns - second.totalRuns;
        match.result = `${first.name} won by ${runMargin} run${runMargin === 1 ? "" : "s"}`;
        match.winnerKey = firstKey;
    } else {
        match.result = "Match Tied";
        match.winnerKey = null;
    }
    // Result decided — take it off /turfs' "live" listing and stop
    // accepting further balls (recordBall/undo/etc. all require status "live").
    match.status = "completed";
}
// Folds ONE team's batting+bowling from a completed match into player
// stat blocks. Guarded by statsAggregated so each innings is counted once.
async function aggregateTeamStats(match, teamKey) {
    if (!match || match.status !== "completed") return;
    const team = match[teamKey];
    if (!team || team.statsAggregated) return;
    await applyTeamStats(match, team, "turfStats");
    team.statsAggregated = true;
}

// Applies one team's batting+bowling rows from a match into turfStats.
async function applyTeamStats(match, team, statsKey) {
    await Promise.all(team.batting.map(async (row) => {
        if (row.status === "yet_to_bat") return;
        const timesOut = (row.status === "out" ? 1 : 0) + (row.outCount || 0);
        const update = {
            $inc: {
                [`${statsKey}.batting.matches`]: 1,
                [`${statsKey}.batting.innings`]: row.inningsCount || 1,
                [`${statsKey}.batting.runs`]: row.runs || 0,
                [`${statsKey}.batting.ballsFaced`]: row.balls || 0,
                [`${statsKey}.batting.dots`]: row.dots || 0,
                [`${statsKey}.batting.fours`]: row.fours || 0,
                [`${statsKey}.batting.sixes`]: row.sixes || 0,
                [`${statsKey}.batting.ducks`]: row.status === "out" && row.runs === 0 ? 1 : 0,
                [`${statsKey}.batting.timesOut`]: timesOut,
            },
        };
        const updated = await Player.findByIdAndUpdate(row.id, update, { returnDocument: "after" }).lean();
        if (!updated) throw new Error(`player_not_found:${row.id}`);
        const b = updated[statsKey].batting;
        const timesOutTotal = b.timesOut || 0;
        const isNewHighest = row.runs > 0 && (row.runs > b.highest
            || (row.runs === b.highest && (!b.highestBalls || row.balls < b.highestBalls)));
        const derived = {
            ...(isNewHighest ? {
                [`${statsKey}.batting.highest`]: row.runs,
                [`${statsKey}.batting.highestBalls`]: row.balls || 0,
            } : {}),
            [`${statsKey}.batting.strikeRate`]: b.ballsFaced > 0 ? Number(((b.runs / b.ballsFaced) * 100).toFixed(2)) : 0,
            [`${statsKey}.batting.average`]: timesOutTotal > 0 ? Number((b.runs / timesOutTotal).toFixed(2)) : b.runs,
        };
        await Player.updateOne({ _id: row.id }, { $set: derived });
    }));
    await Promise.all(team.bowling.map(async (row) => {
        if (!row.balls && !row.runs && !row.wickets) return;
        const updated = await Player.findByIdAndUpdate(row.id, {
            $inc: {
                [`${statsKey}.bowling.innings`]: 1,
                [`${statsKey}.bowling.wickets`]: row.wickets || 0,
                [`${statsKey}.bowling.ballsBowled`]: row.balls || 0,
                [`${statsKey}.bowling.dots`]: row.dots || 0,
                [`${statsKey}.bowling.noBalls`]: row.noBalls || 0,
                [`${statsKey}.bowling.wideRuns`]: row.wideRuns || 0,
                [`${statsKey}.bowling.runsConceded`]: row.runs || 0,
                [`${statsKey}.bowling.maidens`]: row.maidens || 0,
                [`${statsKey}.bowling.hatTricks`]: row.hatTrick ? 1 : 0,
                [`${statsKey}.bowling.overs`]: row.overs || 0,
            },
        }, { returnDocument: "after" }).lean();
        if (!updated) throw new Error(`player_not_found:${row.id}`);
        const bw = updated[statsKey].bowling;
        await Player.updateOne({ _id: row.id }, { $set: {
            [`${statsKey}.bowling.economyRate`]: bw.ballsBowled > 0 ? Number((bw.runsConceded / (bw.ballsBowled / 6)).toFixed(2)) : 0,
            [`${statsKey}.bowling.average`]: bw.wickets > 0 ? Number((bw.runsConceded / bw.wickets).toFixed(2)) : 0,
            [`${statsKey}.bowling.strikeRate`]: bw.wickets > 0 ? Number((bw.ballsBowled / bw.wickets).toFixed(2)) : 0,
            [`${statsKey}.bowling.dotBallPercentage`]: bw.ballsBowled > 0 ? Number(((bw.dots / bw.ballsBowled) * 100).toFixed(2)) : 0,
        } });
    }));
}
// Aggregate both innings only after the match is complete. This is called
// after scoring mutations, but an innings ending alone must not update turf
// career stats.
async function aggregatePendingInningsStats(match) {
    if (match.status !== "completed") return;
    for (const key of ["team1", "team2"]) {
        await aggregateTeamStats(match, key);
    }
}

// Exact opposite of aggregateTeamStats — used by undo when the innings being
// rolled back was already added to player profiles. (A career "highest
// score" can't be rolled back; everything else can.)
async function reverseTeamStats(match, teamKey) {
    const team = match[teamKey];
    if (!team || !team.statsAggregated) return;
    const battingRows = team.batting.filter((row) => row.status !== "yet_to_bat");
    const bowlingRows = team.bowling.filter((row) => row.balls || row.runs || row.wickets);
    const playerIds = [...new Set([...battingRows, ...bowlingRows].map((row) => String(row.id)))];
    const players = await Player.find({ _id: { $in: playerIds } });
    const playersById = new Map(players.map((player) => [String(player._id), player]));

    for (const row of battingRows) {
        const player = playersById.get(String(row.id));
        if (!player) continue;
        const batting = player.turfStats.batting;
        const currentDismissals = batting.timesOut || 0;
        const dismissed = (row.status === "out" ? 1 : 0) + (row.outCount || 0);
        batting.matches = Math.max(batting.matches - 1, 0);
        batting.innings = Math.max(batting.innings - (row.inningsCount || 1), 0);
        batting.runs = Math.max(batting.runs - row.runs, 0);
        batting.ballsFaced = Math.max(batting.ballsFaced - row.balls, 0);
        batting.dots = Math.max(batting.dots - (row.dots || 0), 0);
        batting.fours = Math.max(batting.fours - row.fours, 0);
        batting.sixes = Math.max(batting.sixes - row.sixes, 0);
        if (row.status === "out" && row.runs === 0) batting.ducks = Math.max(batting.ducks - 1, 0);
        batting.timesOut = Math.max(currentDismissals - dismissed, 0);
        batting.strikeRate = batting.ballsFaced > 0
            ? Number(((batting.runs / batting.ballsFaced) * 100).toFixed(2))
            : 0;
        const remainingDismissals = batting.timesOut;
        batting.average = remainingDismissals > 0
            ? Number((batting.runs / remainingDismissals).toFixed(2))
            : batting.runs;
    }

    for (const row of bowlingRows) {
        const player = playersById.get(String(row.id));
        if (!player) continue;
        const bowling = player.turfStats.bowling;
        bowling.innings = Math.max(bowling.innings - 1, 0);
        bowling.wickets = Math.max(bowling.wickets - (row.wickets || 0), 0);
        bowling.ballsBowled = Math.max(bowling.ballsBowled - (row.balls || 0), 0);
        bowling.dots = Math.max(bowling.dots - (row.dots || 0), 0);
        bowling.runsConceded = Math.max(bowling.runsConceded - (row.runs || 0), 0);
        bowling.wideRuns = Math.max((bowling.wideRuns || 0) - (row.wideRuns || 0), 0);
        bowling.maidens = Math.max(bowling.maidens - (row.maidens || 0), 0);
        bowling.hatTricks = Math.max(bowling.hatTricks - (row.hatTrick ? 1 : 0), 0);
        bowling.overs = Math.max(bowling.overs - (row.overs || 0), 0);
        bowling.economyRate = bowling.ballsBowled > 0
            ? Number((bowling.runsConceded / (bowling.ballsBowled / 6)).toFixed(2))
            : 0;
        bowling.average = bowling.wickets > 0
            ? Number((bowling.runsConceded / bowling.wickets).toFixed(2))
            : 0;
        bowling.strikeRate = bowling.wickets > 0
            ? Number((bowling.ballsBowled / bowling.wickets).toFixed(2))
            : 0;
        bowling.dotBallPercentage = bowling.ballsBowled > 0
            ? Number(((bowling.dots / bowling.ballsBowled) * 100).toFixed(2))
            : 0;
    }

    if (players.length) {
        await Player.bulkWrite(players.map((player) => ({
            updateOne: {
                filter: { _id: player._id },
                update: { $set: { turfStats: player.turfStats.toObject() } },
            },
        })));
    }
    team.statsAggregated = false;
}
exports.aggregateTeamStats = aggregateTeamStats; // used by repair-tcl-stats.js
// Crowns this match's MVP (top of its points table) the moment the match
// is completed — regardless of which route flipped it to "completed".
// Guarded by match.mvpAwarded so it only ever fires once per match.
async function awardMatchMVP(match) {
    if (match.status !== "completed" || match.mvpAwarded) return;
    const ranked = computeMVP(match);
    if (ranked.length) {
        await Player.findByIdAndUpdate(ranked[0].id, { $inc: { matchMvpCount: 1 } });
    }
    match.mvpAwarded = true;
}
// A batter was picked by mistake and replaced after he had already scored:
// everything he did this innings moves to the replacement. Undo snapshots
// and the commentary feed are updated too, so nothing points at the old name.
function retargetBatterHistory(match, innings, fromId, fromName, toId, toName) {
    for (const key of ["lastBallSnapshots", "redoBallSnapshots"]) {
        (match[key] || []).forEach((snap) => {
            if (snap && snap.innings === innings && snap.team) transferBatter(snap.team, fromId, toId);
        });
        match.markModified(key);
    }
    const escaped = String(fromName).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const nameRe = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "gu");
    for (const event of match.ballEvents || []) {
        if (event.innings !== innings) continue;
        if (event.striker !== fromName && event.nonStriker !== fromName) continue;
        if (event.striker === fromName) event.striker = toName;
        if (event.nonStriker === fromName) event.nonStriker = toName;
        if (typeof event.sentence === "string") event.sentence = event.sentence.replace(nameRe, toName);
        if (event.payload && String(event.payload.newBatsmanId) === String(fromId)) event.payload.newBatsmanId = toId;
        if (event.payload && String(event.payload.outPlayerId) === String(fromId)) event.payload.outPlayerId = toId;
    }
    match.markModified("ballEvents");
}
// A bowler was picked by mistake and replaced mid-over: his figures for this over
// already moved to the new bowler (transferBowlerSpell). This updates the undo
// snapshots and the commentary so nothing keeps pointing at the wrong bowler.
function retargetBowlerHistory(match, innings, fromId, fromName, toId, toName) {
    for (const key of ["lastBallSnapshots", "redoBallSnapshots"]) {
        (match[key] || []).forEach((snap) => {
            if (snap && snap.innings === innings && snap.team) transferBowlerSpell(snap.team, fromId, toId);
        });
        match.markModified(key);
    }
    const team = match[innings];
    const overNumber = Math.floor((team.legalBalls || 0) / 6) + 1;
    const escaped = String(fromName).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const nameRe = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "gu");
    for (const event of match.ballEvents || []) {
        if (event.innings !== innings || event.over !== overNumber || event.bowler !== fromName) continue;
        event.bowler = toName;
        if (typeof event.sentence === "string") event.sentence = event.sentence.replace(nameRe, toName);
    }
    match.markModified("ballEvents");
}
exports.setupInnings = async (req, res) => {
    try {
        const match = await Match.findOne({ _id: req.params.id, status: "live" });
        if (!match) return res.status(404).json({ error: "match_not_found" });
        const { innings, strikerId, nonStrikerId, bowlerId, keeperId, wrongBowler } = req.body;
        const team = match[innings];
        if (!team) return res.status(400).json({ error: "invalid_innings" });
        const strikeAction = req.body.strikeAction;
        const previousStrikerId = team.strikerId;
        const previousNonStrikerId = team.nonStrikerId;
        if (strikeAction) {
            const isRotation = strikeAction.type === "rotation";
            const isConfirmation = strikeAction.type === "confirmation"
                && ["yes", "no"].includes(strikeAction.answer)
                && String(strikeAction.playerId) === String(previousStrikerId);
            if ((!isRotation && !isConfirmation) || !previousStrikerId || !previousNonStrikerId) {
                return res.status(400).json({ error: "invalid_strike_action" });
            }
            const shouldRotate = isRotation || strikeAction.answer === "no";
            const expectedStrikerId = shouldRotate ? previousNonStrikerId : previousStrikerId;
            const expectedNonStrikerId = shouldRotate ? previousStrikerId : previousNonStrikerId;
            if (String(strikerId) !== String(expectedStrikerId)
                || String(nonStrikerId) !== String(expectedNonStrikerId)) {
                return res.status(400).json({ error: "invalid_strike_action" });
            }
        }
        const isChangingBowler = bowlerId && team.currentBowlerId
            && String(team.currentBowlerId) !== String(bowlerId);
        const isMidOverBowlerChange = isChangingBowler && team.overStarted && wrongBowler !== true;
        const batterPicks = [
            { field: "strikerId", id: strikerId },
            { field: "nonStrikerId", id: nonStrikerId },
        ].filter((pick) => pick.id);
        const nextStrikerId = strikerId || team.strikerId;
        const nextNonStrikerId = nonStrikerId || team.nonStrikerId;
        if (nextStrikerId && nextNonStrikerId && String(nextStrikerId) === String(nextNonStrikerId)) {
            return res.status(400).json({ error: "Striker and non-striker must be different players." });
        }

        const currentBatterIds = [team.strikerId, team.nonStrikerId].filter(Boolean).map(String);
        const nextBatterIds = [nextStrikerId, nextNonStrikerId].filter(Boolean).map(String);
        const batterChanges = [];
        for (const pick of batterPicks) {
            const currentId = team[pick.field];
            if (currentId && String(currentId) !== String(pick.id)) {
                const currentRow = findRow(team.batting, currentId);
                if (!currentRow || currentRow.status !== "batting") {
                    return res.status(400).json({ error: "Only a batter who is still batting can be replaced." });
                }
                if (team.statsAggregated) {
                    return res.status(400).json({ error: "This innings is already finished and added to player profiles." });
                }
            }

            const nextRow = findRow(team.batting, pick.id);
            if (!nextRow || nextRow.status === "out" || nextRow.status === "retired") {
                return res.status(400).json({ error: "Select an available batter who has not been dismissed or retired." });
            }
            if (team.currentBowlerId && String(team.currentBowlerId) === String(pick.id)) {
                return res.status(400).json({ error: "The current bowler cannot be selected as a batter." });
            }
            const isReturningDismissedBatter = nextRow.status === "yet_to_bat"
                && nextRow.inSubstitution && (nextRow.outCount || 0) > 0;
            if (!currentBatterIds.includes(String(pick.id)) &&
                (nextRow.status !== "yet_to_bat" || ((nextRow.balls > 0 || nextRow.runs > 0) && !isReturningDismissedBatter))) {
                return res.status(400).json({ error: "Select an available batter who has not been dismissed or retired." });
            }
            if (currentId && String(currentId) !== String(pick.id) && !nextBatterIds.includes(String(currentId))) {
                batterChanges.push({
                    role: pick.field === "strikerId" ? "striker" : "non-striker",
                    previous: findRow(team.batting, currentId),
                    next: nextRow,
                });
            }
        }

        if (batterChanges.length) {
            if (!match.ballEvents) match.ballEvents = [];
            for (const change of batterChanges) {
                match.ballEvents.push({
                    kind: "batter_change",
                    innings,
                    over: Math.floor((team.legalBalls || 0) / 6) + 1,
                    ball: null,
                    legal: false,
                    delivery: false,
                    sentence: `${change.previous.name} (batter) is changed to ${change.next.name} (batter)`,
                    role: change.role,
                    previousBatter: change.previous.name,
                    batter: change.next.name,
                    createdAt: new Date(),
                });
            }
            match.markModified("ballEvents");
        }

        for (const change of batterChanges) {
            const prev = change.previous;
            if (!(prev.balls > 0 || prev.runs > 0)) continue;
            const fromId = prev.id;
            const fromName = prev.name;
            if (!transferBatter(team, fromId, change.next.id)) {
                return res.status(400).json({ error: "Could not move the batter's score to the new batter." });
            }
            retargetBatterHistory(match, innings, fromId, fromName, change.next.id, change.next.name);
        }
        for (const currentId of currentBatterIds) {
            if (!nextBatterIds.includes(currentId)) {
                const currentRow = findRow(team.batting, currentId);
                if (currentRow && currentRow.status === "batting") {
                    // The replacement takes over the crease spot (batting order) of the batter he replaces.
                    const change = batterChanges.find((c) => c.previous === currentRow);
                    if (change && change.next.status === "yet_to_bat" && change.next.battingOrder == null) {
                        change.next.battingOrder = currentRow.battingOrder;
                    }
                    currentRow.status = "yet_to_bat";
                    currentRow.inSubstitution = true;
                    currentRow.battingOrder = null;
                    markPlayerInSubstitution(match, currentRow.id, true);
                }
            }
        }
        if (strikerId) team.strikerId = strikerId;
        if (nonStrikerId) team.nonStrikerId = nonStrikerId;
        for (const nextId of nextBatterIds) {
            const row = findRow(team.batting, nextId);
            if (row && row.status === "yet_to_bat") {
                row.status = "batting";
                stampBattingOrder(row, team);
            }
            if (row) markPlayerInSubstitution(match, row.id, false);
        }
        if (bowlerId) {
            const selectedBowler = findRow(team.bowling, bowlerId);
            if (!selectedBowler) {
                return res.status(400).json({ error: "Select a bowler from the fielding team." });
            }
            if ([team.strikerId, team.nonStrikerId].some((id) => id && String(id) === String(bowlerId))) {
                return res.status(400).json({ error: "A current batter cannot be selected as the bowler." });
            }
            if (selectedBowler.wrongBowlerOnly && wrongBowler !== true) {
                return res.status(409).json({ error: "This bowler is available only for a wrong-bowler correction." });
            }
            const replacedRow = team.currentBowlerId && String(team.currentBowlerId) !== String(bowlerId)
                ? findRow(team.bowling, team.currentBowlerId) : null;
            if (replacedRow) {
                replacedRow.inSubstitution = true;
                markPlayerInSubstitution(match, replacedRow.id, true);
                if (wrongBowler === true) {
                    replacedRow.wrongBowlerOnly = true;
                } else {
                    replacedRow.wrongBowlerOnly = false;
                }
            }
            selectedBowler.inSubstitution = false;
            selectedBowler.wrongBowlerOnly = false;
            markPlayerInSubstitution(match, selectedBowler.id, false);
            if (!wrongBowler && String(bowlerId) !== String(team.currentBowlerId)
                && (selectedBowler.balls || 0) >= 6 && req.body.repeatBowler !== true) {
                return res.status(400).json({ error: "This bowler has already bowled an over. Select them from the substitute players list to bowl again." });
            }
        }
        if (bowlerId && wrongBowler) {
            const fromId = team.currentBowlerId;
            const fromName = playerName(team, fromId);
            const toName = playerName(team, bowlerId);
            if (team.statsAggregated || !transferBowlerSpell(team, fromId, bowlerId)) {
                return res.status(400).json({ error: "The wrong bowler can only be fixed while the over is still running. Use Undo instead." });
            }
            retargetBowlerHistory(match, innings, fromId, fromName, bowlerId, toName);
        } else if (bowlerId) {
            const previousBowlerId = team.currentBowlerId;
            if (team.overStarted && !team.currentOverBowlerId && previousBowlerId) {
                team.currentOverBowlerId = previousBowlerId;
            }
            if (team.overStarted && previousBowlerId && String(previousBowlerId) !== String(bowlerId)) {
                team.overSplit = true;
                const previousBowler = playerName(team, previousBowlerId);
                const nextBowler = playerName(team, bowlerId);
                if (!match.ballEvents) match.ballEvents = [];
                match.ballEvents.push({
                    kind: "bowler_change",
                    innings,
                    over: Math.floor((team.legalBalls || 0) / 6) + 1,
                    ball: null,
                    legal: false,
                    delivery: false,
                    sentence: `${previousBowler} (bowler) is changed to ${nextBowler} (bowler)`,
                    previousBowler,
                    bowler: nextBowler,
                    createdAt: new Date(),
                });
                match.markModified("ballEvents");
            }
            team.currentBowlerId = bowlerId;
            if (!team.overStarted && team.legalBalls % 6 === 0 && !isInningsComplete(match, innings)) {
                team.currentOverBalls = [];
            }
        }
        if (keeperId) {
            team.keeperId = keeperId;
            const kRow = findRow(team.bowling, keeperId);
            team.keeperName = kRow ? kRow.name : null;
        }
        if (strikeAction) {
            appendStrikeActionEvent(match, innings, team, strikeAction, previousStrikerId, previousNonStrikerId);
        }
        match.currentInnings = innings;
        clearRedoSnapshots(match);
        await match.save();
        res.json({ ok: true, match: matchForBallResponse(match) });
    } catch (err) {
        console.log(err);
        res.status(400).json({ error: "setup_failed" });
    }
};
exports.addSubstitute = async (req, res) => {
    try {
        const match = await Match.findOne({ _id: req.params.id, status: "live" });
        if (!match || !match.tournamentId) return res.status(404).json({ error: "match_not_found" });
        const { playerId, side } = req.body;
        if (!playerId || !["batting", "bowling"].includes(side)) {
            return res.status(400).json({ error: "invalid_substitute" });
        }
        const key = match.currentInnings;
        const team = match[key];
        const otherKey = key === "team1" ? "team2" : "team1";
        const otherTeam = match[otherKey];
        const knownRows = ["team1", "team2"].flatMap((k) => [...(match[k].batting || []), ...(match[k].bowling || [])])
            .filter((row) => String(row.id) === String(playerId));
        const isKnownSubstitute = knownRows.some((row) => row.isSubstitute || row.inSubstitution);
        const battingRow = findRow(team.batting, playerId);
        const bowlingRow = findRow(team.bowling, playerId);
        // A batter who is out (playing-team player or substitute) can bat again.
        const isReEntry = side === "batting" && !!battingRow && battingRow.status === "out";

        // A substitute can't be used again while batting or while currently bowling.
        if (isKnownSubstitute) {
            const sid = String(playerId);
            const atCrease = (battingRow && battingRow.status === "batting")
                || [team.strikerId, team.nonStrikerId].some((x) => x && String(x) === sid);
            const isCurrentBowler = side === "batting" && String(team.currentBowlerId) === sid;
            if (atCrease || isCurrentBowler) return res.status(409).json({ error: "player_currently_playing" });
        }

        let source = knownRows[0];
        if (!knownRows.length) {
            const player = await Player.findById(playerId);
            if (!player) return res.status(404).json({ error: "player_not_found" });
            if (match.isTemporary) {
                const belongsToTeam = await Team.exists({ players: player._id });
                if (!belongsToTeam) return res.status(403).json({ error: "player_not_in_team_roster" });
                source = { id: player._id, name: player.name, image: player.image };
            } else {
                if (typeof Team.find !== "function") return res.status(404).json({ error: "substitute_team_not_found" });
                const teams = await Team.find({});
                const playingTeamIds = new Set([match.team1TeamId, match.team2TeamId].map(referenceId).filter(Boolean));
                const reserveTeams = (teams || []).filter((t) => !playingTeamIds.has(referenceId(t._id)));
                if (reserveTeams.length !== 1) return res.status(403).json({ error: "reserve_team_not_unique" });
                const belongs = (reserveTeams[0].players || []).some((member) => referenceId(member) === referenceId(player._id));
                if (!belongs) return res.status(403).json({ error: "player_not_in_reserve_team" });
                source = { id: player._id, name: player.name, image: player.image };
            }
        } else if (!isKnownSubstitute && !isReEntry) {
            return res.status(409).json({ error: "player_already_in_match" });
        }

        if (side === "batting") {
            if (isReEntry) {
                // Same row, so runs/balls carry on; innings and dismissals are counted again in stats.
                battingRow.status = "yet_to_bat";
                battingRow.dismissalText = null;
                battingRow.battingOrder = null;
                battingRow.inSubstitution = true;
                battingRow.reentryEligible = false;
                battingRow.reentryWaitForId = null;
                battingRow.outCount = (battingRow.outCount || 0) + 1;
                battingRow.inningsCount = (battingRow.inningsCount || 1) + 1;
                // One more wicket is needed before the team is all out.
                team.wicketLimit = (team.wicketLimit || team.batting.length - 1) + 1;
            } else if (battingRow) {
                return res.status(409).json({ error: "player_already_in_match" });
            } else {
                const newRow = {
                    id: source.id, name: source.name, image: source.image, isCaptain: false,
                    runs: 0, balls: 0, dots: 0, fours: 0, sixes: 0,
                    status: "yet_to_bat", dismissalText: null, battingOrder: null,
                    isSubstitute: true, inSubstitution: true, inningsCount: 1, outCount: 0,
                };
                team.batting.push(newRow);
                if (team.wicketLimit) team.wicketLimit += 1;
                for (const k of ["lastBallSnapshots", "redoBallSnapshots"]) {
                    (match[k] || []).forEach((snapshot) => {
                        if (!snapshot || !snapshot.team || snapshot.innings !== key) return;
                        snapshot.team.batting.push({ ...newRow });
                        if (snapshot.team.wicketLimit) snapshot.team.wicketLimit += 1;
                    });
                    match.markModified(k);
                }
            }
        } else if (bowlingRow) {
            return res.status(409).json({ error: "player_already_in_match" });
        } else {
            const newRow = {
                id: source.id, name: source.name, image: source.image, isCaptain: false,
                balls: 0, noBalls: 0, wideRuns: 0, dots: 0, overs: 0, maidens: 0, runs: 0,
                wickets: 0, wicketStreak: 0, hatTrick: false, isSubstitute: true,
                inSubstitution: true, wrongBowlerOnly: false,
            };
            team.bowling.push(newRow);
            for (const k of ["lastBallSnapshots", "redoBallSnapshots"]) {
                (match[k] || []).forEach((snapshot) => {
                    if (snapshot && snapshot.team && snapshot.innings === key) snapshot.team.bowling.push({ ...newRow });
                });
                match.markModified(k);
            }
        }
        if (side === "batting" && !findRow(otherTeam.bowling, playerId)) {
            otherTeam.bowling.push({
                id: source.id, name: source.name, image: source.image, isCaptain: false,
                balls: 0, noBalls: 0, wideRuns: 0, dots: 0, overs: 0, maidens: 0, runs: 0,
                wickets: 0, wicketStreak: 0, hatTrick: false, isSubstitute: true,
                inSubstitution: true, wrongBowlerOnly: false,
            });
        } else if (side === "bowling" && !findRow(otherTeam.batting, playerId)) {
            otherTeam.batting.push({
                id: source.id, name: source.name, image: source.image, isCaptain: false,
                runs: 0, balls: 0, dots: 0, fours: 0, sixes: 0,
                status: "yet_to_bat", dismissalText: null, battingOrder: null,
                isSubstitute: true, inSubstitution: true, inningsCount: 1, outCount: 0,
            });
        }
        match.markModified(key);
        match.markModified(otherKey);
        await match.save();
        res.json({ ok: true, match: matchForBallResponse(match) });
    } catch (err) {
        console.log(err);
        res.status(400).json({ error: "substitute_add_failed" });
    }
};
exports.switchInnings = async (req, res) => {
    try {
        const match = await Match.findOne({ _id: req.params.id, status: "live" });
        if (!match) return res.status(404).json({ error: "match_not_found" });
        match.currentInnings = match.currentInnings === "team1" ? "team2" : "team1";
        clearRedoSnapshots(match);
        await match.save();
        res.json({ ok: true, match });
    } catch (err) {
        console.log(err);
        res.status(400).json({ error: "switch_failed" });
    }
};
exports.undoLastBall = async (req, res) => {
    try {
        const match = await Match.findById(req.params.id);
        if (!match) return res.status(404).json({ error: "match_not_found" });
        if (match.status === "completed") return res.status(400).json({ error: "match_finished" });
        const stack = match.lastBallSnapshots || [];
        if (!stack.length) return res.status(400).json({ error: "nothing_to_undo" });
        const wasCompleted = match.status === "completed";
        const snap = stack.pop();
        const teamAfterBall = JSON.parse(JSON.stringify(match[snap.innings]));
        let ballEventIndex = -1;
        for (let index = (match.ballEvents || []).length - 1; index >= 0; index--) {
            const event = match.ballEvents[index];
            if (event.innings === snap.innings && event.payload) {
                ballEventIndex = index;
                break;
            }
        }
        const ballEvent = ballEventIndex >= 0 ? match.ballEvents[ballEventIndex] : null;
        if (!match.redoBallSnapshots) match.redoBallSnapshots = [];
        match.redoBallSnapshots.push({
            innings: snap.innings,
            currentInnings: match.currentInnings,
            team: teamAfterBall,
            ballEvent,
            ballEventIndex,
        });
        if (match.redoBallSnapshots.length > MAX_UNDO_REDO_SNAPSHOTS) match.redoBallSnapshots.shift();
        if (match[snap.innings].statsAggregated) {
            await reverseTeamStats(match, snap.innings);
        }
        if (wasCompleted) {
            if (match.mvpAwarded) {
                const previousMvp = computeMVP(match)[0];
                if (previousMvp) {
                    await Player.updateOne(
                        { _id: previousMvp.id, matchMvpCount: { $gt: 0 } },
                        { $inc: { matchMvpCount: -1 } },
                    );
                }
            }
            match.status = "live";
            match.result = null;
            match.winnerKey = null;
            match.mvpAwarded = false;
        }
        match[snap.innings] = snap.team;
        if (ballEventIndex >= 0) match.ballEvents.splice(ballEventIndex, 1);
        match.currentInnings = snap.currentInnings;
        match.markModified(snap.innings);
        match.markModified("lastBallSnapshots");
        match.markModified("redoBallSnapshots");
        match.markModified("ballEvents");
        await match.save();
        res.json({ ok: true, match: matchForBallResponse(match) });
    } catch (err) {
        console.log(err);
        res.status(400).json({ error: "undo_failed" });
    }
};
exports.redoLastBall = async (req, res) => {
    try {
        const match = await Match.findOne({ _id: req.params.id, status: "live" });
        if (!match) return res.status(404).json({ error: "match_not_found" });
        const stack = match.redoBallSnapshots || [];
        if (!stack.length) return res.status(400).json({ error: "nothing_to_redo" });
        const snap = stack.pop();
        const currentTeam = JSON.parse(JSON.stringify(match[snap.innings]));
        const shouldAggregate = snap.team.statsAggregated && !currentTeam.statsAggregated;
        if (currentTeam.statsAggregated && !snap.team.statsAggregated) {
            await reverseTeamStats(match, snap.innings);
        }
        if (!match.lastBallSnapshots) match.lastBallSnapshots = [];
        match.lastBallSnapshots.push({
            innings: snap.innings,
            currentInnings: match.currentInnings,
            team: currentTeam,
        });
        if (match.lastBallSnapshots.length > MAX_UNDO_REDO_SNAPSHOTS) match.lastBallSnapshots.shift();
        match[snap.innings] = snap.team;
        if (shouldAggregate) {
            match[snap.innings].statsAggregated = false;
            await aggregateTeamStats(match, snap.innings);
        }
        if (snap.ballEvent) {
            const eventIndex = Math.max(0, Math.min(snap.ballEventIndex, (match.ballEvents || []).length));
            if (!match.ballEvents) match.ballEvents = [];
            match.ballEvents.splice(eventIndex, 0, snap.ballEvent);
        }
        match.currentInnings = snap.currentInnings;
        maybeDeclareResult(match);
        await aggregatePendingInningsStats(match);
        await awardMatchMVP(match);
        match.markModified(snap.innings);
        match.markModified("lastBallSnapshots");
        match.markModified("redoBallSnapshots");
        match.markModified("ballEvents");
        const justCompleted = match.status === "completed";
        await match.save();
        if (justCompleted) await tryCreatePlayoffs(match);
        res.json({ ok: true, match: matchForBallResponse(match) });
    } catch (err) {
        console.log(err);
        res.status(400).json({ error: "redo_failed" });
    }
};
// Manually closes out the current innings on the current score — used
// when there aren't enough substitute batsmen left to keep going (e.g.
// an uneven 6-a-side vs 8-a-side match where the smaller team runs out
// of batsmen before their wickets/overs are technically used up).
exports.endInnings = async (req, res) => {
    try {
        const match = await Match.findOne({ _id: req.params.id, status: "live" });
        if (!match) return res.status(404).json({ error: "match_not_found" });
        const { innings } = req.body;
        const reason = req.body.reason || "early";
        if (!["early", "all_out"].includes(reason)) {
            return res.status(400).json({ error: "invalid_end_innings_reason" });
        }
        if (!["team1", "team2"].includes(innings) || innings !== match.currentInnings) {
            return res.status(400).json({ error: "invalid_innings" });
        }
        const team = match[innings];
        if (!team) return res.status(400).json({ error: "invalid_innings" });
        clearRedoSnapshots(match);
        if (reason === "all_out") {
            const wicketCap = match.isSuperOver ? 2 : (team.wicketLimit || Math.max(0, team.batting.length - 1));
            team.wickets = Math.max(team.wickets || 0, wicketCap);
        }
        team.endedEarly = true;
        autoSwitchInnings(match);
        maybeDeclareResult(match);
        await aggregatePendingInningsStats(match);
        await awardMatchMVP(match);
    const justCompleted = match.status === "completed";
    await match.save();
    if (justCompleted) await tryCreatePlayoffs(match);
    res.json({ ok: true, match: matchForBallResponse(match) });
    } catch (err) {
        console.log(err);
        res.status(400).json({ error: "end_innings_failed" });
    }
};
async function applyBallAction(match, body) {
    const { innings, type } = body;
    if (body.clientActionId && (match.processedBallActionIds || []).includes(body.clientActionId)) {
        return { ok: true, duplicate: true, completed: match.status === "completed" };
    }
    if (!["team1", "team2"].includes(innings)) {
        return { error: "invalid_innings" };
    }
    if (!type) return { error: "invalid_ball_type" };
    const team = match[innings];
    if (!team) return { error: "invalid_innings" };
    if (!team.overStarted) {
        team.currentOverBalls = [];
        team.currentOverRuns = 0;
        team.overStarted = true;
    }
    if (!match.lastBallSnapshots) match.lastBallSnapshots = [];
    match.lastBallSnapshots.push({
        innings,
        ballEventId: body.clientActionId || null,
        currentInnings: match.currentInnings,
        team: JSON.parse(JSON.stringify(team)),
    });
    if (match.lastBallSnapshots.length > MAX_UNDO_REDO_SNAPSHOTS) match.lastBallSnapshots.shift();
    match.markModified("lastBallSnapshots");

    const beforeTeam = JSON.parse(JSON.stringify(team));
    const result = applyBall(match, innings, body);
    if (!result.ok) return { error: result.error };
    if (body.clientActionId) {
        if (!match.processedBallActionIds) match.processedBallActionIds = [];
        match.processedBallActionIds.push(body.clientActionId);
        match.markModified("processedBallActionIds");
    }
    clearRedoSnapshots(match);
    appendBallEvent(match, innings, body, beforeTeam);

    if (type !== "retire") {
        await aggregatePendingInningsStats(match);
        await awardMatchMVP(match);
    }
    return { ok: true, completed: match.status === "completed" };
}

async function saveBallActions(req, res, bodies) {
    const match = await Match.findById(req.params.id);
    if (!match) return res.status(404).json({ error: "match_not_found" });
    if (match.status !== "live") {
        const appliedActionIds = bodies
            .map((body) => body.clientActionId)
            .filter((actionId) => actionId && (match.processedBallActionIds || []).includes(actionId));
        if (appliedActionIds.length) {
            return res.json({
                ok: true,
                appliedCount: appliedActionIds.length,
                appliedActionIds,
                match: matchForBallResponse(match),
            });
        }
        return res.status(404).json({ error: "match_not_found" });
    }
    let appliedCount = 0;
    const appliedActionIds = [];
    for (const body of bodies) {
        const result = await applyBallAction(match, body);
        if (result.error) {
            if (!appliedCount) return res.status(400).json({ error: result.error });
            break;
        }
        appliedCount++;
        if (body.clientActionId) appliedActionIds.push(body.clientActionId);
        if (result.completed) break;
    }
    const justCompleted = match.status === "completed";
    await match.save();
    if (justCompleted) await tryCreatePlayoffs(match);
    return res.json({ ok: true, appliedCount, appliedActionIds, match: matchForBallResponse(match) });
}

exports.recordBall = async (req, res) => {
    try {
        return await saveBallActions(req, res, [req.body]);
    } catch (err) {
        console.error("record_ball_failed", {
            matchId: req.params.id,
            innings: req.body && req.body.innings,
            type: req.body && req.body.type,
            message: err.message,
            stack: err.stack,
        });
        return res.status(500).json({ error: "ball_failed" });
    }
};

exports.recordBalls = async (req, res) => {
    try {
        const { balls } = req.body;
        if (!Array.isArray(balls) || balls.length < 1 || balls.length > 6) {
            return res.status(400).json({ error: "invalid_ball_batch" });
        }
        return await saveBallActions(req, res, balls);
    } catch (err) {
        console.error("record_ball_batch_failed", {
            matchId: req.params.id,
            count: req.body?.balls?.length,
            message: err.message,
            stack: err.stack,
        });
        return res.status(500).json({ error: "ball_batch_failed" });
    }
};
// Rolls every completed match played in this turf into each player's turfStats,
// then wipes the (temporary) match documents. Averages/rates are
// recomputed from the accumulated raw totals rather than stored
// incrementally, EXCEPT batting average — the schema doesn't keep a raw
// "times out" counter, so it's reconstructed from the existing average
// (prevTimesOut = round(prevRuns / prevAverage)). This is an
// approximation carried over turf-to-turf; fine for casual stats, but
// flagging it since it can drift slightly over many sessions.
async function aggregateTurfStats(turfId) {
    const matches = await Match.find({ turfId });
    const acc = new Map();
    const getAcc = (id) => {
        const key = String(id);
        if (!acc.has(key)) {
            acc.set(key, {
                battedMatches: 0, battingInnings: 0, runs: 0, ballsFaced: 0, dots: 0,
                fours: 0, sixes: 0, ducks: 0, highest: 0, timesOut: 0,
                bowlingInnings: 0, wickets: 0, ballsBowled: 0, bowlingDots: 0, runsConceded: 0, maidens: 0, hatTricks: 0, oversCounted: 0,
            });
        }
        return acc.get(key);
    };
    matches.forEach((match) => {
        ["team1", "team2"].forEach((key) => {
            const team = match[key];
            if (team.statsAggregated) return; // already folded in per-innings
            (team.batting || []).forEach((row) => {
                if (row.status === "yet_to_bat") return;
                const a = getAcc(row.id);
                a.battedMatches += 1;
                a.battingInnings += row.inningsCount || 1;
                a.runs += row.runs;
                a.ballsFaced += row.balls;
                a.dots += row.dots || 0;
                a.fours += row.fours;
                a.sixes += row.sixes;
                a.timesOut += row.outCount || 0;
                if (row.status === "out") {
                    a.timesOut += 1;
                    if (row.runs === 0) a.ducks += 1;
                }
                if (row.runs > a.highest) a.highest = row.runs;
            });
            (team.bowling || []).forEach((row) => {
                if (!row.balls && !row.runs && !row.wickets) return;
                const a = getAcc(row.id);
                a.bowlingInnings += 1;
                a.wickets += row.wickets;
                a.ballsBowled += row.balls;
                a.bowlingDots += row.dots || 0;
                a.runsConceded += row.runs;
                a.maidens += row.maidens || 0;
                a.hatTricks += row.hatTrick ? 1 : 0;
                a.oversCounted += row.overs || 0;
            });
        });
    });
    for (const [playerId, a] of acc.entries()) {
        const player = await Player.findById(playerId);
        if (!player) continue;
        const b = player.turfStats.batting;
        const prevTimesOut = b.average > 0 ? Math.round(b.runs / b.average) : 0;
        const newTimesOut = prevTimesOut + a.timesOut;
        b.matches += a.battedMatches;
        b.innings += a.battingInnings;
        b.runs += a.runs;
        b.ballsFaced += a.ballsFaced;
        b.dots += a.dots;
        b.fours += a.fours;
        b.sixes += a.sixes;
        b.ducks += a.ducks;
        b.highest = Math.max(b.highest, a.highest);
        b.strikeRate = b.ballsFaced > 0 ? Number(((b.runs / b.ballsFaced) * 100).toFixed(2)) : 0;
        b.average = newTimesOut > 0 ? Number((b.runs / newTimesOut).toFixed(2)) : b.runs;
        const bw = player.turfStats.bowling;
        bw.innings += a.bowlingInnings;
        bw.wickets += a.wickets;
        bw.ballsBowled += a.ballsBowled;
        bw.dots += a.bowlingDots;
        bw.runsConceded += a.runsConceded;
        bw.maidens += a.maidens || 0;
        bw.hatTricks += a.hatTricks || 0;
        bw.overs += a.oversCounted;
        bw.economyRate = bw.ballsBowled > 0 ? Number((bw.runsConceded / (bw.ballsBowled / 6)).toFixed(2)) : 0;
        bw.average = bw.wickets > 0 ? Number((bw.runsConceded / bw.wickets).toFixed(2)) : 0;
        bw.strikeRate = bw.wickets > 0 ? Number((bw.ballsBowled / bw.wickets).toFixed(2)) : 0;
        bw.dotBallPercentage = bw.ballsBowled > 0 ? Number(((bw.dots / bw.ballsBowled) * 100).toFixed(2)) : 0;
        await player.save();
    }
    // Turf MVP: rank every participant by batting, bowling, and fielding
    // points accumulated across all completed matches in this turf.
    const turfMvp = computeSessionMVP(matches)[0];
    if (turfMvp) {
        await Player.findByIdAndUpdate(turfMvp.id, { $inc: { turfMvpCount: 1 } });
    }
}
exports.showTurfSession = async (req, res) => {
    const wantsJson = req.headers.accept?.includes("application/json");
    try {
        const turf = await Turf.findOne({ _id: req.params.id, status: "active" });
        if (!turf) return respond(req, res, { json: { error: "turf_not_found" }, redirect: "/turfs?error=turf_not_found" });
        const [allPlayers, matches] = await Promise.all([
            Player.find({}),
            Match.find({ turfId: turf._id }).sort({ createdAt: 1 }),
        ]);
        const liveMatch = matches.find((m) => m.status === "live") || null;
        if (wantsJson) return res.json({ turf, allPlayers, matches, liveMatch });
        res.render("turfs/session.ejs", { turf, allPlayers, matches, liveMatch });
    } catch (err) {
        console.log(err);
        respond(req, res, { json: { error: "session_failed" }, redirect: "/turfs?error=session_failed" });
    }
};
exports.endTurf = async (req, res) => {
    try {
        const turf = await Turf.findOne({ _id: req.params.id, status: "active" });
        if (!turf) return respond(req, res, { json: { error: "turf_not_found" }, redirect: "/turfs?error=turf_not_found" });
        const stillLive = await Match.findOne({ turfId: turf._id, status: "live" });
        if (stillLive) {
            return respond(req, res, { json: { error: "match_in_progress" }, redirect: "/turfs/session/" + turf._id + "?error=match_in_progress" });
        }
        await aggregateTurfStats(turf._id);
        await Match.deleteMany({ turfId: turf._id });
        await Turf.findByIdAndDelete(turf._id);
        respond(req, res, { json: { ok: true }, redirect: "/turfs" });
    } catch (err) {
        console.log(err);
        respond(req, res, { json: { error: "end_turf_failed" }, redirect: "/turfs" });
    }
};
exports.updateTurfSettings = async (req, res) => {
    try {
        const turf = await Turf.findOne({ _id: req.params.id, status: "active" });
        if (!turf) return respond(req, res, { json: { error: "turf_not_found" }, redirect: "/turfs?error=turf_not_found" });
        let team1PlayerIds = req.body.team1Players || [];
        let team2PlayerIds = req.body.team2Players || [];
        if (!Array.isArray(team1PlayerIds)) team1PlayerIds = [team1PlayerIds];
        if (!Array.isArray(team2PlayerIds)) team2PlayerIds = [team2PlayerIds];
        if (!team1PlayerIds.length || !team2PlayerIds.length) {
            return respond(req, res, { json: { error: "players_required" }, redirect: "/turfs/session/" + turf._id + "?error=players_required" });
        }
        const overs = Number(req.body.overs);
        if (!Number.isFinite(overs) || overs < 1) {
            return respond(req, res, { json: { error: "invalid_overs" }, redirect: "/turfs/session/" + turf._id + "?error=invalid_overs" });
        }
        turf.overs = overs;
        turf.team1Name = (req.body.team1Name || turf.team1Name).trim();
        turf.team2Name = (req.body.team2Name || turf.team2Name).trim();
        turf.team1PlayerIds = team1PlayerIds;
        turf.team2PlayerIds = team2PlayerIds;
        turf.team1CaptainId = req.body.team1Captain || null;
        turf.team2CaptainId = req.body.team2Captain || null;
        await turf.save();
        respond(req, res, { json: { ok: true, turf }, redirect: "/turfs/session/" + turf._id });
    } catch (err) {
        console.log(err);
        respond(req, res, { json: { error: "settings_failed" }, redirect: "/turfs?error=settings_failed" });
    }
};