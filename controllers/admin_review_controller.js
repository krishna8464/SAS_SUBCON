const MobilizationRequest = require("../models/mobilization_request");
const SubcontractorEmployee = require("../models/subcontractor_employee");
const mongoose = require("mongoose");
const { scheduleDocumentRetentionPurge } = require("../utils/document_purger");
const { broadcastGateEvent } = require("../utils/socket_service");
const { getReviewTargetSiteIds, isReviewerAssignedToRequest } = require("../utils/review_routing");
const { civilIdMatchRegex, normalizeCivilId } = require("../utils/civil_id");
const { transitionApplicationStage, getApplicationStageStart } = require("../utils/application_stage");
const { getSlaThresholdHours } = require("../utils/sla_service");
const {
    dispatchInAppNotification,
    notifyHeadOffice,
    notifyRequestReviewers,
    notifySupplier
} = require("../utils/notification_service");

const UNRESOLVED_DEPLOYMENT_STATUSES = ["Active", "Pending Allocation"];

function addSlaMetadata(requests) {
    const now = Date.now();
    const thresholdHours = getSlaThresholdHours();
    return requests.map(request => {
        const stageStart = getApplicationStageStart(request);
        const elapsedHours = stageStart && Number.isFinite(stageStart.getTime())
            ? Math.max(0, Math.floor((now - stageStart.getTime()) / 3600000))
            : null;
        const row = typeof request.toObject === "function" ? request.toObject() : { ...request };
        row.stage_wait_hours = elapsedHours;
        const activeStage = request.current_stage
            ? !["Active", "Closed"].includes(request.current_stage)
            : !["Approved", "Rejected", "Cancelled"].includes(request.status);
        row.sla_overdue = elapsedHours !== null && elapsedHours >= thresholdHours && activeStage;
        return row;
    });
}

function findUnresolvedCivilIdDeployments(civilId, requestId, subconId) {
    const filter = {
        civil_id: civilIdMatchRegex(civilId),
        employment_status: { $in: UNRESOLVED_DEPLOYMENT_STATUSES }
    };
    if (requestId) filter.mobilization_request_id = { $ne: requestId };
    if (subconId) filter.subcon_id = { $ne: subconId };
    return SubcontractorEmployee.find(filter)
        .populate("current_site_id", "site_name site_code location");
}

function findOtherOpenApplications(civilId, requestId) {
    return MobilizationRequest.find({
        civil_id: civilIdMatchRegex(civilId),
        _id: { $ne: requestId },
        status: { $in: ["Under Review", "Pending HO Approval", "Pending Site Admin", "Resubmit Required"] }
    })
        .select("employee_name status createdAt")
        .limit(5);
}

function getMissingRequiredReviews(request) {
    const missing = [];
    if (request.medical_status !== "Approved") missing.push("Medical");
    if (request.hse_status !== "Approved") missing.push("HSE");
    const designation = request.designation_id;
    const designationTitle = designation && (designation.title || "");
    if (/welder/i.test(designationTitle) && request.wqt_status !== "Approved") missing.push("WQT");
    return missing;
}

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
        ["Contract Company Email", supplierEmail || "N/A"],
        ["Employee Name", request.employee_name || "N/A"],
        ["Civil ID", request.civil_id || "N/A"],
        ["Nationality", request.nationality || "N/A"],
        ["Designation", request.designation_id && request.designation_id.title ? request.designation_id.title : "N/A"],
        ["Site", request.target_site_id && request.target_site_id.site_name ? request.target_site_id.site_name : "N/A"],
        ["Joining Date", request.joining_date ? new Date(request.joining_date).toLocaleDateString("en-GB") : "N/A"],
        ["Contract / Hiring Company", request.sub_company_id && request.sub_company_id.supplier_name ? request.sub_company_id.supplier_name : "N/A"],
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

        const reviewName = department === "Medic"
            ? "Medical"
            : department === "HSE"
                ? "Safety"
                : "Welder qualification";
        let logNotes = `${reviewName} review: ${action}. ${comment ? `Reviewer comment: ${comment}` : "No additional comment was provided."}`;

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
            request.rejection_remarks = comment || `Application rejected during the ${reviewName.toLowerCase()} review.`;
            transitionApplicationStage(request, "Closed");
            request.submission_history.push({ action, by_user: req.user.id, timestamp: new Date().toISOString(), notes: `Application rejected during the ${reviewName.toLowerCase()} review.` });
            await request.save();
            dispatchInAppNotification(
                notifySupplier(request, `request:${request._id}:review-rejected:${request.submission_history.length}`, "Application rejected", `${request.employee_name}: ${request.rejection_remarks}`),
                "review rejection"
            );
            return res.status(200).json({ message: "Application marked as Rejected successfully.", request });
        }

        if (action === "Approved") {
            const isMedicReady = request.medical_status === "Approved";
            const isHseReady = request.hse_status === "Approved";
            const isWelderTrade = request.designation_id && request.designation_id.title && request.designation_id.title.toLowerCase().includes("welder");
            const isWqtReady = !isWelderTrade || request.wqt_status === "Approved" || request.wqt_status === "Not Required";

            if (isMedicReady && isHseReady && isWqtReady) {
                request.status = "Pending HO Approval";
                logNotes += " All required reviews are complete. Sent to Head Office for final approval.";
            } else {
                logNotes += " This review is complete; other required reviews are still in progress.";
            }
        }

        if (action === "Resubmit") {
            transitionApplicationStage(request, "Supplier Resubmission");
        } else if (request.status === "Pending HO Approval") {
            transitionApplicationStage(request, "HO Approval");
        } else if (request.status !== "Rejected") {
            transitionApplicationStage(request, "Site Reviews");
        }

        if (action === "Resubmit") {
            request.status = "Under Review";
            logNotes += " A correction was requested. The application is waiting for updated documents.";
        }

        request.submission_history.push({ action, by_user: req.user.id, timestamp: new Date().toISOString(), notes: logNotes });
        await request.save();
        if (action === "Resubmit") {
            dispatchInAppNotification(
                notifySupplier(request, `request:${request._id}:review-resubmit:${request.submission_history.length}`, `${reviewName} document needs correction`, `${request.employee_name}: ${comment || `${reviewName} review requested a correction.`}`),
                "review resubmission"
            );
        } else {
            dispatchInAppNotification(
                notifySupplier(request, `request:${request._id}:review-update:${request.submission_history.length}`, `${reviewName} review updated`, `${request.employee_name}: ${comment || `${reviewName} review is ${action.toLowerCase()}.`}`),
                "review update"
            );
        }
        if (request.status === "Pending HO Approval") {
            dispatchInAppNotification(
                notifyHeadOffice(request, `request:${request._id}:ready-for-ho:${request.submission_history.length}`, "Application ready for HO approval", `${request.employee_name} has completed all required document reviews.`),
                "HO-ready application"
            );
        }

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
        const { requestId, action, subcon_id, comment, joining_date, civil_id_override_reason } = req.body;

        if (!requestId || !["Approved", "Rejected"].includes(action)) {
            return res.status(400).json({ message: "Choose whether to approve or reject this application." });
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
            transitionApplicationStage(request, "Closed");
            request.submission_history.push({ action: "HO Rejected", by_user: req.user.id, timestamp: new Date().toISOString(), notes: "Application rejected by Head Office." });
            await request.save();
            dispatchInAppNotification(
                notifySupplier(request, `request:${request._id}:ho-rejected:${request.submission_history.length}`, "Application rejected by Head Office", `${request.employee_name}: ${request.rejection_remarks}`),
                "HO rejection"
            );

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

        const missingReviews = getMissingRequiredReviews(request);
        if (missingReviews.length) {
            return res.status(409).json({
                message: `Subcon ID issuance is blocked until these reviews are approved: ${missingReviews.join(", ")}.`
            });
        }
        if (typeof joining_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(joining_date)) {
            return res.status(400).json({ message: "Enter a valid employee joining date before issuing the Subcon ID." });
        }
        const parsedJoiningDate = new Date(`${joining_date}T00:00:00.000Z`);
        if (Number.isNaN(parsedJoiningDate.getTime()) || parsedJoiningDate.toISOString().slice(0, 10) !== joining_date) {
            return res.status(400).json({ message: "Enter a valid employee joining date before issuing the Subcon ID." });
        }
        const approvalNote = typeof comment === "string" && comment.trim()
            ? comment.trim()
            : "Approved by Head Office Operations";
        if (approvalNote.length > 1000) {
            return res.status(400).json({ message: "The Head Office approval note must be 1,000 characters or fewer." });
        }

        const [unresolvedDeployments, otherOpenApplications] = await Promise.all([
            findUnresolvedCivilIdDeployments(request.civil_id, request._id, request.subcon_id),
            findOtherOpenApplications(request.civil_id, request._id)
        ]);
        const civilIdOverrideReason = typeof civil_id_override_reason === "string"
            ? civil_id_override_reason.trim()
            : "";
        if (civilIdOverrideReason.length > 1000) {
            return res.status(400).json({ message: "The Civil ID override explanation must be 1,000 characters or fewer." });
        }
        if (unresolvedDeployments.length && civilIdOverrideReason && civilIdOverrideReason.length < 10) {
            return res.status(400).json({ message: "The Civil ID override explanation must be at least 10 characters." });
        }
        if (unresolvedDeployments.length && !civilIdOverrideReason) {
            const existing = unresolvedDeployments[0];
            const existingSite = existing.current_site_id && existing.current_site_id.site_name
                ? ` at ${existing.current_site_id.site_name}`
                : "";
            const existingName = existing.employee_name || "A worker";
            return res.status(409).json({
                message: existing.employment_status === "Pending Allocation"
                    ? `${existingName} already has Subcon ID ${existing.subcon_id || "N/A"} but its legacy profile is missing the joining date${existingSite}. Complete or demobilize that profile in Site Management, or enter an HO override reason to continue anyway.`
                    : `${existingName} already has active Subcon ID ${existing.subcon_id || "N/A"}${existingSite}. Demobilize that profile in Site Management, or enter an HO override reason to continue anyway.`
            });
        }
        if (otherOpenApplications.length) {
            return res.status(409).json({
                message: `Another application for this Civil ID is still ${otherOpenApplications[0].status}. Resolve or withdraw that application before issuing a new Subcon ID.`
            });
        }

        if (!subcon_id) {
            return res.status(400).json({ message: "Enter or generate a Subcon ID before approving this application." });
        }

        const cleanSubconId = subcon_id.trim().toUpperCase();

        // Check for unique index collisions on the Subcon ID tracking field before creating documents
        const [subconIdCollision, requestIdCollision] = await Promise.all([
            SubcontractorEmployee.findOne({ subcon_id: cleanSubconId }),
            MobilizationRequest.findOne({ subcon_id: cleanSubconId, _id: { $ne: request._id } })
        ]);
        if (subconIdCollision || requestIdCollision) {
            return res.status(400).json({ message: "That Subcon ID is already assigned. Generate or enter a different ID." });
        }

        // Final Head Office approval is the terminal gate: once the Subcon ID is issued, the request is considered approved.
        const profileActivatedAt = new Date();
        request.status = "Approved";
        request.subcon_id = cleanSubconId;
        request.joining_date = parsedJoiningDate;
        transitionApplicationStage(request, "Active", profileActivatedAt);

        const toDateString = (value) => {
            if (!value) return '';
            const date = value instanceof Date ? value : new Date(value);
            if (Number.isNaN(date.getTime())) return '';
            return date.toISOString().split('T')[0];
        };

        // AUTOMATION PIPELINE TRIGGER: Compile and create the live active profile document in subcontractor_employees
        const profileHistory = [{
            event_type: "Profile Activated",
            from_state: "N/A",
            to_state: "Active",
            authorized_by: req.user.id,
            date: profileActivatedAt.toISOString(),
            notes: `Head Office issued Subcon ID ${cleanSubconId} and recorded joining date ${joining_date}. Employee activated; room or bed assignment is not required.`
        }];
        if (unresolvedDeployments.length && civilIdOverrideReason) {
            const existingIds = unresolvedDeployments.map(existing => existing.subcon_id || "N/A").join(", ");
            profileHistory.push({
                event_type: "Civil ID Override",
                from_state: "Existing Civil ID assignment",
                to_state: "New profile provisioned",
                authorized_by: req.user.id,
                date: new Date().toISOString(),
                notes: `HO proceeded despite existing Subcon ID(s) ${existingIds}. Reason: ${civilIdOverrideReason}`
            });
        }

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
            joining_date: parsedJoiningDate,
            employment_status: "Active",
            mobilized_at: profileActivatedAt,
            final_hse_doc_url: request.hse_file_url,
            final_medic_doc_url: request.medical_file_url,
            history: profileHistory
        });

        await activeEmployeeProfile.save();
        
        if (unresolvedDeployments.length && civilIdOverrideReason) {
            request.submission_history.push({
                action: "Civil ID Conflict Override",
                by_user: req.user.id,
                timestamp: new Date().toISOString(),
                notes: `HO approved a new profile while existing Subcon ID(s) ${unresolvedDeployments.map(existing => existing.subcon_id || "N/A").join(", ")} remain assigned. Override reason: ${civilIdOverrideReason}`
            });
        }
        request.submission_history.push({ action: "HO Approved", by_user: req.user.id, timestamp: profileActivatedAt.toISOString(), notes: `Head Office approved the application, issued Subcon ID ${cleanSubconId}, recorded joining date ${joining_date}, and activated the employee. Approval note: ${approvalNote}. Uploaded documents will be kept for 10 days after approval.` });
        await request.save();
        dispatchInAppNotification(
            notifySupplier(request, `request:${request._id}:ho-approved:${request.submission_history.length}`, "Worker profile active", `${request.employee_name}: Subcon ID ${cleanSubconId} was issued, joining date ${joining_date} was recorded, and the employee profile is Active.`),
            "HO approval"
        );

        const requestFiles = [...new Set([
            request.medical_file_url,
            request.hse_file_url,
            request.wqt_file_url,
            ...(Array.isArray(request.document_history) ? request.document_history.map(item => item.file_url) : [])
        ].filter(Boolean))];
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
            message: "Head Office approval complete. The employee is Active with the issued Subcon ID and joining date; no room assignment is required.",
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
        const { requestId, joining_date } = req.body;
        if (!mongoose.Types.ObjectId.isValid(String(requestId || ""))) {
            return res.status(400).json({ message: "Choose a valid worker application." });
        }
        if (typeof joining_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(joining_date)) {
            return res.status(400).json({ message: "Enter a valid employee joining date." });
        }
        const requestedJoiningDate = new Date(`${joining_date}T00:00:00.000Z`);
        if (Number.isNaN(requestedJoiningDate.getTime()) || requestedJoiningDate.toISOString().slice(0, 10) !== joining_date) {
            return res.status(400).json({ message: "Enter a valid employee joining date." });
        }
        const request = await MobilizationRequest.findById(requestId);
        if (!request) return res.status(404).json({ message: "Mobilization request records not found." });
        if (!requestMatchesUserScope(req.user, request)) {
            return res.status(403).json({ message: "This request is outside your assigned scope." });
        }
        const employee = await SubcontractorEmployee.findOne({ mobilization_request_id: request._id });
        if (!employee) {
            return res.status(404).json({ message: "The employee profile for this application was not found." });
        }
        if (employee.employment_status !== "Pending Allocation") {
            return res.status(409).json({ message: "Only legacy profiles missing activation details can be completed here." });
        }

        const existingJoiningDate = request.joining_date || employee.joining_date;
        let finalJoiningDate = requestedJoiningDate;
        if (existingJoiningDate) {
            const recordedDate = new Date(existingJoiningDate);
            if (Number.isNaN(recordedDate.getTime())) {
                return res.status(409).json({ message: "The recorded joining date is invalid. An authorized user must correct it before activation." });
            }
            if (requestedJoiningDate.toISOString().slice(0, 10) !== recordedDate.toISOString().slice(0, 10)) {
                return res.status(409).json({ message: "The joining date is already recorded and cannot be changed during legacy activation." });
            }
            finalJoiningDate = recordedDate;
        }

        const actorId = req.user.id || req.user.userid;
        const actorName = req.user.name || req.user.role || "Site Management";
        const activationDate = new Date();
        employee.employment_status = "Active";
        employee.joining_date = finalJoiningDate;
        employee.mobilized_at = activationDate;
        if (!Array.isArray(employee.history)) employee.history = [];
        employee.history.push({
            event_type: "Profile Activated",
            from_state: "Pending Allocation",
            to_state: "Active",
            authorized_by: actorId,
            date: activationDate.toISOString(),
            notes: `Legacy profile activated by ${actorName}. Joining date: ${finalJoiningDate.toISOString().slice(0, 10)}. Room or bed assignment is not required.`
        });

        request.status = "Approved";
        request.joining_date = finalJoiningDate;
        transitionApplicationStage(request, "Active", activationDate);
        if (!Array.isArray(request.submission_history)) request.submission_history = [];
        request.submission_history.push({
            action: "Profile Activated",
            by_user: actorId,
            timestamp: activationDate.toISOString(),
            notes: `Legacy profile activated by ${actorName}. Joining date: ${finalJoiningDate.toISOString().slice(0, 10)}. No room or bed assignment is required.`
        });

        await employee.save();
        await request.save();
        dispatchInAppNotification(
            notifySupplier(request, `request:${request._id}:profile-activated:${request.submission_history.length}`, "Worker profile activated", `${request.employee_name} is now Active with the recorded joining date.`),
            "legacy profile activation"
        );

        res.status(200).json({
            message: "The employee profile is now Active. No room or bed assignment is required.",
            request,
            employee
        });
    } catch (error) {
        console.error("Legacy profile activation failed:", error);
        res.status(500).json({ message: "We couldn't activate this legacy profile. Please try again." });
    }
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

        res.status(200).json({
            count: pendingQueue.length,
            slaThresholdHours: getSlaThresholdHours(),
            requests: addSlaMetadata(pendingQueue)
        });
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

        res.status(200).json({
            count: pendingQueue.length,
            slaThresholdHours: getSlaThresholdHours(),
            requests: addSlaMetadata(pendingQueue)
        });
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

        let queueRows = queue;
        if (isGlobalScope(req.user) && queue.length) {
            const activeQueueItems = queue.filter(item => !["Approved", "Rejected", "Cancelled"].includes(item.status));
            const civilIdPatterns = [...new Set(activeQueueItems
                .map(item => normalizeCivilId(item.civil_id))
                .filter(Boolean))].map(civilIdMatchRegex);
            if (civilIdPatterns.length) {
                const [unresolvedWorkers, openApplications] = await Promise.all([
                    SubcontractorEmployee.find({
                        $or: civilIdPatterns.map(pattern => ({ civil_id: pattern })),
                        employment_status: { $in: UNRESOLVED_DEPLOYMENT_STATUSES }
                    })
                        .select("civil_id subcon_id employment_status current_site_id mobilization_request_id")
                        .populate("current_site_id", "site_name site_code"),
                    MobilizationRequest.find({
                        $or: civilIdPatterns.map(pattern => ({ civil_id: pattern })),
                        status: { $in: ["Under Review", "Pending HO Approval", "Pending Site Admin", "Resubmit Required"] }
                    }).select("civil_id status")
                ]);

                queueRows = queue.map(item => {
                    const itemId = String(item._id);
                    const row = item.toObject();
                    if (["Approved", "Rejected", "Cancelled"].includes(item.status)) {
                        row.civil_id_conflicts = [];
                        return row;
                    }
                    const matchingWorkers = unresolvedWorkers
                        .filter(worker => normalizeCivilId(worker.civil_id) === normalizeCivilId(item.civil_id)
                            && String(worker.mobilization_request_id || "") !== itemId
                            && (!item.subcon_id || String(worker.subcon_id) !== String(item.subcon_id)))
                        .map(worker => ({
                            type: "worker",
                            status: worker.employment_status,
                            subcon_id: worker.subcon_id,
                            site_name: worker.current_site_id && worker.current_site_id.site_name
                        }));
                    const matchingApplications = openApplications
                        .filter(application => normalizeCivilId(application.civil_id) === normalizeCivilId(item.civil_id)
                            && String(application._id) !== itemId)
                        .map(application => ({ type: "application", status: application.status }));
                    row.civil_id_conflicts = [...matchingWorkers, ...matchingApplications];
                    return row;
                });
                queueRows.filter(item => item.civil_id_conflicts && item.civil_id_conflicts.length)
                    .forEach(item => {
                        const conflictKey = item.civil_id_conflicts
                            .map(conflict => `${conflict.type}-${conflict.subcon_id || conflict.status}`)
                            .sort()
                            .join("|");
                        dispatchInAppNotification(
                            notifyHeadOffice(
                                item,
                                `request:${item._id}:civil-id-conflict:${conflictKey}`,
                                "Civil ID conflict needs review",
                                `${item.employee_name} has ${item.civil_id_conflicts.length} matching active profile(s) or open application(s). Review before issuing a Subcon ID.`
                            ),
                            "Civil ID conflict"
                        );
                    });
            }
        }

        const inProcess = queueRows.filter(item => !["Approved", "Rejected", "Cancelled"].includes(item.status));
        const completed = queueRows.filter(item => ["Approved", "Rejected", "Cancelled"].includes(item.status));

        res.status(200).json({
            count: queue.length,
            pendingCount: inProcess.length,
            completedCount: completed.length,
            slaThresholdHours: getSlaThresholdHours(),
            requests: addSlaMetadata(queueRows)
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
            targetRequest.medical_comment = comments.trim();
            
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
            
            targetRequest.medical_comment = comments.trim();
        } else if (decision === "Rejected") {
            targetRequest.medical_status = "Pending";
            targetRequest.status = "Rejected";
            targetRequest.rejection_remarks = comments.trim();
            targetRequest.medical_comment = comments.trim();
        }
        if (decision === "Resubmit for Medic") {
            transitionApplicationStage(targetRequest, "Supplier Resubmission");
        } else if (decision === "Rejected") {
            transitionApplicationStage(targetRequest, "Closed");
        } else if (targetRequest.status === "Pending HO Approval") {
            transitionApplicationStage(targetRequest, "HO Approval");
        } else {
            transitionApplicationStage(targetRequest, "Site Reviews");
        }

        // Log transaction snapshot inside historical tracking history array maps
        targetRequest.submission_history.push({
            action: decision,
            by_user: req.user.id || req.user.userid || "Site Clinic Console",
            timestamp: new Date().toISOString(),
            notes: `Medical review ${decision === "Approved" ? "approved" : decision === "Resubmit for Medic" ? "requested a correction" : "rejected"}.${comments.trim() ? ` Reviewer comment: ${comments.trim()}` : ""}`
        });

        await targetRequest.save();
        dispatchInAppNotification(
            notifySupplier(targetRequest, `request:${targetRequest._id}:medic-review:${targetRequest.submission_history.length}`, decision === "Resubmit for Medic" ? "Medical document needs correction" : "Medical review updated", `${targetRequest.employee_name}: ${comments.trim()}`),
            "Medic review"
        );
        if (targetRequest.status === "Pending HO Approval") {
            dispatchInAppNotification(
                notifyHeadOffice(targetRequest, `request:${targetRequest._id}:ready-for-ho:${targetRequest.submission_history.length}`, "Application ready for HO approval", `${targetRequest.employee_name} has completed all required document reviews.`),
                "Medic review HO-ready"
            );
        }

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
            return res.status(400).json({ message: "Choose Medical, Safety, or Welder Qualification review." });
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
                transitionApplicationStage(request, "HO Approval");
                logNotes += " -> 3-Way Site Review Sequence Cleared: Advanced to Head Office Dashboard.";
            }

            request.submission_history.push({
                action: "Approved",
                by_user: reviewerId,
                timestamp: new Date().toISOString(),
                notes: logNotes
            });

            await request.save();
            dispatchInAppNotification(
                notifySupplier(request, `request:${request._id}:batch-review:${request.submission_history.length}`, "Document review updated", `${request.employee_name}: ${department} review was approved.`),
                "batch review"
            );
            if (request.status === "Pending HO Approval") {
                dispatchInAppNotification(
                    notifyHeadOffice(request, `request:${request._id}:ready-for-ho:${request.submission_history.length}`, "Application ready for HO approval", `${request.employee_name} has completed all required document reviews.`),
                    "batch HO-ready application"
                );
            }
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
            requestDoc = await MobilizationRequest.findById(targetId)
                .populate("target_site_id", "site_name site_code")
                .populate("designation_id", "title");
            if (requestDoc && !requestMatchesUserScope(req.user, requestDoc)) {
                return res.status(403).json({ message: "This request is outside your assigned scope." });
            }
            if (requestDoc) {
                const missingReviews = getMissingRequiredReviews(requestDoc);
                if (requestDoc.status !== "Pending HO Approval" || missingReviews.length) {
                    return res.status(409).json({
                        message: `A Subcon ID can be generated only after the application is ready for HO approval${missingReviews.length ? ` and these reviews are complete: ${missingReviews.join(", ")}` : ""}.`
                    });
                }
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
        let currentRequestId = null;
        let currentSubconId = null;

        if (idParam && mongoose.Types.ObjectId.isValid(idParam)) {
            const reqDoc = await MobilizationRequest.findById(idParam).populate("target_site_id", "site_name site_code location");
            if (reqDoc) {
                if (!requestMatchesUserScope(req.user, reqDoc)) {
                    return res.status(403).json({ message: "This request is outside your assigned scope." });
                }
                currentRequestId = reqDoc._id;
                currentSubconId = reqDoc.subcon_id || null;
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
            civil_id: civilIdMatchRegex(civilId),
            employment_status: { $in: UNRESOLVED_DEPLOYMENT_STATUSES }
        };
        if (currentRequestId) employeeFilter.mobilization_request_id = { $ne: currentRequestId };
        if (currentSubconId) employeeFilter.subcon_id = { $ne: currentSubconId };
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
                mobilized_at: emp.mobilized_at
            };
        });

        const conflictDeployments = activeDeployments;
        const duplicateApplications = await findOtherOpenApplications(civilId, currentRequestId);
        const hasActiveConflict = conflictDeployments.length > 0 || duplicateApplications.length > 0;

        let warningMessage = null;
        if (conflictDeployments.length > 0) {
            const cSite = conflictDeployments[0].site_name;
            const cCode = conflictDeployments[0].site_code;
            const cSubcon = conflictDeployments[0].subcon_id;
            const workerName = conflictDeployments[0].employee_name || "A worker";
            const additionalCount = conflictDeployments.length - 1;
            const additionalMessage = additionalCount > 0
                ? ` There are ${additionalCount} additional unresolved assignment(s) to resolve.`
                : "";
            warningMessage = conflictDeployments[0].employment_status === "Pending Allocation"
                ? `${workerName} already has issued Subcon ID ${cSubcon} for this Civil ID, but the legacy profile is missing its joining date at "${cSite}" (${cCode}). Complete the existing profile instead of issuing another ID. Resolve the record only if it is incorrect or obsolete.${additionalMessage}`
                : `${workerName} already has an active profile at "${cSite}" (${cCode}) with Subcon ID ${cSubcon}. Use that profile, or resolve the assignment before issuing a replacement ID for ${targetSiteName || "this site"}.${additionalMessage}`;
        } else if (duplicateApplications.length > 0) {
            warningMessage = `Another application for this Civil ID is already ${duplicateApplications[0].status}. Resolve or withdraw that application before generating or issuing a new Subcon ID.`;
        }

        return res.status(200).json({
            success: true,
            civil_id: civilId,
            hasActiveDeployment: activeEmployees.length > 0,
            hasActiveConflict,
            conflictDeployments,
            duplicateApplications,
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
