const User = require("../models/user");
const Notification = require("../models/notification");
const ReviewRouting = require("../models/review_routing");
const { resolveAccessContext } = require("../services/access_control_service");

const GLOBAL_REVIEW_ROLES = ["HO", "ERP_TEAM", "DEVELOPER"];

async function createNotificationsForRoles({
    roles,
    siteIds,
    supplierId,
    pageKey,
    requiredAction = "view",
    eventKey,
    type = "action",
    title,
    message,
    href = "/user/dashboard-view",
    requestId = null
}) {
    const roleList = [...new Set((roles || []).filter(Boolean))];
    if (!roleList.length || !eventKey || !title || !message) return 0;

    const scopedSiteIds = [...new Set((siteIds || [])
        .map(value => String(value && value._id ? value._id : value || ""))
        .filter(Boolean))];
    const scopedSupplierId = supplierId && supplierId._id ? supplierId._id : supplierId;
    const userFilter = { status: "Active" };
    if (scopedSiteIds.length) {
        userFilter.$or = [{ site_id: { $in: scopedSiteIds } }, { site_id: null }];
    } else if (scopedSupplierId) {
        userFilter.$or = [
            { supplier_id: scopedSupplierId },
            { site_id: null, supplier_id: null }
        ];
    }

    const candidates = await User.find(userFilter).select("_id role site_id supplier_id").lean();
    const recipients = [];
    for (const candidate of candidates) {
        const roleMatches = roleList.includes(String(candidate.role || "").toUpperCase());
        if (roleMatches) {
            if (scopedSiteIds.length && !scopedSiteIds.includes(String(candidate.site_id || ""))) continue;
            if (scopedSupplierId && String(candidate.supplier_id || "") !== String(scopedSupplierId)) continue;
            recipients.push(candidate);
            continue;
        }

        if (!pageKey) continue;
        const context = await resolveAccessContext(candidate._id);
        if (!context || !context.permissions[pageKey] || !context.permissions[pageKey].includes(requiredAction)) continue;
        const scopeMatches = scopedSiteIds.length
            ? context.scopeType === "global"
                || (context.scopeType === "site" && scopedSiteIds.includes(String(context.user.site_id || "")))
            : scopedSupplierId
                ? context.scopeType === "global"
                    || (context.scopeType === "supplier" && String(context.user.supplier_id || "") === String(scopedSupplierId))
                : context.scopeType === "global";
        if (scopeMatches) recipients.push(candidate);
    }

    if (!recipients.length) return 0;

    const safeHref = typeof href === "string" && href.startsWith("/") && !href.startsWith("//")
        ? href
        : "/user/dashboard-view";
    const writes = recipients.map(recipient => Notification.updateOne(
        { recipient_user_id: recipient._id, event_key: String(eventKey).slice(0, 180) },
        {
            $setOnInsert: {
                recipient_user_id: recipient._id,
                event_key: String(eventKey).slice(0, 180),
                type,
                title: String(title).slice(0, 160),
                message: String(message).slice(0, 1000),
                href: safeHref,
                request_id: requestId || null
            }
        },
        { upsert: true }
    ).catch(error => {
        if (error && error.code === 11000) return null;
        throw error;
    }));

    await Promise.all(writes);
    return recipients.length;
}

async function notifyRequestReviewers(request, eventKey, message, type = "action") {
    const route = request.target_site_id
        ? await ReviewRouting.findOne({ target_site_id: request.target_site_id }).select("medic_review_site_id hse_review_site_id").lean()
        : null;
    const medicSiteId = route && route.medic_review_site_id || request.target_site_id;
    const hseSiteId = route && route.hse_review_site_id || request.target_site_id;
    const requestId = request._id;
    const worker = request.employee_name || "A worker";
    const entries = [
        {
            role: "SITE_MEDIC",
            siteId: medicSiteId,
            key: `${eventKey}:medic`,
            pageKey: "medical-review",
            action: "edit",
            title: type === "sla" ? "Medical review overdue" : "Medical review required",
            href: "/admin-review/medic-deck"
        },
        {
            role: "SITE_HSE",
            siteId: hseSiteId,
            key: `${eventKey}:hse`,
            pageKey: "hse-review",
            action: "edit",
            title: type === "sla" ? "HSE review overdue" : "HSE review required",
            href: "/admin-review/hse-deck"
        }
    ];
    if (request.wqt_status && request.wqt_status !== "Not Required") {
        entries.push({
            role: "SITE_HSE",
            siteId: hseSiteId,
            key: `${eventKey}:wqt`,
            pageKey: "hse-review",
            action: "edit",
            title: type === "sla" ? "WQT review overdue" : "WQT review required",
            href: "/admin-review/hse-deck"
        });
    }

    await Promise.all(entries.map(entry => createNotificationsForRoles({
        roles: [entry.role],
        siteIds: entry.siteId ? [entry.siteId] : [],
        pageKey: entry.pageKey,
        requiredAction: entry.action,
        eventKey: entry.key,
        type,
        title: entry.title,
        message: message || `${worker}'s mobilization application is ready for review.`,
        href: entry.href,
        requestId
    })));
}

async function notifySupplier(request, eventKey, title, message, type = "action") {
    if (!request.sub_company_id) return 0;
    return createNotificationsForRoles({
        roles: ["SUPPLIER"],
        supplierId: request.sub_company_id && request.sub_company_id._id
            ? request.sub_company_id._id
            : request.sub_company_id,
        pageKey: "mobilization",
        eventKey,
        type,
        pageKey: "head-office-queue",
        title,
        message,
        href: "/mobilization/portal",
        requestId: request._id
    });
}

async function notifyHeadOffice(request, eventKey, title, message, type = "action") {
    return createNotificationsForRoles({
        roles: GLOBAL_REVIEW_ROLES,
        eventKey,
        type,
        title,
        message,
        href: "/user/dashboard-view",
        requestId: request._id
    });
}

async function notifySiteManagers(request, eventKey, title, message, type = "action") {
    if (!request.target_site_id) return 0;
    return createNotificationsForRoles({
        roles: ["SITE_MANAGER"],
        siteIds: [request.target_site_id && request.target_site_id._id
            ? request.target_site_id._id
            : request.target_site_id],
        pageKey: "site-roster",
        requiredAction: "edit",
        eventKey,
        type,
        title,
        message,
        href: "/site/manage-sites",
        requestId: request._id
    });
}

function dispatchInAppNotification(notificationPromise, context) {
    Promise.resolve(notificationPromise).catch(error => {
        console.error(`In-app notification failed for ${context}:`, error.message);
    });
}

module.exports = {
    createNotificationsForRoles,
    notifyRequestReviewers,
    notifySupplier,
    notifyHeadOffice,
    notifySiteManagers,
    dispatchInAppNotification
};
