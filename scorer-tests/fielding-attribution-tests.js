const assert = require('node:assert/strict');
const Match = require('../models/matches');
const tclController = require('../controllers/tcl.controller');

const tournamentId = '64a000000000000000000001';
const matchId = '64a000000000000000000002';
const batterId = '64a000000000000000000003';
const fielderId = '64a000000000000000000004';
const otherEvent = {
    eventId: 'other-event',
    innings: 'team1',
    payload: { type: 'out', outType: 'runout', outPlayerId: batterId, fielderId: fielderId },
};
const catchEvent = {
    eventId: 'catch-event',
    innings: 'team1',
    bowler: 'Bowler',
    sentence: 'Batter hits a shot and caught by the fielder and Bowler got a wicket',
    payload: { type: 'out', outType: 'catch', outPlayerId: batterId, fielderId: null },
};
const afterCatchEvent = {
    eventId: 'after-catch-event',
    innings: 'team1',
    payload: { type: 'four' },
};
const match = {
    _id: matchId,
    tournamentId,
    status: 'live',
    mvpAwarded: false,
    team1: {
        name: 'Lions',
        batting: [{ id: batterId, name: 'Batter', status: 'out', dismissalText: 'Caught b Bowler' }],
        bowling: [
            { id: fielderId, name: 'Fielder' },
            { id: '64a000000000000000000005', name: 'Bowler' },
        ],
    },
    team2: { name: 'Tigers', batting: [], bowling: [] },
    ballEvents: [otherEvent, catchEvent, afterCatchEvent],
    lastBallSnapshots: [
        {
            innings: 'team1',
            ballEventId: 'catch-event',
            team: { batting: [{ id: batterId, status: 'out', dismissalText: 'Caught b Bowler' }] },
        },
        {
            innings: 'team1',
            ballEventId: 'after-catch-event',
            team: { batting: [{ id: batterId, status: 'out', dismissalText: 'Caught b Bowler' }] },
        },
    ],
    modifiedPaths: [],
    markModified(path) { this.modifiedPaths.push(path); },
    async save() { this.saved = true; },
};

function response() {
    return {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
}

async function assignCatchByStableEventId() {
    const originalFindOne = Match.findOne;
    Match.findOne = async () => match;
    try {
        const res = response();
        await tclController.assignFieldingAttribution({
            params: { id: tournamentId },
            body: { matchId, eventIndex: 0, eventId: 'catch-event', fielderId },
        }, res);

        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body, { ok: true });
        assert.equal(catchEvent.payload.fielderId, fielderId);
        assert.equal(catchEvent.sentence, 'Batter hits a shot and caught by Fielder and Bowler got a wicket');
        assert.equal(match.team1.batting[0].dismissalText, 'c Fielder b Bowler');
        assert.equal(match.lastBallSnapshots[0].team.batting[0].dismissalText, 'Caught b Bowler');
        assert.equal(match.lastBallSnapshots[1].team.batting[0].dismissalText, 'c Fielder b Bowler');
        assert(match.modifiedPaths.includes('ballEvents'));
        assert(match.modifiedPaths.includes('team1'));
        assert.equal(match.saved, true);

        const stale = response();
        await tclController.assignFieldingAttribution({
            params: { id: tournamentId },
            body: { matchId, eventIndex: 1, eventId: 'catch-event', fielderId },
        }, stale);
        assert.equal(stale.statusCode, 409);
        assert.equal(stale.body.error, 'fielding_event_changed');
    } finally {
        Match.findOne = originalFindOne;
    }
}

assignCatchByStableEventId().then(() => {
    console.log('PASS  deferred fielding attribution updates the correct event and scorecard');
}).catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
