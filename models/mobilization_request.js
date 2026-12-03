const mongoose = require("mongoose");

const MobilizationRequestSchema = new mongoose.Schema({
    civil_id: {
        type: String,
        required: true,
        trim: true
        // 🌟 CORRECTION FIXED: Removed 'unique: true' to allow repeat historic deployments over time!
    },
    employee_name: {
        type: String,
        required: true,
        trim: true
    },
    nationality: {
        type: String,
        required: true,
        trim: true
    },
    dob: {
        type: Date,
        required: true
    },
    mobile_number: {
        type: String,
        required: true,
        trim: true
    },
    designation_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Designation",
        required: true
    },
    civil_expire: {
        type: Date,
        required: true
    },
    accommodation_type: {
    type: String,
    required: true,
    enum: ["1SS", "2SS", "3SS", "1JS", "2JS", "3JS"], // 🌟 FIXED: Restricts inputs to your required lodging classifications
    trim: true
    },
    target_site_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Site",
        required: true
    },
    sub_company_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Supplier",
        required: true
    },
    sponsor_company: {
        type: String,
        required: true,
        trim: true
    },
    remarks: {
        type: String,
        default: ""
    },
    rejection_remarks: {
        type: String,
        default: ""
    },
    withdrawal_comment: {
        type: String,
        default: ""
    },
    medical_file_url: {
        type: String,
        required: true
    },
    medical_comment: {
        type: String,
        default: "Pending Review"
    },
    hse_file_url: {
        type: String,
        required: true
    },
    hse_comment: {
        type: String,
        default: "Pending Review"
    },
    wqt_file_url: { type: String, default: "" }, // Required only if designation is a Welder title
    wqt_comment: { type: String, default: "Not Required for this Trade" }, // Changes to pending for welders

        medical_status: { 
        type: String, 
        required: true, 
        enum: ['Pending', 'Approved', 'Resubmit'], 
        default: 'Pending' 
    },
    hse_status: { 
        type: String, 
        required: true, 
        enum: ['Pending', 'Approved', 'Resubmit'], 
        default: 'Pending' 
    },
    wqt_status: { 
        type: String, 
        required: true, 
        enum: ['Pending', 'Approved', 'Resubmit', 'Not Required'], 
        default: 'Pending' 
    },
    
    status: {
        type: String,
        required: true,
        enum: [
            "Under Review",        // Tier 2: Pending Site Reviewers (Medic, HSE, and optionally WQT)
            "Pending HO Approval", // Tier 3: Approved by reviewers, pending HO Subcon ID allocation
            "Pending Site Admin",  // Tier 4: Approved by HO, pending room checking configurations
            "Approved", "Cancelled", "Rejected"
        ],
        default: "Under Review"
    },
    urgency: {
        type: String,
        required: true,
        enum: ["Normal", "Urgent", "Critical Emergency"], // 🌟 CORRECTION FIXED: Escalates priority worker applications
        default: "Normal"
    },
    joining_date: { 
        type: Date, 
        default: null 
    },
    current_stage: {
        type: String,
        enum: ["Site Reviews", "Supplier Resubmission", "HO Approval", "Site Allocation", "Active", "Closed"]
    },
    stage_started_at: {
        type: Date
    },
    stage_history: {
        type: [{
            stage: {
                type: String,
                enum: ["Site Reviews", "Supplier Resubmission", "HO Approval", "Site Allocation", "Active", "Closed"],
                required: true
            },
            entered_at: { type: Date, required: true },
            exited_at: { type: Date, default: null }
        }]
    },
    // 🌟 ADD THIS MISSING KEY IN YOUR MOBILIZATION REQ MODEL
    room_number: { 
        type: String, 
        default: "" 
    },
    subcon_id: {
        type: String,
        default: ""
    },
    purgeScheduledAt: {
        type: Date,
        default: null
    },
    purgeCompletedAt: {
        type: Date,
        default: null
    },
    // Array of file URLs to purge at purgeScheduledAt time (populated by scheduleDocumentRetentionPurge)
    purgeFileUrls: {
        type: [String],
        default: []
    },
    document_history: {
        type: [{
            gate: { type: String, enum: ["medical", "hse", "wqt"], required: true },
            file_url: { type: String, required: true },
            version: { type: Number, required: true },
            uploaded_at: { type: Date, default: Date.now },
            uploaded_by: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
            uploader_label: { type: String, default: "" }
        }],
        default: []
    },
    submission_history: {
        type: Array,
        default: []
    }
}, {
    timestamps: true, // Automatically registers and manages createdAt and updatedAt values
    versionKey: false
});

module.exports = mongoose.model("MobilizationRequest", MobilizationRequestSchema);
