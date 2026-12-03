const express = require("express");
const mongoose = require("mongoose");
const { getGfsBucket } = require("../config/db");
const { 
    createMobilizationRequest, 
    getMobilizationDraft,
    saveMobilizationDraft,
    deleteMobilizationDraft,
    getSupplierOwnMobilizations, 
    dropMobilizationRequest, 
    resubmitMobilizationDocuments,
    updateMobilizationApplication,
    getRequestDetailedContext,
    resubmitWorkerDocumentCorrection,
    downloadMobilizationTemplate,
    parseBulkExcelRows,
    checkBulkCivilIds,
    submitBulkWorkers
} = require("../controllers/mobilization_controller");
const { authMiddleware } = require("../middleware/auth");
const {
    authorizeAnyPagePermission,
    authorizePagePermission,
    authorizeRoles
} = require("../middleware/role_access");
const { BUILT_IN_ROLES } = require("../config/page_permissions");
const Supplier = require("../models/supplier");
const { 
    uploadMobilizationFiles, 
    uploadBulkExcel, 
    uploadBulkWorkerFiles,
    validatePdfMagicBytes,
    validateExcelMagicBytes 
} = require("../middleware/upload");
const { uploadRateLimiter } = require("../middleware/rate_limiter");
const { hasRoutedReviewDocumentAccess } = require("../utils/review_routing");

const Mobilizationroute = express.Router();

// 1. FRONTEND USER SUBCONTRACTOR VIEW ROUTES
Mobilizationroute.get("/portal", authMiddleware, authorizeRoles('SUPPLIER', 'DEVELOPER', 'HO', 'ERP_TEAM'), (req, res) => {
    res.render("supplier_portal", { role: req.user.role });
});

Mobilizationroute.get("/submissions", authMiddleware, authorizeRoles('SUPPLIER', 'DEVELOPER', 'HO', 'ERP_TEAM'), (req, res) => {
    res.render("supplier_portal", { role: req.user.role });
});

Mobilizationroute.get("/add-worker", authMiddleware, authorizePagePermission("mobilization", "create", BUILT_IN_ROLES), async (req, res, next) => {
    try {
        const isSupplierScoped = req.user.scopeType === "supplier" || req.user.role === "SUPPLIER";
        const supplierId = req.user.supplier_id || req.user.supplierId || req.user.sub_company_id;
        const hasValidSupplierId = supplierId && mongoose.Types.ObjectId.isValid(String(supplierId));
        const [supplierOptions, contractCompany] = await Promise.all([
            isSupplierScoped
                ? Promise.resolve([])
                : Supplier.find({ status: "Active" }).select("_id supplier_name").sort({ supplier_name: 1 }).lean(),
            isSupplierScoped && hasValidSupplierId
                ? Supplier.findById(supplierId).select("_id supplier_name status").lean()
                : Promise.resolve(null)
        ]);
        res.render("supplier_add_worker", {
            role: req.user.role,
            isSupplierScoped,
            supplierOptions,
            contractCompany
        });
    } catch (error) {
        next(error);
    }
});

Mobilizationroute.get("/bulk-upload", authMiddleware, authorizeRoles('SUPPLIER', 'DEVELOPER', 'HO', 'ERP_TEAM'), (req, res) => {
    res.render("supplier_bulk_upload", { role: req.user.role });
});
Mobilizationroute.get("/draft", authMiddleware, authorizeAnyPagePermission(["mobilization"], ["view", "create"], BUILT_IN_ROLES), getMobilizationDraft);
Mobilizationroute.put("/draft", authMiddleware, authorizeAnyPagePermission(["mobilization"], ["create", "edit"], BUILT_IN_ROLES), saveMobilizationDraft);
Mobilizationroute.delete("/draft", authMiddleware, authorizeAnyPagePermission(["mobilization"], ["create", "edit"], BUILT_IN_ROLES), deleteMobilizationDraft);

Mobilizationroute.get("/request-details/:id", authMiddleware, authorizePagePermission("mobilization", "view", BUILT_IN_ROLES), async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(400).render("not_available", { message: "Invalid request ID.", redirectUrl: "/user/dashboard-view" });

    const MobilizationRequest = require("../models/mobilization_request");
    const request = await MobilizationRequest.findById(req.params.id).select("sub_company_id target_site_id");
    if (!request) return res.status(404).render("not_available", { message: "Mobilization request not found.", redirectUrl: "/user/dashboard-view" });

    const unrestricted = req.user.scopeType === "global";
    const supplierId = req.user.supplier_id || req.user.supplierId;
    const siteId = req.user.site_id || req.user.siteId;
    const supplierMatch = req.user.scopeType === "supplier" && supplierId
        && request.sub_company_id && request.sub_company_id.toString() === supplierId.toString();
    const siteMatch = req.user.scopeType === "site" && siteId
        && request.target_site_id && request.target_site_id.toString() === siteId.toString();
    if (!unrestricted && !supplierMatch && !siteMatch) {
        return res.status(403).render("not_available", { message: "This mobilization request is outside your assigned scope.", redirectUrl: "/mobilization/portal" });
    }

    const canEditApplication = ["global", "supplier", "site"].includes(req.user.scopeType)
        && req.user.pagePermissions
        && Array.isArray(req.user.pagePermissions.mobilization)
        && req.user.pagePermissions.mobilization.includes("edit");
    const canManageCivilIdConflicts = req.user.scopeType === "global"
        && req.user.pagePermissions
        && Array.isArray(req.user.pagePermissions["site-roster"])
        && req.user.pagePermissions["site-roster"].includes("view");
    const canOverrideCivilIdConflicts = req.user.scopeType === "global"
        && ["HO", "ERP_TEAM", "DEVELOPER"].includes(req.user.role)
        && req.user.pagePermissions
        && Array.isArray(req.user.pagePermissions["head-office-queue"])
        && req.user.pagePermissions["head-office-queue"].includes("edit");
    const editableSiteScopeId = req.user.scopeType === "site"
        ? String(req.user.site_id || req.user.siteId || "")
        : "";
    res.render("request_details", {
        requestId: req.params.id,
        role: req.user.role,
        user: req.user,
        canEditApplication,
        canManageCivilIdConflicts,
        canOverrideCivilIdConflicts,
        editableSiteScopeId
    });
});

// 2. PROTECTED DATA API TRANSACTION PIPELINE ROUTING
Mobilizationroute.get("/my-submissions", authMiddleware, authorizePagePermission("mobilization", "view", BUILT_IN_ROLES), getSupplierOwnMobilizations);
Mobilizationroute.put("/drop-request/:id", authMiddleware, authorizeRoles('SUPPLIER', 'HO', 'ERP_TEAM', 'DEVELOPER'), dropMobilizationRequest); // Supplier / HO / Developer 'Drop / Withdraw' Route hook
Mobilizationroute.put("/resubmit/:id", authMiddleware, authorizePagePermission("mobilization", "edit", BUILT_IN_ROLES), resubmitMobilizationDocuments); // Dynamic document re-submission route
Mobilizationroute.put("/update-application/:id", authMiddleware, authorizePagePermission("mobilization", "edit", BUILT_IN_ROLES), updateMobilizationApplication);
// 🌟 UPDATED: Added uploadMobilizationFiles directly into your POST route pipeline!
Mobilizationroute.post("/submit-worker", authMiddleware, authorizePagePermission("mobilization", "create", BUILT_IN_ROLES), uploadRateLimiter, uploadMobilizationFiles, validatePdfMagicBytes, createMobilizationRequest);
Mobilizationroute.get("/request-context/:id", authMiddleware, authorizePagePermission("mobilization", "view", BUILT_IN_ROLES), getRequestDetailedContext);
Mobilizationroute.post("/resubmit-file/:id", authMiddleware, authorizePagePermission("mobilization", "edit", BUILT_IN_ROLES), uploadRateLimiter, uploadMobilizationFiles, validatePdfMagicBytes, resubmitWorkerDocumentCorrection);
Mobilizationroute.get("/download-template", authMiddleware, authorizePagePermission("mobilization", "view", BUILT_IN_ROLES), downloadMobilizationTemplate); // Route to download the mobilization template
Mobilizationroute.get("/template-excel", authMiddleware, authorizeRoles('SUPPLIER', 'DEVELOPER', 'HO', 'ERP_TEAM'), downloadMobilizationTemplate);
Mobilizationroute.post("/bulk-check-civil-ids", authMiddleware, authorizeRoles('SUPPLIER', 'DEVELOPER'), uploadRateLimiter, checkBulkCivilIds);
Mobilizationroute.post("/bulk-parse-excel", authMiddleware, authorizeRoles('SUPPLIER', 'DEVELOPER'), uploadRateLimiter, uploadBulkExcel, validateExcelMagicBytes, parseBulkExcelRows);
Mobilizationroute.post("/bulk-submit", authMiddleware, authorizeRoles('SUPPLIER', 'DEVELOPER'), uploadRateLimiter, uploadBulkWorkerFiles, validatePdfMagicBytes, submitBulkWorkers); // Route to submit bulk workers

Mobilizationroute.get("/file/:id", authMiddleware, authorizeAnyPagePermission(
    ["mobilization", "medical-review", "hse-review", "head-office-queue"],
    "view",
    BUILT_IN_ROLES
), async (req, res) => {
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

        // Verify request ownership or routed review assignment before opening the download stream
        const MobilizationRequest = require("../models/mobilization_request");
        const matchingRequest = await MobilizationRequest.findOne({
            $or: [
                { medical_file_url: `/mobilization/file/${fileIdString}` },
                { hse_file_url: `/mobilization/file/${fileIdString}` },
                { wqt_file_url: `/mobilization/file/${fileIdString}` },
                { "document_history.file_url": `/mobilization/file/${fileIdString}` }
            ]
        }).select("sub_company_id target_site_id");

        if (!matchingRequest) return res.status(404).json({ message: "Requested document profile attachment not found." });

        const unrestricted = req.user.scopeType === "global";
        const supplierId = req.user.supplier_id || req.user.supplierId;
        const siteId = req.user.site_id || req.user.siteId;
        const supplierMatch = req.user.scopeType === "supplier" && supplierId
            && matchingRequest.sub_company_id && matchingRequest.sub_company_id.toString() === supplierId.toString();
        const siteMatch = req.user.scopeType === "site" && siteId
            && matchingRequest.target_site_id && matchingRequest.target_site_id.toString() === siteId.toString();
        const routedReviewMatch = req.user.scopeType === "site" &&
            await hasRoutedReviewDocumentAccess(
                req.user.pagePermissions,
                siteId,
                matchingRequest.target_site_id
            );
        if (!unrestricted && !supplierMatch && !siteMatch && !routedReviewMatch) {
            return res.status(403).json({ message: "Document access is outside your assigned supplier, site, or review scope." });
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
