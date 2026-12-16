import { useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAppData } from "../DataContext";
import { PLACEHOLDER_IMAGE, resolveImage } from "../helpers";
import { computePointsTable } from "../stats";

export default function PointsPage() {
  const [searchParams] = useSearchParams();
  const tournamentId = searchParams.get("tournament");
  const { matches, teams, tournaments } = useAppData();

  const tournament = tournamentId
    ? tournaments.find((t) => t._id === tournamentId)
    : null;

  const table = useMemo(
    () => computePointsTable(matches, teams, tournamentId),
    [matches, teams, tournamentId],
  );

  return (
    <div className="players-page page-fade-in">
      {tournament && (
        <Link
          to={`/tcl/session/${tournament._id}`}
          className="score-page-back-link"
          style={{ marginBottom: "12px", display: "inline-flex" }}
        >
          <i className="fa-solid fa-arrow-left" />
          <span>Back to {tournament.name}</span>
        </Link>
      )}
      <h2 style={{ margin: "16px 0", color: "var(--color-text)" }}>
        Points Table {tournamentId ? "(Tournament)" : ""}
      </h2>

      {table.length === 0 ? (
        <p className="no-players">No completed matches found yet.</p>
      ) : (
        <div className="points-table-wrap">
          <table className="scorecard-table points-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Team</th>
                <th>P</th>
                <th>W</th>
                <th>L</th>
                <th>T</th>
                <th>NR</th>
                <th>Pts</th>
                <th>NNR</th>
              </tr>
            </thead>
            <tbody>
              {table.map((row, idx) => (
                <tr key={row.key}>
                  <td>{idx + 1}</td>
                  <td>
                    <div className="points-team-cell">
                      <div className="points-team-avatar player-pic-ring">
                        <img
                          src={resolveImage(row.logo)}
                          alt={row.name}
                          className="points-team-logo player-pic"
                          onError={(e) => {
                            e.currentTarget.onerror = null;
                            e.currentTarget.src = PLACEHOLDER_IMAGE;
                          }}
                        />
                      </div>
                      <div className="points-team-name">
                        {row.id ? (
                          <Link to={`/teams/${row.id}`}>{row.name}</Link>
                        ) : (
                          row.name
                        )}
                      </div>
                    </div>
                  </td>
                  <td>{row.played}</td>
                  <td>{row.wins}</td>
                  <td>{row.losses}</td>
                  <td>{row.ties}</td>
                  <td>{row.netRuns}</td>
                  <td>{row.points}</td>
                  <td>{(row.nrr >= 0 ? "+" : "") + row.nrr.toFixed(3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
