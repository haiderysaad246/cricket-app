const { newMatch, api, M, AID, BID } = require("./Fake-server");

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

(async () => {
    const matchId = newMatch(2);
    const scorer = api(matchId);
    await scorer.open(1, 2, 1);
    for (let ball = 0; ball < 5; ball += 1) {
        await scorer.ball("dot");
    }

    await scorer.ball("mankad", { newBatsmanId: AID(3) });
    const match = M(matchId);
    const team = match.team1;
    const bowler = team.bowling.find((row) => row.id === BID(1));
    const dismissed = team.batting.find((row) => row.id === AID(2));
    const event = match.ballEvents[match.ballEvents.length - 1];

    assert(team.legalBalls === 6, "Mankad should use one legal ball");
    assert(team.currentOverBalls.join(",") === "0,0,0,0,0,W", "Mankad should appear as the sixth ball");
    assert(team.wickets === 1 && dismissed.status === "out", "Mankad should dismiss the non-striker");
    assert(dismissed.balls === 0, "The non-striker should not be charged a ball faced");
    assert(bowler.balls === 6 && bowler.wickets === 0, "Mankad should count as a bowler ball, not a bowler wicket");
    assert(bowler.overs === 1 && bowler.maidens === 1, "Mankad should complete the over without adding runs");
    assert(event.legal === true && event.delivery === true && event.ball === 6,
        "Mankad Full Records event should be numbered as a legal ball");
    console.log("PASS Mankad counts as a legal ball without charging the non-striker");
})().catch((error) => {
    console.error("FAIL Mankad ball count:", error.message);
    process.exitCode = 1;
});
