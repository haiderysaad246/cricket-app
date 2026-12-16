import React from "react";
import ReactDOM from "react-dom/client";
import { HashRouter } from "react-router-dom";
import "bootstrap/dist/css/bootstrap.min.css";
import "@fortawesome/fontawesome-free/css/all.min.css";
import "../../public/css/style.css";
import "../../public/css/tokens.css";
import "../../public/css/navbar.css";
import "../../public/css/players.css";
import "../../public/css/modals.css";
import "../../public/css/live-scoring.css";
import "../../public/css/turfs.css";
import "../../public/css/points.css";
import "../../public/css/tcl.css";
import "../../public/css/players-react.css";
import "./mobile-shell.css";
import App from "./App";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <HashRouter>
      <App />
    </HashRouter>
  </React.StrictMode>,
);
