const multer = require("multer");
const path = require("path");
const fs = require("fs");

// Ensure the local temporary upload directory paths exist cleanly inside workspace disks
const tempDir = path.join(__dirname, "../public/uploads/tmp");
if (!fs.existsSync(tempDir)) {
    fs.mkdirSync(tempDir, { recursive: true });
}

// Configure robust local disk buffering configuration parameters
const diskStorage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, tempDir);
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1E9);
        cb(null, file.fieldname + "-" + uniqueSuffix + path.extname(file.originalname));
    }
});

// Configure the multer execution limit engine parameters
const upload = multer({
    storage: diskStorage,
    fileFilter: (req, file, cb) => {
        // Enforce file validation check: Allow PDF files only
        const isPdf = file.mimetype === "application/pdf" || file.mimetype === "application/x-pdf" || file.originalname.toLowerCase().endsWith(".pdf");
        if (!isPdf) {
            return cb(new Error("Invalid file type! Only official PDF documents are authorized for upload."), false);
        }
        cb(null, true);
    },
    limits: { fileSize: 5 * 1024 * 1024 } // 5 Megabytes maximum threshold limit per document
});

// Intercept up to 3 files concurrently matching your frontend naming markers
const uploadMobilizationFiles = upload.fields([
    { name: "medical_file", maxCount: 1 },
    { name: "hse_file", maxCount: 1 },
    { name: "wqt_file", maxCount: 1 },
    { name: "correction_file", maxCount: 1 }
]);

const uploadBulkExcel = multer({
    storage: multer.memoryStorage(),
    fileFilter: (req, file, cb) => {
        const isExcel = file.mimetype === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" || file.originalname.toLowerCase().endsWith(".xlsx");
        cb(isExcel ? null : new Error("Invalid file type! Only .xlsx Excel files are allowed."), isExcel);
    },
    limits: { fileSize: 10 * 1024 * 1024 }
}).single("excel_file");

const MAX_TIMESHEET_PDF_SIZE_MB = 25;
const uploadTimesheetPdfsRaw = multer({
    storage: multer.memoryStorage(),
    fileFilter: (req, file, cb) => {
        const isPdf = file.mimetype === "application/pdf"
            || file.mimetype === "application/x-pdf"
            || file.originalname.toLowerCase().endsWith(".pdf");
        cb(isPdf ? null : new Error("Only PDF timesheets may be uploaded."), isPdf);
    },
    limits: { fileSize: MAX_TIMESHEET_PDF_SIZE_MB * 1024 * 1024, files: 10 }
}).array("timesheets", 10);

const uploadTimesheetPdfs = (req, res, next) => {
    uploadTimesheetPdfsRaw(req, res, (error) => {
        if (!error) return next();
        if (error instanceof multer.MulterError) {
            const tooLarge = error.code === "LIMIT_FILE_SIZE";
            const message = tooLarge
                ? `Each PDF must be ${MAX_TIMESHEET_PDF_SIZE_MB} MB or smaller.`
                : "Upload no more than 10 PDF timesheets at a time.";
            return res.status(tooLarge ? 413 : 400).json({ message });
        }
        return res.status(400).json({
            message: error.message || "Only PDF timesheets may be uploaded."
        });
    });
};

const uploadBulkWorkerFiles = multer({
    storage: diskStorage,
    fileFilter: (req, file, cb) => {
        const isPdf = file.mimetype === "application/pdf" || file.mimetype === "application/x-pdf" || file.originalname.toLowerCase().endsWith(".pdf");
        if (!isPdf) {
            return cb(new Error("Invalid file type! Only PDF documents are allowed."), false);
        }
        cb(null, true);
    },
    limits: { fileSize: 5 * 1024 * 1024, files: 300 }
}).any();

// 🌟 SECURITY SHIELD: PDF & EXCEL MAGIC BYTE VERIFICATION
// Prevents disguised executables / scripts from bypassing filename and mimetype checks
const verifyFileMagicBytes = (filePath, expectedPrefix) => {
    try {
        if (!fs.existsSync(filePath)) return false;
        const len = expectedPrefix.length;
        const buffer = Buffer.alloc(len);
        const fd = fs.openSync(filePath, "r");
        const bytesRead = fs.readSync(fd, buffer, 0, len, 0);
        fs.closeSync(fd);
        if (bytesRead < len) return false;
        return buffer.toString("utf-8") === expectedPrefix;
    } catch (_) {
        return false;
    }
};

const validatePdfMagicBytes = (req, res, next) => {
    const filesToCheck = [];
    if (req.file) filesToCheck.push(req.file);
    if (req.files) {
        if (Array.isArray(req.files)) {
            filesToCheck.push(...req.files);
        } else {
            Object.values(req.files).forEach(arr => {
                if (Array.isArray(arr)) filesToCheck.push(...arr);
                else if (arr) filesToCheck.push(arr);
            });
        }
    }

    for (const file of filesToCheck) {
        if (file && (file.path || file.buffer)) {
            // ISO 32000-1 specification: Every valid PDF starts strictly with '%PDF-'
            const isValidPdf = file.buffer
                ? file.buffer.subarray(0, 5).toString("utf-8") === "%PDF-"
                : verifyFileMagicBytes(file.path, "%PDF-");
            if (!isValidPdf) {
                // Delete all temporary buffers to leave zero malicious debris on disk
                filesToCheck.forEach(f => {
                    if (f && f.path && fs.existsSync(f.path)) {
                        try { fs.unlinkSync(f.path); } catch (_) {}
                    }
                });
                return res.status(400).json({
                    message: "Security Block: File signature verification failed! The uploaded document is not a legitimate PDF file."
                });
            }
        }
    }
    next();
};

const validateExcelMagicBytes = (req, res, next) => {
    if (req.file && req.file.buffer) {
        // Modern OpenXML (.xlsx) files are ZIP archives beginning with 'PK\x03\x04'
        const header = req.file.buffer.slice(0, 4);
        const isZip = header[0] === 0x50 && header[1] === 0x4B && header[2] === 0x03 && header[3] === 0x04;
        if (!isZip) {
            return res.status(400).json({
                message: "Security Block: File signature verification failed! Uploaded document is not a valid .xlsx Excel workbook."
            });
        }
    }
    next();
};

module.exports = { 
    uploadMobilizationFiles, 
    uploadTimesheetPdfs,
    uploadBulkExcel, 
    uploadBulkWorkerFiles,
    validatePdfMagicBytes,
    validateExcelMagicBytes
};
