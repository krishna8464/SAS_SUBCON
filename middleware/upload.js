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

const uploadRrBackup = multer({
    storage: multer.memoryStorage(),
    fileFilter: (req, file, cb) => {
        const isJson = file.originalname.toLowerCase().endsWith(".json");
        cb(isJson ? null : new Error("Invalid file type! Only .json RR tracker backups are allowed."), isJson);
    },
    limits: { fileSize: 50 * 1024 * 1024, files: 1 }
}).single("backup_file");

const uploadRrEvidence = multer({
    storage: multer.memoryStorage(),
    fileFilter: (req, file, cb) => {
        const isImage = /^image\/(jpeg|png|webp|gif)$/i.test(file.mimetype);
        const isVoice = /^audio\/(webm|ogg|mpeg|mp4|wav)$/i.test(file.mimetype);
        cb(isImage || isVoice ? null : new Error("Invalid evidence type. Upload an image or voice recording."), isImage || isVoice);
    },
    limits: { fileSize: 10 * 1024 * 1024, files: 1 }
}).single("evidence");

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
                    message: "This file does not appear to be a valid PDF. Please open it and save or export it as a PDF, then try again."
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
                message: "This file does not appear to be a valid Excel workbook (.xlsx). Please check the file and try again."
            });
        }
    }
    next();
};

const validateRrEvidenceMagicBytes = (req, res, next) => {
    if (!req.file || !req.file.buffer) return next();
    const header = req.file.buffer.subarray(0, 12);
    const imageValid =
        (header.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A]))) ||
        (header.subarray(0, 3).equals(Buffer.from([0xFF,0xD8,0xFF]))) ||
        (header.subarray(0, 6).toString("ascii") === "GIF87a") ||
        (header.subarray(0, 6).toString("ascii") === "GIF89a") ||
        (header.subarray(0, 4).toString("ascii") === "RIFF" && header.subarray(8,12).toString("ascii") === "WEBP");
    const textHeader = header.toString("ascii");
    const audioValid =
        textHeader.startsWith("RIFF") || textHeader.startsWith("OggS") || textHeader.startsWith("ID3") ||
        header.subarray(0, 4).toString("ascii") === "fLaC" ||
        header.subarray(0, 4).toString("hex") === "1a45dfa3" ||
        header.subarray(4, 8).toString("ascii") === "ftyp" ||
        header.subarray(0, 4).toString("ascii") === "\0\0\0";
    if (!imageValid && !audioValid) return res.status(400).json({ message: "This file does not appear to be a valid image or voice recording." });
    next();
};

module.exports = { 
    uploadMobilizationFiles, 
    uploadBulkExcel, 
    uploadRrBackup,
    uploadRrEvidence,
    uploadBulkWorkerFiles,
    validatePdfMagicBytes,
    validateExcelMagicBytes
    , validateRrEvidenceMagicBytes
};
