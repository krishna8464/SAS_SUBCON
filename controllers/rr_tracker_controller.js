const mongoose = require("mongoose");
const ExcelJS = require("exceljs");
const RrTrackerItem = require("../models/rr_tracker_item");
const User = require("../models/user");
const { parseWorkbook, dateText, normalize } = require("../utils/rr_tracker_import");
const { progress } = require("../utils/rr_tracker_progress");
const { escapeRegex, filterFromQuery, withProgress } = require("../utils/rr_tracker_filters");
const Demob = require("../models/rr_tracker_demob");
const { identifierKey, transaction, errorResponse, problem } = require("../utils/rr_tracker_demob");
const { getGfsBucket } = require("../config/db");

const PAGE_SIZE = 20;
const MAX_BACKUP_BYTES = 50 * 1024 * 1024;
const BACKUP_FORMAT = "sas-subcon-rr-tracker";
async function syncImportedWorkflowStatuses() {
    if (typeof RrTrackerItem.updateMany !== "function") return;
    await RrTrackerItem.updateMany(
        { "source.status": /^\s*(close|closed|short close|short closed)\s*$/i, "tracking.workflowStatus": { $nin: ["Closed", "Cancelled", "Completed"] } },
        { $set: { "tracking.workflowStatus": "Closed" } }
    );
    await RrTrackerItem.updateMany(
        { "tracking.workflowStatus": { $exists: false } },
        [
            { $set: { "tracking.workflowStatus": { $cond: [
                { $regexMatch: { input: { $ifNull: ["$source.status", ""] }, regex: /^\s*(close|closed|short close|short closed)\s*$/i } },
                "Closed",
                "Open"
            ] } } }
        ],
        { updatePipeline: true }
    );
}
async function pruneMissingEvidence() {
    try {
        const bucket = getGfsBucket();
        const records = await RrTrackerItem.find({ "tracking.evidence.0": { $exists: true } }).select("_id tracking.evidence").lean();
        for (const record of records) {
            const missingIds = [];
            for (const evidence of record.tracking.evidence || []) {
                try {
                    if (!await bucket.find({ _id: evidence.gridfsId }).hasNext()) missingIds.push(evidence._id);
                } catch (_) {
                    missingIds.push(evidence._id);
                }
            }
            if (missingIds.length) {
                await RrTrackerItem.updateOne(
                    { _id: record._id },
                    { $pull: { "tracking.evidence": { _id: { $in: missingIds } } } }
                );
            }
        }
    } catch (_) {
        // Evidence pruning is best-effort; RR records remain available.
    }
}
async function findItems(query) {
    const items = await RrTrackerItem.find(filterFromQuery(query)).sort({ "source.requestedDate": -1, _id: -1 }).lean();
    return items.map(withProgress);
}

function itemEtag(item) {
    const version = Number.isInteger(item.__v) ? item.__v : 0;
    return `"rr-${version}"`;
}

function setItemEtag(res, item) {
    res.setHeader("ETag", itemEtag(item));
}

function ifMatchMatches(req, item) {
    const ifMatch = req.headers && req.headers["if-match"];
    if (!ifMatch) return true;
    return ifMatch.split(",").some(value => {
        const token = value.trim();
        return token === "*" || token === itemEtag(item) || token === `W/${itemEtag(item)}`;
    });
}

async function sendConflict(res, req, item, message) {
    if (!item) return res.status(409).json({ message });
    setItemEtag(res, item);
    const raw = item.toObject ? item.toObject() : item;
    let conflictItem = raw;
    if (raw.source && raw.tracking) {
        try { conflictItem = withProgress(raw); } catch (_) { conflictItem = raw; }
    }
    return res.status(409).json({
        message,
        item: conflictItem,
        etag: itemEtag(item)
    });
}

function handleError(res, error, context) {
    if (error.statusCode === 400 || error.name === "ValidationError" || error.name === "CastError") return res.status(400).json({ message: error.message });
    console.error(`RR tracker ${context} failed:`, error);
    return res.status(500).json({ message: `Unable to ${context}. Please try again.` });
}

exports.page = async (req, res) => {
    try {
        await syncImportedWorkflowStatuses();
        await pruneMissingEvidence();
        return res.render("rr_tracker", {
            user: req.user,
            canImport: (req.user.pagePermissions["rr-tracker"] || []).includes("create"),
            canEdit: (req.user.pagePermissions["rr-tracker"] || []).includes("edit")
        });
    } catch (error) {
        return handleError(res, error, "initialize RR tracker");
    }
};

exports.getItem = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: "Invalid RR item ID." });
    try {
        await pruneMissingEvidence();
        const item = await RrTrackerItem.findById(req.params.id).lean();
        if (!item) return res.status(404).json({ message: "RR item not found." });
        setItemEtag(res, item);
        const ifNoneMatch = req.headers && req.headers["if-none-match"];
        if (ifNoneMatch && ifNoneMatch.split(",").some(value => value.trim() === itemEtag(item))) {
            return res.status(304).end();
        }
        return res.json({ item: withProgress(item), etag: itemEtag(item) });
    } catch (error) {
        return handleError(res, error, "load RR item");
    }
};

exports.list = async (req, res) => {
    try {
        await syncImportedWorkflowStatuses();
        await pruneMissingEvidence();
        const filter = filterFromQuery(req.query, req.query.tab || "all", req.user);
        const pageValue = req.query.page === undefined ? "1" : req.query.page;
        if (typeof pageValue !== "string" || !/^[1-9]\d{0,6}$/.test(pageValue)) {
            const error = new Error("Invalid page number.");
            error.statusCode = 400;
            throw error;
        }
        const now = new Date();
        const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
        const [allCount, pendingCount, completedCount, important, due, inspectionPending, openCount, closedCount, workingCount, holdCount, awaitingCount, mineCount, unassignedCount] = await Promise.all([
            RrTrackerItem.countDocuments(filterFromQuery(req.query, "all", req.user)),
            RrTrackerItem.countDocuments(filterFromQuery(req.query, "pending", req.user)),
            RrTrackerItem.countDocuments(filterFromQuery(req.query, "completed", req.user)),
            RrTrackerItem.countDocuments({ $and: [filter, { "tracking.important": true }] }),
            RrTrackerItem.countDocuments({ $and: [filter, { "tracking.followUpDate": { $gt: "", $lte: today } }] }),
            RrTrackerItem.countDocuments({ $and: [filter, { "tracking.vehicles.inspection": { $in: ["Pending", "Reinspection pending"] } }] }),
            RrTrackerItem.countDocuments(filterFromQuery(req.query, "open", req.user)),
            RrTrackerItem.countDocuments(filterFromQuery(req.query, "closed", req.user)),
            RrTrackerItem.countDocuments(filterFromQuery(req.query, "working", req.user)),
            RrTrackerItem.countDocuments(filterFromQuery(req.query, "hold", req.user)),
            RrTrackerItem.countDocuments(filterFromQuery(req.query, "awaiting", req.user)),
            RrTrackerItem.countDocuments(filterFromQuery(req.query, "mine", req.user)),
            RrTrackerItem.countDocuments(filterFromQuery(req.query, "unassigned", req.user))
        ]);
        const total = req.query.tab === "completed" ? completedCount :
            req.query.tab === "pending" ? pendingCount :
            req.query.tab === "open" ? openCount :
            req.query.tab === "closed" ? closedCount :
            req.query.tab === "working" ? workingCount :
            req.query.tab === "hold" ? holdCount :
            req.query.tab === "awaiting" ? awaitingCount :
            req.query.tab === "mine" ? mineCount :
            req.query.tab === "unassigned" ? unassignedCount : allCount;
        const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        const page = Math.min(Number(pageValue), pages);
        const items = await RrTrackerItem.find(filter).sort({ "source.requestedDate": -1, _id: -1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean();
        return res.json({ items: items.map(withProgress), page, pages, total, pageSize: PAGE_SIZE, summary: { important, due, inspectionPending, allCount, pendingCount, completedCount, openCount, closedCount, workingCount, holdCount, awaitingCount, mineCount, unassignedCount } });
    }
    catch (error) {
        if (!error.statusCode && ["Invalid filter.", "Filter is too long.", "Invalid important filter.", "Invalid tab."].includes(error.message)) error.statusCode = 400;
        return handleError(res, error, "load RR items");
    }
};

exports.users = async (req, res) => {
    try {
        const users = await User.find({ status: "Active" }).select("_id name role").sort({ name: 1 }).lean();
        return res.json({ users });
    } catch (error) {
        return handleError(res, error, "load RR owners");
    }
};

exports.create = async (req, res) => {
    const body = req.body || {};
    const source = body.source || {};
    const tracking = body.tracking || {};
    const requiredSource = ["rr", "site", "project", "item", "purpose"];
    if (requiredSource.some(key => typeof source[key] !== "string" || !source[key].trim())) {
        return res.status(400).json({ message: "RR number, site, project, equipment and purpose are required." });
    }
    if (!Number.isSafeInteger(source.requestedQty) || source.requestedQty < 0) {
        return res.status(400).json({ message: "Requested quantity must be a whole number of zero or more." });
    }
    for (const key of ["requestedDate", "requiredDate", "approvalDate"]) {
        if (source[key] !== undefined && !validDate(source[key])) return res.status(400).json({ message: `Invalid ${key}.` });
    }
    const workflowStatus = enums.workflowStatus.includes(tracking.workflowStatus) ? tracking.workflowStatus : "Open";
    if (["Hold", "Closed", "Cancelled"].includes(workflowStatus) && !validString(tracking.statusReason, 1000)) {
        return res.status(400).json({ message: "A status reason is required for this status." });
    }
    if (!validString(tracking.statusReason, 1000) || (tracking.nextReviewDate && !validDate(tracking.nextReviewDate))) {
        return res.status(400).json({ message: "Invalid status reason or next review date." });
    }
    try {
        const normalizedSource = {};
        for (const key of ["rr", "site", "project", "contract", "item", "purpose", "requester", "priority", "requestedDate", "requiredDate", "approvalDate", "duration", "approval", "status", "allocation", "remarks", "hoRemarks"]) {
            if (typeof source[key] === "string") normalizedSource[key] = source[key].trim();
        }
        normalizedSource.requestedQty = source.requestedQty;
        normalizedSource.allocatedQty = Number.isSafeInteger(source.allocatedQty) && source.allocatedQty >= 0 ? source.allocatedQty : null;
        normalizedSource.pendingQty = Number.isSafeInteger(source.pendingQty) && source.pendingQty >= 0 ? source.pendingQty : null;
        normalizedSource.importedAt = new Date();
        const matchKey = JSON.stringify([normalizedSource.rr, normalizedSource.site, normalizedSource.project || "", normalizedSource.item].map(normalize));
        const purposeKey = normalize(normalizedSource.purpose);
        const existing = await RrTrackerItem.findOne({ matchKey, purposeKey }).lean();
        if (existing) return res.status(409).json({ message: "An RR with the same RR, site, project, equipment and purpose already exists." });
        let ownerName = "";
        let ownerId = "";
        if (tracking.ownerId) {
            if (!mongoose.isValidObjectId(tracking.ownerId)) return res.status(400).json({ message: "Invalid RR owner." });
            const owner = await User.findById(tracking.ownerId).select("name").lean();
            if (!owner) return res.status(400).json({ message: "RR owner was not found." });
            ownerId = String(owner._id);
            ownerName = owner.name;
        }
        const now = new Date();
        const item = await RrTrackerItem.create({
            matchKey,
            purposeKey,
            source: normalizedSource,
            tracking: {
                important: Boolean(tracking.important),
                workflowStatus,
                statusReason: tracking.statusReason || "",
                nextReviewDate: tracking.nextReviewDate || "",
                ownerName,
                ownerId,
                working: Boolean(tracking.ownerId),
                workingBy: ownerName,
                workingById: ownerId,
                rrApproval: tracking.rrApproval || "",
                prStatus: tracking.prStatus || "Unknown",
                prNumber: tracking.prNumber || "",
                sourcing: tracking.sourcing || "Unknown",
                poStatus: tracking.poStatus || "Unknown",
                poNumber: tracking.poNumber || "",
                blocker: tracking.blocker || "",
                actionBy: tracking.actionBy || "",
                nextAction: tracking.nextAction || "",
                followUpDate: tracking.followUpDate || "",
                baselineCompleted: Number.isSafeInteger(tracking.baselineCompleted) && tracking.baselineCompleted >= 0 ? tracking.baselineCompleted : null,
                vehicles: [],
                evidence: []
            },
            history: [{ at: now, by: req.user.name || req.user.role, kind: "Follow-up", note: `RR created manually with workflow status ${workflowStatus}${tracking.statusReason ? `: ${tracking.statusReason}` : ""}${ownerName ? `; owner: ${ownerName}` : ""}` }]
        });
        return res.status(201).json({ message: "RR created.", item: withProgress(item.toObject()) });
    } catch (error) {
        if (error.code === 11000) return res.status(409).json({ message: "An identical RR already exists." });
        return handleError(res, error, "create RR");
    }
};

exports.importExcel = async (req, res) => {
    if (!req.file) return res.status(400).json({ message: "Select an Excel workbook." });
    let parsed;
    try { parsed = parseWorkbook(req.file.buffer); }
    catch (error) {
        console.error("RR workbook parsing failed:", error.message);
        return res.status(400).json({ message: `Unable to read tracker workbook: ${error.message}` });
    }
    if (!parsed.rows.length) return res.status(400).json({ message: "No valid RR rows found. Check the MPR-RR STATUS sheet.", issues: parsed.issues });
    const counts = new Map();
    for (const row of parsed.rows) {
        const key = JSON.stringify([row.matchKey, row.purposeKey]);
        counts.set(key, (counts.get(key) || 0) + 1);
    }
    let created = 0;
    let updated = 0;
    try {
        const existing = await RrTrackerItem.find({ "source.rr": { $in: [...new Set(parsed.rows.map(row => row.source.rr))].map(rr => new RegExp(`^${escapeRegex(rr)}$`, "i")) } }).select("matchKey purposeKey source tracking __v").lean();
        const grouped = new Map();
        for (const item of existing) {
            if (!grouped.has(item.matchKey)) grouped.set(item.matchKey, []);
            grouped.get(item.matchKey).push(item);
        }
        const originalGroups = new Set(grouped.keys());
        for (const row of parsed.rows) {
            const key = JSON.stringify([row.matchKey, row.purposeKey]);
            if (counts.get(key) > 1) {
                parsed.issues.push(`Row ${row.rowNumber}: duplicate RR item in workbook; skipped for review.`);
                continue;
            }
            const matches = grouped.get(row.matchKey) || [];
            const exact = matches.find(item => item.purposeKey === row.purposeKey);
            const movedMatch = existing.some(item => item.matchKey !== row.matchKey &&
                item.purposeKey === row.purposeKey &&
                String(item.source.item || "").trim().toUpperCase() === row.source.item.trim().toUpperCase() &&
                String(item.source.rr || "").trim().toUpperCase() === row.source.rr.trim().toUpperCase());
            if (!exact && (originalGroups.has(row.matchKey) || movedMatch)) {
                parsed.issues.push(`Row ${row.rowNumber}: similar existing RR item has different identifying details; skipped for review.`);
                continue;
            }
            const status = Object.prototype.hasOwnProperty.call(row.source, "status") ? row.source.status : exact && exact.source.status;
            if (!/^\s*(open|close|closed|short close|short closed)\s*$/i.test(status || "")) {
                parsed.issues.push(`Row ${row.rowNumber}: RR status is not OPEN or a recognized closed status; review it in the All tab.`);
            }
            row.source.importedAt = new Date();
            if (exact) {
                const changes = ["approval", "status", "requestedQty", "allocatedQty", "pendingQty", "requiredDate"]
                    .filter(field => Object.prototype.hasOwnProperty.call(row.source, field) && String(exact.source[field] == null ? "" : exact.source[field]) !== String(row.source[field] == null ? "" : row.source[field]))
                    .map(field => `${field}: ${exact.source[field] == null || exact.source[field] === "" ? "unknown" : exact.source[field]} -> ${row.source[field] == null || row.source[field] === "" ? "unknown" : row.source[field]}`);
                const update = { $set: Object.fromEntries(Object.entries(row.source).map(([field, value]) => [`source.${field}`, value])), $inc: { __v: 1 } };
                if (/^\s*(close|closed|short close|short closed)\s*$/i.test(row.source.status || "")) {
                    update.$set["tracking.workflowStatus"] = ["Closed", "Cancelled", "Completed"].includes(exact.tracking?.workflowStatus) ? exact.tracking.workflowStatus : "Closed";
                } else if (/^\s*open\s*$/i.test(row.source.status || "") && !["Closed", "Cancelled", "Completed", "Hold", "Awaiting approval", "Awaiting PR", "Awaiting PO", "Awaiting documents", "Under mobilization", "In progress"].includes(exact.tracking?.workflowStatus)) {
                    update.$set["tracking.workflowStatus"] = "Open";
                }
                const history = [];
                if (changes.length) history.push({ at: row.source.importedAt, by: req.user.name || req.user.role, kind: "Excel update", note: changes.join("; ") });
                for (const [field, kind] of [["remarks", "Excel remark"], ["hoRemarks", "HO remark"], ["allocation", "Allocation"]]) {
                    if (Object.prototype.hasOwnProperty.call(row.source, field) && (exact.source[field] || "") !== (row.source[field] || "")) {
                        history.push({ at: row.source.importedAt, by: req.user.name || req.user.role, kind, note: row.source[field] || "Cleared in Excel" });
                    }
                }
                if (history.length) update.$push = { history: { $each: history } };
                const result = await RrTrackerItem.updateOne({ _id: exact._id, __v: exact.__v }, update);
                if (result.matchedCount === 0) {
                    parsed.issues.push(`Row ${row.rowNumber}: RR item changed during import; review and re-upload this row.`);
                    continue;
                }
                updated++;
            } else {
                const history = [["remarks", "Excel remark"], ["hoRemarks", "HO remark"], ["allocation", "Allocation"]]
                    .filter(([field]) => row.source[field])
                    .map(([field, kind]) => ({ at: row.source.importedAt, by: req.user.name || req.user.role, kind, note: row.source[field] }));
                const initialWorkflowStatus = /^\s*(close|closed|short close|short closed)\s*$/i.test(row.source.status || "") ? "Closed" : "Open";
                const item = await RrTrackerItem.create({
                    matchKey: row.matchKey,
                    purposeKey: row.purposeKey,
                    source: row.source,
                    tracking: { workflowStatus: initialWorkflowStatus, started: false, vehicles: [], evidence: [] },
                    history
                });
                matches.push(item);
                grouped.set(row.matchKey, matches);
                created++;
            }
        }
        return res.json({ message: `Import complete: ${created} created, ${updated} updated, ${parsed.issues.length} warning(s). Missing rows were not removed.`, created, updated, issues: parsed.issues });
    } catch (error) {
        console.error("RR import failed:", error);
        return res.status(500).json({ message: `Import stopped after ${created} created and ${updated} updated. Review the data before retrying.`, issues: parsed.issues });
    }
};

const enums = {
    workflowStatus: ["Open", "In progress", "Hold", "Awaiting approval", "Awaiting PR", "Awaiting PO", "Awaiting documents", "Under mobilization", "Completed", "Closed", "Cancelled"],
    rrApproval: ["", "Unknown", "Pending", "Approved", "Rejected"],
    prStatus: ["Unknown", "Not created", "Created", "Sent to procurement"],
    sourcing: ["Unknown", "Procurement", "Internal transfer", "SAS owned", "Mixed"],
    poStatus: ["Unknown", "Not applicable", "Pending request", "Requested", "Created"]
};
const vehicleEnums = {
    operator: ["Unknown", "With operator", "Without operator", "Arranged separately"],
    vehicleDocs: ["Unknown", "Pending", "Received", "Shared", "Approved", "Rejected"],
    operatorDocs: ["Unknown", "Pending", "Received", "Shared", "Approved", "Rejected", "Not applicable"],
    inspection: ["Unknown", "Pending", "Passed", "Failed", "Reinspection pending"]
};
function validString(value, max) { return typeof value === "string" && value.length <= max; }
function validDate(value) { return value === "" || (typeof value === "string" && dateText(value) === value); }

exports.update = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: "Invalid RR item ID." });
    const t = req.body && req.body.tracking;
    if (t && typeof t === "object") {
        t.working = typeof t.working === "boolean" ? t.working : false;
        t.workflowStatus = enums.workflowStatus.includes(t.workflowStatus) ? t.workflowStatus : "Open";
        t.statusReason = typeof t.statusReason === "string" ? t.statusReason : "";
        t.ownerName = typeof t.ownerName === "string" ? t.ownerName : "";
        t.ownerId = typeof t.ownerId === "string" ? t.ownerId : "";
        t.nextReviewDate = typeof t.nextReviewDate === "string" ? t.nextReviewDate : "";
    }
    if (!t || typeof t !== "object" || typeof t.important !== "boolean" ||
        Object.entries(enums).some(([key, values]) => !values.includes(t[key])) ||
        !(t.baselineCompleted === null || (Number.isSafeInteger(t.baselineCompleted) && t.baselineCompleted >= 0)) ||
        !validString(t.prNumber, 100) || !validString(t.poNumber, 100) ||
        !validString(t.blocker, 1000) || !validString(t.actionBy, 200) || !validString(t.nextAction, 1000) ||
        !validDate(t.followUpDate) || !Array.isArray(t.vehicles) || t.vehicles.length > 100 ||
        !validString(req.body.note, 1000)) return res.status(400).json({ message: "Invalid tracking details." });
    t.statusReason = typeof t.statusReason === "string" ? t.statusReason : "";
    t.ownerName = typeof t.ownerName === "string" ? t.ownerName : "";
    t.ownerId = typeof t.ownerId === "string" ? t.ownerId : "";
    t.nextReviewDate = typeof t.nextReviewDate === "string" ? t.nextReviewDate : "";
    if (["Hold", "Closed", "Cancelled"].includes(t.workflowStatus) && !t.statusReason.trim()) {
        return res.status(400).json({ message: "A status reason is required for Hold, Closed or Cancelled." });
    }
    const identifiers = new Set();
    for (const v of t.vehicles) {
        if (!v || !validString(v.identifier, 100) || !v.identifier.trim() || !validString(v.source, 200) ||
            !validString(v.location, 200) || !validString(v.notes, 1000) || !validDate(v.arrivalDate) ||
            typeof v.completed !== "boolean" || typeof v.includedInBaseline !== "boolean" ||
            (v.includedInBaseline && !v.completed) ||
            Object.entries(vehicleEnums).some(([key, values]) => !values.includes(v[key]))) return res.status(400).json({ message: "Invalid vehicle details." });
        const key = identifierKey(v.identifier);
        if (identifiers.has(key)) return res.status(400).json({ message: "Vehicle identifiers must be unique within the RR item." });
        identifiers.add(key);
    }
    if (!Number.isInteger(req.body.version) || req.body.version < 0) return res.status(400).json({ message: "Missing record version. Reload and try again." });
    try {
        const initial = await RrTrackerItem.findById(req.params.id);
        if (!initial) throw problem(404, "RR item not found.");
        if (!ifMatchMatches(req, initial)) return sendConflict(res, req, initial, "This item changed before the save could be applied.");
        if (initial.__v !== req.body.version) throw problem(409, "This item was changed by another user. Reload before saving.");
        const hasLinkedVehicles = initial.tracking.vehicles.some(vehicle => vehicle.demobPlanId);
        const save = async session => {
        const item = session ? await RrTrackerItem.findById(req.params.id).session(session) : initial;
        if (!item) throw problem(404, "RR item not found.");
        if (item.__v !== req.body.version) throw problem(409, "This item was changed by another user. Reload before saving.");
        const linked = new Map(item.tracking.vehicles.filter(vehicle => vehicle.demobPlanId).map(vehicle => [identifierKey(vehicle.identifier), vehicle]));
        for (const [key, vehicle] of linked) {
            const next = t.vehicles.find(entry => identifierKey(entry.identifier) === key);
            if (!next || next.identifier.trim() !== vehicle.identifier) throw problem(409, "Linked demobilization vehicles cannot be renamed or removed here. Release the allocation from demobilization plans.");
            const plan = await Demob.findById(vehicle.demobPlanId).session(session);
            if (!plan || String(plan.allocatedRr) !== String(item._id) || plan.status !== (vehicle.completed ? "Transferred" : "Allocated")) {
                throw problem(409, "The linked demobilization plan is inconsistent. Contact an administrator.");
            }
            if (next.completed !== vehicle.completed) {
                if (!next.completed) {
                    const pattern = new RegExp(`^\\s*${escapeRegex(plan.identifierKey).replace(/ /g, "\\s+")}\\s*$`, "i");
                    const existing = await RrTrackerItem.findOne({ _id: { $ne: item._id }, "tracking.vehicles": { $elemMatch: { identifier: pattern, completed: { $ne: true } } } }).session(session);
                    if (existing) throw problem(409, "This vehicle is already recorded as an incomplete unit on another RR.");
                }
                plan.status = next.completed ? "Transferred" : "Allocated";
                plan.history.push({ by: req.user.name || req.user.role, note: next.completed ? "Site completion recorded." : "Site completion undone; vehicle reserved again." });
                await plan.save({ session });
            }
        }
        const nextProgress = progress(item.source, t);
        if (nextProgress.issue) throw problem(400, nextProgress.issue);
        const previous = progress(item.source, item.tracking);
        const previousApproval = item.tracking.rrApproval || "";
        const previousWorkflowStatus = item.tracking.workflowStatus || "Open";
        const previousWorking = Boolean(item.tracking.working);
        const previousWorkingBy = item.tracking.workingBy || "";
        const previousOwnerName = item.tracking.ownerName || "";
        const reopened = Boolean(item.tracking.reopened) && nextProgress.fullyCompleted;
        const oldVehicles = new Map((item.tracking.vehicles || []).map(vehicle => [vehicle.identifier.trim().toUpperCase(), vehicle]));
        const vehicleChanges = [];
        for (const vehicle of t.vehicles) {
            const key = vehicle.identifier.trim().toUpperCase();
            const old = oldVehicles.get(key);
            if (vehicle.completed !== Boolean(old && old.completed) || vehicle.includedInBaseline !== Boolean(old && old.includedInBaseline)) {
                vehicleChanges.push(`${vehicle.identifier}: ${vehicle.completed ? "completed" : "pending"}${vehicle.includedInBaseline ? " (included in previous completed units)" : ""}`);
            }
            oldVehicles.delete(key);
        }
        for (const vehicle of oldVehicles.values()) {
            if (vehicle.completed) vehicleChanges.push(`${vehicle.identifier}: removed from tracking`);
        }
        item.tracking = {
            important: t.important,
            working: t.working,
            workingBy: t.working ? (req.user.name || req.user.role || "") : "",
            workingById: t.working ? String(req.user.id || req.user.userid || "") : "",
            ownerName: t.ownerName,
            ownerId: t.ownerId,
            workflowStatus: t.workflowStatus,
            statusReason: t.statusReason,
            nextReviewDate: t.nextReviewDate,
            evidence: item.tracking.evidence || [],
            rrApproval: t.rrApproval, baselineCompleted: t.baselineCompleted, reopened, started: true,
            prStatus: t.prStatus, prNumber: t.prNumber, sourcing: t.sourcing,
            poStatus: t.poStatus, poNumber: t.poNumber, blocker: t.blocker, actionBy: t.actionBy,
            nextAction: t.nextAction, followUpDate: t.followUpDate,
            vehicles: t.vehicles.map(v => ({
                identifier: v.identifier, source: v.source, operator: v.operator, vehicleDocs: v.vehicleDocs,
                operatorDocs: v.operatorDocs, inspection: v.inspection, location: v.location,
                arrivalDate: v.arrivalDate, completed: v.completed, includedInBaseline: v.includedInBaseline, notes: v.notes,
                demobPlanId: linked.get(identifierKey(v.identifier))?.demobPlanId
            }))
        };
        const note = req.body.note.trim();
        const changes = [];
        if (previousWorkflowStatus !== t.workflowStatus) changes.push(`Workflow status: ${previousWorkflowStatus} -> ${t.workflowStatus}`);
        if (previousOwnerName !== t.ownerName) changes.push(`Owner: ${previousOwnerName || "unassigned"} -> ${t.ownerName || "unassigned"}`);
        if (t.statusReason) changes.push(`Status reason: ${t.statusReason}`);
        if (previousApproval !== t.rrApproval) changes.push(`RR approval: ${previousApproval || "Use Excel"} -> ${t.rrApproval || "Use Excel"}`);
        if (previousWorking !== t.working) changes.push(t.working ? `Working marker: started by ${req.user.name || req.user.role || "user"}` : `Working marker: cleared${previousWorkingBy ? ` (was ${previousWorkingBy})` : ""}`);
        if (previous.baseline !== nextProgress.baseline) changes.push(`Previously completed: ${previous.baseline == null ? "unconfirmed" : previous.baseline} -> ${nextProgress.baseline == null ? "unconfirmed" : nextProgress.baseline}`);
        if (previous.completed !== nextProgress.completed || previous.trackedCompleted !== nextProgress.trackedCompleted) changes.push(`Completed quantity: ${previous.completed == null ? "unconfirmed" : previous.completed} -> ${nextProgress.completed == null ? "unconfirmed" : nextProgress.completed}`);
        if (vehicleChanges.length) changes.push(`Units: ${vehicleChanges.join(", ")}`);
        item.history.push({ by: req.user.name || req.user.role, kind: "Follow-up", note: `${note ? `${note} - ` : ""}${changes.length ? `${changes.join("; ")}; ` : ""}PR: ${t.prStatus}; PO: ${t.poStatus}; blocker: ${t.blocker || "none"}; next action: ${t.nextAction || "none"}; vehicles: ${t.vehicles.length}` });
        await item.save(session ? { session } : undefined);
        return withProgress(item.toObject());
        };
        const saved = hasLinkedVehicles ? await transaction(save) : await save(null);
        setItemEtag(res, saved);
        return res.json({ message: "Tracking saved.", item: saved });
    } catch (error) {
        if (error.statusCode === 409) {
            const latest = await RrTrackerItem.findById(req.params.id);
            if (latest) return sendConflict(res, req, latest, error.message);
        }
        if (error.statusCode || error.code === 11000 || error.code === 20 || error.name === "VersionError") return errorResponse(res, error, "save tracking");
        return handleError(res, error, "save tracking");
    }
};

exports.uploadEvidence = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: "Invalid RR item ID." });
    if (!req.file) return res.status(400).json({ message: "Select an image or voice recording." });
    try {
        const item = await RrTrackerItem.findById(req.params.id);
        if (!item) return res.status(404).json({ message: "RR item not found." });
        const bucket = getGfsBucket();
        const gridfsId = await new Promise((resolve, reject) => {
            const stream = bucket.openUploadStream(req.file.originalname || "rr-evidence", {
                contentType: req.file.mimetype,
                metadata: { rrItemId: String(item._id), uploadedBy: req.user.name || req.user.role }
            });
            stream.on("error", reject);
            stream.on("finish", () => resolve(stream.id));
            stream.end(req.file.buffer);
        });
        const kind = req.file.mimetype.startsWith("image/") ? "Image" : "Voice";
        const attachment = {
            gridfsId,
            name: req.file.originalname || `${kind.toLowerCase()}-evidence`,
            mimeType: req.file.mimetype,
            size: req.file.size,
            kind,
            uploadedBy: req.user.name || req.user.role || "User",
            uploadedAt: new Date()
        };
        if (!Array.isArray(item.tracking.evidence)) item.tracking.evidence = [];
        item.tracking.evidence.push(attachment);
        item.history.push({
            by: attachment.uploadedBy,
            kind: "Follow-up",
            note: `${kind} evidence attached: ${attachment.name}`
        });
        await item.save();
        return res.json({ message: `${kind} attached.`, attachment: item.tracking.evidence[item.tracking.evidence.length - 1] });
    } catch (error) {
        return handleError(res, error, "attach evidence");
    }
};

exports.downloadEvidence = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.attachmentId)) {
        return res.status(400).json({ message: "Invalid evidence link." });
    }
    try {
        const item = await RrTrackerItem.findById(req.params.id).select("tracking.evidence").lean();
        if (!item) return res.status(404).json({ message: "RR item not found." });
        const attachment = (item.tracking.evidence || []).find(entry => String(entry._id) === req.params.attachmentId);
        if (!attachment) return res.status(404).json({ message: "Evidence not found." });
        const file = await getGfsBucket().find({ _id: attachment.gridfsId }).hasNext();
        if (!file) return res.status(404).json({ message: "Evidence file is no longer available." });
        res.setHeader("Content-Type", attachment.mimeType);
        res.setHeader("Content-Disposition", `inline; filename="${String(attachment.name).replace(/["\\]/g, "_")}"`);
        res.setHeader("Cache-Control", "private, max-age=300");
        getGfsBucket().openDownloadStream(attachment.gridfsId).on("error", () => {
            if (!res.headersSent) res.status(404).json({ message: "Evidence file not found." });
            else res.end();
        }).pipe(res);
    } catch (error) {
        return handleError(res, error, "download evidence");
    }
};

exports.updateEvidence = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.attachmentId)) return res.status(400).json({ message: "Invalid evidence link." });
    const caption = req.body && req.body.caption;
    if (typeof caption !== "string" || caption.length > 500) return res.status(400).json({ message: "Invalid evidence caption." });
    try {
        const item = await RrTrackerItem.findById(req.params.id);
        if (!item) return res.status(404).json({ message: "RR item not found." });
        const attachment = (item.tracking.evidence || []).find(entry => String(entry._id) === req.params.attachmentId);
        if (!attachment) return res.status(404).json({ message: "Evidence not found." });
        attachment.caption = caption.trim();
        item.history.push({ by: req.user.name || req.user.role, kind: "Follow-up", note: `Evidence caption updated: ${attachment.name}` });
        await item.save();
        return res.json({ message: "Evidence caption updated.", attachment });
    } catch (error) {
        return handleError(res, error, "update evidence");
    }
};

exports.deleteEvidence = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.attachmentId)) return res.status(400).json({ message: "Invalid evidence link." });
    try {
        const item = await RrTrackerItem.findById(req.params.id);
        if (!item) return res.status(404).json({ message: "RR item not found." });
        const index = (item.tracking.evidence || []).findIndex(entry => String(entry._id) === req.params.attachmentId);
        if (index < 0) return res.status(404).json({ message: "Evidence not found." });
        const attachment = item.tracking.evidence[index];
        try {
            await getGfsBucket().delete(attachment.gridfsId);
        } catch (error) {
            if (error.code !== "ENOENT" && !/FileNotFound|not found/i.test(error.message || "")) throw error;
        }
        item.tracking.evidence.splice(index, 1);
        item.history.push({ by: req.user.name || req.user.role, kind: "Follow-up", note: `Evidence deleted: ${attachment.name}` });
        await item.save();
        return res.json({ message: "Evidence deleted." });
    } catch (error) {
        return handleError(res, error, "delete evidence");
    }
};

exports.changeWorkflow = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: "Invalid RR item ID." });
    let { ownerId } = req.body || {};
    const { status, reason, nextReviewDate, version } = req.body || {};
    if (!enums.workflowStatus.includes(status) || typeof reason !== "string" || reason.length > 1000 ||
        (nextReviewDate && !validDate(nextReviewDate)) || !Number.isInteger(version) || version < 0 ||
        (ownerId && !mongoose.isValidObjectId(ownerId))) {
        return res.status(400).json({ message: "Invalid workflow status change." });
    }
    if (["Hold", "Closed", "Cancelled"].includes(status) && !reason.trim()) {
        return res.status(400).json({ message: "A reason is required for Hold, Closed or Cancelled." });
    }
    try {
        const item = await RrTrackerItem.findById(req.params.id);
        if (!item) return res.status(404).json({ message: "RR item not found." });
        if (!ifMatchMatches(req, item)) return sendConflict(res, req, item, "This item changed before the workflow status could be saved.");
        if (item.__v !== version) return sendConflict(res, req, item, "This RR changed elsewhere. Reload and try again.");
        const previous = item.tracking.workflowStatus || "Open";
        let ownerName = "";
        if (ownerId) {
            const owner = await User.findById(ownerId).select("name").lean();
            if (!owner) return res.status(400).json({ message: "RR owner was not found." });
            ownerName = owner.name;
        } else if (ownerId === "") {
            ownerName = "";
        } else {
            ownerName = item.tracking.ownerName || "";
            ownerId = item.tracking.ownerId || "";
        }
        item.tracking.workflowStatus = status;
        item.tracking.statusReason = reason.trim();
        item.tracking.nextReviewDate = nextReviewDate || "";
        item.tracking.ownerName = ownerName;
        item.tracking.ownerId = ownerId || "";
        if (ownerId) {
            item.tracking.working = true;
            item.tracking.workingBy = ownerName;
            item.tracking.workingById = ownerId;
        } else {
            item.tracking.working = false;
            item.tracking.workingBy = "";
            item.tracking.workingById = "";
        }
        item.tracking.reopened = ["Open", "In progress", "Hold", "Awaiting approval", "Awaiting PR", "Awaiting PO", "Awaiting documents", "Under mobilization"].includes(status);
        item.history.push({
            by: req.user.name || req.user.role,
            kind: "Follow-up",
            note: `Workflow status: ${previous} -> ${status}${reason.trim() ? `; reason: ${reason.trim()}` : ""}${ownerName ? `; owner: ${ownerName}` : "; owner: unassigned"}${nextReviewDate ? `; next review: ${nextReviewDate}` : ""}`
        });
        await item.save();
        const updated = withProgress(item.toObject());
        setItemEtag(res, item);
        return res.json({ message: `Workflow changed to ${status}.`, item: updated, etag: itemEtag(item) });
    } catch (error) {
        if (error.name === "VersionError") {
            const latest = await RrTrackerItem.findById(req.params.id);
            if (latest) return sendConflict(res, req, latest, "This RR changed elsewhere. Reload and try again.");
        }
        return handleError(res, error, "change workflow status");
    }
};

exports.changeState = async (req, res) => {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: "Invalid RR item ID." });
    const { action, version } = req.body || {};
    if (!["reopen", "complete"].includes(action) || !Number.isInteger(version) || version < 0) {
        return res.status(400).json({ message: "Invalid RR state change. Reload and try again." });
    }
    try {
        const item = await RrTrackerItem.findById(req.params.id);
        if (!item) return res.status(404).json({ message: "RR item not found." });
        if (!ifMatchMatches(req, item) || item.__v !== version) return sendConflict(res, req, item, "This item was changed by another user. Reload before saving.");
        const current = progress(item.source, item.tracking);
        if ((action === "reopen" && !current.isCompleted) || (action === "complete" && (!current.fullyCompleted || !item.tracking.reopened))) {
            return res.status(400).json({ message: "This RR cannot be moved to that tab with its current quantities." });
        }
        item.tracking.reopened = action === "reopen";
        item.history.push({ by: req.user.name || req.user.role, kind: "Follow-up", note: action === "reopen" ? "RR reopened for follow-up." : "RR marked complete again." });
        await item.save();
        setItemEtag(res, item);
        return res.json({ message: action === "reopen" ? "RR reopened." : "RR marked complete.", item: withProgress(item.toObject()), etag: itemEtag(item) });
    } catch (error) {
        if (error.name === "VersionError") {
            const latest = await RrTrackerItem.findById(req.params.id);
            if (latest) return sendConflict(res, req, latest, "This item was changed by another user. Reload before saving.");
        }
        return handleError(res, error, "change RR state");
    }
};

exports.backup = async (req, res) => {
    try {
        const header = `${JSON.stringify({ format: BACKUP_FORMAT, version: 2, exportedAt: new Date().toISOString() }).slice(0, -1)},"items":[`;
        const chunks = [header];
        let bytes = Buffer.byteLength(header, "utf8") + 2;
        let first = true;
        for await (const item of RrTrackerItem.find({}).sort({ _id: 1 }).lean().cursor()) {
            const backupItem = { ...item };
            if (item.tracking?.evidence?.length) {
                backupItem.evidenceData = [];
                for (const attachment of item.tracking.evidence) {
                    try {
                        const data = await new Promise((resolve, reject) => {
                            const parts = [];
                            getGfsBucket().openDownloadStream(attachment.gridfsId)
                                .on("data", part => parts.push(part))
                                .on("error", reject)
                                .on("end", () => resolve(Buffer.concat(parts).toString("base64")));
                        });
                        backupItem.evidenceData.push({ attachmentId: String(attachment._id), name: attachment.name, mimeType: attachment.mimeType, data });
                    } catch (_) {
                        backupItem.evidenceData.push({ attachmentId: String(attachment._id), missing: true });
                    }
                }
            }
            const chunk = `${first ? "" : ","}${JSON.stringify(backupItem)}`;
            bytes += Buffer.byteLength(chunk, "utf8");
            if (bytes > MAX_BACKUP_BYTES) {
                return res.status(413).json({ message: "The tracker backup exceeds 50 MB. Use your MongoDB backup for this data." });
            }
            chunks.push(chunk);
            first = false;
        }
        chunks.push('],"demobilizations":[');
        bytes += Buffer.byteLength('],"demobilizations":[', "utf8");
        first = true;
        for await (const plan of Demob.find({}).sort({ _id: 1 }).lean().cursor()) {
            const chunk = `${first ? "" : ","}${JSON.stringify(plan)}`;
            bytes += Buffer.byteLength(chunk, "utf8");
            if (bytes > MAX_BACKUP_BYTES) return res.status(413).json({ message: "The tracker backup exceeds 50 MB. Use your MongoDB backup for this data." });
            chunks.push(chunk);
            first = false;
        }
        chunks.push("]}");
        res.setHeader("Content-Disposition", 'attachment; filename="rr-tracker-backup.json"');
        res.setHeader("Cache-Control", "no-store");
        return res.type("application/json").send(chunks.join(""));
    } catch (error) {
        return handleError(res, error, "download tracker backup");
    }
};

exports.restore = async (req, res) => {
    if (!req.file || !req.file.buffer) return res.status(400).json({ message: "Select an RR tracker backup." });
    let backup;
    try { backup = JSON.parse(req.file.buffer.toString("utf8")); }
    catch (error) { return res.status(400).json({ message: "The backup is not valid JSON." }); }
    if (!backup || backup.format !== BACKUP_FORMAT || ![1, 2].includes(backup.version) || !Array.isArray(backup.items) ||
        (backup.version === 2 && !Array.isArray(backup.demobilizations))) {
        return res.status(400).json({ message: "This is not a supported RR tracker backup." });
    }
    const records = [];
    const ids = new Set();
    const keys = new Set();
    for (let index = 0; index < backup.items.length; index++) {
        const raw = backup.items[index];
        const source = raw && raw.source;
        if (!raw || typeof raw !== "object" || Array.isArray(raw) || !mongoose.isValidObjectId(raw._id) ||
            !source || typeof source !== "object" || Array.isArray(source) ||
            !["rr", "site", "item", "purpose"].every(field => typeof source[field] === "string" && source[field].trim()) ||
            (source.project !== undefined && typeof source.project !== "string") ||
            raw.matchKey !== JSON.stringify([source.rr, source.site, source.project || "", source.item].map(normalize)) ||
            raw.purposeKey !== normalize(source.purpose)) {
            return res.status(400).json({ message: `Backup item ${index + 1} has invalid identifying details. Nothing was restored.` });
        }
        const id = String(raw._id);
        const key = JSON.stringify([raw.matchKey, raw.purposeKey]);
        if (ids.has(id) || keys.has(key)) return res.status(400).json({ message: `Backup item ${index + 1} is duplicated. Nothing was restored.` });
        ids.add(id); keys.add(key);
        try {
            const evidenceData = Array.isArray(raw.evidenceData) ? raw.evidenceData : [];
            const cleanRaw = { ...raw };
            delete cleanRaw.evidenceData;
            const item = new RrTrackerItem(cleanRaw, null, { strict: "throw" });
            await item.validate();
            item._backupEvidenceData = evidenceData;
            records.push(item);
        } catch (error) {
            return res.status(400).json({ message: `Backup item ${index + 1} has invalid tracker data. Nothing was restored.` });
        }
    }
    const plans = new Map();
    const allocatedKeys = new Set();
    for (const raw of backup.demobilizations || []) {
        try {
            if (!raw || !mongoose.isValidObjectId(raw._id) || plans.has(String(raw._id))) throw new Error("Invalid plan ID");
            const plan = new Demob(raw, null, { strict: "throw" });
            await plan.validate();
            if (identifierKey(plan.identifier) !== plan.identifierKey || dateText(plan.demobDate) !== plan.demobDate ||
                (["Allocated", "Transferred"].includes(plan.status) !== Boolean(plan.allocatedRr)) ||
                (plan.status === "Allocated" && allocatedKeys.has(plan.identifierKey))) throw new Error("Invalid plan");
            if (plan.status === "Allocated") allocatedKeys.add(plan.identifierKey);
            plans.set(String(plan._id), plan);
        } catch (error) {
            return res.status(400).json({ message: "Backup has invalid or duplicate demobilization plans. Nothing was restored." });
        }
    }
    const linkedPlans = new Set();
    for (const item of records) {
        for (const vehicle of item.tracking.vehicles) {
            if (!vehicle.demobPlanId) continue;
            const id = String(vehicle.demobPlanId), plan = plans.get(id);
            if (!plan || linkedPlans.has(id) || String(plan.allocatedRr) !== String(item._id) ||
                plan.identifierKey !== identifierKey(vehicle.identifier) || plan.status !== (vehicle.completed ? "Transferred" : "Allocated")) {
                return res.status(400).json({ message: "Backup has inconsistent demobilization links. Nothing was restored." });
            }
            linkedPlans.add(id);
        }
    }
    if ([...plans.values()].some(plan => plan.allocatedRr && !linkedPlans.has(String(plan._id)))) {
        return res.status(400).json({ message: "Backup has an unlinked demobilization allocation. Nothing was restored." });
    }
    let restored = 0;
    let skipped = 0;
    let restoredPlans = 0;
    let skippedPlans = 0;
    try {
        for (const item of records) {
            const group = item.tracking.vehicles.filter(vehicle => vehicle.demobPlanId).map(vehicle => plans.get(String(vehicle.demobPlanId)));
            try {
                const insert = async session => {
                    let query = RrTrackerItem.exists({ $or: [{ _id: item._id }, { matchKey: item.matchKey, purposeKey: item.purposeKey }] });
                    if (session) query = query.session(session);
                    if (await query) return false;
                    if (group.length && await Demob.exists({ _id: { $in: group.map(plan => plan._id) } }).session(session)) return false;
                    for (const plan of group) await plan.save({ session, timestamps: false });
                    if (item._backupEvidenceData?.length) {
                        for (const evidence of item._backupEvidenceData) {
                            if (evidence.missing || !evidence.data) continue;
                            const attachment = (item.tracking.evidence || []).find(entry => String(entry._id) === evidence.attachmentId);
                            if (!attachment) continue;
                            const gridfsId = await new Promise((resolve, reject) => {
                                const stream = getGfsBucket().openUploadStream(evidence.name || "rr-evidence", { contentType: evidence.mimeType });
                                stream.on("error", reject);
                                stream.on("finish", () => resolve(stream.id));
                                stream.end(Buffer.from(evidence.data, "base64"));
                            });
                            attachment.gridfsId = gridfsId;
                        }
                    }
                    await item.save(session ? { session, timestamps: false } : { timestamps: false });
                    return true;
                };
                const inserted = group.length ? await transaction(insert) : await insert(null);
                if (inserted) { restored++; restoredPlans += group.length; }
                else { skipped++; skippedPlans += group.length; }
            } catch (error) {
                if (error.code === 11000) { skipped++; skippedPlans += group.length; continue; }
                throw error;
            }
        }
        for (const plan of plans.values()) {
            if (linkedPlans.has(String(plan._id))) continue;
            if (await Demob.exists({ _id: plan._id })) { skippedPlans++; continue; }
            try { await plan.save({ timestamps: false }); restoredPlans++; }
            catch (error) { if (error.code === 11000) { skippedPlans++; continue; } throw error; }
        }
        return res.json({ message: `Restore complete: ${restored} RR item(s) and ${restoredPlans} demobilization plan(s) restored; ${skipped} item(s) and ${skippedPlans} plan(s) skipped. Existing data was not overwritten.`, restored, skipped, restoredPlans, skippedPlans });
    } catch (error) {
        console.error("RR tracker restore failed:", error);
        const status = error.code === 20 || error.codeName === "IllegalOperation" ? 503 : 500;
        return res.status(status).json({ message: `Restore stopped after ${restored} RR item(s) and ${restoredPlans} plan(s) restored. ${status === 503 ? "Linked allocations require a MongoDB replica set. " : ""}Existing data was not overwritten. Review before retrying.` });
    }
};

exports.exportExcel = async (req, res) => {
    try {
        const items = await findItems(req.query);
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet("RR tracker");
        sheet.columns = [
            ["RR", 20], ["Site", 16], ["Project", 20], ["Equipment", 28], ["Purpose", 45],
            ["Priority", 10], ["Required date", 15], ["Requested", 12], ["Excel allocated", 16], ["Excel pending", 16],
            ["Excel RR approval", 20], ["Excel RR status", 18], ["Important", 12], ["PR status", 22], ["PR number", 18],
            ["Source", 18], ["PO status", 18], ["PO number", 18], ["Blocker", 35], ["Action by", 20],
            ["Next action", 35], ["Follow-up date", 16], ["Allocation details", 35], ["Excel remarks", 35],
            ["Last imported", 22], ["HO remarks", 35], ["Requested date", 15],
            ["Recorded RR approval", 22], ["Previously completed", 22], ["Completed quantity", 22],
            ["Pending completion", 22], ["Workflow status", 22], ["Status reason", 40], ["Owner", 24],
            ["Next review date", 16], ["Evidence count", 16], ["Tracker status", 18], ["Progress warning", 40]
        ].map(([label, width]) => ({ header: label, width }));
        const vehicles = workbook.addWorksheet("Vehicles");
        vehicles.columns = ["RR", "Site", "Project", "Equipment", "Purpose", "Vehicle / asset", "Source", "Operator", "Vehicle documents", "Operator documents", "Inspection", "Current location", "Site arrival date", "Notes", "Completed", "Included in prior completed quantity"].map(header => ({ header, width: 25 }));
        for (const { source: s, tracking: t, progress: p, trackerStatus } of items) {
            sheet.addRow([s.rr, s.site, s.project, s.item, s.purpose, s.priority, s.requiredDate, s.requestedQty, s.allocatedQty, s.pendingQty, s.approval, s.status, t.important ? "Yes" : "No", t.prStatus, t.prNumber, t.sourcing, t.poStatus, t.poNumber, t.blocker, t.actionBy, t.nextAction, t.followUpDate, s.allocation, s.remarks, s.importedAt ? new Date(s.importedAt).toISOString() : "", s.hoRemarks, s.requestedDate, t.rrApproval || "Use Excel", p.baseline, p.completed, p.pending, t.workflowStatus || "Open", t.statusReason || "", t.ownerName || "", t.nextReviewDate || "", (t.evidence || []).length, trackerStatus, p.issue]);
            for (const v of t.vehicles || []) vehicles.addRow([s.rr, s.site, s.project, s.item, s.purpose, v.identifier, v.source, v.operator, v.vehicleDocs, v.operatorDocs, v.inspection, v.location, v.arrivalDate, v.notes, v.completed ? "Yes" : "No", v.includedInBaseline ? "Yes" : "No"]);
        }
        sheet.views = [{ state: "frozen", ySplit: 1 }];
        vehicles.views = [{ state: "frozen", ySplit: 1 }];
        const buffer = await workbook.xlsx.writeBuffer();
        res.setHeader("Content-Disposition", 'attachment; filename="rr-tracker.xlsx"');
        res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        return res.send(Buffer.from(buffer));
    } catch (error) {
        if (!error.statusCode && ["Invalid filter.", "Filter is too long.", "Invalid important filter.", "Invalid tab."].includes(error.message)) error.statusCode = 400;
        return handleError(res, error, "export RR items");
    }
};
