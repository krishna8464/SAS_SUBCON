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
const { authorizeRoles } = require("../middleware/role_access");

const User = require("../models/user");

const Userroute = express.Router();

// 1. FRONTEND WORKSPACE PAGE RENDERING VIEWS REROUTES
Userroute.get("/login-page", (req, res) => {
    res.render("login");
});

Userroute.get("/dashboard-view", authMiddleware, async (req, res) => {
    const role = req.user.role;

    if (role === 'SUPPLIER') return res.redirect('/mobilization/portal');
    if (role === 'SITE_MEDIC') return res.redirect('/admin-review/medic-deck');
    if (role === 'SITE_HSE') return res.redirect('/admin-review/hse-deck');
    if (role === 'SITE_MANAGER') return res.redirect('/site/manage-sites');
    if (role === 'GM') return res.redirect('/admin-review/report');
    if (['HO', 'ERP_TEAM', 'DEVELOPER'].includes(role)) {
        const currentUser = await User.findById(req.user.id)
            .populate('site_id', 'site_name site_code location')
            .populate('supplier_id', 'supplier_name registration_number');

        return res.render('dashboard', {
            role,
            user: currentUser ? currentUser.toObject() : {
                name: req.user.name || 'System User',
                email: req.user.email || 'N/A',
                role,
                cell_number: req.user.cell_number || 'N/A',
                site_id: null,
                supplier_id: null
            }
        });
    }

    return res.redirect('/user/login-page');
});

Userroute.get("/manage-users", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), (req, res) => {
    res.render("manage_users");
});

Userroute.get("/medic-dashboard", authMiddleware, authorizeRoles('SITE_MEDIC', 'SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER'), (req, res) => {
    if (req.user.role === 'SITE_HSE') return res.redirect('/admin-review/hse-deck');
    res.render("medic_dashboard", { deck: "medic", role: req.user.role });
});

Userroute.get("/hse-dashboard", authMiddleware, authorizeRoles('SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER'), (req, res) => {
    res.render("hse_dashboard", { deck: "hse", role: req.user.role });
});

const { loginRateLimiter } = require("../middleware/rate_limiter");

// 2. BACKEND REST DATA API TRANSACTION PIPELINE ENDPOINTS
Userroute.get("/", welcometouser);
Userroute.post("/register", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), createUser);
Userroute.post("/login", loginRateLimiter, loginUser);
Userroute.put("/update", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), updateSupplierId);
Userroute.post("/logout", authMiddleware, logoutUser);

// New management route pipeline intersections mapping hooks
Userroute.get("/all", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), getAllUserProfiles);                     // GET -> /user/all
Userroute.put("/toggle-status/:id", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), toggleUserAccountStatus);  // PUT -> /user/toggle-status/:id

Userroute.put("/update-profile/:id", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), updateUserProfile);

module.exports = { Userroute };
