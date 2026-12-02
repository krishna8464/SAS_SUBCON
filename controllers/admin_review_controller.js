const MobilizationRequest = require("../models/mobilization_request");
const SubcontractorEmployee = require("../models/subcontractor_employee");
const mongoose = require("mongoose");
const { purgeWorkforceBinaryFiles, scheduleDocumentRetentionPurge } = require("../utils/document_purger"); // 🌟 Import your purger utility
const { broadcastGateEvent } = require("../utils/socket_service");
const { getReviewTargetSiteIds, isReviewerAssignedToRequest } = require("../utils/review_routing");

function hasScopedPageAction(user, pageKey, action) {
    return Boolean(user && user.pagePermissions && user.pagePermissions[pageKey]
        && user.pagePermissions[pageKey].includes(action));
}

function isGlobalScope(user) {
    return Boolean(user && user.scopeType === "global");
}

function requestMatchesUserScope(user, request) {
    if (isGlobalScope(user)) return true;
    if (!user || !request) return false;
    const targetSiteId = request.target_site_id && (request.target_site_id._id || request.target_site_id);
    const requestSupplierId = request.sub_company_id && (request.sub_company_id._id || request.sub_company_id);
    if (user.scopeType === "site" && user.site_id) return String(targetSiteId) === String(user.site_id);
    const supplierId = user.supplier_id || user.supplierId;
    return user.scopeType === "supplier" && supplierId && String(requestSupplierId) === String(supplierId);
}

const buildApprovalEmailBody = (request, supplierEmail) => {
    const date = new Date().toLocaleString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
    });

    const rows = [
        ["Supplier Email", supplierEmail || "N/A"],
        ["Employee Name", request.employee_name || "N/A"],
        ["Civil ID", request.civil_id || "N/A"],
        ["Nationality", request.nationality || "N/A"],
        ["Designation", request.designation_id && request.designation_id.title ? request.designation_id.title : "N/A"],
        ["Site", request.target_site_id && request.target_site_id.site_name ? request.target_site_id.site_name : "N/A"],
        ["Supplier", request.sub_company_id && request.sub_company_id.supplier_name ? request.sub_company_id.supplier_name : "N/A"],
        ["Status", request.status || "Approved"],
        ["Approval Date", date]
    ];

    const colA = Math.max(...rows.map(([key]) => key.length));
    const colB = Math.max(...rows.map(([, value]) => String(value).length));

    const divider = `+${'-'.repeat(colA + 2)}+${'-'.repeat(colB + 2)}+`;
    const formatRow = ([key, value]) => {
        const left = String(key).padEnd(colA, ' ');
        const right = String(value).padEnd(colB, ' ');
        return `| ${left} | ${right} |`;
    };

    return [
        "Approval Confirmation Email",
        `Date: ${date}`,
        divider,
        formatRow(rows[0]),
        ...rows.slice(1).map(formatRow),
        divider
    ].join("\n");
};

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 🟢 TIER 2: SITE REVIEW GATE (MEDIC, HSE, & WQT TEAMS)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
const evaluateSiteComplianceDocs = async (req, res) => {
    try {
        const { requestId, department, action, comment } = req.body; // department: "Medic"/"HSE"/"WQT_Team", action: "Approved"/"Rejected"/"Resubmit"

        if (!requestId || !department || !action) {
            return res.status(400).json({ message: "Request ID, Evaluator Department, and Decision Action are mandatory fields." });
        }

        if (req.user.role === "SITE_HSE" && department === "Medic") {
            return res.status(403).json({ message: "Access denied! HSE officers cannot evaluate the Medical gate." });
        }
        if (req.user.role === "SITE_MEDIC" && department !== "Medic") {
            return res.status(403).json({ message: "Access denied! Site Medics can only evaluate the Medical gate." });
        }
        if (req.user.isCustomRole) {
            const pageKey = department === "Medic" ? "medical-review" : "hse-review";
            if (!hasScopedPageAction(req.user, pageKey, "edit")) {
                return res.status(403).json({ message: "Your role does not have permission for this review department." });
            }
        }

        const request = await MobilizationRequest.findById(requestId).populate("designation_id", "title");
        if (!request) return res.status(404).json({ message: "Mobilization request record not found." });
        if (req.user.scopeType === "site") {
            const reviewDepartment = department === "Medic" ? "Medic" : department === "HSE" || department === "WQT_Team" ? "HSE" : null;
            if (!reviewDepartment || !await isReviewerAssignedToRequest(reviewDepartment, req.user.site_id || req.user.siteId, request.target_site_id)) {
                return res.status(403).json({ message: "This request is not routed to your assigned review site." });
            }
        }
        if (request.status !== "Under Review") return res.status(400).json({ message: "This application file has already moved past the initial site review phase." });

        let logNotes = `${department} Evaluation logged: [${action}]. Comments: ${comment || 'None'}`;

        if (department === "Medic") {
            request.medical_status = action === "Approved" ? "Approved" : action === "Resubmit" ? "Resubmit" : "Pending";
            request.medical_comment = comment || (action === "Approved" ? "Approved by Site Medic" : "Correction required by Site Medic");
            request.status = "Under Review";
        } else if (department === "HSE") {
            request.hse_status = action === "Approved" ? "Approved" : action === "Resubmit" ? "Resubmit" : "Pending";
            request.hse_comment = comment || (action === "Approved" ? "Approved by Site HSE Unit" : "Correction required by Site HSE Unit");
            request.status = "Under Review";
        } else if (department === "WQT_Team") {
            request.wqt_status = action === "Approved" ? "Approved" : action === "Resubmit" ? "Resubmit" : "Pending";
            request.wqt_comment = comment || (action === "Approved" ? "Approved by Welder Review Team" : "Correction required by Welder Review Team");
            request.status = "Under Review";
        }

        if (action === "Rejected") {
            request.status = "Rejected";
            request.rejection_remarks = comment || `Application rejected during ${department} verification stage evaluation.`;
            request.submission_history.push({ action, by_user: req.user.id, timestamp: new Date().toISOString(), notes: `Application rejected by ${department} department review lines.` });
            await request.save();
            return res.status(200).json({ message: "Application marked as Rejected successfully.", request });
        }

        if (action === "Approved") {
            const isMedicReady = request.medical_status === "Approved";
            const isHseReady = request.hse_status === "Approved";
            const isWelderTrade = request.designation_id && request.designation_id.title && request.designation_id.title.toLowerCase().includes("welder");
            const isWqtReady = !isWelderTrade || request.wqt_status === "Approved" || request.wqt_status === "Not Required";

            if (isMedicReady && isHseReady && isWqtReady) {
                request.status = "Pending HO Approval";
                logNotes += " -> 3-Way Site Review Sequence Cleared: Advanced to Head Office Dashboard.";
            } else {
                logNotes += ` -> Review captured. Clearance matrix state: [Medic: ${isMedicReady}] [HSE: ${isHseReady}] [WQT (Welder Only): ${isWqtReady}]`;
            }
        }

        if (action === "Resubmit") {
            request.status = "Under Review";
            logNotes += " -> Correction requested. Request remains in active review queue for the next review pass.";
        }

        request.submission_history.push({ action, by_user: req.user.id, timestamp: new Date().toISOString(), notes: logNotes });
        await request.save();

        broadcastGateEvent("gate:updated", {
            requestId: request._id,
            employee_name: request.employee_name,
            gate: department,
            status: action,
            comment: comment || "",
            sub_company_id: request.sub_company_id,
            target_site_id: request.target_site_id,
            globalStatus: request.status
        });

        res.status(200).json({ message: `Review logged successfully. Current request status: ${request.status}`, request });
    } catch (error) { 
        res.status(500).json({ message: "Error compiling admin gate checklist evaluations", error: error.message }); 
    }
};
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 🟢 TIER 3: HEAD OFFICE APPROVAL GATE (ASSIGN SUB_ID & CREATE PROFILE)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
const processHeadOfficeApproval = async (req, res) => {
    try {
        const { requestId, action, subcon_id, comment } = req.body; // action: "Approved" / "Rejected"

        if (!requestId || !action) {
            return res.status(400).json({ message: "Request ID and Decision Action parameters are mandatory entries." });
        }

        const request = await MobilizationRequest.findById(requestId)
            .populate("designation_id", "title risk_level")
            .populate("target_site_id", "site_name location site_code")
            .populate("sub_company_id", "supplier_name registration_number contact_email");
        if (!request) return res.status(404).json({ message: "Mobilization application record not found." });
        if (!requestMatchesUserScope(req.user, request)) {
            return res.status(403).json({ message: "This request is outside your assigned scope." });
        }
        if (request.status !== "Pending HO Approval") return res.status(400).json({ message: "This application is not pending Head Office authorization tracks." });

        // Handle structural drop cascade from HO level execution buttons
        if (action === "Rejected") {
            request.status = "Rejected";
            request.rejection_remarks = comment || "Application package rejected by Head Office administration.";
            request.submission_history.push({ action: "HO Rejected", by_user: req.user.id, timestamp: new Date().toISOString(), notes: "Rejected at Head Office level dashboard." });
            await request.save();

            broadcastGateEvent("gate:updated", {
                requestId: request._id,
                employee_name: request.employee_name,
                gate: "HO",
                status: "Rejected",
                comment: request.rejection_remarks,
                sub_company_id: request.sub_company_id,
                target_site_id: request.target_site_id,
                globalStatus: "Rejected"
            });

            return res.status(200).json({ message: "Application rejected by Head Office successfully.", request });
        }

        if (!subcon_id) {
            return res.status(400).json({ message: "Subcon ID assignment allocation is required to execute Head Office clearance approvals." });
        }

        const cleanSubconId = subcon_id.trim().toUpperCase();

        // Check for unique index collisions on the Subcon ID tracking field before creating documents
        const subconIdCollision = await SubcontractorEmployee.findOne({ subcon_id: cleanSubconId });
        if (subconIdCollision) {
            return res.status(400).json({ message: `Authorization Blocked! Subcon ID '${cleanSubconId}' is already active on another worker record.` });
        }

        // Final Head Office approval is the terminal gate: once the Subcon ID is issued, the request is considered approved.
        request.status = "Approved";
        request.subcon_id = cleanSubconId;

        // Deactivate older deployments mapping to this worker's Civil ID to keep location history clean
        await SubcontractorEmployee.updateMany(
            { civil_id: request.civil_id },
            { $set: { employment_status: "Inactive" } }
        );

        const toDateString = (value) => {
            if (!value) return '';
            const date = value instanceof Date ? value : new Date(value);
            if (Number.isNaN(date.getTime())) return '';
            return date.toISOString().split('T')[0];
        };

        // AUTOMATION PIPELINE TRIGGER: Compile and create the live active profile document in subcontractor_employees
        const activeEmployeeProfile = new SubcontractorEmployee({
            subcon_id: cleanSubconId,
            mobilization_request_id: request._id,
            civil_id: request.civil_id,
            employee_name: request.employee_name,
            nationality: request.nationality,
            dob: toDateString(request.dob),
            mobile_number: request.mobile_number,
            designation_id: request.designation_id,
            civil_expire: toDateString(request.civil_expire),
            accommodation_type: request.accommodation_type,
            current_site_id: request.target_site_id,
            supplier_id: request.sub_company_id, // Links subcon ID straight to the supplier
            sponsor_company: request.sponsor_company,
            employment_status: "Pending Allocation", // Stays locked until lodging check-in completes in Tier 4
            final_hse_doc_url: request.hse_file_url,
            final_medic_doc_url: request.medical_file_url,
            history: [{ event_type: "Profile Provisioned", from_state: "N/A", to_state: "Pending Allocation", authorized_by: req.user.id, date: new Date().toISOString(), notes: `Head Office issued validation clearance. Assigned Subcon ID token: ${cleanSubconId}.` }]
        });

        await activeEmployeeProfile.save();
        
        request.submission_history.push({ action: "HO Approved", by_user: req.user.id, timestamp: new Date().toISOString(), notes: `Head Office clearance validation success. Issued final Subcon ID: ${cleanSubconId}. Document retention window started: 10 days before file purge.` });
        await request.save();

        const requestFiles = [request.medical_file_url, request.hse_file_url, request.wqt_file_url].filter(Boolean);
        // Pass request._id so purgeFileUrls + purgeScheduledAt are persisted for the hourly DB sweep
        scheduleDocumentRetentionPurge(requestFiles, 10, request._id);

        const supplierEmail = request.sub_company_id && request.sub_company_id.contact_email
            ? request.sub_company_id.contact_email
            : (request.sub_company_id && request.sub_company_id.toString ? request.sub_company_id.toString() : "N/A");

        const finalEmailBody = buildApprovalEmailBody(request, supplierEmail);

        broadcastGateEvent("gate:updated", {
            requestId: request._id,
            employee_name: request.employee_name,
            gate: "HO",
            status: "Approved",
            subcon_id: cleanSubconId,
            sub_company_id: request.sub_company_id,
            target_site_id: request.target_site_id,
            globalStatus: "Approved"
        });

        res.status(200).json({
            message: "Head Office approval complete! Profile provisioned and dispatched to local camp admin grids.",
            request,
            approvalEmailBody: finalEmailBody,
            supplierEmail,
            approvedAt: new Date().toISOString()
        });
    } catch (error) {
        res.status(500).json({ message: "Error processing Head Office clearance gate execution", error: error.message });
    }
};
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 🟢 TIER 4: SITE ADMIN WORKSPACE CLOSURE (ROOM CHANNELS & DATES CHECK-IN)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
const allocateSiteAccommodation = async (req, res) => {
    try {
        const { requestId, room_number, joining_date } = req.body;
        // ... find your existing validation gate and query checks ...

        const request = await MobilizationRequest.findById(requestId);
        if (!request) return res.status(404).json({ message: "Mobilization request records not found." });
        if (!requestMatchesUserScope(req.user, request)) {
            return res.status(403).json({ message: "This request is outside your assigned scope." });
        }

        // Capture target file URL anchors prior to making state changes
        const temporaryFormFiles = [request.medical_file_url, request.hse_file_url, request.wqt_file_url];

        request.status = "Approved";
        request.room_number = room_number.trim();
        request.joining_date = new Date(joining_date);
        await request.save();

        const employee = await SubcontractorEmployee.findOne({ mobilization_request_id: request._id });
        if (employee) {
            employee.employment_status = "Active";
            employee.room_number = room_number.trim();
            employee.joining_date = new Date(joining_date);
            employee.mobilized_at = new Date();
            await employee.save();
        }

        // 🌟 AUTOMATED SYSTEM LIFECYCLE DISK PURGE: 
        // Bypasses active personnel files but completely drops evaluation form assets to optimize storage space!
        await purgeWorkforceBinaryFiles(temporaryFormFiles);

        res.status(200).json({ message: "Site workspace allocation success! Evaluation files purged from disk cleanly.", request });
    } catch (error) { res.status(500).json({ error: error.message }); }
};

const getPendingMedicRequests = async (req, res) => {
    try {
        const siteContextId = req.user.site_id || req.user.siteId;

        const queryFilter = {
            status: { $in: ["Under Review", "Pending HO Approval", "Pending Site Admin", "Approved"] },
            medical_status: { $in: ["Pending", "Approved", "Resubmit"] }
        };

        if (!isGlobalScope(req.user)) {
            if (!siteContextId) return res.status(400).json({ message: "Access Denied! Missing Site ID allocation link." });
            queryFilter.target_site_id = { $in: await getReviewTargetSiteIds("Medic", siteContextId) };
        }

        const pendingQueue = await MobilizationRequest.find(queryFilter)
            .populate("designation_id", "title risk_level")
            .populate("target_site_id", "site_name location site_code")
            .populate("sub_company_id", "supplier_name registration_number")
            .sort({ urgency: -1, createdAt: -1 });

        res.status(200).json({ count: pendingQueue.length, requests: pendingQueue });
    } catch (error) {
        res.status(500).json({ message: "Error reading clinical queue", error: error.message });
    }
};

const getPendingHseRequests = async (req, res) => {
    try {
        const siteContextId = req.user.site_id || req.user.siteId;

        const queryFilter = {
            status: { $in: ["Under Review", "Pending HO Approval", "Pending Site Admin", "Approved"] },
            hse_status: { $in: ["Pending", "Approved", "Resubmit"] }
        };

        if (!isGlobalScope(req.user)) {
            if (!siteContextId) return res.status(400).json({ message: "Access Denied! Missing Site ID allocation link." });
            queryFilter.target_site_id = { $in: await getReviewTargetSiteIds("HSE", siteContextId) };
        }

        const pendingQueue = await MobilizationRequest.find(queryFilter)
            .populate("designation_id", "title risk_level")
            .populate("target_site_id", "site_name location site_code")
            .populate("sub_company_id", "supplier_name registration_number")
            .sort({ urgency: -1, createdAt: -1 });

        res.status(200).json({ count: pendingQueue.length, requests: pendingQueue });
    } catch (error) {
        res.status(500).json({ message: "Error reading HSE queue", error: error.message });
    }
};

const getHeadOfficeQueue = async (req, res) => {
    try {
        let filter = {};
        if (req.user.scopeType === "site") {
            if (!req.user.site_id) return res.status(403).json({ message: "Assigned site context is missing." });
            filter.target_site_id = req.user.site_id;
        } else if (req.user.scopeType === "supplier") {
            const supplierId = req.user.supplier_id || req.user.supplierId;
            if (!supplierId) return res.status(403).json({ message: "Assigned supplier context is missing." });
            filter.sub_company_id = supplierId;
        }
        const queue = await MobilizationRequest.find(filter)
            .populate("designation_id", "title risk_level")
            .populate("target_site_id", "site_name location site_code")
            .populate("sub_company_id", "supplier_name registration_number contact_email")
            .sort({ updatedAt: -1 });

        const inProcess = queue.filter(item => !["Approved", "Rejected", "Cancelled"].includes(item.status));
        const completed = queue.filter(item => ["Approved", "Rejected", "Cancelled"].includes(item.status));

        res.status(200).json({
            count: queue.length,
            pendingCount: inProcess.length,
            completedCount: completed.length,
            requests: queue
        });
    } catch (error) {
        res.status(500).json({ message: "Error reading Head Office approval queue", error: error.message });
    }
};

// 2. PROCESS CLINICAL VERDICT: UPDATE EXPLICIT MOVEMENT GATE ATTRIBUTES
const evaluateMedicRequest = async (req, res) => {
    try {
        const { requestId, decision, comments } = req.body;

        if (!requestId || !decision || !comments) {
            return res.status(400).json({ message: "Target Request ID tracking index, evaluation decision, and clinical review notes are mandatory." });
        }

        const targetRequest = await MobilizationRequest.findById(requestId);
        if (!targetRequest) {
            return res.status(404).json({ message: "Workforce mobilization tracking packet not found in system databases." });
        }
        if (req.user.scopeType === "site" && !await isReviewerAssignedToRequest(
            "Medic",
            req.user.site_id || req.user.siteId,
            targetRequest.target_site_id
        )) {
            return res.status(403).json({ message: "This request is not routed to your assigned Medic review site." });
        }

        // Prevent structural modifications if it already reached a finalized terminal state
        if (targetRequest.status === "Approved" || targetRequest.status === "Cancelled") {
            return res.status(400).json({ message: `Transaction Blocked! Packet is already in a terminal state (${targetRequest.status}).` });
        }

        // 🌟 THE UPGRADE ARCHITECTURE: Update fields based on explicit decision inputs
        if (decision === "Approved") {
            // Medical gate locks to Approved! Universal status stays "Under Review" so it populates the HSE safety queue natively
            targetRequest.medical_status = "Approved";
            targetRequest.medical_comment = `MEDICAL PASSED: ${comments.trim()}`;
            
            // Check if all other gates are also approved before advancing global lifecycle
            if (targetRequest.hse_status === "Approved" && (targetRequest.wqt_status === "Approved" || targetRequest.wqt_status === "Not Required")) {
                targetRequest.status = "Pending HO Approval";
            } else {
                targetRequest.status = "Under Review";
            }
        } else if (decision === "Resubmit for Medic") {
            // 🌟 ARCHITECTURAL FIX ALIGNED WITH YOUR ENUM:
            // 1. Mark the individual Medical gate field as "Resubmit"
            targetRequest.medical_status = "Resubmit";
            
            // 2. Keep the global status as "Under Review" so it perfectly matches your active schema enum options arrays!
            targetRequest.status = "Under Review"; 
            
            targetRequest.medical_comment = `MEDICAL REJECTED: ${comments.trim()}`;
        } else if (decision === "Rejected") {
            targetRequest.medical_status = "Pending";
            targetRequest.status = "Rejected";
            targetRequest.rejection_remarks = comments.trim();
            targetRequest.medical_comment = `APPLICATION REJECTED: ${comments.trim()}`;
        }

        // Log transaction snapshot inside historical tracking history array maps
        targetRequest.submission_history.push({
            action: decision,
            by_user: req.user.id || req.user.userid || "Site Clinic Console",
            timestamp: new Date().toISOString(),
            notes: `Medical tier evaluation logged: ${decision}. Notes: ${comments.trim()}`
        });

        await targetRequest.save();

        broadcastGateEvent("gate:updated", {
            requestId: targetRequest._id,
            employee_name: targetRequest.employee_name,
            gate: "Medic",
            status: decision,
            comment: comments.trim(),
            sub_company_id: targetRequest.sub_company_id,
            target_site_id: targetRequest.target_site_id,
            globalStatus: targetRequest.status
        });

        res.status(200).json({ message: "Clinical evaluation review verdict saved and logged successfully!", request: targetRequest });

    } catch (error) {
        console.error("FATAL ERROR IN MEDIC EVALUATION CONTROLLER:", error);
        res.status(500).json({ message: "Error compiling clinical evaluation transaction overrides", error: error.message });
    }
};

// 3. BATCH APPROVE COMPLIANCE DOCUMENTS FOR MULTIPLE WORKERS CONCURRENTLY
const batchApproveRequests = async (req, res) => {
    try {
        const { requestIds, department, comment } = req.body;

        if (!Array.isArray(requestIds) || !requestIds.length) {
            return res.status(400).json({ message: "An array of requestIds is mandatory for batch approval." });
        }

        const validDepartment = ["Medic", "HSE", "WQT_Team"].includes(department);
        if (!validDepartment) {
            return res.status(400).json({ message: "Valid department ('Medic', 'HSE', or 'WQT_Team') is required." });
        }

        if (req.user.role === "SITE_HSE" && department === "Medic") {
            return res.status(403).json({ message: "Access denied! HSE officers cannot batch-approve Medical gate." });
        }
        if (req.user.role === "SITE_MEDIC" && department !== "Medic") {
            return res.status(403).json({ message: "Access denied! Site Medics can only batch-approve Medical gate." });
        }
        if (req.user.isCustomRole) {
            const pageKey = department === "Medic" ? "medical-review" : "hse-review";
            if (!hasScopedPageAction(req.user, pageKey, "edit")) {
                return res.status(403).json({ message: "Your role does not have permission for this review department." });
            }
        }

        const validIds = requestIds.filter(id => mongoose.Types.ObjectId.isValid(id));
        if (!validIds.length) {
            return res.status(400).json({ message: "No valid request IDs provided." });
        }

        const requests = await MobilizationRequest.find({
            _id: { $in: validIds },
            status: "Under Review"
        }).populate("designation_id", "title");

        if (!requests.length) {
            return res.status(404).json({ message: "No pending requests found matching the provided IDs." });
        }
        if (req.user.scopeType === "site") {
            const reviewDepartment = department === "Medic" ? "Medic" : "HSE";
            const assignedRequests = await Promise.all(requests.map(request => isReviewerAssignedToRequest(
                reviewDepartment,
                req.user.site_id || req.user.siteId,
                request.target_site_id
            )));
            if (assignedRequests.some(isAssigned => !isAssigned)) {
                return res.status(403).json({ message: "One or more requests are not routed to your assigned review site." });
            }
        }

        const approvedRequests = [];
        const reviewerId = req.user.id || req.user.userid || "Review Deck";

        for (const request of requests) {
            let logNotes = `${department} Batch Approval logged. Comments: ${comment || 'Batch approved in queue pass'}`;

            if (department === "Medic") {
                request.medical_status = "Approved";
                request.medical_comment = comment || "Batch approved by Site Medic";
            } else if (department === "HSE") {
                request.hse_status = "Approved";
                request.hse_comment = comment || "Batch approved by Site HSE Unit";
            } else if (department === "WQT_Team") {
                request.wqt_status = "Approved";
                request.wqt_comment = comment || "Batch approved by Welder Review Team";
            }

            const isMedicReady = request.medical_status === "Approved";
            const isHseReady = request.hse_status === "Approved";
            const isWelderTrade = request.designation_id && request.designation_id.title && request.designation_id.title.toLowerCase().includes("welder");
            const isWqtReady = !isWelderTrade || request.wqt_status === "Approved" || request.wqt_status === "Not Required";

            if (isMedicReady && isHseReady && isWqtReady) {
                request.status = "Pending HO Approval";
                logNotes += " -> 3-Way Site Review Sequence Cleared: Advanced to Head Office Dashboard.";
            }

            request.submission_history.push({
                action: "Approved",
                by_user: reviewerId,
                timestamp: new Date().toISOString(),
                notes: logNotes
            });

            await request.save();
            approvedRequests.push(request._id);
        }

        res.status(200).json({
            message: `Successfully batch approved ${approvedRequests.length} request(s).`,
            count: approvedRequests.length,
            approvedIds: approvedRequests
        });
    } catch (error) {
        console.error("Batch approve error:", error);
        res.status(500).json({ message: "Error executing batch approval.", error: error.message });
    }
};

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 🟢 TIER 3 HELPER: AUTO-GENERATE SUBCON ID (SAS-<SITECODE>-<YEAR>-<4DIGIT>)
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
const generateSubconId = async (req, res) => {
    try {
        const targetId = req.params.id;
        let siteCode = req.query.site_code || req.body?.site_code || null;
        let requestDoc = null;

        if (targetId && mongoose.Types.ObjectId.isValid(targetId)) {
            requestDoc = await MobilizationRequest.findById(targetId).populate("target_site_id", "site_name site_code");
            if (requestDoc && !requestMatchesUserScope(req.user, requestDoc)) {
                return res.status(403).json({ message: "This request is outside your assigned scope." });
            }
            if (requestDoc && requestDoc.target_site_id && requestDoc.target_site_id.site_code) {
                siteCode = requestDoc.target_site_id.site_code;
            }
        } else if (targetId && typeof targetId === "string" && targetId.trim().length > 0 && !siteCode) {
            siteCode = targetId.trim();
        }

        if (!isGlobalScope(req.user) && !requestDoc) {
            return res.status(403).json({ message: "A request within your assigned scope is required." });
        }

        // Clean and sanitize site code
        let cleanSiteCode = siteCode ? String(siteCode).trim().toUpperCase().replace(/[^A-Z0-9]/g, '') : "";
        if (!cleanSiteCode) cleanSiteCode = "SAS01";

        const currentYear = new Date().getFullYear();
        const prefix = `SAS-${cleanSiteCode}-${currentYear}-`;
        const regex = new RegExp(`^SAS-${cleanSiteCode}-${currentYear}-(\\d{4})$`, 'i');

        // Search both SubcontractorEmployee and MobilizationRequest collections for matching IDs
        const [existingEmployees, existingRequests] = await Promise.all([
            SubcontractorEmployee.find({ subcon_id: regex }).select("subcon_id"),
            MobilizationRequest.find({ subcon_id: regex }).select("subcon_id")
        ]);

        let maxSeq = 0;
        const parseSeq = (id) => {
            if (!id) return;
            const match = id.match(/-(\d{4})$/);
            if (match && match[1]) {
                const seq = parseInt(match[1], 10);
                if (!isNaN(seq) && seq > maxSeq) {
                    maxSeq = seq;
                }
            }
        };

        existingEmployees.forEach(emp => parseSeq(emp.subcon_id));
        existingRequests.forEach(reqItem => parseSeq(reqItem.subcon_id));

        let nextSeq = maxSeq + 1;
        let candidateId = `${prefix}${String(nextSeq).padStart(4, '0')}`;

        // Ensure no collision in database
        while (
            await SubcontractorEmployee.exists({ subcon_id: candidateId }) ||
            await MobilizationRequest.exists({ subcon_id: candidateId, _id: { $ne: requestDoc?._id } })
        ) {
            nextSeq++;
            candidateId = `${prefix}${String(nextSeq).padStart(4, '0')}`;
        }

        return res.status(200).json({
            success: true,
            subcon_id: candidateId,
            site_code: cleanSiteCode,
            year: currentYear,
            sequence: nextSeq
        });
    } catch (error) {
        console.error("Generate Subcon ID error:", error);
        return res.status(500).json({ message: "Failed to generate Subcon ID", error: error.message });
    }
};

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 🟢 TIER 3 HELPER: CHECK CIVIL ID ACTIVE DEPLOYMENT AT OTHER SITES
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
const checkCivilIdActiveDeployment = async (req, res) => {
    try {
        const idParam = req.params.id;
        let civilId = req.query.civil_id || null;
        let targetSiteId = null;
        let targetSiteName = null;
        let targetSiteCode = null;

        if (idParam && mongoose.Types.ObjectId.isValid(idParam)) {
            const reqDoc = await MobilizationRequest.findById(idParam).populate("target_site_id", "site_name site_code location");
            if (reqDoc) {
                if (!requestMatchesUserScope(req.user, reqDoc)) {
                    return res.status(403).json({ message: "This request is outside your assigned scope." });
                }
                civilId = reqDoc.civil_id;
                if (reqDoc.target_site_id) {
                    targetSiteId = reqDoc.target_site_id._id ? reqDoc.target_site_id._id.toString() : null;
                    targetSiteName = reqDoc.target_site_id.site_name;
                    targetSiteCode = reqDoc.target_site_id.site_code;
                }
            }
        } else if (idParam && typeof idParam === "string") {
            civilId = idParam.trim();
        }

        if (!civilId) {
            return res.status(400).json({ message: "Civil ID or valid request ID reference is required." });
        }

        const employeeFilter = {
            civil_id: civilId.trim(),
            employment_status: "Active"
        };
        if (req.user.scopeType === "site") employeeFilter.current_site_id = req.user.site_id;
        if (req.user.scopeType === "supplier") employeeFilter.supplier_id = req.user.supplier_id || req.user.supplierId;
        const activeEmployees = await SubcontractorEmployee.find(employeeFilter)
        .populate("current_site_id", "site_name site_code location")
        .populate("supplier_id", "supplier_name");

        const activeDeployments = activeEmployees.map(emp => {
            const site = emp.current_site_id || {};
            const isDifferentSite = targetSiteId ? (site._id && site._id.toString() !== targetSiteId) : true;
            return {
                employee_id: emp._id,
                subcon_id: emp.subcon_id,
                employee_name: emp.employee_name,
                civil_id: emp.civil_id,
                employment_status: emp.employment_status,
                site_id: site._id || null,
                site_name: site.site_name || "Unknown Site",
                site_code: site.site_code || "N/A",
                location: site.location || "N/A",
                is_different_site: isDifferentSite,
                supplier_name: emp.supplier_id ? emp.supplier_id.supplier_name : "N/A",
                mobilized_at: emp.mobilized_at,
                room_number: emp.room_number
            };
        });

        const conflictDeployments = activeDeployments.filter(d => d.is_different_site);
        const hasActiveConflict = conflictDeployments.length > 0;

        let warningMessage = null;
        if (hasActiveConflict) {
            const cSite = conflictDeployments[0].site_name;
            const cCode = conflictDeployments[0].site_code;
            const cSubcon = conflictDeployments[0].subcon_id;
            warningMessage = `HO ALERT: Civil ID ${civilId} is currently ACTIVE at site "${cSite}" (${cCode}) with Subcon ID [${cSubcon}]. Authorizing this packet will mark previous deployment Inactive and reallocate the worker to ${targetSiteName || 'the target site'}.`;
        }

        return res.status(200).json({
            success: true,
            civil_id: civilId,
            hasActiveDeployment: activeEmployees.length > 0,
            hasActiveConflict,
            conflictDeployments,
            activeDeployments,
            warningMessage
        });
    } catch (error) {
        console.error("Check active deployment error:", error);
        return res.status(500).json({ message: "Error checking active deployment status", error: error.message });
    }
};

module.exports = { 
    evaluateSiteComplianceDocs, 
    processHeadOfficeApproval, 
    allocateSiteAccommodation, 
    getPendingMedicRequests, 
    getPendingHseRequests, 
    getHeadOfficeQueue, 
    evaluateMedicRequest,
    batchApproveRequests,
    generateSubconId,
    checkCivilIdActiveDeployment
};
