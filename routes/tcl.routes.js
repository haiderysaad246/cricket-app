const express = require("express");
const router = express.Router();

const tclController = require("../controllers/tcl.controller");
const { requireAdmin } = require("../middlewares/auth.middleware");

router.get("/", tclController.index);
router.post("/create", requireAdmin, tclController.createTournament);
router.get("/session/:id", tclController.showSession);
router.post("/session/:id/fielding-attribution", requireAdmin, tclController.assignFieldingAttribution);
router.post("/session/:id/settings", requireAdmin, tclController.updateTournamentSettings);
router.post("/session/:id/match", requireAdmin, tclController.createMatch);
router.post("/session/:id/temporary-match", requireAdmin, tclController.createTemporaryMatch);
router.post("/session/:id/match/:matchId/edit", requireAdmin, tclController.editMatch);
router.post("/session/:id/turf-mvp", requireAdmin, tclController.awardTournamentTurfMVP);
router.post("/session/:id/delete", requireAdmin, tclController.deleteTournament);

module.exports = router;