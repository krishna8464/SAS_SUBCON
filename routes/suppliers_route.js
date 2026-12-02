const express = require("express");
const { createSupplier, getAllSuppliers, getSupplierById, updateSupplier, deleteSupplier } = require("../controllers/suppliers_controller");
const { authMiddleware } = require("../middleware/auth");
const { authorizeAnyPagePermission, authorizeRoles } = require("../middleware/role_access");

const Supplierroute = express.Router();

Supplierroute.get("/manage-suppliers", authMiddleware, authorizeRoles('DEVELOPER'), (req, res) => res.render("manage_suppliers", {
    role: req.user.role,
    pagePermissions: req.user.pagePermissions
}));
Supplierroute.post("/create", authMiddleware, authorizeRoles('DEVELOPER'), createSupplier);
Supplierroute.get("/all", authMiddleware, authorizeAnyPagePermission(
    ["supplier-management", "user-management"],
    "view",
    ["DEVELOPER"]
), getAllSuppliers);
Supplierroute.get("/:id", authMiddleware, authorizeRoles('DEVELOPER'), getSupplierById);
Supplierroute.put("/update/:id", authMiddleware, authorizeRoles('DEVELOPER'), updateSupplier);
Supplierroute.delete("/delete/:id", authMiddleware, authorizeRoles('DEVELOPER'), deleteSupplier);




module.exports = { Supplierroute };
