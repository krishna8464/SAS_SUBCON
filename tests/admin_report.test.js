const ejs = require("ejs");
const path = require("path");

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
            requests: []
        });

        const widths = Array.from(html.matchAll(/data-report-bar-width="(\d+)"/g), (match) => match[1]);
        expect(widths).toEqual(["50", "20", "50", "30", "20"]);
    });
});
