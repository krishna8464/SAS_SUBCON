jest.mock("../services/timesheet_extractor_service", () => ({
    DEFAULT_KEYWORDS: {},
    EXPORT_HEADERS: [],
    extractTimesheetPdf: jest.fn(),
    normalizeExportRows: jest.fn(),
    normalizeKeywordSettings: jest.fn(input => input),
    toExcelRow: jest.fn()
}));

const { extractTimesheetPdf } = require("../services/timesheet_extractor_service");
const { parseTimesheetPdfs } = require("../controllers/timesheet_extractor_controller");

function makeStreamingResponse() {
    const response = {
        headers: {},
        chunks: [],
        setHeader(name, value) {
            this.headers[name] = value;
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        flushHeaders() {
            this.headersFlushed = true;
        },
        write(chunk) {
            this.chunks.push(chunk);
            return true;
        },
        end() {
            this.ended = true;
            return this;
        }
    };
    return response;
}

describe("timesheet extractor progress stream", () => {
    afterEach(() => jest.clearAllMocks());

    it("streams OCR progress and the completed safe rows as newline-delimited JSON", async () => {
        extractTimesheetPdf.mockImplementation(async (buffer, fileName, settings, onProgress) => {
            onProgress({
                stage: "ocr",
                pageNumber: 1,
                pageCount: 2,
                progress: 0.6
            });
            return {
                rows: [{ timeSheetDate: "27-Aug-26", sourceFile: fileName }],
                pageCount: 2,
                ocrPages: 1
            };
        });
        const response = makeStreamingResponse();

        await parseTimesheetPdfs({
            files: [{ originalname: "synthetic-scan.pdf", buffer: Buffer.from("pdf") }],
            body: {}
        }, response);

        const events = response.chunks.map(chunk => JSON.parse(chunk.trim()));
        const progress = events.filter(event => event.type === "progress");
        const completion = events.find(event => event.type === "complete");

        expect(response.headers["Content-Type"]).toMatch(/application\/x-ndjson/);
        expect(response.headersFlushed).toBe(true);
        expect(response.ended).toBe(true);
        expect(progress.some(event => event.message.includes("Recognizing text") && event.percent > 1)).toBe(true);
        expect(progress.every((event, index) => index === 0 || event.percent >= progress[index - 1].percent)).toBe(true);
        expect(completion).toMatchObject({
            success: true,
            percent: 100,
            rows: [{ timeSheetDate: "27-Aug-26" }]
        });
    });
});
