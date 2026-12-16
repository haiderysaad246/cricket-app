import { useState, type ChangeEvent, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useAppData } from "../DataContext";
import type { Player } from "../domain";
import {
  PLACEHOLDER_IMAGE,
  createId,
  resizeImageToDataUrl,
  resolveImage,
} from "../helpers";

const roles: Player["role"][] = ["Batsmen", "Bowler", "All Rounder"];
const hands: Player["handed"][] = ["Right Handed", "Left Handed"];

export default function PlayerFormPage({ mode }: { mode: "new" | "edit" }) {
  const isEdit = mode === "edit";
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { players, save } = useAppData();
  const existing = players.find((player) => player._id === id);

  const [name, setName] = useState(existing?.name ?? "");
  const [role, setRole] = useState<Player["role"] | "">(existing?.role ?? "");
  const [handed, setHanded] = useState<Player["handed"] | "">(
    existing?.handed ?? "",
  );
  const [image, setImage] = useState<string | null>(existing?.image ?? null);
  const [image2, setImage2] = useState<string | null>(existing?.image2 ?? null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const handleImagePick =
    (setter: (val: string | null) => void) =>
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;
      try {
        const dataUrl = await resizeImageToDataUrl(file, 360);
        setter(dataUrl);
        setError("");
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Could not process image.",
        );
      }
    };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim() || !role || !handed) return;
    setSaving(true);
    setError("");
    try {
      await save("players", {
        _id: existing?._id ?? createId(),
        name: name.trim(),
        role,
        handed,
        image: image ?? existing?.image ?? null,
        image2: image2 ?? existing?.image2 ?? null,
        createdAt: existing?.createdAt ?? new Date().toISOString(),
      });
      navigate("/players");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not save player.",
      );
    } finally {
      setSaving(false);
    }
  };

  if (isEdit && !existing) {
    return (
      <div className="players-page">
        <p className="no-players">Player not found.</p>
      </div>
    );
  }

  return (
    <div className="players-page page-fade-in">
      <div className="add-player-form-wrapper form-pop-in">
        <div className="add-player-header">
          <h2 className="add-player-title">
            {isEdit ? "Edit Player" : "Add Player"}
          </h2>
          <Link
            to="/players"
            className="profile-back-btn"
            aria-label="Back to players"
          >
            <i className="fa-solid fa-xmark" />
          </Link>
        </div>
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
            <label htmlFor="name">Name</label>
            <input
              id="name"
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
            <label htmlFor="role">Role</label>
            <select
              id="role"
              name="role"
              required
              value={role}
              onChange={(event) =>
                setRole(event.target.value as Player["role"])
              }
            >
              <option value="" disabled>
                Select role
              </option>
              {roles.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </div>
          <div className="form-group">
            <label htmlFor="handed">Batting/Bowling Hand</label>
            <select
              id="handed"
              name="handed"
              required
              value={handed}
              onChange={(event) =>
                setHanded(event.target.value as Player["handed"])
              }
            >
              <option value="" disabled>
                Select hand
              </option>
              {hands.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label htmlFor="image">Main Profile Picture</label>
            {(isEdit || image) && (
              <img
                src={resolveImage(image)}
                alt="current"
                className="current-thumb"
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = PLACEHOLDER_IMAGE;
                }}
              />
            )}
            <input
              type="file"
              name="image"
              id="image"
              accept="image/png, image/jpeg, image/webp"
              onChange={(e) => void handleImagePick(setImage)(e)}
            />
            <small className="form-hint">
              {isEdit
                ? "Leave empty to keep current image."
                : "Optional. Square image recommended."}
            </small>
          </div>

          <div className="form-group">
            <label htmlFor="image2">
              Alternate Picture{!isEdit && " (shown on profile)"}
            </label>
            {(isEdit || image2) && (
              <img
                src={resolveImage(image2)}
                alt="current alternate"
                className="current-thumb"
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = PLACEHOLDER_IMAGE;
                }}
              />
            )}
            <input
              type="file"
              name="image2"
              id="image2"
              accept="image/png, image/jpeg, image/webp"
              onChange={(e) => void handleImagePick(setImage2)(e)}
            />
            <small className="form-hint">
              {isEdit
                ? "Leave empty to keep current image."
                : "Optional. Shown on player profile."}
            </small>
          </div>

          <div className="form-actions">
            <button
              type="button"
              className="toolbar-btn"
              onClick={() => navigate("/players")}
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
                {saving ? "Saving…" : isEdit ? "Save Changes" : "Add Player"}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
