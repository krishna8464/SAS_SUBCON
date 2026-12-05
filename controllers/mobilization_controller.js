const { purgeWorkforceBinaryFiles } = require("../utils/document_purger"); // 🌟 CRITICAL FIX: Links your background cleanup function!
const MobilizationRequest = require("../models/mobilization_request");
const MobilizationDraft = require("../models/mobilization_draft");
const SubcontractorEmployee = require("../models/subcontractor_employee");
const Designation = require("../models/designation");
const Blacklist = require("../models/blacklist");
const Supplier = require("../models/supplier");
const { civilIdMatchRegex, isValidCivilId, normalizeCivilId } = require("../utils/civil_id");
const { normalizeOmanMobileNumber, normalizeWorkerName } = require("../utils/worker_data");
const { transitionApplicationStage } = require("../utils/application_stage");
const { dispatchInAppNotification, notifyRequestReviewers } = require("../utils/notification_service");
const mongoose = require("mongoose");
const fs = require("fs");
const path = require("path");
const XLSX = require("xlsx");
const Site = require("../models/sites");


const BULK_COLUMNS = [
    "civil_id", "employee_name", "nationality", "dob", "mobile_number", "civil_expiry",
    "designation_title", "site_code", "accommodation_type", "sponsor_company", "urgency", "remarks"
];

function normalizeBulkHeader(value) {
    const header = String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
    const aliases = {
        civilid: "civil_id",
        civil_id_number: "civil_id",
        civil_id_no: "civil_id",
        civil_expire: "civil_expiry",
        civil_expiry_date: "civil_expiry",
        civil_expire_date: "civil_expiry",
        employee: "employee_name",
        mobile: "mobile_number",
        designation: "designation_title",
        trade: "designation_title",
        site: "site_code",
        accommodation: "accommodation_type"
    };
    return aliases[header] || header;
}

function parseCivilIdExcelCell(cell) {
    if (!cell || cell.v === undefined || cell.v === null || cell.v === "") return { value: "", issue: "" };
    if (cell.f) return { value: "", issue: "Civil ID must be entered as a fixed value, not an Excel formula" };
    if (cell.t === "d" || cell.v instanceof Date) {
        return { value: "", issue: "Civil ID was formatted as a date; format the Excel cell as Text and re-enter it" };
    }

    if (cell.t === "n") {
        const numericValue = Number(cell.v);
        if (!Number.isSafeInteger(numericValue)) {
            return { value: "", issue: "Civil ID numeric value may have lost digits; format the Excel cell as Text and re-enter it" };
        }
        const formattedValue = XLSX.utils.format_cell(cell).trim();
        if (/^\d+$/.test(formattedValue) && formattedValue.length >= String(numericValue).length) {
            return { value: formattedValue, issue: "" };
        }
        return { value: String(numericValue), issue: "" };
    }

    const textValue = String(cell.v).trim();
    if (/^[+-]?\d+(?:\.\d+)?e[+-]?\d+$/i.test(textValue)) {
        return { value: "", issue: "Civil ID is in scientific notation; format the Excel cell as Text and re-enter it" };
    }
    return { value: textValue, issue: "" };
}

function readBulkExcelRows(worksheet) {
    if (!worksheet || !worksheet["!ref"]) return { rows: [], headerError: "The Excel worksheet has no readable cells." };
    const range = XLSX.utils.decode_range(worksheet["!ref"]);
    const headerRow = range.s.r;
    const headers = [];
    for (let column = range.s.c; column <= range.e.c; column += 1) {
        const cell = worksheet[XLSX.utils.encode_cell({ r: headerRow, c: column })];
        headers.push(normalizeBulkHeader(cell ? cell.v : ""));
    }
    const civilIdColumn = headers.indexOf("civil_id");
    const rows = [];

    for (let rowNumber = headerRow + 1; rowNumber <= range.e.r; rowNumber += 1) {
        const row = { __excelRow: rowNumber + 1 };
        let hasValue = false;
        for (let offset = 0; offset < headers.length; offset += 1) {
            const header = headers[offset];
            const column = range.s.c + offset;
            const cell = worksheet[XLSX.utils.encode_cell({ r: rowNumber, c: column })];
            if (!header || !cell) continue;
            const value = header === "civil_id"
                ? parseCivilIdExcelCell(cell)
                : cell.v;
            if (header === "civil_id") {
                row.civil_id = value.value;
                row.__civilIdIssue = value.issue;
            } else {
                row[header] = value === undefined || value === null ? "" : value;
            }
            if (cell.v !== undefined && cell.v !== null && String(cell.v).trim() !== "") hasValue = true;
        }
        if (hasValue) {
            if (civilIdColumn < 0) row.__civilIdIssue = "Missing Civil ID column";
            rows.push(row);
        }
    }
    return { rows, headerError: "" };
}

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

function recordDocumentVersion(request, gate, fileUrl, actor, uploadedAt) {
    if (!fileUrl) return;
    if (!Array.isArray(request.document_history)) request.document_history = [];
    if (request.document_history.some(entry => entry.gate === gate && entry.file_url === fileUrl)) return;

    const version = request.document_history
        .filter(entry => entry.gate === gate)
        .reduce((highest, entry) => Math.max(highest, Number(entry.version) || 0), 0) + 1;
    const actorId = actor && (actor.id || actor.userid);
    request.document_history.push({
        gate,
        file_url: fileUrl,
        version,
        uploaded_at: uploadedAt || new Date(),
        uploaded_by: actorId && mongoose.Types.ObjectId.isValid(String(actorId)) ? actorId : null,
        uploader_label: actor && (actor.name || actor.role) ? (actor.name || actor.role) : "Supplier"
    });
}

const createMobilizationRequest = async (req, res) => {
    const uploadedFiles = Array.isArray(req.files)
        ? req.files
        : Object.values(req.files || {}).reduce((files, value) => files.concat(value || []), []);
    const temporaryFilesToCleanup = uploadedFiles.map(file => file && file.path).filter(Boolean);

    try {
        const { 
            civil_id, employee_name, nationality, dob, mobile_number, 
            designation_id, civil_expire, accommodation_type, target_site_id, 
            sub_company_id: selectedSubcontractorId, sponsor_company, urgency, remarks
        } = req.body;

        const isSupplierScoped = req.user.scopeType === "supplier" || req.user.role === "SUPPLIER";
        const supplierId = isSupplierScoped
            ? req.user.supplier_id || req.user.supplierId || req.user.sub_company_id
            : selectedSubcontractorId;

        if (!supplierId) {
            return res.status(400).json({
                message: isSupplierScoped
                    ? "The supplier account is not linked to a company. Contact an administrator."
                    : "Select the contract / hiring company for this worker."
            });
        }

        if (!civil_id || !employee_name || !nationality || !dob || !mobile_number || !designation_id || !civil_expire || !accommodation_type || !target_site_id || !sponsor_company) {
            return res.status(400).json({ message: "All required fields are mandatory." });
        }
        const standardizedName = normalizeWorkerName(employee_name);
        if (!standardizedName) {
            return res.status(400).json({ message: "Worker name may contain English letters and spaces only." });
        }
        const standardizedMobileNumber = normalizeOmanMobileNumber(mobile_number);
        if (!standardizedMobileNumber) {
            return res.status(400).json({ message: "Enter exactly 8 Oman mobile digits without the +968 country code." });
        }
        const cleanCivilId = normalizeCivilId(civil_id);
        if (!isValidCivilId(cleanCivilId)) {
            return res.status(400).json({ message: "Enter an 8-digit Civil ID. Spaces and hyphens are ignored." });
        }
        if (req.user.isCustomRole && req.user.scopeType === "site"
            && String(target_site_id) !== String(req.user.site_id)) {
            return res.status(403).json({ message: "The selected site is outside your assigned scope." });
        }
        if (!mongoose.Types.ObjectId.isValid(String(supplierId))) {
            return res.status(400).json({ message: "Choose a valid contract / hiring company." });
        }
        const contractCompany = await Supplier.findOne({ _id: supplierId, status: "Active" }).select("_id");
        if (!contractCompany) {
            return res.status(400).json({ message: "The selected contract / hiring company is not active." });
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

        const isBlacklisted = await Blacklist.findOne({ civil_id: civilIdMatchRegex(cleanCivilId) });
        if (isBlacklisted) {
            return res.status(403).json({ message: `Deployment Blocked! Employee is blacklisted.` });
        }

        const activeQueueCheck = await MobilizationRequest.findOne({ 
            civil_id: civilIdMatchRegex(cleanCivilId),
            status: { $in: ["Under Review", "Pending HO Approval", "Pending Site Admin", "Resubmit Required"] }
        });
        
        if (activeQueueCheck) {
            return res.status(400).json({ message: "Duplicate registration! An active package for this worker already exists in queue." });
        }

        const initialLogEntry = {
            action: "Submitted",
            by_user: req.user.userid || req.user.id || "Supplier Portal",
            timestamp: new Date().toISOString(),
            notes: "Worker application and required documents submitted."
        };
        const initialStageTimestamp = new Date();

        const newRequest = new MobilizationRequest({
            civil_id: cleanCivilId,
            employee_name: standardizedName,
            nationality: nationality.trim(),
            dob: new Date(dob),
            mobile_number: standardizedMobileNumber,
            designation_id: new mongoose.Types.ObjectId(designation_id),
            target_site_id: new mongoose.Types.ObjectId(target_site_id),
            sub_company_id: contractCompany._id,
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
            current_stage: "Site Reviews",
            stage_started_at: initialStageTimestamp,
            stage_history: [{ stage: "Site Reviews", entered_at: initialStageTimestamp }],
            urgency: urgency || "Normal", 
            submission_history: [initialLogEntry]
        });

        recordDocumentVersion(newRequest, "medical", medical_file_url, req.user);
        recordDocumentVersion(newRequest, "hse", hse_file_url, req.user);
        recordDocumentVersion(newRequest, "wqt", verifiedWqtUrl, req.user);
        await newRequest.save();
        dispatchInAppNotification(
            notifyRequestReviewers(newRequest, `request:${newRequest._id}:submitted`, `${newRequest.employee_name}'s application is ready for required site reviews.`),
            "new submission"
        );

        temporaryFilesToCleanup.forEach(filePath => {
            if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        });

        res.status(201).json({ message: "Workforce mobilization request registered successfully!", request: newRequest });

    } catch (error) {
        temporaryFilesToCleanup.forEach(filePath => {
            if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        });
        console.error("Worker application submission failed:", error);
        res.status(500).json({
            message: "We couldn't submit this worker application. Please check the details and documents, then try again."
        });
    }
};

const getMobilizationDraft = async (req, res) => {
    try {
        const userId = req.user.id || req.user.userid;
        if (!userId) return res.status(401).json({ message: "Sign in again to access your saved draft." });
        const draft = await MobilizationDraft.findOne({ user_id: userId })
            .select("values updatedAt")
            .lean();
        return res.status(200).json({ draft: draft || null });
    } catch (error) {
        console.error("Mobilization draft lookup failed:", error.name || "UnknownError");
        return res.status(500).json({ message: "We couldn't load your saved draft. Please try again." });
    }
};

const saveMobilizationDraft = async (req, res) => {
    const fieldLimits = {
        civil_id: 40,
        employee_name: 120,
        nationality: 80,
        dob: 20,
        mobile_number: 40,
        civil_expire: 20,
        designation_id: 40,
        accommodation_type: 10,
        target_site_id: 40,
        sub_company_id: 40,
        sponsor_company: 120,
        urgency: 40,
        remarks: 1000
    };

    try {
        const userId = req.user.id || req.user.userid;
        if (!userId) return res.status(401).json({ message: "Sign in again to save a draft." });
        const input = req.body && req.body.values;
        if (!input || typeof input !== "object" || Array.isArray(input)) {
            return res.status(400).json({ message: "Draft details are missing or invalid." });
        }

        const values = {};
        for (const [field, limit] of Object.entries(fieldLimits)) {
            if (!Object.prototype.hasOwnProperty.call(input, field)) continue;
            if (typeof input[field] !== "string" || input[field].length > limit) {
                return res.status(400).json({ message: "One or more draft fields are invalid or too long." });
            }
            values[field] = input[field];
        }

        const supplierId = req.user.supplier_id || req.user.supplierId || null;
        const draft = await MobilizationDraft.findOneAndUpdate(
            { user_id: userId },
            { $set: { values, supplier_id: supplierId } },
            { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true }
        ).select("values updatedAt");

        return res.status(200).json({ message: "Draft saved. Uploaded PDFs are not included.", draft });
    } catch (error) {
        console.error("Mobilization draft save failed:", error.name || "UnknownError");
        return res.status(500).json({ message: "We couldn't save your draft. Please try again." });
    }
};

const deleteMobilizationDraft = async (req, res) => {
    try {
        const userId = req.user.id || req.user.userid;
        if (!userId) return res.status(401).json({ message: "Sign in again to clear your saved draft." });
        await MobilizationDraft.findOneAndDelete({ user_id: userId });
        return res.status(200).json({ message: "Saved draft cleared." });
    } catch (error) {
        console.error("Mobilization draft clear failed:", error.name || "UnknownError");
        return res.status(500).json({ message: "We couldn't clear the saved draft. Please try again." });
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
        if (Array.isArray(request.document_history)) {
            request.document_history.forEach(entry => {
                if (entry.file_url && typeof entry.file_url === "string" && entry.file_url.includes("/")) {
                    filesToPurge.push(entry.file_url);
                }
            });
        }

        request.status = "Cancelled";
        transitionApplicationStage(request, "Closed");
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
        await purgeWorkforceBinaryFiles([...new Set(filesToPurge)]);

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

        const updateFields = { status: "Under Review" };
        let notesText = "Updated documents submitted by the supplier for review.";

        // SCENARIO WORKFLOW PATH A: Re-submit corrections for BOTH Medic and HSE issues
        if (request.status === "Resubmit for Both") {
            if (!medical_file_url || !hse_file_url) {
                return res.status(400).json({ message: "Both updated Medical certificate and HSE compliance document files are required to complete re-submission." });
            }
            recordDocumentVersion(request, "medical", request.medical_file_url, { name: "Original submission" }, request.createdAt);
            recordDocumentVersion(request, "medical", medical_file_url, req.user);
            recordDocumentVersion(request, "hse", request.hse_file_url, { name: "Original submission" }, request.createdAt);
            recordDocumentVersion(request, "hse", hse_file_url, req.user);
            updateFields.medical_file_url = medical_file_url;
            updateFields.medical_comment = "Updated document submitted; awaiting review.";
            updateFields.hse_file_url = hse_file_url;
            updateFields.hse_comment = "Updated document submitted; awaiting review.";
            notesText = "Updated medical and safety documents submitted for review.";
        }
        // SCENARIO WORKFLOW PATH B: Re-submit corrections for Medical certificates issues only
        else if (request.status === "Resubmit for Medic") {
            if (!medical_file_url) return res.status(400).json({ message: "Updated Medical certificate file attachment is mandatory to execute re-submission parameters." });
            recordDocumentVersion(request, "medical", request.medical_file_url, { name: "Original submission" }, request.createdAt);
            recordDocumentVersion(request, "medical", medical_file_url, req.user);
            updateFields.medical_file_url = medical_file_url;
            updateFields.medical_comment = "Updated document submitted; awaiting review.";
            notesText = "Updated medical certificate submitted for review.";
        }
        // SCENARIO WORKFLOW PATH C: Re-submit corrections for Safety HSE certificates issues only
        else if (request.status === "Resubmit for HSE") {
            if (!hse_file_url) return res.status(400).json({ message: "Updated HSE safety compliance file attachment is mandatory to execute re-submission parameters." });
            recordDocumentVersion(request, "hse", request.hse_file_url, { name: "Original submission" }, request.createdAt);
            recordDocumentVersion(request, "hse", hse_file_url, req.user);
            updateFields.hse_file_url = hse_file_url;
            updateFields.hse_comment = "Updated document submitted; awaiting review.";
            notesText = "Updated safety document submitted for review.";
        }
        // SCENARIO WORKFLOW PATH D: Re-submit corrections for Welder specialized WQT card issues only
        else if (request.status === "Resubmit for WQT") {
            if (!wqt_file_url) return res.status(400).json({ message: "Updated Welder Qualification Test (WQT) card file attachment is mandatory to execute welder re-submission parameters." });
            recordDocumentVersion(request, "wqt", request.wqt_file_url, { name: "Original submission" }, request.createdAt);
            recordDocumentVersion(request, "wqt", wqt_file_url, req.user);
            updateFields.wqt_file_url = wqt_file_url;
            updateFields.wqt_comment = "Updated document submitted; awaiting review.";
            notesText = "Updated welder qualification document submitted for review.";
        }

        const updatedHistory = [...request.submission_history, {
            action: "Resubmitted",
            by_user: req.user.id || "Supplier Portal",
            timestamp: new Date().toISOString(),
            notes: notesText
        }];
        transitionApplicationStage(request, "Site Reviews");
        updateFields.document_history = request.document_history;
        updateFields.submission_history = updatedHistory;
        updateFields.current_stage = request.current_stage;
        updateFields.stage_started_at = request.stage_started_at;
        updateFields.stage_history = request.stage_history;

        const updatedRequest = await MobilizationRequest.findByIdAndUpdate(
            currentId,
            { $set: updateFields },
            { returnDocument: "after" }
        );
        if (updatedRequest) {
            dispatchInAppNotification(
                notifyRequestReviewers(updatedRequest, `request:${updatedRequest._id}:resubmitted:${updatedRequest.submission_history.length}`, `${updatedRequest.employee_name}'s corrected documents are ready for review.`),
                "supplier resubmission"
            );
        }

        res.status(200).json({ message: "Updated documents sent to the review team.", request: updatedRequest });
    } catch (error) {
        console.error("Worker document resubmission failed:", error);
        res.status(500).json({
            message: "We couldn't send the updated documents for review. Please try again."
        });
    }
};

const updateMobilizationApplication = async (req, res) => {
    try {
        const hasMobilizationEdit = req.user.pagePermissions
            && Array.isArray(req.user.pagePermissions.mobilization)
            && req.user.pagePermissions.mobilization.includes("edit");
        if (!hasMobilizationEdit || !["global", "supplier", "site"].includes(req.user.scopeType)) {
            return res.status(403).json({ message: "You do not have edit access within this application's scope." });
        }

        const request = await MobilizationRequest.findOne(
            getScopedMobilizationQuery(req.user, req.params.id)
        )
            .populate("designation_id", "title status")
            .populate("target_site_id", "site_name status");
        if (!request) {
            return res.status(404).json({ message: "Application not found in your account." });
        }
        if (["Approved", "Rejected", "Cancelled"].includes(request.status)) {
            return res.status(409).json({ message: "This application is closed and can no longer be edited." });
        }

        const body = req.body || {};
        const requiredTextFields = [
            "employee_name",
            "civil_id",
            "nationality",
            "mobile_number",
            "sponsor_company"
        ];
        for (const field of requiredTextFields) {
            if (typeof body[field] !== "string" || !body[field].trim()) {
                return res.status(400).json({ message: "Complete all required worker details before saving." });
            }
        }
        const standardizedName = normalizeWorkerName(body.employee_name);
        if (!standardizedName) {
            return res.status(400).json({ message: "Worker name may contain English letters and spaces only." });
        }
        const wasNameFormattingChanged = String(request.employee_name || "") !== standardizedName;
        const standardizedMobileNumber = normalizeOmanMobileNumber(body.mobile_number);
        if (!standardizedMobileNumber) {
            return res.status(400).json({ message: "Enter exactly 8 Oman mobile digits without the +968 country code." });
        }
        const textLimits = {
            employee_name: 120,
            civil_id: 40,
            nationality: 80,
            mobile_number: 8,
            sponsor_company: 120
        };
        if (Object.keys(textLimits).some(field => body[field].trim().length > textLimits[field])) {
            return res.status(400).json({ message: "One or more worker details are too long. Shorten them and try again." });
        }
        if (typeof body.remarks === "string" && body.remarks.length > 1000) {
            return res.status(400).json({ message: "Remarks must be 1,000 characters or fewer." });
        }

        const accommodationTypes = ["1SS", "2SS", "3SS", "1JS", "2JS", "3JS"];
        const urgencyTypes = ["Normal", "Urgent", "Critical Emergency"];
        if (!accommodationTypes.includes(body.accommodation_type)) {
            return res.status(400).json({ message: "Choose a valid accommodation type." });
        }
        if (!urgencyTypes.includes(body.urgency)) {
            return res.status(400).json({ message: "Choose a valid application priority." });
        }
        if (!mongoose.Types.ObjectId.isValid(String(body.designation_id || ""))
            || !mongoose.Types.ObjectId.isValid(String(body.target_site_id || ""))) {
            return res.status(400).json({ message: "Choose a valid trade and work site." });
        }

        const dob = normalizeDate(body.dob);
        const civilExpire = normalizeDate(body.civil_expire);
        if (!dob || !civilExpire || dob >= new Date()) {
            return res.status(400).json({ message: "Enter a valid date of birth and Civil ID expiry date." });
        }

        const cleanCivilId = normalizeCivilId(body.civil_id);
        if (!isValidCivilId(cleanCivilId)) {
            return res.status(400).json({ message: "Enter an 8-digit Civil ID. Spaces and hyphens are ignored." });
        }
        const wasCivilIdFormattingChanged = String(request.civil_id || "") !== cleanCivilId;
        const civilIdChanged = cleanCivilId !== normalizeCivilId(request.civil_id);
        if (civilIdChanged) {
            const isBlacklisted = await Blacklist.exists({ civil_id: civilIdMatchRegex(cleanCivilId) });
            if (isBlacklisted) {
                return res.status(400).json({ message: "This Civil ID cannot be submitted. Contact your administrator." });
            }
        }

        const [designation, site] = await Promise.all([
            Designation.findById(body.designation_id),
            Site.findById(body.target_site_id)
        ]);
        if (!designation || designation.status === "Inactive") {
            return res.status(400).json({ message: "Choose an active trade." });
        }
        if (!site || site.status !== "Active") {
            return res.status(400).json({ message: "Choose an active work site." });
        }
        if (req.user.scopeType === "site"
            && String(site._id) !== String(req.user.site_id || req.user.siteId || "")) {
            return res.status(403).json({ message: "You can only keep this application assigned to your own site." });
        }

        if (civilIdChanged) {
            const duplicateOpenRequest = await MobilizationRequest.exists({
                _id: { $ne: request._id },
                civil_id: civilIdMatchRegex(cleanCivilId),
                status: { $in: ["Under Review", "Pending HO Approval", "Pending Site Admin", "Resubmit Required"] }
            });
            if (duplicateOpenRequest) {
                return res.status(409).json({ message: "Another application for this Civil ID is already in progress." });
            }
        }

        const isWelder = /welder/i.test(designation.title || "");
        if (isWelder && !request.wqt_file_url) {
            return res.status(400).json({ message: "This trade requires a Welder Qualification PDF. Upload that document before changing the trade." });
        }

        const oldValues = {
            employee_name: request.employee_name,
            civil_id: request.civil_id,
            nationality: request.nationality,
            dob: request.dob,
            mobile_number: request.mobile_number,
            civil_expire: request.civil_expire,
            designation_id: request.designation_id && request.designation_id._id,
            target_site_id: request.target_site_id && request.target_site_id._id,
            accommodation_type: request.accommodation_type,
            sponsor_company: request.sponsor_company,
            urgency: request.urgency,
            remarks: request.remarks || ""
        };
        const newValues = {
            employee_name: standardizedName,
            civil_id: cleanCivilId,
            nationality: body.nationality.trim(),
            dob,
            mobile_number: standardizedMobileNumber,
            civil_expire: civilExpire,
            designation_id: designation._id,
            target_site_id: site._id,
            accommodation_type: body.accommodation_type,
            sponsor_company: body.sponsor_company.trim(),
            urgency: body.urgency,
            remarks: typeof body.remarks === "string" ? body.remarks.trim() : ""
        };
        const fields = [
            ["employee_name", "Worker name"],
            ["civil_id", "Civil ID"],
            ["nationality", "Nationality"],
            ["dob", "Date of birth"],
            ["mobile_number", "Mobile number"],
            ["civil_expire", "Civil ID expiry"],
            ["designation_id", "Trade"],
            ["target_site_id", "Work site"],
            ["accommodation_type", "Accommodation"],
            ["sponsor_company", "Visa sponsor"],
            ["urgency", "Priority"],
            ["remarks", "Remarks"]
        ];
        const changedFields = [];
        const auditChanges = [];
        const dateFields = new Set(["dob", "civil_expire"]);
        const idFields = new Set(["designation_id", "target_site_id"]);
        const displayValue = (field, value) => {
            if (dateFields.has(field)) {
                const date = value instanceof Date ? value : new Date(value);
                return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
            }
            if (field === "civil_id") return `ending ${String(value || "").slice(-4)}`;
            if (field === "designation_id") {
                return String(value || "") === String(designation._id)
                    ? (designation.title || "selected trade")
                    : (request.designation_id.title || "previous trade");
            }
            if (field === "target_site_id") {
                return String(value || "") === String(site._id)
                    ? (site.site_name || "selected site")
                    : (request.target_site_id.site_name || "previous site");
            }
            return String(value || "").trim() || "blank";
        };

        for (const [field, label] of fields) {
            const oldValue = oldValues[field];
            const newValue = newValues[field];
            const oldComparison = idFields.has(field)
                ? String(oldValue || "")
                : dateFields.has(field)
                    ? displayValue(field, oldValue)
                    : field === "employee_name"
                        ? normalizeWorkerName(oldValue)
                    : field === "civil_id"
                        ? normalizeCivilId(oldValue)
                    : String(oldValue || "").trim();
            const newComparison = idFields.has(field)
                ? String(newValue || "")
                : dateFields.has(field)
                    ? displayValue(field, newValue)
                    : field === "employee_name"
                        ? normalizeWorkerName(newValue)
                    : field === "civil_id"
                        ? normalizeCivilId(newValue)
                    : String(newValue || "").trim();
            if (oldComparison === newComparison) continue;

            changedFields.push(field);
            auditChanges.push(`${label}: ${displayValue(field, oldValue)} to ${displayValue(field, newValue)}`);
            request[field] = newValue;
        }

        const standardizationNotes = [];
        if (wasNameFormattingChanged) {
            request.employee_name = standardizedName;
            standardizationNotes.push("Worker name capitalization and spacing were standardized.");
        }
        if (wasCivilIdFormattingChanged) request.civil_id = cleanCivilId;
        if (wasCivilIdFormattingChanged) {
            standardizationNotes.push("Civil ID formatting was standardized.");
        }

        if (!changedFields.length) {
            if (standardizationNotes.length) {
                request.submission_history.push({
                    action: "Application Updated",
                    by_user: req.user.id || req.user.userid || "Application user",
                    timestamp: new Date().toISOString(),
                    notes: standardizationNotes.join(" ")
                });
                await request.save();
                return res.status(200).json({
                    message: "Worker details were standardized and saved.",
                    request
                });
            }
            return res.status(200).json({ message: "No application details were changed.", request });
        }

        const requiresReviewReset = changedFields.some(field =>
            ["employee_name", "civil_id", "dob", "designation_id", "target_site_id"].includes(field)
        );
        if (requiresReviewReset) {
            request.medical_status = "Pending";
            request.medical_comment = "Worker details changed. Please check the medical document again.";
            request.hse_status = "Pending";
            request.hse_comment = "Worker details changed. Please check the safety document again.";
            request.wqt_status = isWelder ? "Pending" : "Not Required";
            request.wqt_comment = isWelder
                ? "Worker details changed. Please check the qualification document again."
                : "Not required for this trade.";
            request.status = "Under Review";
            transitionApplicationStage(request, "Site Reviews");
        }

        const historyNote = `Application details updated: ${auditChanges.join("; ")}.${standardizationNotes.join(" ")}${requiresReviewReset ? " Medical, safety, and applicable qualification reviews were reopened." : ""}`;
        request.submission_history.push({
            action: "Application Updated",
            by_user: req.user.id || req.user.userid || "Application user",
            timestamp: new Date().toISOString(),
            notes: historyNote
        });
        await request.save();

        return res.status(200).json({
            message: requiresReviewReset
                ? "Application updated. The relevant reviews have been reopened, and the change is recorded in its activity history."
                : "Application updated and recorded in its activity history.",
            request
        });
    } catch (error) {
        console.error("Application details update failed:", error);
        return res.status(500).json({ message: "We couldn't update this application. Please try again." });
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
        const canCheckHoCivilIdConflict = req.user.scopeType === "global"
            && ["HO", "ERP_TEAM", "DEVELOPER"].includes(req.user.role)
            && requestDoc.status === "Pending HO Approval";
        if (canCheckHoCivilIdConflict && requestDoc.civil_id) {
            const conflictQuery = {
                civil_id: civilIdMatchRegex(requestDoc.civil_id),
                employment_status: { $in: ["Active", "Pending Allocation"] },
                mobilization_request_id: { $ne: requestDoc._id }
            };
            if (requestDoc.subcon_id) conflictQuery.subcon_id = { $ne: requestDoc.subcon_id };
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
        const targetField = req.body.targetField;
        const documentLabels = {
            medical_file: "medical",
            hse_file: "safety",
            wqt_file: "welder qualification"
        };
        if (!Object.prototype.hasOwnProperty.call(documentLabels, targetField)) {
            return res.status(400).json({ message: "Please choose which review document you are replacing." });
        }

        const targetRequest = await MobilizationRequest.findById(targetId);
        if (!targetRequest) return res.status(404).json({ message: "Record index target not found." });
        if (!canAccessMobilizationRequest(req.user, targetRequest)) {
            return res.status(403).json({ message: "This mobilization request is outside your assigned scope." });
        }

        // Handle file mapping from Multer fields parsing middleware layout layers
        const uploadedFileObject = req.files && (
            req.files[targetField] && req.files[targetField][0]
            || req.files.correction_file && req.files.correction_file[0]
        );

        if (!uploadedFileObject) {
            return res.status(400).json({ message: "Please select a PDF document to continue." });
        }

        const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "workforce_docs" });

        const uploadStream = bucket.openUploadStream(`${Date.now()}-CORRECTION-${uploadedFileObject.filename}`, {
            contentType: uploadedFileObject.mimetype
        });

        fs.createReadStream(uploadedFileObject.path)
            .pipe(uploadStream)
            .on("finish", async () => {
                const freshHostedUrl = `/mobilization/file/${uploadStream.id}`;
                const gate = targetField === "medical_file" ? "medical"
                    : targetField === "hse_file" ? "hse" : "wqt";
                const existingFileUrl = targetRequest[`${gate}_file_url`];
                recordDocumentVersion(
                    targetRequest,
                    gate,
                    existingFileUrl,
                    { name: "Original submission" },
                    targetRequest.createdAt || new Date()
                );
                recordDocumentVersion(targetRequest, gate, freshHostedUrl, req.user);

                // Clean up temporary disk buffers artifact
                if (fs.existsSync(uploadedFileObject.path)) fs.unlinkSync(uploadedFileObject.path);

                // 🌟 UPGRADE SYNC: Update file URL paths strings and flip respective statuses back to Pending!
                if (targetField === 'medical_file') {
                    targetRequest.medical_file_url = freshHostedUrl;
                    targetRequest.medical_status = "Pending";
                    targetRequest.medical_comment = "Replacement medical document received and is waiting for review.";
                } else if (targetField === 'hse_file') {
                    targetRequest.hse_file_url = freshHostedUrl;
                    targetRequest.hse_status = "Pending";
                    targetRequest.hse_comment = "Replacement safety document received and is waiting for review.";
                } else if (targetField === 'wqt_file') {
                    targetRequest.wqt_file_url = freshHostedUrl;
                    targetRequest.wqt_status = "Pending";
                    targetRequest.wqt_comment = "Replacement welder qualification document received and is waiting for review.";
                }

                targetRequest.status = "Under Review"; // Return back into evaluation queues lines
                transitionApplicationStage(targetRequest, "Site Reviews");
                targetRequest.submission_history.push({
                    action: "Resubmitted",
                    by_user: req.user.id || "Supplier Portal",
                    timestamp: new Date().toISOString(),
                    notes: `Replacement ${documentLabels[targetField]} document received from the supplier and sent for review.`
                });

                await targetRequest.save();
                dispatchInAppNotification(
                    notifyRequestReviewers(targetRequest, `request:${targetRequest._id}:document-resubmitted:${targetRequest.submission_history.length}`, `${targetRequest.employee_name}'s replacement document is ready for review.`),
                    "replacement document submission"
                );
                return res.status(200).json({ message: "Replacement document uploaded and sent for review.", request: targetRequest });
            });

    } catch (error) {
        console.error("Replacement document upload failed:", error);
        res.status(500).json({
            message: "We couldn't save the replacement document. Please try again."
        });
    }
};

const parseBulkExcelRows = async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ message: "An .xlsx Excel file is required." });

        const workbook = XLSX.read(req.file.buffer, { type: "buffer", cellDates: true });
        const sheetName = workbook.SheetNames[0];
        if (!sheetName) return res.status(400).json({ message: "The Excel workbook contains no worksheet." });

        const parsedSheet = readBulkExcelRows(workbook.Sheets[sheetName]);
        if (parsedSheet.headerError) return res.status(400).json({ message: parsedSheet.headerError });
        const rows = parsedSheet.rows;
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
        const seenCivilIds = new Map();
        for (let index = 0; index < rows.length; index++) {
            const row = rows[index];
            const issues = [];
            const civilIdIssues = [];
            const addCivilIdIssue = message => {
                issues.push(message);
                civilIdIssues.push(message);
            };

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

            const civilId = normalizeCivilId(getVal("civil_id"));
            if (row.__civilIdIssue) addCivilIdIssue(row.__civilIdIssue);
            else if (!civilId) addCivilIdIssue("Invalid Civil ID");
            else if (!isValidCivilId(civilId)) {
                addCivilIdIssue("Civil ID must contain exactly 8 digits (spaces and hyphens are ignored)");
            }
            else if (seenCivilIds.has(civilId)) {
                addCivilIdIssue(`Duplicate Civil ID in this workbook (row ${seenCivilIds.get(civilId)})`);
            } else {
                seenCivilIds.set(civilId, row.__excelRow || index + 2);
            }

            const rawEmployeeName = getVal("employee_name");
            if (rawEmployeeName && !normalizeWorkerName(rawEmployeeName)) {
                issues.push("Employee name must contain English letters and spaces only");
            }
            const rawMobileNumber = getVal("mobile_number");
            if (rawMobileNumber && !normalizeOmanMobileNumber(rawMobileNumber)) {
                issues.push("Oman mobile number must be exactly 8 digits without +968");
            }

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

            if (isValidCivilId(civilId)) {
                const blacklisted = await Blacklist.findOne({ civil_id: civilIdMatchRegex(civilId) });
                if (blacklisted) addCivilIdIssue("Civil ID is blacklisted");

                const activeDuplicate = await MobilizationRequest.findOne({
                    civil_id: civilIdMatchRegex(civilId),
                    status: { $in: ["Under Review", "Pending HO Approval", "Pending Site Admin"] }
                });
                if (activeDuplicate) addCivilIdIssue("Worker has an active mobilization request");

                const activeWorkerProfile = await SubcontractorEmployee.findOne({
                    civil_id: civilIdMatchRegex(civilId),
                    employment_status: { $in: ["Active", "Pending Allocation"] }
                }).select("subcon_id employment_status");
                if (activeWorkerProfile) {
                    addCivilIdIssue(`Civil ID already has ${activeWorkerProfile.employment_status.toLowerCase()} Subcon ID ${activeWorkerProfile.subcon_id || "profile"}`);
                }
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
                rowNumber: row.__excelRow || index + 2,
                civil_id: civilId,
                civil_id_issues: civilIdIssues,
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
        console.error("Spreadsheet import could not be read:", error);
        res.status(500).json({
            message: "We couldn't read this spreadsheet. Use the provided .xlsx template and try again."
        });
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
        ["5. Keep Civil ID cells formatted as Text. Do not convert IDs to scientific notation."],
        ["6. Enter an 8-digit Civil ID; spaces and hyphens are removed during validation."],
        ["7. Enter the 8 local Oman mobile digits only; do not include +968."],
        ["8. Worker names must use English letters and spaces only; capitalization is standardized when submitted."],
        ["9. Remove this guidance sheet only if the workbook remains named Workers."]
    ]);
    XLSX.utils.book_append_sheet(workbook, guidance, "Guidance");

    const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="SAS_SUBCON_Bulk_Worker_Template.xlsx"');
    res.status(200).send(buffer);
};

const checkBulkCivilIds = async (req, res) => {
    try {
        const rows = req.body && req.body.rows;
        if (!Array.isArray(rows) || !rows.length || rows.length > 500) {
            return res.status(400).json({ message: "Provide between 1 and 500 Civil IDs to validate." });
        }

        const entries = rows.map((row, index) => {
            const value = row && typeof row === "object" ? row : {};
            return {
                rowNumber: Number.isInteger(Number(value.rowNumber)) ? Number(value.rowNumber) : index + 2,
                civilId: normalizeCivilId(value.civil_id)
            };
        });
        const validCivilIds = [...new Set(entries.map(entry => entry.civilId).filter(isValidCivilId))];
        const patterns = validCivilIds.map(civilIdMatchRegex);

        const [blacklisted, openRequests, activeProfiles] = patterns.length
            ? await Promise.all([
                Blacklist.find({ $or: patterns }).select("civil_id").lean(),
                MobilizationRequest.find({
                    $or: patterns,
                    status: { $in: ["Under Review", "Pending HO Approval", "Pending Site Admin", "Resubmit Required"] }
                }).select("civil_id").lean(),
                SubcontractorEmployee.find({
                    $or: patterns,
                    employment_status: { $in: ["Active", "Pending Allocation"] }
                }).select("civil_id subcon_id employment_status").lean()
            ])
            : [[], [], []];
        const invalidIds = new Set(blacklisted.map(record => normalizeCivilId(record.civil_id)));
        const queuedIds = new Set(openRequests.map(record => normalizeCivilId(record.civil_id)));
        const activeByCivilId = new Map(activeProfiles.map(record => [
            normalizeCivilId(record.civil_id),
            record
        ]));
        const firstRows = new Map();

        const results = entries.map(entry => {
            const issues = [];
            if (!entry.civilId) {
                issues.push("Invalid Civil ID");
            } else if (!isValidCivilId(entry.civilId)) {
                issues.push("Civil ID must contain exactly 8 digits (spaces and hyphens are ignored)");
            } else {
                if (firstRows.has(entry.civilId)) {
                    issues.push(`Duplicate Civil ID in this workbook (row ${firstRows.get(entry.civilId)})`);
                } else {
                    firstRows.set(entry.civilId, entry.rowNumber);
                }
                if (invalidIds.has(entry.civilId)) issues.push("Civil ID is blacklisted");
                if (queuedIds.has(entry.civilId)) issues.push("Worker has an active mobilization request");
                const profile = activeByCivilId.get(entry.civilId);
                if (profile) {
                    issues.push(`Civil ID already has ${String(profile.employment_status).toLowerCase()} Subcon ID ${profile.subcon_id || "profile"}`);
                }
            }
            return { rowNumber: entry.rowNumber, civil_id: entry.civilId, issues };
        });

        return res.status(200).json({ results });
    } catch (error) {
        console.error("Bulk Civil ID validation failed:", error.name || "UnknownError");
        return res.status(500).json({ message: "Unable to recheck Civil IDs. Please retry." });
    }
};

const submitBulkWorkers = async (req, res) => {
    const tempFiles = (req.files || []).map(file => file.path).filter(Boolean);
    try {
        let workers;
        try { workers = JSON.parse(req.body.workers || req.body.rows || "[]"); } catch (error) {
            return res.status(400).json({ message: "Invalid worker batch payload." });
        }
        if (!Array.isArray(workers) || !workers.length) return res.status(400).json({ message: "No workers supplied for bulk submission." });

        workers = workers.map((worker, index) => {
            if (!worker || typeof worker !== "object" || Array.isArray(worker)) {
                throw new Error(`Worker row ${index + 1}: required fields are missing.`);
            }
            const civilId = normalizeCivilId(worker.civil_id);
            if (!isValidCivilId(civilId)) {
                throw new Error(`Worker row ${index + 1}: Civil ID must contain exactly 8 digits (spaces and hyphens are ignored).`);
            }
            const employeeName = normalizeWorkerName(worker.employee_name);
            if (!employeeName) {
                throw new Error(`Worker row ${index + 1}: invalid employee name (use English letters and spaces only).`);
            }
            const mobileNumber = normalizeOmanMobileNumber(String(worker.mobile_number || ""));
            if (!mobileNumber) {
                throw new Error(`Worker row ${index + 1}: invalid Oman mobile number; enter exactly 8 digits without +968.`);
            }
            return { ...worker, civil_id: civilId, employee_name: employeeName, mobile_number: mobileNumber };
        });

        const isSupplierScoped = req.user.scopeType === "supplier" || req.user.role === "SUPPLIER";
        const supplierId = isSupplierScoped
            ? req.user.supplier_id || req.user.supplierId || req.user.sub_company_id
            : req.body.supplierId;
        if (req.user.scopeType === "supplier" && !supplierId) return res.status(400).json({ message: "Supplier context is missing." });

        const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "workforce_docs" });
        const streamFile = (file) => new Promise((resolve, reject) => {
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

            const civilId = worker.civil_id;
            const employeeName = worker.employee_name;
            const mobileNumber = worker.mobile_number;
            if (!worker.nationality || !worker.dob || !worker.civil_expiry) {
                throw new Error(`Worker row ${index + 1}: required fields are missing.`);
            }
            if (new Date(worker.civil_expiry) <= new Date()) throw new Error(`Worker row ${index + 1}: Civil ID expired.`);

            const blacklisted = await Blacklist.findOne({ civil_id: civilIdMatchRegex(civilId) });
            if (blacklisted) throw new Error(`Worker row ${index + 1}: Civil ID is blacklisted.`);

            const duplicate = await MobilizationRequest.findOne({ civil_id: civilIdMatchRegex(civilId), status: { $in: ["Under Review", "Pending HO Approval", "Pending Site Admin", "Resubmit Required"] } });
            if (duplicate) throw new Error(`Worker row ${index + 1}: duplicate active Civil ID.`);
            const activeProfile = await SubcontractorEmployee.findOne({
                civil_id: civilIdMatchRegex(civilId),
                employment_status: { $in: ["Active", "Pending Allocation"] }
            }).select("subcon_id employment_status");
            if (activeProfile) throw new Error(`Worker row ${index + 1}: Civil ID already has an active Subcon profile.`);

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
            if (!mongoose.Types.ObjectId.isValid(String(chosenSupplier))) {
                throw new Error(`Worker row ${index + 1}: choose a valid contract / hiring company.`);
            }
            const contractCompany = await Supplier.findOne({ _id: chosenSupplier, status: "Active" }).select("_id");
            if (!contractCompany) throw new Error(`Worker row ${index + 1}: contract / hiring company is not active.`);

            const stageStartedAt = new Date();
            const request = new MobilizationRequest({
                civil_id: civilId,
                employee_name: employeeName,
                nationality: String(worker.nationality).trim(),
                dob: new Date(worker.dob),
                mobile_number: mobileNumber,
                designation_id: designation._id,
                target_site_id: site._id,
                sub_company_id: contractCompany._id,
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
                current_stage: "Site Reviews",
                stage_started_at: stageStartedAt,
                stage_history: [{ stage: "Site Reviews", entered_at: stageStartedAt }],
                submission_history: [{ action: "Bulk Submitted", by_user: req.user.id || "Supplier Portal", timestamp: new Date().toISOString(), notes: "Worker details were submitted using the spreadsheet upload." }]
            });
            recordDocumentVersion(request, "medical", medicalUrl, req.user);
            recordDocumentVersion(request, "hse", hseUrl, req.user);
            recordDocumentVersion(request, "wqt", wqtUrl, req.user);
            await request.save();
            dispatchInAppNotification(
                notifyRequestReviewers(request, `request:${request._id}:submitted`, `${request.employee_name}'s application is ready for required site reviews.`),
                "bulk worker submission"
            );
            created.push(request);
        }

        res.status(201).json({ message: `${created.length} workers submitted successfully.`, count: created.length, requests: created });
    } catch (error) {
        const validationMessages = {
            "invalid employee name (use English letters and spaces only).": "the worker name must contain English letters and spaces only.",
            "invalid Oman mobile number; enter exactly 8 digits without +968.": "enter an 8-digit Oman mobile number without the +968 country code.",
            "Civil ID must contain exactly 8 digits (spaces and hyphens are ignored).": "enter an 8-digit Civil ID. Spaces and hyphens are ignored.",
            "invalid designation.": "the selected trade is not available.",
            "invalid site.": "the selected work site is not available.",
            "required fields are missing.": "required worker details are missing.",
            "Civil ID expired.": "the Civil ID has expired.",
            "Civil ID is blacklisted.": "this Civil ID cannot be submitted. Contact your administrator.",
            "duplicate active Civil ID.": "an active application already exists for this Civil ID.",
            "Civil ID already has an active Subcon profile.": "this Civil ID already belongs to an active or pending-allocation worker profile.",
            "required PDFs are missing.": "one or more required PDF documents are missing.",
            "site is outside your assigned scope.": "the selected site is not available for your account.",
            "supplier context is required.": "select or confirm the supplier before submitting."
        };
        const rowValidationMatch = typeof error.message === "string"
            && error.message.match(/^Worker row (\d+): (.+)$/);
        if (rowValidationMatch) {
            const details = validationMessages[rowValidationMatch[2]] || "the row contains information that needs correction.";
            return res.status(400).json({ message: `Worker ${rowValidationMatch[1]}: ${details}` });
        }

        console.error("Bulk worker submission failed:", error);
        res.status(500).json({
            message: "We couldn't submit this worker batch. Please try again."
        });
    } finally {
        tempFiles.forEach(filePath => { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); });
    }
};


module.exports = {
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
    readBulkExcelRows,
    parseBulkExcelRows,
    checkBulkCivilIds,
    submitBulkWorkers
};
