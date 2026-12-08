const mongoose = require("mongoose");
const Demob = require("../models/rr_tracker_demob");
const Item = require("../models/rr_tracker_item");
const { dateText } = require("../utils/rr_tracker_import");
const { escapeRegex, filterFromQuery, withProgress } = require("../utils/rr_tracker_filters");
const { identifierKey, transaction, errorResponse, problem } = require("../utils/rr_tracker_demob");

const PAGE_SIZE = 20;
const validId = id => mongoose.isValidObjectId(id);
const validVersion = value => Number.isInteger(value) && value >= 0;
const validText = (value, max, required = false) => typeof value === "string" && value.length <= max && (!required || Boolean(value.trim()));

function planInput(body) {
    if (!body || !validText(body.identifier, 100, true) || !validText(body.description, 300, true) ||
        !validText(body.fromSite, 200, true) || !validText(body.notes, 1000) ||
        typeof body.demobDate !== "string" || !body.demobDate || dateText(body.demobDate) !== body.demobDate) {
        throw problem(400, "Enter a vehicle ID, equipment description, source site and valid planned demobilization date.");
    }
    return {
        identifier: body.identifier.trim(), identifierKey: identifierKey(body.identifier),
        description: body.description.trim(), fromSite: body.fromSite.trim(),
        demobDate: body.demobDate, notes: body.notes.trim()
    };
}
function userName(req) { return req.user.name || req.user.role; }
function parsePage(query) {
    const value = query.page === undefined ? "1" : query.page;
    if (typeof value !== "string" || !/^[1-9]\d{0,6}$/.test(value)) throw problem(400, "Invalid page number.");
    return Number(value);
}

exports.list = async (req, res) => {
    try {
        const pageNumber = parsePage(req.query);
        const { search = "", status = "" } = req.query;
        if (typeof search !== "string" || search.length > 100 || typeof status !== "string" ||
            (status && !["Available", "Allocated", "Transferred", "Cancelled"].includes(status))) throw problem(400, "Invalid demobilization filter.");
        const filter = {};
        if (status) filter.status = status;
        if (search.trim()) {
            const regex = new RegExp(escapeRegex(search.trim()), "i");
            filter.$or = ["identifier", "description", "fromSite"].map(field => ({ [field]: regex }));
        }
        const total = await Demob.countDocuments(filter);
        const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        const page = Math.min(pageNumber, pages);
        const plans = await Demob.find(filter).sort({ demobDate: 1, _id: 1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean();
        const rrIds = plans.filter(plan => plan.allocatedRr).map(plan => plan.allocatedRr);
        const items = rrIds.length ? await Item.find({ _id: { $in: rrIds } }).select("source.rr source.site source.item").lean() : [];
        const byId = new Map(items.map(item => [String(item._id), item.source]));
        return res.json({ plans: plans.map(plan => ({ ...plan, allocatedRequest: byId.get(String(plan.allocatedRr)) || null })), total, page, pages, pageSize: PAGE_SIZE });
    } catch (error) { return errorResponse(res, error, "load demobilization plans"); }
};

exports.create = async (req, res) => {
    try {
        const input = planInput(req.body);
        const plan = await Demob.create({ ...input, history: [{ by: userName(req), note: "Demobilization plan recorded." }] });
        return res.status(201).json({ message: "Demobilization plan saved.", plan });
    } catch (error) { return errorResponse(res, error, "save demobilization plan"); }
};

exports.update = async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ message: "Invalid demobilization plan ID." });
    try {
        const input = planInput(req.body);
        if (!validVersion(req.body.version)) throw problem(400, "Missing plan version. Reload and try again.");
        const plan = await Demob.findById(req.params.id);
        if (!plan) throw problem(404, "Demobilization plan not found.");
        if (plan.__v !== req.body.version) throw problem(409, "This plan changed. Reload and try again.");
        if (plan.status !== "Available") throw problem(409, "Only available plans can be edited. Release an allocation first.");
        Object.assign(plan, input);
        plan.history.push({ by: userName(req), note: "Demobilization plan updated." });
        await plan.save();
        return res.json({ message: "Demobilization plan updated.", plan });
    } catch (error) { return errorResponse(res, error, "update demobilization plan"); }
};

exports.cancel = async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ message: "Invalid demobilization plan ID." });
    try {
        if (!req.body || !validVersion(req.body.version)) throw problem(400, "Missing plan version. Reload and try again.");
        const plan = await Demob.findById(req.params.id);
        if (!plan) throw problem(404, "Demobilization plan not found.");
        if (plan.__v !== req.body.version) throw problem(409, "This plan changed. Reload and try again.");
        if (!["Available", "Cancelled"].includes(plan.status)) throw problem(409, "Release the vehicle allocation before cancelling the plan.");
        plan.status = plan.status === "Available" ? "Cancelled" : "Available";
        plan.history.push({ by: userName(req), note: plan.status === "Cancelled" ? "Demobilization plan cancelled." : "Demobilization plan restored." });
        await plan.save();
        return res.json({ message: plan.status === "Cancelled" ? "Plan cancelled." : "Plan restored.", plan });
    } catch (error) { return errorResponse(res, error, "change demobilization plan"); }
};

exports.matches = async (req, res) => {
    if (!validId(req.params.id)) return res.status(400).json({ message: "Invalid demobilization plan ID." });
    try {
        const pageNumber = parsePage(req.query);
        const search = req.query.search === undefined ? "" : req.query.search;
        if (typeof search !== "string" || search.length > 100) throw problem(400, "Invalid search.");
        const plan = await Demob.findById(req.params.id).lean();
        if (!plan) throw problem(404, "Demobilization plan not found.");
        if (plan.status !== "Available") throw problem(409, "Only available plans can be matched.");
        const filter = filterFromQuery({ tab: "pending", search: search.trim() });
        if (!search.trim()) {
            const terms = [...new Set(plan.description.toUpperCase().match(/[A-Z0-9]+/g) || [])].filter(term => term.length >= 3).slice(0, 12);
            if (!terms.length) return res.json({ items: [], total: 0, page: 1, pages: 1, pageSize: PAGE_SIZE, message: "Enter a search term to find open RRs." });
            filter.$and.push({ $or: terms.flatMap(term => ["source.item", "source.purpose"].map(field => ({ [field]: new RegExp(escapeRegex(term), "i") }))) });
        }
        const total = await Item.countDocuments(filter);
        const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        const page = Math.min(pageNumber, pages);
        const items = await Item.find(filter).sort({ "tracking.important": -1, "source.requestedDate": -1, _id: -1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean();
        return res.json({ items: items.map(withProgress), total, page, pages, pageSize: PAGE_SIZE });
    } catch (error) { return errorResponse(res, error, "find matching RRs"); }
};

exports.allocate = async (req, res) => {
    if (!validId(req.params.id) || !req.body || !validId(req.body.rrId) ||
        !validVersion(req.body.planVersion) || !validVersion(req.body.rrVersion) || typeof req.body.acknowledgeWarnings !== "boolean") {
        return res.status(400).json({ message: "Invalid allocation request. Reload and try again." });
    }
    try {
        const result = await transaction(async session => {
            const plan = await Demob.findById(req.params.id).session(session);
            const item = await Item.findById(req.body.rrId).session(session);
            if (!plan || !item) throw problem(404, "Demobilization plan or RR item not found.");
            if (plan.__v !== req.body.planVersion || item.__v !== req.body.rrVersion) throw problem(409, "The plan or RR changed. Reload and try again.");
            if (plan.status !== "Available") throw problem(409, "This vehicle is no longer available for allocation.");
            if (withProgress(item.toObject()).trackerStatus !== "Pending") throw problem(409, "Only pending RRs can receive a demobilizing vehicle.");
            const approval = item.tracking.rrApproval || item.source.approval || "";
            if ((!/^\s*approved\s*$/i.test(approval) || !["Created", "Sent to procurement"].includes(item.tracking.prStatus)) && !req.body.acknowledgeWarnings) {
                throw problem(409, "RR approval or PR is not confirmed. Review and acknowledge before allocating.");
            }
            if (item.tracking.vehicles.length >= 100) throw problem(400, "This RR already has the maximum of 100 recorded vehicles.");
            if (item.tracking.vehicles.some(vehicle => identifierKey(vehicle.identifier) === plan.identifierKey)) throw problem(409, "This vehicle is already recorded on the selected RR.");
            const pattern = new RegExp(`^\\s*${escapeRegex(plan.identifierKey).replace(/ /g, "\\s+")}\\s*$`, "i");
            const existing = await Item.findOne({ "tracking.vehicles": { $elemMatch: { identifier: pattern, completed: { $ne: true } } } }).session(session);
            if (existing) throw problem(409, "This vehicle is already recorded as an incomplete unit on an RR. Review it before allocating.");
            plan.status = "Allocated"; plan.allocatedRr = item._id;
            plan.history.push({ by: userName(req), note: `Reserved for RR ${item.source.rr} at ${item.source.site}.` });
            item.tracking.vehicles.push({ identifier: plan.identifier, source: plan.fromSite, demobPlanId: plan._id, notes: `Planned demobilization: ${plan.demobDate}` });
            item.tracking.started = true;
            if (item.tracking.sourcing === "Unknown") item.tracking.sourcing = "Internal transfer";
            else if (!["Internal transfer", "Mixed"].includes(item.tracking.sourcing)) item.tracking.sourcing = "Mixed";
            item.history.push({ by: userName(req), kind: "Follow-up", note: `Demobilizing vehicle ${plan.identifier} from ${plan.fromSite}, planned ${plan.demobDate}, allocated for internal transfer.` });
            await plan.save({ session });
            await item.save({ session });
            return { plan: plan.toObject(), item: withProgress(item.toObject()) };
        });
        return res.json({ message: "Vehicle reserved and added to the RR. Completion is not recorded until site confirmation.", ...result });
    } catch (error) { return errorResponse(res, error, "allocate the vehicle"); }
};

exports.release = async (req, res) => {
    if (!validId(req.params.id) || !req.body || !validVersion(req.body.version)) return res.status(400).json({ message: "Invalid release request." });
    try {
        const result = await transaction(async session => {
            const plan = await Demob.findById(req.params.id).session(session);
            if (!plan) throw problem(404, "Demobilization plan not found.");
            if (plan.__v !== req.body.version) throw problem(409, "This plan changed. Reload and try again.");
            if (plan.status !== "Allocated" || !plan.allocatedRr) throw problem(409, "Only allocated vehicles can be released. Undo site completion first if needed.");
            const item = await Item.findById(plan.allocatedRr).session(session);
            if (!item) throw problem(409, "The linked RR is missing. Contact an administrator before changing this plan.");
            const index = item.tracking.vehicles.findIndex(vehicle => String(vehicle.demobPlanId) === String(plan._id));
            if (index < 0) throw problem(409, "The linked vehicle is missing from the RR. Contact an administrator.");
            if (item.tracking.vehicles[index].completed) throw problem(409, "Undo site completion on the RR before releasing this vehicle.");
            item.tracking.vehicles.splice(index, 1);
            item.history.push({ by: userName(req), kind: "Follow-up", note: `Demobilizing vehicle ${plan.identifier} released from this RR.` });
            plan.status = "Available"; plan.allocatedRr = null;
            plan.history.push({ by: userName(req), note: `Released from RR ${item.source.rr} at ${item.source.site}.` });
            await item.save({ session });
            await plan.save({ session });
            return { plan: plan.toObject(), item: withProgress(item.toObject()) };
        });
        return res.json({ message: "Vehicle released and available for another RR.", ...result });
    } catch (error) { return errorResponse(res, error, "release the vehicle"); }
};
