jest.mock("../middleware/auth", () => ({
    authMiddleware: (req, res, next) => { req.user = { id: "user-1", role: "SITE_MANAGER" }; next(); }
}));
jest.mock("../services/access_control_service", () => ({ resolveAccessContext: jest.fn() }));
jest.mock("../models/rr_tracker_item", () => ({
    find: jest.fn(), countDocuments: jest.fn()
}));
const express = require("express");
const request = require("supertest");
const { resolveAccessContext } = require("../services/access_control_service");
const Item = require("../models/rr_tracker_item");
const Demob = require("../models/rr_tracker_demob");
const { RrTrackerRoute } = require("../routes/rr_tracker_route");
const { errorHandler } = require("../middleware/errorhandler");

const app = express();
app.use(express.json());
app.use("/rr-tracker", RrTrackerRoute);
app.use(errorHandler);

function grant(actions) {
    resolveAccessContext.mockResolvedValue({
        user: { name: "Site user", role: "SITE_MANAGER" },
        role: "SITE_MANAGER", scopeType: "site", isCustomRole: false,
        roleConfigured: true, userOverrides: {}, permissions: { "rr-tracker": actions }
    });
}

test("page view grant permits reading but not Excel import or edits", async () => {
    grant(["view"]);
    Item.countDocuments.mockResolvedValue(0);
    Item.find.mockReturnValue({ sort: () => ({ skip: () => ({ limit: () => ({ lean: async () => [] }) }) }) });
    expect((await request(app).get("/rr-tracker/items")).status).toBe(200);
    expect((await request(app).post("/rr-tracker/import")).status).toBe(403);
    expect((await request(app).put("/rr-tracker/items/507f1f77bcf86cd799439011")).status).toBe(403);
    expect((await request(app).post("/rr-tracker/items/507f1f77bcf86cd799439011/state")).status).toBe(403);
    expect((await request(app).post("/rr-tracker/restore")).status).toBe(403);
    expect((await request(app).post("/rr-tracker/demobilizations")).status).toBe(403);
    expect((await request(app).post("/rr-tracker/demobilizations/507f1f77bcf86cd799439011/allocate")).status).toBe(403);
});

test("backup restore requires both import and edit permissions", async () => {
    grant(["create"]);
    expect((await request(app).post("/rr-tracker/restore")).status).toBe(403);
    grant(["edit"]);
    expect((await request(app).post("/rr-tracker/restore")).status).toBe(403);
    grant(["create", "edit"]);
    const result = await request(app).post("/rr-tracker/restore");
    expect(result.status).toBe(400);
    expect(result.body.message).toMatch(/Select an RR tracker backup/);
    const invalid = await request(app).post("/rr-tracker/restore").attach("backup_file", Buffer.from("not JSON"), "backup.json");
    expect(invalid.status).toBe(400);
    expect(invalid.body.message).toMatch(/not valid JSON/);
});

test("view-only users cannot PATCH tracker items", async () => {
    grant(["view"]);
    expect((await request(app).patch("/rr-tracker/items/507f1f77bcf86cd799439011")).status).toBe(403);
});

test("users without a tracker grant cannot read or export", async () => {
    grant([]);
    expect((await request(app).get("/rr-tracker/items")).status).toBe(403);
    expect((await request(app).get("/rr-tracker/export")).status).toBe(403);
    expect((await request(app).get("/rr-tracker/backup")).status).toBe(403);
});

test("view access permits downloading a tracker backup", async () => {
    grant(["view"]);
    Item.find.mockReturnValue({ sort: () => ({ lean: () => ({ cursor: async function* () {} }) }) });
    jest.spyOn(Demob, "find").mockReturnValue({ sort: () => ({ lean: () => ({ cursor: async function* () {} }) }) });
    const result = await request(app).get("/rr-tracker/backup");
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ format: "sas-subcon-rr-tracker", version: 2, items: [], demobilizations: [] });
    jest.restoreAllMocks();
});
