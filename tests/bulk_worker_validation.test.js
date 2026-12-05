jest.mock("../models/sites", () => ({ find: jest.fn() }));
jest.mock("../models/designation", () => ({ find: jest.fn() }));

const XLSX = require("xlsx");
const Site = require("../models/sites");
const Designation = require("../models/designation");
const { parseBulkExcelRows } = require("../controllers/mobilization_controller");

const makeSortedQuery = value => ({
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockResolvedValue(value)
});

describe("bulk worker identity validation", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        Site.find.mockReturnValue(makeSortedQuery([{
            _id: "64a1b2c3d4e5f67890123450",
            site_code: "SITE",
            site_name: "Main Site",
            location: "Oman"
        }]));
        Designation.find.mockReturnValue(makeSortedQuery([{
            _id: "64a1b2c3d4e5f67890123451",
            title: "Technician",
            risk_level: "Low"
        }]));
    });

    it("reports invalid Civil ID, worker name, and Oman mobile in the preview", async () => {
        const workbook = XLSX.utils.book_new();
        const sheet = XLSX.utils.aoa_to_sheet([
            ["civil_id", "employee_name", "nationality", "dob", "mobile_number", "civil_expiry", "designation_title", "site_code", "accommodation_type", "sponsor_company", "urgency", "remarks"],
            ["1234ABCD", "Worker 2", "Indian", "1990-05-15", "9911ABCD", "2030-12-31", "Technician", "SITE", "2SS", "Sponsor", "Normal", ""]
        ]);
        XLSX.utils.book_append_sheet(workbook, sheet, "Workers");
        const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
        const response = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn()
        };

        await parseBulkExcelRows({
            file: { buffer },
            user: { role: "SUPPLIER", scopeType: "supplier", supplier_id: "64a1b2c3d4e5f67890123452" }
        }, response);

        expect(response.status).toHaveBeenCalledWith(200);
        const row = response.json.mock.calls[0][0].rows[0];
        expect(row.valid).toBe(false);
        expect(row.issues).toEqual(expect.arrayContaining([
            expect.stringContaining("Civil ID must contain exactly 8 digits"),
            expect.stringContaining("Employee name must contain English letters and spaces only"),
            expect.stringContaining("Oman mobile number must be exactly 8 digits")
        ]));
    });
});
