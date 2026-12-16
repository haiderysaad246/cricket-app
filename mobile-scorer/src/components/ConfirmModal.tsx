import { createPortal } from "react-dom";

export default function ConfirmModal({
  open,
  title,
  message,
  confirmLabel,
  onCancel,
  onConfirm,
  busy,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
  busy: boolean;
}) {
  if (!open) return null;
  return createPortal(
    <div
      className="confirm-overlay confirm-overlay-visible"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div className="confirm-modal">
        <h2 className="add-player-title">{title}</h2>
        <p>{message}</p>
        <div className="confirm-actions">
          <button type="button" className="toolbar-btn" onClick={onCancel} disabled={busy}>Cancel</button>
          <button type="button" className="toolbar-btn toolbar-btn-danger" onClick={onConfirm} disabled={busy}>
            <i className="fa-solid fa-trash" />
            <span>{busy ? "Deleting…" : confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
