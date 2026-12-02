const fs = require("fs");
const path = require("path");
const { validatePdfMagicBytes, validateExcelMagicBytes } = require("../middleware/upload");

describe("File Signature (Magic Bytes) Security Suite", () => {
    const testDir = path.join(__dirname, "temp_test_files");

    beforeAll(() => {
        if (!fs.existsSync(testDir)) fs.mkdirSync(testDir, { recursive: true });
    });

    afterAll(() => {
        if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true, force: true });
    });

    it("should allow legitimate PDF documents beginning with %PDF- header", (done) => {
        const validPdfPath = path.join(testDir, "valid_sample.pdf");
        fs.writeFileSync(validPdfPath, Buffer.from("%PDF-1.4\n%Valid Sample Content"));

        const req = {
            files: {
                medical_file: [{ path: validPdfPath, originalname: "sample.pdf" }]
            }
        };
        const res = {};
        const next = () => {
            expect(fs.existsSync(validPdfPath)).toBe(true);
            done();
        };

        validatePdfMagicBytes(req, res, next);
    });

    it("should reject and purge spoofed executable files disguised as PDF", (done) => {
        const spoofedPdfPath = path.join(testDir, "malicious_fake.pdf");
        // 'MZ' header: Standard DOS/Windows executable magic byte signature
        fs.writeFileSync(spoofedPdfPath, Buffer.from("MZ\x90\x00\x03\x00\x00\x00ThisIsAnExecutableDisguisedAsPdf"));

        const req = {
            files: {
                medical_file: [{ path: spoofedPdfPath, originalname: "malicious_fake.pdf" }]
            }
        };
        const res = {
            status: function (code) {
                expect(code).toBe(400);
                return {
                    json: function (data) {
                        expect(data.message).toMatch(/File signature verification failed/);
                        // File must be deleted immediately from disk
                        expect(fs.existsSync(spoofedPdfPath)).toBe(false);
                        done();
                    }
                };
            }
        };
        const next = () => {
            done(new Error("Should not have called next for spoofed file!"));
        };

        validatePdfMagicBytes(req, res, next);
    });

    it("should validate PDF signatures in in-memory uploads", (done) => {
        const req = {
            files: [{ buffer: Buffer.from("%PDF-1.7\ncontent"), originalname: "timesheet.pdf" }]
        };
        validatePdfMagicBytes(req, {}, done);
    });

    it("should reject invalid in-memory PDF uploads", (done) => {
        const req = {
            files: [{ buffer: Buffer.from("MZ executable"), originalname: "timesheet.pdf" }]
        };
        const res = {
            status: function (code) {
                expect(code).toBe(400);
                return {
                    json: function (data) {
                        expect(data.message).toMatch(/File signature verification failed/);
                        done();
                    }
                };
            }
        };
        validatePdfMagicBytes(req, res, () => done(new Error("Should reject an invalid PDF buffer.")));
    });

    it("should allow legitimate OpenXML (.xlsx) files beginning with PK header", (done) => {
        const req = {
            file: {
                buffer: Buffer.from([0x50, 0x4B, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]),
                originalname: "workers.xlsx"
            }
        };
        const res = {};
        const next = () => {
            done();
        };

        validateExcelMagicBytes(req, res, next);
    });

    it("should reject non-Excel files disguised with .xlsx extension", (done) => {
        const req = {
            file: {
                buffer: Buffer.from("NOT_A_VALID_ZIP_HEADER"),
                originalname: "fake_template.xlsx"
            }
        };
        const res = {
            status: function (code) {
                expect(code).toBe(400);
                return {
                    json: function (data) {
                        expect(data.message).toMatch(/File signature verification failed/);
                        done();
                    }
                };
            }
        };
        const next = () => {
            done(new Error("Should not have called next for invalid Excel header!"));
        };

        validateExcelMagicBytes(req, res, next);
    });
});
