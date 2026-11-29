require("dotenv").config();
const mongoose = require("mongoose");
const Player = require("./models/player.model");
const Match = require("./models/matches");

const MONGO_URL = process.env.MONGO_URL || "mongodb://127.0.0.1:27017/cricket";

const zeroStatBlock = {
    batting: {
        runs: 0,
        matches: 0,
        innings: 0,
        average: 0,
        strikeRate: 0,
        highest: 0,
        highestBalls: 0,
        ducks: 0,
        timesOut: 0,
        ballsFaced: 0,
        dots: 0,
        fours: 0,
        sixes: 0,
    },
    bowling: {
        wickets: 0,
        innings: 0,
        overs: 0,
        ballsBowled: 0,
        runsConceded: 0,
        dots: 0,
        dotBallPercentage: 0,
        noBalls: 0,
        wideRuns: 0,
        average: 0,
        economyRate: 0,
        strikeRate: 0,
        maidens: 0,
        hatTricks: 0,
    },
};

async function run() {
    await mongoose.connect(MONGO_URL);
    console.log("Connected to MongoDB.");

    const result = await Player.updateMany(
        {},
        {
            $set: {
                turfStats: zeroStatBlock,
                matchMvpCount: 0,
                turfMvpCount: 0,
                statsAppliedMatchIds: [],
                mvpAppliedMatchIds: [],
                tournamentMvpAppliedIds: [],
            },
            $unset: { tclStats: 1 },
        },
        { strict: false }
    );

    await Match.updateMany(
        {},
        {
            $set: {
                "team1.statsAggregated": false,
                "team2.statsAggregated": false,
            },
        }
    );

    console.log(`Reset stats for ${result.modifiedCount} player(s).`);
    await mongoose.disconnect();
}

run().catch((err) => {
    console.error("Failed to reset player stats:", err);
    process.exit(1);
});