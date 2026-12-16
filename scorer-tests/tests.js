const { boot, oracle, proj, hex } = require('./harness');
const BallRules = require('../public/js/ballRules').applyBall;
const A = (i) => hex('a', i);      // batters  ABat1..
const F = (i) => hex('d', i);      // fielders BBowl1.. (BBowl1 is the current bowler)
const norm = (o) => JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v)) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).sort()) : v);

const runoutBody = (_fielder, out, runs, nb) => ({ innings: 'team1', type: 'out', outType: 'runout', outPlayerId: A(out), fielderId: null, newBatsmanId: A(nb), runoutRuns: runs, isNoBall: false });
const catchBody = (outId, _fielder, nb) => ({ innings: 'team1', type: 'out', outType: 'catch', outPlayerId: outId, fielderId: null, newBatsmanId: A(nb) });
const simple = (type, extra = {}) => ({ innings: 'team1', type, ...extra });
const nbBody = (runs, boundary = null) => ({ innings: 'team1', type: 'noball', noballRuns: runs, noballBoundary: boundary });

const results = [];
async function test(name, fn) {
    let ui;
    try { ui = await boot(); await fn(ui); 
        const bad = ui.errors.filter((e) => !/Not implemented: navigation/.test(e));
        if (bad.length) throw new Error('page errors: ' + bad.join(' ; '));
        results.push([name, true]); }
    catch (e) { results.push([name, false, e.message]); }
    if (ui) ui.window.close();
}
const eq = (a, b, msg) => { if (norm(a) !== norm(b)) throw new Error(`${msg}\n     expected: ${norm(b)}\n     actual:   ${norm(a)}`); };
const truthy = (v, msg) => { if (!v) throw new Error(msg); };
// after everything is flushed: server state == oracle(intended) AND client state == server state
async function verifyState(ui, intended, lastBallBowlerId = null) {
    await ui.settle();
    let expected = oracle(intended);
    if (lastBallBowlerId && intended.length) {
        expected = oracle(intended.slice(0, -1));
        expected[expected.currentInnings].currentBowlerId = lastBallBowlerId;
        const result = BallRules(expected, expected.currentInnings, intended[intended.length - 1]);
        truthy(result.ok, 'oracle rejected the last action after bowler change: ' + norm(result));
    }
    eq(ui.server.saved, intended, 'server received wrong inputs / order');
    eq(proj(ui.server.match), proj(expected), 'server score differs from what scorer intended');
    eq(proj(ui.window.MATCH), proj(expected), 'scorer screen differs from what scorer intended');
    truthy(!ui.server.rejected.length, 'server rejected an input: ' + norm(ui.server.rejected));
}
const RO1 = runoutBody(2, 1, 1, 3);   // fielder BBowl2, ABat1 out, 1 run, new batter ABat3

(async () => {
// ---------- A. No-ball and run-out inputs submit when their choices are complete ----------
await test('A1  batter and 1-6 runs are selected together before Save', async (ui) => {
    ui.openOut(); ui.padData('action', 'regularrunout');
    truthy(ui.pickerOpen() && !!ui.doc.querySelector('.runout-picker-modal'), 'run-out form did not open');
    truthy(ui.doc.querySelectorAll('[data-runout-form-player]').length === 2, 'run-out batters missing from form');
    truthy([...ui.doc.querySelectorAll('[data-runout-form-runs]')].map((button) => button.textContent.trim()).join(',') === '1,2,3,4,5,6', 'run options should be 1 through 6');
    truthy(/Save/.test(ui.doc.getElementById('confirmCardPicker').textContent), 'run-out form should have a Save button');
    ui.doc.querySelector('[data-runout-form-player]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    ui.doc.getElementById('confirmCardPicker').click();
    truthy(ui.pickerOpen() && !!ui.doc.querySelector('.runout-picker-modal'), 'incomplete form should remain open');
    ui.errors.length = 0;
    ui.runoutForm('ABat1', 6);
    ui.pick('ABat3');
    await verifyState(ui, [runoutBody(2, 1, 6, 3)]);
});
await test('A2  run out is saved when the new batter is selected after Save', async (ui) => {
    ui.stageRunout('BBowl2', 'ABat1', 1, 'ABat3');
    await verifyState(ui, [RO1]);
    eq(ui.card(), null, 'run out should not need confirmation');
});
await test('A3  no ball is saved as soon as its run option is selected', async (ui) => {
    ui.stageNoBall('one');
    await verifyState(ui, [nbBody(1)]);
    eq(ui.card(), null, 'no ball should not need confirmation');
});

// ---------- B. Completed inputs submit in order ----------
await test('B1  run out then "4" -> [run out, four]', async (ui) => {
    ui.stageRunout('BBowl2', 'ABat1', 1, 'ABat3'); ui.four(); await verifyState(ui, [RO1, simple('four')]);
    eq(ui.card(), null, 'completed run out should not need confirmation');
});
await test('B2  run out then 1/2/3 running "two" -> [run out, two]', async (ui) => {
    ui.stageRunout('BBowl2', 'ABat1', 1, 'ABat3'); ui.runs('two'); await verifyState(ui, [RO1, simple('two')]);
});
await test('B3  run out then Wide -> [run out, wide]', async (ui) => {
    ui.stageRunout('BBowl2', 'ABat1', 1, 'ABat3'); ui.wide(); await verifyState(ui, [RO1, simple('wide')]);
});
await test('B4  run out then 6 -> [run out, six]', async (ui) => {
    ui.stageRunout('BBowl2', 'ABat1', 1, 'ABat3'); ui.padData('run', 'six'); await verifyState(ui, [RO1, simple('six')]);
});
await test('B5  closing an incomplete run-out picker preserves completed scoring', async (ui) => {
    ui.stageRunout('BBowl2', 'ABat1', 1, 'ABat3');
    ui.openOut(); ui.padData('action', 'regularrunout'); ui.close();
    ui.four(); await verifyState(ui, [RO1, simple('four')]);
});

// ---------- C. Consecutive entries of these types submit immediately ----------
await test('C1  consecutive run outs are both saved on completion', async (ui) => {
    ui.stageRunout('BBowl2', 'ABat1', 1, 'ABat3');
    const afterRO1 = oracle([RO1]);
    const other = afterRO1.team1.strikerId === A(3) ? A(2) : A(3);  // some batter currently at the crease
    ui.openOut(); ui.padData('action', 'regularrunout');
    truthy(ui.offered().length === 2, 'out-player picker should offer 2 batters, got ' + ui.offered());
    truthy(!ui.offered().includes('ABat1'), 'dismissed batter ABat1 offered again');
    const outName = other === A(2) ? 'ABat2' : 'ABat3';
    ui.runoutForm(outName, 1);
    await ui.settle(); eq(ui.server.saved, [RO1], 'first run out should already be saved');
    truthy(!ui.offered().includes('ABat3'), 'ABat3 (already coming in for run out #1) offered again: ' + ui.offered());
    ui.pick('ABat4');
    await ui.settle();
    const RO2 = runoutBody(5, other === A(2) ? 2 : 3, 1, 4);
    await verifyState(ui, [RO1, RO2]);
    eq(ui.card(), null, 'second run out should not need confirmation');
});
await test('C2  run out and catch both submit when their required choices are complete', async (ui) => {
    ui.stageRunout('BBowl2', 'ABat1', 1, 'ABat3');
    const strikerAfter = oracle([RO1]).team1.strikerId;
    ui.stageCatch('BBowl3', 'ABat4'); await ui.settle();
    await verifyState(ui, [RO1, catchBody(strikerAfter, 3, 4)]);
    eq(ui.card(), null, 'catch should not need confirmation');
});
await test('C3  run out and following no ball both submit immediately', async (ui) => {
    ui.stageRunout('BBowl2', 'ABat1', 1, 'ABat3');
    ui.stageNoBall('two'); await ui.settle();
    await verifyState(ui, [RO1, nbBody(2)]);
    eq(ui.card(), null, 'neither entry should need confirmation');
});
await test('C4  consecutive no balls are both saved on selection', async (ui) => {
    ui.stageNoBall('one'); ui.stageNoBall('three'); await ui.settle();
    await verifyState(ui, [nbBody(1), nbBody(3)]);
});
await test('C5  opening then closing no-ball menu does not submit an entry', async (ui) => {
    ui.stageNoBall('one'); ui.openNoBall(); await ui.settle();
    eq(ui.server.saved, [nbBody(1)], 'selected no ball should already be saved');
    ui.back(); await ui.settle(); await verifyState(ui, [nbBody(1)]);
});
await test('C6  run out, catch, then no ball save immediately and in order', async (ui) => {
    ui.stageRunout('BBowl2', 'ABat1', 1, 'ABat3');
    const striker1 = oracle([RO1]).team1.strikerId;
    ui.stageCatch('BBowl3', 'ABat4');
    const C = catchBody(striker1, 3, 4);
    ui.stageNoBall('four'); await ui.settle();
    await verifyState(ui, [RO1, C, nbBody(4, 'four')]);
    eq(ui.card(), null, 'dismissal and no ball should not need confirmation');
});

// ---------- E. Other dismissal types as the NEXT input ----------
await test('E0  Retired Out records a wicket without starting or consuming an over', async (ui) => {
    ui.openOut(); ui.padData('dismissal', 'retired'); ui.pick('ABat3');
    const retired = { innings: 'team1', type: 'retire', outPlayerId: A(1), newBatsmanId: A(3) };
    await verifyState(ui, [retired]);
    const team = ui.server.match.team1;
    truthy(team.wickets === 1 && team.legalBalls === 0, 'Retired Out should count as a wicket without a delivery');
    truthy(!team.overStarted && team.currentOverBalls.length === 0, 'Retired Out should not start the over');
    truthy(team.bowling[0].balls === 0 && team.bowling[0].wickets === 0, 'Retired Out should not affect the bowler');
});
await test('E1  run out then Retired Out -> [run out, retire(correct batter)]', async (ui) => {
    ui.stageRunout('BBowl2', 'ABat1', 1, 'ABat3');
    const st = oracle([RO1]).team1.strikerId;
    ui.openOut(); ui.padData('dismissal', 'retired'); ui.pick('ABat4'); await ui.settle();
    await verifyState(ui, [RO1, { innings: 'team1', type: 'retire', outPlayerId: st, newBatsmanId: A(4) }]);
});
await test('E2  run out then Bowled -> [run out, bowled]', async (ui) => {
    ui.stageRunout('BBowl2', 'ABat1', 1, 'ABat3');
    ui.openOut(); ui.padData('dismissal', 'bowled'); ui.pick('ABat4'); await ui.settle();
    await verifyState(ui, [RO1, { innings: 'team1', type: 'out', outType: 'bowled', newBatsmanId: A(4) }]);
});
await test('E3  catch then Wide -> [catch, wide]', async (ui) => {
    ui.stageCatch('BBowl3', 'ABat3'); ui.wide();
    await verifyState(ui, [catchBody(A(1), 3, 3), simple('wide')]);
});

// ---------- F. Over boundary ----------
await test('F1  5 dots, run out (6th ball), then Wide -> run out saved, over completes', async (ui) => {
    for (let i = 0; i < 5; i++) ui.runs('dot');
    ui.stageRunout('BBowl2', 'ABat1', 1, 'ABat3'); ui.wide();
    truthy(ui.pickerOpen() && /Next Over/.test(ui.pickerTitle()), 'next-over bowler prompt should appear');
    ui.pick('BBowl3');
    await verifyState(ui, [...Array(5).fill(simple('dot')), runoutBody(2, 1, 1, 3), simple('wide')], F(3));
});

const w = Math.max(...results.map((r) => r[0].length));
let fail = 0;
results.forEach(([n, ok, msg]) => { if (!ok) fail++; console.log((ok ? 'PASS  ' : 'FAIL  ') + n + (ok ? '' : '\n     -> ' + msg)); });
console.log(`\n${results.length - fail}/${results.length} passed`);
process.exit(fail ? 1 : 0);
})();