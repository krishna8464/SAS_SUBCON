const mongoose = require("mongoose");
const ReviewRouting = require("../models/review_routing");
const Site = require("../models/sites");

const getReviewRoutingPage = async (req, res) => {
    try {
        const isSiteScoped = req.user.scopeType === "site";
        const siteFilter = isSiteScoped ? { _id: req.user.site_id } : {};
        const routingFilter = isSiteScoped ? { target_site_id: req.user.site_id } : {};
        if (req.user.scopeType === "supplier") {
            return res.status(403).render("not_available", {
                message: "Review routing is not available for supplier-scoped accounts.",
                redirectUrl: "/user/dashboard-view"
            });
        }
        const [sites, routes] = await Promise.all([
            Site.find({ status: "Active", ...siteFilter }).select("site_code site_name location").sort({ site_name: 1 }).lean(),
            ReviewRouting.find(routingFilter).select("target_site_id medic_review_site_id hse_review_site_id").lean()
        ]);
        const routingByTarget = Object.fromEntries(routes.map(route => [
            String(route.target_site_id),
            {
                medicSiteId: String(route.medic_review_site_id),
                hseSiteId: String(route.hse_review_site_id)
            }
        ]));

        return res.render("review_routing", {
            sites,
            routingByTarget,
            user: { name: req.user.name || "System User", role: req.user.role },
            pagePermissions: req.user.pagePermissions
        });
    } catch (error) {
        console.error("Review routing page failed:", error.name || "UnknownError");
        return res.status(500).render("not_available", {
            message: "Unable to load review routing settings. Please try again.",
            redirectUrl: "/user/dashboard-view"
        });
    }
};

const updateReviewRouting = async (req, res) => {
    try {
        const { targetSiteId } = req.params;
        if (req.user.scopeType === "supplier") {
            return res.status(403).json({ message: "Review routing is not available for supplier-scoped accounts." });
        }
        if (req.user.scopeType === "site" && String(targetSiteId) !== String(req.user.site_id)) {
            return res.status(403).json({ message: "You can only change routing for your assigned site." });
        }
        const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
        const { medicReviewSiteId, hseReviewSiteId } = body;
        const siteIds = [targetSiteId, medicReviewSiteId, hseReviewSiteId];

        if (siteIds.some(id => typeof id !== "string" || !mongoose.Types.ObjectId.isValid(id))) {
            return res.status(400).json({ message: "Choose valid target, Medic review, and HSE review sites." });
        }

        const requestedSiteIds = [...new Set(siteIds)];
        const activeSites = await Site.find({
            _id: { $in: requestedSiteIds },
            status: "Active"
        }).select("_id").lean();
        if (new Set(activeSites.map(site => String(site._id))).size !== requestedSiteIds.length) {
            return res.status(400).json({ message: "All selected sites must exist and be active." });
        }

        const route = await ReviewRouting.findOneAndUpdate(
            { target_site_id: targetSiteId },
            {
                $set: {
                    medic_review_site_id: medicReviewSiteId,
                    hse_review_site_id: hseReviewSiteId,
                    updated_by: req.user.id || req.user.userid
                }
            },
            { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );

        return res.status(200).json({
            message: "Review routing saved. The application remains assigned to its original site.",
            route: {
                targetSiteId: String(route.target_site_id),
                medicReviewSiteId: String(route.medic_review_site_id),
                hseReviewSiteId: String(route.hse_review_site_id)
            }
        });
    } catch (error) {
        if (error && error.code === 11000) {
            return res.status(409).json({ message: "This site's routing was changed simultaneously. Refresh and try again." });
        }
        console.error("Review routing update failed:", error.name || "UnknownError");
        return res.status(500).json({ message: "Unable to save review routing. Please try again." });
    }
};

module.exports = { getReviewRoutingPage, updateReviewRouting };
