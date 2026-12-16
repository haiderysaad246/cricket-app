import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useAppData } from "../DataContext";
import type {
  BallEvent,
  BattingPlayer,
  BowlingPlayer,
  Match,
  MatchTeam,
} from "../domain";
import {
  PLACEHOLDER_IMAGE,
  applyBall,
  createId,
  createSuperOver,
  describeBall,
  inningsComplete,
  maybeDeclareResult,
  overText,
  recordBallEvent,
  resolveImage,
  rotateStrike,
  transferBatter,
  transferBowlerSpell,
} from "../helpers";
import { createAutomaticPlayoffMatches } from "../progression";
import { computeMVP, pickTrophies } from "../mvp";
import LiveScoreSummary, {
  type MatchChainItem,
} from "../components/LiveScoreSummary";

type TabType = "players" | "first" | "second" | "mvp" | "records";
type ScorePadLevel = "main" | "moreRuns" | "out" | "stumped" | "noball";

interface PickerOption {
  id: string;
  name: string;
  image?: string | null;
}

export default function TclMatchPage({
  scorerMode = false,
}: {
  scorerMode?: boolean;
}) {
  const { matchId } = useParams<{ matchId: string }>();
  const navigate = useNavigate();
  const {
    matches,
    tournaments,
    teams,
    players: allPlayers,
    save,
    remove,
  } = useAppData();

  const match = matches.find((m) => m._id === matchId);

  const saveMatchAndProgress = async (updated: Match): Promise<string | null> => {
    const pending = new Map<string, Match>([[updated._id, updated]]);
    const currentTournament = tournaments.find(
      (item) => item._id === updated.tournamentId,
    );
    const tournamentMatches = matches
      .filter((item) => item.tournamentId === updated.tournamentId)
      .map((item) => pending.get(item._id) ?? item);

    if (
      currentTournament?.allowSuperOver &&
      updated.status === "completed" &&
      updated.result === "Match Tied" &&
      !updated.superOverMatchId
    ) {
      const superOver = createSuperOver(updated);
      updated.superOverMatchId = superOver._id;
      pending.set(updated._id, updated);
      pending.set(superOver._id, superOver);
      tournamentMatches.push(superOver);
    }

    const byId = new Map(
      [...tournamentMatches, ...pending.values()].map((item) => [item._id, item]),
    );
    let child = updated;
    while (child.status === "completed" && child.superOverParentId && child.winnerKey) {
      const parent = byId.get(child.superOverParentId);
      if (!parent || parent.result !== "Match Tied") break;
      parent.winnerKey = child.winnerKey;
      pending.set(parent._id, parent);
      child = parent;
    }

    if (currentTournament) {
      const simulated = [...byId.values()].map(
        (item) => pending.get(item._id) ?? item,
      );
      for (const playoff of createAutomaticPlayoffMatches(
        currentTournament,
        simulated,
        teams,
        allPlayers,
      )) {
        pending.set(playoff._id, playoff);
      }
    }

    const superOverDepth = (item: Match) => {
      let depth = 0;
      let parentId = item.superOverParentId;
      const visited = new Set<string>();
      while (parentId && !visited.has(parentId)) {
        visited.add(parentId);
        depth += 1;
        parentId = byId.get(parentId)?.superOverParentId ?? null;
      }
      return depth;
    };
    const persistenceOrder = [...pending.values()].sort(
      (a, b) => superOverDepth(b) - superOverDepth(a),
    );
    for (const item of persistenceOrder) {
      await save("matches", item);
    }
    if (updated._id === matchId) matchRef.current = updated;
    return [...pending.values()].find(
      (item) => item.stage === "superover" && item.superOverParentId === updated._id,
    )?._id ?? null;
  };

  const saveMatch = async (updated: Match): Promise<void> => {
    await save("matches", updated);
    if (updated._id === matchId) matchRef.current = updated;
  };

  const defaultTab: TabType =
    match && match.currentInnings !== match.battingFirst ? "second" : "first";
  const [activeTab, setActiveTab] = useState<TabType>(defaultTab);

  useEffect(() => {
    if (!match) return;
    setActiveTab(
      match.currentInnings !== match.battingFirst ? "second" : "first",
    );
  }, [matchId, match?.currentInnings]); // follow the active innings and reset between matches

  // Score pad stack
  const [padLevelStack, setPadLevelStack] = useState<ScorePadLevel[]>(["main"]);

  // Innings Setup Modal Visibility & Picks
  const [showInningsSetup, setShowInningsSetup] = useState(false);
  const [showBowlerChangeChoice, setShowBowlerChangeChoice] = useState(false);
  const [navigateToScoreAfterSetup, setNavigateToScoreAfterSetup] =
    useState(false);
  const [selectedStrikerId, setSelectedStrikerId] = useState<string | null>(
    null,
  );
  const [selectedNonStrikerId, setSelectedNonStrikerId] = useState<
    string | null
  >(null);
  const [selectedBowlerId, setSelectedBowlerId] = useState<string | null>(null);

  // Card Picker Modal State
  const [showCardPicker, setShowCardPicker] = useState(false);
  const [pickerTitle, setPickerTitle] = useState("Select Player");
  const [pickerOptions, setPickerOptions] = useState<PickerOption[]>([]);
  const [pickerSubOptions, setPickerSubOptions] = useState<PickerOption[]>([]);
  const [pickerRepeatBowlerIds, setPickerRepeatBowlerIds] = useState<Set<string>>(
    new Set(),
  );
  const [pickerSubstituteSide, setPickerSubstituteSide] = useState<
    "batting" | "bowling" | null
  >(null);
  const [pickerSubstituteMode, setPickerSubstituteMode] = useState(false);
  const [isAddingSubstitute, setIsAddingSubstitute] = useState(false);
  const [pickerEndAllOutCallback, setPickerEndAllOutCallback] = useState<
    (() => void) | null
  >(null);
  const [pickerCallback, setPickerCallback] = useState<
    ((id: string) => void) | null
  >(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);

  // Combined Run Out Picker Modal State (matching PWA score.js .runout-picker-modal)
  const [runoutModal, setRunoutModal] = useState<{
    open: boolean;
    isNoBall: boolean;
    outPlayerId: string | null;
    runs: number | null;
  }>({ open: false, isNoBall: false, outPlayerId: null, runs: null });

  // After a run out is saved, ask whether the batter now shown on strike
  // really is. 0 completed runs keeps the strike on timeout; 1+ rotates it.
  const STRIKE_PROMPT_SECONDS = 15;
  const [strikePrompt, setStrikePrompt] = useState<{
    token: number;
    runs: number;
    secondsLeft: number;
  } | null>(null);
  const [strikeLayout, setStrikeLayout] = useState<{
    spot: CSSProperties;
    box: CSSProperties;
  } | null>(null);
  const strikeAfterBowlerRef = useRef<number | null>(null);
  const strikeAnsweringRef = useRef(false);
  const answerStrikePromptRef = useRef<(rotate: boolean) => void>(() => {});
  const pickerCancelRef = useRef<(() => void) | null>(null);
  const matchRef = useRef(match);
  matchRef.current = match;

  const openStrikePrompt = (runs: number) => {
    strikeAnsweringRef.current = false;
    setStrikeLayout(null);
    setStrikePrompt({
      token: Date.now(),
      runs,
      secondsLeft: STRIKE_PROMPT_SECONDS,
    });
  };

  const answerStrikePrompt = async (rotate: boolean) => {
    if (strikeAnsweringRef.current) return;
    strikeAnsweringRef.current = true;
    setStrikePrompt(null);
    setStrikeLayout(null);
    const current = matchRef.current;
    if (!current) {
      strikeAnsweringRef.current = false;
      return;
    }
    const updated = structuredClone(current);
    const team = updated[updated.currentInnings];
    if (!team?.strikerId || !team.nonStrikerId) {
      strikeAnsweringRef.current = false;
      return;
    }
    const innings = updated.currentInnings;
    const previousStrikerId = team.strikerId;
    const previousNonStrikerId = team.nonStrikerId;
    const previousStriker =
      team.batting.find((row) => row.id === previousStrikerId)?.name ?? "Unknown";
    const previousNonStriker =
      team.batting.find((row) => row.id === previousNonStrikerId)?.name ?? "Unknown";
    if (rotate) rotateStrike(team);
    const striker = team.batting.find((row) => row.id === team.strikerId)?.name ?? "Unknown";
    const nonStriker = team.batting.find((row) => row.id === team.nonStrikerId)?.name ?? "Unknown";
    updated.ballEvents = updated.ballEvents ?? [];
    updated.ballEvents.push({
      eventId: createId(),
      kind: "strike_confirmation",
      source: "runout_strike_prompt",
      askedPlayer: previousStriker,
      answer: rotate ? "no" : "yes",
      strikeRotated: rotate,
      previousStriker,
      previousNonStriker,
      striker,
      nonStriker,
      strikerId: team.strikerId,
      nonStrikerId: team.nonStrikerId,
      innings,
      over: Math.floor((team.legalBalls || 0) / 6) + 1,
      ball: null,
      legal: false,
      delivery: false,
      payload: {},
      bowler: team.bowling.find((row) => row.id === team.currentBowlerId)?.name ?? "Unknown",
      sentence: `${previousStriker} is on strike? ${rotate ? "No; strike rotated." : "Yes"}`,
      createdAt: new Date().toISOString(),
    });
    try {
      await saveMatchAndProgress(updated);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to change strike.");
    } finally {
      strikeAnsweringRef.current = false;
    }
  };
  answerStrikePromptRef.current = (rotate: boolean) => {
    void answerStrikePrompt(rotate);
  };

  useEffect(() => {
    if (!strikePrompt) return;
    const token = strikePrompt.token;
    const runs = strikePrompt.runs;
    const deadline = Date.now() + STRIKE_PROMPT_SECONDS * 1000;
    const id = window.setInterval(() => {
      const secondsLeft = Math.ceil((deadline - Date.now()) / 1000);
      if (secondsLeft <= 0) {
        window.clearInterval(id);
        answerStrikePromptRef.current(runs > 0);
        return;
      }
      setStrikePrompt((cur) =>
        cur && cur.token === token ? { ...cur, secondsLeft } : cur,
      );
    }, 250);
    return () => window.clearInterval(id);
  }, [strikePrompt?.token]);

  useEffect(() => {
    if (!strikePrompt) return;
    const place = () => {
      const col = document.querySelector(".live-batters-col");
      if (!col) {
        setStrikeLayout({
          spot: { display: "none" },
          box: { left: "50%", top: "28%", transform: "translateX(-50%)" },
        });
        return;
      }
      col.scrollIntoView({ block: "nearest" });
      const r = col.getBoundingClientRect();
      const pad = 6;
      const boxWidth = 260;
      let left = r.right + pad + 10;
      let top = r.top;
      if (left + boxWidth > window.innerWidth - 8) {
        left = Math.max(8, Math.min(r.left, window.innerWidth - boxWidth - 8));
        top = r.bottom + pad + 10;
      }
      setStrikeLayout({
        spot: {
          top: r.top - pad,
          left: r.left - pad,
          width: r.width + pad * 2,
          height: r.height + pad * 2,
        },
        box: { left, top },
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [strikePrompt?.token]);

  // Wicket limit modal
  const [showWicketLimitModal, setShowWicketLimitModal] = useState(false);
  const [wicketLimitInput, setWicketLimitInput] = useState("");

  // End / Cancel match dialogs
  const [showEndConfirm, setShowEndConfirm] = useState(false);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [showEndInningsOptions, setShowEndInningsOptions] = useState(false);

  // Tied Super Over prompt dialog
  const [createdSuperOverId, setCreatedSuperOverId] = useState<string | null>(
    null,
  );

  // Build Match / Super Over chain for switcher dropdown
  const chain: MatchChainItem[] = useMemo(() => {
    if (!match) return [];
    let root: Match = match;
    const seen = new Set<string>([root._id]);
    while (root.superOverParentId) {
      const parent = matches.find((m) => m._id === root.superOverParentId);
      if (!parent || seen.has(parent._id)) break;
      seen.add(parent._id);
      root = parent;
    }
    const items: MatchChainItem[] = [];
    let cur: Match | undefined = root;
    let index = 0;
    const walkSeen = new Set<string>();
    while (cur && !walkSeen.has(cur._id)) {
      walkSeen.add(cur._id);
      items.push({
        id: cur._id,
        label:
          index === 0
            ? "Match"
            : index === 1
            ? "Super Over"
            : `Super Over ${index}`,
        isCurrent: cur._id === match._id,
      });
      index += 1;
      cur = cur.superOverMatchId
        ? matches.find((m) => m._id === cur!.superOverMatchId)
        : undefined;
    }
    return items;
  }, [match, matches]);

  if (!match) {
    return (
      <div className="players-page tcl-theme">
        <Link
          to="/tcl"
          className="score-page-back-link"
          style={{ marginBottom: "14px", display: "inline-flex" }}
        >
          <i className="fa-solid fa-arrow-left" />
          <span>Back</span>
        </Link>
        <p className="no-players">Match not found.</p>
      </div>
    );
  }

  const currentInningsKey = match.currentInnings;
  const currentTeam = match[currentInningsKey];

  const firstInningsKey = match.battingFirst;
  const secondInningsKey = firstInningsKey === "team1" ? "team2" : "team1";
  const firstInningsTeam = match[firstInningsKey];
  const secondInningsTeam = match[secondInningsKey];

  const playersSet = Boolean(
    currentTeam.strikerId &&
      currentTeam.nonStrikerId &&
      currentTeam.currentBowlerId,
  );

  const liveWicketCap = match.isSuperOver
    ? 2
    : currentTeam.wicketLimit ||
      Math.max(0, (currentTeam.batting || []).length - 1);
  const showRotateStrikeOnLive =
    match.status === "live" && (currentTeam.wickets || 0) >= liveWicketCap;

  const getPlayerImage = (id: string, fallBackImg?: string | null) => {
    const found = allPlayers.find((p) => p._id === id);
    return resolveImage(found?.image || fallBackImg);
  };

  const findSetupPlayer = (id: string | null) => {
    if (!id) return null;
    const activePlayer = [...currentTeam.batting, ...currentTeam.bowling].find(
      (player) => String(player.id) === String(id),
    );
    if (activePlayer) {
      return {
        id: activePlayer.id,
        name: activePlayer.name,
        image: getPlayerImage(activePlayer.id, activePlayer.image),
      };
    }
    const rosterPlayer = allPlayers.find((player) => player._id === id);
    return rosterPlayer
      ? {
          id: rosterPlayer._id,
          name: rosterPlayer.name,
          image: resolveImage(rosterPlayer.image),
        }
      : null;
  };

  const selectedSetupStriker = findSetupPlayer(selectedStrikerId);
  const selectedSetupNonStriker = findSetupPlayer(selectedNonStrikerId);
  const selectedSetupBowler = findSetupPlayer(selectedBowlerId);
  const rosteredPlayerIds = new Set(teams.flatMap((team) => team.players));
  const activeBatterIds = new Set(
    [
      currentTeam.strikerId,
      currentTeam.nonStrikerId,
      ...(showInningsSetup ? [selectedStrikerId, selectedNonStrikerId] : []),
    ].filter((id): id is string => !!id),
  );
  const activeBowlerIds = new Set(
    [
      currentTeam.currentBowlerId,
      ...(showInningsSetup ? [selectedBowlerId] : []),
    ].filter((id): id is string => !!id),
  );

  const getAvailableBatters = (
    excludeId?: string | null,
    includeCurrentBatters = false,
  ): BattingPlayer[] => {
    return currentTeam.batting.filter(
      (b) =>
        ((b.status === "yet_to_bat" &&
          !b.isSubstitute &&
          !b.inSubstitution) ||
          (includeCurrentBatters && b.status === "batting")) &&
        !activeBowlerIds.has(String(b.id)) &&
        (!excludeId || String(b.id) !== String(excludeId)),
    );
  };

  const canChangeBatter = (role: "striker" | "nonStriker") => {
    const id =
      role === "striker" ? currentTeam.strikerId : currentTeam.nonStrikerId;
    if (!id) return true;
    const row = currentTeam.batting.find(
      (player) => String(player.id) === String(id),
    );
    return !!row && row.status === "batting" && !currentTeam.statsAggregated;
  };
  const canEditBatters =
    match.status === "live" &&
    !inningsComplete(match, currentInningsKey) &&
    (canChangeBatter("striker") || canChangeBatter("nonStriker"));
  const canEditBowler =
    match.status === "live" &&
    !inningsComplete(match, currentInningsKey) &&
    !currentTeam.statsAggregated &&
    !!currentTeam.currentBowlerId;
  const canFixWrongBowler = () => {
    const base = currentTeam.overBowlerBase;
    return !!(
      currentTeam.overStarted &&
      !currentTeam.statsAggregated &&
      base &&
      base.over === Math.floor((currentTeam.legalBalls || 0) / 6) &&
      String(base.bowlerId) === String(currentTeam.currentBowlerId)
    );
  };

  const getSubstitutePlayers = (
    side: "batting" | "bowling",
    excludeId?: string | null,
    allowWrongBowler = false,
  ): PickerOption[] => {
    const activeMatch = matchRef.current ?? match;
    const inningsTeam = activeMatch[activeMatch.currentInnings];
    let candidateIds: string[];
    if (activeMatch.isTemporary) {
      candidateIds = [...rosteredPlayerIds];
    } else {
      const playingTeamIds = new Set(
        [activeMatch.team1TeamId, activeMatch.team2TeamId].filter(
          (id): id is string => !!id,
        ),
      );
      const reserveTeams = teams.filter((team) => !playingTeamIds.has(team._id));
      if (reserveTeams.length !== 1) return [];
      const playingIds = new Set(
        (["team1", "team2"] as const).flatMap((key) => [
          ...activeMatch[key].batting.map((player) => player.id),
          ...activeMatch[key].bowling.map((player) => player.id),
        ]),
      );
      candidateIds = reserveTeams[0].players.filter((id) => !playingIds.has(id));
    }

    const candidates = new Map<string, PickerOption>();
    candidateIds.forEach((id) => {
      const player = allPlayers.find((item) => item._id === id);
      if (player) {
        candidates.set(id, {
          id,
          name: player.name,
          image: player.image,
        });
      }
    });
    (["team1", "team2"] as const).forEach((key) => {
      [...activeMatch[key].batting, ...activeMatch[key].bowling].forEach((player) => {
        if (player.isSubstitute || player.inSubstitution) {
          candidates.set(String(player.id), {
            id: String(player.id),
            name: player.name,
            image: player.image,
          });
        }
      });
    });
    if (side === "batting") {
      inningsTeam.batting
        .filter((player) => player.status === "out" && !player.isSubstitute)
        .forEach((player) => {
          candidates.set(String(player.id), {
            id: String(player.id),
            name: player.name,
            image: player.image,
          });
        });
    } else {
      inningsTeam.bowling
        .filter(
          (player) =>
            !player.isSubstitute &&
            !player.wrongBowlerOnly &&
            player.balls >= 6 &&
            String(player.id) !== String(inningsTeam.currentBowlerId),
        )
        .forEach((player) => {
          candidates.set(String(player.id), {
            id: String(player.id),
            name: player.name,
            image: player.image,
          });
        });
    }

    const activeIds = new Set([
      inningsTeam.strikerId,
      inningsTeam.nonStrikerId,
      inningsTeam.currentBowlerId,
      ...(showInningsSetup
        ? [selectedStrikerId, selectedNonStrikerId, selectedBowlerId]
        : []),
    ].filter((id): id is string => !!id));
    return [...candidates.values()].filter((player) => {
      const id = String(player.id);
      if (id === excludeId || activeIds.has(id)) return false;

      const battingRow = inningsTeam.batting.find(
        (row) => String(row.id) === id,
      );
      const bowlingRow = inningsTeam.bowling.find(
        (row) => String(row.id) === id,
      );
      if (side === "batting" && battingRow && !["yet_to_bat", "out"].includes(battingRow.status)) {
        return false;
      }
      if (side === "bowling" && battingRow?.status === "batting") return false;
      if (side === "bowling" && !allowWrongBowler && bowlingRow?.wrongBowlerOnly) {
        return false;
      }

      if (activeMatch.isTemporary) {
        const knownRows = (["team1", "team2"] as const).flatMap((key) => [
          ...activeMatch[key].batting,
          ...activeMatch[key].bowling,
        ]).filter((row) => String(row.id) === id);
        const isSubstitute = knownRows.some(
          (row) => row.isSubstitute || row.inSubstitution,
        );
        if (knownRows.length && !isSubstitute) {
          const alreadyAvailable =
            side === "batting"
              ? battingRow?.status === "yet_to_bat" || battingRow?.status === "out"
              : !!bowlingRow;
          if (!alreadyAvailable) return false;
        }
      }
      return true;
    });
  };

  const addSubstituteToMatch = (
    updated: Match,
    playerId: string,
    side: "batting" | "bowling",
  ): boolean => {
    const inningsTeam = updated[updated.currentInnings];
    const otherKey =
      updated.currentInnings === "team1" ? "team2" : "team1";
    const otherTeam = updated[otherKey];
    const existingRows = (["team1", "team2"] as const).flatMap((key) => [
      ...updated[key].batting,
      ...updated[key].bowling,
    ]);
    const player =
      allPlayers.find((item) => item._id === playerId) ??
      existingRows.find((item) => String(item.id) === playerId);
    if (!player) throw new Error("The selected substitute could not be found.");

    let changed = false;
    let battingRow: BattingPlayer | undefined;
    let bowlingRow: BowlingPlayer | undefined;
    if (side === "batting") {
      battingRow = inningsTeam.batting.find(
        (row) => String(row.id) === playerId,
      );
      if (battingRow?.status === "out") {
        battingRow.status = "yet_to_bat";
        battingRow.dismissalText = null;
        battingRow.battingOrder = null;
        battingRow.inSubstitution = true;
        battingRow.reentryEligible = false;
        battingRow.reentryWaitForId = null;
        battingRow.outCount = (battingRow.outCount || 0) + 1;
        battingRow.inningsCount = (battingRow.inningsCount || 1) + 1;
        inningsTeam.wicketLimit =
          (inningsTeam.wicketLimit ||
            Math.max(0, inningsTeam.batting.length - 1)) + 1;
        changed = true;
      } else if (battingRow && battingRow.status !== "yet_to_bat") {
        throw new Error("That player is already batting.");
      } else if (!battingRow) {
        battingRow = {
          id: playerId,
          name: player.name,
          image: player.image || null,
          runs: 0,
          balls: 0,
          dots: 0,
          fours: 0,
          sixes: 0,
          status: "yet_to_bat",
          dismissalText: null,
          battingOrder: null,
          isSubstitute: true,
          inSubstitution: true,
          inningsCount: 1,
          outCount: 0,
          reentryEligible: false,
          reentryWaitForId: null,
        };
        inningsTeam.batting.push(battingRow);
        if (inningsTeam.wicketLimit) inningsTeam.wicketLimit += 1;
        changed = true;
      }

      if (
        !otherTeam.bowling.some((row) => String(row.id) === playerId)
      ) {
        bowlingRow = {
          id: playerId,
          name: player.name,
          image: player.image || null,
          balls: 0,
          noBalls: 0,
          wideRuns: 0,
          dots: 0,
          overs: 0,
          maidens: 0,
          runs: 0,
          wickets: 0,
          wicketStreak: 0,
          hatTrick: false,
          isSubstitute: true,
          inSubstitution: true,
        };
        otherTeam.bowling.push(bowlingRow);
        changed = true;
      }
    } else {
      bowlingRow = inningsTeam.bowling.find(
        (row) => String(row.id) === playerId,
      );
      if (!bowlingRow) {
        bowlingRow = {
          id: playerId,
          name: player.name,
          image: player.image || null,
          balls: 0,
          noBalls: 0,
          wideRuns: 0,
          dots: 0,
          overs: 0,
          maidens: 0,
          runs: 0,
          wickets: 0,
          wicketStreak: 0,
          hatTrick: false,
          isSubstitute: true,
          inSubstitution: true,
        };
        inningsTeam.bowling.push(bowlingRow);
        changed = true;
      }
      if (!otherTeam.batting.some((row) => String(row.id) === playerId)) {
        battingRow = {
          id: playerId,
          name: player.name,
          image: player.image || null,
          runs: 0,
          balls: 0,
          dots: 0,
          fours: 0,
          sixes: 0,
          status: "yet_to_bat",
          dismissalText: null,
          battingOrder: null,
          isSubstitute: true,
          inSubstitution: true,
          inningsCount: 1,
          outCount: 0,
          reentryEligible: false,
          reentryWaitForId: null,
        };
        otherTeam.batting.push(battingRow);
        changed = true;
      }
    }

    if (!changed) return false;

    const snapshots = [
      ...(updated.lastBallSnapshots || []),
      ...(updated.redoBallSnapshots || []),
    ];
    snapshots.forEach((snapshot) => {
      const snapshotTeam = snapshot[updated.currentInnings];
      const snapshotOtherTeam = snapshot[otherKey];
      if (side === "batting" && battingRow) {
        if (
          !snapshotTeam.batting.some(
            (row) => String(row.id) === playerId,
          )
        ) {
          snapshotTeam.batting.push({ ...battingRow });
          if (snapshotTeam.wicketLimit) snapshotTeam.wicketLimit += 1;
        }
        if (
          bowlingRow &&
          !snapshotOtherTeam.bowling.some(
            (row) => String(row.id) === playerId,
          )
        ) {
          snapshotOtherTeam.bowling.push({ ...bowlingRow });
        }
      } else if (side === "bowling" && bowlingRow) {
        if (
          !snapshotTeam.bowling.some(
            (row) => String(row.id) === playerId,
          )
        ) {
          snapshotTeam.bowling.push({ ...bowlingRow });
        }
        if (
          battingRow &&
          !snapshotOtherTeam.batting.some(
            (row) => String(row.id) === playerId,
          )
        ) {
          snapshotOtherTeam.batting.push({ ...battingRow });
        }
      }
    });
    return true;
  };

  const markSubstitutionStatus = (
    updated: Match,
    playerId: string,
    inSubstitution: boolean,
  ) => {
    (["team1", "team2"] as const).forEach((key) => {
      [...updated[key].batting, ...updated[key].bowling]
        .filter((row) => String(row.id) === playerId)
        .forEach((row) => {
          row.inSubstitution = inSubstitution;
        });
    });
  };

  const getAvailableBowlers = (): BowlingPlayer[] => {
    return currentTeam.bowling.filter(
      (b) =>
        !b.isSubstitute &&
        !b.inSubstitution &&
        !b.wrongBowlerOnly &&
        b.balls < 6 &&
        String(b.id) !== String(currentTeam.currentBowlerId) &&
        !activeBatterIds.has(String(b.id)),
    );
  };

  const closeCardPicker = () => {
    setShowCardPicker(false);
    setPickerSubstituteMode(false);
    setPickerSubstituteSide(null);
    setPickerRepeatBowlerIds(new Set());
    setPickerEndAllOutCallback(null);
    const cancel = pickerCancelRef.current;
    pickerCancelRef.current = null;
    cancel?.();
  };

  const openCardPicker = (
    title: string,
    options: PickerOption[],
    onSelect: (id: string) => void,
    subOptions: PickerOption[] = [],
    substituteSide?: "batting" | "bowling",
    onCancel?: () => void,
    onEndAllOut?: () => void,
    repeatBowlerIds: string[] = [],
  ) => {
    pickerCancelRef.current = onCancel ?? null;
    setPickerTitle(title);
    setPickerOptions(options);
    const optionIds = new Set(options.map((option) => String(option.id)));
    const uniqueSubOptions = subOptions.filter(
      (option, index) =>
        !optionIds.has(String(option.id)) &&
        subOptions.findIndex(
          (other) => String(other.id) === String(option.id),
        ) === index,
    );
    setPickerSubOptions(uniqueSubOptions);
    setPickerRepeatBowlerIds(new Set(repeatBowlerIds));
    setPickerSubstituteSide(
      uniqueSubOptions.length > 0 ? substituteSide ?? null : null,
    );
    setPickerSubstituteMode(false);
    setPickerEndAllOutCallback(() => onEndAllOut ?? null);
    setPickerCallback(() => onSelect);
    setSelectedCardId(null);
    setShowCardPicker(true);
  };

  const addSelectedSubstitute = async () => {
    if (!selectedCardId || !pickerCallback || !pickerSubstituteSide) return;
    const id = selectedCardId;
    const callback = pickerCallback;
    const updated = structuredClone(matchRef.current ?? match);
    try {
      setIsAddingSubstitute(true);
      if (addSubstituteToMatch(updated, id, pickerSubstituteSide)) {
        await saveMatch(updated);
      }
      pickerCancelRef.current = null;
      setPickerSubstituteMode(false);
      setPickerSubstituteSide(null);
      setPickerEndAllOutCallback(null);
      setShowCardPicker(false);
      callback(id);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to add substitute.");
    } finally {
      setIsAddingSubstitute(false);
    }
  };

  const openBowlerChangePicker = (wrongBowler: boolean) => {
    const activeTeam = (matchRef.current ?? match)[currentInningsKey];
    const substituteOptions = getSubstitutePlayers(
      "bowling",
      undefined,
      wrongBowler,
    );
    const repeatBowlerIds = substituteOptions
      .filter((option) => {
        const row = activeTeam.bowling.find(
          (bowler) => String(bowler.id) === String(option.id),
        );
        return !!row && row.balls >= 6;
      })
      .map((option) => String(option.id));
    const repeatIds = new Set(repeatBowlerIds);
    openCardPicker(
      wrongBowler ? "Wrong Bowler: Pick Correct Bowler" : "Change Bowler",
      getAvailableBowlers().filter(
        (bowler) =>
          String(bowler.id) !== String(activeTeam.currentBowlerId),
      ).map((bowler) => ({
        id: bowler.id,
        name: bowler.name,
        image: bowler.image,
      })),
      async (bowlerId) => {
        const updated = structuredClone(matchRef.current ?? match);
        const innings = updated.currentInnings;
        const team = updated[innings];
        const previousId = team.currentBowlerId;
        const previous = team.bowling.find(
          (bowler) => String(bowler.id) === String(previousId),
        );
        const replacement = team.bowling.find(
          (bowler) => String(bowler.id) === String(bowlerId),
        );
        if (!previousId || !previous || !replacement || previousId === bowlerId) {
          alert("The selected bowler can no longer be changed.");
          return;
        }
        if (replacement.wrongBowlerOnly && !wrongBowler) {
          alert("This bowler is available only for a wrong-bowler correction.");
          return;
        }
        if (
          !wrongBowler &&
          replacement.balls >= 6 &&
          !repeatIds.has(String(bowlerId))
        ) {
          alert("Select a used bowler from the substitute players list to repeat them.");
          return;
        }

        const previousName = previous.name;
        const replacementName = replacement.name;
        if (wrongBowler) {
          if (
            team.statsAggregated ||
            !transferBowlerSpell(team, previousId, bowlerId)
          ) {
            alert("The wrong bowler can only be fixed while the over is running.");
            return;
          }
          previous.inSubstitution = true;
          previous.wrongBowlerOnly = true;
          replacement.inSubstitution = false;
          replacement.wrongBowlerOnly = false;
          markSubstitutionStatus(updated, previousId, true);
          markSubstitutionStatus(updated, bowlerId, false);

          const over = Math.floor((team.legalBalls || 0) / 6) + 1;
          const retargetEvents = (target: Match) => {
            (target.ballEvents || []).forEach((event) => {
              if (
                event.innings !== innings ||
                event.over !== over ||
                event.bowler !== previousName
              ) {
                return;
              }
              event.bowler = replacementName;
              event.sentence = event.sentence
                .split(previousName)
                .join(replacementName);
            });
          };
          retargetEvents(updated);
          (updated.lastBallSnapshots || []).forEach((snapshot) => {
            const snapshotTeam = snapshot[innings];
            transferBowlerSpell(snapshotTeam, previousId, bowlerId);
            if (String(snapshotTeam.currentBowlerId) === String(previousId)) {
              snapshotTeam.currentBowlerId = bowlerId;
            }
            if (
              String(snapshotTeam.currentOverBowlerId) === String(previousId)
            ) {
              snapshotTeam.currentOverBowlerId = bowlerId;
            }
            if (
              snapshotTeam.overBowlerBase &&
              String(snapshotTeam.overBowlerBase?.bowlerId) ===
              String(previousId)
            ) {
              snapshotTeam.overBowlerBase.bowlerId = String(bowlerId);
            }
            snapshotTeam.bowling.forEach((bowler) => {
              if (String(bowler.id) === String(previousId)) {
                bowler.inSubstitution = true;
                bowler.wrongBowlerOnly = true;
              } else if (String(bowler.id) === String(bowlerId)) {
                bowler.inSubstitution = false;
                bowler.wrongBowlerOnly = false;
              }
            });
            markSubstitutionStatus(snapshot, previousId, true);
            markSubstitutionStatus(snapshot, bowlerId, false);
            retargetEvents(snapshot);
          });
        } else {
          if (team.overStarted) {
            if (!team.currentOverBowlerId) {
              team.currentOverBowlerId = previousId;
            }
            team.overSplit = true;
            updated.ballEvents = [
              ...(updated.ballEvents || []),
              {
                eventId: createId(),
                kind: "bowler_change",
                source: "bowler_change",
                innings,
                over: Math.floor((team.legalBalls || 0) / 6) + 1,
                ball: null,
                legal: false,
                delivery: false,
                payload: {},
                striker:
                  team.batting.find(
                    (row) => String(row.id) === String(team.strikerId),
                  )?.name ?? "Unknown",
                nonStriker:
                  team.batting.find(
                    (row) => String(row.id) === String(team.nonStrikerId),
                  )?.name ?? "Unknown",
                previousBowler: previousName,
                bowler: replacementName,
                sentence: `${previousName} (bowler) is changed to ${replacementName} (bowler)`,
                createdAt: new Date().toISOString(),
              },
            ];
          } else if (
            team.legalBalls % 6 === 0 &&
            !inningsComplete(updated, innings)
          ) {
            team.currentOverBalls = [];
          }
          team.currentBowlerId = bowlerId;
          previous.inSubstitution = true;
          previous.wrongBowlerOnly = false;
          replacement.inSubstitution = false;
          replacement.wrongBowlerOnly = false;
          markSubstitutionStatus(updated, previousId, true);
          markSubstitutionStatus(updated, bowlerId, false);
        }
        updated.redoBallSnapshots = [];
        try {
          await saveMatch(updated);
        } catch (err: unknown) {
          alert(err instanceof Error ? err.message : "Failed to change bowler.");
        }
      },
      substituteOptions,
      "bowling",
      undefined,
      undefined,
      repeatBowlerIds,
    );
  };

  const handleRequestBowlerChange = () => {
    if (!canEditBowler) return;
    if (currentTeam.overStarted) {
      setShowBowlerChangeChoice(true);
    } else {
      openBowlerChangePicker(false);
    }
  };

  const handleOpenInningsSetup = (goToScoreAfter = false) => {
    setSelectedStrikerId(currentTeam.strikerId);
    setSelectedNonStrikerId(currentTeam.nonStrikerId);
    setSelectedBowlerId(currentTeam.currentBowlerId);
    setNavigateToScoreAfterSetup(goToScoreAfter);
    setShowInningsSetup(true);
  };

  const handleSaveInningsSetup = async () => {
    if (!selectedStrikerId || !selectedNonStrikerId || !selectedBowlerId) {
      alert("Please select Striker, Non-Striker, and Bowler.");
      return;
    }
    if (selectedStrikerId === selectedNonStrikerId) {
      alert("Striker and Non-Striker must be different players.");
      return;
    }
    if (
      selectedBowlerId === selectedStrikerId ||
      selectedBowlerId === selectedNonStrikerId
    ) {
      alert("The bowler cannot also be batting at the crease.");
      return;
    }

    const updated = structuredClone(matchRef.current ?? match);
    const team = updated[currentInningsKey];
    const batterChangeEvents: BallEvent[] = [];
    const recordBatterChange = (
      previousId: string | null,
      nextId: string,
      role: "striker" | "non-striker",
    ) => {
      if (!previousId || previousId === nextId) return;
      const previousBatter =
        team.batting.find((row) => row.id === previousId)?.name ??
        allPlayers.find((player) => player._id === previousId)?.name ??
        "Unknown";
      const batter =
        team.batting.find((row) => row.id === nextId)?.name ??
        allPlayers.find((player) => player._id === nextId)?.name ??
        "Unknown";
      batterChangeEvents.push({
        eventId: createId(),
        kind: "batter_change",
        source: "set_players",
        role,
        previousBatter,
        batter,
        innings: currentInningsKey,
        over: Math.floor((team.legalBalls || 0) / 6) + 1,
        ball: null,
        legal: false,
        delivery: false,
        payload: {},
        striker: team.batting.find((row) => row.id === team.strikerId)?.name ?? "Unknown",
        nonStriker: team.batting.find((row) => row.id === team.nonStrikerId)?.name ?? "Unknown",
        bowler: team.bowling.find((row) => row.id === team.currentBowlerId)?.name ?? "Unknown",
        sentence: `${previousBatter} (batter) is changed to ${batter} (batter)`,
        createdAt: new Date().toISOString(),
      });
    };
    const previousStrikerId = team.strikerId;
    const previousNonStrikerId = team.nonStrikerId;
    const nextBatterIds = new Set(
      [selectedStrikerId, selectedNonStrikerId].map(String),
    );
    const batterChanges = [
      {
        previousId: previousStrikerId,
        nextId: selectedStrikerId,
        role: "striker" as const,
      },
      {
        previousId: previousNonStrikerId,
        nextId: selectedNonStrikerId,
        role: "non-striker" as const,
      },
    ].filter(
      (change) =>
        !!change.previousId &&
        String(change.previousId) !== String(change.nextId) &&
        !nextBatterIds.has(String(change.previousId)),
    );
    batterChanges.forEach((change) =>
      recordBatterChange(change.previousId, change.nextId, change.role),
    );

    const ensureBatterInTeam = (id: string) => {
      let b = team.batting.find((x) => String(x.id) === String(id));
      if (!b) {
        const p = allPlayers.find((x) => x._id === id);
        if (p) {
          b = {
            id: p._id,
            name: p.name,
            image: p.image || null,
            runs: 0,
            balls: 0,
            dots: 0,
            fours: 0,
            sixes: 0,
            status: "yet_to_bat",
            dismissalText: null,
            battingOrder: null,
            isSubstitute: true,
            inSubstitution: true,
            inningsCount: 1,
            outCount: 0,
            reentryEligible: false,
            reentryWaitForId: null,
          };
          team.batting.push(b);
        }
      }
    };

    const ensureBowlerInTeam = (id: string) => {
      let bw = team.bowling.find((x) => String(x.id) === String(id));
      if (!bw) {
        const p = allPlayers.find((x) => x._id === id);
        if (p) {
          bw = {
            id: p._id,
            name: p.name,
            image: p.image || null,
            balls: 0,
            noBalls: 0,
            wideRuns: 0,
            dots: 0,
            overs: 0,
            maidens: 0,
            runs: 0,
            wickets: 0,
            wicketStreak: 0,
            hatTrick: false,
            isSubstitute: true,
            inSubstitution: true,
          };
          team.bowling.push(bw);
        }
      }
    };

    ensureBatterInTeam(selectedStrikerId);
    ensureBatterInTeam(selectedNonStrikerId);
    ensureBowlerInTeam(selectedBowlerId);

    const batterScoreTransfers = batterChanges.flatMap((change) => {
      const previous = change.previousId
        ? team.batting.find(
            (row) => String(row.id) === String(change.previousId),
          )
        : null;
      const replacement = team.batting.find(
        (row) => String(row.id) === String(change.nextId),
      );
      if (
        !previous ||
        !replacement ||
        (!(previous.runs > 0) && !(previous.balls > 0))
      ) {
        return [];
      }
      return [{
        fromId: String(previous.id),
        fromName: previous.name,
        toId: String(replacement.id),
        toName: replacement.name,
      }];
    });

    for (const change of batterChanges) {
      const previousId = change.previousId;
      if (!previousId) continue;
      const previous = team.batting.find(
        (row) => String(row.id) === String(previousId),
      );
      const replacement = team.batting.find(
        (row) => String(row.id) === String(change.nextId),
      );
      if (
        !previous ||
        !replacement ||
        previous.status !== "batting" ||
        !["yet_to_bat", "batting"].includes(replacement.status)
      ) {
        alert("The selected batter can no longer be changed.");
        return;
      }
      const previousBattingOrder = previous.battingOrder;
      if ((previous.runs || 0) > 0 || (previous.balls || 0) > 0) {
        if (!transferBatter(team, previousId, change.nextId)) {
          alert("Could not move the batter's score to the selected player.");
          return;
        }
      } else {
        previous.status = "yet_to_bat";
        previous.inSubstitution = true;
        previous.battingOrder = null;
        if (replacement.status === "yet_to_bat") {
          const used = team.batting
            .map((row) => row.battingOrder)
            .filter((order): order is number => order != null);
          replacement.status = "batting";
          replacement.inSubstitution = false;
          replacement.battingOrder ??=
            previousBattingOrder ?? (used.length ? Math.max(...used) + 1 : 1);
        }
      }
      markSubstitutionStatus(updated, previousId, true);
      markSubstitutionStatus(updated, change.nextId, false);
    }

    team.strikerId = selectedStrikerId;
    team.nonStrikerId = selectedNonStrikerId;
    for (const id of [selectedStrikerId, selectedNonStrikerId]) {
      const batter = team.batting.find(
        (row) => String(row.id) === String(id),
      );
      if (!batter || !["yet_to_bat", "batting"].includes(batter.status)) {
        alert("Select batters who are available to play.");
        return;
      }
      if (batter.status === "yet_to_bat") {
        batter.status = "batting";
        batter.inSubstitution = false;
        if (batter.battingOrder == null) {
          const used = team.batting
            .map((row) => row.battingOrder)
            .filter((order): order is number => order != null);
          batter.battingOrder = used.length ? Math.max(...used) + 1 : 1;
        }
      }
      markSubstitutionStatus(updated, id, false);
    }

    const previousBowlerId = team.currentBowlerId;
    if (previousBowlerId && previousBowlerId !== selectedBowlerId) {
      if (!team.overStarted || !transferBowlerSpell(team, previousBowlerId, selectedBowlerId)) {
        team.currentBowlerId = selectedBowlerId;
      }
      markSubstitutionStatus(updated, previousBowlerId, true);
      markSubstitutionStatus(updated, selectedBowlerId, false);
    } else {
      team.currentBowlerId = selectedBowlerId;
    }

    updated.ballEvents = [...(updated.ballEvents || []), ...batterChangeEvents];
    for (const transfer of batterScoreTransfers) {
      [...(updated.lastBallSnapshots || []), ...(updated.redoBallSnapshots || [])]
        .forEach((snapshot) => {
          transferBatter(
            snapshot[currentInningsKey],
            transfer.fromId,
            transfer.toId,
          );
        });

      const escapedName = transfer.fromName.replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&",
      );
      const namePattern = new RegExp(
        `(?<![\\p{L}\\p{N}_])${escapedName}(?![\\p{L}\\p{N}_])`,
        "gu",
      );
      (updated.ballEvents || []).forEach((event) => {
        if (
          event.innings !== currentInningsKey ||
          (event.striker !== transfer.fromName &&
            event.nonStriker !== transfer.fromName)
        ) {
          return;
        }
        if (event.striker === transfer.fromName) {
          event.striker = transfer.toName;
        }
        if (event.nonStriker === transfer.fromName) {
          event.nonStriker = transfer.toName;
        }
        event.sentence = event.sentence.replace(
          namePattern,
          () => transfer.toName,
        );
        if (String(event.payload.newBatsmanId) === transfer.fromId) {
          event.payload.newBatsmanId = transfer.toId;
        }
        if (String(event.payload.outPlayerId) === transfer.fromId) {
          event.payload.outPlayerId = transfer.toId;
        }
      });
    }
    try {
      await saveMatch(updated);
      setShowInningsSetup(false);
      if (navigateToScoreAfterSetup && !scorerMode) {
        setNavigateToScoreAfterSetup(false);
        navigate(`/tcl/matches/${match._id}/score`);
      }
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to set players.");
    }
  };

  // Prompt next over bowler when an over completes
  const promptNextOverBowler = (updatedMatch: Match, prevOverBowlerId: string | null) => {
    const inningsTeam = updatedMatch[updatedMatch.currentInnings];
    const allBowlers = inningsTeam.bowling || [];
    const substituteOptions = getSubstitutePlayers("bowling");
    const primaryBowlers = allBowlers.filter(
      (b) =>
        !b.isSubstitute &&
        !b.inSubstitution &&
        !b.wrongBowlerOnly &&
        b.balls < 6 &&
        String(b.id) !== String(prevOverBowlerId),
    );
    const repeatOptions = allBowlers
      .filter((b) => String(b.id) === String(prevOverBowlerId))
      .map((b) => ({ id: b.id, name: `${b.name} (Repeat)`, image: b.image }));

    const pickerSubstitutes = [...repeatOptions, ...substituteOptions];
    if (!primaryBowlers.length && !pickerSubstitutes.length) {
      const runs = strikeAfterBowlerRef.current;
      strikeAfterBowlerRef.current = null;
      if (runs != null) openStrikePrompt(runs);
      return;
    }

    const pendingStrikeRuns = strikeAfterBowlerRef.current;
    openCardPicker(
      "Select Next Over's Bowler",
      primaryBowlers.map((b) => ({ id: b.id, name: b.name, image: b.image })),
      async (bowlerId) => {
        strikeAfterBowlerRef.current = null;
        const latestMatch =
          matchRef.current?._id === updatedMatch._id
            ? matchRef.current
            : updatedMatch;
        const nextUpdated = structuredClone(latestMatch);
        const nextTeam = nextUpdated[nextUpdated.currentInnings];
        if (!nextTeam.bowling.some((row) => row.id === bowlerId)) {
          const player = allPlayers.find((row) => row._id === bowlerId);
          if (player) {
            nextTeam.bowling.push({
              id: player._id,
              name: player.name,
              image: player.image ?? null,
              balls: 0,
              noBalls: 0,
              wideRuns: 0,
              dots: 0,
              overs: 0,
              maidens: 0,
              runs: 0,
              wickets: 0,
              wicketStreak: 0,
              hatTrick: false,
              isSubstitute: true,
            });
          }
        }
        nextTeam.currentBowlerId = bowlerId;
        await saveMatch(nextUpdated);
        if (pendingStrikeRuns != null) openStrikePrompt(pendingStrikeRuns);
      },
      pickerSubstitutes,
      "bowling",
      () => {
        const runs = strikeAfterBowlerRef.current;
        strikeAfterBowlerRef.current = null;
        if (runs != null) openStrikePrompt(runs);
      },
    );
  };

  // Dispatch ball action
  const handleScoreBall = async (body: Record<string, unknown>) => {
    const previousSnapshot = structuredClone(matchRef.current ?? match);
    const updated = structuredClone(matchRef.current ?? match);
    const prevInnings = updated.currentInnings;
    const prevOverBowlerId = updated[prevInnings].currentBowlerId;
    const beforeTeam = structuredClone(updated[prevInnings]);

    const ensureSub = (id: unknown, role: "batting" | "bowling") => {
      if (!id) return;
      const targetTeam = updated[prevInnings];
      if (role === "batting") {
        if (!targetTeam.batting.some((r) => String(r.id) === String(id))) {
          const p = allPlayers.find((x) => x._id === String(id));
          if (p) {
            targetTeam.batting.push({
              id: p._id,
              name: p.name,
              image: p.image || null,
              runs: 0,
              balls: 0,
              dots: 0,
              fours: 0,
              sixes: 0,
              status: "yet_to_bat",
              dismissalText: null,
              battingOrder: null,
              isSubstitute: true,
            });
          }
        }
      } else if (
        !targetTeam.bowling.some((r) => String(r.id) === String(id))
      ) {
        const p = allPlayers.find((x) => x._id === String(id));
        if (p) {
          targetTeam.bowling.push({
            id: p._id,
            name: p.name,
            image: p.image || null,
            balls: 0,
            noBalls: 0,
            wideRuns: 0,
            dots: 0,
            overs: 0,
            maidens: 0,
            runs: 0,
            wickets: 0,
            wicketStreak: 0,
            hatTrick: false,
            isSubstitute: true,
          });
        }
      }
    };
    ensureSub(body.newBatsmanId, "batting");
    ensureSub(body.fielderId, "bowling");

    const res = applyBall(updated, prevInnings, body);
    if (!res.ok) {
      alert(res.error || "Invalid ball action");
      return;
    }

    const ev = recordBallEvent(prevInnings, beforeTeam, body);
    updated.ballEvents.push(ev);

    updated.lastBallSnapshots = [
      ...(previousSnapshot.lastBallSnapshots || []).slice(-5),
      {
        ...previousSnapshot,
        lastBallSnapshots: [],
        redoBallSnapshots: [],
      },
    ];
    updated.redoBallSnapshots = [];

    try {
      const newSuperOverId = await saveMatchAndProgress(updated);
      if (newSuperOverId) setCreatedSuperOverId(newSuperOverId);
      setPadLevelStack(["main"]);

      // If over just ended and match/innings continues, prompt for next bowler.
      // A run out then asks whether the batter shown on strike really is.
      const overJustEnded =
        updated.status === "live" &&
        updated.currentInnings === prevInnings &&
        ev.legal &&
        updated[prevInnings].legalBalls > 0 &&
        updated[prevInnings].legalBalls % 6 === 0;
      const isRunout = body.type === "out" && body.outType === "runout";
      const teamAfter = updated[prevInnings];
      const canAskStrike =
        isRunout &&
        updated.status === "live" &&
        updated.currentInnings === prevInnings &&
        !inningsComplete(updated, prevInnings) &&
        !!teamAfter.strikerId &&
        !!teamAfter.nonStrikerId;
      const runoutRuns = Math.max(0, Number(body.runoutRuns || 0));
      if (overJustEnded) {
        strikeAfterBowlerRef.current = canAskStrike ? runoutRuns : null;
        promptNextOverBowler(updated, prevOverBowlerId);
      } else if (canAskStrike) {
        openStrikePrompt(runoutRuns);
      }
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to save ball.");
    }
  };

  const currentPadLevel = padLevelStack[padLevelStack.length - 1];
  const pushPadLevel = (level: ScorePadLevel) =>
    setPadLevelStack((s) => [...s, level]);
  const popPadLevel = () =>
    setPadLevelStack((s) => (s.length > 1 ? s.slice(0, -1) : s));

  const submitDirect = (body: Record<string, unknown>) => {
    void handleScoreBall(body);
  };

  const newBatsmanRequired = (isLegalBall: boolean): boolean => {
    const eligible = currentTeam.batting.filter(
      (p) => p.status === "yet_to_bat" && !p.isSubstitute && !p.inSubstitution,
    );
    const inningsEndingBall =
      isLegalBall && currentTeam.legalBalls + 1 >= match.overs * 6;
    const wicketCap = match.isSuperOver
      ? 2
      : currentTeam.wicketLimit ||
        Math.max(0, currentTeam.batting.length - 1);
    const wicketWouldAllOut = (currentTeam.wickets || 0) + 1 >= wicketCap;
    return (
      (eligible.length > 0 || match.isTemporary === true) &&
      !inningsEndingBall &&
      (match.isTemporary === true || !wicketWouldAllOut)
    );
  };

  const pickNewBatsman = (
    onPicked: (newBatsmanId: string | null) => void,
    isLegalBall = true,
  ) => {
    const wicketCap = match.isSuperOver
      ? 2
      : currentTeam.wicketLimit ||
        Math.max(0, currentTeam.batting.length - 1);
    const wicketWouldAllOut =
      !match.isTemporary &&
      (currentTeam.wickets || 0) + 1 >= wicketCap;
    const substituteBatters = getSubstitutePlayers("batting");
    if (wicketWouldAllOut && substituteBatters.length > 0) {
      openCardPicker(
        "Choose Substitute Replacement",
        [],
        (id) => onPicked(id),
        substituteBatters,
        "batting",
        undefined,
        () => onPicked(null),
      );
      return;
    }

    if (!newBatsmanRequired(isLegalBall)) {
      onPicked(null);
      return;
    }
    const batters = getAvailableBatters();
    const subBatters = substituteBatters;
    if (!batters.length && !subBatters.length) {
      onPicked(null);
      return;
    }
    openCardPicker(
      "New Batsman",
      batters.map((b) => ({ id: b.id, name: b.name, image: b.image })),
      (id) => onPicked(id),
      subBatters,
      "batting",
    );
  };

  const handleOpenRunoutModal = (isNoBall: boolean) => {
    setRunoutModal({
      open: true,
      isNoBall,
      outPlayerId: null,
      runs: null,
    });
  };

  const handleSubmitRunoutModal = () => {
    if (!runoutModal.outPlayerId || runoutModal.runs == null) {
      alert("Select who got run out and how many runs they got.");
      return;
    }
    const outId = runoutModal.outPlayerId;
    const runs = runoutModal.runs;
    const isNoBall = runoutModal.isNoBall;
    setRunoutModal({ open: false, isNoBall: false, outPlayerId: null, runs: null });
    setPadLevelStack(["main"]);

    // Fielder is filled later from the fielder record button. A no-ball
    // run out still counts as a legal ball in this scorer, same as the PWA.
    pickNewBatsman((newId) => {
      void handleScoreBall({
        type: "out",
        outType: "runout",
        outPlayerId: outId,
        fielderId: null,
        runoutRuns: runs,
        isNoBall,
        newBatsmanId: newId,
      });
    }, true);
  };

  const handleUndoBall = async () => {
    if (match.lastBallSnapshots.length === 0) return;
    const snaps = match.lastBallSnapshots.slice();
    const prevState = snaps.pop() as Match;
    const updatedState = {
      ...prevState,
      lastBallSnapshots: snaps,
      redoBallSnapshots: [
        ...(match.redoBallSnapshots || []).slice(-5),
        { ...structuredClone(match), lastBallSnapshots: [], redoBallSnapshots: [] },
      ],
    };
    try {
      await save("matches", updatedState);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to undo ball.");
    }
  };

  const handleRedoBall = async () => {
    if (match.redoBallSnapshots.length === 0) return;
    const redos = match.redoBallSnapshots.slice();
    const nextState = redos.pop() as Match;
    const updatedState = {
      ...nextState,
      lastBallSnapshots: [
        ...(match.lastBallSnapshots || []).slice(-5),
        { ...structuredClone(match), lastBallSnapshots: [], redoBallSnapshots: [] },
      ],
      redoBallSnapshots: redos,
    };
    try {
      await save("matches", updatedState);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to redo ball.");
    }
  };

  const handleManualRotateStrike = async () => {
    const updated = structuredClone(match);
    const team = updated[currentInningsKey];
    const previousStrikerId = team.strikerId;
    const previousNonStrikerId = team.nonStrikerId;
    const previousStriker =
      team.batting.find((row) => row.id === previousStrikerId)?.name ?? "Unknown";
    const previousNonStriker =
      team.batting.find((row) => row.id === previousNonStrikerId)?.name ?? "Unknown";
    rotateStrike(team);
    updated.ballEvents = updated.ballEvents ?? [];
    updated.ballEvents.push({
      eventId: createId(),
      kind: "strike_rotation",
      source: "rotate_strike_button",
      previousStriker,
      previousNonStriker,
      striker: team.batting.find((row) => row.id === team.strikerId)?.name ?? "Unknown",
      nonStriker: team.batting.find((row) => row.id === team.nonStrikerId)?.name ?? "Unknown",
      strikerId: team.strikerId,
      nonStrikerId: team.nonStrikerId,
      innings: currentInningsKey,
      over: Math.floor((team.legalBalls || 0) / 6) + 1,
      ball: null,
      legal: false,
      delivery: false,
      payload: {},
      bowler: team.bowling.find((row) => row.id === team.currentBowlerId)?.name ?? "Unknown",
      sentence: `Strike rotated: ${previousStriker} and ${previousNonStriker} swapped positions`,
      createdAt: new Date().toISOString(),
    });
    try {
      await saveMatchAndProgress(updated);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to rotate strike.");
    }
  };

  const finishInnings = async (reason: "all_out" | "early") => {
    const updated = structuredClone(match);
    const team = updated[currentInningsKey];
    if (reason === "all_out") {
      const wicketCap = updated.isSuperOver
        ? 2
        : team.wicketLimit || Math.max(0, team.batting.length - 1);
      team.wickets = Math.max(team.wickets || 0, wicketCap);
    }
    team.endedEarly = true;
    if (updated.currentInnings === updated.battingFirst) {
      updated.currentInnings =
        updated.battingFirst === "team1" ? "team2" : "team1";
    } else {
      maybeDeclareResult(updated);
    }
    setShowEndInningsOptions(false);
    try {
      await saveMatchAndProgress(updated);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to end innings.");
    }
  };

  const handleEndInningsEarly = () => {
    if (match.isTemporary) {
      setShowEndInningsOptions(true);
      return;
    }
    if (confirm("Declare this innings finished and switch to the second innings?")) {
      void finishInnings("early");
    }
  };

  const handleSaveWicketLimit = async () => {
    const val = wicketLimitInput.trim();
    const updated = structuredClone(match);
    if (!val) {
      updated[currentInningsKey].wicketLimit = null;
    } else {
      const num = parseInt(val, 10);
      const maxWkts = Math.max(1, (currentTeam.batting || []).length - 1);
      if (isNaN(num) || num < 1 || num > maxWkts) {
        alert(`Enter a wicket limit between 1 and ${maxWkts}, or leave blank.`);
        return;
      }
      updated[currentInningsKey].wicketLimit = num;
    }
    if (inningsComplete(updated, currentInningsKey)) {
      if (currentInningsKey === updated.battingFirst) {
        updated.currentInnings =
          currentInningsKey === "team1" ? "team2" : "team1";
      } else {
        maybeDeclareResult(updated);
      }
    }
    try {
      await saveMatchAndProgress(updated);
      setShowWicketLimitModal(false);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to save wicket limit.");
    }
  };

  const handleEndMatch = async () => {
    const updated = structuredClone(match);
    updated.status = "completed";
    if (!updated.result) {
      const first = updated[firstInningsKey];
      const second = updated[secondInningsKey];
      if (second.totalRuns > first.totalRuns) {
        updated.result = `${second.name} won`;
        updated.winnerKey = secondInningsKey;
      } else if (first.totalRuns > second.totalRuns) {
        updated.result = `${first.name} won`;
        updated.winnerKey = firstInningsKey;
      } else {
        updated.result = "Match Tied";
        updated.winnerKey = null;
      }
    }
    try {
      await saveMatchAndProgress(updated);
      setShowEndConfirm(false);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to end match.");
    }
  };

  const handleCancelMatch = async () => {
    try {
      await remove("matches", match._id);
      navigate(`/tcl/session/${match.tournamentId}`);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Failed to cancel match.");
    }
  };

  // Ball value formatter for Full Record
  const recordBallValue = (event: BallEvent): string => {
    const payload = event.payload || {};
    if (payload.type === "dot") return "0";
    if (payload.type === "one" || payload.type === "one_nr") return "1";
    if (payload.type === "two") return "2";
    if (payload.type === "three") return "3";
    if (payload.type === "four") return "4";
    if (payload.type === "five") return "5";
    if (payload.type === "six") return "6";
    if (payload.type === "mankad") return "W";
    if (payload.type === "runs_extra") return String(payload.runs || 0);
    if (payload.type === "wide") {
      const count =
        event.wideCount || 1 + Math.max(0, Number(payload.wideRuns || 0));
      return count === 1 ? "wd" : `wd+${count - 1}`;
    }
    if (payload.type === "noball")
      return `nb${payload.noballRuns ? `+${payload.noballRuns}` : ""}`;
    if (payload.type === "out")
      return payload.isNoBall ? "nb+W" : payload.isWide ? "wd+W" : "W";
    return "•";
  };

  const recordBallClass = (value: string): string => {
    const val = value.toLowerCase();
    if (val.startsWith("wd")) return "is-wide";
    if (val.startsWith("nb")) return "is-no-ball";
    if (val === "w" || val.includes("+w")) return "is-wicket";
    return "";
  };

  const recordOverFigures = (
    overEvents: BallEvent[],
    inningsKey: "team1" | "team2",
  ) => {
    const batters = new Map<
      string,
      { name: string; runs: number; balls: number; isOut: boolean }
    >();
    const bowlers = new Map<
      string,
      { name: string; runs: number; wickets: number }
    >();
    const batterRow = (name?: string) => {
      if (!name || name === "Unknown player" || name === "Batter") return null;
      if (!batters.has(name))
        batters.set(name, { name, runs: 0, balls: 0, isOut: false });
      return batters.get(name)!;
    };
    const bowlerRow = (name?: string) => {
      const bName = name || "Bowler";
      if (!bowlers.has(bName))
        bowlers.set(bName, { name: bName, runs: 0, wickets: 0 });
      return bowlers.get(bName)!;
    };
    const runTypes: Record<string, number> = {
      dot: 0,
      one: 1,
      one_nr: 1,
      two: 2,
      three: 3,
      four: 4,
      five: 5,
      six: 6,
    };

    for (const event of overEvents) {
      const payload = event.payload || {};
      const type = String(payload.type || "");
      if (event.delivery === false) {
        if (type === "mankad" || type === "retire") {
          const dismissedRow = payload.outPlayerId
            ? match[inningsKey].batting.find(
                (p) => String(p.id) === String(payload.outPlayerId),
              )
            : null;
          const dismissedBatter = batterRow(
            dismissedRow
              ? dismissedRow.name
              : type === "mankad"
              ? event.nonStriker
              : undefined,
          );
          if (dismissedBatter) dismissedBatter.isOut = true;
        }
        continue;
      }

      const st = batterRow(event.striker);
      batterRow(event.nonStriker);
      const bw = bowlerRow(event.bowler);

      if (type === "mankad") {
        const dismissed = batterRow(event.nonStriker);
        if (dismissed) dismissed.isOut = true;
        continue;
      }

      if (type === "out") {
        let dismissedName = event.striker;
        if (payload.outPlayerId) {
          const dismissedRow = match[inningsKey].batting.find(
            (p) => String(p.id) === String(payload.outPlayerId),
          );
          if (dismissedRow) dismissedName = dismissedRow.name;
        }
        const dismissed = batterRow(dismissedName);
        if (dismissed) dismissed.isOut = true;
      }

      let batterRuns = 0;
      let bowlerRuns = 0;
      if (Object.prototype.hasOwnProperty.call(runTypes, type)) {
        batterRuns = runTypes[type];
        bowlerRuns = batterRuns;
      } else if (type === "runs_extra") {
        batterRuns = Math.max(0, Number(payload.runs || 0));
        bowlerRuns = batterRuns;
      } else if (type === "wide") {
        bowlerRuns = 1 + Math.max(0, Number(payload.wideRuns || 0));
      } else if (type === "noball") {
        batterRuns = Math.max(0, Number(payload.noballRuns || 0));
        bowlerRuns = batterRuns + 1;
      } else if (type === "out" && payload.outType === "runout") {
        batterRuns = Math.max(0, Number(payload.runoutRuns || 0));
        bowlerRuns = batterRuns + (payload.isNoBall ? 1 : 0);
      } else if (type === "out" && (payload.isWide || payload.isNoBall)) {
        bowlerRuns = 1;
      }

      if (st) {
        st.runs += batterRuns;
        if (event.legal || type === "noball" || (type === "out" && payload.isNoBall)) {
          st.balls += 1;
        }
      }
      bw.runs += bowlerRuns;
      if (
        type === "out" &&
        payload.outType !== "runout" &&
        payload.outType !== "obstructing"
      ) {
        bw.wickets += 1;
      }
    }

    return {
      batters: Array.from(batters.values()),
      bowlers: Array.from(bowlers.values()),
    };
  };

  const sr = (r: number, b: number) =>
    b > 0 ? ((r / b) * 100).toFixed(2) : "0.00";
  const econ = (r: number, b: number) =>
    b > 0 ? (r / (b / 6)).toFixed(2) : "0.00";

  const headerLabels: Record<ScorePadLevel, string> = {
    main: "Score Ball",
    moreRuns: "How Many Runs?",
    out: "Out",
    stumped: "Stumped",
    noball: "No Ball",
  };

  const mvpRanked = computeMVP(match);
  const { potm, fotm } = pickTrophies(match, mvpRanked);

  const runoutBatterPool = [currentTeam.strikerId, currentTeam.nonStrikerId]
    .map((id) => currentTeam.batting.find((p) => String(p.id) === String(id)))
    .filter((b): b is BattingPlayer => Boolean(b));

  const renderInningsScorecard = (
    battingTeam: MatchTeam,
    bowlingTeamName: string,
    target: number | null,
  ) => (
    <div className="scorecard-innings">
      <div className="scorecard-block">
        <h3 className="scorecard-section-title">Batting</h3>
        <div className="scorecard-table-wrap">
          <table className="scorecard-table">
            <thead>
              <tr>
                <th className="col-player">Batter</th>
                <th>R</th>
                <th>B</th>
                <th>4s</th>
                <th>6s</th>
                <th>SR</th>
              </tr>
            </thead>
            <tbody>
              {battingTeam.batting.map((player) => {
                const isOnStrike =
                  battingTeam.strikerId &&
                  String(battingTeam.strikerId) === String(player.id);
                const isNonStrike =
                  battingTeam.nonStrikerId &&
                  String(battingTeam.nonStrikerId) === String(player.id);
                let statusText = "yet to bat";
                if (player.status === "out" || player.status === "retired") {
                  statusText =
                    player.dismissalText ||
                    (player.status === "retired" ? "Retired Out" : "out");
                } else if (isOnStrike) statusText = "batting*";
                else if (isNonStrike) statusText = "batting";

                return (
                  <tr
                    key={player.id}
                    className={
                      player.status === "out" || player.status === "retired"
                        ? "scorecard-row-out"
                        : ""
                    }
                  >
                    <td className="col-player">
                      <div className="scorecard-player-cell">
                        <span className="scorecard-pic-wrap">
                          <img
                            src={getPlayerImage(player.id, player.image)}
                            alt={player.name}
                            className="scorecard-pic"
                            onError={(e) => {
                              e.currentTarget.onerror = null;
                              e.currentTarget.src = PLACEHOLDER_IMAGE;
                            }}
                          />
                          {player.isCaptain && (
                            <i className="fa-solid fa-crown scorecard-captain-badge" />
                          )}
                        </span>
                        <div className="scorecard-player-info">
                          <span className="scorecard-player-name">
                            {player.name}
                            {player.isCaptain && (
                              <span className="scorecard-captain-tag"> (C)</span>
                            )}
                            {isOnStrike && (
                              <i className="fa-solid fa-cricket-bat-ball scorecard-strike-icon" />
                            )}
                          </span>
                          <span className="scorecard-player-status">
                            {statusText}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="stat-runs">{player.runs}</td>
                    <td className="stat-balls">{player.balls}</td>
                    <td className="stat-fours">{player.fours}</td>
                    <td className="stat-sixes">{player.sixes}</td>
                    <td className="stat-sr">{sr(player.runs, player.balls)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {target !== null && (
          <div className="scorecard-extras-row">
            <span>Target</span>
            <span className="stat-extras">{target}</span>
          </div>
        )}

        <div className="scorecard-extras-row">
          <span>Extras</span>
          <span className="stat-extras">
            {(battingTeam.extraWides || 0) + (battingTeam.extraNoBalls || 0)}{" "}
            <span className="scorecard-extras-detail">
              (W {battingTeam.extraWides || 0}, NB{" "}
              {battingTeam.extraNoBalls || 0})
            </span>
          </span>
        </div>

        <div className="scorecard-total-row">
          <span>Total</span>
          <span className="stat-total">
            {battingTeam.totalRuns || 0}/{battingTeam.wickets || 0}{" "}
            <span className="scorecard-extras-detail">
              ({overText(battingTeam)} ov)
            </span>
          </span>
        </div>

        <h3 className="scorecard-section-title">
          Bowling{" "}
          <span className="scorecard-section-sub">
            &mdash; {bowlingTeamName}
          </span>
        </h3>
        <div className="scorecard-table-wrap">
          <table className="scorecard-table">
            <thead>
              <tr>
                <th className="col-player">Bowler</th>
                <th>O</th>
                <th>M</th>
                <th>R</th>
                <th>W</th>
                <th>Econ</th>
              </tr>
            </thead>
            <tbody>
              {battingTeam.bowling.map((player) => (
                <tr
                  key={player.id}
                  className={
                    battingTeam.currentBowlerId &&
                    String(battingTeam.currentBowlerId) === String(player.id)
                      ? "scorecard-row-bowling"
                      : ""
                  }
                >
                  <td className="col-player">
                    <div className="scorecard-player-cell">
                      <span className="scorecard-pic-wrap">
                        <img
                          src={getPlayerImage(player.id, player.image)}
                          alt={player.name}
                          className="scorecard-pic"
                          onError={(e) => {
                            e.currentTarget.onerror = null;
                            e.currentTarget.src = PLACEHOLDER_IMAGE;
                          }}
                        />
                        {player.isCaptain && (
                          <i className="fa-solid fa-crown scorecard-captain-badge" />
                        )}
                      </span>
                      <div className="scorecard-player-info">
                        <span className="scorecard-player-name">
                          {player.name}
                          {player.isCaptain && (
                            <span className="scorecard-captain-tag"> (C)</span>
                          )}
                          {player.hatTrick && (
                            <i className="fa-solid fa-hat-wizard scorecard-hattrick-badge" />
                          )}
                        </span>
                      </div>
                    </div>
                  </td>
                  <td className="stat-overs">
                    {overText({ legalBalls: player.balls } as MatchTeam)}
                  </td>
                  <td className="stat-maidens">{player.maidens}</td>
                  <td className="stat-runs-conceded">{player.runs}</td>
                  <td className="stat-wickets">{player.wickets}</td>
                  <td className="stat-econ">
                    {econ(player.runs, player.balls)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );

  // Shared Modals rendered in both Live Match & Full-Page Scorer modes
  const sharedModals = (
    <>
      {showBowlerChangeChoice && (
        <div
          className="confirm-overlay"
          style={{ display: "flex", zIndex: 1100 }}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setShowBowlerChangeChoice(false);
            }
          }}
        >
          <div
            className="confirm-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="bowler-change-title"
          >
            <h2 id="bowler-change-title" className="add-player-title">
              Bowler change
            </h2>
            <div className="confirm-actions" style={{ flexDirection: "column" }}>
              <button
                type="button"
                className="toolbar-btn toolbar-btn-primary"
                onClick={() => {
                  setShowBowlerChangeChoice(false);
                  openBowlerChangePicker(false);
                }}
              >
                Change bowler
                <small>New bowler continues this over</small>
              </button>
              <button
                type="button"
                className="toolbar-btn"
                disabled={!canFixWrongBowler()}
                onClick={() => {
                  setShowBowlerChangeChoice(false);
                  openBowlerChangePicker(true);
                }}
              >
                Wrong bowler
                <small>Correct the bowler selected for this over</small>
              </button>
              <button
                type="button"
                className="toolbar-btn"
                onClick={() => setShowBowlerChangeChoice(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Innings Setup Modal (Set Players) */}
      {showInningsSetup && (
        <div className="confirm-overlay" style={{ display: "flex" }}>
          <div className="confirm-modal turf-form-modal">
            <button
              type="button"
              className="score-pad-close-btn modal-x-close"
              onClick={() => setShowInningsSetup(false)}
              aria-label="Close"
            >
              <i className="fa-solid fa-xmark" />
            </button>
            <h2 className="add-player-title">Set Players</h2>
            <p className="score-setup-hint">
              Changing an active batter moves his runs and balls to the new
              batter.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSaveInningsSetup();
              }}
              className="add-player-form"
            >
              <div className="form-group">
                <label>Striker (on strike)</label>
                <button
                  type="button"
                  className="toolbar-btn role-pick-btn"
                  disabled={!canChangeBatter("striker")}
                  onClick={() => {
                    const batters = getAvailableBatters(
                      selectedNonStrikerId,
                      true,
                    );
                    openCardPicker(
                      "Select Striker",
                      batters.map((b) => ({
                        id: b.id,
                        name: b.name,
                        image: b.image,
                      })),
                      (id) => setSelectedStrikerId(id),
                      getSubstitutePlayers("batting", selectedNonStrikerId),
                      "batting",
                    );
                  }}
                >
                  <i className="fa-solid fa-plus" />
                  <span>Select Player</span>
                </button>
                {selectedSetupStriker && (
                  <div className="role-picked-chip">
                    <span className="picked-player-chip">
                      <img
                        src={selectedSetupStriker.image}
                        alt={selectedSetupStriker.name}
                        onError={(e) => {
                          e.currentTarget.onerror = null;
                          e.currentTarget.src = PLACEHOLDER_IMAGE;
                        }}
                      />
                      <span>{selectedSetupStriker.name}</span>
                    </span>
                  </div>
                )}
              </div>

              <div className="form-group">
                <label>Non-Striker</label>
                <button
                  type="button"
                  className="toolbar-btn role-pick-btn"
                  disabled={!canChangeBatter("nonStriker")}
                  onClick={() => {
                    const batters = getAvailableBatters(
                      selectedStrikerId,
                      true,
                    );
                    openCardPicker(
                      "Select Non-Striker",
                      batters.map((b) => ({
                        id: b.id,
                        name: b.name,
                        image: b.image,
                      })),
                      (id) => setSelectedNonStrikerId(id),
                      getSubstitutePlayers("batting", selectedStrikerId),
                      "batting",
                    );
                  }}
                >
                  <i className="fa-solid fa-plus" />
                  <span>Select Player</span>
                </button>
                {selectedSetupNonStriker && (
                  <div className="role-picked-chip">
                    <span className="picked-player-chip">
                      <img
                        src={selectedSetupNonStriker.image}
                        alt={selectedSetupNonStriker.name}
                        onError={(e) => {
                          e.currentTarget.onerror = null;
                          e.currentTarget.src = PLACEHOLDER_IMAGE;
                        }}
                      />
                      <span>{selectedSetupNonStriker.name}</span>
                    </span>
                  </div>
                )}
              </div>

              <div
                className="form-group"
                style={{
                  display: currentTeam.currentBowlerId ? "none" : undefined,
                }}
              >
                <label>Bowler</label>
                <button
                  type="button"
                  className="toolbar-btn role-pick-btn"
                  onClick={() => {
                    const bowlers = getAvailableBowlers();
                    openCardPicker(
                      "Select Bowler",
                      bowlers.map((b) => ({
                        id: b.id,
                        name: b.name,
                        image: b.image,
                      })),
                      (id) => setSelectedBowlerId(id),
                      getSubstitutePlayers("bowling"),
                      "bowling",
                    );
                  }}
                >
                  <i className="fa-solid fa-plus" />
                  <span>Select Player</span>
                </button>
                {selectedSetupBowler && (
                  <div className="role-picked-chip">
                    <span className="picked-player-chip">
                      <img
                        src={selectedSetupBowler.image}
                        alt={selectedSetupBowler.name}
                        onError={(e) => {
                          e.currentTarget.onerror = null;
                          e.currentTarget.src = PLACEHOLDER_IMAGE;
                        }}
                      />
                      <span>{selectedSetupBowler.name}</span>
                    </span>
                  </div>
                )}
              </div>

              <div className="form-actions">
                <button
                  type="button"
                  className="toolbar-btn"
                  onClick={() => setShowInningsSetup(false)}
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

      {/* Combined Run Out Picker Modal (.runout-picker-modal) */}
      {runoutModal.open && (
        <div
          className="confirm-overlay"
          style={{ display: "flex", zIndex: 1090 }}
        >
          <div className="confirm-modal picker-modal runout-picker-modal">
            <button
              type="button"
              className="score-pad-close-btn modal-x-close"
              onClick={() =>
                setRunoutModal({
                  open: false,
                  isNoBall: false,
                  outPlayerId: null,
                  runs: null,
                })
              }
              aria-label="Cancel"
            >
              <i className="fa-solid fa-xmark" />
            </button>
            <h2 className="add-player-title">
              {runoutModal.isNoBall ? "No Ball + Run Out" : "Run Out"}
            </h2>

            <div className="runout-picker-grid">
              <h3 className="runout-picker-heading">Who got run out?</h3>
              <div className="runout-picker-players runout-picker-players-batters">
                {runoutBatterPool.map((player) => {
                  const selected = runoutModal.outPlayerId === player.id;
                  return (
                    <div
                      key={player.id}
                      className={`ig-picker-item${selected ? " ig-picker-selected" : ""}`}
                      onClick={() =>
                        setRunoutModal((cur) => ({
                          ...cur,
                          outPlayerId: player.id,
                        }))
                      }
                    >
                      <div className="ig-picker-avatar-ring">
                        <img
                          src={getPlayerImage(player.id, player.image)}
                          alt={player.name}
                          onError={(e) => {
                            e.currentTarget.onerror = null;
                            e.currentTarget.src = PLACEHOLDER_IMAGE;
                          }}
                        />
                        <span className="ig-picker-check">
                          <i className="fa-solid fa-check" />
                        </span>
                      </div>
                      <span className="ig-picker-name">{player.name}</span>
                    </div>
                  );
                })}
              </div>

              <div className="runout-picker-divider" />

              <h3 className="runout-picker-heading">
                How many runs did they get?
              </h3>
              <div className="runout-picker-runs">
                {[1, 2, 3, 4, 5, 6].map((r) => (
                  <button
                    key={r}
                    type="button"
                    className={`runout-picker-run${runoutModal.runs === r ? " runout-picker-run-selected" : ""}`}
                    onClick={() =>
                      setRunoutModal((cur) => ({ ...cur, runs: r }))
                    }
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>

            <div className="form-actions" style={{ marginTop: "16px" }}>
              <button
                type="button"
                className="toolbar-btn"
                onClick={() =>
                  setRunoutModal({
                    open: false,
                    isNoBall: false,
                    outPlayerId: null,
                    runs: null,
                  })
                }
              >
                Cancel
              </button>
              <button
                type="button"
                className="toolbar-btn toolbar-btn-primary"
                disabled={
                  !runoutModal.outPlayerId || runoutModal.runs == null
                }
                onClick={handleSubmitRunoutModal}
              >
                <i className="fa-solid fa-check" />
                <span>Save</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Card / Player Picker Modal (IG Share-Sheet Style) */}
      {showCardPicker && (
        <div
          className="confirm-overlay"
          style={{ display: "flex", zIndex: 1100 }}
        >
          <div className="confirm-modal picker-modal">
            <button
              type="button"
              className="score-pad-close-btn modal-x-close"
              onClick={closeCardPicker}
              aria-label="Close"
            >
              <i className="fa-solid fa-xmark" />
            </button>

            <h2 className="add-player-title">{pickerTitle}</h2>

            <div
              className="ig-picker-grid"
              style={{ maxHeight: "60vh", overflowY: "auto" }}
            >
              {pickerOptions.map((opt) => {
                const isSelected = selectedCardId === opt.id;
                return (
                  <div
                    key={opt.id}
                    className={`ig-picker-item${isSelected ? " ig-picker-selected" : ""}`}
                    onClick={() => setSelectedCardId(opt.id)}
                  >
                    <div className="ig-picker-avatar-ring">
                      <img
                        src={getPlayerImage(opt.id, opt.image)}
                        alt={opt.name}
                        onError={(e) => {
                          e.currentTarget.onerror = null;
                          e.currentTarget.src = PLACEHOLDER_IMAGE;
                        }}
                      />
                      <span className="ig-picker-check">
                        <i className="fa-solid fa-check" />
                      </span>
                    </div>
                    <span className="ig-picker-name">
                      {opt.name}
                      {pickerRepeatBowlerIds.has(String(opt.id)) && (
                        <small className="picker-repeat-label">Repeat</small>
                      )}
                    </span>
                  </div>
                );
              })}
              {!pickerSubstituteMode &&
                pickerSubstituteSide &&
                pickerSubOptions.length > 0 && (
                  <button
                    type="button"
                    className="picker-add-substitute"
                    onClick={() => {
                      setPickerTitle("Substitute Players");
                      setPickerOptions(pickerSubOptions);
                      setPickerSubOptions([]);
                      setPickerSubstituteMode(true);
                      setSelectedCardId(null);
                    }}
                  >
                    <span className="picker-add-substitute-avatar">
                      <i className="fa-solid fa-plus" />
                    </span>
                    <span className="picker-add-substitute-label">
                      Add substitute
                    </span>
                  </button>
                )}
              {!pickerSubstituteMode && pickerEndAllOutCallback && (
                <button
                  type="button"
                  className="picker-end-innings"
                  onClick={() => {
                    const finish = pickerEndAllOutCallback;
                    pickerCancelRef.current = null;
                    setPickerEndAllOutCallback(null);
                    setPickerSubstituteSide(null);
                    setShowCardPicker(false);
                    finish();
                  }}
                  aria-label="End innings and declare the team all out"
                >
                  <span className="picker-end-innings-avatar">
                    <i className="fa-solid fa-flag-checkered" />
                  </span>
                  <span className="picker-end-innings-label">
                    End innings
                  </span>
                </button>
              )}
              {pickerOptions.length === 0 && pickerSubOptions.length === 0 && (
                <p className="picker-empty-message">No players available.</p>
              )}
            </div>

            <div className="form-actions" style={{ marginTop: "16px" }}>
              <button
                type="button"
                className="toolbar-btn"
                onClick={closeCardPicker}
              >
                Cancel
              </button>
              <button
                type="button"
                className="toolbar-btn toolbar-btn-primary"
                disabled={!selectedCardId || isAddingSubstitute}
                onClick={() => {
                  if (selectedCardId && pickerCallback) {
                    if (pickerSubstituteMode) {
                      void addSelectedSubstitute();
                      return;
                    }
                    pickerCancelRef.current = null;
                    const cb = pickerCallback;
                    const id = selectedCardId;
                    setShowCardPicker(false);
                    setPickerSubstituteSide(null);
                    setPickerSubstituteMode(false);
                    setPickerEndAllOutCallback(null);
                    cb(id);
                  }
                }}
              >
                <i className="fa-solid fa-check" />
                <span>Select</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Wicket Limit Modal */}
      {showWicketLimitModal && (
        <div className="confirm-overlay" style={{ display: "flex" }}>
          <div className="confirm-modal turf-form-modal">
            <button
              type="button"
              className="score-pad-close-btn modal-x-close"
              onClick={() => setShowWicketLimitModal(false)}
              aria-label="Close"
            >
              <i className="fa-solid fa-xmark" />
            </button>
            <h2 className="add-player-title">Wicket Limit</h2>
            <p className="score-setup-hint">
              Set the innings wicket cap for {currentTeam.name}. Leave blank to
              use the full squad size.
            </p>
            <form
              className="add-player-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSaveWicketLimit();
              }}
            >
              <div className="form-group">
                <label htmlFor="wicketLimitInput">Wickets</label>
                <input
                  id="wicketLimitInput"
                  type="number"
                  min={1}
                  max={Math.max(1, (currentTeam.batting || []).length - 1)}
                  placeholder="Default"
                  value={wicketLimitInput}
                  onChange={(e) => setWicketLimitInput(e.target.value)}
                />
              </div>
              <div className="form-actions">
                <button
                  type="button"
                  className="toolbar-btn"
                  onClick={() => setShowWicketLimitModal(false)}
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

      {/* Tied Match Super Over Prompt Modal */}
      {createdSuperOverId && (
        <div className="confirm-overlay" style={{ display: "flex" }}>
          <div className="confirm-modal">
            <h2 className="add-player-title">Match Tied — Super Over!</h2>
            <p>
              This match ended in a tie. A Super Over has been automatically
              scheduled.
            </p>
            <div className="confirm-actions">
              <button
                type="button"
                className="toolbar-btn"
                onClick={() => setCreatedSuperOverId(null)}
              >
                Later
              </button>
              <button
                type="button"
                className="toolbar-btn toolbar-btn-primary"
                onClick={() => {
                  const soId = createdSuperOverId;
                  setCreatedSuperOverId(null);
                  navigate(`/tcl/matches/${soId}`);
                }}
              >
                Score Super Over
              </button>
            </div>
          </div>
        </div>
      )}

      {strikePrompt && (
        <>
          <div className="strike-prompt-blocker" />
          <div className="strike-prompt-spot" style={strikeLayout?.spot} />
          <div
            className="strike-prompt-box"
            style={strikeLayout?.box}
            role="dialog"
            aria-label="Who is on strike"
          >
            <div className="strike-prompt-text">
              <strong>
                {currentTeam.batting.find(
                  (p) => String(p.id) === String(currentTeam.strikerId),
                )?.name || "This batter"}
              </strong>{" "}
              is on strike?
            </div>
            <div className="strike-prompt-actions">
              <button
                type="button"
                className="strike-prompt-btn is-yes"
                onClick={() => void answerStrikePrompt(false)}
              >
                Yes
              </button>
              <button
                type="button"
                className="strike-prompt-btn"
                onClick={() => void answerStrikePrompt(true)}
              >
                No
              </button>
            </div>
            <div className="strike-prompt-timer">
              Auto-selects {strikePrompt.runs > 0 ? "No" : "Yes"} in{" "}
              <span>{strikePrompt.secondsLeft}</span>s
            </div>
          </div>
        </>
      )}
    </>
  );

  // =========================================================================
  // FULL-PAGE SCORER MODE (/tcl/matches/:matchId/score) — matches score.ejs
  // =========================================================================
  if (scorerMode) {
    return (
      <div className={`score-page${match.tournamentId ? " tcl-theme" : ""}`}>
        <div className="score-page-top">
          <Link
            to={`/tcl/matches/${match._id}`}
            className="score-page-back-link"
          >
            <i className="fa-solid fa-arrow-left" />
            <span>Back to Match</span>
          </Link>

          <LiveScoreSummary
            match={match}
            teams={teams}
            chain={chain}
            showRotateStrikeButton={true}
            showEndInningsButton={true}
            onRotateStrike={() => void handleManualRotateStrike()}
            onEndInnings={() => void handleEndInningsEarly()}
            onChangeBatters={
              canEditBatters ? () => handleOpenInningsSetup(false) : undefined
            }
            onChangeBowler={canEditBowler ? handleRequestBowlerChange : undefined}
            onEditWicketLimit={() => {
              setWicketLimitInput(
                currentTeam.wicketLimit ? String(currentTeam.wicketLimit) : "",
              );
              setShowWicketLimitModal(true);
            }}
            onSwitchChainMatch={(targetId) =>
              navigate(`/tcl/matches/${targetId}/score`)
            }
          />
        </div>

        {match.status === "live" ? (
          <div className="score-page-input-box">
            {match.lastBallSnapshots.length > 0 && (
              <button
                type="button"
                className="score-pad-undo-btn"
                onClick={() => void handleUndoBall()}
                title="Undo last ball"
              >
                <i className="fa-solid fa-rotate-left" />
              </button>
            )}
            {match.redoBallSnapshots.length > 0 && (
              <button
                type="button"
                className="score-pad-redo-btn"
                onClick={() => void handleRedoBall()}
                title="Redo last ball"
              >
                <i className="fa-solid fa-rotate-right" />
              </button>
            )}
            {padLevelStack.length > 1 && (
              <button
                type="button"
                className="score-pad-close-btn"
                onClick={() => setPadLevelStack(["main"])}
                title="Cancel — nothing will be recorded"
              >
                <i className="fa-solid fa-xmark" />
              </button>
            )}

            {playersSet ? (
              <>
                <div className="score-pad-header">
                  {headerLabels[currentPadLevel]}
                </div>

                {padLevelStack.length > 1 && (
                  <div className="score-pad-backbar" onClick={popPadLevel}>
                    <i className="fa-solid fa-arrow-left" />
                    <span>Back</span>
                  </div>
                )}

                <div
                  className={`score-pad-grid ${
                    currentPadLevel === "main"
                      ? "score-pad-grid-main"
                      : currentPadLevel === "moreRuns"
                      ? "score-pad-grid-numbers"
                      : currentPadLevel === "noball"
                      ? "score-pad-grid-nb"
                      : ""
                  }`}
                >
                  {currentPadLevel === "main" && (
                    <>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => pushPadLevel("moreRuns")}
                      >
                        1,2,3 (Running)
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn score-pad-btn-parent"
                        data-parent="wide"
                        onClick={() =>
                          submitDirect({ type: "wide", wideRuns: 0 })
                        }
                      >
                        <i className="fa-solid fa-arrows-left-right" />
                        <span>Wide</span>
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => submitDirect({ type: "four" })}
                      >
                        4 (Four)
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => submitDirect({ type: "six" })}
                      >
                        6 (Six)
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => submitDirect({ type: "one_nr" })}
                      >
                        1 (No Rotation)
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn score-pad-btn-parent"
                        data-parent="out"
                        onClick={() => pushPadLevel("out")}
                      >
                        <i className="fa-solid fa-xmark" />
                        <span>Out</span>
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn score-pad-btn-parent score-pad-btn-span2"
                        data-parent="noball"
                        onClick={() => pushPadLevel("noball")}
                      >
                        <i className="fa-solid fa-shoe-prints" />
                        <span>No Ball</span>
                      </button>
                    </>
                  )}

                  {currentPadLevel === "moreRuns" && (
                    <>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => submitDirect({ type: "dot" })}
                      >
                        0
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => submitDirect({ type: "one" })}
                      >
                        1
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => submitDirect({ type: "two" })}
                      >
                        2
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => submitDirect({ type: "three" })}
                      >
                        3
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() =>
                          submitDirect({ type: "runs_extra", runs: 4 })
                        }
                      >
                        4
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() =>
                          submitDirect({ type: "runs_extra", runs: 5 })
                        }
                      >
                        5
                      </button>
                    </>
                  )}

                  {currentPadLevel === "out" && (
                    <>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => {
                          pickNewBatsman((newId) => {
                            void handleScoreBall({
                              type: "out",
                              outType: "bowled",
                              outPlayerId: currentTeam.strikerId,
                              newBatsmanId: newId,
                            });
                          });
                        }}
                      >
                        Bowled
                      </button>

                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => {
                          pickNewBatsman((newId) => {
                            void handleScoreBall({
                              type: "out",
                              outType: "catch",
                              outPlayerId: currentTeam.strikerId,
                              fielderId: null,
                              newBatsmanId: newId,
                            });
                          });
                        }}
                      >
                        Caught
                      </button>

                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => pushPadLevel("stumped")}
                      >
                        Stumped
                      </button>

                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => handleOpenRunoutModal(false)}
                      >
                        Run Out
                      </button>

                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => {
                          pickNewBatsman((newId) => {
                            void handleScoreBall({
                              type: "retire",
                              outPlayerId: currentTeam.strikerId,
                              newBatsmanId: newId,
                            });
                          }, false);
                        }}
                      >
                        Retired Out
                      </button>

                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => {
                          pickNewBatsman((newId) => {
                            void handleScoreBall({
                              type: "out",
                              outType: "obstructing",
                              outPlayerId: currentTeam.strikerId,
                              newBatsmanId: newId,
                            });
                          });
                        }}
                      >
                        Obstructing the Field
                      </button>

                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => {
                          pickNewBatsman((newId) => {
                            void handleScoreBall({
                              type: "out",
                              outType: "hitwicket",
                              outPlayerId: currentTeam.strikerId,
                              newBatsmanId: newId,
                            });
                          });
                        }}
                      >
                        Hit Wicket
                      </button>

                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => {
                          const batters = getAvailableBatters();
                          const subs = getSubstitutePlayers("batting");
                          if (!batters.length && !subs.length) {
                            void handleScoreBall({
                              type: "mankad",
                              newBatsmanId: null,
                            });
                            return;
                          }
                          openCardPicker(
                            "New Batter After Mankad",
                            batters.map((b) => ({
                              id: b.id,
                              name: b.name,
                              image: b.image,
                            })),
                            (newId) => {
                              void handleScoreBall({
                                type: "mankad",
                                newBatsmanId: newId,
                              });
                            },
                            subs,
                            "batting",
                          );
                        }}
                      >
                        Mankad
                      </button>
                    </>
                  )}

                  {currentPadLevel === "stumped" && (
                    <>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => {
                          pickNewBatsman((newId) => {
                            void handleScoreBall({
                              type: "out",
                              outType: "stumping",
                              outPlayerId: currentTeam.strikerId,
                              fielderId: null,
                              newBatsmanId: newId,
                              isWide: false,
                            });
                          });
                        }}
                      >
                        Stumped
                      </button>

                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => {
                          pickNewBatsman((newId) => {
                            void handleScoreBall({
                              type: "out",
                              outType: "stumping",
                              outPlayerId: currentTeam.strikerId,
                              fielderId: null,
                              newBatsmanId: newId,
                              isWide: true,
                            });
                          }, false);
                        }}
                      >
                        Stumped + Wide
                      </button>
                    </>
                  )}

                  {currentPadLevel === "noball" && (
                    <>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() =>
                          submitDirect({ type: "noball", noballRuns: 0 })
                        }
                      >
                        No Ball +0
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() =>
                          submitDirect({ type: "noball", noballRuns: 1 })
                        }
                      >
                        No Ball +1
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() =>
                          submitDirect({
                            type: "noball",
                            noballRuns: 4,
                            noballBoundary: "four",
                          })
                        }
                      >
                        No Ball + Four
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() =>
                          submitDirect({ type: "noball", noballRuns: 2 })
                        }
                      >
                        No Ball +2
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() =>
                          submitDirect({
                            type: "noball",
                            noballRuns: 6,
                            noballBoundary: "six",
                          })
                        }
                      >
                        No Ball + Six
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() =>
                          submitDirect({ type: "noball", noballRuns: 3 })
                        }
                      >
                        No Ball +3
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() => handleOpenRunoutModal(true)}
                      >
                        No Ball + Run Out
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() =>
                          submitDirect({ type: "noball", noballRuns: 4 })
                        }
                      >
                        No Ball +4
                      </button>
                      <button
                        type="button"
                        className="score-pad-btn"
                        onClick={() =>
                          submitDirect({ type: "noball", noballRuns: 5 })
                        }
                      >
                        No Ball +5
                      </button>
                    </>
                  )}
                </div>
              </>
            ) : (
              <div style={{ padding: "24px 16px", textAlign: "center" }}>
                <button
                  type="button"
                  className="toolbar-btn toolbar-btn-primary"
                  style={{ margin: "0 auto" }}
                  onClick={() => handleOpenInningsSetup(false)}
                >
                  <i className="fa-solid fa-users" />
                  <span>Set Players</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div
            className="score-page-input-box"
            style={{ padding: "20px", textAlign: "center" }}
          >
            {match.lastBallSnapshots.length > 0 && (
              <button
                type="button"
                className="toolbar-btn"
                style={{ margin: "0 auto 12px" }}
                onClick={() => void handleUndoBall()}
              >
                <i className="fa-solid fa-rotate-left" />
                <span>Undo Last Ball</span>
              </button>
            )}
            <Link
              to={`/tcl/matches/${match._id}`}
              className="toolbar-btn toolbar-btn-primary"
            >
              <i className="fa-solid fa-chart-simple" />
              <span>View Scorecard & MVP</span>
            </Link>
          </div>
        )}

        {sharedModals}
      </div>
    );
  }

  // =========================================================================
  // LIVE MATCH VIEW (/tcl/matches/:matchId) — matches views/turfs/live.ejs
  // =========================================================================
  return (
    <div className={`live-page${match.tournamentId ? " tcl-theme" : ""}`}>
      <Link
        to={`/tcl/session/${match.tournamentId}`}
        className="score-page-back-link"
        style={{ marginBottom: "14px", display: "inline-flex" }}
      >
        <i className="fa-solid fa-arrow-left" />
        <span>Back</span>
      </Link>

      {match.status === "live" && (
        <div className="live-end-match-form">
          <button
            type="button"
            className="toolbar-btn toolbar-btn-danger"
            onClick={() => setShowEndConfirm(true)}
          >
            <i className="fa-solid fa-flag-checkered" />
            <span>End Match</span>
          </button>
          <button
            type="button"
            className="toolbar-btn"
            onClick={() => setShowCancelConfirm(true)}
          >
            <i className="fa-solid fa-xmark" />
            <span>Cancel Match</span>
          </button>
        </div>
      )}

      {match.status === "completed" && match.lastBallSnapshots.length > 0 && (
        <div className="live-end-match-form">
          <button
            type="button"
            className="toolbar-btn"
            onClick={() => void handleUndoBall()}
          >
            <i className="fa-solid fa-rotate-left" />
            <span>Undo Last Ball</span>
          </button>
        </div>
      )}

      <LiveScoreSummary
        match={match}
        teams={teams}
        chain={chain}
        showRotateStrikeButton={showRotateStrikeOnLive}
        showEndInningsButton={match.status === "live"}
        onRotateStrike={() => void handleManualRotateStrike()}
        onEndInnings={() => void handleEndInningsEarly()}
        onChangeBatters={
          canEditBatters ? () => handleOpenInningsSetup(false) : undefined
        }
        onChangeBowler={canEditBowler ? handleRequestBowlerChange : undefined}
        onEditWicketLimit={() => {
          setWicketLimitInput(
            currentTeam.wicketLimit ? String(currentTeam.wicketLimit) : "",
          );
          setShowWicketLimitModal(true);
        }}
        onSwitchChainMatch={(targetId) => navigate(`/tcl/matches/${targetId}`)}
      />

      <div className="live-match-status">
        {firstInningsTeam.name} bats first &middot; {match.overs} overs a side
      </div>

      {match.status === "live" && (
        <div className="scoring-toolbar">
          <button
            type="button"
            className="toolbar-btn toolbar-btn-primary"
            onClick={() => {
              if (!playersSet) handleOpenInningsSetup(true);
              else navigate(`/tcl/matches/${match._id}/score`);
            }}
          >
            <i
              className={`fa-solid ${playersSet ? "fa-circle-play" : "fa-play"}`}
            />
            <span>{playersSet ? "Resume" : "Start"}</span>
          </button>

          <button
            type="button"
            className="toolbar-btn"
            onClick={() => handleOpenInningsSetup(false)}
          >
            <i className="fa-solid fa-users" />
            <span>Set Players</span>
          </button>
        </div>
      )}

      {/* Scorecard Tabs (matching views/turfs/live.ejs) */}
      <div className="scorecard-tabs">
        <button
          type="button"
          className={`scorecard-tab ${activeTab === "players" ? "active" : ""}`}
          onClick={() => setActiveTab("players")}
        >
          Players
        </button>
        <button
          type="button"
          className={`scorecard-tab ${activeTab === "first" ? "active" : ""}`}
          onClick={() => setActiveTab("first")}
        >
          1st Innings
        </button>
        <button
          type="button"
          className={`scorecard-tab ${activeTab === "second" ? "active" : ""}`}
          onClick={() => setActiveTab("second")}
        >
          2nd Innings
        </button>
        <button
          type="button"
          className={`scorecard-tab ${activeTab === "mvp" ? "active" : ""}`}
          onClick={() => setActiveTab("mvp")}
        >
          <i className="fa-solid fa-star" /> MVP
        </button>
        <button
          type="button"
          className={`scorecard-tab ${activeTab === "records" ? "active" : ""}`}
          onClick={() => setActiveTab("records")}
        >
          <i className="fa-solid fa-list" /> Full Records
        </button>
      </div>

      {/* Players Tab */}
      {activeTab === "players" && (
        <div className="scorecard-innings" id="innings-players">
          <div className="scorecard-block">
            <h3 className="scorecard-section-title">Players</h3>
            <div className="scorecard-table-wrap">
              <table className="scorecard-table">
                <thead>
                  <tr>
                    <th className="col-player">{match.team1.name}</th>
                    <th className="col-player">{match.team2.name}</th>
                  </tr>
                </thead>
                <tbody>
                  {(() => {
                    const team1Players = match.team1.batting.length
                      ? match.team1.batting
                      : match.team2.bowling;
                    const team2Players = match.team2.batting.length
                      ? match.team2.batting
                      : match.team1.bowling;
                    const maxCount = Math.max(
                      team1Players.length,
                      team2Players.length,
                    );
                    if (maxCount === 0) {
                      return (
                        <tr>
                          <td
                            colSpan={2}
                            style={{
                              color: "var(--color-text-muted)",
                              padding: "16px",
                              textAlign: "center",
                            }}
                          >
                            No player roster data available yet.
                          </td>
                        </tr>
                      );
                    }
                    const rows = [];
                    for (let i = 0; i < maxCount; i++) {
                      const p1 = team1Players[i] as
                        | BattingPlayer
                        | BowlingPlayer
                        | undefined;
                      const p2 = team2Players[i] as
                        | BattingPlayer
                        | BowlingPlayer
                        | undefined;
                      const status1 = p1
                        ? "dismissalText" in p1 && p1.dismissalText
                          ? p1.dismissalText
                          : "status" in p1 && p1.status
                          ? p1.status
                          : "Player"
                        : "";
                      const status2 = p2
                        ? "dismissalText" in p2 && p2.dismissalText
                          ? p2.dismissalText
                          : "status" in p2 && p2.status
                          ? p2.status
                          : "Player"
                        : "";
                      rows.push(
                        <tr key={i}>
                          <td className="col-player">
                            {p1 && (
                              <div className="scorecard-player-cell">
                                <span className="scorecard-pic-wrap">
                                  <img
                                    src={getPlayerImage(p1.id, p1.image)}
                                    alt={p1.name}
                                    className="scorecard-pic"
                                    onError={(e) => {
                                      e.currentTarget.onerror = null;
                                      e.currentTarget.src = PLACEHOLDER_IMAGE;
                                    }}
                                  />
                                  {p1.isCaptain && (
                                    <i className="fa-solid fa-crown scorecard-captain-badge" />
                                  )}
                                </span>
                                <div className="scorecard-player-info">
                                  <span className="scorecard-player-name">
                                    {p1.name}
                                    {p1.isCaptain && (
                                      <span className="scorecard-captain-tag">
                                        {" "}
                                        (C)
                                      </span>
                                    )}
                                  </span>
                                  <span className="scorecard-player-status">
                                    {status1}
                                  </span>
                                </div>
                              </div>
                            )}
                          </td>
                          <td className="col-player">
                            {p2 && (
                              <div className="scorecard-player-cell">
                                <span className="scorecard-pic-wrap">
                                  <img
                                    src={getPlayerImage(p2.id, p2.image)}
                                    alt={p2.name}
                                    className="scorecard-pic"
                                    onError={(e) => {
                                      e.currentTarget.onerror = null;
                                      e.currentTarget.src = PLACEHOLDER_IMAGE;
                                    }}
                                  />
                                  {p2.isCaptain && (
                                    <i className="fa-solid fa-crown scorecard-captain-badge" />
                                  )}
                                </span>
                                <div className="scorecard-player-info">
                                  <span className="scorecard-player-name">
                                    {p2.name}
                                    {p2.isCaptain && (
                                      <span className="scorecard-captain-tag">
                                        {" "}
                                        (C)
                                      </span>
                                    )}
                                  </span>
                                  <span className="scorecard-player-status">
                                    {status2}
                                  </span>
                                </div>
                              </div>
                            )}
                          </td>
                        </tr>,
                      );
                    }
                    return rows;
                  })()}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 1st Innings Tab */}
      {activeTab === "first" &&
        renderInningsScorecard(firstInningsTeam, secondInningsTeam.name, null)}

      {/* 2nd Innings Tab */}
      {activeTab === "second" &&
        renderInningsScorecard(
          secondInningsTeam,
          firstInningsTeam.name,
          firstInningsTeam.totalRuns + 1,
        )}

      {/* MVP Tab */}
      {activeTab === "mvp" && (
        <div className="scorecard-innings">
          {(potm || fotm) && (
            <div className="mvp-trophies">
              {potm && (
                <div className="mvp-trophy-card">
                  <i className="fa-solid fa-trophy mvp-trophy-icon" />
                  <div className="mvp-trophy-info">
                    <span className="mvp-trophy-label">
                      Player of the Match
                    </span>
                    <span className="mvp-trophy-name">
                      {potm.name}{" "}
                      <span className="mvp-trophy-team">
                        ({potm.teamName})
                      </span>
                    </span>
                    <span className="mvp-trophy-pts">
                      {potm.totalPts.toFixed(2)} pts
                    </span>
                  </div>
                </div>
              )}
              {fotm && (
                <div className="mvp-trophy-card">
                  <i className="fa-solid fa-fire mvp-trophy-icon" />
                  <div className="mvp-trophy-info">
                    <span className="mvp-trophy-label">
                      Fighter of the Match
                    </span>
                    <span className="mvp-trophy-name">
                      {fotm.name}{" "}
                      <span className="mvp-trophy-team">
                        ({fotm.teamName})
                      </span>
                    </span>
                    <span className="mvp-trophy-pts">
                      {fotm.totalPts.toFixed(2)} pts
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="scorecard-block">
            <h3 className="scorecard-section-title">MVP Leaderboard</h3>
            <div className="scorecard-table-wrap">
              <table className="scorecard-table">
                <thead>
                  <tr>
                    <th className="col-player">Player</th>
                    <th>Bat</th>
                    <th>Bowl</th>
                    <th>Field</th>
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {mvpRanked.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        style={{
                          textAlign: "center",
                          color: "var(--color-text-muted)",
                        }}
                      >
                        No MVP points recorded yet.
                      </td>
                    </tr>
                  ) : (
                    mvpRanked.map((p, idx) => (
                      <tr key={p.id}>
                        <td className="col-player">
                          <div className="scorecard-player-cell">
                            <span className="mvp-rank">{idx + 1}</span>
                            <span className="scorecard-pic-wrap">
                              <img
                                src={getPlayerImage(p.id, p.image)}
                                alt={p.name}
                                className="scorecard-pic"
                                onError={(e) => {
                                  e.currentTarget.onerror = null;
                                  e.currentTarget.src = PLACEHOLDER_IMAGE;
                                }}
                              />
                            </span>
                            <div className="scorecard-player-info">
                              <span className="scorecard-player-name">
                                {p.name}
                              </span>
                              <span className="scorecard-player-status">
                                {p.teamName}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td>{p.battingPts.toFixed(2)}</td>
                        <td>{p.bowlingPts.toFixed(2)}</td>
                        <td>{p.fieldingPts.toFixed(2)}</td>
                        <td className="mvp-total">{p.totalPts.toFixed(2)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Full Records Tab */}
      {activeTab === "records" && (
        <div className="scorecard-innings">
          <div className="scorecard-block full-records">
            <h3 className="scorecard-section-title">Full Records</h3>
            {match.ballEvents.length === 0 ? (
              <p className="records-empty">
                Ball-by-ball records will appear here as scoring begins.
              </p>
            ) : (
              ([firstInningsKey, secondInningsKey] as const).map(
                (inningsKey) => {
                  const inningsEvents = match.ballEvents.filter(
                    (e) => e.innings === inningsKey,
                  );
                  if (inningsEvents.length === 0) return null;

                  const byOver = new Map<number, BallEvent[]>();
                  for (const ev of inningsEvents) {
                    const o = ev.over || 1;
                    if (!byOver.has(o)) byOver.set(o, []);
                    byOver.get(o)!.push(ev);
                  }
                  const overs = Array.from(byOver.keys()).sort(
                    (a, b) => a - b,
                  );

                  return (
                    <section key={inningsKey} className="records-innings">
                      <h4>{match[inningsKey].name}</h4>
                      {overs.map((overNum) => {
                        const overEvents = byOver.get(overNum)!;
                        const figs = recordOverFigures(overEvents, inningsKey);
                        return (
                          <div key={overNum} className="records-over">
                            <div className="records-over-heading">
                              <strong>Over {overNum}</strong>
                              <div
                                className="live-over-balls"
                                aria-label="Over ball results"
                              >
                                {overEvents
                                  .filter((ev) => ev.delivery !== false)
                                  .map((ev) => {
                                    const val = recordBallValue(ev);
                                    return (
                                      <span
                                        key={ev.eventId}
                                        className={`over-ball-chip ${recordBallClass(val)}`}
                                      >
                                        {val}
                                      </span>
                                    );
                                  })}
                              </div>
                            </div>

                            <ol>
                              {overEvents.map((ev) => (
                                <li key={ev.eventId}>
                                  {ev.delivery !== false && (
                                    <span className="records-ball">
                                      {ev.legal
                                        ? `${overNum}.${ev.ball}`
                                        : `${overNum}.${ev.ball}*`}
                                    </span>
                                  )}
                                  {typeof ev.payload?.type === "string"
                                    ? describeBall(
                                        match[inningsKey],
                                        ev.payload ?? {},
                                        ev,
                                      )
                                    : ev.kind === "batter_change" &&
                                      ev.previousBatter &&
                                      ev.batter
                                    ? `${ev.previousBatter} (batter) is changed to ${ev.batter} (batter)`
                                    : ev.sentence}
                                </li>
                              ))}
                            </ol>

                            {(figs.batters.length > 0 ||
                              figs.bowlers.length > 0) && (
                              <div className="records-over-summary">
                                <div className="records-over-batters">
                                  {figs.batters.map((b) => (
                                    <span
                                      key={b.name}
                                      className={`records-over-player${b.isOut ? " is-out" : ""}`}
                                    >
                                      <strong>{b.name}</strong>
                                      <span>
                                        Runs {b.runs} &middot; Balls {b.balls}
                                      </span>
                                    </span>
                                  ))}
                                </div>
                                <div className="records-over-bowlers">
                                  {figs.bowlers.map((bw) => (
                                    <span
                                      key={bw.name}
                                      className="records-over-player"
                                    >
                                      <strong>{bw.name}</strong>
                                      <span>
                                        Wickets {bw.wickets} &middot; Runs{" "}
                                        {bw.runs}
                                      </span>
                                    </span>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </section>
                  );
                },
              )
            )}
          </div>
        </div>
      )}

      {showEndInningsOptions && (
        <div className="confirm-overlay" style={{ display: "flex", zIndex: 1100 }}>
          <div className="confirm-modal">
            <h2 className="add-player-title">Why are you ending this innings?</h2>
            <div className="confirm-actions" style={{ flexDirection: "column" }}>
              <button
                type="button"
                className="toolbar-btn toolbar-btn-primary"
                onClick={() => void finishInnings("all_out")}
              >
                Declare the team all out
              </button>
              <button
                type="button"
                className="toolbar-btn"
                onClick={() => void finishInnings("early")}
              >
                End innings early
              </button>
              <button
                type="button"
                className="toolbar-btn"
                onClick={() => setShowEndInningsOptions(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* End Match Confirm Modal */}
      {showEndConfirm && (
        <div className="confirm-overlay" style={{ display: "flex" }}>
          <div className="confirm-modal">
            <h2 className="add-player-title">End Match?</h2>
            <p>Do this only once both innings are finished.</p>
            <div className="confirm-actions">
              <button
                type="button"
                className="toolbar-btn"
                onClick={() => setShowEndConfirm(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="toolbar-btn toolbar-btn-danger"
                onClick={() => void handleEndMatch()}
              >
                End Match
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cancel Match Confirm Modal */}
      {showCancelConfirm && (
        <div className="confirm-overlay" style={{ display: "flex" }}>
          <div className="confirm-modal">
            <h2 className="add-player-title">Cancel Match?</h2>
            <p>This deletes the match permanently and cannot be undone.</p>
            <div className="confirm-actions">
              <button
                type="button"
                className="toolbar-btn"
                onClick={() => setShowCancelConfirm(false)}
              >
                Keep Match
              </button>
              <button
                type="button"
                className="toolbar-btn toolbar-btn-danger"
                onClick={() => void handleCancelMatch()}
              >
                Delete Match
              </button>
            </div>
          </div>
        </div>
      )}

      {sharedModals}
    </div>
  );
}
