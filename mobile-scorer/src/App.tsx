import { useEffect, useRef, useState } from "react";
import {
  Link,
  NavLink,
  Navigate,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { DataProvider, useAppData } from "./DataContext";
import PlayersPage from "./pages/PlayersPage";
import PlayerFormPage from "./pages/PlayerFormPage";
import ProfilePage from "./pages/ProfilePage";
import TeamsPage from "./pages/TeamsPage";
import TeamFormPage from "./pages/TeamFormPage";
import TeamPlayersPage from "./pages/TeamPlayersPage";
import PointsPage from "./pages/PointsPage";
import TclListPage from "./pages/TclListPage";
import TclSessionPage from "./pages/TclSessionPage";
import TclMatchPage from "./pages/TclMatchPage";

export default function App() {
  return (
    <DataProvider>
      <AppShell />
    </DataProvider>
  );
}

function AppShell() {
  const { ready, error, matches } = useAppData();
  const { pathname } = useLocation();
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (event: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(event.target as Node)) {
        setMoreOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [moreOpen]);

  if (!ready) {
    return (
      <div className="players-page">
        <p className="no-players">Loading…</p>
      </div>
    );
  }

  // Hide navbar only on full-page scorer (/tcl/matches/:id/score), matching PWA views/turfs/score.ejs
  const isScoreRoute = /^\/tcl\/matches\/[^/]+\/score$/.test(pathname);

  // Contextual ?tournament= link for Points nav item, matching PWA navbar.ejs
  let activeTournamentId: string | null = null;
  const sessionMatch = pathname.match(/^\/tcl\/session\/([^/]+)/);
  if (sessionMatch) activeTournamentId = sessionMatch[1];
  const liveMatchRoute = pathname.match(/^\/tcl\/matches\/([^/]+)/);
  if (liveMatchRoute) {
    const found = matches.find((m) => m._id === liveMatchRoute[1]);
    if (found?.tournamentId) activeTournamentId = found.tournamentId;
  }
  const pointsTo = activeTournamentId
    ? `/points?tournament=${activeTournamentId}`
    : "/points";

  return (
    <div className="mobile-app">
      {!isScoreRoute && (
        <div className="navbar-float-wrapper">
          <nav className="navbar-pill" aria-label="Main navigation">
            <NavLink
              to="/players"
              className={({ isActive }) =>
                `nav-item nav-player${isActive ? " active" : ""}`
              }
            >
              <i className="fa-solid fa-people-group nav-icon" />
              <span className="nav-label">Players</span>
            </NavLink>
            <NavLink
              to="/tcl"
              className={({ isActive }) =>
                `nav-item nav-tcl${isActive ? " active" : ""}`
              }
            >
              <i className="fa-solid fa-trophy nav-icon" />
              <span className="nav-label">TCL</span>
            </NavLink>
            <NavLink
              to="/teams"
              className={({ isActive }) =>
                `nav-item nav-team${isActive ? " active" : ""}`
              }
            >
              <i className="fa-solid fa-shield-halved nav-icon" />
              <span className="nav-label">Teams</span>
            </NavLink>
            <NavLink
              to={pointsTo}
              className={({ isActive }) =>
                `nav-item nav-points${isActive ? " active" : ""}`
              }
            >
              <i className="fa-solid fa-list-ol nav-icon" />
              <span className="nav-label">Points</span>
            </NavLink>
            <div className="nav-more-wrap" ref={moreRef}>
              <button
                className="nav-item nav-more"
                type="button"
                aria-label="More options"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((open) => !open)}
              >
                <i className="fa-solid fa-ellipsis nav-icon" />
                <span className="nav-label">More</span>
              </button>
              {moreOpen && (
                <div className="nav-more-popover" role="menu">
                  <Link className="nav-more-item" to="/players/new">
                    <i className="fa-solid fa-user-plus" />
                    <span>Add Player</span>
                  </Link>
                  <Link className="nav-more-item" to="/teams/new">
                    <i className="fa-solid fa-shield-halved" />
                    <span>Add Team</span>
                  </Link>
                  <Link className="nav-more-item" to="/points">
                    <i className="fa-solid fa-list-ol" />
                    <span>All Points Table</span>
                  </Link>
                </div>
              )}
            </div>
          </nav>
        </div>
      )}
      {error && (
        <div className="players-page">
          <div className="form-error" role="alert">
            Local storage error: {error}
          </div>
        </div>
      )}
      <Routes>
        <Route path="/players" element={<PlayersPage />} />
        <Route path="/players/new" element={<PlayerFormPage mode="new" />} />
        <Route path="/players/:id/profile" element={<ProfilePage />} />
        <Route
          path="/players/:id/edit"
          element={<PlayerFormPage mode="edit" />}
        />
        <Route path="/teams" element={<TeamsPage />} />
        <Route path="/teams/new" element={<TeamFormPage mode="new" />} />
        <Route path="/teams/:id/edit" element={<TeamFormPage mode="edit" />} />
        <Route path="/teams/:id" element={<TeamPlayersPage />} />
        <Route path="/points" element={<PointsPage />} />
        <Route path="/tcl" element={<TclListPage />} />
        <Route path="/tcl/session/:id" element={<TclSessionPage />} />
        <Route
          path="/tcl/matches/:matchId"
          element={<TclMatchPage scorerMode={false} />}
        />
        <Route
          path="/tcl/matches/:matchId/score"
          element={<TclMatchPage scorerMode={true} />}
        />
        <Route path="*" element={<Navigate to="/players" replace />} />
      </Routes>
    </div>
  );
}
