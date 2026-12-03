const XLSX = require("xlsx");
const { readBulkExcelRows } = require("../controllers/mobilization_controller");

describe("bulk Excel identifier parsing", () => {
    it("normalizes headers and preserves text and zero-padded numeric Civil IDs", () => {
        const worksheet = XLSX.utils.aoa_to_sheet([
            ["Civil ID", "Employee Name"],
            ["00123456", "Text Worker"],
            [12345, "Formatted Worker"]
        ]);
        worksheet.A3.z = "00000000";

        const result = readBulkExcelRows(worksheet);

        expect(result.headerError).toBe("");
        expect(result.rows.map(row => row.civil_id)).toEqual(["00123456", "00012345"]);
        expect(result.rows.map(row => row.employee_name)).toEqual(["Text Worker", "Formatted Worker"]);
    });

    it("flags scientific notation and numeric values whose precision cannot be trusted", () => {
        const worksheet = XLSX.utils.aoa_to_sheet([
            ["civil_id", "employee_name"],
            ["6.51E+11", "Scientific Worker"],
            [9007199254740992, "Unsafe Numeric Worker"]
        ]);

        const result = readBulkExcelRows(worksheet);

        expect(result.rows[0].__civilIdIssue).toContain("scientific notation");
        expect(result.rows[1].__civilIdIssue).toContain("may have lost digits");
    });
});
