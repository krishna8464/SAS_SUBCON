const ACTIONS = Object.freeze(["view", "create", "edit", "delete"]);
const PERMISSION_MANAGERS = Object.freeze(["DEVELOPER", "ERP_TEAM"]);

const PAGE_CATALOG = Object.freeze([
    {
        key: "dashboard",
        label: "Operations Dashboard",
        path: "/user/dashboard-view",
        actions: ["view"],
        protected: true,
        defaults: {
            HO: ["view"], SITE_HSE: ["view"], SITE_MEDIC: ["view"], SITE_MANAGER: ["view"],
            SUPPLIER: ["view"], ERP_TEAM: ["view"], DEVELOPER: ["view"], GM: ["view"]
        }
    },
    {
        key: "user-management",
        label: "User Management",
        path: "/user/manage-users",
        actions: ["view", "create", "edit"],
        defaults: { DEVELOPER: ["view", "create", "edit"] }
    },
    {
        key: "site-management",
        label: "Site Management",
        path: "/site/manage-sites",
        actions: ["view", "create", "edit", "delete"],
        defaults: {
            DEVELOPER: ["view", "create", "edit", "delete"],
            SITE_MANAGER: ["view"]
        }
    },
    {
        key: "site-roster",
        label: "Active Workforce Roster",
        path: "/site/manage-sites",
        actions: ["view", "edit"],
        defaults: {
            SITE_MANAGER: ["view", "edit"],
            HO: ["view", "edit"], ERP_TEAM: ["view", "edit"], DEVELOPER: ["view", "edit"]
        },
        navigation: true
    },
    {
        key: "supplier-management",
        label: "Supplier Management",
        path: "/supplier/manage-suppliers",
        actions: ["view", "create", "edit", "delete"],
        defaults: { DEVELOPER: ["view", "create", "edit", "delete"] }
    },
    {
        key: "designation-management",
        label: "Designation Management",
        path: "/designation/manage-designations",
        actions: ["view", "create", "edit", "delete"],
        defaults: { DEVELOPER: ["view", "create", "edit", "delete"] }
    },
    {
        key: "mobilization",
        label: "Mobilization Portal",
        path: "/mobilization/portal",
        actions: ["view", "create", "edit", "delete"],
        defaults: {
            SUPPLIER: ["view", "create", "edit", "delete"],
            HO: ["view", "create", "edit", "delete"],
            ERP_TEAM: ["view", "create", "edit", "delete"],
            DEVELOPER: ["view", "create", "edit", "delete"]
        }
    },
    {
        key: "rr-tracker",
        label: "Equipment RR Tracker",
        path: "/rr-tracker",
        actions: ["view", "create", "edit"],
        defaults: { DEVELOPER: ["view", "create", "edit"] }
    },
    {
        key: "medical-review",
        label: "Medical Review",
        path: "/admin-review/medic-deck",
        actions: ["view", "edit"],
        defaults: {
            SITE_MEDIC: ["view", "edit"], SITE_HSE: ["view"],
            HO: ["view", "edit"], ERP_TEAM: ["view", "edit"], DEVELOPER: ["view", "edit"]
        }
    },
    {
        key: "hse-review",
        label: "HSE Review",
        path: "/admin-review/hse-deck",
        actions: ["view", "edit"],
        defaults: {
            SITE_HSE: ["view", "edit"],
            HO: ["view", "edit"], ERP_TEAM: ["view", "edit"], DEVELOPER: ["view", "edit"]
        }
    },
    {
        key: "head-office-queue",
        label: "Head Office Approval Queue",
        path: "/user/dashboard-view",
        actions: ["view", "edit"],
        defaults: {
            HO: ["view", "edit"], ERP_TEAM: ["view", "edit"], DEVELOPER: ["view", "edit"]
        },
        navigation: false
    },
    {
        key: "reports",
        label: "Admin Report",
        path: "/admin-review/report",
        actions: ["view"],
        defaults: { HO: ["view"], ERP_TEAM: ["view"], DEVELOPER: ["view"], GM: ["view"] }
    },
    {
        key: "review-routing",
        label: "Medic & HSE Routing",
        path: "/admin-review/review-routing",
        actions: ["view", "edit"],
        defaults: { HO: ["view", "edit"], ERP_TEAM: ["view", "edit"], DEVELOPER: ["view", "edit"] }
    },
    {
        key: "access-control",
        label: "Access Control",
        path: "/admin-review/access-control",
        actions: ["view"],
        defaults: { DEVELOPER: ["view"], ERP_TEAM: ["view"] },
        protected: true
    }
]);

const ROLE_SCOPES = Object.freeze({
    HO: "global",
    ERP_TEAM: "global",
    DEVELOPER: "global",
    GM: "global",
    SUPPLIER: "supplier",
    SITE_HSE: "site",
    SITE_MEDIC: "site",
    SITE_MANAGER: "site"
});

const ROUTE_PERMISSIONS = Object.freeze({
    "GET /user/manage-users": ["user-management", "view"],
    "GET /user/all": ["user-management", "view"],
    "POST /user/register": ["user-management", "create"],
    "PUT /user/update": ["user-management", "edit"],
    "PUT /user/toggle-status/:id": ["user-management", "edit"],
    "PUT /user/update-profile/:id": ["user-management", "edit"],
    "GET /site/manage-sites": ["site-management", "view"],
    "GET /site/workers/active": ["site-roster", "view"],
    "GET /site/workers/search": ["site-roster", "view"],
    "PUT /site/workers/dehire/:id": ["site-roster", "edit"],
    "POST /site/workers/dehire/:id": ["site-roster", "edit"],
    "POST /site/create": ["site-management", "create"],
    "PUT /site/update/:id": ["site-management", "edit"],
    "DELETE /site/delete/:id": ["site-management", "delete"],
    "GET /supplier/manage-suppliers": ["supplier-management", "view"],
    "POST /supplier/create": ["supplier-management", "create"],
    "GET /supplier/all": ["supplier-management", "view"],
    "GET /supplier/:id": ["supplier-management", "view"],
    "PUT /supplier/update/:id": ["supplier-management", "edit"],
    "DELETE /supplier/delete/:id": ["supplier-management", "delete"],
    "GET /designation/manage-designations": ["designation-management", "view"],
    "GET /designation/all": ["designation-management", "view"],
    "GET /designation/:id": ["designation-management", "view"],
    "POST /designation/create": ["designation-management", "create"],
    "PUT /designation/update/:id": ["designation-management", "edit"],
    "DELETE /designation/delete/:id": ["designation-management", "delete"],
    "GET /mobilization/portal": ["mobilization", "view"],
    "GET /mobilization/submissions": ["mobilization", "view"],
    "GET /mobilization/add-worker": ["mobilization", "create"],
    "GET /mobilization/bulk-upload": ["mobilization", "view"],
    "GET /mobilization/draft": ["mobilization", "view"],
    "PUT /mobilization/draft": ["mobilization", "edit"],
    "DELETE /mobilization/draft": ["mobilization", "edit"],
    "PUT /mobilization/drop-request/:id": ["mobilization", "delete"],
    "PUT /mobilization/update-application/:id": ["mobilization", "edit"],
    "POST /mobilization/bulk-parse-excel": ["mobilization", "create"],
    "POST /mobilization/bulk-submit": ["mobilization", "create"],
    "GET /mobilization/template-excel": ["mobilization", "view"],
    "GET /admin-review/medic-deck": ["medical-review", "view"],
    "GET /admin-review/medic/pending": ["medical-review", "view"],
    "POST /admin-review/medic/evaluate": ["medical-review", "edit"],
    "POST /admin-review/medic/batch-approve": ["medical-review", "edit"],
    "GET /admin-review/hse-deck": ["hse-review", "view"],
    "GET /admin-review/hse/pending": ["hse-review", "view"],
    "POST /admin-review/hse/evaluate": ["hse-review", "edit"],
    "POST /admin-review/hse/batch-approve": ["hse-review", "edit"],
    "POST /admin-review/review-docs": ["hse-review", "edit"],
    "POST /admin-review/batch-approve": ["medical-review", "edit"],
    "GET /admin-review/ho/queue": ["head-office-queue", "view"],
    "PUT /admin-review/ho-clearance": ["head-office-queue", "edit"],
    "GET /admin-review/generate-subcon-id/:id": ["head-office-queue", "edit"],
    "GET /admin-review/check-active-deployment/:id": ["head-office-queue", "view"],
    "PUT /admin-review/site-allocation": ["site-roster", "edit"],
    "POST /admin-review/blacklist-worker": ["head-office-queue", "edit"],
    "GET /admin-review/report": ["reports", "view"],
    "GET /admin-review/report/export-csv": ["reports", "view"],
    "GET /admin-review/review-routing": ["review-routing", "view"],
    "PUT /admin-review/review-routing/:targetSiteId": ["review-routing", "edit"]
});

const BUILT_IN_ROLES = Object.freeze(Object.keys(ROLE_SCOPES));

function getDefaultRolePermissions(role) {
    const permissions = {};
    for (const page of PAGE_CATALOG) {
        const actions = page.defaults[role];
        if (actions) permissions[page.key] = [...actions];
    }
    return permissions;
}

module.exports = {
    ACTIONS,
    BUILT_IN_ROLES,
    PAGE_CATALOG,
    PERMISSION_MANAGERS,
    ROLE_SCOPES,
    ROUTE_PERMISSIONS,
    getDefaultRolePermissions
};
