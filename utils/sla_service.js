const MobilizationRequest = require("../models/mobilization_request");
const SubcontractorEmployee = require("../models/subcontractor_employee");
const { transitionApplicationStage } = require("./application_stage");
const {
    notifyHeadOffice,
    notifyRequestReviewers,
    notifySiteManagers,
    notifySupplier
} = require("./notification_service");

const ACTIONABLE_STAGES = new Set([
    "Site Reviews",
    "Supplier Resubmission",
    "HO Approval",
    "Site Allocation"
]);

let sweepTimer = null;
let sweepInProgress = false;

function readPositiveHours(name, fallback) {
    const raw = process.env[name];
    if (raw === undefined || raw === "") return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 1 || value > 720) {
        throw new Error(`${name} must be a whole number between 1 and 720.`);
    }
    return Math.floor(value);
}

function getSlaThresholdHours() {
    return readPositiveHours("SLA_ESCALATION_HOURS", 24);
}

function getLegacyStage(request, pendingAllocationIds) {
    if (request.status === "Pending HO Approval") return "HO Approval";
    if (request.status === "Approved") {
        return pendingAllocationIds.has(String(request._id)) ? "Site Allocation" : "Active";
    }
    const needsSupplierDocuments = ["Resubmit", "Resubmit Required"].includes(request.medical_status)
        || ["Resubmit", "Resubmit Required"].includes(request.hse_status)
        || ["Resubmit", "Resubmit Required"].includes(request.wqt_status);
    return needsSupplierDocuments ? "Supplier Resubmission" : "Site Reviews";
}

async function sendEscalation(request, stage, eventKey, overdueHours) {
    const stageLabel = stage === "Site Allocation" ? "legacy employee activation" : stage;
    const commonMessage = `${request.employee_name} has waited ${overdueHours} hours at the ${stageLabel} stage.`;
    if (stage === "Site Reviews") {
        await notifyRequestReviewers(request, eventKey, commonMessage, "sla");
    } else if (stage === "Supplier Resubmission") {
        await notifySupplier(request, eventKey, "Supplier resubmission overdue", commonMessage, "sla");
    } else if (stage === "HO Approval") {
        await notifyHeadOffice(request, eventKey, "HO approval overdue", commonMessage, "sla");
    } else if (stage === "Site Allocation") {
        await Promise.all([
            notifySiteManagers(request, `${eventKey}:site`, "Legacy employee activation overdue", commonMessage, "sla"),
            notifyHeadOffice(request, `${eventKey}:ho`, "Legacy employee activation overdue", commonMessage, "sla")
        ]);
    }
}

async function executeSlaEscalationSweep(now = new Date()) {
    const thresholdHours = getSlaThresholdHours();
    const repeatHours = readPositiveHours("SLA_ESCALATION_REPEAT_HOURS", 24);
    const requests = await MobilizationRequest.find({
        status: { $in: ["Under Review", "Pending HO Approval", "Approved"] }
    })
        .sort({ updatedAt: 1 })
        .limit(1000);

    if (!requests.length) return { checked: 0, escalated: 0 };

    const requestIds = requests.map(request => request._id);
    const subconIds = requests.map(request => request.subcon_id).filter(Boolean);
    const pendingEmployees = await SubcontractorEmployee.find({
        employment_status: "Pending Allocation",
        $or: [
            { mobilization_request_id: { $in: requestIds } },
            { subcon_id: { $in: subconIds } }
        ]
    }).select("mobilization_request_id subcon_id");
    const pendingAllocationIds = new Set();
    const pendingBySubconId = new Set(pendingEmployees.map(employee => String(employee.subcon_id || "")));
    pendingEmployees.forEach(employee => {
        if (employee.mobilization_request_id) pendingAllocationIds.add(String(employee.mobilization_request_id));
    });

    let escalated = 0;
    for (const request of requests) {
        const isPendingAllocation = pendingAllocationIds.has(String(request._id))
            || pendingBySubconId.has(String(request.subcon_id || ""));
        const stage = request.current_stage || getLegacyStage(
            request,
            isPendingAllocation ? new Set([String(request._id)]) : new Set()
        );
        if (request.status === "Approved" && !isPendingAllocation && stage !== "Active") continue;
        if (!ACTIONABLE_STAGES.has(stage)) continue;

        if (request.current_stage !== stage || !request.stage_started_at) {
            const fallbackStart = request.stage_started_at || request.updatedAt || request.createdAt || now;
            transitionApplicationStage(request, stage, new Date(fallbackStart));
            await request.save();
        }

        const stageStartedAt = new Date(request.stage_started_at);
        const elapsedHours = Math.max(0, Math.floor((now.getTime() - stageStartedAt.getTime()) / 3600000));
        if (!Number.isFinite(elapsedHours) || elapsedHours < thresholdHours) continue;

        const overdueBucket = Math.floor(elapsedHours / repeatHours);
        const eventKey = `sla:${request._id}:${stage.toLowerCase().replace(/[^a-z]+/g, "-")}:${overdueBucket}`;
        await sendEscalation(request, stage, eventKey, elapsedHours);
        escalated += 1;
    }

    return { checked: requests.length, escalated };
}

async function runSlaEscalationSweep(now = new Date()) {
    if (sweepInProgress) return { checked: 0, escalated: 0, skipped: true };
    sweepInProgress = true;
    try {
        return await executeSlaEscalationSweep(now);
    } finally {
        sweepInProgress = false;
    }
}

function startSlaEscalationService() {
    if (sweepTimer) return;
    const intervalMinutes = readPositiveHours("SLA_SWEEP_INTERVAL_MINUTES", 60);
    const intervalMs = intervalMinutes * 60 * 1000;

    sweepTimer = setInterval(() => {
        runSlaEscalationSweep().catch(error => {
            console.error("SLA escalation sweep failed:", error.message);
        });
    }, intervalMs);
    sweepTimer.unref();

    runSlaEscalationSweep().catch(error => {
        console.error("Initial SLA escalation sweep failed:", error.message);
    });
    console.log(`SLA escalation service started (every ${intervalMinutes} minutes).`);
}

module.exports = { getSlaThresholdHours, runSlaEscalationSweep, startSlaEscalationService };
