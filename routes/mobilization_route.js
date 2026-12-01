const express = require("express");
const mongoose = require("mongoose");
const { getGfsBucket } = require("../config/db");
const { 
    createMobilizationRequest, 
    getSupplierOwnMobilizations, 
    dropMobilizationRequest, 
    resubmitMobilizationDocuments,
    getRequestDetailedContext,
    resubmitWorkerDocumentCorrection,
    downloadMobilizationTemplate,
    parseBulkExcelRows,
    submitBulkWorkers
} = require("../controllers/mobilization_controller");
const { authMiddleware } = require("../middleware/auth");
const { authorizeRoles } = require("../middleware/role_access");
const { 
    uploadMobilizationFiles, 
    uploadBulkExcel, 
    uploadBulkWorkerFiles,
    validatePdfMagicBytes,
    validateExcelMagicBytes 
} = require("../middleware/upload");
const { uploadRateLimiter } = require("../middleware/rate_limiter");

const Mobilizationroute = express.Router();

// 1. FRONTEND USER SUBCONTRACTOR VIEW ROUTES
Mobilizationroute.get("/portal", authMiddleware, authorizeRoles('SUPPLIER', 'DEVELOPER', 'HO', 'ERP_TEAM'), (req, res) => {
    res.render("supplier_portal", { role: req.user.role });
});

Mobilizationroute.get("/submissions", authMiddleware, authorizeRoles('SUPPLIER', 'DEVELOPER', 'HO', 'ERP_TEAM'), (req, res) => {
    res.render("supplier_portal", { role: req.user.role });
});

Mobilizationroute.get("/add-worker", authMiddleware, authorizeRoles('SUPPLIER', 'DEVELOPER', 'HO', 'ERP_TEAM'), (req, res) => {
    res.render("supplier_add_worker", { role: req.user.role });
});

Mobilizationroute.get("/bulk-upload", authMiddleware, authorizeRoles('SUPPLIER', 'DEVELOPER', 'HO', 'ERP_TEAM'), (req, res) => {
    res.render("supplier_bulk_upload", { role: req.user.role });
});

Mobilizationroute.get("/request-details/:id", authMiddleware, async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).render("not_available", { message: "Invalid request ID.", redirectUrl: "/user/dashboard-view" });

    const MobilizationRequest = require("../models/mobilization_request");
    const request = await MobilizationRequest.findById(req.params.id).select("sub_company_id");
    if (!request) return res.status(404).render("not_available", { message: "Mobilization request not found.", redirectUrl: "/user/dashboard-view" });

    const unrestricted = ["HO", "ERP_TEAM", "DEVELOPER"].includes(req.user.role);
    const supplierId = req.user.supplier_id || req.user.supplierId;
    if (!unrestricted && (!supplierId || !request.sub_company_id || request.sub_company_id.toString() !== supplierId.toString())) {
        return res.status(403).render("not_available", { message: "This mobilization request is outside your supplier ownership.", redirectUrl: "/mobilization/portal" });
    }

    res.render("request_details", { requestId: req.params.id, role: req.user.role, user: req.user });
});

// 2. PROTECTED DATA API TRANSACTION PIPELINE ROUTING
Mobilizationroute.get("/my-submissions", authMiddleware, getSupplierOwnMobilizations);
Mobilizationroute.put("/drop-request/:id", authMiddleware, authorizeRoles('SUPPLIER', 'HO', 'ERP_TEAM', 'DEVELOPER'), dropMobilizationRequest); // Supplier / HO / Developer 'Drop / Withdraw' Route hook
Mobilizationroute.put("/resubmit/:id", authMiddleware, resubmitMobilizationDocuments); // Dynamic document re-submission route
// 🌟 UPDATED: Added uploadMobilizationFiles directly into your POST route pipeline!
Mobilizationroute.post("/submit-worker", authMiddleware, uploadRateLimiter, uploadMobilizationFiles, validatePdfMagicBytes, createMobilizationRequest);
Mobilizationroute.get("/request-context/:id", authMiddleware, getRequestDetailedContext);
Mobilizationroute.post("/resubmit-file/:id", authMiddleware, uploadRateLimiter, uploadMobilizationFiles, validatePdfMagicBytes, resubmitWorkerDocumentCorrection);
Mobilizationroute.get("/download-template", authMiddleware, downloadMobilizationTemplate); // Route to download the mobilization template
Mobilizationroute.get("/template-excel", authMiddleware, authorizeRoles('SUPPLIER', 'DEVELOPER', 'HO', 'ERP_TEAM'), downloadMobilizationTemplate);
Mobilizationroute.post("/bulk-parse-excel", authMiddleware, authorizeRoles('SUPPLIER', 'DEVELOPER'), uploadRateLimiter, uploadBulkExcel, validateExcelMagicBytes, parseBulkExcelRows);
Mobilizationroute.post("/bulk-submit", authMiddleware, authorizeRoles('SUPPLIER', 'DEVELOPER'), uploadRateLimiter, uploadBulkWorkerFiles, validatePdfMagicBytes, submitBulkWorkers); // Route to submit bulk workers

Mobilizationroute.get("/file/:id", authMiddleware, async (req, res) => {
    try {
        const fileIdString = req.params.id;

        if (!mongoose.Types.ObjectId.isValid(fileIdString)) {
            return res.status(400).json({ message: "Invalid binary file tracking ID parameter format." });
        }

        const fileObjectId = new mongoose.Types.ObjectId(fileIdString);

        // 🌟 CRITICAL FIX: Direct native bucket instance binding matching your controller setup exactly
        const structuralBucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
            bucketName: "workforce_docs"
        });

        // Verify supplier ownership for GridFS files before opening the download stream
        const MobilizationRequest = require("../models/mobilization_request");
        const matchingRequest = await MobilizationRequest.findOne({
            $or: [
                { medical_file_url: `/mobilization/file/${fileIdString}` },
                { hse_file_url: `/mobilization/file/${fileIdString}` },
                { wqt_file_url: `/mobilization/file/${fileIdString}` }
            ]
        }).select("sub_company_id");

        if (!matchingRequest) return res.status(404).json({ message: "Requested document profile attachment not found." });

        const unrestricted = ["SITE_MEDIC", "SITE_HSE", "HO", "ERP_TEAM", "DEVELOPER", "SITE_MANAGER"].includes(req.user.role);
        const supplierId = req.user.supplier_id || req.user.supplierId;
        if (!unrestricted && (!supplierId || !matchingRequest.sub_company_id || matchingRequest.sub_company_id.toString() !== supplierId.toString())) {
            return res.status(403).json({ message: "Document access is outside your supplier ownership." });
        }

        // Open a continuous data read stream from your workforce_docs collections chunks
        const downloadStream = structuralBucket.openDownloadStream(fileObjectId);

        // Intercept pipeline stream errors (like file missing) cleanly without crashing your node app
        downloadStream.on("error", (streamError) => {
            console.error("GridFS Stream Intercept Fault:", streamError.message);
            return res.status(404).json({ message: "Requested document profile attachment not found on database disks." });
        });

        // Set response headers to display the document cleanly in a tab view instead of downloading
        res.set("Content-Type", "application/pdf");
        res.set("Content-Disposition", "inline");
        res.set("X-Frame-Options", "SAMEORIGIN");

        // Pipe your data fragments straight to your browser display viewport
        downloadStream.pipe(res);

    } catch (err) {
        console.error("Exception triggered inside download stream router route:", err.message);
        res.status(500).json({ message: "Internal server error streaming binary data chunks from MongoDB disks.", error: err.message });
    }
});


module.exports = { Mobilizationroute };
