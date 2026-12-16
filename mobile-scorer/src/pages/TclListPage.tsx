import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAppData } from "../DataContext";
import { createTournament } from "../helpers";

export default function TclListPage() {
  const { tournaments, save } = useAppData();
  const navigate = useNavigate();

  const [showAddModal, setShowAddModal] = useState(false);
  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  const [overs, setOvers] = useState("6");
  const [allowSuperOver, setAllowSuperOver] = useState(true);
  const [totalFixtures, setTotalFixtures] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setFormError("Tournament name is required.");
      return;
    }
    const numOvers = parseInt(overs, 10);
    if (isNaN(numOvers) || numOvers < 1) {
      setFormError("Overs must be a number of at least 1.");
      return;
    }
    const numFixtures = totalFixtures ? parseInt(totalFixtures, 10) : null;
    if (totalFixtures && (isNaN(numFixtures!) || numFixtures! < 1)) {
      setFormError("Total fixtures must be a positive number.");
      return;
    }

    const tournament = createTournament(
      name,
      date || null,
      numOvers,
      allowSuperOver,
      numFixtures,
    );

    try {
      await save("tournaments", tournament);
      setShowAddModal(false);
      resetForm();
      navigate(`/tcl/session/${tournament._id}`);
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : "Failed to create tournament.");
    }
  };

  const resetForm = () => {
    setName("");
    setDate("");
    setOvers("6");
    setAllowSuperOver(true);
    setTotalFixtures("");
    setFormError(null);
  };

  return (
    <div className="players-page tcl-theme">
      <div className="players-toolbar">
        <button
          className="toolbar-btn toolbar-btn-primary"
          type="button"
          onClick={() => {
            resetForm();
            setShowAddModal(true);
          }}
        >
          <i className="fa-solid fa-plus" />
          <span>Add Tournament</span>
        </button>
      </div>

      {tournaments.length === 0 ? (
        <p className="no-players">No tournaments yet. Add one to get started.</p>
      ) : (
        <div className="fixture-list">
          {tournaments
            .slice()
            .sort(
              (a, b) =>
                (Date.parse(b.createdAt) || 0) -
                (Date.parse(a.createdAt) || 0),
            )
            .map((t) => (
              <Link
                key={t._id}
                to={`/tcl/session/${t._id}`}
                className="fixture-card"
              >
                <div className="fixture-card-top">
                  <i className="fa-solid fa-trophy fixture-card-folder-icon" />
                  <div className="fixture-card-title">{t.name}</div>
                </div>
                {t.date && <div className="fixture-card-meta">{t.date}</div>}
              </Link>
            ))}
        </div>
      )}

      {showAddModal && (
        <div className="confirm-overlay" style={{ display: "flex" }}>
          <div className="confirm-modal turf-form-modal">
            <h2 className="add-player-title">Add Tournament</h2>

            {formError && (
              <div className="form-error" role="alert" style={{ marginBottom: "12px" }}>
                {formError}
              </div>
            )}

            <form onSubmit={handleCreate} className="add-player-form">
              <div className="form-group">
                <label htmlFor="tournamentName">Tournament Name</label>
                <input
                  type="text"
                  id="tournamentName"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="off"
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="tournamentDate">Date</label>
                <input
                  type="date"
                  id="tournamentDate"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  autoComplete="off"
                />
              </div>

              <div className="form-group">
                <label htmlFor="tournamentOvers">Overs per innings</label>
                <input
                  type="number"
                  id="tournamentOvers"
                  min="1"
                  value={overs}
                  onChange={(e) => setOvers(e.target.value)}
                  autoComplete="off"
                  required
                />
              </div>

              <div className="form-group">
                <label className="tcl-toggle-row" htmlFor="allowSuperOver">
                  <span>
                    <strong>Allow Super Over</strong>
                    <br />
                    <small className="form-hint">Create a Super Over when a TCL match is tied.</small>
                  </span>
                  <span className="tcl-toggle">
                    <input
                      type="checkbox"
                      id="allowSuperOver"
                      checked={allowSuperOver}
                      onChange={(e) => setAllowSuperOver(e.target.checked)}
                    />
                    <span className="tcl-toggle-slider" />
                  </span>
                </label>
              </div>

              <div className="form-group">
                <label htmlFor="totalFixtures">Total fixtures (optional)</label>
                <input
                  type="number"
                  id="totalFixtures"
                  min="1"
                  placeholder="e.g. 6"
                  value={totalFixtures}
                  onChange={(e) => setTotalFixtures(e.target.value)}
                  autoComplete="off"
                />
                <small className="form-hint">
                  If set, you cannot schedule more than this many matches.
                </small>
              </div>

              <div className="form-actions">
                <button
                  type="button"
                  className="toolbar-btn"
                  onClick={() => {
                    setShowAddModal(false);
                    resetForm();
                  }}
                >
                  Cancel
                </button>
                <button type="submit" className="toolbar-btn toolbar-btn-primary">
                  <i className="fa-solid fa-check" />
                  <span>Create</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
