const express = require("express");
const MobilizationRequest = require("../models/mobilization_request");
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

const AdminReviewRoute = express.Router();

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 1. FRONTEND WORKSPACE PAGE RENDERING VIEW ROUTES
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

// 🩺 CLINICAL COMMAND DESK VIEW: Renders the views/medic_dashboard.ejs page template
AdminReviewRoute.get("/medic-deck", authMiddleware, authorizeRoles('SITE_MEDIC', 'SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER'), (req, res) => {
    res.render("medic_dashboard", { deck: "medic", role: req.user.role }); 
});

// 🛡️ SAFETY COMPLIANCE VIEW: Renders the views/hse_dashboard.ejs page template
AdminReviewRoute.get("/hse-deck", authMiddleware, authorizeRoles('SITE_HSE', 'HO', 'ERP_TEAM', 'DEVELOPER'), (req, res) => {
    res.render("hse_dashboard", { deck: "hse", role: req.user.role }); 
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
        wqt_pending: requests.filter(r => r.wqt_status === 'Pending').length,
        avgSlaHours,
        bySite,
        byNationality,
        urgencyCount
    };
}

AdminReviewRoute.get("/report", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), async (req, res) => {
    try {
        const requests = await MobilizationRequest.find({})
            .populate('designation_id', 'title risk_level')
            .populate('target_site_id', 'site_name site_code location')
            .populate('sub_company_id', 'supplier_name registration_number contact_email')
            .sort({ createdAt: -1 });

        const stats = buildReportStats(requests);

        res.render('admin_report', {
            requests,
            stats,
            user: {
                name: req.user.name || 'Admin User',
                email: req.user.email || 'N/A',
                role: req.user.role || 'HO'
            }
        });
    } catch (error) {
        res.status(500).render('not_available', {
            message: 'Unable to load the admin report. Please try again.',
            redirectUrl: '/user/dashboard-view'
        });
    }
});

// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
// 📊 CSV EXPORT: Download all mobilization records as a spreadsheet
// ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
AdminReviewRoute.get("/report/export-csv", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), async (req, res) => {
    try {
        const requests = await MobilizationRequest.find({})
            .populate('designation_id', 'title risk_level')
            .populate('target_site_id', 'site_name site_code location')
            .populate('sub_company_id', 'supplier_name registration_number contact_email')
            .sort({ createdAt: -1 });

        const escapeCSV = (val) => {
            if (val === null || val === undefined) return '';
            const str = String(val).replace(/"/g, '""');
            return str.includes(',') || str.includes('"') || str.includes('\n') ? `"${str}"` : str;
        };

        const headers = [
            'Employee Name', 'Civil ID', 'Nationality', 'Date of Birth', 'Mobile',
            'Civil ID Expiry', 'Designation', 'Risk Level', 'Target Site', 'Site Code',
            'Site Location', 'Supplier', 'Supplier Email', 'Sponsor Company',
            'Accommodation Type', 'Room Number', 'Urgency', 'Subcon ID',
            'Overall Status', 'Medical Status', 'HSE Status', 'WQT Status',
            'Medical Comment', 'HSE Comment', 'Joining Date', 'Submitted At'
        ];

        const rows = requests.map(r => [
            r.employee_name || '',
            r.civil_id || '',
            r.nationality || '',
            r.dob ? new Date(r.dob).toLocaleDateString('en-GB') : '',
            r.mobile_number || '',
            r.civil_expire ? new Date(r.civil_expire).toLocaleDateString('en-GB') : '',
            r.designation_id && r.designation_id.title ? r.designation_id.title : '',
            r.designation_id && r.designation_id.risk_level ? r.designation_id.risk_level : '',
            r.target_site_id && r.target_site_id.site_name ? r.target_site_id.site_name : '',
            r.target_site_id && r.target_site_id.site_code ? r.target_site_id.site_code : '',
            r.target_site_id && r.target_site_id.location ? r.target_site_id.location : '',
            r.sub_company_id && r.sub_company_id.supplier_name ? r.sub_company_id.supplier_name : '',
            r.sub_company_id && r.sub_company_id.contact_email ? r.sub_company_id.contact_email : '',
            r.sponsor_company || '',
            r.accommodation_type || '',
            r.room_number || '',
            r.urgency || '',
            r.subcon_id || '',
            r.status || '',
            r.medical_status || '',
            r.hse_status || '',
            r.wqt_status || '',
            r.medical_comment || '',
            r.hse_comment || '',
            r.joining_date ? new Date(r.joining_date).toLocaleDateString('en-GB') : '',
            r.createdAt ? new Date(r.createdAt).toLocaleString('en-GB') : ''
        ].map(escapeCSV));

        const csvLines = [headers.join(','), ...rows.map(row => row.join(','))];
        const csvContent = csvLines.join('\r\n');

        const filename = `SAS_Mobilization_Report_${new Date().toISOString().slice(0, 10)}.csv`;

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        // UTF-8 BOM so Excel opens it correctly
        res.send('\uFEFF' + csvContent);
    } catch (error) {
        res.status(500).json({ message: 'CSV export failed', error: error.message });
    }
});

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
AdminReviewRoute.get("/check-active-deployment/:id", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER', 'SITE_MEDIC', 'SITE_HSE'), checkCivilIdActiveDeployment);

// TIER 4: Site Admin Lodging Room Assignment & DOJ Schedule Sync
AdminReviewRoute.put("/site-allocation", authMiddleware, authorizeRoles('SITE_MANAGER', 'HO', 'ERP_TEAM', 'DEVELOPER'), allocateSiteAccommodation);

// SECURITY CORE: Instantly Bar Workers & Auto-Cancel Queue Submissions
AdminReviewRoute.post("/blacklist-worker", authMiddleware, authorizeRoles('HO', 'ERP_TEAM', 'DEVELOPER'), pushToBlacklist);


module.exports = { AdminReviewRoute };
