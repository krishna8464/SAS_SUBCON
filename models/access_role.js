const mongoose = require("mongoose");

const RolePermissionSchema = new mongoose.Schema({
    pageKey: { type: String, required: true },
    actions: { type: [String], default: [] }
}, { _id: false });

const AccessRoleSchema = new mongoose.Schema({
    name: {
        type: String,
        required: true,
        unique: true,
        uppercase: true,
        trim: true,
        match: /^[A-Z][A-Z0-9_]{1,39}$/
    },
    label: { type: String, required: true, trim: true, maxlength: 60 },
    scopeType: { type: String, enum: ["global", "site", "supplier"], required: true },
    isCustom: { type: Boolean, default: true },
    permissions: { type: [RolePermissionSchema], default: [] }
}, { timestamps: true, versionKey: false });

module.exports = mongoose.model("AccessRole", AccessRoleSchema);
