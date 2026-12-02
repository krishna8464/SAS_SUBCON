const User = require("../models/user");
const AccessRole = require("../models/access_role");
const {
    BUILT_IN_ROLES,
    PAGE_CATALOG,
    PERMISSION_MANAGERS,
    ROLE_SCOPES,
    getDefaultRolePermissions
} = require("../config/page_permissions");

const PAGE_BY_KEY = new Map(PAGE_CATALOG.map(page => [page.key, page]));

function normalizePermissionList(permissions, { allowProtected = false } = {}) {
    if (!Array.isArray(permissions)) {
        throw new TypeError("Permissions must be an array.");
    }

    const seen = new Set();
    return permissions.map(permission => {
        if (!permission || typeof permission.pageKey !== "string" || !Array.isArray(permission.actions)) {
            throw new TypeError("Each permission requires a page key and action list.");
        }

        const page = PAGE_BY_KEY.get(permission.pageKey);
        if (!page || (page.protected && !allowProtected)) {
            throw new TypeError("A permission references an unavailable page.");
        }
        if (seen.has(page.key)) {
            throw new TypeError("Each page can only appear once in a permission list.");
        }
        seen.add(page.key);

        const actions = [...new Set(permission.actions)];
        if (actions.some(action => !page.actions.includes(action))) {
            throw new TypeError(`The permission for ${page.label} includes an unsupported action.`);
        }
        return { pageKey: page.key, actions };
    });
}

function permissionsToMap(permissions) {
    return (permissions || []).reduce((result, permission) => {
        result[permission.pageKey] = [...permission.actions];
        return result;
    }, {});
}

function getUserRoleScope(role, roleDocument) {
    return roleDocument ? roleDocument.scopeType : ROLE_SCOPES[role] || "global";
}

function applyProtectedAccess(role, permissions) {
    const result = { ...permissions };
    result.dashboard = ["view"];
    if (role === "DEVELOPER") {
        for (const page of PAGE_CATALOG) {
            result[page.key] = [...page.actions];
        }
    } else if (PERMISSION_MANAGERS.includes(role)) {
        result["access-control"] = ["view"];
    }
    return result;
}

async function getRoleDefinition(roleName) {
    const name = String(roleName || "").trim().toUpperCase();
    if (BUILT_IN_ROLES.includes(name)) {
        const roleDocument = await AccessRole.findOne({ name }).lean();
        return {
            name,
            label: name.replace(/_/g, " "),
            scopeType: getUserRoleScope(name, roleDocument),
            isCustom: false,
            roleDocument
        };
    }

    const roleDocument = await AccessRole.findOne({ name }).lean();
    if (!roleDocument) return null;
    return {
        name: roleDocument.name,
        label: roleDocument.label,
        scopeType: roleDocument.scopeType,
        isCustom: true,
        roleDocument
    };
}

async function resolveAccessContext(userId) {
    const user = await User.findById(userId)
        .select("name email role site_id supplier_id cell_number status permissionOverrides")
        .lean();
    if (!user || user.status !== "Active") return null;

    const definition = await getRoleDefinition(user.role);
    if (!definition) return null;

    const rolePermissions = definition.roleDocument
        ? permissionsToMap(definition.roleDocument.permissions)
        : getDefaultRolePermissions(user.role);
    const userOverrides = permissionsToMap(user.permissionOverrides);
    const effectivePermissions = { ...rolePermissions, ...userOverrides };

    return {
        user,
        role: user.role,
        scopeType: definition.scopeType,
        isCustomRole: definition.isCustom,
        roleConfigured: Boolean(definition.roleDocument),
        userOverrides,
        rolePermissions,
        permissions: applyProtectedAccess(user.role, effectivePermissions)
    };
}

async function listRoleOptions() {
    const customRoles = await AccessRole.find({ isCustom: true })
        .select("name label scopeType isCustom")
        .sort({ label: 1 })
        .lean();
    const builtInRoles = BUILT_IN_ROLES.map(name => ({
        name,
        label: name.replace(/_/g, " "),
        scopeType: ROLE_SCOPES[name],
        isCustom: false
    }));
    return [...builtInRoles, ...customRoles];
}

function getAccessiblePages(context) {
    if (!context) return [];
    const seenPaths = new Set();
    return PAGE_CATALOG.reduce((pages, page) => {
        if (!context.permissions[page.key] || !context.permissions[page.key].includes("view") || seenPaths.has(page.path)) {
            return pages;
        }
        seenPaths.add(page.path);
        pages.push({ key: page.key, label: page.label, path: page.path, navigation: page.navigation !== false });
        return pages;
    }, []);
}

function getPermissionSnapshot(context) {
    const permissions = {};
    for (const page of PAGE_CATALOG) {
        permissions[page.key] = [...(context.permissions[page.key] || [])];
    }
    return permissions;
}

module.exports = {
    getAccessiblePages,
    getPermissionSnapshot,
    getRoleDefinition,
    listRoleOptions,
    normalizePermissionList,
    resolveAccessContext
};
