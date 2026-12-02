const mongoose = require("mongoose");

const ReviewRoutingSchema = new mongoose.Schema({
    target_site_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Site",
        required: true,
        unique: true
    },
    medic_review_site_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Site",
        required: true
    },
    hse_review_site_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Site",
        required: true
    },
    updated_by: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    }
}, {
    timestamps: true,
    versionKey: false
});

module.exports = mongoose.model("ReviewRouting", ReviewRoutingSchema);
