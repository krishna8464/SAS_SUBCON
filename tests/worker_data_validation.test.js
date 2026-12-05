const { isValidCivilId, normalizeCivilId } = require("../utils/civil_id");
const { normalizeOmanMobileNumber, normalizeWorkerName } = require("../utils/worker_data");

describe("worker data validation and normalization", () => {
    it("standardizes English names without accepting digits or punctuation", () => {
        expect(normalizeWorkerName("  JOHN   smith ")).toBe("John Smith");
        expect(normalizeWorkerName("John Smith 2")).toBe("");
        expect(normalizeWorkerName("O'Neil")).toBe("");
    });

    it("requires an eight-digit Oman local mobile and stores it with the country code", () => {
        expect(normalizeOmanMobileNumber("99112233")).toBe("+96899112233");
        expect(normalizeOmanMobileNumber("+96899112233")).toBe("");
        expect(normalizeOmanMobileNumber("9911A233")).toBe("");
        expect(normalizeOmanMobileNumber("9911223")).toBe("");
    });

    it("normalizes separators in Civil IDs and requires eight digits", () => {
        expect(normalizeCivilId("0012-3456")).toBe("00123456");
        expect(isValidCivilId("0012-3456")).toBe(true);
        expect(isValidCivilId("1234567")).toBe(false);
        expect(isValidCivilId("1234ABCD")).toBe(false);
    });
});
