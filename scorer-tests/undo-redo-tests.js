const { db, newMatch, M, api } = require("./fake-server");
const { boot } = require("./ui-harness");
const sleep = require("./ui-harness").sleep;

const results = [];

async function test(name, fn) {
    db.matches.clear();
    db.players.clear();
    db.turfs.clear();
    const failures = [];
    const t = {
        eq(actual, expected, message) {
            if (JSON.stringify(actual) !== JSON.stringify(expected)) {
                failures.push(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
            }
        },
        ok(condition, message) {
            if (!condition) failures.push(message);
        },
    };
    try {
        await fn(t);
    } catch (error) {
        failures.push(`EXCEPTION: ${(error.stack || error.message).split("\n").slice(0, 3).join(" | ")}`);
    }
    results.push({ name, failures });
}

(async () => {
    await test("server retains and replays the latest six of eight scoring actions", async (t) => {
        const id = newMatch();
        const innings = api(id);
        await innings.open(1, 2);

        for (let i = 0; i < 8; i++) await innings.ball("one");
        const originalEvents = JSON.stringify(M(id).ballEvents);
        t.eq(M(id).lastBallSnapshots.length, 6, "undo history is capped at six");

        for (let i = 0; i < 6; i++) t.eq((await innings.undo()).code, 200, `undo ${i + 1} succeeds`);
        let match = M(id);
        t.eq([match.team1.totalRuns, match.team1.legalBalls], [2, 2], "six undos return to the second ball");
        t.eq(match.ballEvents.length, 2, "undo removes the matching six events");
        t.eq(match.lastBallSnapshots.length, 0, "undo history is empty");
        t.eq(match.redoBallSnapshots.length, 6, "redo history retains six actions");
        t.eq((await innings.undo()).body.error, "nothing_to_undo", "seventh undo is refused");

        for (let i = 0; i < 6; i++) t.eq((await innings.redo()).code, 200, `redo ${i + 1} succeeds`);
        match = M(id);
        t.eq([match.team1.totalRuns, match.team1.legalBalls], [8, 8], "six redos restore the score");
        t.eq(JSON.stringify(match.ballEvents), originalEvents, "redo restores the original event sequence");
        t.eq(match.lastBallSnapshots.length, 6, "redo restores six undo actions");
        t.eq(match.redoBallSnapshots.length, 0, "redo history is empty");
        t.eq((await innings.redo()).body.error, "nothing_to_redo", "seventh redo is refused");
    });

    await test("scoring after undo clears redo history", async (t) => {
        const id = newMatch();
        const innings = api(id);
        await innings.open(1, 2);
        await innings.ball("four");
        await innings.ball("six");
        await innings.undo();
        await innings.ball("dot");

        const match = M(id);
        t.eq(match.team1.totalRuns, 4, "new scoring action preserves the current score");
        t.eq(match.redoBallSnapshots.length, 0, "new scoring action clears redo history");
        t.eq(match.ballEvents.map((event) => event.payload.type), ["four", "dot"], "event history follows the new branch");
        t.eq((await innings.redo()).body.error, "nothing_to_redo", "old action cannot be redone");
    });

    await test("undo and redo restore a wicket, batter state, bowler figures, and event", async (t) => {
        const id = newMatch();
        const innings = api(id);
        await innings.open(1, 2);
        await innings.ball("four");
        t.eq((await innings.out("bowled", 1, 3)).code, 200, "wicket action succeeds");

        await innings.undo();
        let match = M(id);
        t.eq([match.team1.wickets, match.team1.batting[0].status, match.team1.bowling[0].wickets], [0, "batting", 0], "undo restores pre-wicket state");
        t.eq(match.ballEvents.length, 1, "undo removes the wicket event");

        await innings.redo();
        match = M(id);
        t.eq([match.team1.wickets, match.team1.batting[0].status, match.team1.batting[2].status, match.team1.bowling[0].wickets], [1, "out", "batting", 1], "redo restores wicket and incoming batter");
        t.eq(match.ballEvents.map((event) => event.payload.type), ["four", "out"], "redo restores wicket event");
    });

    await test("browser keeps six-step undo and redo in sync with the server", async (t) => {
        const id = newMatch();
        await api(id).open(1, 2);
        const ui = await boot(id);
        try {
            for (let i = 0; i < 8; i++) {
                await ui.run("four");
                if (i === 5) {
                    t.ok(ui.pickerOpen() && /Next Over/.test(ui.pickerTitle()), "next-over bowler prompt appears after six balls");
                    ui.pick("B2");
                    await ui.settle();
                }
            }
            t.eq(ui.screen().lastBallSnapshotCount, 6, "browser exposes six undo actions");
            t.eq(M(id).lastBallSnapshots.length, 6, "server stores six undo actions");

            for (let i = 0; i < 6; i++) await ui.undo();
            t.eq(ui.screen().team1.totalRuns, 8, "browser score after six undos");
            t.eq(M(id).team1.totalRuns, 8, "server score after six undos");
            t.eq(ui.screen().redoBallSnapshotCount, 6, "browser exposes six redo actions");

            for (let i = 0; i < 6; i++) await ui.redo();
            t.eq(ui.screen().team1.totalRuns, 32, "browser score after six redos");
            t.eq(M(id).team1.totalRuns, 32, "server score after six redos");
            t.eq(ui.screen().lastBallSnapshotCount, 6, "browser restores six undo actions");
            t.eq(ui.screen().redoBallSnapshotCount, 0, "browser clears exhausted redo history");
            t.eq(ui.errors, [], "browser reports no errors");
        } finally {
            ui.window.close();
            await sleep(0);
        }
    });

    let failed = 0;
    for (const result of results) {
        const passed = result.failures.length === 0;
        if (!passed) failed++;
        console.log(`${passed ? "PASS" : "FAIL"}  ${result.name}`);
        result.failures.forEach((failure) => console.log(`        - ${failure}`));
    }
    console.log(`\n${results.length - failed}/${results.length} undo/redo scenarios passed`);
    process.exit(failed ? 1 : 0);
})();
