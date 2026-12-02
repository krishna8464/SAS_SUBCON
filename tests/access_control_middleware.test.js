jest.mock("../services/access_control_service", () => ({
    getAccessiblePages: jest.fn(),
    getPermissionSnapshot: jest.fn(),
    resolveAccessContext: jest.fn()
}));

const { resolveAccessContext } = require("../services/access_control_service");
const { authorizePagePermission, authorizeRoles, getRoutePermission } = require("../middleware/role_access");

function makeRequest() {
    return {
        user: { id: "user-1", role: "GM" },
        accepts: jest.fn(type => type === "json"),
        route: { path: "/report" },
        baseUrl: "/admin-review",
        method: "GET",
        body: {}
    };
}

function makeResponse() {
    const response = {
        status: jest.fn(),
        json: jest.fn(),
        render: jest.fn()
    };
    response.status.mockReturnValue(response);
    return response;
}

describe("page permission middleware", () => {
    afterEach(() => jest.clearAllMocks());

    it("allows an unconfigured legacy role through its existing route grant", async () => {
        resolveAccessContext.mockResolvedValue({
            user: { name: "General Manager", role: "GM", status: "Active" },
            role: "GM",
            scopeType: "global",
            isCustomRole: false,
            roleConfigured: false,
            userOverrides: {},
            permissions: { reports: ["view"] }
        });
        const req = makeRequest();
        const res = makeResponse();
        const next = jest.fn();

        await authorizePagePermission("reports", "view", ["GM"])(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);
        expect(req.user.scopeType).toBe("global");
    });

    it("denies a legacy role when its role template has an explicit denial", async () => {
        resolveAccessContext.mockResolvedValue({
            user: { name: "General Manager", role: "GM", status: "Active" },
            role: "GM",
            scopeType: "global",
            isCustomRole: false,
            roleConfigured: true,
            userOverrides: {},
            permissions: { reports: [] }
        });
        const req = makeRequest();
        const res = makeResponse();
        const next = jest.fn();

        await authorizePagePermission("reports", "view", ["GM"])(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
    });

    it("allows a custom role only when the requested page action is explicitly assigned", async () => {
        resolveAccessContext.mockResolvedValue({
            user: { name: "Reviewer", role: "CUSTOM_REVIEWER", status: "Active" },
            role: "CUSTOM_REVIEWER",
            scopeType: "site",
            isCustomRole: true,
            roleConfigured: true,
            userOverrides: {},
            permissions: { "medical-review": ["view", "edit"] }
        });
        const req = makeRequest();
        const res = makeResponse();
        const next = jest.fn();

        await authorizePagePermission("medical-review", "edit")(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);
        expect(req.user.role).toBe("CUSTOM_REVIEWER");
    });

    it("maps Express route metadata to a registered permission", () => {
        expect(getRoutePermission(makeRequest())).toEqual(["reports", "view"]);
    });

    it("maps extractor uploads and exports to their separate page actions", () => {
        const req = makeRequest();
        req.route.path = "/timesheet-extractor/parse";
        req.method = "POST";
        expect(getRoutePermission(req)).toEqual(["timesheet-extractor", "create"]);
        req.route.path = "/timesheet-extractor/export";
        expect(getRoutePermission(req)).toEqual(["timesheet-extractor", "edit"]);
    });

    it("allows a custom user with the assigned create permission to upload timesheets", async () => {
        resolveAccessContext.mockResolvedValue({
            user: { name: "Timesheet User", role: "CUSTOM_TIMESHEET", status: "Active" },
            role: "CUSTOM_TIMESHEET",
            scopeType: "global",
            isCustomRole: true,
            roleConfigured: true,
            userOverrides: {},
            permissions: { "timesheet-extractor": ["view", "create"] }
        });
        const req = makeRequest();
        req.route.path = "/timesheet-extractor/parse";
        req.baseUrl = "/admin-review";
        req.method = "POST";
        const res = makeResponse();
        const next = jest.fn();

        await authorizeRoles("DEVELOPER", "ERP_TEAM")(req, res, next);

        expect(next).toHaveBeenCalledTimes(1);
        expect(req.user.role).toBe("CUSTOM_TIMESHEET");
    });
});
