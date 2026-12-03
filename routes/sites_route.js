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
const { authorizeAnyPagePermission, authorizeRoles } = require("../middleware/role_access");

const Siteroute = express.Router();

Siteroute.get("/manage-sites", authMiddleware, authorizeAnyPagePermission(
    ["site-management", "site-roster"],
    "view",
    ["DEVELOPER", "SITE_MANAGER", "HO", "ERP_TEAM"]
), (req, res) => res.render("manage_sites", {
    role: req.user.role,
    user: req.user,
    pagePermissions: req.user.pagePermissions,
    scopeType: req.user.scopeType
}));

// 🌟 SUBCONTRACTOR ACTIVE WORKER SEARCH & DEHIRE PIPELINE (SITE_MANAGER, HO, ERP_TEAM, DEVELOPER)
Siteroute.get("/workers/active", authMiddleware, authorizeRoles('SITE_MANAGER', 'HO', 'ERP_TEAM', 'DEVELOPER'), searchActiveWorkers);
Siteroute.get("/workers/search", authMiddleware, authorizeRoles('SITE_MANAGER', 'HO', 'ERP_TEAM', 'DEVELOPER'), searchActiveWorkers);
Siteroute.put("/workers/dehire/:id", authMiddleware, authorizeRoles('SITE_MANAGER', 'HO', 'ERP_TEAM', 'DEVELOPER'), dehireWorker);
Siteroute.post("/workers/dehire/:id", authMiddleware, authorizeRoles('SITE_MANAGER', 'HO', 'ERP_TEAM', 'DEVELOPER'), dehireWorker);

Siteroute.post("/create", authMiddleware, authorizeRoles('DEVELOPER'), createSite);
Siteroute.get("/all", authMiddleware, authorizeAnyPagePermission(
    ["site-management", "site-roster", "user-management", "mobilization"],
    ["view", "create"],
    ["DEVELOPER", "SITE_MANAGER", "SUPPLIER"]
), getAllSites);
Siteroute.get("/:id", authMiddleware, authorizeAnyPagePermission(
    ["site-management", "site-roster"],
    "view",
    ["DEVELOPER", "SITE_MANAGER"]
), getSiteById);
Siteroute.put("/update/:id", authMiddleware, authorizeRoles('DEVELOPER'), updateSite);
Siteroute.delete("/delete/:id", authMiddleware, authorizeRoles('DEVELOPER'), deleteSite);

module.exports = { Siteroute };
