const mongoose = require("mongoose");
const AccessRole = require("../models/access_role");
const User = require("../models/user");
const {
    BUILT_IN_ROLES,
    PAGE_CATALOG,
    getDefaultRolePermissions
} = require("../config/page_permissions");
const {
    getRoleDefinition,
    listRoleOptions,
    normalizePermissionList,
    resolveAccessContext
} = require("../services/access_control_service");

const getAccessControlPage = (req, res) => {
    res.render("access_control", { role: req.user.role, user: req.user });
};

const getAccessControlData = async (req, res) => {
    try {
        const [roles, users] = await Promise.all([
            listRoleOptions(),
            User.find({ status: "Active" }).select("name email role").sort({ name: 1 }).lean()
        ]);
        res.json({
            roles,
            users,
            pages: PAGE_CATALOG.map(({ key, label, path, actions, protected: isProtected }) => ({
                key, label, path, actions, protected: Boolean(isProtected)
            }))
        });
    } catch (error) {
        console.error("Access-control data load failed:", error.name || "UnknownError");
        res.status(500).json({ message: "Unable to load access-control data." });
    }
};

const getAccessControlPermissions = async (req, res) => {
    try {
        if (req.query.type === "role") {
            const name = String(req.query.name || "").trim().toUpperCase();
            const definition = await getRoleDefinition(name);
            if (!definition) return res.status(404).json({ message: "Role not found." });
            const rolePermissions = definition.roleDocument
                ? (definition.roleDocument.permissions || []).reduce((result, permission) => {
                    result[permission.pageKey] = permission.actions;
                    return result;
                }, {})
                : getDefaultRolePermissions(name);
            return res.json({
                role: { name: definition.name, label: definition.label, scopeType: definition.scopeType },
                permissions: rolePermissions,
                overrides: {}
            });
        }

        if (req.query.type === "user") {
            const userId = String(req.query.id || "");
            if (!mongoose.Types.ObjectId.isValid(userId)) {
                return res.status(400).json({ message: "Choose a valid user." });
            }
            const context = await resolveAccessContext(userId);
            if (!context) return res.status(404).json({ message: "User not found or inactive." });
            return res.json({
                user: { id: String(context.user._id), name: context.user.name, role: context.role },
                permissions: context.permissions,
                rolePermissions: context.rolePermissions,
                overrides: context.userOverrides
            });
        }

        return res.status(400).json({ message: "Choose a role or user permission set." });
    } catch (error) {
        console.error("Access-control permission load failed:", error.name || "UnknownError");
        res.status(500).json({ message: "Unable to load the selected permissions." });
    }
};

const createAccessRole = async (req, res) => {
    try {
        const name = String(req.body.name || "").trim().toUpperCase();
        const label = String(req.body.label || "").trim();
        const scopeType = String(req.body.scopeType || "").trim().toLowerCase();
        if (!/^[A-Z][A-Z0-9_]{1,39}$/.test(name)) {
            return res.status(400).json({ message: "Role name must use 2-40 letters, numbers, or underscores and start with a letter." });
        }
        if (BUILT_IN_ROLES.includes(name)) {
            return res.status(400).json({ message: "That role name is reserved for a built-in role." });
        }
        if (!label || label.length > 60) {
            return res.status(400).json({ message: "Enter a role label between 1 and 60 characters." });
        }
        if (!["global", "site", "supplier"].includes(scopeType)) {
            return res.status(400).json({ message: "Choose a valid role data scope." });
        }
        if (await AccessRole.exists({ name })) {
            return res.status(409).json({ message: "That role already exists." });
        }

        const role = await AccessRole.create({
            name,
            label,
            scopeType,
            isCustom: true,
            permissions: [{ pageKey: "dashboard", actions: ["view"] }]
        });
        res.status(201).json({ message: "Custom role created.", role: {
            name: role.name, label: role.label, scopeType: role.scopeType, isCustom: true
        } });
    } catch (error) {
        if (error && error.code === 11000) {
            return res.status(409).json({ message: "That role already exists." });
        }
        if (error instanceof TypeError || error.name === "ValidationError") {
            return res.status(400).json({ message: error.message || "Role details are invalid." });
        }
        console.error("Custom role creation failed:", error.name || "UnknownError");
        res.status(500).json({ message: "Unable to create the role." });
    }
};

const updateRolePermissions = async (req, res) => {
    try {
        const name = String(req.params.roleName || "").trim().toUpperCase();
        if (!BUILT_IN_ROLES.includes(name) && !(await AccessRole.exists({ name }))) {
            return res.status(404).json({ message: "Role not found." });
        }
        if (name === "DEVELOPER") {
            return res.status(403).json({ message: "The Developer role is protected to prevent administrator lockout." });
        }
        const permissions = normalizePermissionList(req.body.permissions);
        const definition = await getRoleDefinition(name);
        const updated = await AccessRole.findOneAndUpdate(
            { name },
            {
                $set: {
                    name,
                    label: definition.label,
                    scopeType: definition.scopeType,
                    isCustom: definition.isCustom,
                    permissions
                }
            },
            { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );
        res.json({ message: "Role permissions saved.", role: updated.name });
    } catch (error) {
        if (error instanceof TypeError || error.name === "ValidationError") {
            return res.status(400).json({ message: error.message || "Permission data is invalid." });
        }
        console.error("Role permissions update failed:", error.name || "UnknownError");
        res.status(500).json({ message: "Unable to save role permissions." });
    }
};

const updateUserPermissions = async (req, res) => {
    try {
        const userId = String(req.params.userId || "");
        if (!mongoose.Types.ObjectId.isValid(userId)) {
            return res.status(400).json({ message: "Choose a valid user." });
        }
        const user = await User.findById(userId).select("role permissionOverrides");
        if (!user) return res.status(404).json({ message: "User not found." });
        if (user.role === "DEVELOPER") {
            return res.status(403).json({ message: "Developer account permissions are protected." });
        }
        user.permissionOverrides = normalizePermissionList(req.body.overrides);
        await user.save();
        res.json({ message: "User permission overrides saved.", userId });
    } catch (error) {
        if (error instanceof TypeError || error.name === "ValidationError") {
            return res.status(400).json({ message: error.message || "Permission data is invalid." });
        }
        console.error("User permission update failed:", error.name || "UnknownError");
        res.status(500).json({ message: "Unable to save user permissions." });
    }
};

module.exports = {
    createAccessRole,
    getAccessControlData,
    getAccessControlPage,
    getAccessControlPermissions,
    updateRolePermissions,
    updateUserPermissions
};
