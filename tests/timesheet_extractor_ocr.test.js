const path = require("path");
const { execFileSync } = require("child_process");

describe("scanned timesheet PDF OCR integration", () => {
    it("extracts synthetic text from a scanned PDF with the offline model", () => {
        const output = execFileSync(
            process.execPath,
            [path.join(__dirname, "timesheet_extractor_ocr_smoke.js")],
            { encoding: "utf8", timeout: 30000 }
        );
        expect(output).toContain("Synthetic scanned-PDF OCR smoke check passed.");
    }, 35000);
});
