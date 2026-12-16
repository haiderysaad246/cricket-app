import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useAppData } from "../DataContext";
import type { Player } from "../domain";
import { computePlayerRanks } from "../stats";
import PlayerCard from "../components/PlayerCard";
import ConfirmModal from "../components/ConfirmModal";

export default function PlayersPage() {
  const { players, teams, matches, save, remove } = useAppData();
  const [toDelete, setToDelete] = useState<Player | null>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");

  const ranks = useMemo(
    () => computePlayerRanks(players, matches),
    [players, matches],
  );

  const filteredPlayers = useMemo(() => {
    const query = search.trim().toLowerCase();
    return query
      ? players.filter(
          (player) =>
            player.name.toLowerCase().includes(query) ||
            player.role.toLowerCase().includes(query) ||
            player.handed.toLowerCase().includes(query),
        )
      : players;
  }, [players, search]);

  const confirmDelete = async () => {
    if (!toDelete) return;
    setBusy(true);
    setError("");
    try {
      await remove("players", toDelete._id);
      for (const team of teams.filter((item) =>
        item.players.includes(toDelete._id),
      )) {
        const remaining = team.players.filter((id) => id !== toDelete._id);
        await save("teams", {
          ...team,
          players: remaining,
          captain: team.captain === toDelete._id ? remaining[0] ?? "" : team.captain,
        });
      }
      setToDelete(null);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not delete player.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="players-page page-fade-in">
      <div className="players-toolbar">
        <Link className="toolbar-btn toolbar-btn-primary" to="/players/new">
          <i className="fa-solid fa-plus" />
          <span>Add Player</span>
        </Link>
      </div>

      {players.length > 0 && (
        <div className="players-search">
          <i className="fa-solid fa-magnifying-glass players-search-icon" />
          <input
            type="text"
            className="players-search-input"
            placeholder="Search players by name, role, or handedness…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search players"
          />
          {search && (
            <button
              type="button"
              className="players-search-clear"
              onClick={() => setSearch("")}
              aria-label="Clear search"
            >
              <i className="fa-solid fa-xmark" />
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
      <div className="players-grid">
        {players.length === 0 ? (
          <p className="no-players">No players added yet.</p>
        ) : filteredPlayers.length > 0 ? (
          filteredPlayers.map((player, index) => (
            <PlayerCard
              key={player._id}
              player={player}
              rank={ranks.get(player._id)}
              onDelete={setToDelete}
              style={{ "--stagger": index } as React.CSSProperties}
            />
          ))
        ) : (
          <p className="no-players">No players match "{search}".</p>
        )}
      </div>

      <ConfirmModal
        open={!!toDelete}
        title="Delete Player?"
        message={`Are you sure you want to delete ${toDelete?.name}? This can't be undone.`}
        confirmLabel="Delete"
        busy={busy}
        onCancel={() => setToDelete(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
