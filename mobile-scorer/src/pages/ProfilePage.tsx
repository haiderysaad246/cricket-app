import { useMemo } from "react";
import { Link, useParams } from "react-router-dom";
import { useAppData } from "../DataContext";
import { PLACEHOLDER_IMAGE, resolveImage } from "../helpers";
import { computePlayerProfileStats, computePlayerRanks } from "../stats";

export default function ProfilePage() {
  const { id = "" } = useParams();
  const { players, matches, tournaments } = useAppData();
  const player = players.find((p) => p._id === id);

  const ranks = useMemo(
    () => computePlayerRanks(players, matches),
    [players, matches],
  );
  const stats = useMemo(
    () =>
      player
        ? computePlayerProfileStats(player._id, matches, tournaments, player)
        : null,
    [player, matches, tournaments],
  );

  if (!player || !stats) {
    return (
      <div className="profile-page page-fade-in">
        <div className="profile-header">
          <Link to="/players" className="profile-back-btn" aria-label="Back to players">
            <i className="fa-solid fa-arrow-left" />
          </Link>
          <h1 className="profile-header-title">PROFILE</h1>
        </div>
        <p className="no-players">Player not found.</p>
      </div>
    );
  }

  const b = stats.turfStats.batting;
  const bw = stats.turfStats.bowling;
  const rank = ranks.get(player._id);

  const battingFields = [
    { label: "Runs", value: b.runs },
    { label: "Matches", value: b.matches },
    { label: "Innings", value: b.innings },
    { label: "Balls Faced", value: b.ballsFaced },
    { label: "Average", value: b.average },
    {
      label: "Average Dots / Over",
      value:
        b.ballsFaced > 0 ? ((b.dots * 6) / b.ballsFaced).toFixed(2) : "0.00",
    },
    { label: "Strike Rate", value: b.strikeRate },
    { label: "4s / 6s", value: `${b.fours} / ${b.sixes}` },
    {
      label: "Highest",
      value: b.highestBalls
        ? `${b.highest} (${b.highestBalls} balls)`
        : b.highest,
    },
  ];

  const bowlingFields = [
    { label: "Wickets", value: bw.wickets },
    { label: "Maidens", value: bw.maidens },
    { label: "Hat-tricks", value: bw.hatTricks },
    { label: "Innings", value: bw.innings },
    {
      label: "Average No Balls / Over",
      value:
        bw.ballsBowled > 0
          ? ((bw.noBalls * 6) / bw.ballsBowled).toFixed(2)
          : "0.00",
    },
    { label: "Overs", value: bw.overs },
    { label: "Wide Runs", value: bw.wideRuns },
    { label: "Ball Bowled", value: bw.ballsBowled },
    { label: "Average", value: bw.average },
    {
      label: "Average Runs / Over",
      value:
        bw.ballsBowled > 0
          ? ((bw.runsConceded * 6) / bw.ballsBowled).toFixed(2)
          : "0.00",
    },
    { label: "Economy Rate", value: bw.economyRate },
    {
      label: "Average Dots / Over",
      value:
        bw.ballsBowled > 0
          ? ((bw.dots * 6) / bw.ballsBowled).toFixed(2)
          : "0.00",
    },
    { label: "Strike Rate", value: bw.strikeRate },
  ];

  return (
    <div className="profile-page page-fade-in">
      <div className="profile-header">
        <Link
          to="/players"
          className="profile-back-btn"
          aria-label="Back to players"
        >
          <i className="fa-solid fa-arrow-left" />
        </Link>
        <h1 className="profile-header-title">PROFILE</h1>
      </div>

      <div className="profile-pic-section">
        <div className="profile-pic-ring">
          <img
            src={resolveImage(player.image2 || player.image)}
            alt={player.name}
            className="profile-pic"
            onError={(e) => {
              e.currentTarget.onerror = null;
              e.currentTarget.src = PLACEHOLDER_IMAGE;
            }}
          />
          <span className="profile-rank-badge">{rank || ""}</span>
        </div>
      </div>

      <div className="profile-name-row">
        <span className="profile-name">{player.name}</span>
        <span className="profile-meta">
          {player.handed} &middot; {player.role}
        </span>
        <Link to={`/players/${player._id}/edit`} className="profile-edit-link">
          <i className="fa-solid fa-pen" />
          <span>Edit Profile</span>
        </Link>
      </div>

      <div className="stats-tabs">
        <button type="button" className="stats-tab active">
          turf stats
        </button>
      </div>

      <div className="stats-section">
        <h3 className="stats-section-title">MVP Awards</h3>
        <div className="stats-grid">
          <div className="stat-item">
            <span className="stat-label">Match MVP</span>
            <span className="stat-value">{stats.matchMvpCount}</span>
          </div>
          <div className="stat-item">
            <span className="stat-label">Turf MVP</span>
            <span className="stat-value">{stats.turfMvpCount}</span>
          </div>
        </div>
      </div>

      <div className="stats-columns">
        <div className="stats-column active-panel">
          <div className="stats-section">
            <h3 className="stats-section-title">Batting Stats</h3>
            <div className="stats-grid">
              {battingFields.map((f) => (
                <div className="stat-item" key={f.label}>
                  <span className="stat-label">{f.label}</span>
                  <span className="stat-value">{f.value}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="stats-section">
            <h3 className="stats-section-title">Bowling Stats</h3>
            <div className="stats-grid">
              {bowlingFields.map((f) => (
                <div className="stat-item" key={f.label}>
                  <span className="stat-label">{f.label}</span>
                  <span className="stat-value">{f.value}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
