document.addEventListener('DOMContentLoaded', () => {
    const tabs = document.querySelectorAll('.scorecard-tab');
    if (!tabs.length) return; // not on the live match page

    const match = window.MATCH;
    const matchId = match._id;
    const substitutionsEnabled = Boolean(match.tournamentId);
    let substitutePlayers = Array.isArray(window.SUBSTITUTE_PLAYERS) ? window.SUBSTITUTE_PLAYERS : [];

    tabs.forEach((tab) => {
        tab.addEventListener('click', () => {
            tabs.forEach((t) => t.classList.remove('active'));
            tab.classList.add('active');

            document.querySelectorAll('.scorecard-innings').forEach((panel) => {
                panel.style.display = 'none';
            });

            const panel = document.getElementById('innings-' + tab.dataset.innings);
            if (panel) panel.style.display = 'block';
        });
    });

    // ---- helpers ----
    const currentTeam = () => match[match.currentInnings];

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

    const undoCompletedMatchBtn = document.getElementById('undoCompletedMatchBtn');
    if (undoCompletedMatchBtn) {
        undoCompletedMatchBtn.addEventListener('click', async () => {
            undoCompletedMatchBtn.disabled = true;
            try {
                await postJson(`/turfs/live/${matchId}/undo`, {});
                refresh();
            } catch (err) {
                undoCompletedMatchBtn.disabled = false;
                console.error('completed_match_undo_failed', err);
            }
        });
    }

    function refresh() {
        window.location.reload();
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

    function findPlayer(list, id) {
        return list.find((p) => String(p.id) === String(id));
    }
    function isPlayerBusy(id) {
        const team = currentTeam();
        const sid = String(id);
        return [team.strikerId, team.nonStrikerId, team.currentBowlerId, ...Object.values(roleValues)]
            .some((playerId) => playerId && String(playerId) === sid);
    }

    // ---- Shared single-select card picker ----
    const cardPickerOverlay = document.getElementById('cardPickerOverlay');
    const cardPickerGrid = document.getElementById('cardPickerGrid');
    const cardPickerTitle = document.getElementById('cardPickerTitle');
    let cardPickerSelectedId = null;
    let cardPickerCallback = null;

    let cardPickerOptions = {};
    let cardPickerRepeatBowlerIds = new Set();

    function openCardPicker(players, title, currentId, callback, options = {}) {
        cardPickerTitle.textContent = title;
        cardPickerSelectedId = currentId ? String(currentId) : null;
        cardPickerCallback = callback;
        cardPickerOptions = options;
        cardPickerRepeatBowlerIds = new Set((options.repeatBowlerIds || []).map(String));

        const hasSubstituteTile = (options.substituteSide && substitutionsEnabled)
            || (options.substituteOptions || []).length > 0;
        const playerCards = players.map((p) => `
            <div class="player-card picker-player-card${String(p.id) === cardPickerSelectedId ? ' picker-selected' : ''}" data-id="${p.id}">
                <div class="player-card-link">
                    <div class="player-pic-ring">
                        <img src="${p.image}" alt="${p.name}" class="player-pic" onerror="this.onerror=null;this.src='/images/placeholder-player.svg';">
                    </div>
                    <div class="player-info">
                        <span class="player-name">${p.name}</span>
                    </div>
                </div>
                <i class="fa-solid fa-circle-check picker-check-icon"></i>
            </div>
        `).join('');
        const substituteTile = hasSubstituteTile ? `
            <button type="button" class="player-card picker-player-card picker-add-substitute" data-picker-add-substitute aria-label="Add a substitute player">
                <span class="player-pic-ring picker-add-substitute-avatar"><i class="fa-solid fa-plus"></i></span>
                <span class="player-info picker-add-substitute-label">${substitutionsEnabled ? 'Substitutes / used bowlers' : 'Repeat bowler'}</span>
            </button>
        ` : '';
        cardPickerGrid.innerHTML = players.length || hasSubstituteTile
            ? playerCards + substituteTile
            : '<p class="picker-empty-message">No substitute players available.</p>';

        cardPickerGrid.querySelectorAll('.picker-player-card').forEach((card) => {
            card.addEventListener('click', () => {
                if (card.hasAttribute('data-picker-add-substitute')) return;
                cardPickerGrid.querySelectorAll('.picker-player-card').forEach((c) => c.classList.remove('picker-selected'));
                card.classList.add('picker-selected');
                cardPickerSelectedId = card.dataset.id;
            });
        });

        cardPickerOverlay.style.display = 'flex';
    }

    function openSubstitutePicker() {
        if (!cardPickerOptions.substituteSide && !cardPickerOptions.substituteOptions?.length) return;
        const parentCallback = cardPickerCallback;
        const { substituteSide, substituteOptions = [] } = cardPickerOptions;
        const repeatBowlerIds = substituteOptions.map((player) => String(player.id));
        const availablePlayers = new Map();
        for (const player of [...(substitutionsEnabled ? substitutePlayers : []), ...substituteOptions]
            .filter((player) => !match.isTemporary || !isPlayerBusy(player.id))) {
            availablePlayers.set(String(player.id), player);
        }
        openCardPicker([...availablePlayers.values()], 'Substitute Players / Used Bowlers', null, async (id, selection = {}) => {
            const targetRows = substituteSide === 'batting'
                ? currentTeam().batting
                : currentTeam().bowling;
            const existingRow = findPlayer(targetRows, id);
            const alreadyAvailableInRole = !!existingRow
                && (substituteSide !== 'batting' || existingRow.status === 'yet_to_bat');
            const alreadyInMatch = ['team1', 'team2'].some((key) =>
                [...(match[key].batting || []), ...(match[key].bowling || [])]
                    .some((player) => String(player.id) === String(id)));
            const mustAddToTemporaryRole = match.isTemporary && !alreadyAvailableInRole;
            if ((mustAddToTemporaryRole || (!match.isTemporary && !alreadyInMatch)) && substitutionsEnabled) {
                try {
                    const data = await postJson(`/turfs/live/${matchId}/substitute`, {
                        playerId: id,
                        side: substituteSide,
                    });
                    Object.assign(match, data.match);
                    window.MATCH = match;
                    substitutePlayers = substitutePlayers.filter((player) => String(player.id) !== String(id));
                } catch (err) {
                    alert(err.message || 'Could not add substitute player.');
                    return;
                }
            }
            if (parentCallback) parentCallback(id, selection);
        }, { repeatBowlerIds });
    }

    cardPickerGrid.addEventListener('click', (event) => {
        if (event.target.closest('[data-picker-add-substitute]')) openSubstitutePicker();
    });

    document.getElementById('cancelCardPicker').addEventListener('click', () => {
        cardPickerOverlay.style.display = 'none';
    });

    const liveSummary = document.getElementById('liveViewSummary');
    if (liveSummary) {
        liveSummary.addEventListener('click', async (event) => {
            if (!event.target.closest('[data-action="end-innings"]')) return;
            const team = currentTeam();
            const wicketCap = match.isSuperOver ? 2 : (team.wicketLimit || Math.max(0, (team.batting || []).length - 1));
            const allOut = (team.wickets || 0) >= wicketCap;
            let reason = 'early';
            if (match.isTemporary) {
                reason = await askEndInningsReason();
                if (!reason) return;
            } else {
                const prompt = allOut && substitutePlayers.length
                    ? 'Batting team is all out. OK declares the innings finished and switches innings; Cancel only if a substitute replacement is genuinely needed.'
                    : 'Declare this innings finished and switch to the second innings?';
                if (!confirm(prompt)) return;
            }
            try {
                await postJson(`/turfs/live/${matchId}/end-innings`, { innings: match.currentInnings, reason });
                refresh();
            } catch (err) {
                console.error('end_innings_failed', err);
            }
        });
    }

    document.getElementById('confirmCardPicker').addEventListener('click', () => {
        if (!cardPickerSelectedId) {
            alert('Please select a player.');
            return;
        }
        cardPickerOverlay.style.display = 'none';
        if (cardPickerCallback) cardPickerCallback(cardPickerSelectedId, {
            repeatBowler: cardPickerRepeatBowlerIds.has(String(cardPickerSelectedId)),
        });
    });

    function chipHtml(player) {
        if (!player) return '';
        return `<span class="picked-player-chip"><img src="${player.image}" alt="${player.name}" onerror="this.onerror=null;this.src='/images/placeholder-player.svg';"><span>${player.name}</span></span>`;
    }

    // Player pools per role. Batting-side roles draw only from that
    // innings' batting list; bowling-side roles (bowler/keeper) draw only
    // from that innings' bowling list (the fielding team) — never mixed.
    // Bowler and keeper mutually exclude each other's current pick, same
    // for striker/non-striker.
    function poolForRole(role) {
        if (match.isTemporary) return [];
        const t = currentTeam();
        switch (role) {
            case 'striker':
                return t.batting.filter((p) => p.status !== 'out' && p.status !== 'retired' && String(p.id) !== String(roleValues.nonStriker || ''));
            case 'nonStriker':
                return t.batting.filter((p) => p.status !== 'out' && p.status !== 'retired' && String(p.id) !== String(roleValues.striker || ''));
            case 'bowler':
                return t.bowling.filter((p) => (Number(p.balls) || 0) < 6);
            default:
                return [];
        }
    }

    const roleTitles = {
        striker: 'Select Striker',
        nonStriker: 'Select Non-Striker',
        bowler: 'Select Bowler',
    };

    // roleValues holds the currently chosen player id per role button,
    // separate from window.MATCH so unsaved picks don't leak into state.
    const roleValues = {};
    const usedOverBowlers = () => currentTeam().bowling.filter((player) =>
        (Number(player.balls) || 0) >= 6 && String(player.id) !== String(currentTeam().currentBowlerId));

    document.querySelectorAll('.role-pick-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            const role = btn.dataset.role;
            const pool = poolForRole(role);
            const currentId = roleValues[role] || null;
            const substituteOptions = role === 'bowler' ? usedOverBowlers() : [];
            openCardPicker(pool, roleTitles[role] || 'Select Player', currentId, (id, selection = {}) => {
                roleValues[role] = id;
                if (role === 'bowler') roleValues.repeatBowler = selection.repeatBowler;
                const player = findPlayer(pool, id);
                const actualPlayer = player || [...substitutePlayers, ...substituteOptions,
                    ...currentTeam().batting, ...currentTeam().bowling].find((candidate) => String(candidate.id) === String(id));
                const chipEl = document.getElementById('picked' + role.charAt(0).toUpperCase() + role.slice(1));
                if (chipEl) chipEl.innerHTML = chipHtml(actualPlayer);
            }, {
                substituteSide: role === 'bowler' ? 'bowling' : 'batting',
                substituteOptions,
                repeatBowlerIds: substituteOptions.map((player) => player.id),
            });
        });
    });

    function resetRoleChip(role) {
        delete roleValues[role];
        const chipEl = document.getElementById('picked' + role.charAt(0).toUpperCase() + role.slice(1));
        if (chipEl) chipEl.innerHTML = '';
    }

    // ---- toolbar visibility ----
    const startBtn = document.getElementById('startInningsBtn');
    const scoreBallBtn = document.getElementById('scoreBallBtn');

    const team = currentTeam();
    const isFullySetUp = !!(team.strikerId && team.nonStrikerId && team.currentBowlerId);
    if (startBtn && isFullySetUp) {
        startBtn.style.display = 'none';
        if (scoreBallBtn) scoreBallBtn.style.display = '';
    }

    // ---- Innings setup modal ----

    const setupOverlay = document.getElementById('inningsSetupOverlay');
    const setupForm = document.getElementById('inningsSetupForm');
    const initialSetupFields = document.getElementById('initialSetupFields');
    let setupMode = 'initial'; // 'initial' (all 4 fields) or 'keeper' (keeper only)

    function openSetupModal(mode) {
        setupMode = mode;
        const t = currentTeam();

        if (mode === 'initial') {
            initialSetupFields.style.display = '';
            ['striker', 'nonStriker', 'bowler'].forEach((role) => resetRoleChip(role));
            roleValues.repeatBowler = false;
            const prefill = { striker: t.strikerId, nonStriker: t.nonStrikerId, bowler: t.currentBowlerId };
            Object.keys(prefill).forEach((role) => {
                if (!prefill[role]) return;
                const pool = poolForRole(role);
                const player = findPlayer(pool, prefill[role]);
                if (player) {
                    roleValues[role] = String(prefill[role]);
                    const chipEl = document.getElementById('picked' + role.charAt(0).toUpperCase() + role.slice(1));
                    if (chipEl) chipEl.innerHTML = chipHtml(player);
                }
            });
        }

        setupOverlay.style.display = 'flex';
    }

    if (startBtn) {
        startBtn.addEventListener('click', () => openSetupModal('initial'));
        document.querySelectorAll('#cancelInningsSetup, #closeInningsSetup').forEach((btn) => {
            btn.addEventListener('click', () => {
                if (setupOverlay) setupOverlay.style.display = 'none';
            });
        });

        // The setup form pops up immediately after a fresh match is created,
        // so the user isn't left staring at an empty scorecard.
        if (!isFullySetUp) {
            openSetupModal('initial');
        }

        if (setupForm) {
            setupForm.addEventListener('submit', async (e) => {
        e.preventDefault();

        if (!navigator.onLine) {
            alert('No internet connection. Reconnect and try again.');
            return;
        }
        if (setupMode === 'initial') {
            const strikerId = roleValues.striker;
            const nonStrikerId = roleValues.nonStriker;
            const bowlerId = roleValues.bowler;

            if (!strikerId || !nonStrikerId || !bowlerId) {
                alert('Please select striker, non-striker and bowler.');
                return;
            }
            if (strikerId === nonStrikerId) {
                alert('Striker and non-striker must be different players.');
                return;
            }
            await postJson(`/turfs/live/${matchId}/setup`, {
                innings: match.currentInnings,
                strikerId,
                nonStrikerId,
                bowlerId,
                repeatBowler: roleValues.repeatBowler === true,
            });
            // All four roles just got set — go straight into scoring
            // instead of leaving the user to find the "Score Ball" button.
            window.location.href = `/turfs/live/${matchId}/score`;
            return;
        }

        refresh();
            });
        }
    }

    // Resume: takes the user to the dedicated full-page scorer instead of
    // opening a modal, so the whole scorecard + input pad both get room.
    if (scoreBallBtn) {
        scoreBallBtn.addEventListener('click', () => {
            window.location.href = `/turfs/live/${matchId}/score`;
        });
    }
});