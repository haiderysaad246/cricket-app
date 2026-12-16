(function (root, factory) {
    if (typeof module === "object" && module.exports) {
        module.exports = { applyBall: factory() };
    } else {
        root.BallRules = { applyBall: factory() };
    }
}(typeof self !== "undefined" ? self : this, function () {
    function findRow(list, id) {
        return (list || []).find((row) => String(row.id) === String(id));
    }

    function markPlayerInSubstitution(match, id, inSubstitution) {
        ["team1", "team2"].forEach((key) => {
            ["batting", "bowling"].forEach((role) => {
                const row = findRow(match[key][role], id);
                if (row) row.inSubstitution = inSubstitution;
            });
        });
    }

    function stampBattingOrder(row, team) {
        if (!row || row.battingOrder != null) return;
        const used = (team.batting || []).map((r) => r.battingOrder).filter((n) => n != null);
        row.battingOrder = used.length ? Math.max(...used) + 1 : 1;
    }

    function markDismissed(team, row) {
        if (!row) return;
        row.status = "out";
        row.inSubstitution = true;
        row.reentryEligible = true;
        row.reentryWaitForId = null;
    }

    function bowlerBase(team, row, over) {
        return {
            over,
            bowlerId: String(row.id),
            balls: row.balls || 0,
            runs: row.runs || 0,
            wickets: row.wickets || 0,
            dots: row.dots || 0,
            noBalls: row.noBalls || 0,
            wideRuns: row.wideRuns || 0,
            wicketStreak: row.wicketStreak || 0,
            hatTrick: !!row.hatTrick,
            outIds: (team.batting || []).filter((r) => r.status === "out" || r.status === "retired").map((r) => String(r.id)),
        };
    }

    function inningsComplete(match, innings) {
        const team = match[innings];
        if (!team) return false;
        const wicketCap = match.isSuperOver ? 2 : (team.wicketLimit || (team.batting || []).length - 1);
        return team.legalBalls >= match.overs * 6
            || (!match.isTemporary && team.wickets >= wicketCap)
            || !!team.endedEarly;
    }

    function rotateStrike(team) {
        const striker = team.strikerId;
        team.strikerId = team.nonStrikerId;
        team.nonStrikerId = striker;
    }

    function autoSwitchInnings(match) {
        if (match.currentInnings === match.battingFirst && inningsComplete(match, match.currentInnings)) {
            match.currentInnings = match.currentInnings === "team1" ? "team2" : "team1";
        }
    }

    function maybeDeclareResult(match) {
        if (match.result) return;
        const firstKey = match.battingFirst;
        const secondKey = firstKey === "team1" ? "team2" : "team1";
        if (match.currentInnings !== secondKey) return;
        const first = match[firstKey];
        const second = match[secondKey];
        const target = first.totalRuns + 1;
        const secondWicketCap = match.isSuperOver ? 2 : (second.wicketLimit || second.batting.length - 1);
        const finished = second.totalRuns >= target
            || second.legalBalls >= match.overs * 6
            || (!match.isTemporary && second.wickets >= secondWicketCap)
            || !!second.endedEarly;
        if (!finished) return;
        if (second.totalRuns > first.totalRuns) {
            const wicketsLeft = secondWicketCap - second.wickets;
            match.result = `${second.name} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? "" : "s"}`;
            match.winnerKey = secondKey;
        } else if (first.totalRuns > second.totalRuns) {
            const runs = first.totalRuns - second.totalRuns;
            match.result = `${first.name} won by ${runs} run${runs === 1 ? "" : "s"}`;
            match.winnerKey = firstKey;
        } else {
            match.result = "Match Tied";
            match.winnerKey = null;
        }
        match.status = "completed";
    }

    function applyBall(match, innings, body) {
        const team = match && match[innings];
        if (!team) return { ok: false, error: "invalid_innings" };
        const type = body && body.type;
        if (type === "mankad") {
            const outRow = findRow(team.batting, team.nonStrikerId);
            if (!outRow || outRow.status === "out" || outRow.status === "retired") {
                return { ok: false, error: "invalid_non_striker" };
            }
        }
        // Remember this bowler's figures before his first delivery of the over, so a
        // "wrong bowler" fix can move only what he bowled in this over.
        const overIndex = Math.floor((team.legalBalls || 0) / 6);
        const spellBowler = findRow(team.bowling, team.currentBowlerId);
        if (spellBowler && (!team.overBowlerBase || team.overBowlerBase.over !== overIndex
                || String(team.overBowlerBase.bowlerId) !== String(spellBowler.id))) {
            team.overBowlerBase = bowlerBase(team, spellBowler, overIndex);
        }
        if (!team.overStarted && type !== "retire") {
            team.currentOverBalls = [];
            team.currentOverRuns = 0;
            team.overStarted = true;
        }

        if (type === "retire") {
            const outRow = findRow(team.batting, body.outPlayerId);
            if (!outRow) return { ok: false, error: "invalid_player" };
            outRow.status = "retired";
            outRow.inSubstitution = true;
            outRow.dismissalText = "Retired Out";
            team.wickets += 1;
            if (String(team.strikerId) === String(body.outPlayerId)) team.strikerId = body.newBatsmanId;
            else team.nonStrikerId = body.newBatsmanId;
            const newRow = findRow(team.batting, body.newBatsmanId);
            if (newRow && newRow.status === "yet_to_bat") {
                newRow.status = "batting";
                newRow.inSubstitution = false;
                stampBattingOrder(newRow, team);
            }
            autoSwitchInnings(match);
            maybeDeclareResult(match);
            return { ok: true };
        }

        const striker = findRow(team.batting, team.strikerId);
        const nonStriker = findRow(team.batting, team.nonStrikerId);
        const bowler = findRow(team.bowling, team.currentBowlerId);
        if (!striker || !nonStriker || !bowler) return { ok: false, error: "players_not_set" };
        let legal = false;
        let creditedWicket = false;
        const runValues = { dot: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, one_nr: 1 };
        if (type === "mankad") {
            team.wickets += 1;
            markDismissed(team, nonStriker);
            nonStriker.dismissalText = `Run Out (${bowler.name})`;
            team.nonStrikerId = body.newBatsmanId || null;
            const newRow = body.newBatsmanId ? findRow(team.batting, body.newBatsmanId) : null;
            if (newRow && newRow.status === "yet_to_bat") {
                newRow.status = "batting";
                newRow.inSubstitution = false;
                stampBattingOrder(newRow, team);
            }
            legal = true;
            team.legalBalls += 1;
            bowler.balls += 1;
            team.currentOverBalls.push("W");
        } else if (Object.prototype.hasOwnProperty.call(runValues, type)) {
            const runs = runValues[type];
            legal = true;
            striker.runs += runs;
            striker.balls += 1;
            if (!runs) { striker.dots += 1; bowler.dots += 1; }
            if (type === "four") striker.fours += 1;
            if (type === "six") striker.sixes += 1;
            team.totalRuns += runs;
            team.legalBalls += 1;
            bowler.balls += 1;
            bowler.runs += runs;
            team.currentOverBalls.push(String(runs));
            team.currentOverRuns += runs;
            if (type !== "one_nr" && runs % 2 === 1) rotateStrike(team);
        } else if (type === "runs_extra") {
            const runs = Math.max(0, Number(body.runs || 0));
            legal = true;
            striker.runs += runs;
            striker.balls += 1;
            if (!runs) { striker.dots += 1; bowler.dots += 1; }
            team.totalRuns += runs;
            team.legalBalls += 1;
            bowler.balls += 1;
            bowler.runs += runs;
            team.currentOverBalls.push(String(runs));
            team.currentOverRuns += runs;
            if (runs % 2 === 1) rotateStrike(team);
        } else if (type === "wide") {
            const wideRuns = Math.max(0, Number(body.wideRuns || 0));
            const total = 1 + wideRuns;
            team.totalRuns += total;
            team.extraWides += total;
            bowler.runs += total;
            bowler.wideRuns = (bowler.wideRuns || 0) + total;
            team.currentOverBalls.push(wideRuns ? `wd+${wideRuns}` : "wd");
            team.currentOverRuns += total;
            if (wideRuns % 2 === 1) rotateStrike(team);
        } else if (type === "noball") {
            const nbRuns = Math.max(0, Number(body.noballRuns || 0));
            const boundary = body.noballBoundary === "four" || body.noballBoundary === "six";
            const total = 1 + nbRuns;
            team.totalRuns += total;
            team.extraNoBalls += 1;
            bowler.noBalls = (bowler.noBalls || 0) + 1;
            bowler.runs += total;
            striker.balls += 1;
            team.currentOverBalls.push(nbRuns ? `nb+${nbRuns}` : "nb");
            team.currentOverRuns += total;
            if (nbRuns) {
                striker.runs += nbRuns;
                if (boundary && body.noballBoundary === "four") striker.fours += 1;
                if (boundary && body.noballBoundary === "six") striker.sixes += 1;
            }
            if (!boundary && nbRuns % 2 === 1) rotateStrike(team);
        } else if (type === "out") {
            const outType = body.outType;
            team.wickets += 1;
            if (outType === "runout") {
                const runs = Math.max(0, Number(body.runoutRuns || 0));
                const noBall = !!body.isNoBall;
                const total = noBall ? runs + 1 : runs;
                if (noBall) {
                    team.extraNoBalls += 1;
                    bowler.noBalls = (bowler.noBalls || 0) + 1;
                }
                legal = true;
                team.legalBalls += 1;
                bowler.balls += 1;
                team.totalRuns += total;
                bowler.runs += total;
                striker.runs += runs;
                striker.balls += 1;
                team.currentOverBalls.push(noBall ? (runs ? `nb+${runs}W` : "nb+W") : (runs ? `${runs}W` : "W"));
                team.currentOverRuns += total;
                if (runs % 2 === 1) rotateStrike(team);
                const fielder = body.fielderId ? findRow(team.bowling, body.fielderId) : null;
                const outRow = findRow(team.batting, body.outPlayerId);
                if (outRow) {
                    markDismissed(team, outRow);
                    outRow.dismissalText = fielder ? `Run Out (${fielder.name})` : "Run Out";
                }
                if (String(team.strikerId) === String(body.outPlayerId)) team.strikerId = body.newBatsmanId;
                else team.nonStrikerId = body.newBatsmanId;
            } else {
                const wideStumping = outType === "stumping" && !!body.isWide;
                if (wideStumping) {
                    team.totalRuns += 1; team.extraWides += 1; bowler.runs += 1;
                    bowler.wideRuns = (bowler.wideRuns || 0) + 1;
                    team.currentOverBalls.push("wd+W"); team.currentOverRuns += 1;
                } else {
                    legal = true; striker.balls += 1; team.legalBalls += 1; bowler.balls += 1;
                    team.currentOverBalls.push("W");
                }
                if (outType !== "obstructing") { bowler.wickets += 1; creditedWicket = true; }
                const outPlayerId = body.outPlayerId || team.strikerId;
                const outRow = findRow(team.batting, outPlayerId);
                if (outRow) {
                    markDismissed(team, outRow);
                    if (outType === "catch") {
                        const fielder = body.fielderId ? findRow(team.bowling, body.fielderId) : null;
                        outRow.dismissalText = fielder ? `c ${fielder.name} b ${bowler.name}` : `Caught b ${bowler.name}`;
                    } else if (outType === "bowled") outRow.dismissalText = `Bowled b ${bowler.name}`;
                    else if (outType === "hitwicket") outRow.dismissalText = `Hit Wicket b ${bowler.name}`;
                    else if (outType === "stumping") {
                        const stumper = body.fielderId && String(body.fielderId) !== String(team.currentBowlerId)
                            ? findRow(team.bowling, body.fielderId) : null;
                        outRow.dismissalText = `St. ${stumper ? stumper.name : "Keeper"} b ${bowler.name}${wideStumping ? " (Wide)" : ""}`;
                    } else if (outType === "obstructing") outRow.dismissalText = "Obstructing the Field";
                }
                if (String(team.strikerId) === String(outPlayerId)) team.strikerId = body.newBatsmanId;
                else team.nonStrikerId = body.newBatsmanId;
            }
            const newRow = findRow(team.batting, body.newBatsmanId);
            if (newRow && newRow.status === "yet_to_bat") {
                newRow.status = "batting";
                newRow.inSubstitution = false;
                stampBattingOrder(newRow, team);
            }
        } else {
            return { ok: false, error: "invalid_ball_type" };
        }

        if (legal) {
            if (!team.currentOverBowlerId) team.currentOverBowlerId = bowler.id;
            if (creditedWicket) {
                bowler.wicketStreak = (bowler.wicketStreak || 0) + 1;
                if (bowler.wicketStreak >= 3) bowler.hatTrick = true;
            } else bowler.wicketStreak = 0;
        }
        if (legal && team.legalBalls % 6 === 0) {
            if (team.currentOverRuns === 0 && !team.overSplit) bowler.maidens += 1;
            const overBowler = findRow(team.bowling, team.currentOverBowlerId);
            if (overBowler && !team.overSplit) {
                overBowler.overs = (overBowler.overs || 0) + 1;
                markPlayerInSubstitution(match, overBowler.id, true);
            }
            team.overStarted = false;
            team.overSplit = false;
            team.currentOverBowlerId = null;
            rotateStrike(team);
        }
        autoSwitchInnings(match);
        maybeDeclareResult(match);
        return { ok: true };
    }

    // Moves everything a batter did this innings (runs, balls, dots, 4s, 6s,
    // batting order and crease spot) to another player who has not batted yet.
    // Shared by the server and the browser so both stay identical.
    function transferBatter(team, fromId, toId) {
        const from = findRow(team.batting, fromId);
        const to = findRow(team.batting, toId);
        if (!from || !to || from.status !== "batting") return false;
        if (to.status !== "yet_to_bat" || to.balls > 0 || to.runs > 0) return false;
        ["runs", "balls", "dots", "fours", "sixes"].forEach((key) => {
            to[key] = from[key] || 0;
            from[key] = 0;
        });
        to.status = "batting";
        to.inSubstitution = false;
        to.battingOrder = from.battingOrder;
        from.status = "yet_to_bat";
        from.inSubstitution = true;
        from.battingOrder = null;
        if (String(team.strikerId) === String(fromId)) team.strikerId = toId;
        else if (String(team.nonStrikerId) === String(fromId)) team.nonStrikerId = toId;
        return true;
    }
    applyBall.transferBatter = transferBatter;

    // "Wrong bowler" fix: everything the current bowler bowled in THIS over
    // (runs, wickets, balls, dots, no balls, wide runs, hat-trick streak and the
    // "b <bowler>" text of batters he dismissed) moves to the correct bowler.
    // His earlier overs are untouched. Only works while the over is running.
    function transferBowlerSpell(team, fromId, toId) {
        const base = team.overBowlerBase;
        const from = findRow(team.bowling, fromId);
        const to = findRow(team.bowling, toId);
        if (!team.overStarted || !base || !from || !to) return false;
        if (String(fromId) === String(toId) || String(team.currentBowlerId) !== String(fromId)) return false;
        if (base.over !== Math.floor((team.legalBalls || 0) / 6) || String(base.bowlerId) !== String(fromId)) return false;
        const toBefore = bowlerBase(team, to, base.over);
        const moved = {};
        ["balls", "runs", "wickets", "dots", "noBalls", "wideRuns"].forEach((key) => {
            moved[key] = (from[key] || 0) - (base[key] || 0);
            from[key] = base[key] || 0;
            to[key] = (to[key] || 0) + moved[key];
        });
        if (moved.balls > 0 || moved.wickets > 0) {
            to.wicketStreak = from.wicketStreak || 0;
            to.hatTrick = !!to.hatTrick || to.wicketStreak >= 3;
            from.wicketStreak = base.wicketStreak || 0;
            from.hatTrick = !!base.hatTrick;
        }
        const earlierOut = new Set(base.outIds || []);
        (team.batting || []).forEach((row) => {
            if (row.status === "out" && !earlierOut.has(String(row.id)) && typeof row.dismissalText === "string") {
                row.dismissalText = row.dismissalText.split(` b ${from.name}`).join(` b ${to.name}`);
            }
        });
        if (String(team.currentOverBowlerId) === String(fromId)) team.currentOverBowlerId = toId;
        team.currentBowlerId = toId;
        team.overBowlerBase = { ...toBefore, bowlerId: String(toId) };
        return true;
    }
    applyBall.transferBowlerSpell = transferBowlerSpell;

    return applyBall;
}));
