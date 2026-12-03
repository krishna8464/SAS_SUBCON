const express = require("express");
const mongoose = require("mongoose");
const MobilizationRequest = require("../models/mobilization_request");
const SubcontractorEmployee = require("../models/subcontractor_employee");
const Designation = require("../models/designation");
const ReportTemplate = require("../models/report_template");
const { 
    getPendingMedicRequests,
    getPendingHseRequests,
    getHeadOfficeQueue,
    evaluateMedicRequest,
    evaluateSiteComplianceDocs, 
    processHeadOfficeApproval, 
    allocateSiteAccommodation,
    batchApproveRequests,
    generateSubconId,
    checkCivilIdActiveDeployment
} = require("../controllers/admin_review_controller");
const { pushToBlacklist } = require("../controllers/blacklist_controller");
const { authMiddleware } = require("../middleware/auth");
const { authorizeRoles } = require("../middleware/role_access");
const { getWqtOutstandingCount } = require("../utils/report_metrics");
const { getSlaThresholdHours } = require("../utils/sla_service");
const { getReviewRoutingPage, updateReviewRouting } = require("../controllers/review_routing_controller");
const {
    createAccessRole,
    getAccessControlData,
    getAccessControlPage,
    getAccessControlPermissions,
    updateRolePermissions,
    updateUserPermissions
} = require("../controllers/access_control_controller");

const AdminReviewRoute = express.Router();
const REPORT_VIEW_ROLES = ['HO', 'ERP_TEAM', 'DEVELOPER', 'GM'];
const REPORT_EXPORT_STATUSES = [
    'Under Review',
    'Pending HO Approval',
    'Pending Site Admin',
    'Approved',
    'Rejected',
    'Cancelled',
    'Resubmit Required'
];
const REPORT_EXPORT_FIELDS = [
    { key: 'employee_name', label: 'Employee Name', value: request => request.employee_name },
    { key: 'civil_id', label: 'Civil ID', value: request => request.civil_id },
    { key: 'nationality', label: 'Nationality', value: request => request.nationality },
    { key: 'dob', label: 'Date of Birth', value: request => request.dob ? new Date(request.dob).toLocaleDateString('en-GB') : '' },
    { key: 'mobile', label: 'Mobile', value: request => request.mobile_number },
    { key: 'civil_expire', label: 'Civil ID Expiry', value: request => request.civil_expire ? new Date(request.civil_expire).toLocaleDateString('en-GB') : '' },
    { key: 'designation', label: 'Designation', value: request => request.designation_id && request.designation_id.title },
    { key: 'risk_level', label: 'Risk Level', value: request => request.designation_id && request.designation_id.risk_level },
    { key: 'target_site', label: 'Target Site', value: request => request.target_site_id && request.target_site_id.site_name },
    { key: 'site_code', label: 'Site Code', value: request => request.target_site_id && request.target_site_id.site_code },
    { key: 'site_location', label: 'Site Location', value: request => request.target_site_id && request.target_site_id.location },
    { key: 'supplier', label: 'Contract / Hiring Company', value: request => request.sub_company_id && request.sub_company_id.supplier_name },
    { key: 'supplier_email', label: 'Contract Company Email', value: request => request.sub_company_id && request.sub_company_id.contact_email },
    { key: 'sponsor_company', label: 'Visa Sponsor Company', value: request => request.sponsor_company },
    { key: 'accommodation_type', label: 'Accommodation Type', value: request => request.accommodation_type },
    { key: 'urgency', label: 'Urgency', value: request => request.urgency },
    { key: 'subcon_id', label: 'Subcon ID', value: request => request.subcon_id },
    { key: 'status', label: 'Overall Status', value: request => request.status },
    { key: 'medical_status', label: 'Medical Status', value: request => request.medical_status },
    { key: 'hse_status', label: 'HSE Status', value: request => request.hse_status },
    { key: 'wqt_status', label: 'WQT Status', value: request => request.wqt_status },
    { key: 'medical_comment', label: 'Medical Comment', value: request => request.medical_comment },
    { key: 'hse_comment', label: 'HSE Comment', value: request => request.hse_comment },
    { key: 'joining_date', label: 'Joining Date', value: request => request.joining_date ? new Date(request.joining_date).toLocaleDateString('en-GB') : '' },
    { key: 'current_stage', label: 'Current Stage', value: request => getReportCurrentStage(request) },
    { key: 'current_stage_wait_hours', label: 'Current Stage Wait (hours)', value: request => getStageWaitHours(request) },
    { key: 'site_review_hours', label: 'Site Review Time (hours)', value: request => getStageDurationHours(request, 'Site Reviews') },
    { key: 'supplier_resubmission_hours', label: 'Supplier Resubmission Time (hours)', value: request => getStageDurationHours(request, 'Supplier Resubmission') },
    { key: 'ho_approval_hours', label: 'HO Approval Time (hours)', value: request => getStageDurationHours(request, 'HO Approval') },
    { key: 'site_allocation_hours', label: 'Legacy Activation Time (hours)', value: request => getStageDurationHours(request, 'Site Allocation') },
    { key: 'submitted_at', label: 'Submitted At', value: request => request.createdAt ? new Date(request.createdAt).toLocaleString('en-GB') : '' }
];

function getReportCurrentStage(request) {
    if (request.current_stage === "Site Allocation") return "Legacy employee activation";
    if (request.current_stage) return request.current_stage;
    if (request.status === 'Pending HO Approval') return 'HO Approval';
    if (request.status === 'Approved' && request.room_number) return 'Active';
    if (request.status === 'Approved' && request.subcon_id) return 'Site Allocation';
    if (['Rejected', 'Cancelled'].includes(request.status)) return 'Closed';
    if (['Resubmit', 'Resubmit Required'].includes(request.medical_status)
        || ['Resubmit', 'Resubmit Required'].includes(request.hse_status)
        || ['Resubmit', 'Resubmit Required'].includes(request.wqt_status)) return 'Supplier Resubmission';
    return 'Site Reviews';
}

function getStageWaitHours(request, now = Date.now()) {
    const startValue = request.stage_started_at || request.updatedAt || request.createdAt;
    const start = startValue ? new Date(startValue).getTime() : NaN;
    return Number.isFinite(start) ? Math.max(0, Math.floor((now - start) / 3600000)) : '';
}

function getStageDurationHours(request, stage, now = Date.now()) {
    const entries = Array.isArray(request.stage_history) ? request.stage_history : [];
    if (!entries.length) return request.current_stage === stage ? getStageWaitHours(request, now) : '';

    const durationMs = entries.reduce((total, entry) => {
        if (entry.stage !== stage) return total;
        const start = new Date(entry.entered_at).getTime();
        if (!Number.isFinite(start)) return total;
        const isCurrent = request.current_stage === stage && !entry.exited_at;
        const end = entry.exited_at ? new Date(entry.exited_at).getTime() : isCurrent ? now : start;
        return total + Math.max(0, end - start);
    }, 0);
    return Math.floor(durationMs / 3600000);
}

function reportInputError(message) {
    const error = new Error(message);
    error.statusCode = 400;
    return error;
}

function readQueryString(value, label) {
    if (value === undefined || value === '') return '';
    if (typeof value !== 'string') throw reportInputError(`${label} must be a single value.`);
    return value.trim();
}

function isValidReportDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseReportDate(value, label) {
    const dateValue = readQueryString(value, label);
    if (!dateValue) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateValue)) {
        throw reportInputError(`${label} must use YYYY-MM-DD format.`);
    }

    const date = new Date(`${dateValue}T00:00:00.000Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dateValue) {
        throw reportInputError(`${label} is not a valid date.`);
    }
    return date;
}

function buildReportExportOptions(query) {
    const filter = {};
    const status = readQueryString(query.status, 'Status');
    if (status && status !== 'all') {
        if (!REPORT_EXPORT_STATUSES.includes(status)) throw reportInputError('Choose a valid report status.');
        filter.status = status;
    }

    const siteId = readQueryString(query.siteId, 'Site');
    if (siteId) {
        if (!mongoose.Types.ObjectId.isValid(siteId)) throw reportInputError('Choose a valid site.');
        filter.target_site_id = siteId;
    }

    const supplierId = readQueryString(query.supplierId, 'Supplier');
    if (supplierId) {
        if (!mongoose.Types.ObjectId.isValid(supplierId)) throw reportInputError('Choose a valid supplier.');
        filter.sub_company_id = supplierId;
    }

    const designationId = readQueryString(query.designationId, 'Trade');
    if (designationId) {
        if (!mongoose.Types.ObjectId.isValid(designationId)) throw reportInputError('Choose a valid trade.');
        filter.designation_id = designationId;
    }

    const from = parseReportDate(query.from, 'Start date');
    const to = parseReportDate(query.to, 'End date');
    if (from && to && from > to) throw reportInputError('Start date must be on or before end date.');
    if (from || to) {
        filter.createdAt = {};
        if (from) filter.createdAt.$gte = from;
        if (to) {
            const exclusiveEnd = new Date(to);
            exclusiveEnd.setUTCDate(exclusiveEnd.getUTCDate() + 1);
            filter.createdAt.$lt = exclusiveEnd;
        }
    }

    const requestedFields = query.fields === undefined
        ? null
        : (Array.isArray(query.fields) ? query.fields : [query.fields]);
    const selectionMode = readQueryString(query.selectionMode, 'Selection mode');
    if (selectionMode === 'custom' && (!requestedFields || requestedFields.length === 0)) {
        throw reportInputError('Select at least one field to export.');
    }

    const selectedKeys = requestedFields === null
        ? REPORT_EXPORT_FIELDS.map(field => field.key)
        : [...new Set(requestedFields)];
    if (selectedKeys.some(key => typeof key !== 'string' || !REPORT_EXPORT_FIELDS.some(field => field.key === key))) {
        throw reportInputError('The export contains an unsupported field.');
    }

    return {
        filter,
        fields: REPORT_EXPORT_FIELDS.filter(field => selectedKeys.includes(field.key))
    };
}

function buildReportCsv(requests, fields) {
    const escapeCsv = value => {
        if (value === null || value === undefined) return '';
        const rawValue = String(value);
        const safeValue = /^[\u0000-\u0020]*[=+\-@]/.test(rawValue) ? `'${rawValue}` : rawValue;
        const escapedValue = safeValue.replace(/"/g, '""');
        return /[",\r\n]/.test(escapedValue) ? `"${escapedValue}"` : escapedValue;
    };
    const rows = requests.map(request => fields.map(field => escapeCsv(field.value(request))));
    return '\uFEFF' + [fields.map(field => escapeCsv(field.label)).join(','), ...rows.map(row => row.join(','))].join('\r\n');
}

function getReportFilters(query) {
    const safeValue = value => typeof value === 'string' ? value : '';
    const status = safeValue(query.status);
    const siteId = safeValue(query.siteId);
    const supplierId = safeValue(query.supplierId);
    const designationId = safeValue(query.designationId);
    const from = safeValue(query.from);
    const to = safeValue(query.to);
    return {
        status: REPORT_EXPORT_STATUSES.includes(status) ? status : 'all',
        siteId: mongoose.Types.ObjectId.isValid(siteId) ? siteId : '',
        supplierId: mongoose.Types.ObjectId.isValid(supplierId) ? supplierId : '',
        designationId: mongoose.Types.ObjectId.isValid(designationId) ? designationId : '',
        from: isValidReportDate(from) ? from : '',
        to: isValidReportDate(to) ? to : ''
    };
}

function getScopedReportFilter(req, filter) {
    if (req.user.scopeType === "global") return filter;
    const scopeFilter = req.user.scopeType === "site" && req.user.site_id
        ? { target_site_id: req.user.site_id }
        : req.user.scopeType === "supplier" && (req.user.supplier_id || req.user.supplierId)
            ? { sub_company_id: req.user.supplier_id || req.user.supplierId }
            : { _id: null };
    return Object.keys(filter).length ? { $and: [filter, scopeFilter] } : scopeFilter;
}

function getScopedEmployeeFilter(req, reportFilter = {}) {
    const filters = [];
    if (req.user.scopeType === "site" && req.user.site_id) filters.push({ current_site_id: req.user.site_id });
    else if (req.user.scopeType === "supplier" && (req.user.supplier_id || req.user.supplierId)) {
        filters.push({ supplier_id: req.user.supplier_id || req.user.supplierId });
    } else if (req.user.scopeType !== "global") {
        filters.push({ _id: null });
    }
    if (reportFilter.target_site_id) filters.push({ current_site_id: reportFilter.target_site_id });
    if (reportFilter.sub_company_id) filters.push({ supplier_id: reportFilter.sub_company_id });
    if (reportFilter.designation_id) filters.push({ designation_id: reportFilter.designation_id });
    if (filters.length > 1) return { $and: filters };
    return filters[0] || {};
}

function parseStoredExpiryDate(value) {
    if (!value) return null;
    if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
    const text = String(value).trim();
    let match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    match = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (match) return new Date(Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1])));
    return null;
}

function buildAllocationExpirySummary(employees, today = new Date()) {
    const startOfToday = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    const nextThirtyDays = startOfToday + 30 * 24 * 60 * 60 * 1000;
    const summary = { active: 0, pending_allocation: 0, civil_id_expired: 0, civil_id_due_30_days: 0 };

    employees.forEach(employee => {
        if (employee.employment_status === "Active") summary.active += 1;
        if (employee.employment_status === "Pending Allocation") summary.pending_allocation += 1;
        if (!["Active", "Pending Allocation"].includes(employee.employment_status)) return;
        const expiry = parseStoredExpiryDate(employee.civil_expire);
        if (!expiry) return;
        const timestamp = Date.UTC(expiry.getUTCFullYear(), expiry.getUTCMonth(), expiry.getUTCDate());
        if (timestamp < startOfToday) summary.civil_id_expired += 1;
        else if (timestamp <= nextThirtyDays) summary.civil_id_due_30_days += 1;
    });

    return summary;
}

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 1. FRONTEND WORKSPACE PAGE RENDERING VIEW ROUTES
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// 🩺 CLINICAL COMMAND DESK VIEW: Renders the views/medic_dashboard.ejs page template
AdminReviewRoute.get("/medic-deck", authMiddleware, authorizeRoles('SITE_MEDIC', 'SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER'), (req, res) => {
    res.render("medic_dashboard", { deck: "medic", role: req.user.role, pagePermissions: req.user.pagePermissions });
});

// 🛡️ SAFETY COMPLIANCE VIEW: Renders the views/hse_dashboard.ejs page template
AdminReviewRoute.get("/hse-deck", authMiddleware, authorizeRoles('SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER'), (req, res) => {
    res.render("hse_dashboard", { deck: "hse", role: req.user.role, pagePermissions: req.user.pagePermissions });
});

// Helper: build enriched stats object from a requests array
function buildReportStats(requests) {
    const now = Date.now();

    // SLA: average hours from submission to current state transition (HO approval or rejection)
    const resolvedRequests = requests.filter(r => ['Approved', 'Pending Site Admin', 'Rejected'].includes(r.status));
    const avgSlaHours = resolvedRequests.length
        ? Math.round(resolvedRequests.reduce((sum, r) => {
            const created = r.createdAt ? new Date(r.createdAt).getTime() : now;
            const resolved = r.updatedAt ? new Date(r.updatedAt).getTime() : now;
            return sum + (resolved - created) / (1000 * 60 * 60);
          }, 0) / resolvedRequests.length)
        : null;

    // By-site breakdown
    const bySite = {};
    requests.forEach(r => {
        const siteKey = r.target_site_id && r.target_site_id.site_code
            ? `${r.target_site_id.site_name} (${r.target_site_id.site_code})`
            : 'Unassigned';
        bySite[siteKey] = (bySite[siteKey] || 0) + 1;
    });

    // By-nationality breakdown (top 5)
    const natCount = {};
    requests.forEach(r => {
        const nat = (r.nationality || 'Unknown').trim();
        natCount[nat] = (natCount[nat] || 0) + 1;
    });
    const byNationality = Object.entries(natCount)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([nat, count]) => ({ nat, count }));

    // Urgency breakdown
    const urgencyCount = { Normal: 0, Urgent: 0, 'Critical Emergency': 0 };
    requests.forEach(r => { if (urgencyCount[r.urgency] !== undefined) urgencyCount[r.urgency]++; });

    return {
        total: requests.length,
        pending: requests.filter(r => r.status === 'Under Review' || r.status === 'Pending HO Approval').length,
        approved: requests.filter(r => r.status === 'Approved' || r.status === 'Pending Site Admin').length,
        rejected: requests.filter(r => r.status === 'Rejected').length,
        cancelled: requests.filter(r => r.status === 'Cancelled').length,
        medic_approved: requests.filter(r => r.medical_status === 'Approved').length,
        hse_approved: requests.filter(r => r.hse_status === 'Approved').length,
        wqt_pending: getWqtOutstandingCount(requests),
        avgSlaHours,
        bySite,
        byNationality,
        urgencyCount
    };
}

AdminReviewRoute.get("/report", authMiddleware, authorizeRoles(...REPORT_VIEW_ROLES), async (req, res) => {
    try {
        const reportOptions = buildReportExportOptions({
            status: req.query.status,
            siteId: req.query.siteId,
            supplierId: req.query.supplierId,
            designationId: req.query.designationId,
            from: req.query.from,
            to: req.query.to
        });
        const allRequests = await MobilizationRequest.find(getScopedReportFilter(req, {}))
            .populate('designation_id', 'title risk_level')
            .populate('target_site_id', 'site_name site_code location')
            .populate('sub_company_id', 'supplier_name registration_number contact_email')
            .sort({ createdAt: -1 });
        const requests = Object.keys(reportOptions.filter).length
            ? await MobilizationRequest.find(getScopedReportFilter(req, reportOptions.filter))
                .populate('designation_id', 'title risk_level')
                .populate('target_site_id', 'site_name site_code location')
                .populate('sub_company_id', 'supplier_name registration_number contact_email')
                .sort({ createdAt: -1 })
            : allRequests;

        const stats = buildReportStats(requests);
        const reportSites = [...new Map(allRequests
            .filter(request => request.target_site_id && request.target_site_id._id)
            .map(request => {
                const site = request.target_site_id;
                return [String(site._id), { id: String(site._id), label: `${site.site_name || 'Unnamed site'}${site.site_code ? ` (${site.site_code})` : ''}` }];
            })).values()].sort((a, b) => a.label.localeCompare(b.label));
        const reportSuppliers = [...new Map(allRequests
            .filter(request => request.sub_company_id && request.sub_company_id._id)
            .map(request => {
                const supplier = request.sub_company_id;
                return [String(supplier._id), { id: String(supplier._id), label: supplier.supplier_name || 'Unnamed supplier' }];
            })).values()].sort((a, b) => a.label.localeCompare(b.label));
        const reportDesignations = await Designation.find({ status: { $ne: "Inactive" } })
            .select("_id title")
            .sort({ title: 1 })
            .lean();
        const reportTemplates = await ReportTemplate.find({ owner_user_id: req.user.id })
            .select("_id name filters fields")
            .sort({ name: 1 })
            .lean();
        const workforce = await SubcontractorEmployee.find(getScopedEmployeeFilter(req, reportOptions.filter))
            .select("employment_status civil_expire")
            .lean();
        const slaThresholdHours = getSlaThresholdHours();
        const reportRows = requests.map(request => {
            const row = typeof request.toObject === "function" ? request.toObject() : { ...request };
            row.report_current_stage = getReportCurrentStage(request);
            row.report_stage_wait_hours = getStageWaitHours(request);
            row.report_sla_overdue = row.report_stage_wait_hours !== ""
                && row.report_stage_wait_hours >= slaThresholdHours
                && !["Active", "Closed"].includes(row.report_current_stage);
            row.report_stage_durations = {
                siteReviews: getStageDurationHours(request, "Site Reviews"),
                supplierResubmission: getStageDurationHours(request, "Supplier Resubmission"),
                hoApproval: getStageDurationHours(request, "HO Approval"),
                siteAllocation: getStageDurationHours(request, "Site Allocation")
            };
            return row;
        });

        res.render('admin_report', {
            requests: reportRows,
            stats,
            slaThresholdHours,
            allocationExpiryStats: buildAllocationExpirySummary(workforce),
            reportSites,
            reportSuppliers,
            reportDesignations,
            reportTemplates,
            reportFilters: getReportFilters(req.query),
            exportStatuses: REPORT_EXPORT_STATUSES,
            exportFields: REPORT_EXPORT_FIELDS.map(({ key, label }) => ({ key, label })),
            user: {
                name: req.user.name || 'Admin User',
                email: req.user.email || 'N/A',
                role: req.user.role || 'HO'
            }
        });
    } catch (error) {
        if (error && error.statusCode === 400) {
            return res.status(400).render('not_available', {
                message: error.message,
                redirectUrl: '/admin-review/report'
            });
        }
        console.error("Admin report load failed:", error);
        res.status(500).render('not_available', {
            message: 'Unable to load the admin report. Please try again.',
            redirectUrl: '/user/dashboard-view'
        });
    }
});

AdminReviewRoute.get("/report/templates", authMiddleware, authorizeRoles(...REPORT_VIEW_ROLES), async (req, res) => {
    try {
        const templates = await ReportTemplate.find({ owner_user_id: req.user.id })
            .select("_id name filters fields")
            .sort({ name: 1 })
            .lean();
        return res.status(200).json({ templates });
    } catch (error) {
        console.error("Report template lookup failed:", error.name || "UnknownError");
        return res.status(500).json({ message: "Unable to load saved report templates." });
    }
});

AdminReviewRoute.post("/report/templates", authMiddleware, authorizeRoles(...REPORT_VIEW_ROLES), async (req, res) => {
    try {
        const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
        if (!name || name.length > 60) {
            return res.status(400).json({ message: "Enter a template name between 1 and 60 characters." });
        }
        const { fields } = buildReportExportOptions({ ...req.body, selectionMode: "custom" });
        const template = await ReportTemplate.findOneAndUpdate(
            { owner_user_id: req.user.id, name },
            {
                $set: {
                    filters: getReportFilters(req.body),
                    fields: fields.map(field => field.key)
                }
            },
            { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true }
        ).select("_id name filters fields");
        return res.status(201).json({ message: "Report template saved.", template });
    } catch (error) {
        if (error && error.statusCode === 400) return res.status(400).json({ message: error.message });
        console.error("Report template save failed:", error.name || "UnknownError");
        return res.status(500).json({ message: "Unable to save this report template." });
    }
});

AdminReviewRoute.delete("/report/templates/:id", authMiddleware, authorizeRoles(...REPORT_VIEW_ROLES), async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(400).json({ message: "Choose a valid report template." });
        }
        const deleted = await ReportTemplate.findOneAndDelete({
            _id: req.params.id,
            owner_user_id: req.user.id
        });
        if (!deleted) return res.status(404).json({ message: "Saved report template not found." });
        return res.status(200).json({ message: "Report template deleted." });
    } catch (error) {
        console.error("Report template delete failed:", error.name || "UnknownError");
        return res.status(500).json({ message: "Unable to delete this report template." });
    }
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 📊 CSV EXPORT: Download all mobilization records as a spreadsheet
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
AdminReviewRoute.get("/report/export-csv", authMiddleware, authorizeRoles(...REPORT_VIEW_ROLES), async (req, res) => {
    try {
        const { filter, fields } = buildReportExportOptions(req.query);
        const requests = await MobilizationRequest.find(getScopedReportFilter(req, filter))
            .populate('designation_id', 'title risk_level')
            .populate('target_site_id', 'site_name site_code location')
            .populate('sub_company_id', 'supplier_name registration_number contact_email')
            .sort({ createdAt: -1 });

        const filename = `SAS_Mobilization_Report_${new Date().toISOString().slice(0, 10)}.csv`;

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send(buildReportCsv(requests, fields));
    } catch (error) {
        if (error && error.statusCode === 400) {
            return res.status(400).json({ message: error.message });
        }
        console.error('CSV export failed:', error.name || 'UnknownError');
        return res.status(500).json({ message: 'CSV export failed. Please try again.' });
    }
});

AdminReviewRoute.get("/review-routing", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), getReviewRoutingPage);
AdminReviewRoute.put("/review-routing/:targetSiteId", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), updateReviewRouting);
AdminReviewRoute.get("/access-control", authMiddleware, authorizeRoles('DEVELOPER', 'ERP_TEAM'), getAccessControlPage);
AdminReviewRoute.get("/access-control/data", authMiddleware, authorizeRoles('DEVELOPER', 'ERP_TEAM'), getAccessControlData);
AdminReviewRoute.get("/access-control/permissions", authMiddleware, authorizeRoles('DEVELOPER', 'ERP_TEAM'), getAccessControlPermissions);
AdminReviewRoute.post("/access-control/roles", authMiddleware, authorizeRoles('DEVELOPER', 'ERP_TEAM'), createAccessRole);
AdminReviewRoute.put("/access-control/roles/:roleName", authMiddleware, authorizeRoles('DEVELOPER', 'ERP_TEAM'), updateRolePermissions);
AdminReviewRoute.put("/access-control/users/:userId", authMiddleware, authorizeRoles('DEVELOPER', 'ERP_TEAM'), updateUserPermissions);

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 2. PROTECTED REST DATA API TRANSACTION ENDPOINTS
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// GET -> /admin-review/medic/pending (Streams active workforce data down to the clinic grid)
AdminReviewRoute.get("/medic/pending", authMiddleware, authorizeRoles('SITE_MEDIC', 'SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER'), getPendingMedicRequests);

// GET -> /admin-review/hse/pending (Streams HSE review queue separately so both teams can check in parallel)
AdminReviewRoute.get("/hse/pending", authMiddleware, authorizeRoles('SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER'), getPendingHseRequests);

// GET -> /admin-review/ho/queue (Shows all pending and completed applications for final HO approval)
AdminReviewRoute.get("/ho/queue", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), getHeadOfficeQueue);

// POST -> /admin-review/medic/evaluate (Saves clinical assessment annotations and verdicts)
AdminReviewRoute.post("/medic/evaluate", authMiddleware, authorizeRoles('SITE_MEDIC', 'HO', 'ERP_TEAM', 'DEVELOPER'), evaluateMedicRequest);

// POST -> /admin-review/hse/evaluate (Saves HSE review notes and approval/resubmit actions)
AdminReviewRoute.post("/hse/evaluate", authMiddleware, authorizeRoles('SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER'), evaluateSiteComplianceDocs);

// ⚡ BATCH CLEARANCE: Approve multiple worker packets simultaneously
AdminReviewRoute.post("/batch-approve", authMiddleware, authorizeRoles('SITE_MEDIC', 'SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER'), batchApproveRequests);
AdminReviewRoute.post("/medic/batch-approve", authMiddleware, authorizeRoles('SITE_MEDIC', 'HO', 'ERP_TEAM', 'DEVELOPER'), (req, res, next) => { req.body.department = "Medic"; next(); }, batchApproveRequests);
AdminReviewRoute.post("/hse/batch-approve", authMiddleware, authorizeRoles('SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER'), (req, res, next) => { req.body.department = "HSE"; next(); }, batchApproveRequests);

// TIER 2: Site HSE and WQT Team Clearance Decisions Pipeline (Changed to POST to safely match multi-part formats)
AdminReviewRoute.post("/review-docs", authMiddleware, authorizeRoles('SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER'), evaluateSiteComplianceDocs);

// TIER 3: Head Office Final Authorization & Subcon ID Allocation 
AdminReviewRoute.put("/ho-clearance", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), processHeadOfficeApproval);

// AUTO-GENERATE SUBCON ID: SAS-<SITECODE>-<YEAR>-<4DIGIT>
AdminReviewRoute.get("/generate-subcon-id/:id", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), generateSubconId);

// ACTIVE DEPLOYMENT / CIVIL ID CONFLICT CHECK: Warn if Civil ID active at another site
AdminReviewRoute.get("/check-active-deployment/:id", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), checkCivilIdActiveDeployment);

// TIER 4: Site Admin Lodging Room Assignment & DOJ Schedule Sync
AdminReviewRoute.put("/site-allocation", authMiddleware, authorizeRoles('SITE_MANAGER', 'HO', 'ERP_TEAM', 'DEVELOPER'), allocateSiteAccommodation);

// SECURITY CORE: Instantly Bar Workers & Auto-Cancel Queue Submissions
AdminReviewRoute.post("/blacklist-worker", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), pushToBlacklist);


module.exports = {
    AdminReviewRoute,
    REPORT_VIEW_ROLES,
    buildReportExportOptions,
    buildReportCsv,
    buildAllocationExpirySummary,
    getReportCurrentStage,
    getStageDurationHours,
    getStageWaitHours,
    REPORT_EXPORT_FIELDS
};
