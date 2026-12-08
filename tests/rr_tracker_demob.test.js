const mongoose = require("mongoose");
const Demob = require("../models/rr_tracker_demob");
const Item = require("../models/rr_tracker_item");
const controller = require("../controllers/rr_tracker_demob_controller");
const tracker = require("../controllers/rr_tracker_controller");

const planId = "507f1f77bcf86cd799439012", itemId = "507f1f77bcf86cd799439011";
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const user = { name: "Coordinator" };
let plan, item;

beforeEach(() => {
    plan = new Demob({ _id: planId, __v: 0, identifier: "T 123", identifierKey: "T 123", description: "Tipper 18 CBM", fromSite: "MUK", demobDate: "2026-11-01" });
    item = new Item({ _id: itemId, __v: 0, matchKey: "x", purposeKey: "x", source: { rr: "RR-1", site: "SITE", item: "Tipper", requestedQty: 1, status: "OPEN", approval: "Pending" }, tracking: { baselineCompleted: 0 } });
    plan.save = jest.fn().mockResolvedValue(plan);
    item.save = jest.fn().mockResolvedValue(item);
    jest.spyOn(Demob, "createIndexes").mockResolvedValue([]);
    jest.spyOn(mongoose.connection, "transaction").mockImplementation(async callback => callback({}));
    jest.spyOn(Demob, "findById").mockReturnValue({ session: async () => plan });
    jest.spyOn(Item, "findById").mockReturnValue({ session: async () => item });
    jest.spyOn(Item, "findOne").mockReturnValue({ session: async () => null });
});
afterEach(() => jest.restoreAllMocks());

function allocation(acknowledgeWarnings) {
    return { params: { id: planId }, body: { rrId: itemId, rrVersion: 0, planVersion: 0, acknowledgeWarnings }, user };
}
test("warns before reserving without approval or PR and then creates an incomplete linked vehicle", async () => {
    const warning = response();
    await controller.allocate(allocation(false), warning);
    expect(warning.status).toHaveBeenCalledWith(409);
    expect(item.save).not.toHaveBeenCalled();
    const saved = response();
    await controller.allocate(allocation(true), saved);
    expect(saved.json.mock.calls[0][0].item.tracking.vehicles[0]).toMatchObject({ identifier: "T 123", completed: false });
    expect(String(item.tracking.vehicles[0].demobPlanId)).toBe(planId);
    expect(item.tracking.sourcing).toBe("Internal transfer");
    expect(plan.status).toBe("Allocated");
});
test("reports a reservation conflict instead of saving the RR", async () => {
    plan.save.mockRejectedValue({ code: 11000 });
    const res = response();
    await controller.allocate(allocation(true), res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(item.save).not.toHaveBeenCalled();
});
test("releasing an allocation removes only its incomplete linked vehicle", async () => {
    plan.status = "Allocated"; plan.allocatedRr = item._id;
    item.tracking.vehicles.push({ identifier: "T 123", demobPlanId: plan._id }, { identifier: "OTHER" });
    const res = response();
    await controller.release({ params: { id: planId }, body: { version: 0 }, user }, res);
    expect(plan.status).toBe("Available");
    expect(item.tracking.vehicles.map(vehicle => vehicle.identifier)).toEqual(["OTHER"]);
});
test("prevents ordinary RR edits from removing a linked reservation", async () => {
    plan.status = "Allocated"; plan.allocatedRr = item._id;
    item.tracking.vehicles.push({ identifier: "T 123", demobPlanId: plan._id });
    Item.findById.mockReturnValueOnce(Promise.resolve(item));
    const input = item.toObject().tracking; input.vehicles = [];
    const res = response();
    await tracker.update({ params: { id: itemId }, body: { version: 0, note: "", tracking: input }, user }, res);
    expect(res.status).toHaveBeenCalledWith(409);
    expect(item.save).not.toHaveBeenCalled();
});
test("site completion changes the plan to transferred and undo reserves it again", async () => {
    plan.status = "Allocated"; plan.allocatedRr = item._id;
    item.tracking.vehicles.push({ identifier: "T 123", demobPlanId: plan._id });
    Item.findById.mockReturnValueOnce(Promise.resolve(item));
    const input = item.toObject().tracking; input.vehicles[0].completed = true;
    const res = response();
    await tracker.update({ params: { id: itemId }, body: { version: 0, note: "", tracking: input }, user }, res);
    expect(plan.status).toBe("Transferred");
    expect(res.json.mock.calls[0][0].item.progress.isCompleted).toBe(true);
    Item.findById.mockReturnValueOnce(Promise.resolve(item));
    const undo = item.toObject().tracking; undo.vehicles[0].completed = false;
    await tracker.update({ params: { id: itemId }, body: { version: 0, note: "", tracking: undo }, user }, response());
    expect(plan.status).toBe("Allocated");
});
test("suggestions search pending RRs and put important matches first", async () => {
    Demob.findById.mockReturnValue({ lean: async () => plan.toObject() });
    jest.spyOn(Item, "countDocuments").mockResolvedValue(0);
    const sort = jest.fn(() => ({ skip: () => ({ limit: () => ({ lean: async () => [] }) }) }));
    jest.spyOn(Item, "find").mockReturnValue({ sort });
    const res = response();
    await controller.matches({ params: { id: planId }, query: {} }, res);
    expect(sort).toHaveBeenCalledWith({ "tracking.important": -1, "source.requestedDate": -1, _id: -1 });
    const filter = Item.find.mock.calls[0][0];
    expect(filter.$and.some(condition => condition.$or && condition.$or.some(entry => entry["source.item"] && entry["source.item"].test("Tipper")))).toBe(true);
    expect(filter.$and.some(condition => condition.$expr)).toBe(true);
});
test("requires valid plan details and a real calendar date", async () => {
    const res = response();
    await controller.create({ body: { identifier: "T123", description: "Tipper", fromSite: "MUK", demobDate: "2026-02-30", notes: "" }, user }, res);
    expect(res.status).toHaveBeenCalledWith(400);
});
