const express = require("express");
const { createDesignation, getAllDesignations, getDesignationById, updateDesignation, deleteDesignation } = require("../controllers/designation_controller");
const { authMiddleware } = require("../middleware/auth");
const { authorizeAnyPagePermission, authorizeRoles } = require("../middleware/role_access");

const Designationroute = express.Router();

Designationroute.get("/manage-designations", authMiddleware, authorizeRoles('DEVELOPER'), (req, res) => res.render("manage_designations", {
    role: req.user.role,
    pagePermissions: req.user.pagePermissions
}));
Designationroute.post("/create", authMiddleware, authorizeRoles('DEVELOPER'), createDesignation);
Designationroute.get("/all", authMiddleware, authorizeAnyPagePermission(
    ["designation-management", "mobilization"],
    ["view", "create"],
    ["DEVELOPER", "SUPPLIER"]
), getAllDesignations);
Designationroute.get("/:id", authMiddleware, authorizeRoles('DEVELOPER'), getDesignationById);
Designationroute.put("/update/:id", authMiddleware, authorizeRoles('DEVELOPER'), updateDesignation);
Designationroute.delete("/delete/:id", authMiddleware, authorizeRoles('DEVELOPER'), deleteDesignation);




module.exports = { Designationroute };
