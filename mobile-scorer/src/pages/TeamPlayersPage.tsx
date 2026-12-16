import { useMemo } from "react";
import { Link, useParams } from "react-router-dom";
import { useAppData } from "../DataContext";
import { computePlayerRanks } from "../stats";
import PlayerCard from "../components/PlayerCard";

export default function TeamPlayersPage() {
  const { id = "" } = useParams();
  const { players, teams, matches } = useAppData();
  const team = teams.find((item) => item._id === id);

  const ranks = useMemo(
    () => computePlayerRanks(players, matches),
    [players, matches],
  );

  if (!team) {
    return (
      <div className="players-page">
        <p className="no-players">Team not found.</p>
      </div>
    );
  }

  const roster = team.players
    .map((playerId) => players.find((player) => player._id === playerId))
    .filter((player) => player !== undefined);

  return (
    <div className="players-page page-fade-in">
      <div className="profile-header">
        <Link
          to="/teams"
          className="profile-back-btn"
          aria-label="Back to teams"
        >
          <i className="fa-solid fa-arrow-left" />
        </Link>
        <h1 className="profile-header-title">{team.name.toUpperCase()}</h1>
      </div>
      <div className="players-grid">
        {roster.length > 0 ? (
          roster.map((player, index) => (
            <PlayerCard
              key={player._id}
              player={player}
              rank={ranks.get(player._id)}
              style={{ "--stagger": index } as React.CSSProperties}
              captain={team.captain === player._id}
            />
          ))
        ) : (
          <p className="no-players">No players in this team yet.</p>
        )}
      </div>
    </div>
  );
}
