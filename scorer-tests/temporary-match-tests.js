const assert = require("assert");
const path = require("path");

const root = path.resolve(__dirname, "..");
const tournaments = new Map([
    ["TCL1", { _id: "TCL1", status: "active", overs: 6, allowSuperOver: true }],
]);
const teamDocs = [
    { _id: "TEAM1", name: "Team One", players: ["P1", "P2"] },
    { _id: "TEAM2", name: "Team Two", players: ["P2", "P3"] },
];
const playerDocs = ["P1", "P2", "P3"].map((id) => ({ _id: id, name: id }));
let matchDocs = [];
let createdMatches = [];

function query(value) {
    return {
        select() { return this; },
        populate() { return this; },
        sort() { return this; },
        lean: async () => value,
        then(resolve, reject) { return Promise.resolve(value).then(resolve, reject); },
    };
}

const Team = {
    find() { return query(teamDocs); },
    async findById(id) { return teamDocs.find((team) => team._id === String(id)) || null; },
    async exists({ players }) {
        return teamDocs.some((team) => team.players.includes(String(players))) ? { _id: "TEAM1" } : null;
    },
};
const Player = {
    find(filter = {}) {
        const ids = filter._id && filter._id.$in ? filter._id.$in.map(String) : null;
        return query(ids ? playerDocs.filter((player) => ids.includes(player._id)) : playerDocs);
    },
    async findById(id) { return playerDocs.find((player) => player._id === String(id)) || null; },
};
const Match = {
    async create(document) {
        const created = { _id: `MATCH${createdMatches.length + 1}`, ...document };
        createdMatches.push(created);
        matchDocs.push(created);
        return created;
    },
    find(filter = {}) {
        const rows = matchDocs.filter((match) =>
            (!filter.tournamentId || match.tournamentId === filter.tournamentId)
            && (!filter.status || match.status === filter.status)
            && (!filter.stage || (filter.stage.$ne
                ? match.stage !== filter.stage.$ne
                : match.stage === filter.stage))
            && (!filter.isTemporary || filter.isTemporary.$ne !== true || !match.isTemporary)
        );
        return query(rows);
    },
    findOne() { return query(null); },
    async countDocuments() { return 0; },
    async findById(id) { return matchDocs.find((match) => match._id === String(id)) || null; },
};
const Tournament = {
    async findOne({ _id }) { return tournaments.get(String(_id)) || null; },
    findById() {
        return {
            select() { return this; },
            lean: async () => ({ allowSuperOver: true }),
        };
    },
};

for (const [file, exports] of [
    ["models/team.model.js", Team],
    ["models/matches.js", Match],
    ["models/tcl.model.js", Tournament],
    ["models/player.model.js", Player],
]) {
    const resolved = require.resolve(path.join(root, file));
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports, children: [], paths: [] };
}

const tclController = require(path.join(root, "controllers/tcl.controller.js"));
const pointsController = require(path.join(root, "controllers/points.controller.js"));

function response() {
    return {
        redirectTo: null,
        rendered: null,
        redirect(url) { this.redirectTo = url; return this; },
        render(view, locals) { this.rendered = { view, locals }; return this; },
    };
}

(async () => {
    const createResponse = response();
    await tclController.createTemporaryMatch({
        params: { id: "TCL1" },
        body: { battingFirst: "team2" },
    }, createResponse);

    assert.strictEqual(createResponse.redirectTo, "/turfs/live/MATCH1");
    assert.strictEqual(createdMatches[0].isTemporary, true);
    assert.strictEqual(createdMatches[0].team1.name, "Temporary Team 1");
    assert.strictEqual(createdMatches[0].team2.name, "Temporary Team 2");
    assert.deepStrictEqual(createdMatches[0].team1.batting, []);
    assert.deepStrictEqual(createdMatches[0].team2.bowling, []);
    assert.strictEqual(createdMatches[0].battingFirst, "team2");

    teamDocs[1].players = ["P1", "P2"];
    const insufficientPlayersResponse = response();
    await tclController.createTemporaryMatch({
        params: { id: "TCL1" },
        body: {},
    }, insufficientPlayersResponse);
    assert.strictEqual(
        insufficientPlayersResponse.redirectTo,
        "/tcl/session/TCL1?error=temporary_match_needs_players",
        "temporary match was created without enough roster players",
    );
    assert.strictEqual(createdMatches.length, 1, "invalid roster created a temporary match");
    teamDocs[1].players = ["P2", "P3"];

    matchDocs = [
        {
            _id: "OFFICIAL",
            tournamentId: "TCL1",
            status: "completed",
            stage: "fixture",
            team1TeamId: "TEAM1",
            team2TeamId: "TEAM2",
            team1: { name: "Team One", totalRuns: 20, legalBalls: 6, wickets: 0 },
            team2: { name: "Team Two", totalRuns: 10, legalBalls: 6, wickets: 0 },
            overs: 1,
            winnerKey: "team1",
        },
        {
            _id: "TEMP-COMPLETED",
            tournamentId: "TCL1",
            status: "completed",
            stage: "fixture",
            isTemporary: true,
            team1TeamId: null,
            team2TeamId: null,
            team1: { name: "Temporary Team 1", totalRuns: 100, legalBalls: 6, wickets: 0 },
            team2: { name: "Temporary Team 2", totalRuns: 0, legalBalls: 6, wickets: 0 },
            overs: 1,
            winnerKey: "team1",
        },
    ];
    const pointsResponse = response();
    await pointsController.index({ query: { tournament: "TCL1" } }, pointsResponse);
    assert.deepStrictEqual(
        pointsResponse.rendered.locals.table.map((team) => team.played),
        [1, 1],
        "temporary match changed points-table played totals",
    );
    assert(
        pointsResponse.rendered.locals.table.every((team) => !team.name.startsWith("Temporary")),
        "temporary teams appeared in the points table",
    );

    matchDocs = [{
        _id: "TEMP-ONLY",
        tournamentId: "TCL1",
        status: "completed",
        stage: "fixture",
        isTemporary: true,
    }];
    const beforePlayoffs = createdMatches.length;
    await tclController.maybeCreatePlayoffMatches("TCL1");
    assert.strictEqual(createdMatches.length, beforePlayoffs, "temporary matches incorrectly triggered playoffs");

    const tiedTemporaryMatch = {
        _id: "TIED-TEMP",
        tournamentId: "TCL1",
        status: "completed",
        result: "Match Tied",
        battingFirst: "team1",
        isTemporary: true,
        team1: {
            name: "Temporary Team 1",
            batting: [{ id: "P1", name: "P1", runs: 40, status: "out" }],
            bowling: [{ id: "P3", name: "P3", runs: 4, balls: 6 }],
        },
        team2: {
            name: "Temporary Team 2",
            batting: [{ id: "P2", name: "P2", runs: 40, status: "out" }],
            bowling: [{ id: "P1", name: "P1", runs: 4, balls: 6 }],
        },
        async save() {},
    };
    await tclController.maybeCreateSuperOver(tiedTemporaryMatch);
    const superOver = createdMatches[createdMatches.length - 1];
    assert.strictEqual(superOver.stage, "superover");
    assert.strictEqual(superOver.isTemporary, true);
    assert.strictEqual(superOver.overs, 1);
    assert.deepStrictEqual(superOver.team1.batting[0].runs, 0, "temporary Super Over retained prior-match runs");
    assert.strictEqual(superOver.battingFirst, "team2", "temporary Super Over did not reverse the batting order");

    console.log("Temporary match creation, points exclusion, playoff isolation, and Super Over tests passed.");
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
