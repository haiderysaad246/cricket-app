import { useEffect, useRef, useState, type ReactNode } from "react";

export default function CardMenu({
  children,
  label = "Player options",
}: {
  children: ReactNode;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, [open]);

  useEffect(() => {
    const card = ref.current?.closest(".player-card");
    card?.classList.toggle("menu-open", open);
    return () => card?.classList.remove("menu-open");
  }, [open]);

  return (
    <div className="player-menu dropdown" ref={ref}>
      <button
        className="menu-btn"
        type="button"
        aria-expanded={open}
        aria-label={label}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen((value) => !value);
        }}
      >
        <i className="fa-solid fa-ellipsis-vertical" />
      </button>
      <ul
        className={`dropdown-menu player-dropdown${open ? " show" : ""}`}
        onClick={() => setOpen(false)}
      >
        {children}
      </ul>
    </div>
  );
}
