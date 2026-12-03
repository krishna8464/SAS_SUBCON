const { getWqtOutstandingCount } = require("../utils/report_metrics");

describe("WQT report metric", () => {
    it("counts only welder applications without an approved WQT gate", () => {
        const requests = [
            { designation_id: { title: "Welder" }, status: "Under Review", wqt_status: "Pending" },
            { designation_id: { title: "Welder - Structural" }, status: "Under Review", wqt_status: "Resubmit" },
            { designation_id: { title: "Welder" }, status: "Under Review", wqt_status: "Approved" },
            { designation_id: { title: "Technician" }, status: "Under Review", wqt_status: "Pending" },
            { designation_id: { title: "Scaffolder" }, status: "Under Review", wqt_status: "Pending" },
            { designation_id: { title: "Welder" }, status: "Cancelled", wqt_status: "Pending" },
            { designation_id: { title: "Welder" }, status: "Approved", wqt_status: "Pending" }
        ];

        expect(getWqtOutstandingCount(requests)).toBe(2);
    });

    it("treats a welder with a missing WQT status as outstanding", () => {
        expect(getWqtOutstandingCount([
            { designation_id: { title: "Welder" }, status: "Under Review" },
            { designation_id: { title: "Technician" }, status: "Under Review" }
        ])).toBe(1);
    });
});
