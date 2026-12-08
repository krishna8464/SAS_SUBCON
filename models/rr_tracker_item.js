const mongoose = require("mongoose");

const attachmentSchema = new mongoose.Schema({
    gridfsId: { type: mongoose.Schema.Types.ObjectId, required: true },
    name: { type: String, required: true, maxlength: 300 },
    caption: { type: String, trim: true, maxlength: 500, default: "" },
    mimeType: { type: String, required: true, maxlength: 200 },
    size: { type: Number, required: true, min: 0 },
    kind: { type: String, enum: ["Image", "Voice"], required: true },
    uploadedBy: { type: String, maxlength: 200, default: "" },
    uploadedAt: { type: Date, default: Date.now }
}, { _id: true });
const WORKFLOW_STATUSES = [
    "Open", "In progress", "Hold", "Awaiting approval", "Awaiting PR", "Awaiting PO",
    "Awaiting documents", "Under mobilization", "Completed", "Closed", "Cancelled"
];

const vehicleSchema = new mongoose.Schema({
    identifier: { type: String, required: true, trim: true, maxlength: 100 },
    source: { type: String, trim: true, maxlength: 200, default: "" },
    operator: { type: String, enum: ["Unknown", "With operator", "Without operator", "Arranged separately"], default: "Unknown" },
    vehicleDocs: { type: String, enum: ["Unknown", "Pending", "Received", "Shared", "Approved", "Rejected"], default: "Unknown" },
    operatorDocs: { type: String, enum: ["Unknown", "Pending", "Received", "Shared", "Approved", "Rejected", "Not applicable"], default: "Unknown" },
    inspection: { type: String, enum: ["Unknown", "Pending", "Passed", "Failed", "Reinspection pending"], default: "Unknown" },
    location: { type: String, trim: true, maxlength: 200, default: "" },
    arrivalDate: { type: String, default: "" },
    completed: { type: Boolean, default: false },
    includedInBaseline: { type: Boolean, default: false },
    demobPlanId: { type: mongoose.Schema.Types.ObjectId, ref: "RrTrackerDemob" },
    notes: { type: String, trim: true, maxlength: 1000, default: "" }
});

const schema = new mongoose.Schema({
    matchKey: { type: String, required: true, index: true },
    purposeKey: { type: String, required: true },
    source: {
        rr: String, site: String, project: String, contract: String,
        item: String, purpose: String, requester: String, priority: String,
        requestedDate: String, requiredDate: String, duration: String,
        requestedQty: Number, allocatedQty: Number, pendingQty: Number,
        approval: String, approvalDate: String, status: String,
        allocation: String, remarks: String, hoRemarks: String,
        importedAt: Date
    },
    tracking: {
        important: { type: Boolean, default: false },
        working: { type: Boolean, default: false },
        workingBy: { type: String, trim: true, maxlength: 200, default: "" },
        workingById: { type: String, trim: true, maxlength: 200, default: "" },
        ownerName: { type: String, trim: true, maxlength: 200, default: "" },
        ownerId: { type: String, trim: true, maxlength: 200, default: "" },
        workflowStatus: { type: String, enum: WORKFLOW_STATUSES, default: "Open" },
        statusReason: { type: String, trim: true, maxlength: 1000, default: "" },
        nextReviewDate: { type: String, default: "" },
        rrApproval: { type: String, enum: ["", "Unknown", "Pending", "Approved", "Rejected"], default: "" },
        baselineCompleted: { type: Number, min: 0, default: null },
        reopened: { type: Boolean, default: false },
        started: { type: Boolean, default: false },
        prStatus: { type: String, enum: ["Unknown", "Not created", "Created", "Sent to procurement"], default: "Unknown" },
        prNumber: { type: String, trim: true, maxlength: 100, default: "" },
        sourcing: { type: String, enum: ["Unknown", "Procurement", "Internal transfer", "SAS owned", "Mixed"], default: "Unknown" },
        poStatus: { type: String, enum: ["Unknown", "Not applicable", "Pending request", "Requested", "Created"], default: "Unknown" },
        poNumber: { type: String, trim: true, maxlength: 100, default: "" },
        blocker: { type: String, trim: true, maxlength: 1000, default: "" },
        actionBy: { type: String, trim: true, maxlength: 200, default: "" },
        nextAction: { type: String, trim: true, maxlength: 1000, default: "" },
        followUpDate: { type: String, default: "" },
        evidence: { type: [attachmentSchema], default: [] },
        vehicles: { type: [vehicleSchema], default: [] }
    },
    history: [{
        at: { type: Date, default: Date.now },
        by: { type: String, maxlength: 200 },
        kind: { type: String, enum: ["Excel update", "Excel remark", "HO remark", "Allocation", "Follow-up"] },
        note: String
    }]
}, { timestamps: true, optimisticConcurrency: true });

schema.index({ matchKey: 1, purposeKey: 1 }, { unique: true });
schema.index({ "source.status": 1, "source.requestedDate": -1, _id: -1 });
module.exports = mongoose.model("RrTrackerItem", schema);
