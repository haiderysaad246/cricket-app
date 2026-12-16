document.addEventListener('DOMContentLoaded', () => {
    let match = window.MATCH;
    if (!match) return; // not on the score page
    const matchId = match._id;
    let team = match[match.currentInnings];
    const setupPicks = {};
    const substitutionsEnabled = Boolean(match.tournamentId);
    let substitutePlayers = Array.isArray(window.SUBSTITUTE_PLAYERS) ? window.SUBSTITUTE_PLAYERS : [];
    let isSubmitting = false; // guards non-ball actions (undo, setup, end innings)
    let undoSnapshots = JSON.parse(JSON.stringify(match.lastBallSnapshots || []));
    let redoSnapshots = JSON.parse(JSON.stringify(match.redoBallSnapshots || []));
    const MAX_UNDO_REDO_SNAPSHOTS = 6;
    let pendingBatches = [];
    let isRestoring = true;
    let uploadPaused = false;
    let scoreBlocked = false;
    let persistenceWarningShown = false;
    let pendingRunout = null;
    let pendingScoring = null;
    let bowlerPromptOpen = false; // "Select Next Over's Bowler" is waiting for an answer
    let heldBall = null;          // ball tapped while that prompt was open

    // ---- Optimistic scoring queue -----------------------------------
    // Ball taps apply instantly in the browser using the exact same rules
    // as the server (public/js/ballRules.js), and the network request goes
    // out in the background through an ordered chain, so fast taps can
    // never arrive at the server out of order. Undo/setup/end-innings stay
    // as plain round-trips and just wait for this chain to drain first.
    let requestChain = Promise.resolve();
    let unsentBalls = [];
    let ballFlushTimer = null;
    let pendingBalls = 0;
    let pendingHistoryOps = 0; // undo/redo calls still on their way to the server
    let resyncTriggered = false;
    let storageChain = Promise.resolve();
    const activeBatchIds = new Set();
    function isBusy() { return isRestoring || scoreBlocked || isSubmitting || pendingBalls > 0 || pendingHistoryOps > 0; }
    function isActionLocked() { return isRestoring || scoreBlocked || isSubmitting; }
    function needsInternet(label) {
        if (navigator.onLine && !uploadPaused && !scoreBlocked) return false;
        showScoreNotice(`${label} needs an internet connection. Please reconnect and try again.`);
        return true;
    }

    function showScoreNotice(message) {
        let notice = document.querySelector('.score-resync-toast');
        if (!notice) {
            notice = document.createElement('div');
            notice.className = 'score-resync-toast';
            document.body.appendChild(notice);
        }
        notice.textContent = message;
        clearTimeout(notice.dismissTimer);
        notice.dismissTimer = setTimeout(() => notice.remove(), 6000);
    }

    function storageRecord() {
        const savedMatch = JSON.parse(JSON.stringify(match));
        savedMatch.lastBallSnapshots = JSON.parse(JSON.stringify(undoSnapshots));
        savedMatch.redoBallSnapshots = JSON.parse(JSON.stringify(redoSnapshots));
        savedMatch.lastBallSnapshotCount = undoSnapshots.length;
        savedMatch.redoBallSnapshotCount = redoSnapshots.length;
        return {
            matchId: String(matchId),
            match: savedMatch,
            undoSnapshots: JSON.parse(JSON.stringify(undoSnapshots)),
            redoSnapshots: JSON.parse(JSON.stringify(redoSnapshots)),
            pendingBatches: JSON.parse(JSON.stringify(pendingBatches)),
            unsentBalls: JSON.parse(JSON.stringify(unsentBalls)),
            savedAt: Date.now(),
        };
    }

    function persistLocalState() {
        if (!window.ScoreStorage) {
            if (!persistenceWarningShown) {
                persistenceWarningShown = true;
                showScoreNotice('Local score recovery is unavailable in this browser. Keep the page open until the score is confirmed.');
            }
            return storageChain;
        }
        const record = storageRecord();
        storageChain = storageChain
            .then(() => window.ScoreStorage.save(record))
            .catch((err) => {
                console.error('score_local_persistence_failed', err);
                if (!persistenceWarningShown) {
                    persistenceWarningShown = true;
                    showScoreNotice('This device could not save a local recovery copy. Keep this page open until the score is confirmed.');
                }
            });
        return storageChain;
    }

    function flushBallQueue() {
        if (ballFlushTimer) {
            clearTimeout(ballFlushTimer);
            ballFlushTimer = null;
        }
        if (!unsentBalls.length) return;
        const batch = {
            batchId: createActionId(),
            actions: unsentBalls.splice(0, 6),
        };
        pendingBatches.push(batch);
        persistLocalState();
        if (!uploadPaused) enqueueBatchUpload(batch);
        if (unsentBalls.length) flushBallQueue();
    }

    function enqueueBatchUpload(batch) {
        if (uploadPaused || activeBatchIds.has(batch.batchId)) return;
        activeBatchIds.add(batch.batchId);
        requestChain = requestChain
            .then(() => storageChain)
            .then(() => uploadPaused ? undefined : sendBallsInBackground(batch))
            .catch((err) => {
                console.error('score_upload_chain_failed', err);
                uploadPaused = true;
                showScoreNotice('Score is saved on this device but not confirmed by the server. Reconnect to retry.');
            })
            .finally(() => {
                activeBatchIds.delete(batch.batchId);
            });
    }

    function createActionId() {
        if (window.crypto && typeof window.crypto.randomUUID === 'function') {
            return window.crypto.randomUUID();
        }
        const bytes = new Uint8Array(16);
        if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
            window.crypto.getRandomValues(bytes);
            return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
        }
        return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }

    async function restorePendingScore() {
        let recoveredPendingBody = null;
        try {
            if (!window.ScoreStorage) throw new Error('indexeddb_unavailable');
            const saved = await window.ScoreStorage.load(matchId);
            if (saved) {
                const savedBatches = Array.isArray(saved.pendingBatches) ? saved.pendingBatches : [];
                const savedUnsent = Array.isArray(saved.unsentBalls) ? saved.unsentBalls : [];
                if (!saved.match || String(saved.match._id) !== String(matchId)
                    || (saved.undoSnapshots && !Array.isArray(saved.undoSnapshots))
                    || (saved.redoSnapshots && !Array.isArray(saved.redoSnapshots))
                    || (saved.pendingRunout && (!saved.pendingRunout.fielderId
                        || !saved.pendingRunout.outPlayerId
                        || !Number.isInteger(saved.pendingRunout.runoutRuns)))
                    || (saved.pendingScoring && (!saved.pendingScoring.kind
                        || !saved.pendingScoring.body
                        || !['out', 'noball'].includes(saved.pendingScoring.body.type)))
                    || savedBatches.some((batch) => !batch.batchId || !Array.isArray(batch.actions)
                        || batch.actions.some((action) => !action.body || !action.body.clientActionId || !action.predicted))
                    || savedUnsent.some((action) => !action.body || !action.body.clientActionId || !action.predicted)) {
                    throw new Error('indexeddb_score_record_invalid');
                }
                recoveredPendingBody = saved.pendingRunout
                    ? runoutBallBody(saved.pendingRunout)
                    : (saved.pendingScoring ? saved.pendingScoring.body : null);
                if (!savedBatches.length && !savedUnsent.length) {
                    const cacheMatchesServer = saved.match.updatedAt === match.updatedAt
                        && statesMatch(saved.match, match)
                        && JSON.stringify(saved.undoSnapshots || []) === JSON.stringify(undoSnapshots)
                        && JSON.stringify(saved.redoSnapshots || []) === JSON.stringify(redoSnapshots);
                    if (!cacheMatchesServer) {
                        recoveredPendingBody = null;
                        await window.ScoreStorage.save(storageRecord());
                    }
                } else {
                    match = saved.match;
                    undoSnapshots = saved.undoSnapshots || match.lastBallSnapshots || [];
                    redoSnapshots = saved.redoSnapshots || match.redoBallSnapshots || [];
                    match.lastBallSnapshots = undoSnapshots;
                    match.redoBallSnapshots = redoSnapshots;
                    match.lastBallSnapshotCount = undoSnapshots.length;
                    match.redoBallSnapshotCount = redoSnapshots.length;
                    pendingBatches = savedBatches;
                    unsentBalls = savedUnsent;
                    pendingBalls = unsentBalls.length
                        + pendingBatches.reduce((count, batch) => count + (batch.actions || []).length, 0);
                    window.MATCH = match;
                    handleMatchUpdate(match, false, true);
                    showScoreNotice('Restored unconfirmed scoring from this device. Uploading it to the server now.');
                }
            }
        } catch (err) {
            console.error('score_local_restore_failed', err);
            showScoreNotice('Local score recovery could not be read. The server score is shown; review it before continuing.');
        } finally {
            isRestoring = false;
            updateUndoBtn();
        }

        if (recoveredPendingBody) queueBall(recoveredPendingBody);
        pendingBatches.forEach(enqueueBatchUpload);
        if (unsentBalls.length) flushBallQueue();
    }

    window.addEventListener('online', () => {
        if (!pendingBatches.length && !unsentBalls.length) return;
        uploadPaused = false;
        pendingBatches.forEach(enqueueBatchUpload);
        if (unsentBalls.length) flushBallQueue();
    });

    // Only the fields the shared rules can actually predict — excludes
    // statsAggregated (set server-side by aggregatePendingInningsStats,
    // not part of the ball rules) so that alone never causes a mismatch.
    function pickTeamForCompare(t) {
        if (!t) return t;
        const { statsAggregated, ...rest } = t;
        return rest;
    }
    function statesMatch(serverMatch, predictedMatch) {
        const pick = (m) => JSON.stringify({
            team1: pickTeamForCompare(m.team1),
            team2: pickTeamForCompare(m.team2),
            currentInnings: m.currentInnings,
            result: m.result,
            winnerKey: m.winnerKey,
            status: m.status,
        });
        return pick(serverMatch) === pick(predictedMatch);
    }

    // Undo/redo mutations are server-authoritative, so refresh their state
    // when one of those round trips cannot be confirmed.
    function resyncWithWarning(msg) {
        if (resyncTriggered) return;
        resyncTriggered = true;
        try { sessionStorage.setItem('scoreResyncMsg', msg); } catch (e) {}
        window.location.reload();
    }

    function applyOptimistic(body) {
        const predicted = JSON.parse(JSON.stringify(match));
        const predictedTeam = predicted[body.innings];
        if (!predictedTeam.overStarted) {
            predictedTeam.currentOverBalls = [];
            predictedTeam.currentOverRuns = 0;
            predictedTeam.overStarted = true;
        }
        const result = window.BallRules.applyBall(predicted, match.currentInnings, body);
        return result.ok ? predicted : null;
    }

    async function sendBallsInBackground(batch) {
        if (resyncTriggered) return;
        let authoritativeMatch = null;
        let serverRejectedBatch = false;
        try {
            const res = await fetch(`/turfs/live/${matchId}/balls`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ balls: batch.actions.map((action) => action.body) }),
            });
            const data = await res.json();
            if (!res.ok || !data.ok) {
                serverRejectedBatch = true;
                const error = data.error || `request_failed_${res.status}`;
                throw new Error(error);
            }
            const acceptedIds = new Set(data.appliedActionIds || []);
            if (batch.actions.some((action) => !acceptedIds.has(action.body.clientActionId))) {
                serverRejectedBatch = true;
                authoritativeMatch = data.match;
                pendingBatches = [];
                unsentBalls = [];
                pendingBalls = 0;
                uploadPaused = true;
                scoreBlocked = true;
                match = authoritativeMatch;
                undoSnapshots = JSON.parse(JSON.stringify(match.lastBallSnapshots || undoSnapshots));
                redoSnapshots = JSON.parse(JSON.stringify(match.redoBallSnapshots || redoSnapshots));
                showScoreNotice('The server accepted only part of the queued scoring. Please review the saved score before continuing.');
            } else if (!statesMatch(data.match, batch.actions[batch.actions.length - 1].predicted)) {
                serverRejectedBatch = true;
                authoritativeMatch = data.match;
                pendingBatches = [];
                unsentBalls = [];
                pendingBalls = 0;
                uploadPaused = true;
                scoreBlocked = true;
                match = authoritativeMatch;
                showScoreNotice('The server score differed from the local preview. The saved server score has been restored; please review it.');
            } else {
                pendingBatches = pendingBatches.filter((queued) => queued.batchId !== batch.batchId);
                authoritativeMatch = data.match;
            }
            if (serverRejectedBatch) {
                preserveTeamLogos(authoritativeMatch, window.MATCH);
                handleMatchUpdate(authoritativeMatch, authoritativeMatch.status === 'completed', true);
                await persistLocalState();
                return;
            }
        } catch (err) {
            console.error('score_request_failed', err);
            uploadPaused = true;
            if (serverRejectedBatch) {
                showScoreNotice(`The server rejected this score action (${err.message || 'request error'}). It remains in the local journal for review.`);
            } else {
                showScoreNotice('Score is saved on this device but not confirmed by the server. Reconnect to retry.');
            }
            return;
        } finally {
            if (authoritativeMatch && !serverRejectedBatch) {
                pendingBalls = Math.max(0, pendingBalls - batch.actions.length);
            }
            if (!resyncTriggered && pendingBalls === 0 && pendingHistoryOps === 0 && authoritativeMatch && !serverRejectedBatch) {
                preserveTeamLogos(authoritativeMatch, match);
                match = authoritativeMatch;
                window.MATCH = match;
                team = match[match.currentInnings];
                if (redirectToSessionIfDone(match)) return;
                if (match.status === 'live' && isInningsOver(team)) {
                    window.location.href = `/turfs/live/${matchId}`;
                    return;
                }
            }
            if (authoritativeMatch) await persistLocalState();
            updateUndoBtn();
        }
    }

    function commitPendingScoring() {
        if (!pendingRunout && !pendingScoring) return true;
        if (needsInternet('Scoring')) return false;
        const previousInnings = match.currentInnings;
        const body = pendingRunout
            ? runoutBallBody(pendingRunout)
            : pendingScoring.body;
        pendingRunout = null;
        pendingScoring = null;
        renderPendingRunout();
        queueBall(body);
        if (match.status !== 'live' || match.currentInnings !== previousInnings) return false;
        const currentTeam = match[match.currentInnings];
        if (!currentTeam.strikerId || !currentTeam.nonStrikerId || !currentTeam.currentBowlerId) {
            showScoreNotice('Input recorded. Set the players before scoring the next ball.');
            return false;
        }
        return true;
    }

    // Applies a ball instantly and sends it in the background, in order.
    function queueBall(body) {
        if (isRestoring || scoreBlocked) return;
        if (match.status !== 'live') {
            showScoreNotice('The match is finished.');
            return;
        }
        if (needsInternet('Scoring')) return;
        if (!commitPendingScoring()) return;
        if (bowlerPromptOpen) {
            // The pending entry just finished the over: this ball belongs to
            // the next bowler, so apply it only after he is chosen.
            heldBall = body;
            return;
        }
        const fullBody = { innings: match.currentInnings, ...body, clientActionId: createActionId() };
        const beforeTeam = JSON.parse(JSON.stringify(match[match.currentInnings]));
        if (!beforeTeam.overStarted) {
            beforeTeam.currentOverBalls = [];
            beforeTeam.currentOverRuns = 0;
            beforeTeam.overStarted = true;
        }
        const predicted = applyOptimistic(fullBody);
        if (!predicted) {
            alert('Something went wrong: invalid_ball');
            return;
        }
        undoSnapshots.push({
            innings: match.currentInnings,
            currentInnings: match.currentInnings,
            team: beforeTeam,
        });
        if (undoSnapshots.length > MAX_UNDO_REDO_SNAPSHOTS) undoSnapshots.shift();
        redoSnapshots = [];
        predicted.lastBallSnapshotCount = undoSnapshots.length;
        predicted.redoBallSnapshotCount = 0;
        handleMatchUpdate(predicted, false);
        if (body.type === 'out' && body.outType === 'runout') {
            strikePromptDue = true;
            strikePromptRuns = Number(body.runoutRuns) || 0;
        }
        maybeShowStrikePrompt();
        pendingBalls++;
        unsentBalls.push({ body: fullBody, predicted });
        persistLocalState();
        if (unsentBalls.length >= 6) {
            flushBallQueue();
        } else if (!ballFlushTimer) {
            ballFlushTimer = setTimeout(flushBallQueue, 180);
        }
    }

    async function postJson(url, body) {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
            alert('Something went wrong: ' + (data.error || 'unknown error'));
            throw new Error(data.error || 'request_failed');
        }
        return data;
    }

    const resyncMsg = (() => { try { return sessionStorage.getItem('scoreResyncMsg'); } catch (e) { return null; } })();
    if (resyncMsg) {
        try { sessionStorage.removeItem('scoreResyncMsg'); } catch (e) {}
        const toast = document.createElement('div');
        toast.className = 'score-resync-toast';
        toast.textContent = resyncMsg;
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 4000);
    }

    function escapeHtml(str) {
        if (str == null) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    // Preserve populated logo objects if the server returns raw ObjectIds
    function preserveTeamLogos(newMatch, oldMatch) {
        if (!newMatch) return;
        const t1Logo = (newMatch.team1TeamId && typeof newMatch.team1TeamId === 'object' && newMatch.team1TeamId.logo)
            || (oldMatch && oldMatch.team1TeamId && typeof oldMatch.team1TeamId === 'object' && oldMatch.team1TeamId.logo)
            || null;
        const t2Logo = (newMatch.team2TeamId && typeof newMatch.team2TeamId === 'object' && newMatch.team2TeamId.logo)
            || (oldMatch && oldMatch.team2TeamId && typeof oldMatch.team2TeamId === 'object' && oldMatch.team2TeamId.logo)
            || null;
        if (t1Logo) newMatch.team1TeamId = { logo: t1Logo };
        if (t2Logo) newMatch.team2TeamId = { logo: t2Logo };
    }

    function renderLiveScoreSummary(m) {
        const oversDisplayTop = (balls) => Math.floor((balls || 0) / 6) + '.' + ((balls || 0) % 6);
        const leftKey = m.currentInnings;
        const rightKey = leftKey === 'team1' ? 'team2' : 'team1';
        const leftTeam = m[leftKey] || {};
        const rightTeam = m[rightKey] || {};
        const leftTeamLogo = (leftKey === 'team1' ? m.team1TeamId : m.team2TeamId)?.logo || '/images/placeholder-player.svg';
        const rightTeamLogo = (rightKey === 'team1' ? m.team1TeamId : m.team2TeamId)?.logo || '/images/placeholder-player.svg';
        const rightTeamDone = rightKey === m.battingFirst && m.currentInnings !== m.battingFirst;
        const scoreValue = (scoreTeam, inningsKey) => {
            const score = `${scoreTeam.totalRuns || 0}/${scoreTeam.wickets || 0}`;
            const activeLimit = m.status === 'live' && m.currentInnings === inningsKey;
            if (!window.IS_ADMIN || !activeLimit) return `<div class="live-score-value">${score}</div>`;
            const limitLabel = scoreTeam.wicketLimit ? ` (limit ${scoreTeam.wicketLimit})` : '';
            return `<button type="button" class="live-score-value live-score-value-editable" data-wicket-limit="${inningsKey}" title="Click to set or clear this innings' wicket limit">${score}<span class="live-wicket-limit-label">${limitLabel}</span></button>`;
        };

        const liveTeam = m[m.currentInnings] || {};
        const liveStriker = (liveTeam.batting || []).find((p) => String(p.id) === String(liveTeam.strikerId));
        const liveNonStriker = (liveTeam.batting || []).find((p) => String(p.id) === String(liveTeam.nonStrikerId));
        const liveBowler = (liveTeam.bowling || []).find((p) => String(p.id) === String(liveTeam.currentBowlerId));
        const liveExtras = (liveTeam.extraWides || 0) + (liveTeam.extraNoBalls || 0);
        const liveSecondKey = m.battingFirst === 'team1' ? 'team2' : 'team1';
        const liveTarget = m.currentInnings === liveSecondKey ? ((m[m.battingFirst]?.totalRuns || 0) + 1) : null;

        const ballChipClass = (b) => {
            if (b === 'W' || b.endsWith('W')) return 'over-ball-wicket';
            if (b.startsWith('wd') || b.startsWith('nb')) return 'over-ball-extra';
            if (b === '4' || b === '6') return 'over-ball-boundary';
            return 'over-ball-normal';
        };
        let inplayHtml = '';
        if (liveBowler || liveStriker || liveNonStriker) {
            const battingIds = (liveTeam.batting || []).map((p) => String(p.id));
            const activeBatters = [liveStriker, liveNonStriker]
                .filter(Boolean)
                .sort((a, b) => battingIds.indexOf(String(a.id)) - battingIds.indexOf(String(b.id)));

            const battersHtml = activeBatters.map((batter) => {
                const isOnStrike = String(batter.id) === String(liveTeam.strikerId);
                return `
                    <div class="live-player-line">
                        <span class="on-strike-dot${isOnStrike ? ' is-active' : ''}"></span>
                        <span class="live-player-name">${escapeHtml(batter.name)} <i class="fa-solid fa-cricket-bat-ball" style="${isOnStrike ? '' : 'visibility:hidden;'}"></i></span>
                        <span class="live-player-stat">${batter.runs || 0}/${batter.balls || 0}</span>
                    </div>
                `;
            }).join('');

            const bowlerHtml = liveBowler ? `
                <div class="live-player-line">
                    <span class="live-player-name">${escapeHtml(liveBowler.name)}</span>
                    <span class="live-player-stat">${liveBowler.runs || 0}/${liveBowler.wickets || 0}</span>
                </div>
            ` : '';

            const overBallsHtml = (liveTeam.currentOverBalls || []).map((b) => `
                <span class="over-ball-chip ${ballChipClass(b)}">${escapeHtml(b)}</span>
            `).join('');

            const overEmptyHtml = !(liveTeam.currentOverBalls || []).length ? `
                <span class="live-over-empty">Over not started</span>
            ` : '';

            let targetNeededHtml = '';
            if (liveTarget !== null && !m.result) {
                const liveRunsNeeded = Math.max(liveTarget - (liveTeam.totalRuns || 0), 0);
                const liveBallsLeft = Math.max((m.overs * 6) - (liveTeam.legalBalls || 0), 0);
                targetNeededHtml = `<div class="live-needed-row">Need ${liveRunsNeeded} runs in ${liveBallsLeft} balls</div>`;
            }

            inplayHtml = `
                <div class="live-inplay-grid">
                    <div class="live-batters-col">
                        <div class="live-inplay-heading">Batters</div>
                        ${battersHtml}
                    </div>

                    <div class="live-bowler-col">
                        <div class="live-inplay-heading">Bowler</div>
                        ${bowlerHtml}
                        <div class="live-over-balls">
                            ${overBallsHtml}
                            ${overEmptyHtml}
                        </div>
                    </div>
                </div>

                ${targetNeededHtml}
            `;
        }

        const summaryFooterHtml = `
            <div class="live-summary-footer">
                ${m.status === 'live' ? `
                    <div class="live-footer-item">
                        <button type="button" class="live-rotate-strike-btn" data-action="rotate-strike" title="Rotate strike" aria-label="Rotate strike">
                            <i class="fa-solid fa-rotate" aria-hidden="true"></i>
                        </button>
                    </div>
                ` : ''}
                <div class="live-footer-item">
                    <span class="live-footer-label">Extras</span>
                    <span class="live-footer-value">${liveExtras} <span class="scorecard-extras-detail">(W ${liveTeam.extraWides || 0}, NB ${liveTeam.extraNoBalls || 0}) = ${liveExtras}</span></span>
                </div>
                <div class="live-footer-item live-footer-item-right">
                    ${m.status === 'live' ? `
                        <button type="button" class="live-end-innings-btn" data-action="end-innings" title="End innings" aria-label="End innings">
                            <i class="fa-solid fa-flag-checkered" aria-hidden="true"></i>
                        </button>
                    ` : ''}
                </div>
            </div>
        `;

        const resultBannerHtml = m.result ? `
            <div class="live-result-banner">${escapeHtml(m.result)}</div>
        ` : '';

        return `
            <div class="live-score-card">
                ${resultBannerHtml}
                <div class="live-score-row">
                    <div class="live-score-team">
                        <div class="live-team-badge live-team-badge-a">
                            <img src="${escapeHtml(leftTeamLogo)}" alt="${escapeHtml(leftTeam.name || '')}" onerror="this.onerror=null;this.src='/images/placeholder-player.svg';">
                        </div>
                        <div class="live-team-name">${escapeHtml(leftTeam.name || '')}</div>
                    </div>

                    <div class="live-score-mid">
                        ${scoreValue(leftTeam, leftKey)}
                        <div class="live-score-overs">(${oversDisplayTop(leftTeam.legalBalls || 0)} ov)</div>
                        ${window.IS_ADMIN && m.status === 'live' ? '<div class="live-wicket-limit-hint">Tap score to set wicket limit</div>' : ''}
                    </div>

                    <div class="live-score-vs">VS</div>

                    <div class="live-score-mid ${rightTeamDone ? 'live-innings-done' : ''}">
                        ${scoreValue(rightTeam, rightKey)}
                        <div class="live-score-overs">(${oversDisplayTop(rightTeam.legalBalls || 0)} ov)</div>
                    </div>

                    <div class="live-score-team ${rightTeamDone ? 'live-innings-done' : ''}">
                        <div class="live-team-badge live-team-badge-b">
                            <img src="${escapeHtml(rightTeamLogo)}" alt="${escapeHtml(rightTeam.name || '')}" onerror="this.onerror=null;this.src='/images/placeholder-player.svg';">
                        </div>
                        <div class="live-team-name">${escapeHtml(rightTeam.name || '')}</div>
                    </div>
                </div>

                ${inplayHtml}
                ${summaryFooterHtml}
            </div>
        `;
    }

    // Keep the scorer open after completion while its undo history remains.
    function redirectToSessionIfDone(m) {
        if (m && m.status === 'completed') {
            if (m.tournamentId) {
                window.location.href = `/tcl/session/${m.tournamentId}?addMatch=1`;
            } else if (m.turfId) {
                window.location.href = `/turfs/session/${m.turfId}`;
            } else {
                window.location.href = '/turfs';
            }
            return true;
        }
        return false;
    }

    function isInningsOver(t) {
        if (!t) return false;
        const wicketCap = match.isSuperOver ? 2 : (t.wicketLimit || (t.batting ? t.batting.length - 1 : 10));
        return t.legalBalls >= match.overs * 6
            || (!match.isTemporary && t.wickets >= wicketCap)
            || !!t.endedEarly;
    }

    function updateUndoBtn() {
        const isMainLevel = currentLevel() === 'main';
        const undoCount = historyCount(match, 'lastBallSnapshotCount', 'lastBallSnapshots');
        scorePadUndoBtn.style.display = isMainLevel && undoCount > 0 ? '' : 'none';
        scorePadUndoBtn.title = undoCount > 0 ? `Undo last ball (${undoCount} left)` : 'Undo last ball';
        scorePadUndoBtn.disabled = isRestoring || scoreBlocked || uploadPaused || isSubmitting;

        const redoCount = historyCount(match, 'redoBallSnapshotCount', 'redoBallSnapshots');
        scorePadRedoBtn.style.display = isMainLevel && redoCount > 0 ? '' : 'none';
        scorePadRedoBtn.title = redoCount > 0 ? `Redo last ball (${redoCount} available)` : 'Redo last ball';
        scorePadRedoBtn.disabled = isRestoring || scoreBlocked || uploadPaused || isSubmitting;
    }

    function historyCount(matchState, countKey, snapshotsKey) {
        return Number.isInteger(matchState[countKey])
            ? matchState[countKey]
            : (matchState[snapshotsKey] || []).length;
    }

        // ---- Strike check after a run out ----------------------------------
    // Turf rule: if the batters crossed before the run out, the strike does
    // not change. After a run out (or run out on a no ball) is saved and
    // any new-over bowler is chosen, the batters box is spotlighted and the
    // scorer is asked whether the batter shown on strike really is.
    const STRIKE_PROMPT_SECONDS = 15;
    let strikePromptDue = false;
    let strikePromptRuns = 0;
    let strikePromptTimer = null;
    let strikePromptEls = null;

    function maybeShowStrikePrompt() {
        if (!strikePromptDue || bowlerPromptOpen || strikePromptEls) return;
        strikePromptDue = false;
        const current = match[match.currentInnings];
        if (match.status !== 'live' || !current || isInningsOver(current)
            || !current.strikerId || !current.nonStrikerId) return;
        showStrikePrompt(current, strikePromptRuns);
    }

    function showStrikePrompt(current, runs) {
        // No timer answer needed from the scorer when it times out: 0 runs
        // completed keeps the strike (Yes), 1+ runs rotates it (No).
        const autoRotate = runs > 0;
        const col = document.querySelector('.live-batters-col');
        const striker = findRow(current.batting, current.strikerId);
        if (!col || !striker) return;
        col.scrollIntoView({ block: 'nearest' });

        const blocker = document.createElement('div');
        blocker.className = 'strike-prompt-blocker';
        const spot = document.createElement('div');
        spot.className = 'strike-prompt-spot';
        const box = document.createElement('div');
        box.className = 'strike-prompt-box';
        box.setAttribute('role', 'dialog');
        box.innerHTML = `
            <div class="strike-prompt-text"><strong>${escapeHtml(striker.name)}</strong> is on strike?</div>
            <div class="strike-prompt-actions">
                <button type="button" class="strike-prompt-btn is-yes" data-strike-answer="yes">Yes</button>
                <button type="button" class="strike-prompt-btn is-no" data-strike-answer="no">No</button>
            </div>
            <div class="strike-prompt-timer">Auto-selects ${autoRotate ? 'No' : 'Yes'} in <span data-strike-timer>${STRIKE_PROMPT_SECONDS}</span>s</div>
        `;
        document.body.append(blocker, spot, box);
        strikePromptEls = { blocker, spot, box };
        positionStrikePrompt();
        window.addEventListener('resize', positionStrikePrompt);
        window.addEventListener('scroll', positionStrikePrompt, true);
        // Phone back button / back swipe: stay on the page until answered.
        history.pushState({ strikePrompt: true }, '');
        window.addEventListener('popstate', keepStrikePromptOnBack);

        box.addEventListener('click', (event) => {
            const answer = event.target.closest('[data-strike-answer]');
            if (!answer) return;
            answerStrikePrompt(answer.dataset.strikeAnswer === 'no');
        });

        const deadline = Date.now() + STRIKE_PROMPT_SECONDS * 1000;
        const timerEl = box.querySelector('[data-strike-timer]');
        strikePromptTimer = setInterval(() => {
            const secondsLeft = Math.ceil((deadline - Date.now()) / 1000);
            if (secondsLeft <= 0) {
                answerStrikePrompt(autoRotate);
                return;
            }
            timerEl.textContent = secondsLeft;
        }, 250);
    }

    function answerStrikePrompt(rotate) {
        const current = match[match.currentInnings];
        const action = {
            type: 'confirmation',
            answer: rotate ? 'no' : 'yes',
            playerId: current && current.strikerId,
        };
        closeStrikePrompt();
        saveStrikeAction(action);
    }

    function positionStrikePrompt() {
        if (!strikePromptEls) return;
        const col = document.querySelector('.live-batters-col');
        if (!col) return;
        const { spot, box } = strikePromptEls;
        const r = col.getBoundingClientRect();
        const pad = 6;
        spot.style.top = `${r.top - pad}px`;
        spot.style.left = `${r.left - pad}px`;
        spot.style.width = `${r.width + pad * 2}px`;
        spot.style.height = `${r.height + pad * 2}px`;

        const boxWidth = box.offsetWidth || 200;
        let left = r.right + pad + 10;
        let top = r.top;
        if (left + boxWidth > window.innerWidth - 8) {
            // No room on the right (small phones): put it just below instead.
            left = Math.max(8, Math.min(r.left, window.innerWidth - boxWidth - 8));
            top = r.bottom + pad + 10;
        }
        box.style.left = `${left}px`;
        box.style.top = `${top}px`;
    }

    function keepStrikePromptOnBack() {
        if (strikePromptEls) history.pushState({ strikePrompt: true }, '');
    }

    function closeStrikePrompt() {
        clearInterval(strikePromptTimer);
        strikePromptTimer = null;
        if (!strikePromptEls) return;
        window.removeEventListener('popstate', keepStrikePromptOnBack);
        if (history.state && history.state.strikePrompt) history.back();
        Object.values(strikePromptEls).forEach((el) => el.remove());
        strikePromptEls = null;
        window.removeEventListener('resize', positionStrikePrompt);
        window.removeEventListener('scroll', positionStrikePrompt, true);
    }

    function checkOverAndPromptBowler() {
        if (!team || bowlerPromptOpen) return;
        const storageKey = 'bowlerSelected_' + matchId + '_' + match.currentInnings;
        if (team.legalBalls > 0 && team.legalBalls % 6 === 0 && !isInningsOver(team)) {
            const lastPromptedBalls = sessionStorage.getItem(storageKey);
            if (String(team.legalBalls) !== lastPromptedBalls) {
                promptNextBowler();
            }
        } else {
            sessionStorage.removeItem(storageKey);
        }
    }

    function handleMatchUpdate(updatedMatch, allowRedirect = true, suppressBowlerPrompt = false) {
        if (!updatedMatch) return;
        if (allowRedirect && redirectToSessionIfDone(updatedMatch)) return;

        preserveTeamLogos(updatedMatch, match);
        match = updatedMatch;
        window.MATCH = match;
        team = match[match.currentInnings];

        const isSetUp = !!(team && team.strikerId && team.nonStrikerId && team.currentBowlerId);
        if (allowRedirect && match.status === 'live' && isInningsOver(team)) {
            window.location.href = `/turfs/live/${matchId}`;
            return;
        }

        const wrapper = document.getElementById('liveScoreSummaryWrapper');
        if (wrapper) {
            wrapper.innerHTML = renderLiveScoreSummary(match);
        }

        updateUndoBtn();
        updateEditablePlayers();
        abortInput();
        showPadOrSetup(isSetUp);
        if (!suppressBowlerPrompt) checkOverAndPromptBowler();
    }

    function findRow(list, id) {
        return (list || []).find((p) => String(p.id) === String(id));
    }
    function hasBowledAnOver(player) {
        return (Number(player.balls) || 0) >= 6;
    }
    function availableBowlers() {
        return team.bowling.filter((player) => !player.isSubstitute && !player.inSubstitution
            && !player.wrongBowlerOnly && !hasBowledAnOver(player));
    }

    // A batter cannot take another role while at the crease; an active bowler
    // cannot be picked as a batter or as a replacement bowler.
    function isSubstituteBusy(id, role) {
        const sid = String(id);
        if (match.isTemporary && [setupPicks.striker, setupPicks.nonStriker, setupPicks.bowler]
            .some((pickedId) => pickedId && String(pickedId) === sid)) return true;
        const bat = findRow(team.batting, sid);
        if (bat && bat.status === 'batting') return true;
        if ([team.strikerId, team.nonStrikerId].some((x) => x && String(x) === sid)) return true;
        if (role === 'batting' && team.currentBowlerId && String(team.currentBowlerId) === sid) return true;
        if ((role === 'bowling' || role === 'wrongBowler')
            && team.currentBowlerId && String(team.currentBowlerId) === sid) return true;
        if (role === 'bowling') {
            const bowl = findRow(team.bowling, sid);
            return !!bowl && bowl.wrongBowlerOnly;
        }
        return false;
    }

    // Shown under the "Add substitute" tile: idle substitutes and players moved
    // out of an active role. Wrong-bowler-only rows are available only in corrections.
    function substituteChoices(side, role = side) {
        const known = new Map();
        ['team1', 'team2'].forEach((key) => {
            [...(match[key].batting || []), ...(match[key].bowling || [])].forEach((row) => {
                if ((row.isSubstitute || row.inSubstitution) && !known.has(String(row.id))) {
                    known.set(String(row.id), { id: String(row.id), name: row.name, image: row.image });
                }
            });
        });
        const idle = [...known.values()].filter((p) => {
            const bowlingRow = findRow(team.bowling, p.id);
            if (side === 'bowling' && role !== 'wrongBowler' && bowlingRow && bowlingRow.wrongBowlerOnly) return false;
            return !isSubstituteBusy(p.id, role);
        });
        if (side === 'batting') {
            const subs = idle.filter((p) => {
                const row = findRow(team.batting, p.id);
                return !row || row.status === 'yet_to_bat' || row.status === 'out';
            });
            const outBatters = team.batting
                .filter((row) => row.status === 'out' && !row.isSubstitute)
                .map((row) => ({ id: String(row.id), name: row.name, image: row.image }));
            return [...subs, ...outBatters];
        }
        return idle;
    }
    function hasSubstituteBatters() {
        return substitutionsEnabled && substitutePickerChoices('batting').length > 0;
    }
    function substitutePickerChoices(side, role = side, additionalChoices = []) {
        const seen = new Set();
        const availableSubstitutes = substitutionsEnabled
            ? [...substitutePlayers, ...substituteChoices(side, role)]
            : [];
        return [
            ...(match.isTemporary
                ? availableSubstitutes.filter((player) => !isSubstituteBusy(player.id, role))
                : availableSubstitutes),
            ...additionalChoices,
        ].filter((player) => !seen.has(String(player.id)) && seen.add(String(player.id)));
    }
    function usedOverBowlers(includeCurrent = false) {
        return team.bowling.filter((player) =>
            !player.isSubstitute && !player.wrongBowlerOnly && hasBowledAnOver(player)
            && (includeCurrent || String(player.id) !== String(team.currentBowlerId)));
    }

    // Every leaf tap submits immediately — no separate Done step. This is
    // used directly for runs/dot/wide/no-ball (the branches with no
    // further "who/what" questions attached to them). Applies instantly
    // and queues the network call — see queueBall above.
    function submitDirect(body) {
        queueBall(body);
    }

    const scorePadHeader = document.getElementById('scorePadHeader');
    const scorePadBackBar = document.getElementById('scorePadBackBar');
    const scorePadGrid = document.getElementById('scorePadGrid');
    const scorePadUndoBtn = document.getElementById('scorePadUndoBtn');
    const scorePadRedoBtn = document.getElementById('scorePadRedoBtn');
    const scorePadCloseBtn = document.getElementById('scorePadCloseBtn');
    const pendingRunoutCard = document.getElementById('pendingRunoutCard');
    const cardPickerCloseBtn = document.getElementById('cardPickerCloseBtn');

    // ---- Shared single-select card picker (this page's own instance) ----
    const cardPickerOverlay = document.getElementById('cardPickerOverlay');
    const cardPickerGrid = document.getElementById('cardPickerGrid');
    const cardPickerTitle = document.getElementById('cardPickerTitle');
    let cardPickerSelectedId = null;
    let cardPickerSelectedRunoutRuns = null;
    let cardPickerCallback = null;
    let cardPickerOptions = {};
    let cardPickerRepeatBowlerIds = new Set();
    const cardPickerModal = cardPickerOverlay.querySelector('.picker-modal');

    function substitutePickerTile(label = 'Add substitute') {
        return `
            <button type="button" class="picker-add-substitute" data-picker-add-substitute aria-label="Add a substitute player">
                <span class="picker-add-substitute-avatar"><i class="fa-solid fa-plus"></i></span>
                <span class="picker-add-substitute-label">${label}</span>
            </button>
        `;
    }

    function endAllOutPickerTile() {
        return `
            <button type="button" class="picker-end-innings" data-end-all-out aria-label="End innings and declare the team all out">
                <span class="picker-end-innings-avatar"><i class="fa-solid fa-flag-checkered"></i></span>
                <span class="picker-end-innings-label">End innings</span>
            </button>
        `;
    }

    function openCardPicker(players, title, callback, options = {}) {
        cardPickerTitle.textContent = title;
        cardPickerSelectedId = null;
        cardPickerCallback = callback;
        cardPickerOptions = options;
        cardPickerRepeatBowlerIds = new Set((options.repeatBowlerIds || []).map(String));

        cardPickerGrid.onclick = null;
        cardPickerGrid.classList.remove('runout-picker-grid');
        cardPickerModal.classList.remove('runout-picker-modal');
        document.getElementById('confirmCardPicker').innerHTML = '<i class="fa-solid fa-check"></i><span>Select</span>';
        cardPickerGrid.classList.add('ig-picker-grid');
        const hasSubstituteTile = options.substituteSide
            ? substitutePickerChoices(
                options.substituteSide,
                options.substituteRole || options.substituteSide,
                options.substituteOptions || []
            ).length > 0
            : (options.substituteOptions || []).length > 0;
        if (!players.length && !hasSubstituteTile) {
            cardPickerGrid.innerHTML = '<p class="picker-empty-message">No substitute players available.</p>';
            cardPickerOverlay.style.display = 'flex';
            return;
        }
        const pageCount = Math.max(1, Math.ceil(players.length / 10));
        cardPickerGrid.innerHTML = Array.from({ length: pageCount }, (_, pageIndex) => `
            <div class="ig-picker-page">
                ${players.slice(pageIndex * 10, pageIndex * 10 + 10).map((p) => `
                    <div class="ig-picker-item" data-id="${p.id}">
                        <div class="ig-picker-avatar-ring">
                            <img src="${p.image}" alt="${p.name}" onerror="this.onerror=null;this.src='/images/placeholder-player.svg';">
                            <span class="ig-picker-check"><i class="fa-solid fa-check"></i></span>
                        </div>
                        <span class="ig-picker-name">${p.name}</span>
                    </div>
                `).join('')}
                ${pageIndex === pageCount - 1 && hasSubstituteTile
                    ? substitutePickerTile(options.substituteSide && substitutionsEnabled
                        ? undefined
                        : (substitutionsEnabled ? 'Substitutes / used bowlers' : 'Repeat bowler'))
                    : ''}
                ${pageIndex === pageCount - 1 && options.endAllOut ? endAllOutPickerTile() : ''}
            </div>
        `).join('');

        cardPickerGrid.querySelectorAll('.ig-picker-item').forEach((item) => {
            item.addEventListener('click', () => {
                cardPickerGrid.querySelectorAll('.ig-picker-item').forEach((i) => i.classList.remove('ig-picker-selected'));
                item.classList.add('ig-picker-selected');
                cardPickerSelectedId = item.dataset.id;
            });
        });

        cardPickerOverlay.style.display = 'flex';
    }

    function syncSubstituteSnapshots(updatedMatch, side, playerId) {
        const innings = updatedMatch.currentInnings;
        const updatedTeam = updatedMatch[innings];
        const rowsKey = side === 'batting' ? 'batting' : 'bowling';
        const substitute = findRow(updatedTeam[rowsKey], playerId);
        if (!substitute) throw new Error('substitute_row_missing_from_match_response');

        [...undoSnapshots, ...redoSnapshots].forEach((snapshot) => {
            if (!snapshot || snapshot.innings !== innings || !snapshot.team) return;
            const snapshotRows = snapshot.team[rowsKey] || (snapshot.team[rowsKey] = []);
            if (findRow(snapshotRows, playerId)) return;
            snapshotRows.push(JSON.parse(JSON.stringify(substitute)));
            if (side === 'batting' && snapshot.team.wicketLimit) snapshot.team.wicketLimit += 1;
        });
        updatedMatch.lastBallSnapshotCount = undoSnapshots.length;
        updatedMatch.redoBallSnapshotCount = redoSnapshots.length;
    }

    async function openSubstitutePicker() {
        if (!cardPickerOptions.substituteSide && !cardPickerOptions.substituteOptions?.length) return;
        const parentCallback = cardPickerCallback;
        const { substituteSide = 'bowling', substituteOptions = [] } = cardPickerOptions;
        const substituteRole = cardPickerOptions.substituteRole || substituteSide;
        const choices = substitutePickerChoices(substituteSide, substituteRole, substituteOptions);
        const repeatBowlerIds = choices.map((player) => String(player.id));
        const alreadyUsable = (id) => {
            const row = findRow(substituteSide === 'batting' ? team.batting : team.bowling, id);
            return !!row && (substituteSide !== 'batting' || row.status === 'yet_to_bat');
        };
        openCardPicker(choices, 'Substitute Players / Used Bowlers', async (id, selection = {}) => {
            if (alreadyUsable(id)) {
                if (parentCallback) parentCallback(id, selection);
                return;
            }
            if (!substitutionsEnabled) return;
            if (needsInternet('Adding a substitute')) return;
            isSubmitting = true;
            try {
                flushBallQueue();
                await requestChain;
                const data = await postJson(`/turfs/live/${matchId}/substitute`, {
                    playerId: id,
                    side: substituteSide,
                });
                syncSubstituteSnapshots(data.match, substituteSide, id);
                preserveTeamLogos(data.match, match);
                match = data.match;
                window.MATCH = match;
                team = match[match.currentInnings];
                substitutePlayers = substitutePlayers.filter((player) => String(player.id) !== String(id));
                const wrapper = document.getElementById('liveScoreSummaryWrapper');
                if (wrapper) wrapper.innerHTML = renderLiveScoreSummary(match);
                updateUndoBtn();
                updateEditablePlayers();
                await persistLocalState();
                isSubmitting = false;
                if (parentCallback) parentCallback(id, selection);
            } catch (err) {
                window.alert(err.message || 'Could not add substitute player.');
            } finally {
                isSubmitting = false;
            }
        }, { repeatBowlerIds });
    }

    cardPickerGrid.addEventListener('click', (event) => {
        if (event.target.closest('[data-end-all-out]')) {
            if (!cardPickerOptions.endAllOut || !cardPickerCallback || isActionLocked()) return;
            const callback = cardPickerCallback;
            cardPickerCallback = null;
            cardPickerOptions = {};
            cardPickerOverlay.style.display = 'none';
            newBatsmanId = null;
            callback(null);
            return;
        }
        if (event.target.closest('[data-picker-add-substitute]')) openSubstitutePicker();
    });

    // Cancelling a picker just closes the modal and drops back onto
    // whichever score-pad screen was showing underneath it — it does NOT
    // jump all the way back to the main menu, since the picker was opened
    // from a child (or grandchild) node, not from the root.
    document.getElementById('cancelCardPicker').addEventListener('click', () => {
    abortInput();
});

cardPickerCloseBtn.addEventListener('click', () => {
    abortInput();
});

    document.getElementById('confirmCardPicker').addEventListener('click', () => {
        if (cardPickerOptions.runoutForm) {
            if (!cardPickerSelectedId || !Number.isInteger(cardPickerSelectedRunoutRuns)) {
                alert('Select who got run out and how many runs were completed.');
                return;
            }
            const callback = cardPickerCallback;
            const outId = cardPickerSelectedId;
            const runs = cardPickerSelectedRunoutRuns;
            cardPickerOverlay.style.display = 'none';
            cardPickerCallback = null;
            cardPickerOptions = {};
            cardPickerGrid.onclick = null;
            cardPickerGrid.classList.remove('runout-picker-grid');
            cardPickerModal.classList.remove('runout-picker-modal');
            if (callback) callback(outId, runs);
            return;
        }
        if (!cardPickerSelectedId) {
            alert('Please select a player.');
            return;
        }
        cardPickerOverlay.style.display = 'none';
        const cb = cardPickerCallback;
        cardPickerCallback = null;
        if (cb) cb(cardPickerSelectedId, {
            repeatBowler: cardPickerRepeatBowlerIds.has(String(cardPickerSelectedId)),
        });
    });

    const headerLabels = {
        main: 'Score Ball',
        moreRuns: 'How Many Runs?',
        out: 'Out',
        stumped: 'Stumped',
        noball: 'No Ball',
    };

    // ---- Navigation stack ----------------------------------------------
    // 'main' is the root: the six parent nodes (Runs / Out / Wide /
    // No Ball / Run Out / Dot). Tapping a parent pushes its children onto
    // the stack and they take over the whole score-ball box; Back pops
    // exactly one level, returning to the parent screen. Leaves with no
    // children (Wide, Dot, and every terminal option inside a branch)
    // submit immediately instead of pushing anything.
    let navStack = ['main'];

    function currentLevel() {
        return navStack[navStack.length - 1];
    }

    let editingPendingNoBall = false;

    function commitBeforeStaging() {
        if (!pendingRunout && !pendingScoring) return true;
        const kept = { outType, outPlayerId, fielderId, newBatsmanId, runoutRuns, isNoBallRunout, isWideStumping };
        if (!commitPendingScoring()) {
            navStack = ['main'];
            resetOutState();
            renderScorePad();
            return false;
        }
        ({ outType, outPlayerId, fielderId, newBatsmanId, runoutRuns, isNoBallRunout, isWideStumping } = kept);
        return true;
    }

    function pendingNewBatsmanId() {
        const id = pendingRunout ? pendingRunout.newBatsmanId
            : (pendingScoring && pendingScoring.body ? pendingScoring.body.newBatsmanId : null);
        return id ? String(id) : null;
    }

    function pushLevel(level) {
        editingPendingNoBall = false;
        navStack.push(level);
        renderScorePad();
    }

    function popLevel() {
        if (navStack.length > 1) navStack.pop();
        resetOutState();
        renderScorePad();
    }

    let outType = null;
    let outPlayerId = null;
    let fielderId = null;
    let newBatsmanId = null;
    let runoutRuns = 0;
    let isNoBallRunout = false;
    let isWideStumping = false;

    function resetOutState() {
    outType = null;
    outPlayerId = null;
    fielderId = null;
    newBatsmanId = null;
    runoutRuns = 0;
    isNoBallRunout = false;
    isWideStumping = false;
}

// Full cancel: whatever question/step the user is on (a picker overlay
// or a pushed score-pad level), this drops the whole in-progress entry
// and returns to the root pad. Nothing gets submitted.
function abortInput() {
    cardPickerOverlay.style.display = 'none';
    cardPickerCallback = null;
    cardPickerGrid.onclick = null;
    navStack = ['main'];
    resetOutState();
    renderScorePad();
}

    document.getElementById('liveScoreSummaryWrapper').addEventListener('click', async (event) => {
        if (!event.target.closest('[data-action="end-innings"]') || isActionLocked()) return;
        if (needsInternet('Ending the innings')) return;
        const wicketCap = match.isSuperOver ? 2 : (team.wicketLimit || Math.max(0, (team.batting || []).length - 1));
        const allOut = (team.wickets || 0) >= wicketCap;
        let reason = 'early';
        if (match.isTemporary) {
            reason = await askEndInningsReason();
            if (!reason) return;
        } else {
            const prompt = allOut && hasSubstituteBatters()
                ? 'Batting team is all out. OK declares the innings finished and switches innings; Cancel only if a substitute replacement is genuinely needed.'
                : 'Declare this innings finished and switch to the second innings?';
            if (!confirm(prompt)) return;
        }
        try {
            flushBallQueue();
            await requestChain;
            const data = await postJson(`/turfs/live/${matchId}/end-innings`, {
                innings: match.currentInnings,
                reason,
            });
            handleMatchUpdate(data.match);
        } catch (err) {
            console.error('end_innings_failed', err);
        }
    });

    async function saveStrikeAction(strikeAction) {
        if (isActionLocked()) return;
        const isConfirmation = strikeAction.type === 'confirmation';
        if (needsInternet(isConfirmation ? 'Confirming strike' : 'Rotating the strike')) return;
        const current = match[match.currentInnings];
        if (!current.strikerId || !current.nonStrikerId) {
            showScoreNotice('Set both batters before confirming or rotating the strike.');
            return;
        }

        const shouldRotate = strikeAction.type === 'rotation' || strikeAction.answer === 'no';
        const rotateButton = document.querySelector('[data-action="rotate-strike"]');
        if (shouldRotate && rotateButton) {
            rotateButton.classList.add('is-clicked');
            rotateButton.setAttribute('aria-pressed', 'true');
        }
        isSubmitting = true;
        const previousMatch = JSON.parse(JSON.stringify(match));
        try {
            if (shouldRotate) {
                const optimisticMatch = JSON.parse(JSON.stringify(match));
                const optimisticTeam = optimisticMatch[optimisticMatch.currentInnings];
                [optimisticTeam.strikerId, optimisticTeam.nonStrikerId] =
                    [optimisticTeam.nonStrikerId, optimisticTeam.strikerId];
                match = optimisticMatch;
                window.MATCH = match;
                team = match[match.currentInnings];
                document.getElementById('liveScoreSummaryWrapper').innerHTML = renderLiveScoreSummary(match);
            }

            flushBallQueue();
            await requestChain;
            const data = await postJson(`/turfs/live/${matchId}/setup`, {
                innings: match.currentInnings,
                strikerId: shouldRotate ? current.nonStrikerId : current.strikerId,
                nonStrikerId: shouldRotate ? current.strikerId : current.nonStrikerId,
                strikeAction,
            });
            redoSnapshots = [];
            handleMatchUpdate(data.match);
        } catch (err) {
            console.error(isConfirmation ? 'strike_confirmation_failed' : 'rotate_strike_failed', err);
            handleMatchUpdate(previousMatch);
        } finally {
            isSubmitting = false;
            updateUndoBtn();
            if (shouldRotate) {
                window.setTimeout(() => {
                    const activeButton = document.querySelector('[data-action="rotate-strike"]');
                    if (activeButton) {
                        activeButton.classList.remove('is-clicked');
                        activeButton.setAttribute('aria-pressed', 'false');
                    }
                }, 400);
            }
        }
    }

    // Rotate Strike icon: swaps striker and non-striker and records the action.
    document.getElementById('liveScoreSummaryWrapper').addEventListener('click', (event) => {
        if (event.target.closest('[data-action="rotate-strike"]')) {
            saveStrikeAction({ type: 'rotation' });
        }
    });

    function runoutBatterPool() {
        return [team.strikerId, team.nonStrikerId]
            .map((id) => findRow(team.batting, id))
            .filter(Boolean);
    }

    function openRunoutPicker(callback) {
        cardPickerTitle.textContent = 'Run Out';
        cardPickerSelectedId = null;
        cardPickerSelectedRunoutRuns = null;
        cardPickerCallback = callback;
        cardPickerOptions = { runoutForm: true };
        cardPickerGrid.onclick = null;
        cardPickerGrid.classList.remove('ig-picker-grid');
        cardPickerGrid.classList.add('runout-picker-grid');
        cardPickerModal.classList.add('runout-picker-modal');
        document.getElementById('confirmCardPicker').innerHTML = '<i class="fa-solid fa-check"></i><span>Save</span>';
        cardPickerGrid.innerHTML = `
            <h3 class="runout-picker-heading">Who got run out?</h3>
            <div class="runout-picker-players runout-picker-players-batters">
                ${runoutBatterPool().map((player) => `
                    <div class="ig-picker-item" data-runout-form-player data-id="${escapeHtml(player.id)}">
                        <div class="ig-picker-avatar-ring">
                            <img src="${escapeHtml(player.image || '/images/placeholder-player.svg')}" alt="${escapeHtml(player.name)}" onerror="this.onerror=null;this.src='/images/placeholder-player.svg';">
                            <span class="ig-picker-check"><i class="fa-solid fa-check"></i></span>
                        </div>
                        <span class="ig-picker-name">${escapeHtml(player.name)}</span>
                    </div>
                `).join('')}
            </div>
            <div class="runout-picker-divider"></div>
            <h3 class="runout-picker-heading">How many runs did they get?</h3>
            <div class="runout-picker-runs">
                ${[1, 2, 3, 4, 5, 6].map((runs) => `
                    <button type="button" class="runout-picker-run" data-runout-form-runs="${runs}">${runs}</button>
                `).join('')}
            </div>
        `;
        cardPickerGrid.onclick = (event) => {
            const player = event.target.closest('[data-runout-form-player]');
            if (player) {
                cardPickerGrid.querySelectorAll('[data-runout-form-player]').forEach((item) => item.classList.remove('ig-picker-selected'));
                player.classList.add('ig-picker-selected');
                cardPickerSelectedId = player.dataset.id;
                return;
            }
            const runButton = event.target.closest('[data-runout-form-runs]');
            if (runButton) {
                cardPickerGrid.querySelectorAll('[data-runout-form-runs]').forEach((item) => item.classList.remove('runout-picker-run-selected'));
                runButton.classList.add('runout-picker-run-selected');
                cardPickerSelectedRunoutRuns = Number(runButton.dataset.runoutFormRuns);
            }
        };
        cardPickerOverlay.style.display = 'flex';
    }

    function submitRunoutSelection(outId, runs) {
        outPlayerId = outId;
        runoutRuns = runs;
        fielderId = null;
        const stagedRunout = {
            fielderId,
            outPlayerId,
            runoutRuns,
            isNoBall: isNoBallRunout,
            newBatsmanId: null,
        };
        pickNewBatsman(() => {
            stagedRunout.newBatsmanId = newBatsmanId;
            resetOutState();
            navStack = ['main'];
            renderScorePad();
            submitDirect(runoutBallBody(stagedRunout));
        }, true);
    }

    function runoutBallBody(runout) {
        return {
            type: 'out',
            outType: 'runout',
            outPlayerId: runout.outPlayerId,
            fielderId: null,
            newBatsmanId: runout.newBatsmanId || null,
            runoutRuns: runout.runoutRuns,
            isNoBall: runout.isNoBall,
        };
    }

    function noBallBody(option) {
        const runsByOption = { dot: 0, one: 1, two: 2, three: 3, four_run: 4, five: 5, four: 4, six: 6 };
        return {
            type: 'noball',
            noballRuns: runsByOption[option],
            noballBoundary: option === 'four' ? 'four' : (option === 'six' ? 'six' : null),
        };
    }

    function renderPendingRunout() {
        if (currentLevel() !== 'main') {
            pendingRunoutCard.hidden = true;
            pendingRunoutCard.innerHTML = '';
            return;
        }
        if (!pendingRunout) {
            if (pendingScoring) renderPendingScoring();
            else {
                pendingRunoutCard.hidden = true;
                pendingRunoutCard.innerHTML = '';
            }
            return;
        }
        const batter = findRow(team.batting, pendingRunout.outPlayerId);
        if (!batter) {
            pendingRunoutCard.hidden = true;
            pendingRunoutCard.innerHTML = '';
            return;
        }
        const playerButton = `
            <button type="button" class="pending-runout-player" data-edit-runout-players aria-label="Edit run-out batter">
                <img src="${escapeHtml(batter.image || '/images/placeholder-player.svg')}" alt="${escapeHtml(batter.name)}" onerror="this.onerror=null;this.src='/images/placeholder-player.svg';">
                <span class="pending-runout-player-summary">
                    <span>Out: ${escapeHtml(batter.name)}</span>
                </span>
            </button>
        `;
        pendingRunoutCard.innerHTML = `
            <div class="pending-runout-details">
                <strong class="pending-runout-title">Run Out</strong>
                ${playerButton}
                <button type="button" class="pending-runout-runs" data-edit-runout-runs>
                    ${pendingRunout.runoutRuns} run${pendingRunout.runoutRuns === 1 ? '' : 's'}
                </button>
            </div>
            <div class="pending-runout-actions">
                <button type="button" class="pending-runout-confirm" data-confirm-runout aria-label="Confirm run out">
                    <i class="fa-solid fa-check"></i>
                </button>
                <button type="button" class="pending-runout-cancel" data-cancel-runout aria-label="Discard run out">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
        `;
        pendingRunoutCard.hidden = false;
    }

    function noBallLabel(body) {
        if (body.noballBoundary === 'four') return 'No Ball + Four';
        if (body.noballBoundary === 'six') return 'No Ball + Six';
        const runs = Number(body.noballRuns || 0);
        return `No Ball + ${runs} Run${runs === 1 ? '' : 's'}`;
    }

    function renderPendingScoring() {
        if (pendingScoring.kind === 'noball') {
            pendingRunoutCard.innerHTML = `
                <div class="pending-runout-details">
                    <strong class="pending-runout-title">Pending</strong>
                    <button type="button" class="pending-runout-runs" data-edit-pending-noball>
                        ${escapeHtml(noBallLabel(pendingScoring.body))}
                    </button>
                </div>
                <div class="pending-runout-actions">
                    <button type="button" class="pending-runout-confirm" data-confirm-pending aria-label="Confirm no ball">
                        <i class="fa-solid fa-check"></i>
                    </button>
                    <button type="button" class="pending-runout-cancel" data-cancel-pending aria-label="Discard no ball">
                        <i class="fa-solid fa-xmark"></i>
                    </button>
                </div>
            `;
            pendingRunoutCard.hidden = false;
            return;
        }

        const { body } = pendingScoring;
        const isStumpingOut = body.outType === 'stumping';
        const title = body.outType === 'catch' ? 'Caught' : (body.isWide ? 'Stumped + Wide' : 'Stumped');
        // Stumped: tapping the title switches between Stumped / Stumped + Wide.
        const titleHtml = isStumpingOut
            ? `<button type="button" class="pending-runout-runs" data-toggle-wide-stump>${title}</button>`
            : `<strong class="pending-runout-title">${title}</strong>`;
        pendingRunoutCard.innerHTML = `
            <div class="pending-runout-details">
                ${titleHtml}
            </div>
            <div class="pending-runout-actions">
                <button type="button" class="pending-runout-confirm" data-confirm-pending aria-label="Confirm ${title.toLowerCase()}">
                    <i class="fa-solid fa-check"></i>
                </button>
                <button type="button" class="pending-runout-cancel" data-cancel-pending aria-label="Discard ${title.toLowerCase()}">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
        `;
        pendingRunoutCard.hidden = false;
    }

    pendingRunoutCard.addEventListener('click', (event) => {
        const target = event.target.closest('button');
        if (!target) return;

        if (target.hasAttribute('data-toggle-wide-stump')) {
            if (!pendingScoring || pendingScoring.kind !== 'dismissal'
                || pendingScoring.body.outType !== 'stumping') return;
            const body = pendingScoring.body;
            body.isWide = !body.isWide;
            // A wide stumping is not a legal ball, so whether a new batsman
            // is needed (last ball of the innings) can change when toggling.
            if (!newBatsmanRequired(!body.isWide)) {
                body.newBatsmanId = null;
            } else if (!body.newBatsmanId) {
                pickNewBatsman(() => {
                    if (!pendingScoring) return;
                    pendingScoring.body.newBatsmanId = newBatsmanId;
                    newBatsmanId = null;
                    renderPendingRunout();
                    persistLocalState();
                }, !body.isWide);
            }
            renderPendingRunout();
            persistLocalState();
            return;
        }

        if (target.hasAttribute('data-edit-pending-noball')) {
            navStack = ['main', 'noball'];
            editingPendingNoBall = true;
            renderScorePad();
            return;
        }

        if (target.hasAttribute('data-cancel-pending')) {
            pendingScoring = null;
            renderPendingRunout();
            persistLocalState();
            return;
        }

        if (target.hasAttribute('data-confirm-pending')) {
            if (!pendingScoring || isRestoring || scoreBlocked || isSubmitting || match.status !== 'live') return;
            if (needsInternet('Scoring')) return;
            const body = pendingScoring.body;
            pendingScoring = null;
            renderPendingRunout();
            queueBall(body);
            return;
        }

        if (target.hasAttribute('data-edit-runout-players')) {
            openRunoutPicker((outId, runs) => {
                if (!pendingRunout) return;
                pendingRunout.outPlayerId = outId;
                pendingRunout.fielderId = null;
                pendingRunout.runoutRuns = runs;
                renderPendingRunout();
                persistLocalState();
            });
            return;
        }

        if (target.hasAttribute('data-edit-runout-runs')) {
            openRunoutPicker((outId, runs) => {
                if (!pendingRunout) return;
                pendingRunout.outPlayerId = outId;
                pendingRunout.fielderId = null;
                pendingRunout.runoutRuns = runs;
                renderPendingRunout();
                persistLocalState();
            });
            return;
        }

        if (target.hasAttribute('data-cancel-runout')) {
            pendingRunout = null;
            resetOutState();
            navStack = ['main'];
            renderScorePad();
            persistLocalState();
            return;
        }

        if (target.hasAttribute('data-confirm-runout')) {
            const confirmedRunout = pendingRunout;
            if (!confirmedRunout) return;
            if (isRestoring || scoreBlocked || isSubmitting || match.status !== 'live') return;
            if (needsInternet('Scoring')) return;
            pendingRunout = null;
            resetOutState();
            navStack = ['main'];
            renderScorePad();
            queueBall(runoutBallBody(confirmedRunout));
        }
    });

    // Either no one's left in the squad (all out), or this wicket is
    // itself the last legal ball of the overs — either way the
    // innings is over and there's no new batsman to pick.
    function newBatsmanRequired(isLegalBall) {
        const reserved = pendingNewBatsmanId();
        const eligible = team.batting.filter((p) => p.status === 'yet_to_bat' && !p.isSubstitute
            && !p.inSubstitution && String(p.id) !== reserved);
        const inningsEndingBall = isLegalBall && (team.legalBalls + 1) >= (match.overs * 6);
        const wicketCap = match.isSuperOver ? 2 : (team.wicketLimit || Math.max(0, team.batting.length - 1));
        const wicketWouldAllOut = (team.wickets || 0) + 1 >= wicketCap;
        return (eligible.length > 0 || hasSubstituteBatters())
            && !inningsEndingBall
            && (match.isTemporary || !wicketWouldAllOut);
    }

    function pickNewBatsman(callback, isLegalBall) {
        const wicketCap = match.isSuperOver ? 2 : (team.wicketLimit || Math.max(0, team.batting.length - 1));
        const wicketWouldAllOut = (team.wickets || 0) + 1 >= wicketCap;
        if (!match.isTemporary && wicketWouldAllOut && hasSubstituteBatters() && !window.confirm(
            'Batting team will be all out. OK finishes the innings and switches; Cancel to choose a genuine substitute replacement.'
        )) {
            openCardPicker([], 'Choose Substitute Replacement', (id) => {
                newBatsmanId = id;
                if (callback) callback();
            }, { substituteSide: 'batting', endAllOut: true });
            return;
        }
        if (!newBatsmanRequired(isLegalBall)) {
            newBatsmanId = null;
            if (callback) callback();
            return;
        }
        const reserved = pendingNewBatsmanId();
        const eligible = team.batting.filter((p) => p.status === 'yet_to_bat' && !p.isSubstitute
            && !p.inSubstitution && String(p.id) !== reserved);
        openCardPicker(eligible, 'New Batsman', (id) => {
            newBatsmanId = id;
            if (callback) callback();
        }, { substituteSide: 'batting' });
    }

    // Run Out flow — shared by regular and no-ball run-outs.
    function startRunoutFlow(isNoBall) {
        resetOutState();
        outType = 'runout';
        isNoBallRunout = isNoBall;
        openRunoutPicker(submitRunoutSelection);
    }

    function startMankadFlow() {
        resetOutState();
        const eligible = team.batting.filter((p) => p.status === 'yet_to_bat' && !p.isSubstitute && !p.inSubstitution);
        if (!eligible.length && !hasSubstituteBatters()) {
            queueBall({ type: 'mankad', newBatsmanId: null });
            return;
        }
        openCardPicker(eligible, 'New Batter After Mankad', (id) => {
            queueBall({ type: 'mankad', newBatsmanId: id });
        }, { substituteSide: 'batting' });
    }

    // Handles every dismissal that needs more than one piece of info
    // (catch/bowled/hitwicket/stumping/retired/obstructing/runout).
    // Runs/dot/wide/no-ball never reach this — they submit via submitDirect.
    // Applies instantly and queues the network call — see queueBall above.
    function submitBall() {
        let body;
        if (outType === 'runout') {
            body = {
                type: 'out',
                outType: 'runout',
                outPlayerId,
                fielderId,
                newBatsmanId,
                runoutRuns,
                isNoBall: isNoBallRunout,
            };
        } else if (outType === 'retired') {
            body = { type: 'retire', outPlayerId, newBatsmanId };
        } else if (outType === 'catch') {
            body = { type: 'out', outType: 'catch', outPlayerId, fielderId, newBatsmanId };
        } else if (outType === 'obstructing') {
            body = { type: 'out', outType: 'obstructing', outPlayerId, newBatsmanId };
        } else {
            // bowled / hitwicket / stumping (stumping can optionally be
            // off a wide — penalty run, ball doesn't count as legal)
            body = {
                type: 'out',
                outType,
                outPlayerId: outType === 'stumping' ? team.strikerId : undefined,
                newBatsmanId,
                fielderId: outType === 'stumping' ? fielderId : undefined,
                isWide: outType === 'stumping' ? isWideStumping : undefined,
            };
        }
        queueBall(body);
    }

    function renderScorePad() {
        const level = currentLevel();
        scorePadHeader.textContent = headerLabels[level] || 'Score Ball';
        scorePadBackBar.style.display = level === 'main' ? 'none' : 'flex';
        scorePadCloseBtn.style.display = 'none';
        updateUndoBtn();
        renderPendingRunout();
        scorePadGrid.classList.toggle('score-pad-grid-main', level === 'main');
        scorePadGrid.classList.toggle('score-pad-grid-numbers', level === 'moreRuns');
        scorePadGrid.classList.toggle('score-pad-grid-nb', level === 'noball');
        

        if (level === 'main') {
            // ---- Root: runs are direct leaves now (classic pad layout).
            // Only Out / No Ball push a child level; Wide submits
            // immediately; Run Out opens its picker chain straight away;
            // "5, 7+" opens a small follow-up asking the exact run count
            // for anything above the standard buttons. ----
            scorePadGrid.innerHTML = `
                <button type="button" class="score-pad-btn" data-action="morerun">1,2,3 (Running)</button>
                <button type="button" class="score-pad-btn score-pad-btn-parent" data-parent="wide">
                    <i class="fa-solid fa-arrows-left-right"></i>
                    <span>Wide</span>
                </button>
                <button type="button" class="score-pad-btn" data-run="four">4 (Four)</button>
                <button type="button" class="score-pad-btn" data-run="six">6 (Six)</button>
                <button type="button" class="score-pad-btn" data-run="one_nr">1 (No Rotation)</button>
                <button type="button" class="score-pad-btn score-pad-btn-parent" data-parent="out">
                    <i class="fa-solid fa-xmark"></i>
                    <span>Out</span>
                </button>
                <button type="button" class="score-pad-btn score-pad-btn-parent score-pad-btn-span2" data-parent="noball">
                    <i class="fa-solid fa-shoe-prints"></i>
                    <span>No Ball</span>
                </button>
            `;
        } else if (level === 'moreRuns') {
            const runTypes = ['dot', 'one', 'two', 'three'];
            scorePadGrid.innerHTML = [0, 1, 2, 3, 4, 5].map((n) => (n < 4
                ? `<button type="button" class="score-pad-btn" data-run="${runTypes[n]}">${n}</button>`
                : `<button type="button" class="score-pad-btn" data-morerun="${n}">${n}</button>`
            )).join('');
        } else if (level === 'out') {
            scorePadGrid.innerHTML = `
                <button type="button" class="score-pad-btn" data-dismissal="bowled">Bowled</button>
                <button type="button" class="score-pad-btn" data-dismissal="catch">Caught</button>
                <button type="button" class="score-pad-btn" data-action="stumpedmore">Stumped</button>
                <button type="button" class="score-pad-btn" data-action="regularrunout">Run Out</button>
                <button type="button" class="score-pad-btn" data-dismissal="retired">Retired Out</button>
                <button type="button" class="score-pad-btn" data-dismissal="obstructing">Obstructing the Field</button>
                <button type="button" class="score-pad-btn" data-dismissal="hitwicket">Hit Wicket</button>
                <button type="button" class="score-pad-btn" data-action="mankad">Mankad</button>
            `;
        } else if (level === 'stumped') {
            scorePadGrid.innerHTML = `
                <button type="button" class="score-pad-btn" data-dismissal="stumping">Stumped</button>
                <button type="button" class="score-pad-btn" data-dismissal="stumping" data-wide-stump="1">Stumped + Wide</button>
            `;
        } else if (level === 'noball') {
            scorePadGrid.innerHTML = `
                <button type="button" class="score-pad-btn" data-nb="dot">No Ball +0</button>
                <button type="button" class="score-pad-btn" data-nb="one">No Ball +1</button>
                <button type="button" class="score-pad-btn" data-nb="four">No Ball + Four</button>
                <button type="button" class="score-pad-btn" data-nb="two">No Ball +2</button>
                <button type="button" class="score-pad-btn" data-nb="six">No Ball + Six</button>
                <button type="button" class="score-pad-btn" data-nb="three">No Ball +3</button>
                <button type="button" class="score-pad-btn" data-action="nbrunout">No Ball + Run Out</button>
                <button type="button" class="score-pad-btn" data-nb="four_run">No Ball +4</button>
                <button type="button" class="score-pad-btn" data-nb="five">No Ball +5</button>
            `;
        } else if (level === 'runout') {
            scorePadGrid.innerHTML = `
                <button type="button" class="score-pad-btn" data-action="regularrunout">Run Out</button>
                <button type="button" class="score-pad-btn" data-action="mankad">Mankad (Non-Striker)</button>
            `;
        }

        scorePadGrid.querySelectorAll('.score-pad-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (isSubmitting) return;
                btn.classList.add('score-pad-btn-pressed');
                setTimeout(() => btn.classList.remove('score-pad-btn-pressed'), 320);

                if (editingPendingNoBall && pendingScoring && pendingScoring.kind === 'noball'
                    && currentLevel() === 'noball' && btn.dataset.nb) {
                    editingPendingNoBall = false;
                    pendingScoring.body = noBallBody(btn.dataset.nb);
                    navStack = ['main'];
                    renderScorePad();
                    persistLocalState();
                    return;
                }

                // ---- root: parent nodes ----
                // ---- root: parent nodes (Out / No Ball push a level,
                // Wide submits immediately, Run Out opens its picker
                // chain straight away) ----
                if (btn.dataset.parent) {
                    const parent = btn.dataset.parent;
                    if (parent === 'wide') {
                        submitDirect({ type: 'wide' });
                    } else if (parent === 'runout') {
                        pushLevel('runout');
                    } else {
                        // out / noball — have children
                        pushLevel(parent);
                    }
                    return;
                }

                // ---- runs: direct leaves on the root grid, submit straight away ----
                if (btn.dataset.run) {
                    submitDirect({ type: btn.dataset.run });
                    return;
                }

                // ---- "5, 7+" opens the exact-runs follow-up ----
                if (btn.dataset.action === 'morerun') {
                    pushLevel('moreRuns');
                    return;
                }

                // ---- exact-runs follow-up: submits straight away ----
                if (btn.dataset.morerun !== undefined) {
                    submitDirect({ type: 'runs_extra', runs: Number(btn.dataset.morerun) });
                    return;
                }

                // ---- out: dismissals that need extra info chain pickers,
                // the rest go straight to "who's the new batsman" ----
                if (btn.dataset.dismissal) {
                    resetOutState();
                    outType = btn.dataset.dismissal;
                    isWideStumping = outType === 'stumping' && btn.dataset.wideStump === '1';
                    if (outType === 'catch') {
                        pickNewBatsman(() => {
                            outPlayerId = team.strikerId;
                            submitBall();
                        }, true);
                    } else if (outType === 'stumping') {
                        pickNewBatsman(() => {
                            outPlayerId = team.strikerId;
                            submitBall();
                        }, !isWideStumping);
                    } else if (outType === 'retired') {
                        // Retire never consumes a ball, so it can only end
                        // the innings via all-out, never via overs.
                        pickNewBatsman(() => {
                            if (!commitBeforeStaging()) return;
                            outPlayerId = team.strikerId;
                            submitBall();
                        }, false);
                    } else if (outType === 'obstructing') {
                        // Always the striker — no picker needed for who.
                        pickNewBatsman(() => {
                            if (!commitBeforeStaging()) return;
                            outPlayerId = team.strikerId;
                            submitBall();
                        }, true);
                    } else {
                        // bowled / stumping / hitwicket — always the
                        // striker. A wide-stumping isn't a legal ball.
                        pickNewBatsman(() => submitBall(), !isWideStumping);
                    }
                    return;
                }

                if (btn.dataset.action === 'stumpedmore') {
                    pushLevel('stumped');
                    return;
                }

                if (btn.dataset.action === 'regularrunout') {
                    startRunoutFlow(false);
                    return;
                }
                if (btn.dataset.action === 'mankad') {
                    startMankadFlow();
                    return;
                }

                // ---- no-ball options submit as soon as selected ----
                if (btn.dataset.nb) {
                    navStack = ['main'];
                    renderScorePad();
                    submitDirect(noBallBody(btn.dataset.nb));
                    return;
                }

                if (btn.dataset.action === 'nbrunout') {
                    startRunoutFlow(true);
                    return;
                }

            });
        });
    }

    // Back: pops exactly one level, returning to the parent node's UI
    // without saving anything, and drops any in-progress dismissal state.
    scorePadBackBar.addEventListener('click', () => {
        if (currentLevel() === 'main') return;
        popLevel();
    });

    // Close (✕): full cancel from wherever the user is — drops the whole
// in-progress question chain, not just one level, and nothing is sent
// to the server.
scorePadCloseBtn.addEventListener('click', () => {
    abortInput();
});

    function previewUndo() {
        const snap = undoSnapshots.pop();
        if (!snap) return null;
        const preview = JSON.parse(JSON.stringify(match));
        const teamAfterBall = JSON.parse(JSON.stringify(preview[snap.innings]));
        let ballEventIndex = -1;
        for (let index = (preview.ballEvents || []).length - 1; index >= 0; index--) {
            const event = preview.ballEvents[index];
            if (event.innings === snap.innings && event.payload) {
                ballEventIndex = index;
                break;
            }
        }
        const ballEvent = ballEventIndex >= 0 ? preview.ballEvents[ballEventIndex] : null;
        redoSnapshots.push({
            innings: snap.innings,
            currentInnings: preview.currentInnings,
            team: teamAfterBall,
            ballEvent,
            ballEventIndex,
        });
        if (redoSnapshots.length > MAX_UNDO_REDO_SNAPSHOTS) redoSnapshots.shift();
        preview[snap.innings] = snap.team;
        if (ballEventIndex >= 0) preview.ballEvents.splice(ballEventIndex, 1);
        preview.currentInnings = snap.currentInnings;
        preview.lastBallSnapshotCount = undoSnapshots.length;
        preview.redoBallSnapshotCount = redoSnapshots.length;
        return preview;
    }

    function previewRedo() {
        const snap = redoSnapshots.pop();
        if (!snap) return null;
        const preview = JSON.parse(JSON.stringify(match));
        undoSnapshots.push({
            innings: snap.innings,
            currentInnings: preview.currentInnings,
            team: JSON.parse(JSON.stringify(preview[snap.innings])),
        });
        if (undoSnapshots.length > MAX_UNDO_REDO_SNAPSHOTS) undoSnapshots.shift();
        preview[snap.innings] = snap.team;
        if (snap.ballEvent) {
            const eventIndex = Math.max(0, Math.min(snap.ballEventIndex, (preview.ballEvents || []).length));
            if (!preview.ballEvents) preview.ballEvents = [];
            preview.ballEvents.splice(eventIndex, 0, snap.ballEvent);
        }
        preview.currentInnings = snap.currentInnings;
        preview.lastBallSnapshotCount = undoSnapshots.length;
        preview.redoBallSnapshotCount = redoSnapshots.length;
        return preview;
    }

    // Instant undo/redo: the screen updates on the click itself. The server
    // call is queued on requestChain, so it always runs after pending balls
    // and in click order, and rapid taps never get dropped.
    function queueHistoryOp(kind) {
        if (isRestoring || scoreBlocked || uploadPaused || isSubmitting) return;
        if (!navigator.onLine) {
            showScoreNotice('You are offline. Undo/redo works once the connection is back.');
            return;
        }
        const preview = kind === 'undo' ? previewUndo() : previewRedo();
        if (!preview) return;
        flushBallQueue(); // make sure any unsent balls are queued before this op
        pendingHistoryOps++;
        handleMatchUpdate(preview, false, true);

        requestChain = requestChain.then(async () => {
            if (resyncTriggered) return;
            if (uploadPaused || scoreBlocked) {
                pendingHistoryOps = Math.max(0, pendingHistoryOps - 1);
                resyncWithWarning(`${kind === 'undo' ? 'Undo' : 'Redo'} was not saved — showing the saved score.`);
                return;
            }
            try {
                const res = await fetch(`/turfs/live/${matchId}/${kind}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: '{}',
                });
                const data = await res.json();
                if (!res.ok || !data.ok) throw new Error(data.error || 'request_failed');
                pendingHistoryOps = Math.max(0, pendingHistoryOps - 1);
                // Only sync from the server once everything is settled.
                if (pendingHistoryOps === 0 && pendingBalls === 0) {
                    if (statesMatch(data.match, match)) {
                        preserveTeamLogos(data.match, match);
                        match = data.match;
                        window.MATCH = match;
                        team = match[match.currentInnings];
                        updateUndoBtn();
                    } else {
                        handleMatchUpdate(data.match, false, true);
                    }
                }
            } catch (err) {
                pendingHistoryOps = Math.max(0, pendingHistoryOps - 1);
                resyncWithWarning(`${kind === 'undo' ? 'Undo' : 'Redo'} could not be confirmed — refreshing the saved match.`);
            }
        });
    }
    scorePadUndoBtn.addEventListener('click', () => queueHistoryOp('undo'));
    scorePadRedoBtn.addEventListener('click', () => queueHistoryOp('redo'));

        // Asks what the bowler change is for. "Wrong bowler" is only offered while the
    // over is still running and its starting figures are known.
    function canFixWrongBowler() {
        const base = team.overBowlerBase;
        return !!(team.overStarted && !team.statsAggregated && base
            && base.over === Math.floor((team.legalBalls || 0) / 6)
            && String(base.bowlerId) === String(team.currentBowlerId));
    }
    function askBowlerChangeType(canFix) {
        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;padding:16px;';
            const btn = 'padding:14px 10px;border-radius:12px;border:1px solid #444;background:#2a2a2a;color:#fff;font-size:15px;cursor:pointer;touch-action:manipulation;';
            overlay.innerHTML = `
                <div style="background:#161616;border-radius:16px;padding:16px;width:100%;max-width:340px;display:grid;gap:10px;">
                    <div style="color:#fff;font-weight:600;text-align:center;">Change bowler</div>
                    <button type="button" data-choice="change" style="${btn}">1. Bowler change<br><small>New bowler continues this over</small></button>
                    <button type="button" data-choice="wrong" style="${btn}${canFix ? '' : 'opacity:.4;'}" ${canFix ? '' : 'disabled'}>2. Wrong bowler<br><small>${canFix ? 'Move this over to the correct bowler' : 'Not possible now. Use Undo.'}</small></button>
                    <button type="button" data-choice="cancel" style="${btn}">Cancel</button>
                </div>`;
            overlay.addEventListener('click', (ev) => {
                const choice = ev.target.closest('[data-choice]')?.dataset.choice || (ev.target === overlay ? 'cancel' : null);
                if (!choice) return;
                overlay.remove();
                resolve(choice);
            });
            document.body.appendChild(overlay);
        });
    }

    function askEndInningsReason() {
        return new Promise((resolve) => {
            const overlay = document.createElement('div');
            overlay.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;padding:16px;';
            const btn = 'padding:14px 10px;border-radius:12px;border:1px solid #444;background:#2a2a2a;color:#fff;font-size:15px;cursor:pointer;touch-action:manipulation;';
            overlay.innerHTML = `
                <div role="dialog" aria-modal="true" aria-labelledby="endInningsTitle" style="background:#161616;border-radius:16px;padding:16px;width:100%;max-width:340px;display:grid;gap:10px;">
                    <div id="endInningsTitle" style="color:#fff;font-weight:600;text-align:center;">Why are you ending this innings?</div>
                    <button type="button" data-end-reason="all_out" style="${btn}">Declare the team all out</button>
                    <button type="button" data-end-reason="early" style="${btn}">End innings early</button>
                    <button type="button" data-end-reason="cancel" style="${btn}">Cancel</button>
                </div>`;
            overlay.addEventListener('click', (event) => {
                const reason = event.target.closest('[data-end-reason]')?.dataset.endReason
                    || (event.target === overlay ? 'cancel' : null);
                if (!reason) return;
                overlay.remove();
                resolve(reason === 'cancel' ? null : reason);
            });
            document.body.appendChild(overlay);
        });
    }

    document.getElementById('liveScoreSummaryWrapper').addEventListener('click', async (e) => {
        if (!e.target.closest('.live-bowler-col .live-player-line') || isActionLocked()) return;
        if (needsInternet('Changing the bowler')) return;
        let wrong = false;
        if (team.overStarted) {
            const choice = await askBowlerChangeType(canFixWrongBowler());
            if (choice !== 'change' && choice !== 'wrong') return;
            wrong = choice === 'wrong';
        }
        const pool = availableBowlers().filter((p) => String(p.id) !== String(team.currentBowlerId));
        const substituteOptions = usedOverBowlers();
        openCardPicker(pool, wrong ? 'Wrong Bowler: Pick Correct Bowler' : 'Change Bowler', async (id, selection = {}) => {
            if (needsInternet('Changing the bowler') || isActionLocked()) return;
            isSubmitting = true;
            try {
                flushBallQueue();
                await requestChain;
                const innings = match.currentInnings;
                const fromId = team.currentBowlerId;
                const data = await postJson(`/turfs/live/${matchId}/setup`, {
                    innings,
                    bowlerId: id,
                    wrongBowler: wrong,
                    repeatBowler: selection.repeatBowler === true,
                });
                if (wrong) {
                    undoSnapshots.concat(redoSnapshots).forEach((snap) => {
                        if (snap.innings === innings && snap.team) window.BallRules.applyBall.transferBowlerSpell(snap.team, fromId, id);
                    });
                }
                redoSnapshots = []; // the server clears redo after a setup change
                handleMatchUpdate(data.match);
            } catch (err) {
                console.error(err);
            } finally {
                isSubmitting = false;
                updateUndoBtn();
            }
        }, {
            substituteSide: 'bowling',
            substituteRole: wrong ? 'wrongBowler' : 'bowling',
            substituteOptions,
            repeatBowlerIds: substituteOptions.map((player) => player.id),
        });
    });

    // A current batter is replaceable only while their scorecard is still 0/0.
    function canChangeBatter(role) {
        const id = team && team[role === 'striker' ? 'strikerId' : 'nonStrikerId'];
        if (!id) return true;
        const row = findRow(team.batting, id);
        return !!row && row.status === 'batting' && !team.statsAggregated;
    }
    function hasChangeableBatter() {
        return canChangeBatter('striker') || canChangeBatter('nonStriker');
    }
    function updateSetupRoleAvailability() {
        document.querySelectorAll('#scoreSetupForm .role-pick-btn[data-role="striker"], #scoreSetupForm .role-pick-btn[data-role="nonStriker"]')
            .forEach((button) => { button.disabled = !canChangeBatter(button.dataset.role); });
    }
    function updateEditablePlayers() {
        document.getElementById('liveScoreSummaryWrapper').classList.toggle('can-edit-players', hasChangeableBatter());
    }

    const scoreSetupOverlay = document.getElementById('scoreSetupOverlay');
    const setupChipIds = { striker: 'spStriker', nonStriker: 'spNonStriker', bowler: 'spBowler' };
    const setupTitles = { striker: 'Select Striker', nonStriker: 'Select Non-Striker', bowler: 'Select Bowler' };

    function setupPool(role) {
        if (match.isTemporary) return [];
        const notOut = (p) => p.status !== 'out' && p.status !== 'retired';
        const availableBatters = team.batting.filter((p) =>
            notOut(p) && (p.status === 'batting' || (!p.isSubstitute && !p.inSubstitution)));
        if (role === 'striker') return availableBatters.filter((p) => String(p.id) !== String(setupPicks.nonStriker || ''));
        if (role === 'nonStriker') return availableBatters.filter((p) => String(p.id) !== String(setupPicks.striker || ''));
        return availableBowlers();
    }
    function showSetupChip(role) {
        const p = findRow(role === 'bowler' ? team.bowling : team.batting, setupPicks[role]);
        document.getElementById(setupChipIds[role]).innerHTML = p
            ? `<span class="picked-player-chip"><img src="${p.image}" alt="${escapeHtml(p.name)}" onerror="this.onerror=null;this.src='/images/placeholder-player.svg';"><span>${escapeHtml(p.name)}</span></span>`
            : '';
    }
    function openSetupForm() {
        setupPicks.striker = team.strikerId;
        setupPicks.nonStriker = team.nonStrikerId;
        setupPicks.bowler = team.currentBowlerId;
        setupPicks.repeatBowler = false;
        Object.keys(setupChipIds).forEach(showSetupChip);
        updateSetupRoleAvailability();
        // The bowler is changed by tapping the bowler on the score summary,
        // so this popup only asks for one while the innings has no bowler yet.
        document.getElementById('spBowlerGroup').style.display = team.currentBowlerId ? 'none' : '';
        scoreSetupOverlay.style.display = 'flex';
    }

    document.getElementById('liveScoreSummaryWrapper').addEventListener('click', (e) => {
        const limitButton = e.target.closest('[data-wicket-limit]');
        if (limitButton && !isActionLocked()) {
            if (needsInternet('Setting the wicket limit')) return;
            const innings = limitButton.dataset.wicketLimit;
            const selectedTeam = match[innings];
            const maxLimit = match.isSuperOver ? 2 : Math.max(1, selectedTeam.batting.length - 1);
            const current = selectedTeam.wicketLimit == null ? '' : String(selectedTeam.wicketLimit);
            const answer = window.prompt(
                `Set wicket limit for ${selectedTeam.name} (1-${maxLimit}). Leave blank to use the normal all-out limit.`,
                current,
            );
            if (answer === null) return;
            const value = answer.trim() === '' ? null : Number(answer);
            if (value !== null && (!Number.isInteger(value) || value < 1 || value > maxLimit || value < selectedTeam.wickets)) {
                window.alert(`Enter a whole number from ${Math.max(1, selectedTeam.wickets)} to ${maxLimit}.`);
                return;
            }
            isSubmitting = true;
            flushBallQueue();
            requestChain.then(async () => {
                try {
                    const data = await postJson(`/turfs/live/${matchId}/wicket-limit`, { innings, wicketLimit: value });
                    handleMatchUpdate(data.match);
                } catch (err) {
                    window.alert(err.message || 'Could not update wicket limit.');
                } finally {
                    isSubmitting = false;
                }
            });
            return;
        }
        if (e.target.closest('.live-batters-col') && hasChangeableBatter() && !isActionLocked()) {
            if (needsInternet('Changing batters')) return;
            openSetupForm();
        }
    });
    document.querySelectorAll('#scoreSetupForm .role-pick-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const role = btn.dataset.role;
            const substituteOptions = role === 'bowler' ? usedOverBowlers() : [];
            openCardPicker(setupPool(role), setupTitles[role], (id, selection = {}) => {
                setupPicks[role] = id;
                if (role === 'bowler') setupPicks.repeatBowler = selection.repeatBowler;
                showSetupChip(role);
            }, {
                substituteSide: role === 'bowler' ? 'bowling' : 'batting',
                substituteOptions,
                repeatBowlerIds: substituteOptions.map((player) => player.id),
            });
        });
    });
    document.querySelectorAll('#cancelScoreSetup, #closeScoreSetup').forEach((b) => {
        b.addEventListener('click', () => { scoreSetupOverlay.style.display = 'none'; });
    });
    document.getElementById('scoreSetupForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (isActionLocked() || needsInternet('Saving players')) return;
        if (!setupPicks.striker || !setupPicks.nonStriker || !setupPicks.bowler) {
            alert('Please select striker, non-striker and bowler.');
            return;
        }
                // A batter who already scored is being replaced: his runs and balls move to the new batter.
        const swaps = [];
        [['striker', team.strikerId], ['nonStriker', team.nonStrikerId]].forEach(([role, oldId]) => {
            const newId = setupPicks[role];
            const row = oldId ? findRow(team.batting, oldId) : null;
            // Swapping striker and non-striker is not a replacement: no runs move.
            const stillBatting = [setupPicks.striker, setupPicks.nonStriker].map(String).includes(String(oldId));
            if (row && !stillBatting && String(oldId) !== String(newId) && ((row.runs || 0) > 0 || (row.balls || 0) > 0)) {
                swaps.push({ fromId: oldId, toId: newId, row });
            }
        });
        if (swaps.length && !confirm(swaps.map((s) => {
            const to = findRow(team.batting, s.toId);
            return `Move ${s.row.runs} (${s.row.balls}) from ${s.row.name} to ${to ? to.name : 'the new batter'}?`;
        }).join('\n'))) return;
        isSubmitting = true;
        try {
            flushBallQueue();
            await requestChain;
            const innings = match.currentInnings;
            const data = await postJson(`/turfs/live/${matchId}/setup`, {
                innings,
                strikerId: setupPicks.striker,
                nonStrikerId: setupPicks.nonStriker,
                bowlerId: setupPicks.bowler,
                repeatBowler: setupPicks.repeatBowler === true,
            });
            swaps.forEach((s) => {
                undoSnapshots.concat(redoSnapshots).forEach((snap) => {
                    if (snap.innings === innings && snap.team) window.BallRules.applyBall.transferBatter(snap.team, s.fromId, s.toId);
                });
            });
            redoSnapshots = []; // the server clears redo after a setup change
            scoreSetupOverlay.style.display = 'none';
            handleMatchUpdate(data.match);
        } catch (err) {
            console.error(err);
        } finally {
            isSubmitting = false;
            updateUndoBtn();
        }
    });

    updateUndoBtn();
    // Click feedback: a button goes lighter as soon as it's tapped, and stays
    // that way briefly even if the pad redraws right after.
    document.addEventListener('pointerdown', (e) => {
        const btn = e.target.closest('button, .score-pad-backbar, .ig-picker-item');
        if (!btn || btn.disabled) return;
        if (btn.classList.contains('score-pad-btn')) {
            btn.classList.add('score-pad-btn-pressed');
            setTimeout(() => btn.classList.remove('score-pad-btn-pressed'), 320);
        }
        btn.classList.add('is-pressed');
        setTimeout(() => btn.classList.remove('is-pressed'), 300);
    });

    // A new innings that still needs its players: the pad is replaced by a Set
    // Players button and the popup opens here, so no other page has to load.
    function showPadOrSetup(isSetUp) {
        [scorePadHeader, scorePadGrid].forEach((el) => { el.style.display = isSetUp ? '' : 'none'; });
        document.getElementById('setPlayersBtn').style.display = isSetUp ? 'none' : 'flex';
        if (!isSetUp) openSetupForm();
    }
    document.getElementById('setPlayersBtn').addEventListener('click', openSetupForm);

    updateEditablePlayers();
    renderScorePad();
    restorePendingScore();

    function promptNextBowler() {
        const cancelBtn = document.getElementById('cancelCardPicker');
        const closeBtn = cardPickerCloseBtn;
        cancelBtn.style.display = 'none';
        closeBtn.style.display = 'none';
        bowlerPromptOpen = true;
        const pool = availableBowlers();
        const substituteOptions = usedOverBowlers(true);
        openCardPicker(pool, "Select Next Over's Bowler", async (id, selection = {}) => {
            if (needsInternet('Choosing the next bowler')) {
                promptNextBowler();
                return;
            }
            if (isActionLocked()) return;
            isSubmitting = true;
            try {
                flushBallQueue();
                await requestChain;
                const data = await postJson(`/turfs/live/${matchId}/setup`, {
                    innings: match.currentInnings,
                    bowlerId: id,
                    repeatBowler: selection.repeatBowler === true,
                });
                sessionStorage.setItem('bowlerSelected_' + matchId + '_' + match.currentInnings, String(team.legalBalls));
                cancelBtn.style.display = '';
                closeBtn.style.display = '';
                bowlerPromptOpen = false;
                handleMatchUpdate(data.match);
                if (heldBall) {
                    const ball = heldBall;
                    heldBall = null;
                    queueBall(ball);
                }
                maybeShowStrikePrompt();
            } catch (err) {
                console.error(err);
                showScoreNotice('The next bowler was not confirmed. Check your connection and select again.');
                promptNextBowler();
            } finally {
                isSubmitting = false;
                updateUndoBtn();
            }
        }, {
            substituteSide: 'bowling',
            substituteOptions,
            repeatBowlerIds: substituteOptions.map((player) => player.id),
        });
    }

    checkOverAndPromptBowler();
});
