const mongoose = require("mongoose");

const schema = new mongoose.Schema({
    identifier: { type: String, required: true, trim: true, maxlength: 100 },
    identifierKey: { type: String, required: true, maxlength: 100 },
    description: { type: String, required: true, trim: true, maxlength: 300 },
    fromSite: { type: String, required: true, trim: true, maxlength: 200 },
    demobDate: { type: String, required: true },
    notes: { type: String, trim: true, maxlength: 1000, default: "" },
    status: { type: String, enum: ["Available", "Allocated", "Transferred", "Cancelled"], default: "Available" },
    allocatedRr: { type: mongoose.Schema.Types.ObjectId, ref: "RrTrackerItem", default: null },
    history: [{
        at: { type: Date, default: Date.now },
        by: { type: String, maxlength: 200 },
        note: { type: String, maxlength: 1000 }
    }]
}, { timestamps: true, optimisticConcurrency: true });

schema.index({ identifierKey: 1 }, { unique: true, partialFilterExpression: { status: "Allocated" }, name: "rr_demob_one_active_reservation" });
schema.index({ demobDate: 1, _id: 1 });
module.exports = mongoose.model("RrTrackerDemob", schema);
