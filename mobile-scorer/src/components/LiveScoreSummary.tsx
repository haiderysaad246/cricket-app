import type { Match, Team } from "../domain";
import { PLACEHOLDER_IMAGE, overText, resolveImage } from "../helpers";

export interface MatchChainItem {
  id: string;
  label: string;
  isCurrent: boolean;
}

export default function LiveScoreSummary({
  match,
  teams,
  chain,
  showRotateStrikeButton,
  showEndInningsButton,
  onRotateStrike,
  onEndInnings,
  onEditWicketLimit,
  onChangeBatters,
  onChangeBowler,
  onSwitchChainMatch,
}: {
  match: Match;
  teams: Team[];
  chain: MatchChainItem[];
  showRotateStrikeButton: boolean;
  showEndInningsButton: boolean;
  onRotateStrike: () => void;
  onEndInnings: () => void;
  onEditWicketLimit?: () => void;
  onChangeBatters?: () => void;
  onChangeBowler?: () => void;
  onSwitchChainMatch?: (matchId: string) => void;
}) {
  const leftKey = match.currentInnings;
  const rightKey = leftKey === "team1" ? "team2" : "team1";
  const leftTeam = match[leftKey];
  const rightTeam = match[rightKey];

  const team1Doc = teams.find((t) => t._id === match.team1TeamId);
  const team2Doc = teams.find((t) => t._id === match.team2TeamId);
  const leftLogo = resolveImage(
    leftKey === "team1" ? team1Doc?.logo : team2Doc?.logo,
  );
  const rightLogo = resolveImage(
    rightKey === "team1" ? team1Doc?.logo : team2Doc?.logo,
  );

  const rightTeamDone =
    rightKey === match.battingFirst &&
    match.currentInnings !== match.battingFirst;

  const liveTeam = match[match.currentInnings];
  const liveStriker = liveTeam.batting.find(
    (p) => String(p.id) === String(liveTeam.strikerId),
  );
  const liveNonStriker = liveTeam.batting.find(
    (p) => String(p.id) === String(liveTeam.nonStrikerId),
  );
  const liveBowler = liveTeam.bowling.find(
    (p) => String(p.id) === String(liveTeam.currentBowlerId),
  );

  const battingIds = liveTeam.batting.map((p) => String(p.id));
  const activeBatters = [liveStriker, liveNonStriker]
    .filter((b): b is NonNullable<typeof b> => Boolean(b))
    .sort(
      (a, b) =>
        battingIds.indexOf(String(a.id)) - battingIds.indexOf(String(b.id)),
    );

  const liveExtras =
    (liveTeam.extraWides || 0) + (liveTeam.extraNoBalls || 0);
  const liveSecondKey = match.battingFirst === "team1" ? "team2" : "team1";
  const liveTarget =
    match.currentInnings === liveSecondKey
      ? (match[match.battingFirst].totalRuns || 0) + 1
      : null;

  const ballChipClass = (b: string) => {
    if (b === "W" || b.endsWith("W")) return "over-ball-wicket";
    if (b.startsWith("wd") || b.startsWith("nb")) return "over-ball-extra";
    if (b === "4" || b === "6") return "over-ball-boundary";
    return "over-ball-normal";
  };

  return (
    <div
      className={`live-score-card${onChangeBatters ? " can-edit-players" : ""}${onChangeBowler ? " can-change-bowler" : ""}`}
    >
      {match.result && <div className="live-result-banner">{match.result}</div>}

      <div className="live-score-row">
        <div className="live-score-team">
          <div className="live-team-badge live-team-badge-a">
            <img
              src={leftLogo}
              alt={leftTeam.name}
              onError={(e) => {
                e.currentTarget.onerror = null;
                e.currentTarget.src = PLACEHOLDER_IMAGE;
              }}
            />
          </div>
          <div className="live-team-name">{leftTeam.name}</div>
        </div>

        <div className="live-score-mid">
          {match.status === "live" && onEditWicketLimit ? (
            <>
              <button
                type="button"
                className="live-score-value live-score-value-editable"
                title="Tap to set or clear this innings' wicket limit"
                onClick={onEditWicketLimit}
              >
                {leftTeam.totalRuns || 0}/{leftTeam.wickets || 0}
                {leftTeam.wicketLimit ? (
                  <span className="live-wicket-limit-label">
                    {" "}
                    (limit {leftTeam.wicketLimit})
                  </span>
                ) : null}
              </button>
              <div className="live-score-overs">
                ({overText(leftTeam)} ov)
              </div>
              <div className="live-wicket-limit-hint">
                Tap score to set wicket limit
              </div>
            </>
          ) : (
            <>
              <div className="live-score-value">
                {leftTeam.totalRuns || 0}/{leftTeam.wickets || 0}
              </div>
              <div className="live-score-overs">
                ({overText(leftTeam)} ov)
              </div>
            </>
          )}
        </div>

        <div className="live-score-vs">VS</div>

        <div
          className={`live-score-mid ${rightTeamDone ? "live-innings-done" : ""}`}
        >
          <div className="live-score-value">
            {rightTeam.totalRuns || 0}/{rightTeam.wickets || 0}
          </div>
          <div className="live-score-overs">({overText(rightTeam)} ov)</div>
        </div>

        <div
          className={`live-score-team ${rightTeamDone ? "live-innings-done" : ""}`}
        >
          <div className="live-team-badge live-team-badge-b">
            <img
              src={rightLogo}
              alt={rightTeam.name}
              onError={(e) => {
                e.currentTarget.onerror = null;
                e.currentTarget.src = PLACEHOLDER_IMAGE;
              }}
            />
          </div>
          <div className="live-team-name">{rightTeam.name}</div>
        </div>
      </div>

      {(liveBowler || liveStriker || liveNonStriker) && (
        <>
          <div className="live-inplay-grid">
            <div
              className="live-batters-col"
              role={onChangeBatters ? "button" : undefined}
              tabIndex={onChangeBatters ? 0 : undefined}
              aria-label={onChangeBatters ? "Change batters" : undefined}
              title={onChangeBatters ? "Tap to change batters" : undefined}
              onClick={onChangeBatters}
              onKeyDown={(event) => {
                if (
                  !onChangeBatters ||
                  (event.key !== "Enter" && event.key !== " ")
                ) {
                  return;
                }
                event.preventDefault();
                onChangeBatters();
              }}
            >
              <div className="live-inplay-heading">Batters</div>
              {activeBatters.map((batter) => {
                const isOnStrike =
                  String(batter.id) === String(liveTeam.strikerId);
                return (
                  <div key={batter.id} className="live-player-line">
                    <span
                      className={`on-strike-dot${isOnStrike ? " is-active" : ""}`}
                    />
                    <span className="live-player-name">
                      {batter.name}{" "}
                      <i
                        className="fa-solid fa-cricket-bat-ball"
                        style={{
                          visibility: isOnStrike ? "visible" : "hidden",
                        }}
                      />
                    </span>
                    <span className="live-player-stat">
                      {batter.runs}/{batter.balls}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="live-bowler-col">
              <div className="live-inplay-heading">Bowler</div>
              {liveBowler && (
                <div
                  className="live-player-line"
                  role={onChangeBowler ? "button" : undefined}
                  tabIndex={onChangeBowler ? 0 : undefined}
                  aria-label={onChangeBowler ? "Change bowler" : undefined}
                  title={onChangeBowler ? "Tap to change bowler" : undefined}
                  onClick={onChangeBowler}
                  onKeyDown={(event) => {
                    if (
                      !onChangeBowler ||
                      (event.key !== "Enter" && event.key !== " ")
                    ) {
                      return;
                    }
                    event.preventDefault();
                    onChangeBowler();
                  }}
                >
                  <span className="live-player-name">{liveBowler.name}</span>
                  <span className="live-player-stat">
                    {liveBowler.runs || 0}/{liveBowler.wickets || 0}
                  </span>
                </div>
              )}
              <div className="live-over-balls">
                {(liveTeam.currentOverBalls || []).map((b, idx) => (
                  <span
                    key={idx}
                    className={`over-ball-chip ${ballChipClass(b)}`}
                  >
                    {b}
                  </span>
                ))}
                {!(liveTeam.currentOverBalls || []).length && (
                  <span className="live-over-empty">Over not started</span>
                )}
              </div>
            </div>
          </div>

          {liveTarget !== null && !match.result && (
            <div className="live-needed-row">
              Need {Math.max(liveTarget - (liveTeam.totalRuns || 0), 0)} runs
              in{" "}
              {Math.max(match.overs * 6 - (liveTeam.legalBalls || 0), 0)} balls
            </div>
          )}
        </>
      )}

      <div className="live-summary-footer">
        {chain.length > 1 && onSwitchChainMatch && (
          <div className="live-chain-switcher">
            <i className="fa-solid fa-trophy live-chain-switcher-icon" />
            <select
              className="live-chain-select"
              value={match._id}
              onChange={(e) => {
                if (e.target.value) onSwitchChainMatch(e.target.value);
              }}
            >
              {chain.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
        )}

        {showRotateStrikeButton && match.status === "live" ? (
          <div className="live-footer-item">
            <button
              type="button"
              className="live-rotate-strike-btn"
              onClick={onRotateStrike}
              title="Rotate strike"
              aria-label="Rotate strike"
            >
              <i className="fa-solid fa-rotate" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div className="live-footer-item" />
        )}

        <div className="live-footer-item">
          <span className="live-footer-label">Extras</span>
          <span className="live-footer-value">
            {liveExtras}{" "}
            <span className="scorecard-extras-detail">
              (W {liveTeam.extraWides || 0}, NB {liveTeam.extraNoBalls || 0}) ={" "}
              {liveExtras}
            </span>
          </span>
        </div>

        <div className="live-footer-item live-footer-item-right">
          {showEndInningsButton && match.status === "live" && (
            <button
              type="button"
              className="live-end-innings-btn"
              onClick={onEndInnings}
              title="End innings"
              aria-label="End innings"
            >
              <i className="fa-solid fa-check" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
