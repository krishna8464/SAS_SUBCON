const { civilIdMatchRegex, normalizeCivilId } = require("../utils/civil_id");
const SubcontractorEmployee = require("../models/subcontractor_employee");

describe("Civil ID normalization", () => {
    it("normalizes whitespace and hyphen formatting for exact comparisons", () => {
        expect(normalizeCivilId(" 12-345 678 ")).toBe("12345678");
    });

    it("matches stored IDs with or without separators", () => {
        const pattern = civilIdMatchRegex("12-345 678");
        expect(pattern.test("12345678")).toBe(true);
        expect(pattern.test("12 345-678")).toBe(true);
        expect(pattern.test("12345679")).toBe(false);
    });

    it("persists the mobilization request relationship on worker profiles", () => {
        expect(SubcontractorEmployee.schema.path("mobilization_request_id")).toBeDefined();
    });
});
