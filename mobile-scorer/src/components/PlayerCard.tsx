import { Link } from "react-router-dom";
import type { Player } from "../domain";
import { PLACEHOLDER_IMAGE, resolveImage } from "../helpers";
import CardMenu from "./CardMenu";

export default function PlayerCard({
  player,
  rank,
  onDelete,
  style,
  captain = false,
}: {
  player: Player;
  rank?: number;
  onDelete?: (player: Player) => void;
  style?: React.CSSProperties;
  captain?: boolean;
}) {
  return (
    <div className="player-card player-card-animated" style={style}>
      <Link to={`/players/${player._id}/profile`} className="player-card-link">
        <div className="player-pic-ring">
          <img
            src={resolveImage(player.image)}
            alt={player.name}
            className="player-pic"
            onError={(e) => {
              e.currentTarget.onerror = null;
              e.currentTarget.src = PLACEHOLDER_IMAGE;
            }}
          />
          {captain ? (
            <i className="fa-solid fa-crown turf-captain-badge" title="Captain" />
          ) : (
            <span className="player-rank-badge">{rank || ""}</span>
          )}
        </div>
        <div className="player-info">
          <span className="player-name">{player.name}</span>
          <span className="player-meta">
            {player.handed} &middot; {player.role}
          </span>
        </div>
      </Link>
      {onDelete && (
        <CardMenu>
          <li>
            <Link className="dropdown-item" to={`/players/${player._id}/edit`}>
              <i className="fa-solid fa-pen" />
              <span>Edit</span>
            </Link>
          </li>
          <li>
            <button
              type="button"
              className="dropdown-item delete-item"
              onClick={() => onDelete(player)}
            >
              <i className="fa-solid fa-trash" />
              <span>Delete</span>
            </button>
          </li>
        </CardMenu>
      )}
    </div>
  );
}
