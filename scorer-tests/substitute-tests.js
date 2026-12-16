const { boot, sleep } = require('./ui-harness');
const { db, newMatch, M, api, AID, BID, mkRes, ctrl } = require('./fake-server');

const zeroBatting = { runs: 0, matches: 0, innings: 0, average: 0, strikeRate: 0, highest: 0, highestBalls: 0, ducks: 0, ballsFaced: 0, dots: 0, fours: 0, sixes: 0 };
const zeroBowling = { wickets: 0, innings: 0, overs: 0, ballsBowled: 0, runsConceded: 0, dots: 0, dotBallPercentage: 0, noBalls: 0, wideRuns: 0, average: 0, economyRate: 0, strikeRate: 0, maidens: 0, hatTricks: 0 };
const reservePlayer = { _id: 'c01', name: 'CPlayer1', image: '', turfStats: { batting: { ...zeroBatting }, bowling: { ...zeroBowling } } };
const reserve = { id: reservePlayer._id, name: reservePlayer.name, image: reservePlayer.image };
const reservePlayer2 = { ...reservePlayer, _id: 'c02', name: 'CPlayer2' };
const reserve2 = { id: reservePlayer2._id, name: reservePlayer2.name, image: reservePlayer2.image };
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const invoke = async (handler, id, body) => {
    const response = mkRes();
    await handler({ params: { id }, body, headers: { accept: 'application/json' } }, response);
    return response;
};

async function substituteBatterIsAddedToThisMatchOnly() {
    db.players.set(reservePlayer._id, reservePlayer);
    const id = newMatch();
    const match = M(id);
    match.tournamentId = 'TCL1';
    db.matches.set(id, JSON.stringify(match));
    const ui = await boot(id, [reserve]);
    const click = (element) => element.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    try {
        click(ui.doc.querySelector('[data-role="striker"]'));
        assert(ui.doc.querySelector('[data-picker-add-substitute]') === ui.doc.querySelector('#cardPickerGrid .ig-picker-page:last-child').lastElementChild, 'substitute action is not the final batter picker item');
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        ui.pick(reserve.name);
        await ui.settle();
        const match = ui.screen();
        assert(match.team1.batting.some((player) => player.id === reserve.id), 'substitute not added to batting side');
        assert(match.team2.bowling.some((player) => player.id === reserve.id), 'substitute not added to corresponding fielding rows');
        assert(!match.team2.batting.some((player) => player.id === reserve.id), 'substitute was added to the wrong batting side');
        assert(ui.doc.querySelector('#spStriker .picked-player-chip').textContent.includes(reserve.name), 'substitute was not selected in the form');
        click(ui.doc.querySelector('[data-role="nonStriker"]'));
        assert(ui.doc.querySelector('[data-picker-add-substitute]'), 'non-striker picker has no substitute action');
        ui.pick('A1');
        click(ui.doc.querySelector('[data-role="bowler"]'));
        assert(ui.doc.querySelector('[data-picker-add-substitute]'), 'bowler picker has no substitute action');
        ui.pick('B1');
        click(ui.doc.querySelector('#scoreSetupForm [type="submit"]'));
        await ui.settle();
        await ui.run('four');
        const scoredMatch = ui.screen();
        assert(scoredMatch.team1.strikerId === reserve.id, 'substitute profile ID was not used for batting');
        assert(scoredMatch.team1.batting.find((player) => player.id === reserve.id).runs === 4, 'substitute runs did not stay on their profile row');

        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        click(ui.doc.querySelector('[data-role="striker"]'));
        assert(!ui.doc.querySelector('[data-picker-add-substitute]'), 'current batter kept an unavailable substitute action visible');
        click(ui.doc.getElementById('cardPickerCloseBtn'));
        click(ui.doc.getElementById('cancelScoreSetup'));
        await ui.changeBatters({ striker: 'A3' });
        const replacedBatter = ui.screen().team1.batting.find((player) => player.id === reserve.id);
        assert(replacedBatter.inSubstitution && replacedBatter.status === 'yet_to_bat', 'changed substitute batter was not returned to the substitution list');
        assert(ui.screen().team1.batting.find((player) => player.id === 'a03').runs === 4, 'batter-change score transfer was not preserved');

        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        click(ui.doc.querySelector('[data-role="striker"]'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(ui.offered().includes(reserve.name), 'changed substitute batter could not be selected again');
        ui.pick(reserve.name);
        click(ui.doc.querySelector('#scoreSetupForm [type="submit"]'));
        await ui.settle();
        assert(ui.screen().team1.strikerId === reserve.id, 'changed substitute batter could not return to the crease');
        assert(ui.screen().team1.batting.find((player) => player.id === reserve.id).runs === 4, 'returned batter did not retain the moved score');

        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-bowler-col .live-player-line'));
        click(ui.doc.querySelector('[data-choice="change"]'));
        await new Promise((resolve) => setTimeout(resolve, 30));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(!ui.offered().includes(reserve.name), 'current batter was available as a substitute bowler');
        click(ui.doc.getElementById('cardPickerCloseBtn'));

        ui.padData('parent', 'out');
        ui.padData('action', 'regularrunout');
        assert(!ui.doc.querySelector('[data-picker-add-substitute]'), 'run-out input still offers a substitute fielder');
        ui.runoutForm('A1', 1);
        ui.pick('A4');
        await ui.settle();
        const activeBatterAsBowler = await invoke(ctrl.addSubstitute, id, { playerId: reserve.id, side: 'bowling' });
        assert(activeBatterAsBowler.code === 409, 'server allowed the current batter to be added as a bowler');
        assert(!ui.errors.length, 'unexpected page errors: ' + ui.errors.join('; '));
    } finally {
        ui.close();
    }
}

async function temporaryMatchOffersEveryRosterPlayerButHidesActivePlayers() {
    const id = newMatch();
    const match = M(id);
    match.tournamentId = 'TCL1';
    match.isTemporary = true;
    match.team1TeamId = null;
    match.team2TeamId = null;
    for (const key of ['team1', 'team2']) {
        match[key].batting = [];
        match[key].bowling = [];
    }
    db.matches.set(id, JSON.stringify(match));
    const roster = [1, 2, 3].map((number) => ({
        id: AID(number),
        name: `A${number}`,
        image: '',
    })).concat([1, 2, 3].map((number) => ({
        id: BID(number),
        name: `B${number}`,
        image: '',
    })));
    const ui = await boot(id, roster);
    const click = (element) => element.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    try {
        click(ui.doc.querySelector('[data-role="striker"]'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(ui.offered().includes('A1') && ui.offered().includes('B1'), 'temporary match did not offer players across team rosters');
        ui.pick('A1');
        await ui.settle();

        click(ui.doc.querySelector('[data-role="nonStriker"]'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(!ui.offered().includes('A1'), `selected striker remained in the temporary batting substitute list: ${ui.offered().join(',')}`);
        ui.pick('A2');
        await ui.settle();

        click(ui.doc.querySelector('[data-role="bowler"]'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(!ui.offered().includes('A1') && !ui.offered().includes('A2'), 'active batters remained in the temporary bowling substitute list');
        ui.pick('B1');
        await ui.settle();
        click(ui.doc.querySelector('#scoreSetupForm [type="submit"]'));
        await ui.settle();

        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        click(ui.doc.querySelector('[data-role="striker"]'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(!ui.offered().includes('A1'), 'current striker was offered as a substitute');
        assert(!ui.offered().includes('A2'), 'current non-striker was offered as a substitute');
        assert(!ui.offered().includes('B1'), 'current bowler was offered as a substitute');
        assert(ui.offered().includes('A3') && ui.offered().includes('B2'), 'unused roster players were missing from temporary substitutes');
        assert(!ui.errors.length, 'unexpected page errors: ' + ui.errors.join('; '));
    } finally {
        ui.close();
    }
}

async function temporaryMatchCanContinueAfterWicketAndChooseHowToEndInnings() {
    const id = newMatch();
    const match = M(id);
    match.tournamentId = 'TCL1';
    match.isTemporary = true;
    db.matches.set(id, JSON.stringify(match));
    const initialized = await api(id).open(1, 2, 1);
    assert(initialized.code === 200, 'could not initialize temporary innings-end test');

    const liveMatch = M(id);
    liveMatch.team1.batting = liveMatch.team1.batting.filter((player) => ['a01', 'a02'].includes(player.id));
    liveMatch.team1.bowling = liveMatch.team1.bowling.filter((player) => player.id === 'b01');
    liveMatch.team1.wicketLimit = 1;
    liveMatch.team2.batting = [];
    liveMatch.team2.bowling = [];
    db.matches.set(id, JSON.stringify(liveMatch));

    const roster = ['a03', 'a04', 'b02'].map((playerId) => ({
        id: playerId,
        name: playerId === 'a03' ? 'A3' : playerId === 'a04' ? 'A4' : 'B2',
        image: '',
    }));
    const ui = await boot(id, roster);
    const click = (element) => element.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    try {
        ui.padData('parent', 'out');
        ui.padData('dismissal', 'bowled');
        assert(ui.confirms.length === 0, 'temporary all-out wicket prompted to end the innings');
        assert(ui.pickerTitle() === 'New Batsman', 'temporary match did not offer a replacement batter');
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(ui.offered().includes('A3'), 'temporary replacement batter was unavailable');
        ui.pick('A3');
        await ui.settle();
        assert(M(id).currentInnings === 'team1', 'temporary innings auto-ended at its wicket limit');
        assert(M(id).team1.wickets === 1, 'temporary wicket was not recorded');

        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        click(ui.doc.querySelector('#scoreSetupForm .role-pick-btn[data-role="striker"]'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(ui.offered().includes('A1'), 'dismissed temporary-match batter was not returned to the substitute list');
        click(ui.doc.getElementById('cardPickerCloseBtn'));
        click(ui.doc.getElementById('cancelScoreSetup'));

        click(ui.doc.querySelector('#liveScoreSummaryWrapper [data-action="end-innings"]'));
        const allOutChoice = ui.doc.querySelector('[data-end-reason="all_out"]');
        const earlyChoice = ui.doc.querySelector('[data-end-reason="early"]');
        assert(allOutChoice && earlyChoice, 'end-innings dialog did not offer both reasons');
        click(allOutChoice);
        await ui.settle();
        assert(M(id).currentInnings === 'team2', 'declaring all out did not advance to the second innings');
        assert(M(id).team1.wickets === M(id).team1.wicketLimit, 'declaring all out did not fill the wicket limit');

        click(ui.doc.querySelector('#liveScoreSummaryWrapper [data-action="end-innings"]'));
        click(ui.doc.querySelector('[data-end-reason="early"]'));
        await ui.settle();
        assert(M(id).status === 'completed' && M(id).result === 'Match Tied',
            'ending the tied temporary chase did not declare a tie');
        assert(ui.requests.some((request) => request.kind === 'end-innings' && request.body.reason === 'all_out'),
            'all-out choice was not sent to the server');
        assert(ui.requests.some((request) => request.kind === 'end-innings' && request.body.reason === 'early'),
            'early-end choice was not sent to the server');
    } finally {
        ui.close();
    }
}

async function liveScoringLatencyAndOfflineGates() {
    db.players.set(reservePlayer._id, reservePlayer);
    db.players.set(reservePlayer2._id, reservePlayer2);
    const id = newMatch();
    const match = M(id);
    match.tournamentId = 'TCL1';
    db.matches.set(id, JSON.stringify(match));
    const initialized = await api(id).open(1, 2, 1);
    assert(initialized.code === 200, 'could not initialize network behavior test');
    const ui = await boot(id, [reserve, reserve2]);
    const click = (element) => element.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    const waitFor = async (predicate, message) => {
        for (let i = 0; i < 100; i++) {
            if (predicate()) return;
            await sleep(10);
        }
        throw new Error(message);
    };
    try {
        ui.setNetworkDelay(500);
        ui.padData('run', 'four');
        assert(ui.screen().team1.totalRuns === 4, 'ball score was not updated immediately in the browser');
        await waitFor(() => ui.requests.some((request) => request.kind === 'balls'), 'ball request was not sent');
        assert(M(id).team1.totalRuns === 0, 'simulated slow response did not hold the server update');
        await waitFor(() => M(id).team1.totalRuns === 4, 'ball score did not reach server after simulated delay');

        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        click(ui.doc.querySelector('#scoreSetupForm .role-pick-btn[data-role="striker"]'));
        ui.pick('A4');
        ui.doc.getElementById('scoreSetupForm').dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));
        await waitFor(() => ui.requests.some((request) => request.kind === 'setup'), 'batter-change request was not sent');
        assert(ui.screen().team1.strikerId === 'a01', 'batter change appeared saved before server response');
        await waitFor(() => ui.screen().team1.strikerId === 'a04', 'batter change did not complete after simulated delay');

        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        click(ui.doc.querySelector('#scoreSetupForm .role-pick-btn[data-role="striker"]'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        ui.pick(reserve.name);
        await waitFor(() => ui.requests.some((request) => request.kind === 'substitute'), 'substitute request was not sent');
        assert(!ui.screen().team1.batting.some((player) => player.id === reserve.id), 'substitute appeared before server response');
        await waitFor(() => ui.screen().team1.batting.some((player) => player.id === reserve.id), 'substitute was not added after simulated delay');
        click(ui.doc.getElementById('cancelScoreSetup'));

        ui.setNetworkDelay(0);
        ui.setOnline(false);
        const requestCount = ui.requests.length;
        const currentRuns = ui.screen().team1.totalRuns;
        ui.padData('run', 'six');
        assert(ui.screen().team1.totalRuns === currentRuns, 'offline scoring changed the displayed score');
        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        assert(ui.doc.getElementById('scoreSetupOverlay').style.display !== 'flex', 'offline batter-change form opened');
        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-bowler-col .live-player-line'));
        assert(!ui.doc.querySelector('[data-choice]'), 'offline bowler-change prompt opened');

        ui.setOnline(true);
        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        click(ui.doc.querySelector('#scoreSetupForm .role-pick-btn[data-role="striker"]'));
        ui.pick('A5');
        ui.setOnline(false);
        ui.doc.getElementById('scoreSetupForm').dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));
        await sleep(30);
        assert(ui.screen().team1.strikerId === 'a04', 'offline batter change altered the score');
        assert(ui.requests.length === requestCount, 'offline batter save reached the server');
        click(ui.doc.getElementById('cancelScoreSetup'));

        ui.setOnline(true);
        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        click(ui.doc.querySelector('#scoreSetupForm .role-pick-btn[data-role="striker"]'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        const substituteRequestCount = ui.requests.filter((request) => request.kind === 'substitute').length;
        ui.setOnline(false);
        ui.pick(reserve2.name);
        await sleep(30);
        assert(ui.requests.filter((request) => request.kind === 'substitute').length === substituteRequestCount, 'offline substitute request was sent');
        assert(!ui.screen().team1.batting.some((player) => player.id === reserve2.id), 'offline substitute was added');
        assert(ui.requests.length === requestCount, 'an offline action reached the server');
        assert(/internet connection/i.test(ui.doc.querySelector('.score-resync-toast').textContent), 'offline action did not explain why it was blocked');
        click(ui.doc.getElementById('cancelScoreSetup'));

        ui.setOnline(true);
        for (let balls = 2; balls <= 6; balls++) {
            ui.padData('action', 'morerun');
            ui.padData('run', 'dot');
            await waitFor(() => M(id).team1.legalBalls === balls, `delivery ${balls} did not reach server`);
        }
        assert(ui.pickerOpen() && /Next Over/.test(ui.pickerTitle()), 'next-bowler picker did not open at the over boundary');
        const setupRequestCount = ui.requests.filter((request) => request.kind === 'setup').length;
        ui.setOnline(false);
        ui.pick('B2');
        assert(ui.pickerOpen() && /Next Over/.test(ui.pickerTitle()), 'offline next-bowler choice did not keep the prompt available');
        assert(ui.requests.filter((request) => request.kind === 'setup').length === setupRequestCount, 'offline next-bowler choice reached the server');
        ui.setOnline(true);
        ui.pick('B2');
        await waitFor(() => M(id).team1.currentBowlerId === 'b02', 'next-bowler choice did not save after reconnection');

        const scoreBeforeFailure = ui.screen().team1.totalRuns;
        ui.failNextNetworkRequest();
        ui.padData('action', 'morerun');
        ui.padData('run', 'one');
        assert(ui.screen().team1.totalRuns === scoreBeforeFailure + 1, 'scoring was not immediately reflected during a network failure');
        await waitFor(() => /not confirmed/i.test(ui.doc.querySelector('.score-resync-toast').textContent), 'network failure was not surfaced');
        const scoreAfterFailure = ui.screen().team1.totalRuns;
        ui.padData('run', 'four');
        assert(ui.screen().team1.totalRuns === scoreAfterFailure, 'new scoring was accepted after upload failure paused scoring');
        assert(M(id).team1.totalRuns === scoreBeforeFailure, 'failed scoring was unexpectedly accepted by server');
        ui.setOnline(true);
        await waitFor(() => M(id).team1.totalRuns === scoreAfterFailure, 'saved local scoring did not retry after reconnection');
    } finally {
        ui.close();
    }
}

async function substituteResponseKeepsLocalUndoHistory() {
    db.players.set(reservePlayer._id, reservePlayer);
    const id = newMatch();
    const match = M(id);
    match.tournamentId = 'TCL1';
    db.matches.set(id, JSON.stringify(match));
    await api(id).open(1, 2);
    const ui = await boot(id, [reserve]);
    const click = (element) => element.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    try {
        await ui.run('four');
        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        click(ui.doc.querySelector('[data-role="striker"]'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        ui.pick(reserve.name);
        await ui.settle();

        const substituteResponse = ui.responses.filter((response) => response.kind === 'substitute').slice(-1)[0].payload.match;
        assert(!Object.prototype.hasOwnProperty.call(substituteResponse, 'lastBallSnapshots'), 'substitute response includes undo snapshots');
        assert(substituteResponse.lastBallSnapshotCount === 1, 'substitute response lost undo count');
        click(ui.doc.querySelector('[data-role="nonStriker"]'));
        ui.pick('A3');
        click(ui.doc.querySelector('#scoreSetupForm [type="submit"]'));
        await ui.settle();

        assert(ui.screen().team1.strikerId === reserve.id, 'substitute batter was not selected');
        await ui.undo();
        assert(ui.screen().team1.totalRuns === 0, 'undo history was lost after the substitute response');
        assert(ui.screen().team1.batting.some((player) => player.id === reserve.id), 'undo state lost the substitute player row');
    } finally {
        ui.close();
    }
}

async function dismissedBatterCanReenterFromSubstitutePicker() {
    db.players.set(reservePlayer._id, reservePlayer);
    const id = newMatch();
    const match = M(id);
    match.tournamentId = 'TCL1';
    db.matches.set(id, JSON.stringify(match));
    const initialized = await api(id).open(1, 2, 1);
    assert(initialized.code === 200, 'could not initialize dismissed-batter re-entry test');
    const added = await invoke(ctrl.addSubstitute, id, { playerId: reserve.id, side: 'batting' });
    assert(added.code === 200, 'could not add the substitute batter');
    const selected = await api(id).setup({ strikerId: reserve.id });
    assert(selected.code === 200, 'could not select the substitute batter');
    const ui = await boot(id);
    const click = (element) => element.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    try {
        await ui.run('four');
        await ui.bowled('A3');
        assert(ui.screen().team1.batting.find((player) => player.id === reserve.id).status === 'out', 'substitute batter was not dismissed');

        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-bowler-col .live-player-line'));
        click(ui.doc.querySelector('[data-choice="change"]'));
        await new Promise((resolve) => setTimeout(resolve, 30));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(ui.offered().includes(reserve.name), 'dismissed substitute batter was not available as a bowler');
        click(ui.doc.getElementById('cardPickerCloseBtn'));

        ui.padData('parent', 'out');
        ui.padData('action', 'regularrunout');
        assert(!ui.doc.querySelector('[data-picker-add-substitute]'), 'run-out input still offers a substitute fielder');
        click(ui.doc.getElementById('cardPickerCloseBtn'));

        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        click(ui.doc.querySelector('[data-role="striker"]'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(ui.offered().includes(reserve.name), 'dismissed batter was not immediately available for re-entry');
        click(ui.doc.getElementById('cardPickerCloseBtn'));
        click(ui.doc.getElementById('cancelScoreSetup'));

        await ui.bowled('A5');
        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        click(ui.doc.querySelector('[data-role="striker"]'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(ui.offered().includes(reserve.name), 'dismissed batter was not available after the next batter was dismissed');
        ui.pick(reserve.name);
        await ui.settle();
        click(ui.doc.querySelector('#scoreSetupForm [type="submit"]'));
        await ui.settle();

        let returningBatter = ui.screen().team1.batting.find((player) => player.id === reserve.id);
        assert(ui.screen().team1.strikerId === reserve.id, 'dismissed batter could not re-enter as striker');
        assert(returningBatter.status === 'batting', 're-entered batter was not marked as batting');
        assert(returningBatter.runs === 4 && returningBatter.balls === 2, 're-entry did not preserve the batter existing figures');
        assert(returningBatter.outCount === 1 && returningBatter.inningsCount === 2, 're-entry dismissal and innings counts were not retained');

        await ui.run('dot');
        returningBatter = ui.screen().team1.batting.find((player) => player.id === reserve.id);
        assert(returningBatter.runs === 4 && returningBatter.balls === 3, 're-entered batter could not continue batting');

        await ui.bowled('A4');
        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        click(ui.doc.querySelector('[data-role="striker"]'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(ui.offered().includes(reserve.name), 're-dismissed batter was not available for a second re-entry');
        ui.pick(reserve.name);
        await ui.settle();
        click(ui.doc.querySelector('#scoreSetupForm [type="submit"]'));
        await ui.settle();
        returningBatter = ui.screen().team1.batting.find((player) => player.id === reserve.id);
        assert(returningBatter.status === 'batting', 'batter could not return for a second time');
        assert(returningBatter.outCount === 2 && returningBatter.inningsCount === 3, 'second re-entry counts were not retained');
        assert(!ui.errors.length, 'unexpected page errors: ' + ui.errors.join('; '));
    } finally {
        ui.close();
    }
}

async function runOutScoringDoesNotAskForFielder() {
    const id = newMatch();
    const match = M(id);
    match.tournamentId = 'TCL1';
    db.matches.set(id, JSON.stringify(match));
    const initialized = await api(id).open(1, 2, 1);
    assert(initialized.code === 200, 'could not initialize substitute fielder test');
    const ui = await boot(id, [reserve]);
    const click = (element) => element.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    try {
        ui.padData('parent', 'out');
        ui.padData('action', 'regularrunout');
        assert(ui.doc.querySelector('.runout-picker-modal'), 'run-out form did not open');
        assert(!ui.doc.querySelector('[data-picker-add-substitute]'), 'run-out scoring still offers a substitute fielder');
        ui.runoutForm('A1', 1);
        ui.pick('A3');
        await ui.settle();
        assert(!ui.screen().team1.bowling.some((player) => player.id === reserve.id), 'run-out scoring unexpectedly added a fielder');
        assert(ui.doc.getElementById('pendingRunoutCard').hidden, 'run out should not need confirmation');
        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        click(ui.doc.querySelector('[data-role="striker"]'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(ui.offered().includes(reserve.name), 'run-out scoring prevented the reserve from being selected as a batter');
        click(ui.doc.getElementById('cardPickerCloseBtn'));
        click(ui.doc.getElementById('cancelScoreSetup'));

        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-bowler-col .live-player-line'));
        click(ui.doc.querySelector('[data-choice="change"]'));
        await new Promise((resolve) => setTimeout(resolve, 30));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(ui.offered().includes(reserve.name), 'run-out scoring prevented the reserve from being selected as a bowler');
        assert(!ui.errors.length, 'unexpected page errors: ' + ui.errors.join('; '));
    } finally {
        ui.close();
    }
}

async function unavailableSubstitutesAreNotOffered() {
    const ordinaryId = newMatch();
    const ordinaryMatch = M(ordinaryId);
    ordinaryMatch.tournamentId = 'TCL1';
    db.matches.set(ordinaryId, JSON.stringify(ordinaryMatch));
    await api(ordinaryId).open(1, 2, 1);
    const ordinaryUi = await boot(ordinaryId, []);
    const clickOrdinary = (element) => element.dispatchEvent(new ordinaryUi.window.MouseEvent('click', { bubbles: true }));
    try {
        ordinaryUi.padData('parent', 'out');
        ordinaryUi.padData('dismissal', 'catch');
        assert(ordinaryUi.pickerTitle() === 'New Batsman', 'new-batter picker did not open');
        assert(!ordinaryUi.doc.querySelector('[data-picker-add-substitute]'), 'empty substitute list still shows an add-substitute tile');
        ordinaryUi.pick('A3');
    } finally {
        ordinaryUi.close();
    }

    const allOutId = newMatch();
    const allOutMatch = M(allOutId);
    allOutMatch.tournamentId = 'TCL1';
    allOutMatch.team1.wicketLimit = 1;
    db.matches.set(allOutId, JSON.stringify(allOutMatch));
    await api(allOutId).open(1, 2, 1);
    const allOutUi = await boot(allOutId, []);
    try {
        allOutUi.padData('parent', 'out');
        allOutUi.padData('dismissal', 'catch');
        assert(!allOutUi.pickerOpen(), 'all-out wicket prompted for a substitute when none are available');
        await allOutUi.settle();
        assert(allOutUi.screen().team1.wickets === 1, 'final wicket was not recorded');
        assert(allOutUi.screen().currentInnings === 'team2', 'innings did not advance after all-out');
    } finally {
        allOutUi.close();
    }
}

async function allOutCanEndFromSubstituteReplacementPicker() {
    db.players.set(reservePlayer._id, reservePlayer);
    const id = newMatch();
    const match = M(id);
    match.tournamentId = 'TCL1';
    match.team1.wicketLimit = 1;
    db.matches.set(id, JSON.stringify(match));
    await api(id).open(1, 2);
    const ui = await boot(id, [reserve]);
    const click = (element) => element.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    try {
        assert(ui.endInningsVisible(), 'scoreboard end-innings control should always be visible');
        ui.setConfirm(false);
        ui.padData('parent', 'out');
        ui.padData('dismissal', 'catch');
        assert(ui.pickerTitle() === 'Choose Substitute Replacement', 'expected substitute replacement picker');
        assert(ui.doc.querySelector('[data-picker-add-substitute]'), 'substitute picker tile is missing');
        const endButton = ui.doc.querySelector('[data-end-all-out]');
        assert(endButton, 'end-innings action is missing beside the substitute picker tile');
        click(endButton);
        await ui.settle();

        const completedInnings = M(id);
        assert(completedInnings.team1.wickets === 1, 'final wicket was not recorded');
        assert(completedInnings.currentInnings === 'team2', 'match did not advance after the team was all out');
        assert(ui.requests.some((request) => request.kind === 'balls'), 'final wicket was not submitted');
        assert(!ui.requests.some((request) => request.kind === 'end-innings'), 'manual early-end route was used instead of recording the final wicket');
    } finally {
        ui.close();
    }
}

async function changeBowlerPickerOffersTclSubstitutes() {
    db.players.set(reservePlayer._id, reservePlayer);
    const id = newMatch();
    const match = M(id);
    match.tournamentId = 'TCL1';
    db.matches.set(id, JSON.stringify(match));
    const initialized = await api(id).open(1, 2, 1);
    assert(initialized.code === 200, 'could not initialize change-bowler substitute test');
    const ui = await boot(id, [reserve]);
    const click = (element) => element.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    try {
        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-bowler-col .live-player-line'));
        assert(ui.doc.querySelector('[data-picker-add-substitute]'), 'change-bowler picker has no substitute tile');
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        ui.pick(reserve.name);
        await ui.settle();
        assert(ui.screen().team1.currentBowlerId === reserve.id, 'substitute was not selected as the new bowler');
        assert(ui.screen().team1.bowling.some((player) => player.id === reserve.id), 'substitute bowling row was not added');
        assert(!ui.errors.length, 'unexpected page errors: ' + ui.errors.join('; '));
    } finally {
        ui.close();
    }
}

async function unusedSwitchedSubstituteBowlerCanBeReused() {
    const secondReservePlayer = { ...reservePlayer, _id: 'c02', name: 'CPlayer2' };
    const secondReserve = { id: secondReservePlayer._id, name: secondReservePlayer.name, image: secondReservePlayer.image };
    db.players.set(reservePlayer._id, reservePlayer);
    db.players.set(secondReservePlayer._id, secondReservePlayer);
    const id = newMatch();
    const match = M(id);
    match.tournamentId = 'TCL1';
    db.matches.set(id, JSON.stringify(match));
    const initialized = await api(id).open(1, 2, 1);
    assert(initialized.code === 200, 'could not initialize repeat-substitute bowler test');
    const ui = await boot(id, [reserve, secondReserve]);
    const click = (element) => element.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    try {
        const chooseSubstituteBowler = async (name) => {
            click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-bowler-col .live-player-line'));
            click(ui.doc.querySelector('[data-picker-add-substitute]'));
            assert(ui.offered().includes(name), `${name} was missing from the substitute picker`);
            ui.pick(name);
            await ui.settle();
        };

        await chooseSubstituteBowler(reserve.name);
        assert(ui.screen().team1.currentBowlerId === reserve.id, 'first substitute was not selected as bowler');
        await chooseSubstituteBowler(secondReserve.name);
        assert(ui.screen().team1.currentBowlerId === secondReserve.id, 'second substitute was not selected as bowler');

        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-bowler-col .live-player-line'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(ui.offered().includes(reserve.name), 'unused substitute bowler switched out was not available again');
        ui.pick(reserve.name);
        await ui.settle();
        assert(ui.screen().team1.currentBowlerId === reserve.id, 'first substitute could not be selected again');
        assert(ui.screen().team1.legalBalls === 0, 'bowler changes unexpectedly recorded a ball');

        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-batters-col'));
        click(ui.doc.querySelector('[data-role="striker"]'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(!ui.offered().includes(reserve.name), 'current bowler was available as a batting substitute');
        const activeBowlerAsBatter = await invoke(ctrl.addSubstitute, id, { playerId: reserve.id, side: 'batting' });
        assert(activeBowlerAsBatter.code === 409, 'server allowed the current bowler to be added as a batter');
        assert(!ui.errors.length, 'unexpected page errors: ' + ui.errors.join('; '));
    } finally {
        ui.close();
    }
}

async function normalBowlerChangesCanRepeatWithinOver() {
    db.players.set(reservePlayer._id, reservePlayer);
    const id = newMatch();
    const match = M(id);
    match.tournamentId = 'TCL1';
    db.matches.set(id, JSON.stringify(match));
    const initialized = await api(id).open(1, 2, 1);
    assert(initialized.code === 200, 'could not initialize changed-bowler reuse test');
    const ui = await boot(id, [reserve]);
    const click = (element) => element.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    try {
        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-bowler-col .live-player-line'));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        ui.pick(reserve.name);
        await ui.settle();
        await ui.run('dot');

        assert(await ui.changeBowler('change', 'B2') === 'ok', 'could not change away from the substitute bowler');
        assert(await ui.changeBowler('change', 'B3') === 'ok', 'browser blocked a second normal bowler change in the same over');
        assert(M(id).team1.currentBowlerId === BID(3), 'second normal bowler change was not saved');
        click(ui.doc.querySelector('#liveScoreSummaryWrapper .live-bowler-col .live-player-line'));
        click(ui.doc.querySelector('[data-choice="change"]'));
        await new Promise((resolve) => setTimeout(resolve, 30));
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(ui.offered().includes(reserve.name), 'switched-out substitute was not offered again during the same over');
        ui.pick(reserve.name);
        await ui.settle();
        assert(ui.screen().team1.currentBowlerId === reserve.id, 'switched-out substitute could not be reselected');
        assert(M(id).team1.legalBalls === 1, 'bowler changes unexpectedly recorded a ball');
        assert(!ui.errors.length, 'unexpected page errors: ' + ui.errors.join('; '));
    } finally {
        ui.close();
    }
}

async function completedOverBowlersRequireExplicitRepeatSelection() {
    const id = newMatch();
    const match = M(id);
    match.tournamentId = 'TCL1';
    match.team1.bowling.find((player) => player.id === BID(1)).balls = 6;
    db.matches.set(id, JSON.stringify(match));
    const ui = await boot(id);
    const click = (element) => element.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    try {
        for (const [role, player] of [['striker', 'A1'], ['nonStriker', 'A2']]) {
            click(ui.doc.querySelector(`[data-role="${role}"]`));
            ui.pick(player);
        }
        click(ui.doc.querySelector('[data-role="bowler"]'));
        assert(!ui.offered().includes('B1'), 'bowler who completed an over remained in the standard picker');
        assert(ui.doc.querySelector('[data-picker-add-substitute]') === ui.doc.querySelector('#cardPickerGrid .ig-picker-page:last-child').lastElementChild, 'substitute action is not at the end of the bowler picker');
        click(ui.doc.querySelector('[data-picker-add-substitute]'));
        assert(ui.offered().includes('B1'), 'completed-over bowler was not available via substitute picker');
        ui.pick('B1');
        click(ui.doc.querySelector('#scoreSetupForm [type="submit"]'));
        await ui.settle();
        const setupRequest = ui.requests.find((request) => request.kind === 'setup');
        assert(setupRequest && setupRequest.body.repeatBowler === true, 'repeat-bowler selection was not explicitly sent');
        assert(!ui.errors.length, 'unexpected page errors: ' + ui.errors.join('; '));
    } finally {
        ui.close();
    }

    const apiMatch = newMatch();
    const apiMatchState = M(apiMatch);
    apiMatchState.tournamentId = 'TCL1';
    apiMatchState.team1.bowling.find((player) => player.id === BID(1)).balls = 6;
    db.matches.set(apiMatch, JSON.stringify(apiMatchState));
    const rejected = await api(apiMatch).setup({ bowlerId: BID(1) });
    assert(rejected.code === 400, 'server allowed a completed-over bowler without explicit repeat');
    const accepted = await api(apiMatch).setup({ bowlerId: BID(1), repeatBowler: true });
    assert(accepted.code === 200, 'server rejected the explicit repeat-bowler choice');
    const changed = await api(apiMatch).setup({ bowlerId: BID(2) });
    assert(changed.code === 200, 'could not change away from a reused completed-over bowler');
    const repeatedAgain = await api(apiMatch).setup({ bowlerId: BID(1), repeatBowler: true });
    assert(repeatedAgain.code === 200, 'server rejected a second reuse of a completed-over bowler');
}

async function turfPickerHasNoSubstituteAndEndpointRejectsIt() {
    const id = newMatch();
    db.players.set(reservePlayer._id, reservePlayer);
    const ui = await boot(id, [reserve]);
    const click = (element) => element.dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    try {
        click(ui.doc.querySelector('[data-role="striker"]'));
        assert(!ui.doc.querySelector('[data-picker-add-substitute]'), 'Turf batter picker shows the substitute tile');
    } finally {
        ui.close();
    }

    const response = mkRes();
    await ctrl.addSubstitute({ params: { id }, body: { playerId: reserve.id, side: 'batting' } }, response);
    assert(response.code === 404, 'Turf match accepted a substitute player');
    assert(!M(id).team1.batting.some((player) => player.id === reserve.id), 'Turf roster changed after rejected substitute request');
}

async function substituteStatsAreSavedToActualProfiles() {
    const batter = { ...reservePlayer, _id: 'c11', name: 'Substitute Batter', turfStats: { batting: { ...zeroBatting }, bowling: { ...zeroBowling } } };
    const bowler = { ...reservePlayer, _id: 'c12', name: 'Substitute Bowler', turfStats: { batting: { ...zeroBatting }, bowling: { ...zeroBowling } } };
    const secondInningsBatter = { ...reservePlayer, _id: 'c13', name: 'Second Innings Substitute', turfStats: { batting: { ...zeroBatting }, bowling: { ...zeroBowling } } };
    const lateBatter = { ...reservePlayer, _id: 'a01', name: 'Late Batter', turfStats: { batting: { ...zeroBatting }, bowling: { ...zeroBowling } } };
    db.players.set(batter._id, batter);
    db.players.set(bowler._id, bowler);
    db.players.set(secondInningsBatter._id, secondInningsBatter);
    db.players.set(lateBatter._id, lateBatter);

    const id = newMatch(1);
    const match = M(id);
    match.tournamentId = 'TCL1';
    db.matches.set(id, JSON.stringify(match));

    const addBatter = await invoke(ctrl.addSubstitute, id, { playerId: batter._id, side: 'batting' });
    assert(addBatter.code === 200, 'could not add substitute batter');
    const addBowler = await invoke(ctrl.addSubstitute, id, { playerId: bowler._id, side: 'bowling' });
    assert(addBowler.code === 200, 'could not add substitute bowler');
    const duplicate = await invoke(ctrl.addSubstitute, id, { playerId: batter._id, side: 'batting' });
    assert(duplicate.code === 409, 'endpoint allowed the same substitute to be added twice');
    const duplicateBowler = await invoke(ctrl.addSubstitute, id, { playerId: bowler._id, side: 'bowling' });
    assert(duplicateBowler.code === 409, 'endpoint allowed the same substitute bowler to be added twice');
    const storedMatch = M(id);
    storedMatch.tournamentId = null;
    db.matches.set(id, JSON.stringify(storedMatch));
    assert(M(id).team1.batting.some((row) => row.id === batter._id), 'batter was not placed in the batting roster');
    assert(M(id).team2.bowling.some((row) => row.id === batter._id), 'batter was not mirrored in the opposite fielding roster');
    assert(M(id).team1.bowling.some((row) => row.id === bowler._id), 'bowler was not placed in the bowling roster');
    assert(M(id).team2.batting.some((row) => row.id === bowler._id), 'bowler was not mirrored in the opposite batting roster');
    assert(!M(id).team2.batting.some((row) => row.id === batter._id), 'batter was added to the wrong side');
    assert(!M(id).team1.batting.some((row) => row.id === bowler._id), 'bowler was added to the wrong batting side');
    assert(!M(id).team2.bowling.some((row) => row.id === bowler._id), 'bowler was added to the wrong side');

    const setupFirst = await invoke(ctrl.setupInnings, id, {
        innings: 'team1', strikerId: batter._id, nonStrikerId: 'a02', bowlerId: bowler._id,
    });
    assert(setupFirst.code === 200, 'could not select substitutes in the first innings');
    await api(id).ball('four');
    for (let i = 0; i < 5; i++) await api(id).ball('dot');

    assert(M(id).currentInnings === 'team2', 'first innings completion did not advance to the second innings');
    const secondInningsState = M(id);
    secondInningsState.tournamentId = 'TCL1';
    db.matches.set(id, JSON.stringify(secondInningsState));
    const addSecondInningsBatter = await invoke(ctrl.addSubstitute, id, { playerId: secondInningsBatter._id, side: 'batting' });
    assert(addSecondInningsBatter.code === 200, `could not add substitute batter in the second innings: ${addSecondInningsBatter.code} ${JSON.stringify(addSecondInningsBatter.body)}`);
    const withoutTournamentTrigger = M(id);
    withoutTournamentTrigger.tournamentId = null;
    db.matches.set(id, JSON.stringify(withoutTournamentTrigger));
    assert(M(id).team2.batting.some((row) => row.id === secondInningsBatter._id), 'second-innings batter was not added to the current batting side');
    assert(M(id).team1.bowling.some((row) => row.id === secondInningsBatter._id), 'second-innings batter fielding row was not added to the opposite side');
    const setupSecond = await invoke(ctrl.setupInnings, id, {
        innings: 'team2', strikerId: secondInningsBatter._id, nonStrikerId: 'b02', bowlerId: 'a02',
    });
    assert(setupSecond.code === 200, 'could not set up the second innings');
    await api(id, 'team2').ball('six');

    const completed = M(id);
    assert(completed.status === 'completed', 'test match did not complete');
    const batterProfile = db.players.get(batter._id).turfStats.batting;
    assert(batterProfile.runs === 4 && batterProfile.ballsFaced === 6, `substitute batting stats were not saved to the substitute profile: ${JSON.stringify(batterProfile)}`);
    const bowlerProfile = db.players.get(bowler._id).turfStats.bowling;
    assert(bowlerProfile.runsConceded === 4 && bowlerProfile.ballsBowled === 6, `substitute bowling stats were not saved to the substitute profile: ${JSON.stringify(bowlerProfile)}`);
    const secondBatterProfile = db.players.get(secondInningsBatter._id).turfStats.batting;
    assert(secondBatterProfile.runs === 6 && secondBatterProfile.ballsFaced === 1, 'second-innings substitute stats were not saved to the substitute profile');
    assert(db.players.get(lateBatter._id).turfStats.batting.runs === 0, 'late player incorrectly received substitute batting stats');
    assert(!M(id).team1.statsAggregated || completed.team1.statsAggregated, 'first innings stats were not marked aggregated');
}

(async () => {
    await substituteBatterIsAddedToThisMatchOnly();
    await temporaryMatchOffersEveryRosterPlayerButHidesActivePlayers();
    await temporaryMatchCanContinueAfterWicketAndChooseHowToEndInnings();
    await substituteResponseKeepsLocalUndoHistory();
    await dismissedBatterCanReenterFromSubstitutePicker();
    await substituteStatsAreSavedToActualProfiles();
    await runOutScoringDoesNotAskForFielder();
    await liveScoringLatencyAndOfflineGates();
    await unavailableSubstitutesAreNotOffered();
    await allOutCanEndFromSubstituteReplacementPicker();
    await changeBowlerPickerOffersTclSubstitutes();
    await unusedSwitchedSubstituteBowlerCanBeReused();
    await normalBowlerChangesCanRepeatWithinOver();
    await completedOverBowlersRequireExplicitRepeatSelection();
    await turfPickerHasNoSubstituteAndEndpointRejectsIt();
    console.log('PASS  match-only substitute roster and profile selection');
    console.log('PASS  temporary matches offer every team-roster player and hide active players');
    console.log('PASS  temporary matches continue after wickets and offer explicit innings-end reasons');
    console.log('PASS  compact substitute response preserves local undo history');
    console.log('PASS  dismissed batter can re-enter repeatedly from the substitute picker');
    console.log('PASS  substitute batting and bowling stats persist to the actual profiles');
    console.log('PASS  run-out scoring does not ask for a fielder');
    console.log('PASS  live scoring latency and offline input gates');
    console.log('PASS  unavailable substitutes are not offered');
    console.log('PASS  all-out innings can be declared from the substitute picker');
    console.log('PASS  change-bowler picker includes TCL substitutes');
    console.log('PASS  unused switched substitute bowler can be selected repeatedly');
    console.log('PASS  normal bowler changes and reselects can repeat within an over');
    console.log('PASS  one-over bowler picker and explicit repeat selection');
    console.log('PASS  Turf has no substitute option');
})().catch((err) => {
    console.error(err);
    process.exitCode = 1;
});
