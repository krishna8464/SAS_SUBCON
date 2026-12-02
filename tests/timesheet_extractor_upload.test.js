const express = require("express");
const request = require("supertest");
const { uploadTimesheetPdfs } = require("../middleware/upload");

const megabyte = 1024 * 1024;
const app = express();

app.post("/parse", uploadTimesheetPdfs, (req, res) => {
    res.json({
        files: req.files.map(file => ({
            name: file.originalname,
            size: file.size,
            inMemory: Buffer.isBuffer(file.buffer),
            savedToDisk: Boolean(file.path)
        }))
    });
});

function makePdfBuffer(size) {
    const buffer = Buffer.alloc(size, 0x20);
    Buffer.from("%PDF-1.7\n", "ascii").copy(buffer);
    return buffer;
}

describe("timesheet PDF upload", () => {
    it("accepts multiple in-memory PDFs larger than the former 5 MB limit", async () => {
        const largePdf = makePdfBuffer(5 * megabyte + 1);
        const smallPdf = makePdfBuffer(64);

        const response = await request(app)
            .post("/parse")
            .attach("timesheets", largePdf, { filename: "large.pdf", contentType: "application/pdf" })
            .attach("timesheets", smallPdf, { filename: "small.pdf", contentType: "application/pdf" })
            .expect(200);

        expect(response.body.files).toEqual([
            { name: "large.pdf", size: largePdf.length, inMemory: true, savedToDisk: false },
            { name: "small.pdf", size: smallPdf.length, inMemory: true, savedToDisk: false }
        ]);
    });

    it("rejects a PDF larger than 25 MB", async () => {
        const oversizedPdf = makePdfBuffer(25 * megabyte + 1);

        const response = await request(app)
            .post("/parse")
            .attach("timesheets", oversizedPdf, { filename: "oversized.pdf", contentType: "application/pdf" })
            .expect(413);

        expect(response.body.message).toMatch(/25 MB or smaller/);
    });
});
