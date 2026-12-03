const mongoose = require("mongoose");

const NotificationSchema = new mongoose.Schema({
    recipient_user_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true,
        index: true
    },
    event_key: {
        type: String,
        required: true,
        trim: true
    },
    type: {
        type: String,
        enum: ["action", "sla", "system"],
        default: "action"
    },
    title: {
        type: String,
        required: true,
        trim: true,
        maxlength: 160
    },
    message: {
        type: String,
        required: true,
        trim: true,
        maxlength: 1000
    },
    href: {
        type: String,
        required: true,
        trim: true
    },
    request_id: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "MobilizationRequest",
        default: null
    },
    read_at: {
        type: Date,
        default: null
    }
}, {
    timestamps: true,
    versionKey: false
});

NotificationSchema.index({ recipient_user_id: 1, event_key: 1 }, { unique: true });
NotificationSchema.index({ recipient_user_id: 1, read_at: 1, createdAt: -1 });

module.exports = mongoose.model("Notification", NotificationSchema);
