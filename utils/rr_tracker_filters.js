const { progress, completedExpression } = require("./rr_tracker_progress");

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function filterFromQuery(query, tab = query.tab || "all", user = null) {
    const filter = {};
    for (const key of ["search", "site", "status", "workflowStatus", "owner", "important", "tab", "followUp"]) {
        if (query[key] !== undefined && typeof query[key] !== "string") throw new Error("Invalid filter.");
    }
    if (!["all", "pending", "completed", "open", "closed", "working", "mine", "unassigned", "hold", "awaiting"].includes(tab) || (query.tab && !["all", "pending", "completed", "open", "closed", "working", "mine", "unassigned", "hold", "awaiting"].includes(query.tab))) throw new Error("Invalid tab.");
    if ((query.search || "").length > 100 || (query.site || "").length > 100 || (query.status || "").length > 100 || (query.workflowStatus || "").length > 100 || (query.owner || "").length > 100) throw new Error("Filter is too long.");
    if (query.search && query.search.trim()) {
        filter.$and = query.search.trim().split(/\s+/).map(term => {
            const value = /^muk(hai?zna|haizna|ashna)$/i.test(term) ? "MUK" : term;
            const regex = new RegExp(escapeRegex(value), "i");
            return { $or: ["source.rr", "source.site", "source.project", "source.item", "source.purpose", "tracking.vehicles.identifier"].map(key => ({ [key]: regex })) };
        });
    }
    if (query.site && query.site.trim()) filter["source.site"] = new RegExp(escapeRegex(query.site.trim()), "i");
    if (query.status && query.status.trim()) filter["source.status"] = new RegExp(`^\\s*${escapeRegex(query.status.trim())}\\s*$`, "i");
    if (query.workflowStatus && query.workflowStatus.trim()) filter["tracking.workflowStatus"] = query.workflowStatus.trim();
    if (query.owner && query.owner.trim()) filter["tracking.ownerId"] = query.owner.trim();
    if (query.followUp === "overdue") {
        const today = new Date();
        const todayText = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
        filter["tracking.followUpDate"] = { $gt: "", $lt: todayText };
    }
    if (query.important === "true") filter["tracking.important"] = true;
    else if (query.important && query.important !== "false") throw new Error("Invalid important filter.");
    if (!filter.$and) filter.$and = [];
    if (tab === "open") {
        filter.$and.push({ $or: [
            { "tracking.workflowStatus": "Open" },
            { "tracking.workflowStatus": { $exists: false } }
        ] });
        filter.$and.push({ "source.status": { $not: /^\s*(close|closed|short close|short closed)\s*$/i } });
    } else if (tab === "closed") {
        filter.$and.push({ $or: [
            { "tracking.workflowStatus": { $in: ["Closed", "Cancelled"] } },
            { "tracking.workflowStatus": { $exists: false }, "source.status": /^\s*(close|closed|short close|short closed)\s*$/i }
        ] });
    } else if (tab === "hold") {
        filter["tracking.workflowStatus"] = "Hold";
    } else if (tab === "awaiting") {
        filter["tracking.workflowStatus"] = { $in: ["Awaiting approval", "Awaiting PR", "Awaiting PO", "Awaiting documents"] };
    } else if (tab === "working") {
        filter["tracking.working"] = true;
    } else if (tab === "mine" && user) {
        filter["tracking.ownerId"] = String(user.id || user.userid || "");
    } else if (tab === "unassigned") {
        filter.$and.push({ $or: [{ "tracking.ownerId": "" }, { "tracking.ownerId": { $exists: false } }, { "tracking.ownerId": null }] });
    } else if (tab === "pending") {
        filter.$and.push({ $or: [{ "source.status": /^\s*open\s*$/i }, { "tracking.reopened": true }, { "tracking.started": true }] });
        filter.$and.push({ $expr: { $not: [completedExpression()] } });
    } else if (tab === "completed") {
        filter.$and.push({ $expr: completedExpression() });
    }
    if (!filter.$and.length) delete filter.$and;
    return filter;
}

function withProgress(item) {
    const p = progress(item.source, item.tracking);
    const active = /^\s*open\s*$/i.test(item.source.status || "") || item.tracking.reopened || item.tracking.started;
    return { ...item, progress: p, trackerStatus: p.isCompleted ? "Completed" : active ? "Pending" : "Excel status only" };
}

module.exports = { escapeRegex, filterFromQuery, withProgress };
