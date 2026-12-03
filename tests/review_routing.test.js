const {
    resolveReviewTargetSiteIds,
    hasRoutedReviewDocumentAccess,
    isReviewerAssignedToRequest
} = require("../utils/review_routing");
const ReviewRouting = require("../models/review_routing");
const Site = require("../models/sites");
const { updateReviewRouting } = require("../controllers/review_routing_controller");
const { authorizeRoles, roleAccess } = require("../middleware/role_access");
const { AdminReviewRoute } = require("../routes/admin_review_route");

const sites = {
    pdo: "64a1b2c3d4e5f67890123450",
    ktr: "64a1b2c3d4e5f67890123451",
    ybl: "64a1b2c3d4e5f67890123452",
    nizwa: "64a1b2c3d4e5f67890123453"
};

describe("review routing", () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("routes a requested site's Medic and HSE queues to their configured reviewer sites", () => {
        const routes = [{
            target_site_id: sites.pdo,
            medic_review_site_id: sites.ktr,
            hse_review_site_id: sites.ybl
        }];

        expect(resolveReviewTargetSiteIds(routes, "Medic", sites.ktr)).toEqual([sites.pdo, sites.ktr]);
        expect(resolveReviewTargetSiteIds(routes, "HSE", sites.ybl)).toEqual([sites.pdo, sites.ybl]);
    });

    it("keeps an unconfigured site routed to itself, but does not restore that fallback after configuration", () => {
        const routes = [{
            target_site_id: sites.pdo,
            medic_review_site_id: sites.ktr,
            hse_review_site_id: sites.ybl
        }];

        expect(resolveReviewTargetSiteIds(routes, "Medic", sites.nizwa)).toEqual([sites.nizwa]);
        expect(resolveReviewTargetSiteIds(routes, "Medic", sites.pdo)).toEqual([]);
    });

    it("checks routed reviewer ownership for individual review actions", async () => {
        jest.spyOn(ReviewRouting, "findOne").mockImplementation(() => ({
            select: () => ({
                lean: async () => ({
                    medic_review_site_id: sites.ktr,
                    hse_review_site_id: sites.ybl
                })
            })
        }));

        await expect(isReviewerAssignedToRequest("Medic", sites.ktr, sites.pdo)).resolves.toBe(true);
        await expect(isReviewerAssignedToRequest("Medic", sites.ybl, sites.pdo)).resolves.toBe(false);
        await expect(isReviewerAssignedToRequest("HSE", sites.ybl, sites.pdo)).resolves.toBe(true);
    });

    it("allows document access only for a reviewer assigned to that department's route", async () => {
        jest.spyOn(ReviewRouting, "findOne").mockImplementation(() => ({
            select: () => ({
                lean: async () => ({
                    medic_review_site_id: sites.ktr,
                    hse_review_site_id: sites.ybl
                })
            })
        }));

        await expect(hasRoutedReviewDocumentAccess(
            { "hse-review": ["view"] },
            sites.ybl,
            sites.pdo
        )).resolves.toBe(true);
        await expect(hasRoutedReviewDocumentAccess(
            { "hse-review": ["view"] },
            sites.ktr,
            sites.pdo
        )).resolves.toBe(false);
        await expect(hasRoutedReviewDocumentAccess(
            { "medical-review": ["view"] },
            sites.ybl,
            sites.pdo
        )).resolves.toBe(false);
    });

    it("saves routes only when every selected site is active", async () => {
        const activeIds = [sites.pdo, sites.ktr, sites.ybl];
        jest.spyOn(Site, "find").mockImplementation(() => ({
            select: () => ({ lean: async () => activeIds.map(_id => ({ _id })) })
        }));
        const savedRoute = {
            target_site_id: sites.pdo,
            medic_review_site_id: sites.ktr,
            hse_review_site_id: sites.ybl
        };
        const saveRoute = jest.spyOn(ReviewRouting, "findOneAndUpdate").mockResolvedValue(savedRoute);
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

        await updateReviewRouting({
            params: { targetSiteId: sites.pdo },
            body: { medicReviewSiteId: sites.ktr, hseReviewSiteId: sites.ybl },
            user: { id: "64a1b2c3d4e5f67890123454" }
        }, res);

        expect(saveRoute).toHaveBeenCalledWith(
            { target_site_id: sites.pdo },
            { $set: { medic_review_site_id: sites.ktr, hse_review_site_id: sites.ybl, updated_by: "64a1b2c3d4e5f67890123454" } },
            { returnDocument: "after", upsert: true, runValidators: true, setDefaultsOnInsert: true }
        );
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.stringContaining("remains assigned")
        }));
    });

    it("allows HO, ERP, and Developer to manage routing while limiting administration modules to Developer", () => {
        expect(roleAccess["/admin-review/review-routing"]).toEqual(["HO", "ERP_TEAM", "DEVELOPER"]);
        expect(roleAccess["/user/manage-users"]).toEqual(["DEVELOPER"]);
        expect(roleAccess["/supplier/manage-suppliers"]).toEqual(["DEVELOPER"]);
        expect(roleAccess["/designation/manage-designations"]).toEqual(["DEVELOPER"]);

        const next = jest.fn();
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        authorizeRoles(...roleAccess["/admin-review/review-routing"])({ user: { role: "HO" } }, res, next);
        expect(next).toHaveBeenCalledTimes(1);
    });

    it("protects the review-routing page and update endpoint with their role middleware", () => {
        for (const method of ["get", "put"]) {
            const route = AdminReviewRoute.stack
                .find(layer => layer.route && layer.route.path.startsWith("/review-routing") && layer.route.methods[method]);
            expect(route).toBeDefined();
            const authorization = route.route.stack[1].handle;
            const next = jest.fn();
            const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

            authorization({ user: { role: "SUPPLIER" } }, res, next);

            expect(next).not.toHaveBeenCalled();
            expect(res.status).toHaveBeenCalledWith(403);
        }
    });
});
