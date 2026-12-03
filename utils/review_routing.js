const ReviewRouting = require("../models/review_routing");

const ROUTE_FIELDS = {
    Medic: "medic_review_site_id",
    HSE: "hse_review_site_id"
};

const idString = value => value && value._id ? String(value._id) : String(value || "");

function resolveReviewTargetSiteIds(routes, department, reviewerSiteId) {
    const routeField = ROUTE_FIELDS[department];
    if (!routeField || !reviewerSiteId) return [];

    const reviewerId = idString(reviewerSiteId);
    const targetSiteIds = routes
        .filter(route => idString(route[routeField]) === reviewerId)
        .map(route => route.target_site_id);
    const reviewerSiteHasExplicitRoute = routes.some(route => idString(route.target_site_id) === reviewerId);

    if (!reviewerSiteHasExplicitRoute) targetSiteIds.push(reviewerSiteId);
    return [...new Map(targetSiteIds.map(siteId => [idString(siteId), siteId])).values()];
}

async function getReviewTargetSiteIds(department, reviewerSiteId) {
    const routeField = ROUTE_FIELDS[department];
    if (!routeField || !reviewerSiteId) return [];

    const routes = await ReviewRouting.find({
        $or: [
            { [routeField]: reviewerSiteId },
            { target_site_id: reviewerSiteId }
        ]
    }).select(`target_site_id ${routeField}`).lean();

    return resolveReviewTargetSiteIds(routes, department, reviewerSiteId);
}

async function isReviewerAssignedToRequest(department, reviewerSiteId, targetSiteId) {
    const routeField = ROUTE_FIELDS[department];
    if (!routeField || !reviewerSiteId || !targetSiteId) return false;

    const route = await ReviewRouting.findOne({ target_site_id: targetSiteId })
        .select(`target_site_id ${routeField}`)
        .lean();

    return idString(route ? route[routeField] : targetSiteId) === idString(reviewerSiteId);
}

async function hasRoutedReviewDocumentAccess(pagePermissions, reviewerSiteId, targetSiteId) {
    if (!pagePermissions || !reviewerSiteId || !targetSiteId) return false;
    for (const [pageKey, department] of [
        ["medical-review", "Medic"],
        ["hse-review", "HSE"]
    ]) {
        if (pagePermissions[pageKey] && pagePermissions[pageKey].includes("view") &&
            await isReviewerAssignedToRequest(department, reviewerSiteId, targetSiteId)) {
            return true;
        }
    }
    return false;
}

module.exports = {
    getReviewTargetSiteIds,
    hasRoutedReviewDocumentAccess,
    isReviewerAssignedToRequest,
    resolveReviewTargetSiteIds
};
