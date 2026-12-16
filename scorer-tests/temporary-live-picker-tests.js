const assert = require("assert");
const ejs = require("ejs");
const { ROOT, path, fs, JSDOM, db, newMatch, M, mkRes, ctrl, AID, BID } = require("./fake-server");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, message) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
        if (predicate()) return;
        await sleep(10);
    }
    throw new Error(message);
}

(async () => {
    const id = newMatch();
    const match = M(id);
    match.tournamentId = "TCL1";
    match.isTemporary = true;
    match.team1TeamId = null;
    match.team2TeamId = null;
    for (const key of ["team1", "team2"]) {
        match[key].batting = [];
        match[key].bowling = [];
    }
    db.matches.set(id, JSON.stringify(match));

    const substitutePlayers = [1, 2, 3].map((number) => ({
        id: AID(number), name: `A${number}`, image: "",
    })).concat([1, 2, 3].map((number) => ({
        id: BID(number), name: `B${number}`, image: "",
    })));
    let html = await ejs.renderFile(
        path.join(ROOT, "views/turfs/live.ejs"),
        { match, chain: [], substitutePlayers, isAdmin: true, user: { role: "admin" }, currentPath: "/" },
        { root: path.join(ROOT, "views") },
    );
    const liveScript = fs.readFileSync(path.join(ROOT, "public/js/live.js"), "utf8")
        .replace(/<\/script>/g, "<\\/script>");
    html = html.replace(/<script src="[^"]*"><\/script>/g, "");
    html = html.replace("</body>", `<script>${liveScript}</script></body>`);

    const errors = [];
    const dom = new JSDOM(html, {
        runScripts: "dangerously",
        url: `http://localhost/turfs/live/${id}`,
        pretendToBeVisual: true,
        beforeParse(window) {
            window.alert = (message) => errors.push(String(message));
            window.fetch = async (url, options) => {
                const matchRequest = String(url).match(/\/turfs\/live\/([^/]+)\/(setup|substitute)$/);
                if (!matchRequest) return { ok: false, status: 404, json: async () => ({ error: "unexpected_request" }) };
                const handler = matchRequest[2] === "setup" ? ctrl.setupInnings : ctrl.addSubstitute;
                const response = mkRes();
                await handler({
                    params: { id: matchRequest[1] },
                    body: JSON.parse(options.body),
                    headers: { accept: "application/json" },
                }, response);
                return {
                    ok: response.code < 400,
                    status: response.code,
                    json: async () => response.body,
                };
            };
        },
    });

    try {
        await sleep(50);
        const { window } = dom;
        const { document } = window;
        const click = (element) => element.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
        const chooseSubstitute = async (role, playerId, playerName) => {
            const roleButton = document.querySelector(`[data-role="${role}"]`);
            assert(roleButton, `missing ${role} role button`);
            click(roleButton);
            const addButton = document.querySelector("[data-picker-add-substitute]");
            assert(addButton, `missing add-substitute action for ${role}`);
            click(addButton);
            const names = () => [...document.querySelectorAll(".picker-player-card .player-name")]
                .map((item) => item.textContent.trim());
            assert(names().includes(playerName), `${playerName} was not available from all team rosters`);
            click(document.querySelector(`.picker-player-card[data-id="${playerId}"]`));
            click(document.getElementById("confirmCardPicker"));
            await waitFor(() => document.getElementById(`picked${role[0].toUpperCase()}${role.slice(1)}`).textContent.includes(playerName),
                `${playerName} was not selected for ${role}`);
        };

        assert.strictEqual(document.getElementById("inningsSetupOverlay").style.display, "flex");
        await chooseSubstitute("striker", AID(1), "A1");
        click(document.querySelector('[data-role="nonStriker"]'));
        click(document.querySelector("[data-picker-add-substitute]"));
        let offered = [...document.querySelectorAll(".picker-player-card .player-name")].map((item) => item.textContent.trim());
        assert(!offered.includes("A1"), "current setup striker remained in the substitute list");
        click(document.querySelector(`.picker-player-card[data-id="${AID(2)}"]`));
        click(document.getElementById("confirmCardPicker"));
        await waitFor(() => document.getElementById("pickedNonStriker").textContent.includes("A2"), "non-striker selection did not finish");

        click(document.querySelector('[data-role="bowler"]'));
        click(document.querySelector("[data-picker-add-substitute]"));
        offered = [...document.querySelectorAll(".picker-player-card .player-name")].map((item) => item.textContent.trim());
        assert(!offered.includes("A1") && !offered.includes("A2"), "active batters remained in the substitute list");
        assert(offered.includes("B1"), "players from another team were missing from temporary substitutes");
        click(document.querySelector(`.picker-player-card[data-id="${BID(1)}"]`));
        click(document.getElementById("confirmCardPicker"));
        await waitFor(() => document.getElementById("pickedBowler").textContent.includes("B1"), "bowler selection did not finish");

        click(document.querySelector('[data-role="striker"]'));
        click(document.querySelector("[data-picker-add-substitute]"));
        offered = [...document.querySelectorAll(".picker-player-card .player-name")].map((item) => item.textContent.trim());
        assert(!offered.includes("A1") && !offered.includes("A2") && !offered.includes("B1"),
            "a player selected as striker, non-striker, or bowler remained in the substitution list");
        assert(offered.includes("A3") && offered.includes("B2"), "unused players from team rosters were not available");
        assert.deepStrictEqual(errors, [], "live page reported an unexpected error");
        console.log("Temporary match live setup offers all roster players and excludes selected players.");
    } finally {
        dom.window.close();
    }
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
