require("dotenv").config();

const fs = require("fs");
const express = require("express");
const path = require("path");
const compression = require("compression");

const connectDB = require("./config/db");
const pageRoutes = require("./routes/page.routes");
const playerRoutes = require("./routes/player.routes"); // legacy EJS fallback (used until `client/` is built)
const playersApiRoutes = require("./routes/players.api.routes");
const teamsApiRoutes = require("./routes/teams.api.routes");
const turfRoutes = require("./routes/turf.routes");
const tclRoutes = require("./routes/tcl.routes");
const pointsRoutes = require("./routes/points.routes");
const authRoutes = require("./routes/auth.routes");
const { attachRole } = require("./middlewares/auth.middleware");

const app = express();
const PORT = process.env.PORT || 3000;
const CLIENT_DIST = path.join(__dirname, "client", "dist");
const hasReactBuild = fs.existsSync(path.join(CLIENT_DIST, "index.html"));

// Changes on every deploy (Render sets RENDER_GIT_COMMIT). Pages add it to their
// CSS/JS URLs as ?av=<id>, so those files can be cached by the browser for a long
// time yet are re-downloaded right after a new deploy.
const ASSET_VERSION = (process.env.RENDER_GIT_COMMIT || String(Date.now())).slice(0, 12);
app.locals.assetQuery = "?av=" + ASSET_VERSION;     // for URLs with no query string yet
app.locals.assetQueryAmp = "&av=" + ASSET_VERSION;  // for URLs that already have ?v=...

connectDB();

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));

// gzip/brotli-style compression for HTML, JSON, CSS and JS responses.
app.use(compression());

app.use(express.static(path.join(__dirname, "public"), {
  setHeaders: (res, filePath) => {
    if (filePath.match(/\.(css|js)$/)) {
      if (res.req && res.req.query && res.req.query.av) {
        // Versioned URL (?av=<deploy id>): the content can never change under this URL.
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else {
        // Any other URL: the browser may keep a copy but must re-check it every time
        // (cheap 304 when unchanged), so edited files are never served stale.
        res.setHeader("Cache-Control", "no-cache");
      }
    }
  }
}));

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(attachRole);

// Make the current URL path available in every EJS template as `currentPath`
app.use((req, res, next) => {
    res.locals.currentPath = req.path;
    next();
});

app.use("/", authRoutes);
app.use("/", pageRoutes);
app.use("/api/players", playersApiRoutes);
app.use("/api/teams", teamsApiRoutes); // JSON API for React — admin-gated per-route (create/edit/delete), like players
app.use("/tcl", tclRoutes); // TCL tournament folders + fixtures; live scoring reuses /turfs/live/:id
app.use("/points", pointsRoutes);

if (hasReactBuild) {
    // React (Vite build) now owns everything under /players and /teams
    // (list pages + all their sub-routes have real React routes).
    // Vite names the files in /assets by content hash, so they can be cached for good.
    app.use(express.static(CLIENT_DIST, {
        setHeaders: (res, filePath) => {
            if (filePath.includes(path.join(CLIENT_DIST, "assets"))) {
                res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
            }
        }
    }));
    app.get(/^\/(players|teams)(\/.*)?$/, (req, res) => res.sendFile(path.join(CLIENT_DIST, "index.html")));
} else {
    console.log("client/dist not found — run `cd client && npm install && npm run build`. Falling back to legacy EJS pages for /players for now.");
    app.use("/players", playerRoutes);
}

// Live Match scoring is shared by TCL; the standalone Turf folder/session UI is not mounted.
app.use("/turfs", turfRoutes);

app.listen(PORT, () => {
    console.log("server is listening to port " + PORT);
});