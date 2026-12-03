const express = require("express");
const { 
    welcometouser, 
    createUser, 
    getAllUserProfiles,       // 🌟 ADDED: Controller to fetch all system accounts
    toggleUserAccountStatus,  // 🌟 ADDED: Controller to toggle active state filters
    loginUser, 
    logoutUser, 
    updateSupplierId,
    updateUserProfile 
} = require("../controllers/user_controller");
const { authMiddleware } = require("../middleware/auth");
const { authorizeAnyPagePermission, authorizePagePermission, authorizeRoles, loadAccessContext } = require("../middleware/role_access");
const { getAccessiblePages, getPermissionSnapshot, listRoleOptions } = require("../services/access_control_service");
const { PAGE_CATALOG } = require("../config/page_permissions");
const { getNotifications, markNotificationRead, markAllNotificationsRead } = require("../controllers/notification_controller");

const Userroute = express.Router();

Userroute.get("/notifications", authMiddleware, getNotifications);
Userroute.put("/notifications/read-all", authMiddleware, markAllNotificationsRead);
Userroute.put("/notifications/:id/read", authMiddleware, markNotificationRead);

// 1. FRONTEND WORKSPACE PAGE RENDERING VIEWS REROUTES
Userroute.get("/login-page", (req, res) => {
    res.render("login");
});

Userroute.get("/dashboard-view", authMiddleware, loadAccessContext, (req, res) => {
    const role = String(req.user.role || "").trim().toUpperCase();
    const context = req.accessContext;
    const pagePermissions = getPermissionSnapshot(context);
    const canView = (pageKey) => Array.isArray(pagePermissions[pageKey])
        && pagePermissions[pageKey].includes("view");
    const dynamicallyConfigured = context.isCustomRole
        || context.roleConfigured
        || Object.keys(context.userOverrides).length > 0;

    if (role === "SUPPLIER" && canView("mobilization")) return res.redirect("/mobilization/portal");
    if (role === "SITE_MEDIC" && canView("medical-review")) return res.redirect("/admin-review/medic-deck");
    if (role === "SITE_HSE" && canView("hse-review")) return res.redirect("/admin-review/hse-deck");
    if (role === "SITE_MANAGER" && (canView("site-management") || canView("site-roster"))) {
        return res.redirect("/site/manage-sites");
    }
    if (role === "GM" && canView("reports")) return res.redirect("/admin-review/report");

    if (dynamicallyConfigured || ["HO", "ERP_TEAM", "DEVELOPER"].includes(role)) {
        return res.render('dashboard', {
            role,
            user: req.user,
            accessiblePages: getAccessiblePages(context),
            pagePermissions: getPermissionSnapshot(context)
        });
    }

    return res.redirect('/user/login-page');
});

Userroute.get("/manage-users", authMiddleware, authorizeRoles('DEVELOPER'), (req, res) => {
    res.render("manage_users", {
        role: req.user.role,
        pagePermissions: req.user.pagePermissions,
        scopeType: req.user.scopeType
    });
});

Userroute.get("/role-options", authMiddleware, authorizePagePermission("user-management", "view", ["DEVELOPER"]), async (req, res) => {
    try {
        let roles = await listRoleOptions();
        if (req.user.role !== "DEVELOPER") roles = roles.filter(role => role.name !== "DEVELOPER");
        if (req.user.scopeType !== "global") {
            roles = roles.filter(role => role.scopeType === req.user.scopeType);
        }
        res.json({ roles });
    } catch (error) {
        console.error("Role options lookup failed:", error.name || "UnknownError");
        res.status(500).json({ message: "Unable to load role options." });
    }
});

Userroute.get("/page-access", authMiddleware, loadAccessContext, (req, res) => {
    res.json({
        pages: getAccessiblePages(req.accessContext),
        permissions: getPermissionSnapshot(req.accessContext),
        catalog: PAGE_CATALOG.map(({ key, path }) => ({ key, path }))
    });
});

Userroute.get("/medic-dashboard", authMiddleware, authorizeAnyPagePermission(
    ["medical-review", "hse-review"],
    "view",
    ["SITE_MEDIC", "SITE_HSE", "HO", "ERP_TEAM", "DEVELOPER"]
), (req, res) => {
    if (req.user.role === 'SITE_HSE') return res.redirect('/admin-review/hse-deck');
    res.render("medic_dashboard", { deck: "medic", role: req.user.role, pagePermissions: req.user.pagePermissions });
});

Userroute.get("/hse-dashboard", authMiddleware, authorizePagePermission("hse-review", "view", ["SITE_HSE", "HO", "ERP_TEAM", "DEVELOPER"]), (req, res) => {
    res.render("hse_dashboard", { deck: "hse", role: req.user.role, pagePermissions: req.user.pagePermissions });
});

const { loginRateLimiter } = require("../middleware/rate_limiter");

// 2. BACKEND REST DATA API TRANSACTION PIPELINE ENDPOINTS
Userroute.get("/", welcometouser);
Userroute.post("/register", authMiddleware, authorizeRoles('DEVELOPER'), createUser);
Userroute.post("/login", loginRateLimiter, loginUser);
Userroute.put("/update", authMiddleware, authorizeRoles('DEVELOPER'), updateSupplierId);
Userroute.post("/logout", authMiddleware, logoutUser);

// New management route pipeline intersections mapping hooks
Userroute.get("/all", authMiddleware, authorizeRoles('DEVELOPER'), getAllUserProfiles);                     // GET -> /user/all
Userroute.put("/toggle-status/:id", authMiddleware, authorizeRoles('DEVELOPER'), toggleUserAccountStatus);  // PUT -> /user/toggle-status/:id

Userroute.put("/update-profile/:id", authMiddleware, authorizeRoles('DEVELOPER'), updateUserProfile);

module.exports = { Userroute };
