const multer = require("multer");

function isExcelUpload(req) {
    return req.path === "/bulk-parse-excel"
        || (req.originalUrl || "").split("?")[0].endsWith("/bulk-parse-excel")
        || (req.originalUrl || "").split("?")[0] === "/rr-tracker/import";
}

function uploadErrorDetails(error, req) {
    if (error.type === "entity.too.large") {
        return {
            status: 413,
            message: "The submitted information is too large to process. Please reduce it and try again.",
            expected: true
        };
    }

    const isMultipart = Boolean(req.is("multipart/form-data"));
    if (!(error instanceof multer.MulterError) && !isMultipart) return null;

    const excelUpload = isExcelUpload(req);
    const rrBackup = (req.originalUrl || "").split("?")[0] === "/rr-tracker/restore";
    if (error instanceof multer.MulterError) {
        if (error.code === "LIMIT_FILE_SIZE") {
            return {
                status: 413,
                message: rrBackup
                    ? "The RR backup is larger than 50 MB. Use your MongoDB backup to restore this data."
                    : excelUpload
                    ? "The spreadsheet is larger than 10 MB. Please choose a smaller .xlsx file and try again."
                    : "This PDF is larger than 5 MB. Please choose a smaller file and try again.",
                expected: true
            };
        }

        if (error.code === "LIMIT_UNEXPECTED_FILE") {
            return {
                status: 400,
                message: "Each document field accepts one PDF. Remove any extra files and try again.",
                expected: true
            };
        }

        if (error.code === "LIMIT_FILE_COUNT") {
            return {
                status: 400,
                message: req.path === "/bulk-submit"
                    ? "This batch contains too many files. Submit fewer workers at a time."
                    : "Too many files were selected. Remove some files and try again.",
                expected: true
            };
        }

        return {
            status: 400,
            message: "The upload could not be accepted. Check the selected file and try again.",
            expected: true
        };
    }

    if (/invalid file type/i.test(error.message || "")) {
        return {
            status: 400,
            message: rrBackup
                ? "Please choose an RR tracker backup (.json)."
                : excelUpload
                ? "Please choose an Excel workbook (.xlsx)."
                : "Please choose a PDF file for each document.",
            expected: true
        };
    }

    return {
        status: 500,
        message: "We couldn't process this upload. Please try again. If it keeps happening, contact your administrator.",
        expected: false
    };
}

function errorHandler(error, req, res, next) {
    const friendlyError = uploadErrorDetails(error, req);
    if (friendlyError) {
        if (friendlyError.expected) {
            const isUpload = error instanceof multer.MulterError || Boolean(req.is("multipart/form-data"));
            console.warn(`[${isUpload ? "Upload rejected" : "Request rejected"}] ${friendlyError.message}`);
        } else {
            console.error("[Upload processing failed]", error);
        }
        return res.status(friendlyError.status).json({ message: friendlyError.message });
    }

    console.error(error);
    const acceptHeader = req.get("accept") || "";
    const explicitlyRequestsHtml = req.method === "GET" && /text\/html/i.test(acceptHeader);
    if (explicitlyRequestsHtml) {
        return res.status(500).render("not_available", {
            message: "This page is unavailable right now. Please try again shortly.",
            redirectUrl: "/user/login-page"
        });
    }

    return res.status(500).json({
        message: "We couldn't complete that request. Please try again. If it keeps happening, contact your administrator."
    });
}

module.exports = {
    errorHandler
};
