const mongoose = require("mongoose");

const ReportTemplateSchema = new mongoose.Schema({
    owner_user_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true,
        index: true
    },
    name: {
        type: String,
        required: true,
        trim: true,
        maxlength: 60
    },
    filters: {
        status: { type: String, default: "all" },
        siteId: { type: String, default: "" },
        supplierId: { type: String, default: "" },
        designationId: { type: String, default: "" },
        from: { type: String, default: "" },
        to: { type: String, default: "" }
    },
    fields: {
        type: [String],
        default: []
    }
}, {
    timestamps: true,
    versionKey: false
});

ReportTemplateSchema.index({ owner_user_id: 1, name: 1 }, { unique: true });

module.exports = mongoose.model("ReportTemplate", ReportTemplateSchema);
