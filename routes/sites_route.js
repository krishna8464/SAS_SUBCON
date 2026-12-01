const express = require("express");
const { 
    createSite, 
    getAllSites, 
    getSiteById, 
    updateSite, 
    deleteSite,
    searchActiveWorkers,
    dehireWorker
} = require("../controllers/sites_controller");
const { authMiddleware } = require("../middleware/auth");
const { authorizeRoles } = require("../middleware/role_access");

const Siteroute = express.Router();

Siteroute.get("/manage-sites", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER', 'SITE_MANAGER'), (req, res) => res.render("manage_sites", { role: req.user.role, user: req.user }));

// 🌟 SUBCONTRACTOR ACTIVE WORKER SEARCH & DEHIRE PIPELINE (SITE_MANAGER, HO, ERP_TEAM, DEVELOPER)
Siteroute.get("/workers/active", authMiddleware, authorizeRoles('SITE_MANAGER', 'HO', 'ERP_TEAM', 'DEVELOPER'), searchActiveWorkers);
Siteroute.get("/workers/search", authMiddleware, authorizeRoles('SITE_MANAGER', 'HO', 'ERP_TEAM', 'DEVELOPER'), searchActiveWorkers);
Siteroute.put("/workers/dehire/:id", authMiddleware, authorizeRoles('SITE_MANAGER', 'HO', 'ERP_TEAM', 'DEVELOPER'), dehireWorker);
Siteroute.post("/workers/dehire/:id", authMiddleware, authorizeRoles('SITE_MANAGER', 'HO', 'ERP_TEAM', 'DEVELOPER'), dehireWorker);

Siteroute.post("/create", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), createSite);
Siteroute.get("/all", authMiddleware, getAllSites);
Siteroute.get("/:id", authMiddleware, getSiteById);
Siteroute.put("/update/:id", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), updateSite);
Siteroute.delete("/delete/:id", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), deleteSite);

module.exports = { Siteroute };
