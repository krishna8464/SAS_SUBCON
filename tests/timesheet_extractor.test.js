const ExcelJS = require("exceljs");
const {
    DEFAULT_KEYWORDS,
    EXPORT_HEADERS,
    hasSufficientSelectableText,
    normalizeExportRows,
    normalizeKeywordSettings,
    parseTimesheetPage,
    toExcelRow,
    wordsToTextItems
} = require("../services/timesheet_extractor_service");
const { exportTimesheetRows } = require("../controllers/timesheet_extractor_controller");
const { PAGE_CATALOG, ROUTE_PERMISSIONS } = require("../config/page_permissions");

function positionedText(str, x, y) {
    return {
        str,
        width: str.length * 5,
        transform: [1, 0, 0, 1, x, y]
    };
}

function positionedOcrText(str, x, pageTop, ocrConfidence = 95) {
    return {
        ...positionedText(str, x, 612 - pageTop),
        pageTop,
        ocrConfidence
    };
}

function makeExportResponse() {
    const response = {
        headers: {},
        statusCode: 200,
        setHeader(name, value) {
            this.headers[name] = value;
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
        send(body) {
            this.body = body;
            return this;
        }
    };
    return response;
}

describe("timesheet extractor", () => {
    it("recognizes incomplete embedded text and maps Tesseract block words to page items", () => {
        expect(hasSufficientSelectableText([
            { str: "DATE" },
            { str: "27-Aug-26" }
        ])).toBe(false);

        const items = wordsToTextItems({
            blocks: [{
                paragraphs: [{
                    lines: [{
                        bbox: { x0: 20, y0: 38, x1: 200, y1: 62 },
                        words: [
                            { text: "DATE", confidence: 96, bbox: { x0: 20, y0: 40, x1: 80, y1: 60 } },
                            { text: "27-Aug-26", confidence: 95, bbox: { x0: 90, y0: 40, x1: 200, y1: 60 } }
                        ]
                    }]
                }]
            }]
        }, { height: 200 }, 2);

        expect(items).toHaveLength(2);
        expect(items[0]).toMatchObject({
            str: "DATE",
            width: 30,
            transform: [1, 0, 0, 1, 10, 69]
        });
    });

    it("extracts only labeled timesheet fields and reports values needing review", () => {
        const items = [
            positionedText("DATE", 5, 500),
            positionedText("01-Feb-2025", 70, 500),
            positionedText("PO NUMBER", 5, 480),
            positionedText("1234567890", 100, 480),
            positionedText("WORK ORDER", 5, 460),
            positionedText("12345678", 100, 460),
            positionedText("DESIGNATION", 5, 440),
            positionedText("BASIC", 250, 440),
            positionedText("HOURS", 300, 440),
            positionedText("PTW SUPERVISOR", 5, 420),
            positionedText("10", 280, 420),
            positionedText("SCAFFOLDER LEVEL 1", 5, 400),
            positionedText("20", 280, 400),
            positionedText("INSPECTOR", 5, 380),
            positionedText("30", 280, 380),
            positionedText("CREW CAB DRIVER", 5, 360),
            positionedText("40", 280, 360),
            positionedText("PICKUP DRIVER", 5, 340),
            positionedText("50", 280, 340),
            positionedText("ERECTION", 5, 320),
            positionedText("AB-S1234", 5, 300),
            positionedText("WORK ORDER DESCRIPTION", 5, 280),
            positionedText("WATER TREATMENT UNIT", 5, 260)
        ];

        const row = parseTimesheetPage(items, {
            fileName: "daily-timesheet.pdf",
            pageNumber: 1,
            settings: DEFAULT_KEYWORDS
        });

        expect(row).toMatchObject({
            sourceFile: "daily-timesheet.pdf",
            pageNumber: 1,
            timeSheetDate: "01-Feb-25",
            claimMonth: "February-25",
            poNumber: "1234567890",
            woNumber: "12345678",
            ptw: 1,
            scaffolder: 2,
            inspector: 3,
            crewCab: 4,
            pickup: 5,
            remarks: "Erection",
            sasRefNumber: "AB-S1234",
            dept: "WATER",
            status: "Ready",
            warnings: []
        });
    });

    it("normalizes keyword overrides and rejects malformed settings", () => {
        expect(normalizeKeywordSettings({ department: "Utilities, WATER" }).department)
            .toEqual(["Utilities", "WATER"]);
        expect(() => normalizeKeywordSettings({ department: ["x".repeat(81)] }))
            .toThrow(/valid keywords/);
    });

    it("does not mistake a department keyword elsewhere on the page for the work-order description", () => {
        const row = parseTimesheetPage([
            positionedText("WATER", 5, 400),
            positionedText("SCAFFOLDER LEVEL 1", 5, 380)
        ], {
            fileName: "daily-timesheet.pdf",
            pageNumber: 1,
            settings: DEFAULT_KEYWORDS
        });
        expect(row.dept).toBe("");
        expect(row.warnings).toContain("Department not detected.");
    });

    it("matches PO and WO values to their own label columns", () => {
        const row = parseTimesheetPage([
            positionedText("PO NUMBER", 10, 500),
            positionedText("WORK ORDER", 300, 500),
            positionedText("1234567890", 10, 470),
            positionedText("9876543210", 300, 470)
        ], {
            fileName: "daily-timesheet.pdf",
            pageNumber: 1,
            settings: DEFAULT_KEYWORDS
        });

        expect(row.poNumber).toBe("1234567890");
        expect(row.woNumber).toBe("9876543210");
    });

    it("associates OCR hours with the nearest designation row and resource hours", () => {
        const items = [
            positionedOcrText("BASIC", 538, 122),
            positionedOcrText("HOURS", 567, 122),
            positionedOcrText("PTWH-SCAFFOI", 408, 137),
            positionedOcrText("0", 563, 137, 35),
            positionedOcrText("10", 563, 137),
            positionedOcrText("SCAFFOLDER", 412, 152),
            positionedOcrText("LVL-3", 472, 152),
            positionedOcrText("10", 563, 152),
            positionedOcrText("SCAFFOLDER", 412, 166),
            positionedOcrText("LVL-3", 472, 166),
            positionedOcrText("10", 563, 166),
            positionedOcrText("SCAFFOLDER", 412, 181),
            positionedOcrText("LVL-2", 472, 181),
            positionedOcrText("10", 563, 181),
            positionedOcrText("SCAFFOLDER", 412, 195),
            positionedOcrText("LVL-1", 472, 195),
            positionedOcrText("10", 563, 195),
            positionedOcrText("SCAFFOLDING", 396, 210),
            positionedOcrText("INSPECTOR", 460, 210),
            positionedOcrText("2", 563, 210),
            positionedOcrText("DRIVER", 437, 224),
            positionedOcrText("10", 563, 224),
            positionedOcrText("CANTER", 120, 266),
            positionedOcrText("CANTER", 120, 267, 80),
            positionedOcrText("10", 563, 259),
            positionedOcrText("10", 563, 259)
        ];

        const row = parseTimesheetPage(items, {
            fileName: "scanned-timesheet.pdf",
            pageNumber: 1,
            ocrUsed: true,
            pageWidth: 792,
            pageHeight: 612,
            settings: DEFAULT_KEYWORDS
        });

        expect(row).toMatchObject({
            ptw: 1,
            scaffolder: 4,
            inspector: 0.2,
            crewCab: 1,
            pickup: 1
        });
        expect(row.warnings).toEqual(expect.arrayContaining([
            "Local OCR was used; verify the extracted values."
        ]));
    });

    it("keeps the export to 18 columns and leaves J through O blank", () => {
        const row = {
            timeSheetDate: "01-Feb-25",
            claimMonth: "February-25",
            poNumber: "1234567890",
            woNumber: "12345678",
            ptw: 1,
            scaffolder: 2,
            inspector: 3,
            crewCab: 4,
            pickup: 5,
            remarks: "Erection",
            sasRefNumber: "AB-S1234",
            dept: "WATER"
        };
        const excelRow = toExcelRow(row);

        expect(EXPORT_HEADERS).toHaveLength(18);
        expect(excelRow).toHaveLength(18);
        expect(excelRow.slice(9, 15)).toEqual(["", "", "", "", "", ""]);
        expect(normalizeExportRows([row])).toHaveLength(1);
        expect(() => normalizeExportRows([{ ...row, remarks: "=1+1" }]))
            .toThrow(/Remarks.*invalid/);
        expect(() => normalizeExportRows([{ ...row, remarks: "-1+1" }]))
            .toThrow(/Remarks.*invalid/);
    });

    it("creates an Excel workbook with exactly 18 columns and blank J through O", async () => {
        const response = makeExportResponse();
        await exportTimesheetRows({
            body: {
                rows: [{
                    timeSheetDate: "01-Feb-25",
                    claimMonth: "February-25",
                    poNumber: "1234567890",
                    woNumber: "12345678",
                    ptw: 1,
                    scaffolder: 2,
                    inspector: 3,
                    crewCab: 4,
                    pickup: 5,
                    remarks: "Erection",
                    sasRefNumber: "AB-S1234",
                    dept: "WATER"
                }]
            }
        }, response);

        expect(response.statusCode).toBe(200);
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(response.body);
        const worksheet = workbook.getWorksheet("Timesheet Extract");
        expect(worksheet.columnCount).toBe(18);
        expect(worksheet.getRow(1).cellCount).toBe(18);
        expect(worksheet.getRow(2).values.slice(10, 16)).toEqual(["", "", "", "", "", ""]);
    });

    it("exposes the extractor only as an individually assignable page permission", () => {
        const page = PAGE_CATALOG.find(candidate => candidate.key === "timesheet-extractor");
        expect(page.actions).toEqual(["view", "create", "edit"]);
        expect(page.defaults).toEqual({});
        expect(ROUTE_PERMISSIONS["POST /admin-review/timesheet-extractor/parse"])
            .toEqual(["timesheet-extractor", "create"]);
        expect(ROUTE_PERMISSIONS["POST /admin-review/timesheet-extractor/export"])
            .toEqual(["timesheet-extractor", "edit"]);
    });
});
