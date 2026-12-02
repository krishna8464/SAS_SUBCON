const fs = require("fs");
const path = require("path");

describe("dashboard list pagination and filters", () => {
    it("provides page-size and navigation controls for the admin queue", () => {
        const dashboard = fs.readFileSync(path.resolve("views/dashboard.ejs"), "utf8");

        expect(dashboard).toContain('id="hoPageSize"');
        expect(dashboard).toContain('id="hoPageInfo"');
        expect(dashboard).toContain("changeHoPage(-1)");
        expect(dashboard).toContain("changeHoPage(1)");
        expect(dashboard).toContain("status=Approved#reportExportPanel");
    });

    it("provides all-submission, status, search, and page-size filters to suppliers", () => {
        const supplierPortal = fs.readFileSync(path.resolve("views/supplier_portal.ejs"), "utf8");

        expect(supplierPortal).toContain("setPortalTab('All')");
        expect(supplierPortal).toContain('id="supplierStatusFilter"');
        expect(supplierPortal).toContain('id="supplierPageSize"');
        expect(supplierPortal).toContain('id="supplierPageInfo"');
        expect(supplierPortal).toContain("filteredSupplierRequests");
    });

    it("gives General Managers report-only access", () => {
        const { authorizeRoles } = require("../middleware/role_access");
        const { REPORT_VIEW_ROLES } = require("../routes/admin_review_route");
        const User = require("../models/user");
        const next = jest.fn();
        const res = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn()
        };

        const generalManager = new User({
            name: "General Manager",
            email: "gm@example.test",
            password: "password",
            role: "GM",
            cell_number: "00000000"
        });
        expect(generalManager.validateSync()).toBeUndefined();
        expect(REPORT_VIEW_ROLES).toContain("GM");
        expect(() => authorizeRoles(...REPORT_VIEW_ROLES)(
            { user: { role: "GM" } },
            res,
            next
        )).not.toThrow();
        expect(next).toHaveBeenCalled();

        const supplierNext = jest.fn();
        const supplierRes = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn()
        };
        authorizeRoles(...REPORT_VIEW_ROLES)(
            { user: { role: "SUPPLIER" } },
            supplierRes,
            supplierNext
        );
        expect(supplierNext).not.toHaveBeenCalled();
        expect(supplierRes.status).toHaveBeenCalledWith(403);

        const managementNext = jest.fn();
        authorizeRoles("HO", "ERP_TEAM", "DEVELOPER")({ user: { role: "GM" } }, res, managementNext);
        expect(managementNext).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(403);
    });
});
