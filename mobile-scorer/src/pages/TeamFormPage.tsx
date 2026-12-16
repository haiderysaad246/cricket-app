import { useState, type ChangeEvent, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useAppData } from "../DataContext";
import type { Player, Team } from "../domain";
import {
  PLACEHOLDER_IMAGE,
  createId,
  resizeImageToDataUrl,
  resolveImage,
} from "../helpers";
import ConfirmModal from "../components/ConfirmModal";
import TeamPlayerPicker from "../components/TeamPlayerPicker";

interface PendingTransfer {
  player: Player;
  sourceTeam: Team;
}

export default function TeamFormPage({ mode }: { mode: "new" | "edit" }) {
  const isEdit = mode === "edit";
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { players: allPlayers, teams, replaceTeams } = useAppData();
  const existing = teams.find((team) => team._id === id);

  const [name, setName] = useState(existing?.name ?? "");
  const [logo, setLogo] = useState<string | null>(existing?.logo ?? null);
  const [selectedIds, setSelectedIds] = useState<string[]>(
    existing?.players ?? [],
  );
  const [captain, setCaptain] = useState(existing?.captain ?? "");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerIds, setPickerIds] = useState<string[]>([]);
  const [pickerTransfers, setPickerTransfers] = useState<string[]>([]);
  const [transfers, setTransfers] = useState<string[]>([]);
  const [pendingTransfer, setPendingTransfer] =
    useState<PendingTransfer | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const otherTeams = teams.filter((team) => team._id !== id);
  const lockedOwners = new Map<string, Team>();
  for (const team of otherTeams) {
    for (const playerId of team.players) lockedOwners.set(playerId, team);
  }

  const selectedPlayers = selectedIds
    .map((playerId) => allPlayers.find((player) => player._id === playerId))
    .filter((player): player is Player => Boolean(player));

  const handleLogoPick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await resizeImageToDataUrl(file, 360);
      setLogo(dataUrl);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not process logo.");
    }
  };

  const openPicker = () => {
    setPickerIds(selectedIds);
    setPickerTransfers(transfers);
    setPickerOpen(true);
  };

  const togglePickerPlayer = (player: Player) => {
    setPickerIds((current) =>
      current.includes(player._id)
        ? current.filter((playerId) => playerId !== player._id)
        : [...current, player._id],
    );
    if (pickerIds.includes(player._id)) {
      setPickerTransfers((current) =>
        current.filter((playerId) => playerId !== player._id),
      );
    }
  };

  const confirmTransfer = () => {
    if (!pendingTransfer) return;
    setPickerIds((current) =>
      current.includes(pendingTransfer.player._id)
        ? current
        : [...current, pendingTransfer.player._id],
    );
    setPickerTransfers((current) =>
      current.includes(pendingTransfer.player._id)
        ? current
        : [...current, pendingTransfer.player._id],
    );
    setPendingTransfer(null);
  };

  const finishPicker = () => {
    setSelectedIds(pickerIds);
    setTransfers(
      pickerTransfers.filter((playerId) => pickerIds.includes(playerId)),
    );
    if (!pickerIds.includes(captain)) setCaptain("");
    setPickerOpen(false);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    if (selectedPlayers.length === 0) {
      setError("Please add at least one player to the team.");
      return;
    }
    if (selectedPlayers.length !== selectedIds.length) {
      setError("One or more selected players no longer exist.");
      return;
    }
    if (!captain || !selectedIds.includes(captain)) {
      setError("Please select a captain for the team.");
      return;
    }
    if (!name.trim()) {
      setError("Please enter a team name.");
      return;
    }

    setSaving(true);
    try {
      const team: Team = {
        _id: existing?._id ?? createId(),
        name: name.trim(),
        logo: logo ?? existing?.logo ?? null,
        players: selectedIds,
        captain,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
      };
      const updatedTeams = teams.map((currentTeam) => {
        if (currentTeam._id === team._id) return team;
        const remaining = currentTeam.players.filter(
          (playerId) => !transfers.includes(playerId),
        );
        if (remaining.length === currentTeam.players.length)
          return currentTeam;
        return {
          ...currentTeam,
          players: remaining,
          captain: transfers.includes(currentTeam.captain)
            ? remaining[0] ?? ""
            : currentTeam.captain,
        };
      });
      if (!existing) updatedTeams.push(team);
      await replaceTeams(updatedTeams);
      navigate("/teams");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not save team.",
      );
    } finally {
      setSaving(false);
    }
  };

  if (isEdit && !existing) {
    return (
      <div className="players-page">
        <p className="no-players">Team not found.</p>
      </div>
    );
  }

  return (
    <div className="players-page page-fade-in">
      <div className="add-player-form-wrapper form-pop-in">
        <h2 className="add-player-title">
          {isEdit ? "Edit Team" : "Add Team"}
        </h2>
        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}
        <form
          onSubmit={(event) => void submit(event)}
          className="add-player-form"
        >
          <div className="form-group">
            <label htmlFor="team-name">Team Name</label>
            <input
              id="team-name"
              name="name"
              type="text"
              autoComplete="off"
              required
              maxLength={70}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <div className="form-group">
            <label htmlFor="logo">Team Logo</label>
            {(isEdit || logo) && (
              <img
                src={resolveImage(logo)}
                alt="current logo"
                className="current-thumb"
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = PLACEHOLDER_IMAGE;
                }}
              />
            )}
            <input
              type="file"
              name="logo"
              id="logo"
              accept="image/png, image/jpeg, image/webp"
              onChange={(e) => void handleLogoPick(e)}
            />
            <small className="form-hint">
              {isEdit
                ? "Leave empty to keep current logo."
                : "Optional. PNG, JPG or WEBP."}
            </small>
          </div>

          <div className="form-group">
            <label>Team Players</label>
            <button
              type="button"
              className="toolbar-btn team-picker-btn"
              onClick={openPicker}
            >
              <i className="fa-solid fa-plus" />
              <span>Select Players</span>
            </button>
            <p className="turf-captain-hint">
              Tap a player's photo to make them captain
            </p>
            <div className="team-selected-chips">
              {selectedPlayers.map((player) => (
                <button
                  key={player._id}
                  type="button"
                  className={`turf-player-chip${captain === player._id ? " is-captain" : ""}`}
                  title={`Make ${player.name} captain`}
                  aria-pressed={captain === player._id}
                  onClick={() => setCaptain(player._id)}
                >
                  <span className="turf-chip-pic-wrap">
                    <img
                      src={resolveImage(player.image)}
                      alt={player.name}
                      onError={(e) => {
                        e.currentTarget.onerror = null;
                        e.currentTarget.src = PLACEHOLDER_IMAGE;
                      }}
                    />
                    {captain === player._id && (
                      <i className="fa-solid fa-crown turf-captain-badge" />
                    )}
                  </span>
                  <span>{player.name}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="form-actions">
            <button
              type="button"
              className="toolbar-btn"
              onClick={() => navigate("/teams")}
              disabled={saving}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="toolbar-btn toolbar-btn-primary"
              disabled={saving}
            >
              <i className={`fa-solid ${isEdit ? "fa-check" : "fa-plus"}`} />
              <span>
                {saving ? "Saving…" : isEdit ? "Save Changes" : "Add Team"}
              </span>
            </button>
          </div>
        </form>
      </div>

      <TeamPlayerPicker
        open={pickerOpen}
        allPlayers={allPlayers}
        selectedIds={pickerIds}
        lockedOwners={lockedOwners}
        onToggle={togglePickerPlayer}
        onRequestTransfer={(player, sourceTeam) =>
          setPendingTransfer({ player, sourceTeam })
        }
        onCancel={() => setPickerOpen(false)}
        onDone={finishPicker}
      />
      <ConfirmModal
        open={!!pendingTransfer}
        title="Transfer Player?"
        message={`Remove ${pendingTransfer?.player.name} from ${pendingTransfer?.sourceTeam.name} and add them to ${name.trim() || "this team"}? This change will be saved when you submit the team form.`}
        confirmLabel="Transfer Player"
        busy={false}
        onCancel={() => setPendingTransfer(null)}
        onConfirm={confirmTransfer}
      />
    </div>
  );
}
