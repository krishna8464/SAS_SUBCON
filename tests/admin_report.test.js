const ejs = require("ejs");
const path = require("path");
const { buildReportExportOptions, buildReportCsv, REPORT_EXPORT_FIELDS } = require("../routes/admin_review_route");

const sampleSiteId = "64a1b2c3d4e5f67890123456";
const sampleSupplierId = "64a1b2c3d4e5f67890123457";

describe("Admin report", () => {
    it("renders dynamic chart widths without putting EJS expressions in CSS values", async () => {
        const stats = {
            total: 10,
            pending: 0,
            approved: 0,
            rejected: 0,
            cancelled: 0,
            medic_approved: 0,
            hse_approved: 0,
            wqt_pending: 0,
            avgSlaHours: null,
            bySite: { "Site A": 5 },
            byNationality: [{ nat: "Example", count: 2 }],
            urgencyCount: { Normal: 5, Urgent: 3, "Critical Emergency": 2 }
        };
        const html = await ejs.renderFile(path.resolve("views/admin_report.ejs"), {
            user: { name: "Test", email: "test@example.com", role: "HO" },
            stats,
            requests: [],
            reportSites: [{ id: sampleSiteId, label: "Site A" }],
            reportSuppliers: [{ id: sampleSupplierId, label: "Supplier A" }],
            reportFilters: { status: "all", siteId: "", supplierId: "", from: "", to: "" },
            exportStatuses: ["Approved", "Rejected"],
            exportFields: [{ key: "employee_name", label: "Employee Name" }]
        });

        const widths = Array.from(html.matchAll(/data-report-bar-width="(\d+)"/g), (match) => match[1]);
        expect(widths).toEqual(["50", "20", "50", "30", "20"]);
        expect(html).toContain('id="reportExportPanel"');
        expect(html).toContain('name="fields" value="employee_name"');
        expect(html).toContain('id="reportPageSize"');
    });

    it("builds validated approved, supplier, site, and date filters with selected fields", () => {
        const options = buildReportExportOptions({
            status: "Approved",
            siteId: sampleSiteId,
            supplierId: sampleSupplierId,
            from: "2026-03-01",
            to: "2026-03-02",
            selectionMode: "custom",
            fields: ["employee_name", "subcon_id"]
        });

        expect(options.filter).toMatchObject({
            status: "Approved",
            target_site_id: sampleSiteId,
            sub_company_id: sampleSupplierId
        });
        expect(options.filter.createdAt.$gte.toISOString()).toBe("2026-03-01T00:00:00.000Z");
        expect(options.filter.createdAt.$lt.toISOString()).toBe("2026-03-03T00:00:00.000Z");
        expect(options.fields.map(field => field.key)).toEqual(["employee_name", "subcon_id"]);
    });

    it("rejects invalid date ranges and empty custom field selections", () => {
        expect(() => buildReportExportOptions({
            from: "2026-03-03",
            to: "2026-03-01"
        })).toThrow("Start date must be on or before end date.");

        expect(() => buildReportExportOptions({
            selectionMode: "custom"
        })).toThrow("Select at least one field to export.");
    });

    it("escapes CSV cells and prevents spreadsheet formula execution", () => {
        const employeeNameField = REPORT_EXPORT_FIELDS.find(field => field.key === "employee_name");
        const csv = buildReportCsv([{ employee_name: '=SUM(1,2)' }], [employeeNameField]);

        expect(csv).toContain("Employee Name");
        expect(csv).toContain("\"'=SUM(1,2)\"");
    });
});
