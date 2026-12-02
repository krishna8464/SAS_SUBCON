const User = require("../models/user");
const AccessRole = require("../models/access_role");
const { getDefaultRolePermissions } = require("../config/page_permissions");
const {
    getAccessiblePages,
    normalizePermissionList,
    resolveAccessContext
} = require("../services/access_control_service");
const { getAccessControlPermissions } = require("../controllers/access_control_controller");

function mockFindById(value) {
    return {
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(value)
    };
}

function mockFindOne(value) {
    return { lean: jest.fn().mockResolvedValue(value) };
}

describe("dynamic access-control policies", () => {
    afterEach(() => jest.restoreAllMocks());

    it("preserves the existing built-in role grants as the unconfigured fallback", () => {
        const medic = getDefaultRolePermissions("SITE_MEDIC");
        const hse = getDefaultRolePermissions("SITE_HSE");
        const supplier = getDefaultRolePermissions("SUPPLIER");

        expect(medic["medical-review"]).toEqual(["view", "edit"]);
        expect(hse["medical-review"]).toEqual(["view"]);
        expect(hse["hse-review"]).toEqual(["view", "edit"]);
        expect(supplier.mobilization).toContain("create");
        expect(getDefaultRolePermissions("GM").reports).toEqual(["view"]);
    });

    it("applies an explicit role template and lets a user override one page, including explicit denial", async () => {
        const user = {
            _id: "user-1",
            name: "Supplier Reviewer",
            email: "reviewer@example.test",
            role: "SUPPLIER_REVIEWER",
            status: "Active",
            site_id: null,
            supplier_id: "supplier-1",
            permissionOverrides: [
                { pageKey: "reports", actions: ["view"] },
                { pageKey: "mobilization", actions: [] }
            ]
        };
        const role = {
            name: "SUPPLIER_REVIEWER",
            label: "Supplier Reviewer",
            scopeType: "supplier",
            isCustom: true,
            permissions: [
                { pageKey: "dashboard", actions: ["view"] },
                { pageKey: "mobilization", actions: ["view", "edit"] }
            ]
        };
        jest.spyOn(User, "findById").mockReturnValue(mockFindById(user));
        jest.spyOn(AccessRole, "findOne").mockReturnValue(mockFindOne(role));

        const context = await resolveAccessContext("user-1");

        expect(context.scopeType).toBe("supplier");
        expect(context.isCustomRole).toBe(true);
        expect(context.roleConfigured).toBe(true);
        expect(context.permissions.mobilization).toEqual([]);
        expect(context.permissions.reports).toEqual(["view"]);
    });

    it("keeps the Developer account fully authorized to avoid administrator lockout", async () => {
        const user = {
            _id: "developer-1",
            role: "DEVELOPER",
            status: "Active",
            permissionOverrides: []
        };
        jest.spyOn(User, "findById").mockReturnValue(mockFindById(user));
        jest.spyOn(AccessRole, "findOne").mockReturnValue(mockFindOne({
            name: "DEVELOPER",
            scopeType: "global",
            permissions: []
        }));

        const context = await resolveAccessContext("developer-1");

        expect(context.permissions["user-management"]).toContain("edit");
        expect(context.permissions["access-control"]).toContain("view");
    });

    it("keeps same-path navigation unique while exposing roster-only access", () => {
        const rosterOnlyPages = getAccessiblePages({
            permissions: { dashboard: ["view"], "site-roster": ["view"] }
        });
        expect(rosterOnlyPages.find(page => page.key === "site-roster")).toMatchObject({
            path: "/site/manage-sites",
            navigation: true
        });

        const sitePages = getAccessiblePages({
            permissions: { "site-management": ["view"], "site-roster": ["view"] }
        });
        expect(sitePages.filter(page => page.path === "/site/manage-sites")).toHaveLength(1);
        expect(sitePages[0].key).toBe("site-management");
    });

    it("loads default permissions for a built-in role without a saved template", async () => {
        jest.spyOn(AccessRole, "findOne").mockReturnValue({
            lean: jest.fn().mockResolvedValue(null)
        });
        const res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn()
        };

        await getAccessControlPermissions({ query: { type: "role", name: "HO" } }, res);

        expect(res.status).not.toHaveBeenCalled();
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            role: expect.objectContaining({ name: "HO" }),
            permissions: expect.objectContaining({
                reports: ["view"],
                "head-office-queue": ["view", "edit"]
            })
        }));
    });

    it("rejects unknown pages, protected pages, duplicates, and unsupported actions", () => {
        expect(() => normalizePermissionList([{ pageKey: "not-a-page", actions: ["view"] }])).toThrow();
        expect(() => normalizePermissionList([{ pageKey: "access-control", actions: ["view"] }])).toThrow();
        expect(() => normalizePermissionList([
            { pageKey: "reports", actions: ["view"] },
            { pageKey: "reports", actions: [] }
        ])).toThrow();
        expect(() => normalizePermissionList([{ pageKey: "reports", actions: ["edit"] }])).toThrow();
    });
});
