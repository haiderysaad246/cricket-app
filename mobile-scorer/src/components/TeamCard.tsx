import { Link } from "react-router-dom";
import type { Player, Team } from "../domain";
import { PLACEHOLDER_IMAGE, resolveImage } from "../helpers";
import CardMenu from "./CardMenu";

export default function TeamCard({
  team,
  players,
  onDelete,
  style,
}: {
  team: Team;
  players: Player[];
  onDelete: (team: Team) => void;
  style?: React.CSSProperties;
}) {
  const captain = players.find((player) => player._id === team.captain);

  return (
    <div className="player-card player-card-animated" style={style}>
      <Link to={`/teams/${team._id}`} className="player-card-link">
        <div className="player-pic-ring">
          <img
            src={resolveImage(team.logo)}
            alt={team.name}
            className="player-pic"
            onError={(e) => {
              e.currentTarget.onerror = null;
              e.currentTarget.src = PLACEHOLDER_IMAGE;
            }}
          />
        </div>
        <div className="player-info">
          <span className="player-name">{team.name}</span>
          <span className="player-meta">
            {team.players.length} players &middot; Capt. {captain?.name || "—"}
          </span>
        </div>
      </Link>
      <CardMenu label="Team options">
        <li>
          <Link className="dropdown-item" to={`/teams/${team._id}/edit`}>
            <i className="fa-solid fa-pen" />
            <span>Edit</span>
          </Link>
        </li>
        <li>
          <Link className="dropdown-item" to={`/teams/${team._id}/edit`}>
            <i className="fa-solid fa-user-plus" />
            <span>Add Player</span>
          </Link>
        </li>
        <li>
          <button
            type="button"
            className="dropdown-item delete-item"
            onClick={() => onDelete(team)}
          >
            <i className="fa-solid fa-trash" />
            <span>Delete</span>
          </button>
        </li>
      </CardMenu>
    </div>
  );
}
