import { useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { useAppData } from "../DataContext";
import {
  type ArchivedPlayerTournamentStats,
  type Match,
  type BallEvent,
} from "../domain";
import {
  PLACEHOLDER_IMAGE,
  createMatch,
  createTemporaryMatch,
  resolveImage,
} from "../helpers";
import { computeSessionMVP } from "../mvp";
import { createTournamentArchive } from "../tournamentArchive";
import {
  SESSION_STAT_DEFS,
  type SessionStatKind,
  aggregateSessionPlayers,
  computePlayerProfileStats,
  fmtStatNum,
} from "../stats";

const STAT_TABS: Array<{
  kind: SessionStatKind;
  label: string;
  icon?: string;
}> = [
  { kind: "matches", label: "Matches" },
  { kind: "mvp", label: "MVP", icon: "fa-star" },
  { kind: "runs", label: "Most Runs" },
  { kind: "highestscore", label: "Highest Score" },
  { kind: "sixes", label: "Most Sixes" },
  { kind: "fours", label: "Most Fours" },
  { kind: "wickets", label: "Most Wickets" },
  { kind: "runsconceded", label: "Most Runs Conceded" },
  { kind: "leastconceded", label: "Least Runs Conceded" },
  { kind: "extras", label: "Most Extras" },
  { kind: "catches", label: "Most Catches" },
  { kind: "average", label: "Best Average" },
  { kind: "strikerate", label: "Best Strike Rate" },
  { kind: "economy", label: "Best Economy" },
];

export default function TclSessionPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { tournaments, matches, teams, players, save, remove } = useAppData();

  const tournament = tournaments.find((t) => t._id === id);
  const tournamentMatches = useMemo(() => {
    const list = matches.filter((m) => m.tournamentId === id);
    const hasStarted = (m: Match) =>
      Boolean(
        m.team1.strikerId ||
          m.team2.strikerId ||
          m.team1.legalBalls ||
          m.team2.legalBalls,
      );
    const rankOf = (m: Match) =>
      m.status === "live" && hasStarted(m)
        ? 0
        : m.status === "live"
        ? 1
        : 2;
    return list.slice().sort((a, b) => {
      const ra = rankOf(a);
      const rb = rankOf(b);
      if (ra !== rb) return ra - rb;
      return (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0);
    });
  }, [matches, id]);

  const visibleMatches = useMemo(
    () => tournamentMatches.filter((m) => m.stage !== "superover"),
    [tournamentMatches],
  );
  const liveMatch = visibleMatches.find((m) => m.status === "live");

  const [activeStatTab, setActiveStatTab] = useState<SessionStatKind>("matches");

  // Add Match Modal State
  const [showAddMatch, setShowAddMatch] = useState(false);
  const [team1Index, setTeam1Index] = useState(0);
  const [team2Index, setTeam2Index] = useState(teams.length > 1 ? 1 : 0);
  const [battingFirstSlot, setBattingFirstSlot] = useState<"team1" | "team2">(
    "team1",
  );
  const [addMatchError, setAddMatchError] = useState<string | null>(null);

  // Add Temporary Match Modal State
  const [showAddTempMatch, setShowAddTempMatch] = useState(false);
  const [tempBattingFirst, setTempBattingFirst] = useState<"team1" | "team2">(
    "team1",
  );

  // Settings Modal State
  const [showSettings, setShowSettings] = useState(false);
  const [settingsOvers, setSettingsOvers] = useState(
    tournament ? String(tournament.overs) : "6",
  );
  const [settingsSuperOver, setSettingsSuperOver] = useState(
    tournament ? tournament.allowSuperOver : true,
  );
  const [settingsFixtures, setSettingsFixtures] = useState(
    tournament?.totalFixtures ? String(tournament.totalFixtures) : "",
  );

  // Edit Match Modal State
  const [editingMatch, setEditingMatch] = useState<Match | null>(null);
  const [editBattingFirst, setEditBattingFirst] = useState<"team1" | "team2">(
    "team1",
  );

  // Confirm Delete & Turf MVP Modal State
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showTurfMvpConfirm, setShowTurfMvpConfirm] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  // Fielding Attribution Modal State
  const [showFieldingModal, setShowFieldingModal] = useState(false);
  const [fieldingTarget, setFieldingTarget] = useState<{
    match: Match;
    event: BallEvent;
    eventIndex: number;
  } | null>(null);
  const [selectedFielderId, setSelectedFielderId] = useState<string | null>(
    null,
  );

  const pendingFieldingEvents = useMemo(() => {
    const items: Array<{ match: Match; event: BallEvent; eventIndex: number }> =
      [];
    for (const match of tournamentMatches) {
      (match.ballEvents || []).forEach((event, eventIndex) => {
        const payload = event?.payload;
        if (
          payload &&
          payload.type === "out" &&
          ["catch", "runout", "stumping"].includes(String(payload.outType)) &&
          !payload.fielderId
        ) {
          items.push({ match, event, eventIndex });
        }
      });
    }
    return items;
  }, [tournamentMatches]);

  const tournamentPlayers = useMemo(() => {
    const byId = new Map<
      string,
      { id: string; name: string; image?: string | null; teamNames: string[] }
    >();
    const teamIdsInMatches = new Set<string>();
    tournamentMatches.forEach((m) => {
      if (m.team1TeamId) teamIdsInMatches.add(m.team1TeamId);
      if (m.team2TeamId) teamIdsInMatches.add(m.team2TeamId);
    });
    const relevantTeams = teams.filter(
      (t) => teamIdsInMatches.size === 0 || teamIdsInMatches.has(t._id),
    );
    const playerById = new Map(players.map((p) => [p._id, p]));
    relevantTeams.forEach((team) => {
      team.players.forEach((pid) => {
        const p = playerById.get(pid);
        if (!p) return;
        const entry = byId.get(p._id) ?? {
          id: p._id,
          name: p.name,
          image: p.image,
          teamNames: [],
        };
        if (!entry.teamNames.includes(team.name)) entry.teamNames.push(team.name);
        byId.set(p._id, entry);
      });
    });
    return Array.from(byId.values()).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }, [players, teams, tournamentMatches]);

  const aggregatedStats = useMemo(
    () => aggregateSessionPlayers(visibleMatches, players),
    [visibleMatches, players],
  );

  if (!tournament) {
    return (
      <div className="players-page tcl-theme">
        <Link
          to="/tcl"
          className="score-page-back-link"
          style={{ marginBottom: "16px", display: "inline-flex" }}
        >
          <i className="fa-solid fa-arrow-left" />
          <span>Back to TCL</span>
        </Link>
        <p className="no-players">Tournament not found.</p>
      </div>
    );
  }

  const regularFixtures = tournamentMatches
    .filter((m) => m.stage === "fixture" && !m.isTemporary)
    .sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
  const matchNumber = (m: Match) =>
    regularFixtures.findIndex((x) => x._id === m._id) + 1;

  const cycleTeam = (slot: "team1" | "team2", direction: number) => {
    if (teams.length < 2) return;
    const currentIndex = slot === "team1" ? team1Index : team2Index;
    const otherIndex = slot === "team1" ? team2Index : team1Index;
    let nextIndex = currentIndex;
    for (let attempt = 0; attempt < teams.length; attempt++) {
      nextIndex = (nextIndex + direction + teams.length) % teams.length;
      const candidateTeam = teams[nextIndex];
      const otherTeam = teams[otherIndex];
      if (!otherTeam || candidateTeam._id !== otherTeam._id) {
        if (slot === "team1") setTeam1Index(nextIndex);
        else setTeam2Index(nextIndex);
        return;
      }
    }
  };

  const handleCreateMatch = async (e: FormEvent) => {
    e.preventDefault();
    if (teams.length < 2) {
      setAddMatchError("At least 2 teams are required.");
      return;
    }
    const team1 = teams[team1Index];
    const team2 = teams[team2Index];
    if (!team1 || !team2 || team1._id === team2._id) {
      setAddMatchError("Please select two different teams.");
      return;
    }
    if (
      tournament.totalFixtures &&
      regularFixtures.length >= tournament.totalFixtures
    ) {
      setAddMatchError(
        `Cannot schedule more than ${tournament.totalFixtures} matches.`,
      );
      return;
    }

    const newMatch = createMatch(
      tournament,
      team1,
      team2,
      players,
      battingFirstSlot,
    );

    try {
      await save("matches", newMatch);
      setShowAddMatch(false);
      setAddMatchError(null);
    } catch (err: unknown) {
      setAddMatchError(
        err instanceof Error ? err.message : "Failed to create match.",
      );
    }
  };

  const handleCreateTempMatch = async (e: FormEvent) => {
    e.preventDefault();
    const knownPlayerIds = new Set(players.map((player) => player._id));
    const rosteredPlayerIds = new Set(
      teams.flatMap((team) => team.players).filter((id) => knownPlayerIds.has(id)),
    );
    if (rosteredPlayerIds.size < 3) {
      alert("A temporary match needs at least three players assigned to teams.");
      return;
    }
    const newMatch = createTemporaryMatch(tournament, tempBattingFirst);
    try {
      await save("matches", newMatch);
      setShowAddTempMatch(false);
      navigate(`/tcl/matches/${newMatch._id}`);
    } catch (err: unknown) {
      alert(
        err instanceof Error
          ? err.message
          : "Failed to create temporary match.",
      );
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    const numOvers = Number(settingsOvers);
    if (!Number.isInteger(numOvers) || numOvers < 1) {
      alert("Overs per innings must be a positive whole number.");
      return;
    }
    const numFixtures = settingsFixtures.trim()
      ? Number(settingsFixtures)
      : null;
    if (
      numFixtures !== null &&
      (!Number.isInteger(numFixtures) || numFixtures < 1)
    ) {
      alert("Total fixtures must be blank or a positive whole number.");
      return;
    }
    const protectedFixtureCount = tournamentMatches.filter((match) => {
      if (match.stage !== "fixture" || match.isTemporary) return false;
      const hasActivity = Boolean(
        match.ballEvents?.length ||
          match.team1.strikerId ||
          match.team2.strikerId ||
          match.team1.legalBalls ||
          match.team2.legalBalls ||
          match.team1.totalRuns ||
          match.team2.totalRuns ||
          match.team1.wickets ||
          match.team2.wickets,
      );
      return match.status === "completed" || hasActivity;
    }).length;
    if (numFixtures !== null && numFixtures < protectedFixtureCount) {
      alert(
        "Total fixtures cannot be lower than the number of completed or in-progress matches.",
      );
      return;
    }
    const updatedTournament = {
      ...tournament,
      overs: numOvers,
      allowSuperOver: settingsSuperOver,
      totalFixtures: numFixtures,
    };

    try {
      await save("tournaments", updatedTournament);
      const unstarted = tournamentMatches.filter(
        (m) =>
          m.status === "live" &&
          !m.team1.strikerId &&
          !m.team2.strikerId &&
          m.team1.legalBalls === 0,
      );
      for (const m of unstarted) {
        await save("matches", { ...m, overs: numOvers });
      }
      setShowSettings(false);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to save settings.");
    }
  };

  const handleSaveEditMatch = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingMatch) return;
    const updated = {
      ...editingMatch,
      battingFirst: editBattingFirst,
      currentInnings: editBattingFirst,
    };
    try {
      await save("matches", updated);
      setEditingMatch(null);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to update match.");
    }
  };

  const handleDeleteTournament = async () => {
    const hasStartedMatch = tournamentMatches.some((match) => {
      if (match.status !== "live") return false;
      const hasActivity = Boolean(
        match.ballEvents?.length ||
          match.team1.strikerId ||
          match.team2.strikerId ||
          match.team1.legalBalls ||
          match.team2.legalBalls ||
          match.team1.totalRuns ||
          match.team2.totalRuns ||
          match.team1.wickets ||
          match.team2.wickets,
      );
      return hasActivity;
    });
    if (hasStartedMatch) {
      alert(
        "This tournament cannot be deleted while a match has recorded scoring activity.",
      );
      return;
    }
    try {
      const completedMatches = tournamentMatches.filter(
        (match) => match.status === "completed",
      );
      const tournamentMvpRows = new Map(
        computeSessionMVP(completedMatches).map((row) => [row.id, row]),
      );
      for (const player of players) {
        if (player.archivedTurfStats?.[tournament._id]) continue;
        const stats = computePlayerProfileStats(
          player._id,
          completedMatches,
          [],
        );
        const archivedStats: ArchivedPlayerTournamentStats = {
          matchMvpCount: stats.matchMvpCount,
          mvpPoints: tournamentMvpRows.get(player._id)?.totalPts ?? 0,
          turfMvpCount: tournament.turfMvpAwarded &&
            tournament.turfMvpWinners?.includes(player._id)
            ? 1
            : 0,
          batting: {
            runs: stats.turfStats.batting.runs,
            matches: stats.turfStats.batting.matches,
            innings: stats.turfStats.batting.innings,
            ballsFaced: stats.turfStats.batting.ballsFaced,
            dots: stats.turfStats.batting.dots,
            fours: stats.turfStats.batting.fours,
            sixes: stats.turfStats.batting.sixes,
            timesOut: stats.turfStats.batting.timesOut,
            highest: stats.turfStats.batting.highest,
            highestBalls: stats.turfStats.batting.highestBalls,
          },
          bowling: {
            wickets: stats.turfStats.bowling.wickets,
            maidens: stats.turfStats.bowling.maidens,
            hatTricks: stats.turfStats.bowling.hatTricks,
            innings: stats.turfStats.bowling.innings,
            noBalls: stats.turfStats.bowling.noBalls,
            wideRuns: stats.turfStats.bowling.wideRuns,
            ballsBowled: stats.turfStats.bowling.ballsBowled,
            runsConceded: stats.turfStats.bowling.runsConceded,
            dots: stats.turfStats.bowling.dots,
          },
        };
        if (
          stats.turfStats.batting.matches === 0 &&
          stats.turfStats.bowling.innings === 0 &&
          stats.matchMvpCount === 0 &&
          archivedStats.mvpPoints === 0 &&
          archivedStats.turfMvpCount === 0
        ) {
          continue;
        }
        await save("players", {
          ...player,
          archivedTurfStats: {
            ...player.archivedTurfStats,
            [tournament._id]: archivedStats,
          },
        });
      }
      for (const m of tournamentMatches) {
        await remove("matches", m._id);
      }
      await remove("tournaments", tournament._id);
      navigate("/tcl");
    } catch (err: unknown) {
      alert(
        err instanceof Error ? err.message : "Failed to delete tournament.",
      );
    }
  };

  const handleAwardTurfMvp = async () => {
    if (tournament.turfMvpAwarded) return;
    if (
      tournamentMatches.length === 0 ||
      tournamentMatches.some((match) => match.status !== "completed")
    ) {
      alert("Finish every match in this tournament before awarding Turf MVP.");
      return;
    }
    const ranked = computeSessionMVP(tournamentMatches);
    const eligible = ranked.filter((p) => p.matchMvpCount > 0);
    const pool = eligible.length ? eligible : ranked;
    const winners =
      pool.length > 0
        ? pool
            .filter((p) => p.totalPts === pool[0].totalPts)
            .map((p) => p.id)
        : [];
    try {
      await save("tournaments", {
        ...tournament,
        turfMvpAwarded: true,
        turfMvpWinners: winners,
      });
      setShowTurfMvpConfirm(false);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to award Turf MVP.");
    }
  };

  const handleExportTournament = async () => {
    if (isExporting) return;
    setIsExporting(true);
    try {
      const archive = createTournamentArchive(
        tournament,
        players,
        teams,
        tournamentMatches,
      );
      const json = JSON.stringify(archive, null, 2);
      const archiveBlob = new Blob([json], { type: "application/json" });
      if (archiveBlob.size > 100 * 1024 * 1024) {
        throw new Error("The archive exceeds the PWA's 100 MB import limit.");
      }
      const slug = tournament.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      const fileName = `cricket-tournament-${slug || tournament._id}.json`;

      if (Capacitor.isNativePlatform()) {
        const file = await Filesystem.writeFile({
          path: fileName,
          data: json,
          directory: Directory.Cache,
          encoding: Encoding.UTF8,
        });
        await Share.share({
          title: `${tournament.name} archive`,
          text: "Tournament archive JSON",
          url: file.uri,
          dialogTitle: "Save or share tournament archive",
        });
      } else {
        const url = URL.createObjectURL(archiveBlob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = fileName;
        anchor.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
    } catch (error: unknown) {
      alert(
        error instanceof Error
          ? `Could not export tournament archive: ${error.message}`
          : "Could not export tournament archive.",
      );
    } finally {
      setIsExporting(false);
    }
  };

  const handleConfirmFieldingAttribution = async () => {
    if (!fieldingTarget || !selectedFielderId) return;
    const updatedMatch = structuredClone(fieldingTarget.match);
    const targetEvent = fieldingTarget.event.eventId
      ? updatedMatch.ballEvents.find(
          (ev) => ev.eventId === fieldingTarget.event.eventId,
        )
      : updatedMatch.ballEvents[fieldingTarget.eventIndex];
    if (!targetEvent) return;

    const inningsTeam = updatedMatch[targetEvent.innings];
    const fielderDoc = players.find((p) => p._id === selectedFielderId);
    const fielderName =
      fielderDoc?.name ??
      inningsTeam.bowling.find((b) => String(b.id) === selectedFielderId)?.name ??
      "Fielder";

    targetEvent.payload = {
      ...targetEvent.payload,
      fielderId: selectedFielderId,
    };

    const outType = String(targetEvent.payload.outType || "");
    const outPlayerId = String(targetEvent.payload.outPlayerId || "");
    const batter = inningsTeam.batting.find(
      (b) => String(b.id) === outPlayerId,
    );
    if (batter) {
      if (outType === "catch") {
        batter.dismissalText = `c ${fielderName} b ${targetEvent.bowler}`;
      } else if (outType === "runout") {
        batter.dismissalText = `Run Out (${fielderName})`;
      } else if (outType === "stumping") {
        const wideSuffix = targetEvent.payload.isWide ? " (Wide)" : "";
        batter.dismissalText = `St. ${fielderName} b ${targetEvent.bowler}${wideSuffix}`;
      }
    }

    try {
      await save("matches", updatedMatch);
      setFieldingTarget(null);
      setSelectedFielderId(null);
    } catch (err: unknown) {
      alert(
        err instanceof Error
          ? err.message
          : "Failed to assign fielding credit.",
      );
    }
  };

  const selectedTeam1 = teams[team1Index] ?? null;
  const selectedTeam2 = teams[team2Index] ?? null;

  const activeStatDef =
    activeStatTab !== "matches" ? SESSION_STAT_DEFS[activeStatTab] : null;
  const activeStatRows = activeStatDef
    ? aggregatedStats
        .filter(activeStatDef.filter)
        .sort(activeStatDef.sort)
        .slice(0, 15)
    : [];

  return (
    <div className="players-page tcl-theme">
      <Link
        to="/tcl"
        className="score-page-back-link"
        style={{ marginBottom: "16px", display: "inline-flex" }}
      >
        <i className="fa-solid fa-arrow-left" />
        <span>Back to TCL</span>
      </Link>

      {/* Tournament Card Header */}
      <div
        className="resume-match-card"
        style={{ marginBottom: "16px", position: "relative" }}
      >
        <div className="resume-match-info">
          <i className="fa-solid fa-trophy resume-match-icon" />
          <div>
            <div className="resume-match-title">{tournament.name}</div>
            {tournament.date && (
              <div className="resume-match-sub">{tournament.date}</div>
            )}
          </div>
        </div>

        {liveMatch && <div className="resume-live-badge">LIVE</div>}

        <div className="resume-match-actions">
          {teams.length < 2 ? (
            <Link to="/teams/new" className="toolbar-btn toolbar-btn-primary">
              <i className="fa-solid fa-plus" />
              <span>Add Teams First</span>
            </Link>
          ) : (
            <button
              type="button"
              className="toolbar-btn toolbar-btn-primary"
              onClick={() => {
                setAddMatchError(null);
                setTeam1Index(0);
                setTeam2Index(teams.length > 1 ? 1 : 0);
                setBattingFirstSlot("team1");
                setShowAddMatch(true);
              }}
            >
              <i className="fa-solid fa-plus" />
              <span>Add Match</span>
            </button>
          )}

          {teams.length > 0 && (
            <button
              type="button"
              className="toolbar-btn"
              onClick={() => setShowAddTempMatch(true)}
            >
              <i className="fa-solid fa-users" />
              <span>Add Temporary Match</span>
            </button>
          )}

          <button
            type="button"
            className="toolbar-btn"
            onClick={() => {
              setSettingsOvers(String(tournament.overs));
              setSettingsSuperOver(tournament.allowSuperOver);
              setSettingsFixtures(
                tournament.totalFixtures
                  ? String(tournament.totalFixtures)
                  : "",
              );
              setShowSettings(true);
            }}
          >
            <i className="fa-solid fa-gear" />
            <span>Tournament Settings</span>
          </button>

          <button
            type="button"
            className="toolbar-btn"
            onClick={() => setShowFieldingModal(true)}
          >
            <i className="fa-solid fa-clipboard-list" />
            <span>Fielding Records</span>
            <span className="tcl-fielding-count">
              {pendingFieldingEvents.length}
            </span>
          </button>

          <button
            type="button"
            className="toolbar-btn toolbar-btn-danger"
            onClick={() => setShowDeleteConfirm(true)}
          >
            <i className="fa-solid fa-trash" />
            <span>Delete Tournament</span>
          </button>

          <details className="tcl-more-actions">
            <summary
              className="toolbar-btn"
              title="More tournament actions"
              aria-label="More tournament actions"
            >
              <i className="fa-solid fa-ellipsis" />
            </summary>
            <button
              type="button"
              className="toolbar-btn"
              disabled={Boolean(tournament.turfMvpAwarded)}
              onClick={() => setShowTurfMvpConfirm(true)}
            >
              <i className="fa-solid fa-star" />
              <span>
                {tournament.turfMvpAwarded
                  ? "Turf MVP Awarded"
                  : "Award Turf MVP"}
              </span>
            </button>
            <button
              type="button"
              className="toolbar-btn"
              disabled={isExporting}
              onClick={handleExportTournament}
            >
              <i className="fa-solid fa-file-export" />
              <span>
                {isExporting ? "Preparing archive..." : "Export tournament archive"}
              </span>
            </button>
          </details>

          <Link
            className="toolbar-btn"
            to={`/points?tournament=${tournament._id}`}
          >
            <i className="fa-solid fa-list-ol" />
            <span>Points Table</span>
          </Link>
        </div>
      </div>

      {/* Stat Tabs (#turfStatTabs) */}
      <div className="scorecard-tabs" id="turfStatTabs">
        {STAT_TABS.map((tab) => (
          <button
            key={tab.kind}
            type="button"
            className={`scorecard-tab turf-stat-tab${activeStatTab === tab.kind ? " active" : ""}`}
            onClick={() => setActiveStatTab(tab.kind)}
          >
            {tab.icon && <i className={`fa-solid ${tab.icon}`} />}{" "}
            {tab.label}
          </button>
        ))}
      </div>

      {/* Stats Panel */}
      {activeStatTab !== "matches" && activeStatDef ? (
        <div id="turfStatsPanel">
          <a
            href="#matches"
            className="score-page-back-link"
            style={{ marginBottom: "16px", display: "inline-flex" }}
            onClick={(e) => {
              e.preventDefault();
              setActiveStatTab("matches");
            }}
          >
            <i className="fa-solid fa-arrow-left" />
            <span>Tournament</span>
          </a>
          <div id="turfStatsContent">
            {activeStatRows.length === 0 ? (
              <p style={{ textAlign: "center", color: "var(--color-text-muted)" }}>
                {activeStatTab === "mvp"
                  ? "No MVP points have been recorded yet."
                  : "No data yet for this stat."}
              </p>
            ) : (
              <div className="scorecard-block">
                <h3 className="scorecard-section-title">
                  {activeStatDef.title}
                </h3>
                <div className="scorecard-table-wrap">
                  <table
                    className={`scorecard-table turf-stats-table${activeStatTab === "runs" ? " turf-stats-runs-table" : ""}`}
                  >
                    <thead>
                      <tr>
                        <th className="col-player">Player</th>
                        {(activeStatDef.leadingColumns || []).map((col) => (
                          <th key={col.header}>{col.header}</th>
                        ))}
                        {activeStatTab === "mvp" ? (
                          <>
                            <th>MVPs</th>
                            <th>Bat</th>
                            <th>Bowl</th>
                            <th>Field</th>
                            <th>Total</th>
                          </>
                        ) : (
                          <th>{activeStatDef.unit}</th>
                        )}
                        {(activeStatDef.extraColumns || []).map((col) => (
                          <th key={col.header}>{col.header}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {activeStatRows.map((p, idx) => (
                        <tr key={p.id}>
                          <td className="col-player">
                            <div className="scorecard-player-cell">
                              <span className="mvp-rank">{idx + 1}</span>
                              <div className="turf-stats-player-block">
                                <span className="scorecard-pic-wrap">
                                  <img
                                    src={resolveImage(p.image)}
                                    alt={p.name}
                                    className="scorecard-pic"
                                    onError={(e) => {
                                      e.currentTarget.onerror = null;
                                      e.currentTarget.src = PLACEHOLDER_IMAGE;
                                    }}
                                  />
                                </span>
                                <span className="scorecard-player-name">
                                  {p.name}
                                </span>
                              </div>
                            </div>
                          </td>
                          {(activeStatDef.leadingColumns || []).map((col) => (
                            <td key={col.header}>{col.value(p)}</td>
                          ))}
                          {activeStatTab === "mvp" ? (
                            <>
                              <td className={`mvp-total${p.matchMvpCount > 0 ? " is-highlight" : " is-zero"}`}>{p.matchMvpCount}</td>
                              <td className={`mvp-total${p.battingMvpPts !== 0 ? " is-highlight" : " is-zero"}`}>
                                {fmtStatNum(p.battingMvpPts)}
                              </td>
                              <td className={`mvp-total${p.bowlingMvpPts !== 0 ? " is-highlight" : " is-zero"}`}>
                                {fmtStatNum(p.bowlingMvpPts)}
                              </td>
                              <td className={`mvp-total${p.fieldingMvpPts !== 0 ? " is-highlight" : " is-zero"}`}>
                                {fmtStatNum(p.fieldingMvpPts)}
                              </td>
                              <td className={`mvp-total${p.mvpPts !== 0 ? " is-highlight" : " is-zero"}`}>
                                {activeStatDef.value(p)}
                              </td>
                            </>
                          ) : (
                            <td className="mvp-total">
                              {activeStatDef.value(p)}
                            </td>
                          )}
                          {(activeStatDef.extraColumns || []).map((col) => (
                            <td key={col.header}>{col.value(p)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Matches Grid */
        <div id="turfMatchesPanel">
          {visibleMatches.length === 0 ? (
            <p className="no-players">
              No matches scheduled yet in this tournament.
            </p>
          ) : (
            <div className="tcl-match-grid">
              {visibleMatches.map((m) => {
                const started = Boolean(
                  m.team1.strikerId ||
                    m.team2.strikerId ||
                    m.team1.legalBalls ||
                    m.team2.legalBalls,
                );
                const statusLabel =
                  m.status === "completed"
                    ? m.result || "Completed"
                    : started
                    ? "In Progress"
                    : "Upcoming";
                const statusClass =
                  m.status === "completed"
                    ? "is-completed"
                    : started
                    ? "is-live"
                    : "is-upcoming";

                const team1Doc = teams.find((t) => t._id === m.team1TeamId);
                const team2Doc = teams.find((t) => t._id === m.team2TeamId);
                const team1Logo = resolveImage(team1Doc?.logo);
                const team2Logo = resolveImage(team2Doc?.logo);

                return (
                  <Link
                    key={m._id}
                    to={`/tcl/matches/${m._id}`}
                    className="tcl-match-card"
                  >
                    <div className={`tcl-match-card-status ${statusClass}`}>
                      {statusLabel}
                    </div>
                    <div className="tcl-match-card-teams">
                      <div className="tcl-match-card-team">
                        <img
                          src={team1Logo}
                          alt={m.team1.name}
                          className="tcl-match-card-logo"
                          onError={(e) => {
                            e.currentTarget.onerror = null;
                            e.currentTarget.src = PLACEHOLDER_IMAGE;
                          }}
                        />
                        <span className="tcl-match-card-team-name">
                          {m.team1.name}
                        </span>
                        {(m.status !== "live" || started) && (
                          <span className="tcl-match-card-team-score">
                            {m.team1.totalRuns}/{m.team1.wickets}
                          </span>
                        )}
                      </div>
                      <span className="tcl-match-card-vs">VS</span>
                      <div className="tcl-match-card-team">
                        <img
                          src={team2Logo}
                          alt={m.team2.name}
                          className="tcl-match-card-logo"
                          onError={(e) => {
                            e.currentTarget.onerror = null;
                            e.currentTarget.src = PLACEHOLDER_IMAGE;
                          }}
                        />
                        <span className="tcl-match-card-team-name">
                          {m.team2.name}
                        </span>
                        {(m.status !== "live" || started) && (
                          <span className="tcl-match-card-team-score">
                            {m.team2.totalRuns}/{m.team2.wickets}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="tcl-match-card-meta">
                      {m.isTemporary
                        ? "Temporary Match"
                        : m.stage === "superover"
                        ? "Super Over"
                        : m.stage === "semifinal"
                        ? "Semifinal"
                        : m.stage === "final"
                        ? "Final"
                        : `Match ${matchNumber(m)}`}{" "}
                      &middot; {m.overs} overs a side
                    </div>
                    {m.status === "live" && !started && (
                      <button
                        type="button"
                        className="toolbar-btn tcl-edit-match-btn"
                        style={{ display: "flex", margin: "12px auto 0" }}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setEditingMatch(m);
                          setEditBattingFirst(m.battingFirst);
                        }}
                      >
                        <i className="fa-solid fa-pen" />
                        <span>Edit</span>
                      </button>
                    )}
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Fielding Attribution Modal */}
      {showFieldingModal && (
        <div
          className="confirm-overlay"
          style={{ display: "flex" }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowFieldingModal(false);
          }}
        >
          <div className="confirm-modal tcl-fielding-modal" role="dialog" aria-modal="true">
            <button
              type="button"
              className="score-pad-close-btn modal-x-close"
              aria-label="Close"
              onClick={() => setShowFieldingModal(false)}
            >
              <i className="fa-solid fa-xmark" />
            </button>
            <h2>Fielding Records</h2>
            <p>
              Assign fielders for catches, run outs, and stumpings recorded
              during scoring.
            </p>
            <div className="tcl-fielding-list">
              {pendingFieldingEvents.length === 0 ? (
                <p className="tcl-fielding-empty">
                  All fielding records are assigned.
                </p>
              ) : (
                pendingFieldingEvents.map((item) => {
                  const payload = item.event.payload;
                  const battingTeam = item.match[item.event.innings];
                  const batter = (battingTeam?.batting || []).find(
                    (row) => String(row.id) === String(payload.outPlayerId),
                  );
                  const dismissedName = batter
                    ? batter.name
                    : item.event.striker || "Unknown batter";
                  const outType =
                    payload.outType === "runout"
                      ? "Run out"
                      : payload.outType === "stumping"
                      ? "Stumping"
                      : "Catch";
                  const matchName = `${item.match.team1.name} vs ${item.match.team2.name}${item.match.stage === "superover" ? " (Super Over)" : ""}`;
                  return (
                    <div
                      key={`${item.match._id}-${item.event.eventId || item.eventIndex}`}
                      className="tcl-fielding-entry"
                    >
                      <div className="tcl-fielding-details">
                        <strong>
                          {outType} · {dismissedName}
                        </strong>
                        <span>
                          {matchName} · {battingTeam?.name || "Unknown team"}
                        </span>
                        <span>
                          Over {item.event.over || "?"}.{item.event.ball || "?"}
                        </span>
                      </div>
                      <div className="tcl-fielding-controls">
                        <button
                          type="button"
                          className="toolbar-btn toolbar-btn-primary"
                          onClick={() => {
                            setFieldingTarget(item);
                            setSelectedFielderId(null);
                          }}
                        >
                          Assign
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Fielding Picker Overlay */}
      {fieldingTarget && (
        <div className="confirm-overlay" style={{ display: "flex", zIndex: 1100 }}>
          <div className="confirm-modal picker-modal">
            <h2 className="add-player-title">Select Fielder</h2>
            <div className="players-grid picker-grid ig-picker-grid">
              {tournamentPlayers.length === 0 ? (
                <p className="picker-empty-message">
                  No tournament players are available.
                </p>
              ) : (
                tournamentPlayers.map((tp) => {
                  const fieldingRoster =
                    fieldingTarget.match[fieldingTarget.event.innings]?.bowling ||
                    [];
                  const eligible = fieldingRoster.some(
                    (row) =>
                      String(row.id) === String(tp.id) &&
                      (fieldingTarget.event.payload.outType !== "stumping" ||
                        row.name !== fieldingTarget.event.bowler),
                  );
                  const isSelected = selectedFielderId === tp.id;
                  return (
                    <div
                      key={tp.id}
                      className={`ig-picker-item tcl-fielding-picker-player${isSelected ? " ig-picker-selected" : ""}${eligible ? "" : " is-unavailable"}`}
                      onClick={() => {
                        if (eligible) setSelectedFielderId(tp.id);
                      }}
                    >
                      <div className="ig-picker-avatar-ring">
                        <img
                          src={resolveImage(tp.image)}
                          alt={tp.name}
                          onError={(e) => {
                            e.currentTarget.onerror = null;
                            e.currentTarget.src = PLACEHOLDER_IMAGE;
                          }}
                        />
                        <span className="ig-picker-check">
                          <i className="fa-solid fa-check" />
                        </span>
                      </div>
                      <span className="ig-picker-name">{tp.name}</span>
                      <span className="tcl-fielding-picker-team">
                        {tp.teamNames.join(", ")}
                      </span>
                    </div>
                  );
                })
              )}
            </div>
            <div className="form-actions">
              <button
                type="button"
                className="toolbar-btn"
                onClick={() => {
                  setFieldingTarget(null);
                  setSelectedFielderId(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="toolbar-btn toolbar-btn-primary"
                disabled={!selectedFielderId}
                onClick={() => void handleConfirmFieldingAttribution()}
              >
                <i className="fa-solid fa-check" />
                <span>Select</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Match Modal */}
      {showAddMatch && (
        <div className="confirm-overlay" style={{ display: "flex" }}>
          <div className="confirm-modal turf-form-modal">
            <button
              type="button"
              className="score-pad-close-btn modal-x-close"
              onClick={() => setShowAddMatch(false)}
              aria-label="Close"
            >
              <i className="fa-solid fa-xmark" />
            </button>
            <h2 className="add-player-title">
              Add Match — {tournament.name}
            </h2>

            {addMatchError && (
              <div
                className="form-error"
                role="alert"
                style={{ marginBottom: "12px" }}
              >
                {addMatchError}
              </div>
            )}

            <form onSubmit={handleCreateMatch} className="add-player-form">
              <div className="tcl-team-matchup">
                {(["team1", "team2"] as const).map((slot, idx) => {
                  const selectedTeam =
                    slot === "team1" ? selectedTeam1 : selectedTeam2;
                  return (
                    <div
                      key={slot}
                      style={{ display: "contents" }}
                    >
                      <div className="tcl-team-carousel" data-slot={slot}>
                        <button
                          type="button"
                          className="tcl-team-cycle-btn"
                          onClick={() => cycleTeam(slot, -1)}
                          aria-label={`Previous ${slot}`}
                        >
                          <i className="fa-solid fa-caret-up" />
                        </button>
                        <div className="tcl-selected-team">
                          <div className="tcl-selected-team-logo">
                            <img
                              src={resolveImage(selectedTeam?.logo)}
                              alt={selectedTeam ? selectedTeam.name : "Team"}
                              className="tcl-selected-team-image"
                              onError={(e) => {
                                e.currentTarget.onerror = null;
                                e.currentTarget.src = PLACEHOLDER_IMAGE;
                              }}
                            />
                          </div>
                          <span className="tcl-selected-team-name">
                            {selectedTeam ? selectedTeam.name : "Choose a team"}
                          </span>
                        </div>
                        <button
                          type="button"
                          className="tcl-team-cycle-btn"
                          onClick={() => cycleTeam(slot, 1)}
                          aria-label={`Next ${slot}`}
                        >
                          <i className="fa-solid fa-caret-down" />
                        </button>
                      </div>
                      {idx === 0 && (
                        <span className="tcl-matchup-vs" aria-hidden="true">
                          VS
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="form-group">
                <label>Which team bats first?</label>
                <div className="toss-choice-group">
                  <label className="toss-choice">
                    <input
                      type="radio"
                      name="battingFirst"
                      value="team1"
                      checked={battingFirstSlot === "team1"}
                      onChange={() => setBattingFirstSlot("team1")}
                    />
                    <span>
                      {selectedTeam1 ? selectedTeam1.name : "Team 1"}
                    </span>
                  </label>
                  <label className="toss-choice">
                    <input
                      type="radio"
                      name="battingFirst"
                      value="team2"
                      checked={battingFirstSlot === "team2"}
                      onChange={() => setBattingFirstSlot("team2")}
                    />
                    <span>
                      {selectedTeam2 ? selectedTeam2.name : "Team 2"}
                    </span>
                  </label>
                </div>
              </div>

              <div className="form-actions">
                <button
                  type="button"
                  className="toolbar-btn"
                  onClick={() => setShowAddMatch(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="toolbar-btn toolbar-btn-primary">
                  <i className="fa-solid fa-check" />
                  <span>Add Match</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Temporary Match Modal */}
      {showAddTempMatch && (
        <div className="confirm-overlay" style={{ display: "flex" }}>
          <div className="confirm-modal turf-form-modal">
            <button
              type="button"
              className="score-pad-close-btn modal-x-close"
              onClick={() => setShowAddTempMatch(false)}
              aria-label="Close"
            >
              <i className="fa-solid fa-xmark" />
            </button>
            <h2 className="add-player-title">
              Add Temporary Match — {tournament.name}
            </h2>
            <p>
              Players from all team rosters will be available as substitutes.
              Temporary matches do not affect the points table.
            </p>
            <form onSubmit={handleCreateTempMatch} className="add-player-form">
              <div className="form-group">
                <label>Which team bats first?</label>
                <div className="toss-choice-group">
                  <label className="toss-choice">
                    <input
                      type="radio"
                      name="tempBattingFirst"
                      value="team1"
                      checked={tempBattingFirst === "team1"}
                      onChange={() => setTempBattingFirst("team1")}
                    />
                    <span>Temporary Team 1</span>
                  </label>
                  <label className="toss-choice">
                    <input
                      type="radio"
                      name="tempBattingFirst"
                      value="team2"
                      checked={tempBattingFirst === "team2"}
                      onChange={() => setTempBattingFirst("team2")}
                    />
                    <span>Temporary Team 2</span>
                  </label>
                </div>
              </div>

              <div className="form-actions">
                <button
                  type="button"
                  className="toolbar-btn"
                  onClick={() => setShowAddTempMatch(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="toolbar-btn toolbar-btn-primary">
                  <i className="fa-solid fa-check" />
                  <span>Create Temporary Match</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Tournament Settings Modal */}
      {showSettings && (
        <div className="confirm-overlay" style={{ display: "flex" }}>
          <div className="confirm-modal turf-form-modal">
            <button
              type="button"
              className="score-pad-close-btn modal-x-close"
              onClick={() => setShowSettings(false)}
              aria-label="Close"
            >
              <i className="fa-solid fa-xmark" />
            </button>
            <h2 className="add-player-title">Tournament Settings</h2>
            <form onSubmit={handleSaveSettings} className="add-player-form">
              <div className="form-group">
                <label htmlFor="settingsOvers">Overs per innings</label>
                <input
                  type="number"
                  id="settingsOvers"
                  min="1"
                  value={settingsOvers}
                  onChange={(e) => setSettingsOvers(e.target.value)}
                  required
                />
                <small className="form-hint">
                  Changing overs updates matches that have not started. Live or
                  completed matches stay unchanged.
                </small>
              </div>

              <div className="form-group">
                <label htmlFor="settingsTotalFixtures">
                  Total fixtures (optional)
                </label>
                <input
                  type="number"
                  id="settingsTotalFixtures"
                  min="1"
                  placeholder="No limit"
                  value={settingsFixtures}
                  onChange={(e) => setSettingsFixtures(e.target.value)}
                />
              </div>

              <div className="form-group">
                <label className="tcl-toggle-row" htmlFor="settingsAllowSuperOver">
                  <span>
                    <strong>Allow Super Over</strong>
                    <small className="form-hint">
                      Create a Super Over when a tournament match is tied.
                    </small>
                  </span>
                  <span className="tcl-toggle">
                    <input
                      type="checkbox"
                      id="settingsAllowSuperOver"
                      checked={settingsSuperOver}
                      onChange={(e) => setSettingsSuperOver(e.target.checked)}
                    />
                    <span className="tcl-toggle-slider" />
                  </span>
                </label>
              </div>

              <div className="form-actions">
                <button
                  type="button"
                  className="toolbar-btn"
                  onClick={() => setShowSettings(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="toolbar-btn toolbar-btn-primary">
                  <i className="fa-solid fa-check" />
                  <span>Save Settings</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Match Modal */}
      {editingMatch && (
        <div className="confirm-overlay" style={{ display: "flex" }}>
          <div className="confirm-modal turf-form-modal">
            <button
              type="button"
              className="score-pad-close-btn modal-x-close"
              onClick={() => setEditingMatch(null)}
              aria-label="Close"
            >
              <i className="fa-solid fa-xmark" />
            </button>
            <h2 className="add-player-title">Edit Match</h2>
            <form onSubmit={handleSaveEditMatch} className="add-player-form">
              <div className="form-group">
                <label>Which team bats first?</label>
                <div className="toss-choice-group">
                  <label className="toss-choice">
                    <input
                      type="radio"
                      name="editBattingFirst"
                      value="team1"
                      checked={editBattingFirst === "team1"}
                      onChange={() => setEditBattingFirst("team1")}
                    />
                    <span>{editingMatch.team1.name}</span>
                  </label>
                  <label className="toss-choice">
                    <input
                      type="radio"
                      name="editBattingFirst"
                      value="team2"
                      checked={editBattingFirst === "team2"}
                      onChange={() => setEditBattingFirst("team2")}
                    />
                    <span>{editingMatch.team2.name}</span>
                  </label>
                </div>
              </div>

              <div className="form-actions">
                <button
                  type="button"
                  className="toolbar-btn"
                  onClick={() => setEditingMatch(null)}
                >
                  Cancel
                </button>
                <button type="submit" className="toolbar-btn toolbar-btn-primary">
                  <i className="fa-solid fa-check" />
                  <span>Save</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Award Turf MVP Confirmation */}
      {showTurfMvpConfirm && (
        <div className="confirm-overlay" style={{ display: "flex" }}>
          <div className="confirm-modal">
            <h2 className="add-player-title">Award Turf MVP?</h2>
            <p>
              Award Turf MVP for this completed tournament? This can only be
              done once.
            </p>
            <div className="confirm-actions">
              <button
                type="button"
                className="toolbar-btn"
                onClick={() => setShowTurfMvpConfirm(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="toolbar-btn toolbar-btn-primary"
                onClick={() => void handleAwardTurfMvp()}
              >
                <i className="fa-solid fa-star" />
                <span>Award Turf MVP</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && (
        <div className="confirm-overlay" style={{ display: "flex" }}>
          <div className="confirm-modal">
            <h2 className="add-player-title">Delete Tournament?</h2>
            <p>
              This permanently removes this tournament and every match scheduled
              inside it. This cannot be undone.
            </p>
            <div className="confirm-actions">
              <button
                type="button"
                className="toolbar-btn"
                onClick={() => setShowDeleteConfirm(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="toolbar-btn toolbar-btn-danger"
                onClick={() => void handleDeleteTournament()}
              >
                <i className="fa-solid fa-trash" />
                <span>Delete Permanently</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
