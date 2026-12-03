const {
  getAccessiblePages,
  getPermissionSnapshot,
  resolveAccessContext
} = require("../services/access_control_service");
const { ROUTE_PERMISSIONS } = require("../config/page_permissions");

const roleAccess = {
  '/user/manage-users': ['DEVELOPER'],
  '/site/manage-sites': ['DEVELOPER', 'SITE_MANAGER'],
  '/supplier/manage-suppliers': ['DEVELOPER'],
  '/designation/manage-designations': ['DEVELOPER'],
  '/mobilization/portal': ['SUPPLIER', 'DEVELOPER'],
  '/admin-review/report': ['HO', 'ERP_TEAM', 'DEVELOPER', 'GM'],
  '/admin-review/review-routing': ['HO', 'ERP_TEAM', 'DEVELOPER'],
  '/user/medic-dashboard': ['SITE_MEDIC', 'HO', 'ERP_TEAM', 'DEVELOPER', 'SITE_HSE'],
  '/user/hse-dashboard': ['SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER']
};

const authorizeRoles = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user || !req.user.role) {
      return res.status(401).json({ message: 'Unauthorized: user role not found.' });
    }

    const mappedPermission = getRoutePermission(req);
    if (mappedPermission) {
      return authorizePagePermission(mappedPermission[0], mappedPermission[1], allowedRoles)(req, res, next);
    }

    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        message: 'Access denied for this role.',
        requiredRoles: allowedRoles,
        yourRole: req.user.role
      });
    }

    next();
  };
};

function getRoutePermission(req) {
  if (!req.route || !req.route.path) return null;
  const routePath = `${req.baseUrl || ""}${req.route.path}`;
  if ([
    "/admin-review/batch-approve",
    "/admin-review/hse/evaluate",
    "/admin-review/review-docs"
  ].includes(routePath)) {
    const department = String(req.body && req.body.department || "").toLowerCase();
    return [department === "medic" ? "medical-review" : "hse-review", "edit"];
  }
  return ROUTE_PERMISSIONS[`${String(req.method || "GET").toUpperCase()} ${routePath}`] || null;
}

function sendPermissionDenied(req, res, statusCode, message) {
  if (req.accepts("html") && !req.accepts("json")) {
    return res.status(statusCode).render("not_available", {
      message,
      redirectUrl: "/user/dashboard-view"
    });
  }
  return res.status(statusCode).json({ message });
}

const authorizePagePermission = (pageKey, action, legacyRoles = []) => async (req, res, next) => {
  if (!req.user || !req.user.id) {
    return sendPermissionDenied(req, res, 401, "Please log in to continue.");
  }

  try {
    const context = await resolveAccessContext(req.user.id);
    if (!context) {
      return sendPermissionDenied(req, res, 401, "Your account is unavailable. Please log in again.");
    }

    req.user = {
      ...req.user,
      name: context.user.name || req.user.name,
      email: context.user.email || req.user.email,
      role: context.role,
      site_id: context.user.site_id,
      siteId: context.user.site_id,
      supplier_id: context.user.supplier_id,
      supplierId: context.user.supplier_id,
      cell_number: context.user.cell_number || req.user.cell_number,
      scopeType: context.scopeType,
      isCustomRole: context.isCustomRole,
      roleConfigured: context.roleConfigured,
      pagePermissions: context.permissions
    };
    req.accessContext = context;

    const hasExplicitPagePolicy = context.roleConfigured || Object.prototype.hasOwnProperty.call(context.userOverrides, pageKey);
    const permitted = Boolean(context.permissions[pageKey] && context.permissions[pageKey].includes(action));
    if (permitted || (!hasExplicitPagePolicy && legacyRoles.includes(context.role))) {
      return next();
    }

    return sendPermissionDenied(req, res, 403, "You do not have permission to perform this action.");
  } catch (error) {
    console.error("Page permission lookup failed:", error.name || "UnknownError");
    return sendPermissionDenied(req, res, 503, "Unable to verify your page permissions right now. Please try again.");
  }
};

const authorizeAnyPagePermission = (pageKeys, action, legacyRoles = []) => (req, res, next) => {
  return loadAccessContext(req, res, () => {
    const context = req.accessContext;
    const allowedActions = Array.isArray(action) ? action : [action];
    const hasPermission = pageKeys.some(pageKey =>
      context.permissions[pageKey] && context.permissions[pageKey].some(permission => allowedActions.includes(permission))
    );
    const hasExplicitPolicy = context.roleConfigured
      || pageKeys.some(pageKey => Object.prototype.hasOwnProperty.call(context.userOverrides, pageKey));
    if (hasPermission || (!hasExplicitPolicy && legacyRoles.includes(context.role))) return next();
    return sendPermissionDenied(req, res, 403, "You do not have permission to access this resource.");
  });
};

const loadAccessContext = async (req, res, next) => {
  if (!req.user || !req.user.id) {
    return sendPermissionDenied(req, res, 401, "Please log in to continue.");
  }
  try {
    const context = await resolveAccessContext(req.user.id);
    if (!context) {
      return sendPermissionDenied(req, res, 401, "Your account is unavailable. Please log in again.");
    }
    req.accessContext = context;
    req.user = {
      ...req.user,
      name: context.user.name || req.user.name,
      email: context.user.email || req.user.email,
      role: context.role,
      site_id: context.user.site_id,
      siteId: context.user.site_id,
      supplier_id: context.user.supplier_id,
      supplierId: context.user.supplier_id,
      scopeType: context.scopeType,
      isCustomRole: context.isCustomRole,
      roleConfigured: context.roleConfigured,
      pagePermissions: context.permissions
    };
    res.locals.accessiblePages = getAccessiblePages(context);
    res.locals.pagePermissions = getPermissionSnapshot(context);
    return next();
  } catch (error) {
    console.error("Page permission lookup failed:", error.name || "UnknownError");
    return sendPermissionDenied(req, res, 503, "Unable to verify your page permissions right now. Please try again.");
  }
};

const authorizeRoute = (req, res, next) => {
  if (!req.user || !req.user.role) {
    return res.status(401).json({ message: 'Unauthorized: user role not found.' });
  }

  const requestedPath = req.path || req.originalUrl || '';
  const allowedRoles = roleAccess[requestedPath] || roleAccess[req.baseUrl + req.path] || null;

  if (!allowedRoles) {
    return next();
  }

  if (!allowedRoles.includes(req.user.role)) {
    return res.status(403).json({
      message: 'You do not have access to this page.',
      requiredRoles: allowedRoles,
      yourRole: req.user.role
    });
  }

  next();
};

module.exports = {
  authorizePagePermission,
  authorizeAnyPagePermission,
  authorizeRoles,
  authorizeRoute,
  getRoutePermission,
  loadAccessContext,
  roleAccess
};
