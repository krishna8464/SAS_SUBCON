const XLSX = require("xlsx");
const ExcelJS = require("exceljs");

jest.mock("../models/rr_tracker_item", () => ({
    find: jest.fn(), countDocuments: jest.fn(), create: jest.fn(), updateOne: jest.fn(), findById: jest.fn()
}));
const Item = require("../models/rr_tracker_item");
const { parseWorkbook } = require("../utils/rr_tracker_import");
const { progress } = require("../utils/rr_tracker_progress");
const controller = require("../controllers/rr_tracker_controller");

const columns = ["SAS Contract", "Location ", "Project Group ", "Requested date", "Requested By", "Request (MPR/RR)", "MPR/RR Code", "Priority", "PURPOSE", "Required Date", "Item Name ", "Duration in Month", "Requested Qty", "Allocated Qty", "Pending Qty", "MPR/RR Approval Status", "MPR/RR Approval Date In ERP", "StaTus \nclosed/ open", "Allocation Details ", "Remark", "Ho Remarks"];
const rr = ["OXY", "MUK", "MUK", "2026-10-29", "Planner", "RR", "PNT-RR06147", "P1", "TIPPER 18 CBM WITH DRIVER", "2026-11-08", "Tipper - 18 cbm", "3", 2, 1, 1, "Pending", "", "OPEN", "", "", ""];
function workbook(rows) {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([columns, ...rows]), "MPR-RR STATUS");
    return XLSX.write(book, { type: "buffer", bookType: "xlsx" });
}
function response() {
    return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), setHeader: jest.fn(), type: jest.fn(), send: jest.fn() };
}
function mockFind(records) {
    Item.find.mockReturnValue({
        select: () => ({ lean: async () => records }),
        sort: () => ({ lean: async () => records })
    });
}
beforeEach(() => jest.clearAllMocks());

test("imports RR rows only and preserves blank quantities as unknown", () => {
    const mpr = [...rr]; mpr[5] = "MPR";
    const row = [...rr]; row[13] = "";
    const result = parseWorkbook(workbook([row, mpr]));
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].source).toMatchObject({ rr: "PNT-RR06147", site: "MUK", allocatedQty: null, pendingQty: 1, status: "OPEN" });
});

test("flags invalid dates and refuses invalid quantities instead of inventing values", () => {
    const badDate = [...rr]; badDate[9] = "29-09-202";
    const badQty = [...rr]; badQty[12] = "x";
    const result = parseWorkbook(workbook([badDate, badQty]));
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].source.requiredDate).toBe("");
    expect(result.issues.join(" ")).toMatch(/invalid requiredDate.*invalid requestedQty/);
});

test("an absent optional column does not erase its previously imported value", async () => {
    const book = XLSX.utils.book_new();
    const index = columns.indexOf("MPR/RR Approval Status");
    const reducedColumns = columns.filter((_, i) => i !== index);
    const reducedRow = rr.filter((_, i) => i !== index);
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([reducedColumns, reducedRow]), "MPR-RR STATUS");
    const buffer = XLSX.write(book, { type: "buffer", bookType: "xlsx" });
    const parsed = parseWorkbook(buffer).rows[0];
    mockFind([{ _id: "existing", matchKey: parsed.matchKey, purposeKey: parsed.purposeKey, source: { ...parsed.source, approval: "Approved" } }]);
    Item.updateOne.mockResolvedValue({});
    await controller.importExcel({ file: { buffer }, user: { name: "Coordinator" } }, response());
    expect(Object.keys(Item.updateOne.mock.calls[0][1].$set)).not.toContain("source.approval");
});

test("daily merge updates only Excel fields and logs changes without overwriting follow-ups", async () => {
    const parsed = parseWorkbook(workbook([rr])).rows[0];
    mockFind([{ _id: "existing", matchKey: parsed.matchKey, purposeKey: parsed.purposeKey, source: { ...parsed.source, approval: "Approved" } }]);
    Item.updateOne.mockResolvedValue({});
    const res = response();
    await controller.importExcel({ file: { buffer: workbook([rr]) }, user: { name: "Coordinator" } }, res);
    const update = Item.updateOne.mock.calls[0][1];
    expect(update.$set["source.approval"]).toBe("Pending");
    expect(update.$set.tracking).toBeUndefined();
    expect(update.$inc.__v).toBe(1);
    expect(update.$push.history.$each[0].note).toContain("approval: Approved -> Pending");
    expect(res.json.mock.calls[0][0]).toMatchObject({ created: 0, updated: 1 });
});

test("reports an import conflict instead of overwriting a concurrent edit", async () => {
    const parsed = parseWorkbook(workbook([rr])).rows[0];
    mockFind([{ _id: "existing", __v: 4, matchKey: parsed.matchKey, purposeKey: parsed.purposeKey, source: parsed.source }]);
    Item.updateOne.mockResolvedValue({ matchedCount: 0 });
    const res = response();
    await controller.importExcel({ file: { buffer: workbook([rr]) }, user: { name: "Coordinator" } }, res);
    expect(Item.updateOne.mock.calls[0][0]).toEqual({ _id: "existing", __v: 4 });
    expect(res.json.mock.calls[0][0]).toMatchObject({ updated: 0 });
    expect(res.json.mock.calls[0][0].issues[0]).toContain("changed during import");
});

test("duplicate rows and changed identifying details are skipped rather than guessed", async () => {
    const parsed = parseWorkbook(workbook([rr])).rows[0];
    mockFind([{ _id: "existing", matchKey: parsed.matchKey, purposeKey: "OTHER PURPOSE", source: parsed.source }]);
    const res = response();
    await controller.importExcel({ file: { buffer: workbook([rr, rr]) }, user: { name: "Coordinator" } }, res);
    expect(Item.updateOne).not.toHaveBeenCalled();
    expect(Item.create).not.toHaveBeenCalled();
    expect(res.json.mock.calls[0][0].issues).toHaveLength(2);
    const changed = response();
    await controller.importExcel({ file: { buffer: workbook([rr]) }, user: { name: "Coordinator" } }, changed);
    expect(changed.json.mock.calls[0][0].issues[0]).toContain("similar existing RR item");
});

test("records changed Excel remarks separately and does not repeat unchanged remarks", async () => {
    const row = [...rr]; row[19] = "Procurement contacted"; row[20] = "Waiting for approval";
    const parsed = parseWorkbook(workbook([row])).rows[0];
    mockFind([{ _id: "existing", matchKey: parsed.matchKey, purposeKey: parsed.purposeKey, source: { ...parsed.source, remarks: "Previous remark", hoRemarks: "Waiting for approval" } }]);
    Item.updateOne.mockResolvedValue({});
    await controller.importExcel({ file: { buffer: workbook([row]) }, user: { name: "Coordinator" } }, response());
    expect(Item.updateOne.mock.calls[0][1].$push.history.$each).toEqual([
        { at: expect.any(Date), by: "Coordinator", kind: "Excel remark", note: "Procurement contacted" }
    ]);
});

test("warns when an imported item has no visible open or closed status", async () => {
    const row = [...rr]; row[17] = "";
    mockFind([]);
    Item.create.mockImplementation(async value => value);
    const res = response();
    await controller.importExcel({ file: { buffer: workbook([row]) }, user: { name: "Coordinator" } }, res);
    expect(Item.create).toHaveBeenCalled();
    expect(res.json.mock.calls[0][0].issues[0]).toContain("All tab");
});

test("records an initial remark on a newly imported item", async () => {
    const row = [...rr]; row[19] = "Awaiting vehicle details";
    mockFind([]);
    Item.create.mockImplementation(async value => value);
    await controller.importExcel({ file: { buffer: workbook([row]) }, user: { name: "Coordinator" } }, response());
    expect(Item.create.mock.calls[0][0].history).toEqual([
        { at: expect.any(Date), by: "Coordinator", kind: "Excel remark", note: "Awaiting vehicle details" }
    ]);
});

test("lists only open items in newest-requested order with bounded pagination", async () => {
    const records = Array.from({ length: 42 }, (_, index) => ({
        _id: String(index).padStart(3, "0"),
        source: { status: index === 1 ? " open " : "OPEN", requestedDate: index === 0 ? "" : `2026-10-${String((index % 28) + 1).padStart(2, "0")}` }, tracking: { vehicles: [] }
    }));
    records.push({ _id: "closed", source: { status: "CLOSED", requestedDate: "2027-01-01" } });
    records.push({ _id: "unknown", source: { status: "", requestedDate: "2027-01-01" } });
    let sortSpec, skip, limit;
    Item.countDocuments.mockResolvedValueOnce(44).mockResolvedValueOnce(42).mockResolvedValueOnce(0).mockResolvedValueOnce(3).mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    Item.find.mockImplementation(filter => ({
        sort(spec) {
            sortSpec = spec;
            const statusFilter = filter.$and.find(condition => condition.$or && condition.$or.some(part => part["source.status"])).$or[0]["source.status"];
            return { skip(value) {
                skip = value;
                return { limit(size) {
                    limit = size;
                    return { lean: async () => records.filter(item => statusFilter.test(item.source.status))
                        .sort((a, b) => b.source.requestedDate.localeCompare(a.source.requestedDate) || b._id.localeCompare(a._id))
                        .slice(skip, skip + size) };
                } };
            } };
        }
    }));
    const res = response();
    await controller.list({ query: { page: "3", tab: "pending" } }, res);
    const result = res.json.mock.calls[0][0];
    expect(result).toMatchObject({ page: 3, pages: 3, total: 42, pageSize: 20, summary: { important: 3, due: 2, inspectionPending: 1 } });
    expect(sortSpec).toEqual({ "source.requestedDate": -1, _id: -1 });
    expect(skip).toBe(40);
    expect(limit).toBe(20);
    expect(result.items).toHaveLength(2);
    expect(result.items[1].source.requestedDate).toBe("");
    const statusFilter = Item.find.mock.calls[0][0].$and[0].$or[0]["source.status"];
    expect(statusFilter.test("CLOSED")).toBe(false);
    expect(statusFilter.test(" open ")).toBe(true);
});

test("rejects invalid pages and accepts closed-status filters", async () => {
    const badPage = response();
    await controller.list({ query: { page: "0" } }, badPage);
    expect(badPage.status).toHaveBeenCalledWith(400);
    const { filterFromQuery } = require("../utils/rr_tracker_filters");
    expect(filterFromQuery({ status: "CLOSED" })["source.status"].test("CLOSED")).toBe(true);
});

test("clamps an out-of-range page to the last available page", async () => {
    Item.countDocuments.mockResolvedValueOnce(21).mockResolvedValueOnce(21).mockResolvedValueOnce(0).mockResolvedValueOnce(0).mockResolvedValueOnce(0).mockResolvedValueOnce(0);
    const skip = jest.fn(() => ({ limit: () => ({ lean: async () => [] }) }));
    Item.find.mockReturnValue({ sort: () => ({ skip }) });
    const res = response();
    await controller.list({ query: { page: "99" } }, res);
    expect(skip).toHaveBeenCalledWith(20);
    expect(res.json.mock.calls[0][0]).toMatchObject({ page: 2, pages: 2, total: 21 });
});

test("defaults to all saved records while retaining separate pending and completed totals", async () => {
    Item.countDocuments.mockResolvedValueOnce(521).mockResolvedValueOnce(198).mockResolvedValueOnce(2).mockResolvedValueOnce(0).mockResolvedValueOnce(0).mockResolvedValueOnce(0);
    Item.find.mockReturnValue({ sort: () => ({ skip: () => ({ limit: () => ({ lean: async () => [
        { source: { status: "HOLD" }, tracking: { vehicles: [] } }
    ] }) }) }) });
    const res = response();
    await controller.list({ query: {} }, res);
    expect(res.json.mock.calls[0][0]).toMatchObject({ total: 521, pages: 27, summary: { allCount: 521, pendingCount: 198, completedCount: 2 }, items: [{ trackerStatus: "Excel status only" }] });
    expect(Item.find.mock.calls[0][0]).toEqual({});
});

test("export applies the same filters and includes vehicle tracking", async () => {
    const source = parseWorkbook(workbook([rr])).rows[0].source;
    mockFind(Array.from({ length: 23 }, () => ({ source, tracking: { important: true, prStatus: "Created", prNumber: "123", sourcing: "Procurement", poStatus: "Requested", vehicles: [{ identifier: "T123", inspection: "Passed" }] } })));
    const res = response();
    await controller.exportExcel({ query: { search: "Muk tipper", important: "true", page: "2", tab: "pending" } }, res);
    expect(Item.find.mock.calls[0][0]).toMatchObject({ "tracking.important": true, $and: expect.any(Array) });
    expect(Item.find.mock.calls[0][0].$and).toHaveLength(4);
    expect(Item.find.mock.calls[0][0].$and[2].$or[0]["source.status"].test("OPEN")).toBe(true);
    expect(Item.find.mock.calls[0][0].$and[2].$or[0]["source.status"].test("CLOSED")).toBe(false);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(res.send.mock.calls[0][0]);
    expect(book.getWorksheet("RR tracker").rowCount).toBe(24);
    expect(book.getWorksheet("Vehicles").rowCount).toBe(24);
    expect(book.getWorksheet("RR tracker").getRow(2).getCell(1).value).toBe("PNT-RR06147");
    expect(book.getWorksheet("Vehicles").getRow(2).getCell(6).value).toBe("T123");
});

test("rejects stale changes so two users cannot overwrite follow-up work", async () => {
    Item.findById.mockResolvedValue({ __v: 2 });
    const res = response();
    await controller.update({
        params: { id: "507f1f77bcf86cd799439011" },
        body: { version: 1, note: "", tracking: tracking() }
    }, res);
    expect(res.status).toHaveBeenCalledWith(409);
});

function tracking(overrides = {}) {
    return { important: true, rrApproval: "", baselineCompleted: null, prStatus: "Unknown", prNumber: "", sourcing: "Unknown", poStatus: "Unknown", poNumber: "", blocker: "", actionBy: "", nextAction: "", followUpDate: "", vehicles: [], ...overrides };
}
function vehicle(identifier, completed, includedInBaseline = false) {
    return { identifier, source: "", operator: "Unknown", vehicleDocs: "Unknown", operatorDocs: "Unknown", inspection: "Unknown", location: "", arrivalDate: "", notes: "", completed, includedInBaseline };
}
function document() {
    return { __v: 0, source: { requestedQty: 3, approval: "Pending", status: "OPEN" }, tracking: tracking(), history: [], save: jest.fn().mockResolvedValue(), toObject() { return { source: this.source, tracking: this.tracking, history: this.history, __v: this.__v }; } };
}
function updateRequest(value, version = 0) {
    return { params: { id: "507f1f77bcf86cd799439011" }, body: { version, note: "", tracking: value }, user: { name: "Coordinator" } };
}

test("counts only explicitly completed vehicles and avoids double-counting the baseline", () => {
    const source = { requestedQty: 3, allocatedQty: 2 };
    expect(progress(source, tracking({ vehicles: [vehicle("A", true)] }))).toMatchObject({ completed: null, pending: null, isCompleted: false });
    expect(progress(source, tracking({ baselineCompleted: 1, vehicles: [vehicle("A", true, true), vehicle("B", true), vehicle("C", false)] })))
        .toMatchObject({ completed: 2, pending: 1, isCompleted: false });
    expect(progress(source, tracking({ baselineCompleted: 1, vehicles: [vehicle("A", true, true), vehicle("B", true), vehicle("C", true)] })))
        .toMatchObject({ completed: 3, pending: 0, isCompleted: true });
    expect(progress(source, tracking({ baselineCompleted: 1, reopened: true, vehicles: [vehicle("B", true), vehicle("C", true)] })))
        .toMatchObject({ fullyCompleted: true, isCompleted: false });
});

test("saves recorded approval and unit completion without changing Excel data", async () => {
    const item = document();
    Item.findById.mockResolvedValue(item);
    const res = response();
    await controller.update(updateRequest(tracking({ rrApproval: "Approved", baselineCompleted: 1, vehicles: [vehicle("A", true, true), vehicle("B", true), vehicle("C", false)] })), res);
    expect(item.source.approval).toBe("Pending");
    expect(item.tracking).toMatchObject({ rrApproval: "Approved", baselineCompleted: 1, started: true });
    expect(res.json.mock.calls[0][0].item.progress).toMatchObject({ completed: 2, pending: 1, isCompleted: false });
    expect(item.history[0].note).toContain("RR approval: Use Excel -> Approved");
    expect(item.history[0].note).toContain("B: completed");
});

test("rejects baseline overlap or completion exceeding the requested quantity", async () => {
    const item = document();
    Item.findById.mockResolvedValue(item);
    const overlap = response();
    await controller.update(updateRequest(tracking({ baselineCompleted: 0, vehicles: [vehicle("A", true, true)] })), overlap);
    expect(overlap.status).toHaveBeenCalledWith(400);
    const excess = response();
    await controller.update(updateRequest(tracking({ baselineCompleted: 3, vehicles: [vehicle("A", true)] })), excess);
    expect(excess.status).toHaveBeenCalledWith(400);
    expect(item.save).not.toHaveBeenCalled();
});

test("automatically completes and can reopen then complete again", async () => {
    const item = document();
    Item.findById.mockResolvedValue(item);
    const saved = response();
    await controller.update(updateRequest(tracking({ baselineCompleted: 1, vehicles: [vehicle("A", true), vehicle("B", true)] })), saved);
    expect(saved.json.mock.calls[0][0].item.progress.isCompleted).toBe(true);
    const reopened = response();
    await controller.changeState({ params: { id: "507f1f77bcf86cd799439011" }, body: { action: "reopen", version: 0 }, user: { name: "Coordinator" } }, reopened);
    expect(reopened.json.mock.calls[0][0].item.progress).toMatchObject({ fullyCompleted: true, isCompleted: false });
    const completed = response();
    await controller.changeState({ params: { id: "507f1f77bcf86cd799439011" }, body: { action: "complete", version: 0 }, user: { name: "Coordinator" } }, completed);
    expect(completed.json.mock.calls[0][0].item.progress.isCompleted).toBe(true);
    expect(item.history.map(entry => entry.note)).toEqual(expect.arrayContaining(["RR reopened for follow-up.", "RR marked complete again."]));
});
