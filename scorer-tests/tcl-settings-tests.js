const assert = require("assert");
const path = require("path");

const root = path.resolve(__dirname, "..");
const fixtures = [
    { status: "completed", stage: "fixture", team1: {}, team2: {} },
    { status: "live", stage: "fixture", team1: { legalBalls: 1 }, team2: {} },
    { status: "live", stage: "fixture", team1: {}, team2: {} },
    { status: "live", stage: "fixture", team1: {}, team2: {} },
    { status: "completed", stage: "fixture", isTemporary: true, team1: {}, team2: {} },
];
let tournamentSaveCount = 0;
const tournament = {
    _id: "TCL1",
    status: "active",
    overs: 6,
    totalFixtures: 5,
    allowSuperOver: false,
    async save() { tournamentSaveCount += 1; },
};
const upcomingMatch = {
    status: "live",
    team1: {},
    team2: {},
    overs: 6,
    async save() {},
};
const inProgressMatch = {
    status: "live",
    team1: { strikerId: "A1" },
    team2: {},
    overs: 6,
    async save() {},
};

const stubs = {
    "../models/team.model": {},
    "../models/matches": {
        async find(query) {
            if (query.stage === "fixture") return fixtures;
            if (query.status === "live") return [upcomingMatch, inProgressMatch];
            return [];
        },
    },
    "../models/tcl.model": {
        async findOne() { return tournament; },
    },
    "../models/player.model": {},
};
for (const [modulePath, exports] of Object.entries(stubs)) {
    const resolved = require.resolve(path.join(root, "models", path.basename(modulePath)));
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}
const controller = require(path.join(root, "controllers/tcl.controller"));

async function update(totalFixtures, overs = "7") {
    const response = { redirectTo: null, redirect(url) { this.redirectTo = url; } };
    await controller.updateTournamentSettings({
        params: { id: "TCL1" },
        body: { overs, totalFixtures, allowSuperOver: "on" },
    }, response);
    return response.redirectTo;
}

(async () => {
    const rejected = await update("1");
    assert.strictEqual(rejected, "/tcl/session/TCL1?error=fixtures_limit_too_low");
    assert.strictEqual(tournamentSaveCount, 0, "invalid lower limit changed tournament settings");
    assert.strictEqual(tournament.totalFixtures, 5);

    const lowered = await update("2", "8");
    assert.strictEqual(lowered, "/tcl/session/TCL1");
    assert.strictEqual(tournament.totalFixtures, 2, "valid lower limit was not saved");
    assert.strictEqual(tournament.overs, 8, "overs setting was not saved with fixture limit");
    assert.strictEqual(upcomingMatch.overs, 8, "unstarted match overs were not updated");
    assert.strictEqual(inProgressMatch.overs, 6, "in-progress match overs were changed");

    const increased = await update("8", "9");
    assert.strictEqual(increased, "/tcl/session/TCL1");
    assert.strictEqual(tournament.totalFixtures, 8, "increased fixture limit was not saved");

    const unlimited = await update("");
    assert.strictEqual(unlimited, "/tcl/session/TCL1");
    assert.strictEqual(tournament.totalFixtures, null, "blank fixture limit did not clear the cap");
    console.log("TCL tournament fixture-limit settings tests passed.");
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
