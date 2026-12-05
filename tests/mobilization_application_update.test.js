jest.mock("../models/mobilization_request", () => ({
    findOne: jest.fn(),
    exists: jest.fn()
}));
jest.mock("../models/designation", () => ({ findById: jest.fn() }));
jest.mock("../models/blacklist", () => ({ exists: jest.fn() }));
jest.mock("../models/sites", () => ({ findById: jest.fn() }));
jest.mock("../models/mobilization_draft", () => ({
    findOne: jest.fn(),
    findOneAndUpdate: jest.fn(),
    findOneAndDelete: jest.fn()
}));

const MobilizationRequest = require("../models/mobilization_request");
const Designation = require("../models/designation");
const Blacklist = require("../models/blacklist");
const Site = require("../models/sites");
const MobilizationDraft = require("../models/mobilization_draft");
const {
    updateMobilizationApplication,
    saveMobilizationDraft
} = require("../controllers/mobilization_controller");

const makeRequestQuery = request => ({
    populate: jest.fn().mockReturnThis(),
    then: (resolve, reject) => Promise.resolve(request).then(resolve, reject)
});

const makeRequest = overrides => ({
    _id: "64b000000000000000000001",
    status: "Pending HO Approval",
    employee_name: "Old Worker",
    civil_id: "12345678",
    nationality: "Indian",
    dob: new Date("1990-01-01T00:00:00.000Z"),
    mobile_number: "+96890000000",
    civil_expire: new Date("2030-01-01T00:00:00.000Z"),
    designation_id: { _id: "64b000000000000000000002", title: "Technician" },
    target_site_id: { _id: "64b000000000000000000003", site_name: "Main Site" },
    accommodation_type: "2SS",
    sponsor_company: "SAS",
    urgency: "Normal",
    remarks: "",
    medical_status: "Approved",
    medical_comment: "Medical review complete.",
    hse_status: "Approved",
    hse_comment: "Safety review complete.",
    wqt_status: "Not Required",
    wqt_comment: "Not required for this trade.",
    submission_history: [],
    save: jest.fn().mockResolvedValue(undefined),
    ...overrides
});

const makeResponse = () => ({
    status: jest.fn().mockReturnThis(),
    json: jest.fn()
});

beforeEach(() => {
    jest.clearAllMocks();
});

describe("updateMobilizationApplication", () => {
    it("records edits and reopens reviews when worker identity changes", async () => {
        const request = makeRequest();
        const designation = { _id: "64b000000000000000000002", title: "Technician", status: "Active" };
        const site = { _id: "64b000000000000000000003", site_name: "Main Site", status: "Active" };
        MobilizationRequest.findOne.mockReturnValue(makeRequestQuery(request));
        MobilizationRequest.exists.mockResolvedValue(false);
        Blacklist.exists.mockResolvedValue(false);
        Designation.findById.mockResolvedValue(designation);
        Site.findById.mockResolvedValue(site);

        const response = makeResponse();
        await updateMobilizationApplication({
            user: {
                id: "supplier-user",
                scopeType: "supplier",
                supplier_id: "supplier-id",
                pagePermissions: { mobilization: ["view", "edit"] }
            },
            params: { id: request._id },
            body: {
                employee_name: "New Worker",
                civil_id: "87654321",
                nationality: "Indian",
                dob: "1990-01-01",
                mobile_number: "99887766",
                civil_expire: "2030-01-01",
                designation_id: designation._id,
                target_site_id: site._id,
                accommodation_type: "2SS",
                sponsor_company: "SAS",
                urgency: "Normal",
                remarks: ""
            }
        }, response);

        expect(response.status).toHaveBeenCalledWith(200);
        expect(request.employee_name).toBe("New Worker");
        expect(request.mobile_number).toBe("+96899887766");
        expect(request.status).toBe("Under Review");
        expect(request.medical_status).toBe("Pending");
        expect(request.hse_status).toBe("Pending");
        expect(request.submission_history).toHaveLength(1);
        expect(request.submission_history[0].action).toBe("Application Updated");
        expect(request.submission_history[0].notes).toContain("Worker name: Old Worker to New Worker");
        expect(request.submission_history[0].notes).toContain("Civil ID: ending 5678 to ending 4321");
        expect(request.submission_history[0].notes).not.toContain("12345678");
        expect(request.save).toHaveBeenCalled();
    });

    it.each([
        ["employee_name", "Worker 12"],
        ["civil_id", "1234-567"],
        ["mobile_number", "9911A233"]
    ])("rejects invalid %s values without saving", async (field, invalidValue) => {
        const request = makeRequest();
        MobilizationRequest.findOne.mockReturnValue(makeRequestQuery(request));

        const response = makeResponse();
        await updateMobilizationApplication({
            user: {
                id: "supplier-user",
                scopeType: "supplier",
                supplier_id: "supplier-id",
                pagePermissions: { mobilization: ["view", "edit"] }
            },
            params: { id: request._id },
            body: {
                employee_name: "New Worker",
                civil_id: "87654321",
                nationality: "Indian",
                dob: "1990-01-01",
                mobile_number: "99112233",
                civil_expire: "2030-01-01",
                designation_id: "64b000000000000000000002",
                target_site_id: "64b000000000000000000003",
                accommodation_type: "2SS",
                sponsor_company: "SAS",
                urgency: "Normal",
                remarks: "",
                [field]: invalidValue
            }
        }, response);

        expect(response.status).toHaveBeenCalledWith(400);
        expect(request.save).not.toHaveBeenCalled();
    });

    it("standardizes unchanged name and Civil ID formatting without reopening reviews", async () => {
        const request = makeRequest({
            employee_name: "JOHN   SMITH",
            civil_id: "1234-5678",
            mobile_number: "+96899112233"
        });
        const designation = { _id: "64b000000000000000000002", title: "Technician", status: "Active" };
        const site = { _id: "64b000000000000000000003", site_name: "Main Site", status: "Active" };
        MobilizationRequest.findOne.mockReturnValue(makeRequestQuery(request));
        Designation.findById.mockResolvedValue(designation);
        Site.findById.mockResolvedValue(site);

        const response = makeResponse();
        await updateMobilizationApplication({
            user: {
                id: "supplier-user",
                scopeType: "supplier",
                supplier_id: "supplier-id",
                pagePermissions: { mobilization: ["view", "edit"] }
            },
            params: { id: request._id },
            body: {
                employee_name: "john smith",
                civil_id: "12345678",
                nationality: "Indian",
                dob: "1990-01-01",
                mobile_number: "99112233",
                civil_expire: "2030-01-01",
                designation_id: designation._id,
                target_site_id: site._id,
                accommodation_type: "2SS",
                sponsor_company: "SAS",
                urgency: "Normal",
                remarks: ""
            }
        }, response);

        expect(response.status).toHaveBeenCalledWith(200);
        expect(request.employee_name).toBe("John Smith");
        expect(request.civil_id).toBe("12345678");
        expect(request.medical_status).toBe("Approved");
        expect(request.hse_status).toBe("Approved");
        expect(request.submission_history[0].notes).toContain("formatting was standardized");
        expect(request.save).toHaveBeenCalled();
    });

    it("requires explicit mobilization edit permission for site-scoped users", async () => {
        const response = makeResponse();
        await updateMobilizationApplication({
            user: { id: "reviewer", scopeType: "site", site_id: "site-id" },
            params: { id: "64b000000000000000000001" },
            body: {}
        }, response);

        expect(response.status).toHaveBeenCalledWith(403);
        expect(MobilizationRequest.findOne).not.toHaveBeenCalled();
    });

    it("keeps closed applications read-only", async () => {
        const request = makeRequest({ status: "Approved" });
        MobilizationRequest.findOne.mockReturnValue(makeRequestQuery(request));
        const response = makeResponse();

        await updateMobilizationApplication({
            user: {
                id: "supplier-user",
                scopeType: "supplier",
                supplier_id: "supplier-id",
                pagePermissions: { mobilization: ["view", "edit"] }
            },
            params: { id: request._id },
            body: {}
        }, response);

        expect(response.status).toHaveBeenCalledWith(409);
        expect(request.save).not.toHaveBeenCalled();
    });

    it("stores only allowed draft fields for the signed-in user", async () => {
        const draft = { values: { employee_name: "Worker" }, updatedAt: new Date() };
        const query = {
            select: jest.fn().mockReturnThis(),
            then: (resolve, reject) => Promise.resolve(draft).then(resolve, reject)
        };
        MobilizationDraft.findOneAndUpdate.mockReturnValue(query);
        const response = makeResponse();

        await saveMobilizationDraft({
            user: { id: "supplier-user", supplier_id: "supplier-id" },
            body: {
                values: {
                    employee_name: "Worker",
                    civil_id: "123456789",
                    unexpected_field: "must not be saved"
                }
            }
        }, response);

        expect(MobilizationDraft.findOneAndUpdate).toHaveBeenCalledWith(
            { user_id: "supplier-user" },
            { $set: { values: { employee_name: "Worker", civil_id: "123456789" }, supplier_id: "supplier-id" } },
            expect.objectContaining({ upsert: true, runValidators: true })
        );
        expect(response.status).toHaveBeenCalledWith(200);
    });

    it("rejects oversized draft fields without storing them", async () => {
        const response = makeResponse();
        await saveMobilizationDraft({
            user: { id: "supplier-user" },
            body: { values: { employee_name: "x".repeat(121) } }
        }, response);

        expect(response.status).toHaveBeenCalledWith(400);
        expect(MobilizationDraft.findOneAndUpdate).not.toHaveBeenCalled();
    });
});
