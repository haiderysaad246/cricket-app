import { useState } from "react";
import { Link } from "react-router-dom";
import { useAppData } from "../DataContext";
import type { Team } from "../domain";
import TeamCard from "../components/TeamCard";
import ConfirmModal from "../components/ConfirmModal";

export default function TeamsPage() {
  const { teams, players, remove } = useAppData();
  const [toDelete, setToDelete] = useState<Team | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const confirmDelete = async () => {
    if (!toDelete) return;
    setBusy(true);
    setError("");
    try {
      await remove("teams", toDelete._id);
      setToDelete(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not delete team.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="players-page page-fade-in">
      <div className="players-toolbar">
        <Link className="toolbar-btn toolbar-btn-primary" to="/teams/new">
          <i className="fa-solid fa-plus" />
          <span>Add Team</span>
        </Link>
      </div>

      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="players-grid">
        {teams.length > 0 ? (
          teams.map((team, index) => (
            <TeamCard
              key={team._id}
              team={team}
              players={players}
              onDelete={setToDelete}
              style={{ "--stagger": index } as React.CSSProperties}
            />
          ))
        ) : (
          <p className="no-players">No teams added yet.</p>
        )}
      </div>

      <ConfirmModal
        open={!!toDelete}
        title="Delete Team?"
        message={`Are you sure you want to delete ${toDelete?.name}? This can't be undone.`}
        confirmLabel="Delete"
        busy={busy}
        onCancel={() => setToDelete(null)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
