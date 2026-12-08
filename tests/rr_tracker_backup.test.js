const Item = require("../models/rr_tracker_item");
const Demob = require("../models/rr_tracker_demob");
const mongoose = require("mongoose");
const controller = require("../controllers/rr_tracker_controller");

function response() {
    return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), setHeader: jest.fn(), type: jest.fn().mockReturnThis(), send: jest.fn().mockReturnThis() };
}
function fixture() {
    const item = new Item({
        _id: "507f1f77bcf86cd799439011",
        matchKey: JSON.stringify(["RR-1", "MUK", "MUK", "TIPPER"]),
        purposeKey: "TRANSPORT",
        source: { rr: "RR-1", site: "MUK", project: "MUK", item: "Tipper", purpose: "Transport", status: "OPEN", approval: "Pending", requestedQty: 2 },
        tracking: { rrApproval: "Approved", baselineCompleted: 1, vehicles: [{ identifier: "T1", completed: true, includedInBaseline: true }] },
        history: [{ at: new Date("2026-01-02T00:00:00Z"), by: "Coordinator", kind: "Follow-up", note: "Site confirmed" }],
        createdAt: new Date("2026-01-01T00:00:00Z"),
        updatedAt: new Date("2026-01-03T00:00:00Z"),
        __v: 2
    });
    return JSON.parse(JSON.stringify(item.toObject()));
}
function backup(items) {
    return Buffer.from(JSON.stringify({ format: "sas-subcon-rr-tracker", version: 1, items }));
}
afterEach(() => jest.restoreAllMocks());

test("full backup round-trips tracker, vehicle and history data without overwriting existing items", async () => {
    const record = fixture();
    jest.spyOn(Item, "find").mockReturnValue({ sort: () => ({ lean: () => ({ cursor: async function* () { yield record; } }) }) });
    jest.spyOn(Demob, "find").mockReturnValue({ sort: () => ({ lean: () => ({ cursor: async function* () {} }) }) });
    const exported = response();
    await controller.backup({}, exported);
    const data = exported.send.mock.calls[0][0];
    expect(JSON.parse(data)).toMatchObject({ format: "sas-subcon-rr-tracker", version: 2, items: [record], demobilizations: [] });

    jest.spyOn(Item, "exists").mockResolvedValue(null);
    let restoredRecord;
    const save = jest.spyOn(Item.prototype, "save").mockImplementation(async function (options) {
        expect(options).toEqual({ timestamps: false });
        restoredRecord = JSON.parse(JSON.stringify(this.toObject()));
        return this;
    });
    const restored = response();
    await controller.restore({ file: { buffer: Buffer.from(data) } }, restored);
    expect(restored.json.mock.calls[0][0]).toMatchObject({ restored: 1, skipped: 0 });
    expect(restoredRecord).toEqual(record);
    Item.exists.mockResolvedValue({ _id: record._id });
    const skipped = response();
    await controller.restore({ file: { buffer: Buffer.from(data) } }, skipped);
    expect(skipped.json.mock.calls[0][0]).toMatchObject({ restored: 0, skipped: 1 });
    expect(save).toHaveBeenCalledTimes(1);
});

test("rejects malformed or duplicate backups before restoring any records", async () => {
    const record = fixture();
    const save = jest.spyOn(Item.prototype, "save").mockResolvedValue();
    const invalid = response();
    await controller.restore({ file: { buffer: backup([record, { ...record, matchKey: "incorrect" }]) } }, invalid);
    expect(invalid.status).toHaveBeenCalledWith(400);
    expect(invalid.json.mock.calls[0][0].message).toContain("Nothing was restored");
    const duplicate = response();
    await controller.restore({ file: { buffer: backup([record, record]) } }, duplicate);
    expect(duplicate.status).toHaveBeenCalledWith(400);
    expect(save).not.toHaveBeenCalled();
});

test("skips a record created concurrently during restore", async () => {
    jest.spyOn(Item, "exists").mockResolvedValue(null);
    jest.spyOn(Item.prototype, "save").mockRejectedValue({ code: 11000 });
    const res = response();
    await controller.restore({ file: { buffer: backup([fixture()]) } }, res);
    expect(res.json.mock.calls[0][0]).toMatchObject({ restored: 0, skipped: 1 });
});

test("validates linked plans and skips the whole group if the RR already exists", async () => {
    const record = fixture();
    record.tracking.vehicles[0].demobPlanId = "507f1f77bcf86cd799439012";
    const plan = {
        _id: "507f1f77bcf86cd799439012", identifier: "T1", identifierKey: "T1", description: "Tipper",
        fromSite: "MUK", demobDate: "2026-01-01", status: "Transferred", allocatedRr: record._id
    };
    const data = Buffer.from(JSON.stringify({ format: "sas-subcon-rr-tracker", version: 2, items: [record], demobilizations: [plan] }));
    jest.spyOn(Demob, "createIndexes").mockResolvedValue([]);
    jest.spyOn(mongoose.connection, "transaction").mockImplementation(async callback => callback({}));
    jest.spyOn(Item, "exists").mockReturnValue({ session: async () => ({ _id: record._id }) });
    const saveItem = jest.spyOn(Item.prototype, "save").mockResolvedValue();
    const savePlan = jest.spyOn(Demob.prototype, "save").mockResolvedValue();
    const res = response();
    await controller.restore({ file: { buffer: data } }, res);
    expect(res.json.mock.calls[0][0]).toMatchObject({ restored: 0, skipped: 1, restoredPlans: 0, skippedPlans: 1 });
    expect(saveItem).not.toHaveBeenCalled(); expect(savePlan).not.toHaveBeenCalled();
    const broken = response();
    await controller.restore({ file: { buffer: Buffer.from(JSON.stringify({ format: "sas-subcon-rr-tracker", version: 2, items: [record], demobilizations: [] })) } }, broken);
    expect(broken.status).toHaveBeenCalledWith(400);
});

test("restores a linked RR and its plan in one transaction", async () => {
    const record = fixture();
    record.tracking.vehicles[0].demobPlanId = "507f1f77bcf86cd799439012";
    const plan = {
        _id: "507f1f77bcf86cd799439012", identifier: "T1", identifierKey: "T1", description: "Tipper",
        fromSite: "MUK", demobDate: "2026-01-01", status: "Transferred", allocatedRr: record._id
    };
    const data = Buffer.from(JSON.stringify({ format: "sas-subcon-rr-tracker", version: 2, items: [record], demobilizations: [plan] }));
    const session = {};
    jest.spyOn(Demob, "createIndexes").mockResolvedValue([]);
    jest.spyOn(mongoose.connection, "transaction").mockImplementation(async callback => callback(session));
    jest.spyOn(Item, "exists").mockReturnValue({ session: async () => null });
    jest.spyOn(Demob, "exists").mockReturnValue({ session: async () => null });
    const saveItem = jest.spyOn(Item.prototype, "save").mockResolvedValue();
    const savePlan = jest.spyOn(Demob.prototype, "save").mockResolvedValue();
    const res = response();
    await controller.restore({ file: { buffer: data } }, res);
    expect(res.json.mock.calls[0][0]).toMatchObject({ restored: 1, restoredPlans: 1, skipped: 0 });
    expect(saveItem).toHaveBeenCalledWith({ session, timestamps: false });
    expect(savePlan).toHaveBeenCalledWith({ session, timestamps: false });
});
