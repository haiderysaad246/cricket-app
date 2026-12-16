import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { Player, Team } from "../domain";
import { PLACEHOLDER_IMAGE, resolveImage } from "../helpers";

export default function TeamPlayerPicker({
  open,
  allPlayers,
  selectedIds,
  lockedOwners,
  onToggle,
  onRequestTransfer,
  onCancel,
  onDone,
}: {
  open: boolean;
  allPlayers: Player[];
  selectedIds: string[];
  lockedOwners: Map<string, Team>;
  onToggle: (player: Player) => void;
  onRequestTransfer: (player: Player, sourceTeam: Team) => void;
  onCancel: () => void;
  onDone: () => void;
}) {
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (open) setSearch("");
  }, [open]);

  const players = useMemo(() => {
    const query = search.trim().toLowerCase();
    return allPlayers
      .filter(
        (player) =>
          !query ||
          player.name.toLowerCase().includes(query) ||
          player.role.toLowerCase().includes(query) ||
          player.handed.toLowerCase().includes(query),
      )
      .slice()
      .sort((left, right) => {
        const leftIndex = selectedIds.indexOf(left._id);
        const rightIndex = selectedIds.indexOf(right._id);
        if (leftIndex !== -1 && rightIndex !== -1) return leftIndex - rightIndex;
        if (leftIndex !== -1) return -1;
        if (rightIndex !== -1) return 1;
        return allPlayers.indexOf(left) - allPlayers.indexOf(right);
      });
  }, [allPlayers, search, selectedIds]);

  if (!open) return null;

  return createPortal(
    <div
      className="confirm-overlay confirm-overlay-visible"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div className="confirm-modal picker-modal">
        <h2 className="add-player-title">Select Players</h2>
        <input
          type="text"
          className="picker-search-input"
          placeholder="Search players..."
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          aria-label="Search players"
        />
        <div className="players-grid picker-grid">
          {players.length > 0 ? (
            players.map((player) => {
              const selected = selectedIds.includes(player._id);
              const owner = lockedOwners.get(player._id);
              const locked = Boolean(owner) && !selected;
              const activate = () => {
                if (owner && !selected) onRequestTransfer(player, owner);
                else onToggle(player);
              };
              return (
                <div
                  key={player._id}
                  className={`player-card picker-player-card${selected ? " picker-selected" : ""}${locked ? " picker-disabled" : ""}`}
                  role="button"
                  tabIndex={0}
                  aria-pressed={selected}
                  onClick={activate}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      activate();
                    }
                  }}
                >
                  <div className="player-card-link">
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
                    </div>
                    <div className="player-info">
                      <span className="player-name">{player.name}</span>
                      <span className="player-meta">
                        {locked
                          ? `On ${owner?.name || "another team"} · tap to transfer`
                          : `${player.handed} · ${player.role}`}
                      </span>
                    </div>
                  </div>
                  <i className="fa-solid fa-circle-check picker-check-icon" />
                </div>
              );
            })
          ) : (
            <p className="no-players">No players found.</p>
          )}
        </div>
        <div className="form-actions">
          <button type="button" className="toolbar-btn" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="toolbar-btn toolbar-btn-primary"
            onClick={onDone}
          >
            <i className="fa-solid fa-check" />
            <span>Done</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
