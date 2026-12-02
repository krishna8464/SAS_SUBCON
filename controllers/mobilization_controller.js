const { purgeWorkforceBinaryFiles } = require("../utils/document_purger"); // 🌟 CRITICAL FIX: Links your background cleanup function!
const MobilizationRequest = require("../models/mobilization_request");
const Designation = require("../models/designation");
const Blacklist = require("../models/blacklist");
const mongoose = require("mongoose");
const fs = require("fs");
const path = require("path");
const XLSX = require("xlsx");
const Site = require("../models/sites");


const BULK_COLUMNS = [
    "civil_id", "employee_name", "nationality", "dob", "mobile_number", "civil_expiry",
    "designation_title", "site_code", "accommodation_type", "sponsor_company", "urgency", "remarks"
];

const normalizeDate = (value) => {
    if (value instanceof Date) return value;
    if (typeof value === "number") {
        const parsed = XLSX.SSF.parse_date_code(value);
        if (parsed) return new Date(parsed.y, parsed.m - 1, parsed.d);
    }
    if (typeof value === "string") {
        const str = value.trim();
        const match = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
        if (match) {
            const day = parseInt(match[1], 10);
            const month = parseInt(match[2], 10) - 1;
            const year = parseInt(match[3], 10);
            const dt = new Date(year, month, day);
            if (!Number.isNaN(dt.getTime())) return dt;
        }
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
};

function getScopedMobilizationQuery(user, requestId) {
    if (user.scopeType === "global") return { _id: requestId };
    if (user.scopeType === "site" && user.site_id) {
        return { _id: requestId, target_site_id: user.site_id };
    }
    const supplierId = user.supplier_id || user.supplierId || user.sub_company_id;
    if (user.scopeType === "supplier" && supplierId) {
        return { _id: requestId, sub_company_id: supplierId };
    }
    return { _id: null };
}

function canAccessMobilizationRequest(user, request) {
    if (user.scopeType === "global") return true;
    const requestSiteId = request.target_site_id && (request.target_site_id._id || request.target_site_id);
    const requestSupplierId = request.sub_company_id && (request.sub_company_id._id || request.sub_company_id);
    if (user.scopeType === "site" && user.site_id) {
        return String(requestSiteId) === String(user.site_id);
    }
    const supplierId = user.supplier_id || user.supplierId || user.sub_company_id;
    return user.scopeType === "supplier" && Boolean(supplierId)
        && String(requestSupplierId) === String(supplierId);
}

const createMobilizationRequest = async (req, res) => {
    const temporaryFilesToCleanup = [];

    try {
        const { 
            civil_id, employee_name, nationality, dob, mobile_number, 
            designation_id, civil_expire, accommodation_type, target_site_id, 
            sponsor_company, urgency, remarks 
        } = req.body;

        const supplierId =
            req.user.supplier_id || 
            req.user.supplierId || 
            req.user.sub_company_id;
        const sub_company_id = supplierId || (
            req.user.isCustomRole ? req.body.sub_company_id : req.user.id || req.user.userid
        );

        if (!sub_company_id) {
            return res.status(400).json({ message: "Select a supplier for this mobilization request." });
        }
        if (req.user.isCustomRole && req.user.scopeType !== "supplier" && !req.body.sub_company_id) {
            return res.status(403).json({ message: "This role must be supplier-scoped or select a supplier to submit workers." });
        }

        if (!civil_id || !employee_name || !nationality || !dob || !mobile_number || !designation_id || !civil_expire || !accommodation_type || !target_site_id || !sponsor_company) {
            return res.status(400).json({ message: "All required fields are mandatory." });
        }
        if (req.user.isCustomRole && req.user.scopeType === "site"
            && String(target_site_id) !== String(req.user.site_id)) {
            return res.status(403).json({ message: "The selected site is outside your assigned scope." });
        }
        if (!mongoose.Types.ObjectId.isValid(String(sub_company_id))) {
            return res.status(400).json({ message: "Choose a valid supplier." });
        }

        // 🌟 SAFETY GUARD A: Ensure req.files handles are populated by Multer fields middleware
        if (!req.files || !req.files.medical_file || !req.files.hse_file) {
            return res.status(400).json({ message: "Upload Blocked! You must attach physical Medical and HSE PDF documents." });
        }

        // Initialize the native official GridFS Bucket instance seamlessly
        const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
            bucketName: "workforce_docs"
        });

        // HELPER SUB-ENGINE: Extracts file path from first element of array before streaming data chunks
        const streamFileToGridFS = (fileArrayWrapper) => {
            return new Promise((resolve, reject) => {
                // 🌟 CRITICAL RE-ALIGNMENT: Extract the 1st individual file object from Multer's fields array!
                const fileObject = Array.isArray(fileArrayWrapper) ? fileArrayWrapper[0] : fileArrayWrapper;
                
                if (!fileObject || !fileObject.path) {
                    return reject(new Error("File structural extraction mismatch! Binary upload target is undefined."));
                }

                temporaryFilesToCleanup.push(fileObject.path);
                
                const uploadStream = bucket.openUploadStream(`${Date.now()}-${fileObject.filename}`, {
                    contentType: fileObject.mimetype
                });

                fs.createReadStream(fileObject.path)
                    .pipe(uploadStream)
                    .on("error", (err) => reject(err))
                    .on("finish", () => resolve(`/mobilization/file/${uploadStream.id}`));
            });
        };

        // 🌟 FIXED STREAM DISPATCH: Send the fields arrays directly to the revised destructuring handler
        const medical_file_url = await streamFileToGridFS(req.files.medical_file);
        const hse_file_url = await streamFileToGridFS(req.files.hse_file);

        // Fetch selected trade classification data to evaluate welder requirements
        const tradeProfile = await Designation.findById(designation_id);
        const isWelderTrade = tradeProfile && tradeProfile.title.toLowerCase().includes("welder");
        
        let assignedWqtComment = "Not Required for this Trade";
        let assignedWqtStatus = "Not Required";
        let verifiedWqtUrl = "";

        if (isWelderTrade) {
            if (!req.files.wqt_file) {
                throw new Error("Compliance Verification Blocked! Welder trade designations require a valid physical WQT card PDF upload.");
            }
            verifiedWqtUrl = await streamFileToGridFS(req.files.wqt_file);
            assignedWqtComment = "Pending Welder Review Team Evaluation";
            assignedWqtStatus = "Pending";
        }

        const cleanCivilId = civil_id.trim();
        const isBlacklisted = await Blacklist.findOne({ civil_id: cleanCivilId });
        if (isBlacklisted) {
            return res.status(403).json({ message: `Deployment Blocked! Employee is blacklisted.` });
        }

        const activeQueueCheck = await MobilizationRequest.findOne({ 
            civil_id: cleanCivilId, 
            status: { $in: ["Under Review", "Resubmit Required"] } 
        });
        
        if (activeQueueCheck) {
            return res.status(400).json({ message: "Duplicate registration! An active package for this worker already exists in queue." });
        }

        const initialLogEntry = {
            action: "Submitted",
            by_user: req.user.userid || req.user.id || "Supplier Portal",
            timestamp: new Date().toISOString(),
            notes: `Initial package cataloged with physical documents.`
        };

        const newRequest = new MobilizationRequest({
            civil_id: cleanCivilId,
            employee_name: employee_name.trim(),
            nationality: nationality.trim(),
            dob: new Date(dob),
            mobile_number: mobile_number.trim(),
            designation_id: new mongoose.Types.ObjectId(designation_id),
            target_site_id: new mongoose.Types.ObjectId(target_site_id),
            sub_company_id: new mongoose.Types.ObjectId(sub_company_id), 
            civil_expire: new Date(civil_expire),
            accommodation_type,
            sponsor_company: sponsor_company.trim(),
            remarks: (remarks || '').trim(),
            medical_file_url, 
            hse_file_url,     
            wqt_file_url: verifiedWqtUrl, 
            wqt_comment: assignedWqtComment,
            medical_status: "Pending",
            hse_status: "Pending",
            wqt_status: assignedWqtStatus,
            status: "Under Review", 
            urgency: urgency || "Normal", 
            submission_history: [initialLogEntry]
        });

        await newRequest.save();

        temporaryFilesToCleanup.forEach(filePath => {
            if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        });

        res.status(201).json({ message: "Workforce mobilization request registered successfully!", request: newRequest });

    } catch (error) {
        temporaryFilesToCleanup.forEach(filePath => {
            if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        });
        console.error("CRITICAL PACKET DISPATCH FAILURE LOG:", error);
        res.status(500).json({ message: "Error compiling mobilization record", error: error.message });
    }
};

// 2. FETCH HISTORICAL MOBILIZATION LOGS FOR THE SPECIFIC LOGGED SUPPLIER ONLY
const getSupplierOwnMobilizations = async (req, res) => {
    try {
        if (req.user.scopeType === "global") {
            const history = await MobilizationRequest.find({})
                .populate("designation_id", "title risk_level")
                .populate("target_site_id", "site_name location")
                .populate("sub_company_id", "supplier_name registration_number contact_email")
                .sort({ createdAt: -1 });

            return res.status(200).json({ count: history.length, requests: history, scope: "global" });
        }

        const companyId =
            req.user.supplier_id || 
            req.user.supplierId || 
            req.user.sub_company_id;

        if (req.user.scopeType === "site") {
            const siteId = req.user.site_id || req.user.siteId;
            if (!siteId) return res.status(403).json({ message: "Assigned site context is missing." });
            const history = await MobilizationRequest.find({ target_site_id: siteId })
                .populate("designation_id", "title risk_level")
                .populate("target_site_id", "site_name location")
                .populate("sub_company_id", "supplier_name registration_number contact_email")
                .sort({ createdAt: -1 });
            return res.status(200).json({ count: history.length, requests: history, scope: "site" });
        }

        if (!companyId) {
            return res.status(400).json({ 
                message: "Access Denied! Subcontractor supplier context identification key missing from your authorization session payload parameters." 
            });
        }

        const history = await MobilizationRequest.find({ sub_company_id: companyId })
            .populate("designation_id", "title risk_level")
            .populate("target_site_id", "site_name location")
            .populate("sub_company_id", "supplier_name registration_number contact_email")
            .sort({ createdAt: -1 });

        res.status(200).json({ count: history.length, requests: history, scope: "supplier" });
    } catch (error) {
        res.status(500).json({ message: "Error syncing workforce mobilization logs", error: error.message });
    }
};

// 3. WORKFORCE APPLICATION WITHDRAW / CANCEL FUNCTIONALITY (Supplier own packets, or HO / ERP_TEAM / DEVELOPER any packet)
const dropMobilizationRequest = async (req, res) => {
    try {
        const currentId = req.params.id;
        if (!mongoose.Types.ObjectId.isValid(currentId)) {
            return res.status(400).json({ message: "Invalid mobilization request ID format." });
        }

        const isAdminOperator = req.user.scopeType === "global";
        const supplierId = req.user.supplier_id || req.user.supplierId;

        const siteId = req.user.site_id || req.user.siteId;
        if (!isAdminOperator && req.user.scopeType === "supplier" && !supplierId) {
            return res.status(403).json({ message: "Access denied! Missing supplier context for withdrawal." });
        }
        if (!isAdminOperator && req.user.scopeType === "site" && !siteId) {
            return res.status(403).json({ message: "Access denied! Missing site context for withdrawal." });
        }

        const query = isAdminOperator
            ? { _id: currentId }
            : req.user.scopeType === "site"
                ? { _id: currentId, target_site_id: siteId }
                : { _id: currentId, sub_company_id: new mongoose.Types.ObjectId(String(supplierId)) };

        const request = await MobilizationRequest.findOne(query);

        if (!request) {
            return res.status(404).json({ message: "Mobilization application profile tracking packet not found or access unauthorized." });
        }

        const normalizedStatus = (request.status || "").toLowerCase().trim();
        if (["rejected", "cancelled"].includes(normalizedStatus)) {
            return res.status(400).json({
                message: `Withdraw action skipped: this application is already ${request.status}.`
            });
        }

        // Suppliers cannot withdraw after final check-in approval; HO / ERP_TEAM / DEVELOPER can withdraw at any active stage
        if (!isAdminOperator && normalizedStatus === "approved") {
            return res.status(400).json({
                message: "Drop action rejected! This worker is already Approved/mobilized. Please contact Head Office or Site Manager to dehire."
            });
        }

        const withdrawComment = String((req.body && (req.body.comment || req.body.reason)) || "").trim();

        // 🌟 CRITICAL FIX: Bulletproof file string verification to handle any null/undefined fields safely!
        const filesToPurge = [];
        
        if (request.medical_file_url && typeof request.medical_file_url === 'string' && request.medical_file_url.includes("/")) {
            filesToPurge.push(request.medical_file_url);
        }
        if (request.hse_file_url && typeof request.hse_file_url === 'string' && request.hse_file_url.includes("/")) {
            filesToPurge.push(request.hse_file_url);
        }
        if (request.wqt_file_url && typeof request.wqt_file_url === 'string' && request.wqt_file_url.includes("/")) {
            filesToPurge.push(request.wqt_file_url);
        }

        request.status = "Cancelled";
        if (withdrawComment) {
            request.withdrawal_comment = withdrawComment;
            request.rejection_remarks = withdrawComment;
        }

        const actorLabel = req.user.name
            ? `${req.user.name} (${req.user.role})`
            : (req.user.email || req.user.role || "System User");

        request.submission_history.push({
            action: "Cancelled",
            by_user: req.user.id || actorLabel,
            timestamp: new Date().toISOString(),
            notes: withdrawComment
                ? `Withdrawn by ${actorLabel}. Comment: ${withdrawComment}`
                : `Application withdrawn cleanly by ${actorLabel}.`
        });

        await request.save();

        // If a SubcontractorEmployee record had already been provisioned (e.g., Pending Site Admin), mark it Inactive
        const SubcontractorEmployee = require("../models/subcontractor_employee");
        await SubcontractorEmployee.updateMany(
            { mobilization_request_id: request._id, employment_status: { $ne: "Inactive" } },
            {
                $set: { employment_status: "Inactive" },
                $push: {
                    history: {
                        event_type: "Withdrawn",
                        from_state: request.status,
                        to_state: "Inactive",
                        authorized_by: req.user.id || actorLabel,
                        date: new Date().toISOString(),
                        notes: withdrawComment || `Mobilization packet withdrawn by ${actorLabel}.`
                    }
                }
            }
        );

        // AUTOMATED CASCADE ACTION: Wipes files safely with zero unhandled crash variables
        await purgeWorkforceBinaryFiles(filesToPurge);

        try {
            const { broadcastGateEvent } = require("../utils/socket_service");
            broadcastGateEvent("gate:updated", {
                requestId: request._id,
                employee_name: request.employee_name,
                gate: req.user.role,
                status: "Cancelled",
                comment: withdrawComment,
                sub_company_id: request.sub_company_id,
                target_site_id: request.target_site_id,
                globalStatus: "Cancelled"
            });
        } catch (_) {}

        res.status(200).json({ message: "Application package successfully withdrawn and cancelled.", request });

    } catch (error) {
        console.error("Drop/Withdraw Error:", error);
        res.status(500).json({
            message: `Error withdrawing application: ${error.message}`
        });
    }
};
// 4. UNIFIED COMPLIANCE RE-SUBMISSION ENGINE (Handles Both, Medic only, HSE only, or WQT changes dynamically)
const resubmitMobilizationDocuments = async (req, res) => {
    try {
        const { medical_file_url, hse_file_url, wqt_file_url } = req.body;
        const currentId = req.params.id;

        const request = await MobilizationRequest.findOne(getScopedMobilizationQuery(req, currentId));
        if (!request) return res.status(404).json({ message: "Mobilization worker file parameters not found or access unauthorized." });

        const updateFields = { status: "Under Review" }; // Re-inject document straight back into initial site reviewers queue
        let notesText = "Amended compliance documentation package uploaded by subcontractor: ";

        // SCENARIO WORKFLOW PATH A: Re-submit corrections for BOTH Medic and HSE issues
        if (request.status === "Resubmit for Both") {
            if (!medical_file_url || !hse_file_url) {
                return res.status(400).json({ message: "Both updated Medical certificate and HSE compliance document files are required to complete re-submission." });
            }
            updateFields.medical_file_url = medical_file_url;
            updateFields.medical_comment = "Amended File Uploaded - Pending Re-evaluation";
            updateFields.hse_file_url = hse_file_url;
            updateFields.hse_comment = "Amended File Uploaded - Pending Re-evaluation";
            notesText += "[Both Medical & HSE Files Re-uploaded]";
        }
        // SCENARIO WORKFLOW PATH B: Re-submit corrections for Medical certificates issues only
        else if (request.status === "Resubmit for Medic") {
            if (!medical_file_url) return res.status(400).json({ message: "Updated Medical certificate file attachment is mandatory to execute re-submission parameters." });
            updateFields.medical_file_url = medical_file_url;
            updateFields.medical_comment = "Amended File Uploaded - Pending Re-evaluation";
            notesText += "[Medical Certificate File Re-uploaded]";
        }
        // SCENARIO WORKFLOW PATH C: Re-submit corrections for Safety HSE certificates issues only
        else if (request.status === "Resubmit for HSE") {
            if (!hse_file_url) return res.status(400).json({ message: "Updated HSE safety compliance file attachment is mandatory to execute re-submission parameters." });
            updateFields.hse_file_url = hse_file_url;
            updateFields.hse_comment = "Amended File Uploaded - Pending Re-evaluation";
            notesText += "[HSE Safety Document File Re-uploaded]";
        }
        // SCENARIO WORKFLOW PATH D: Re-submit corrections for Welder specialized WQT card issues only
        else if (request.status === "Resubmit for WQT") {
            if (!wqt_file_url) return res.status(400).json({ message: "Updated Welder Qualification Test (WQT) card file attachment is mandatory to execute welder re-submission parameters." });
            updateFields.wqt_file_url = wqt_file_url;
            updateFields.wqt_comment = "Amended WQT Card Uploaded - Pending Re-evaluation";
            notesText += "[Welder WQT Certification Card Re-uploaded]";
        }

        const updatedHistory = [...request.submission_history, {
            action: "Resubmitted",
            by_user: req.user.id || "Supplier Portal",
            timestamp: new Date().toISOString(),
            notes: notesText
        }];
        updateFields.submission_history = updatedHistory;

        const updatedRequest = await MobilizationRequest.findByIdAndUpdate(
            currentId,
            { $set: updateFields },
            { new: true }
        );

        res.status(200).json({ message: "Application package successfully returned to evaluation review queue tracks!", request: updatedRequest });
    } catch (error) {
        res.status(500).json({ message: "Error processing document amendment re-submission loop actions", error: error.message });
    }
};

const getRequestDetailedContext = async (req, res) => {
    try {
        const targetId = req.params.id;

        if (!mongoose.Types.ObjectId.isValid(targetId)) {
            return res.status(400).json({ message: "Invalid request tracking reference key format." });
        }

        const requestDoc = await MobilizationRequest.findById(targetId)
            .populate("designation_id", "title risk_level description")
            .populate("target_site_id", "site_name location site_code manager_name contact_number")
            .populate("sub_company_id", "supplier_name registration_number contact_person cell_number");

        if (!requestDoc) {
            return res.status(404).json({ message: "Requested worker deployment profile pack not found." });
        }
        if (!canAccessMobilizationRequest(req.user, requestDoc)) {
            return res.status(403).json({ message: "This mobilization request is outside your assigned scope." });
        }
            
        // 🌟 ARCHITECTURAL UPGRADE: If by_user matches an ID string format, 
        // manually query the User collection right here to fetch their real profile name string cleanly!
        if (requestDoc && requestDoc.submission_history) {
            const User = require("../models/user"); // Local model context binding
            
            for (let log of requestDoc.submission_history) {
                // If by_user is a valid 24-character hex ObjectId layout handle string
                if (log.by_user && mongoose.Types.ObjectId.isValid(log.by_user.toString())) {
                    const userProfileRow = await User.findById(log.by_user).select("name role");
                    if (userProfileRow) {
                        // Hydrate the string parameter into a rich metadata object template array structure
                        log.by_user = {
                            name: userProfileRow.name,
                            role: userProfileRow.role
                        };
                    }
                }
            }
        }

        const SubcontractorEmployee = require("../models/subcontractor_employee");
        let activeConflict = null;
        if (requestDoc.civil_id) {
            const targetSiteId = requestDoc.target_site_id ? requestDoc.target_site_id._id : null;
            const conflictQuery = {
                civil_id: requestDoc.civil_id.trim(),
                employment_status: "Active"
            };
            if (targetSiteId) {
                conflictQuery.current_site_id = { $ne: targetSiteId };
            }
            activeConflict = await SubcontractorEmployee.findOne(conflictQuery)
                .populate("current_site_id", "site_name site_code location")
                .populate("supplier_id", "supplier_name");
        }

        res.status(200).json({ 
            request: requestDoc,
            active_conflict: activeConflict 
        });
    } catch (error) {
        res.status(500).json({ message: "Error compiling expanded record parameters", error: error.message });
    }
};

// 🌟 BACKEND CONTROLLER: OVERWRITES THE STALE FILE CHUNKS AND RESETS TARGET GATE PRIVILEGES TO PENDING
const resubmitWorkerDocumentCorrection = async (req, res) => {
    try {
        const targetId = req.params.id;
        const { targetField } = req.body; // Tells us whether it's 'medical_file', 'hse_file', or 'wqt_file'

        const targetRequest = await MobilizationRequest.findById(targetId);
        if (!targetRequest) return res.status(404).json({ message: "Record index target not found." });
        if (!canAccessMobilizationRequest(req.user, targetRequest)) {
            return res.status(403).json({ message: "This mobilization request is outside your assigned scope." });
        }

        // Handle file mapping from Multer fields parsing middleware layout layers
        let uploadedFileObject = null;
        if (req.files && req.files.correction_file) uploadedFileObject = req.files.correction_file[0];
        else if (req.files && req.files.medical_file) uploadedFileObject = req.files.medical_file[0];
        else if (req.files && req.files.hse_file) uploadedFileObject = req.files.hse_file[0];
        else if (req.files && req.files.wqt_file) uploadedFileObject = req.files.wqt_file[0];

        if (!uploadedFileObject) return res.status(400).json({ message: "Resubmission blocked! No valid physical PDF attachment received." });

        const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "workforce_docs" });

        const uploadStream = bucket.openUploadStream(`${Date.now()}-CORRECTION-${uploadedFileObject.filename}`, {
            contentType: uploadedFileObject.mimetype
        });

        fs.createReadStream(uploadedFileObject.path)
            .pipe(uploadStream)
            .on("finish", async () => {
                const freshHostedUrl = `/mobilization/file/${uploadStream.id}`;

                // Clean up temporary disk buffers artifact
                if (fs.existsSync(uploadedFileObject.path)) fs.unlinkSync(uploadedFileObject.path);

                // 🌟 UPGRADE SYNC: Update file URL paths strings and flip respective statuses back to Pending!
                if (targetField === 'medical_file') {
                    targetRequest.medical_file_url = freshHostedUrl;
                    targetRequest.medical_status = "Pending";
                    targetRequest.medical_comment = "Fresh correction document uploaded by contractor.";
                } else if (targetField === 'hse_file') {
                    targetRequest.hse_file_url = freshHostedUrl;
                    targetRequest.hse_status = "Pending";
                    targetRequest.hse_comment = "Fresh correction document uploaded by contractor.";
                } else if (targetField === 'wqt_file') {
                    targetRequest.wqt_file_url = freshHostedUrl;
                    targetRequest.wqt_status = "Pending";
                    targetRequest.wqt_comment = "Fresh correction document uploaded by contractor.";
                }

                targetRequest.status = "Under Review"; // Return back into evaluation queues lines
                targetRequest.submission_history.push({
                    action: "Resubmitted",
                    by_user: req.user.id || "Supplier Portal",
                    timestamp: new Date().toISOString(),
                    notes: `Resubmitted fresh correction document file for gate path channel: ${targetField.toUpperCase()}`
                });

                await targetRequest.save();
                return res.status(200).json({ message: "Success!", request: targetRequest });
            });

    } catch (error) {
        res.status(500).json({ message: "Error running correction transmittals", error: error.message });
    }
};

const parseBulkExcelRows = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ message: "An .xlsx Excel file is required." });

        const workbook = XLSX.read(req.file.buffer, { type: "buffer", cellDates: true });
        const sheetName = workbook.SheetNames[0];
        if (!sheetName) return res.status(400).json({ message: "The Excel workbook contains no worksheet." });

        const rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: "", raw: true });
        if (!rows.length) return res.status(400).json({ message: "The Excel worksheet contains no worker rows." });

        const supplierId = req.user.supplier_id || req.user.supplierId;
        const isSupplierScoped = req.user.scopeType === "supplier";
        const canBulkUpload = ["SUPPLIER", "DEVELOPER"].includes(req.user.role)
            || (req.user.isCustomRole && ["supplier", "global"].includes(req.user.scopeType));
        const invalidSupplier = !canBulkUpload || (isSupplierScoped && !supplierId);
        if (invalidSupplier) return res.status(403).json({ message: "Only suppliers or developers may load bulk workers." });

        // Preload active Sites and Designations for smart fuzzy matching
        const allSites = await Site.find({ status: "Active" }).select("_id site_code site_name location").sort({ site_name: 1 });
        const allDesignations = await Designation.find({ status: { $ne: "Inactive" } }).select("_id title risk_level").sort({ title: 1 });

        const result = [];
        for (let index = 0; index < rows.length; index++) {
            const row = rows[index];
            const issues = [];

            const getVal = (col) => {
                if (row[col] !== undefined && String(row[col]).trim() !== "") return String(row[col]).trim();
                if (col === "civil_expiry" && row.civil_expire) return String(row.civil_expire).trim();
                if (col === "civil_expiry" && row.civil_expiry_date) return String(row.civil_expiry_date).trim();
                if (col === "civil_expiry" && row.civil_expire_date) return String(row.civil_expire_date).trim();
                if (col === "designation_title" && row.designation) return String(row.designation).trim();
                if (col === "site_code" && row.site) return String(row.site).trim();
                if (col === "accommodation_type" && row.accommodation) return String(row.accommodation).trim();
                return "";
            };

            const civilId = getVal("civil_id");

            for (const column of BULK_COLUMNS) {
                if (!getVal(column) && column !== "remarks") {
                    issues.push(`Missing ${column}`);
                }
            }

            const civilExpireRaw = getVal("civil_expiry");
            const civilExpire = normalizeDate(civilExpireRaw);
            if (civilExpire && civilExpire <= new Date()) issues.push("Civil ID expiry date is in the past");
            if (!civilExpire) issues.push("Invalid civil_expiry date");

            // Smart Designation Matching (Supplier doesn't need to know exact ID or formatting)
            const rawDesig = (getVal("designation_title") || getVal("designation") || "").trim();
            let matchedDesignation = null;
            if (rawDesig) {
                const desigUpper = rawDesig.toUpperCase();
                // 1. Exact match
                matchedDesignation = allDesignations.find(d => d.title && d.title.trim().toUpperCase() === desigUpper);
                // 2. Substring in database title
                if (!matchedDesignation) {
                    matchedDesignation = allDesignations.find(d => d.title && d.title.toUpperCase().includes(desigUpper));
                }
                // 3. Substring in raw user input
                if (!matchedDesignation) {
                    matchedDesignation = allDesignations.find(d => desigUpper.includes(d.title.toUpperCase()));
                }
            }

            if (!matchedDesignation) {
                issues.push(rawDesig ? `Unmatched Trade '${rawDesig}' - please select from dropdown` : "Missing Trade Designation");
            }

            // Smart Site Matching (Matches by code, name, or location so supplier doesn't need internal ID)
            const rawSite = (getVal("site_code") || getVal("site") || "").trim();
            let matchedSite = null;
            if (rawSite) {
                const siteUpper = rawSite.toUpperCase();
                // 1. Exact site_code match
                matchedSite = allSites.find(s => s.site_code && s.site_code.toUpperCase() === siteUpper);
                // 2. Exact site_name match
                if (!matchedSite) {
                    matchedSite = allSites.find(s => s.site_name && s.site_name.trim().toUpperCase() === siteUpper);
                }
                // 3. Substring in site_name
                if (!matchedSite) {
                    matchedSite = allSites.find(s => s.site_name && s.site_name.toUpperCase().includes(siteUpper));
                }
                // 4. Substring in location or raw input includes site code
                if (!matchedSite) {
                    matchedSite = allSites.find(s => siteUpper.includes(s.site_code.toUpperCase()) || (s.location && s.location.toUpperCase().includes(siteUpper)));
                }
            }

            if (!matchedSite) {
                issues.push(rawSite ? `Unmatched Site '${rawSite}' - please select from dropdown` : "Missing Target Site");
            }

            if (civilId) {
                const blacklisted = await Blacklist.findOne({ civil_id: civilId });
                if (blacklisted) issues.push("Civil ID is blacklisted");

                const activeDuplicate = await MobilizationRequest.findOne({
                    civil_id: civilId,
                    status: { $in: ["Under Review", "Pending HO Approval", "Pending Site Admin"] }
                });
                if (activeDuplicate) issues.push("Worker has an active mobilization request");
            }

            const accommodation = getVal("accommodation_type").toUpperCase();
            if (!["1SS", "2SS", "3SS", "1JS", "2JS", "3JS"].includes(accommodation)) {
                issues.push("Invalid accommodation_type");
            }

            const urgency = getVal("urgency") || "Normal";
            if (!["Normal", "Urgent", "Critical Emergency"].includes(urgency)) {
                issues.push("Invalid urgency value");
            }

            const dobRaw = getVal("dob");
            const dob = normalizeDate(dobRaw);
            if (!dob) issues.push("Invalid dob date");

            const isWelder = Boolean(matchedDesignation && /welder/i.test(matchedDesignation.title));

            result.push({
                rowNumber: index + 2,
                civil_id: civilId,
                employee_name: getVal("employee_name"),
                nationality: getVal("nationality"),
                dob: dob ? dob.toISOString() : "",
                mobile_number: getVal("mobile_number"),
                civil_expiry: civilExpire ? civilExpire.toISOString() : "",
                designation_id: matchedDesignation ? matchedDesignation._id : null,
                designation_title: matchedDesignation ? matchedDesignation.title : rawDesig,
                target_site_id: matchedSite ? matchedSite._id : null,
                site_code: matchedSite ? matchedSite.site_code : rawSite,
                site_name: matchedSite ? matchedSite.site_name : "",
                accommodation_type: accommodation,
                sponsor_company: getVal("sponsor_company"),
                urgency: urgency || "Normal",
                remarks: getVal("remarks"),
                is_welder: isWelder,
                isWelder: isWelder,
                valid: issues.length === 0,
                error: issues.length > 0 ? issues.join("; ") : undefined,
                issues
            });
        }

        res.status(200).json({
            count: result.length,
            validCount: result.filter(row => row.valid).length,
            rows: result,
            availableSites: allSites,
            availableDesignations: allDesignations
        });
    } catch (error) {
        res.status(500).json({ message: "Unable to parse the bulk Excel file.", error: error.message });
    }
};

const downloadMobilizationTemplate = (req, res) => {
    const workbook = XLSX.utils.book_new();
    const headers = [BULK_COLUMNS];
    const sample = [["12345678", "Example Worker", "Indian", "1990-05-15", "99887766", "2030-12-31", "Welder", "SAS01", "2SS", "Example Sponsor", "Normal", "Replace or remove this sample row"]];
    const sheet = XLSX.utils.aoa_to_sheet([...headers, ...sample]);
    sheet["!cols"] = BULK_COLUMNS.map(column => ({ wch: Math.max(column.length + 2, 18) }));
    XLSX.utils.book_append_sheet(workbook, sheet, "Workers");

    const guidance = XLSX.utils.aoa_to_sheet([
        ["SAS_SUBCON Bulk Worker Template"],
        ["1. Replace the sample row and add one worker per row."],
        ["2. Use exact active Site Code and Designation Title values."],
        ["3. Use YYYY-MM-DD for DOB and Civil expiry dates."],
        ["4. WQT PDF is required only for Welder designations."],
        ["5. Remove this guidance sheet only if the workbook remains named Workers."]
    ]);
    XLSX.utils.book_append_sheet(workbook, guidance, "Guidance");

    const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="SAS_SUBCON_Bulk_Worker_Template.xlsx"');
    res.status(200).send(buffer);
};

const submitBulkWorkers = async (req, res) => {
    const tempFiles = [];
    try {
        let workers;
        try { workers = JSON.parse(req.body.workers || req.body.rows || "[]"); } catch (error) {
            return res.status(400).json({ message: "Invalid worker batch payload." });
        }
        if (!Array.isArray(workers) || !workers.length) return res.status(400).json({ message: "No workers supplied for bulk submission." });

        const supplierId = req.user.supplier_id || req.user.supplierId || req.user.sub_company_id || req.body.supplierId;
        if (req.user.scopeType === "supplier" && !supplierId) return res.status(400).json({ message: "Supplier context is missing." });

        const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "workforce_docs" });
        const streamFile = (file) => new Promise((resolve, reject) => {
            tempFiles.push(file.path);
            const uploadStream = bucket.openUploadStream(`${Date.now()}-${file.originalname}`, { contentType: "application/pdf" });
            fs.createReadStream(file.path).pipe(uploadStream)
                .on("error", reject)
                .on("finish", () => resolve(`/mobilization/file/${uploadStream.id}`));
        });

        const created = [];
        for (let index = 0; index < workers.length; index++) {
            const worker = workers[index];
            const designation = await Designation.findById(worker.designation_id);
            const site = await Site.findById(worker.target_site_id);
            if (!designation || designation.status === "Inactive") throw new Error(`Worker row ${index + 1}: invalid designation.`);
            if (!site || site.status !== "Active") throw new Error(`Worker row ${index + 1}: invalid site.`);

            const civilId = String(worker.civil_id || "").trim();
            if (!civilId || !worker.employee_name || !worker.nationality || !worker.dob || !worker.civil_expiry) {
                throw new Error(`Worker row ${index + 1}: required fields are missing.`);
            }
            if (new Date(worker.civil_expiry) <= new Date()) throw new Error(`Worker row ${index + 1}: Civil ID expired.`);

            const blacklisted = await Blacklist.findOne({ civil_id: civilId });
            if (blacklisted) throw new Error(`Worker row ${index + 1}: Civil ID is blacklisted.`);

            const duplicate = await MobilizationRequest.findOne({ civil_id: civilId, status: { $in: ["Under Review", "Pending HO Approval", "Pending Site Admin"] } });
            if (duplicate) throw new Error(`Worker row ${index + 1}: duplicate active Civil ID.`);

            const isWelder = /welder/i.test(designation.title);
            const fieldPrefix = `${index}_`;
            const medical = (req.files || []).find(file => file.fieldname === `${fieldPrefix}medical_file`);
            const hse = (req.files || []).find(file => file.fieldname === `${fieldPrefix}hse_file`);
            const wqt = (req.files || []).find(file => file.fieldname === `${fieldPrefix}wqt_file`);
            if (!medical || !hse || (isWelder && !wqt)) throw new Error(`Worker row ${index + 1}: required PDFs are missing.`);

            const medicalUrl = await streamFile(medical);
            const hseUrl = await streamFile(hse);
            const wqtUrl = isWelder ? await streamFile(wqt) : "";

            if (req.user.isCustomRole && req.user.scopeType === "site"
                && String(worker.target_site_id) !== String(req.user.site_id)) {
                throw new Error(`Worker row ${index + 1}: site is outside your assigned scope.`);
            }
            const chosenSupplier = ["DEVELOPER"].includes(req.user.role) || (req.user.isCustomRole && req.user.scopeType === "global")
                ? (worker.sub_company_id || supplierId)
                : supplierId;
            if (!chosenSupplier) throw new Error(`Worker row ${index + 1}: supplier context is required.`);

            const request = await MobilizationRequest.create({
                civil_id: civilId,
                employee_name: String(worker.employee_name).trim(),
                nationality: String(worker.nationality).trim(),
                dob: new Date(worker.dob),
                mobile_number: String(worker.mobile_number || "").trim(),
                designation_id: designation._id,
                target_site_id: site._id,
                sub_company_id: new mongoose.Types.ObjectId(chosenSupplier),
                civil_expire: new Date(worker.civil_expiry),
                accommodation_type: worker.accommodation_type,
                sponsor_company: String(worker.sponsor_company).trim(),
                urgency: worker.urgency || "Normal",
                remarks: String(worker.remarks || "").trim(),
                medical_file_url: medicalUrl,
                hse_file_url: hseUrl,
                wqt_file_url: wqtUrl,
                medical_status: "Pending",
                hse_status: "Pending",
                wqt_status: isWelder ? "Pending" : "Not Required",
                status: "Under Review",
                submission_history: [{ action: "Bulk Submitted", by_user: req.user.id || "Supplier Portal", timestamp: new Date().toISOString(), notes: "Submitted through non-technical Excel bulk loader." }]
            });
            created.push(request);
        }

        res.status(201).json({ message: `${created.length} workers submitted successfully.`, count: created.length, requests: created });
    } catch (error) {
        res.status(400).json({ message: error.message });
    } finally {
        tempFiles.forEach(filePath => { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); });
    }
};


module.exports = {
    createMobilizationRequest,
    getSupplierOwnMobilizations,
    dropMobilizationRequest,
    resubmitMobilizationDocuments,
    getRequestDetailedContext,
    resubmitWorkerDocumentCorrection,
    downloadMobilizationTemplate,
    parseBulkExcelRows,
    submitBulkWorkers
};
