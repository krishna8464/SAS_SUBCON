"use strict";

const ExcelJS = require("exceljs");
const {
    DEFAULT_KEYWORDS,
    EXPORT_HEADERS,
    extractTimesheetPdf,
    normalizeExportRows,
    normalizeKeywordSettings,
    toExcelRow
} = require("../services/timesheet_extractor_service");

const getTimesheetExtractorPage = (req, res) => {
    const actions = req.user.pagePermissions && req.user.pagePermissions["timesheet-extractor"] || [];
    res.render("timesheet_extractor", {
        role: req.user.role,
        user: req.user,
        defaultKeywords: DEFAULT_KEYWORDS,
        canCreate: actions.includes("create"),
        canEdit: actions.includes("edit")
    });
};

const parseTimesheetPdfs = async (req, res) => {
    if (!Array.isArray(req.files) || req.files.length === 0) {
        return res.status(400).json({ message: "Select at least one PDF timesheet to process." });
    }

    let settings;
    try {
        const rawSettings = req.body && req.body.settings;
        if (typeof rawSettings === "string" && rawSettings.length > 5000) {
            return res.status(400).json({ message: "Keyword settings are too large." });
        }
        settings = normalizeKeywordSettings(
            typeof rawSettings === "string" ? JSON.parse(rawSettings) : rawSettings
        );
    } catch (error) {
        return res.status(400).json({
            message: error instanceof SyntaxError ? "Keyword settings could not be read." : error.message
        });
    }

    res.status(200);
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("X-Accel-Buffering", "no");
    if (typeof res.flushHeaders === "function") res.flushHeaders();

    const sendEvent = event => res.write(`${JSON.stringify(event)}\n`);
    const rows = [];
    const files = [];
    const totalFiles = req.files.length;
    let lastPercent = 1;
    let lastMessage = "";
    const sendProgress = (percent, message) => {
        const safePercent = Math.min(99, Math.max(lastPercent, Math.floor(percent)));
        if (safePercent === lastPercent && message === lastMessage) return;
        lastPercent = safePercent;
        lastMessage = message;
        sendEvent({ type: "progress", percent: safePercent, message });
    };

    sendEvent({ type: "progress", percent: 1, message: "Opening the uploaded PDF files…" });
    for (let fileIndex = 0; fileIndex < req.files.length; fileIndex += 1) {
        const file = req.files[fileIndex];
        const fileName = String(file.originalname || "timesheet.pdf").split(/[\\/]/).pop().slice(0, 120);
        try {
            const result = await extractTimesheetPdf(file.buffer, fileName, settings, progress => {
                const pageProgress = progress.pageCount > 0
                    ? (Math.max(0, progress.pageNumber - 1) + Math.max(0, Math.min(1, progress.progress))) / progress.pageCount
                    : 0;
                const overallProgress = 1 + ((fileIndex + pageProgress) / totalFiles) * 98;
                const pageLabel = progress.pageCount > 0
                    ? `page ${progress.pageNumber} of ${progress.pageCount}`
                    : "the PDF";
                const progressMessages = {
                    "opening-pdf": "Opening the PDF…",
                    "pdf-opened": "PDF opened. Preparing page extraction…",
                    "reading-page": `Reading selectable text from ${pageLabel}…`,
                    "ocr-preparing": `Scanned content found. Preparing local OCR for ${pageLabel}…`,
                    "ocr-loading": `Loading the local OCR model for ${pageLabel}…`,
                    "rendering-page": `Rendering ${pageLabel} for OCR…`,
                    ocr: `Recognizing text on scanned ${pageLabel}…`,
                    "page-complete": `Finished extracting ${pageLabel}.`
                };
                sendProgress(overallProgress, progressMessages[progress.stage] || "Extracting timesheet data…");
            });
            rows.push(...result.rows);
            files.push({
                fileName,
                pageCount: result.pageCount,
                ocrPages: result.ocrPages
            });
        } catch (error) {
            console.error("Timesheet PDF processing failed:", error.name || "UnknownError");
            files.push({
                fileName,
                error: error.code === "PDF_PAGE_LIMIT"
                    ? error.message
                    : "This PDF could not be read. Use a valid, unencrypted timesheet PDF."
            });
        }
        sendProgress(1 + ((fileIndex + 1) / totalFiles) * 98, `Finished processing file ${fileIndex + 1} of ${totalFiles}.`);
    }

    const success = rows.length > 0;
    const message = success
        ? "Extraction complete. Review any warnings and verify every value before exporting."
        : "No timesheet pages could be extracted. Review the file messages and try again.";
    sendEvent({ type: "complete", success, percent: 100, message, rows, files });
    return res.end();
};

const exportTimesheetRows = async (req, res) => {
    let rows;
    try {
        rows = normalizeExportRows(req.body && req.body.rows);
    } catch (error) {
        return res.status(400).json({ message: error.message });
    }

    try {
        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet("Timesheet Extract");
        worksheet.columns = EXPORT_HEADERS.map((header, index) => ({
            width: header ? (index < 4 ? 18 : index < 9 ? 12 : index < 15 ? 3 : 20) : 3
        }));
        worksheet.addRow([...EXPORT_HEADERS]);
        rows.forEach(row => worksheet.addRow(toExcelRow(row)));
        worksheet.views = [{ state: "frozen", ySplit: 1 }];
        worksheet.getRow(1).font = { bold: true };

        const buffer = await workbook.xlsx.writeBuffer();
        const fileName = `timesheet-extractor-${new Date().toISOString().slice(0, 10)}.xlsx`;
        res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
        return res.send(Buffer.from(buffer));
    } catch (error) {
        console.error("Timesheet Excel export failed:", error.name || "UnknownError");
        return res.status(500).json({ message: "Unable to export the extracted timesheet rows." });
    }
};

module.exports = {
    exportTimesheetRows,
    getTimesheetExtractorPage,
    parseTimesheetPdfs
};
