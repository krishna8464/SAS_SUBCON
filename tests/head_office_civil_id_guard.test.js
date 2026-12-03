jest.mock("../models/mobilization_request", () => ({
    findById: jest.fn(),
    find: jest.fn(),
    findOne: jest.fn()
}));
jest.mock("../models/subcontractor_employee", () => {
    const model = jest.fn(function (data) {
        Object.assign(this, data);
        this.save = jest.fn().mockResolvedValue(this);
    });
    model.find = jest.fn();
    model.findOne = jest.fn();
    model.updateMany = jest.fn();
    return model;
});
jest.mock("../utils/document_purger", () => ({
    purgeWorkforceBinaryFiles: jest.fn(),
    scheduleDocumentRetentionPurge: jest.fn()
}));
jest.mock("../utils/socket_service", () => ({ broadcastGateEvent: jest.fn() }));

const MobilizationRequest = require("../models/mobilization_request");
const SubcontractorEmployee = require("../models/subcontractor_employee");
const {
    processHeadOfficeApproval,
    allocateSiteAccommodation
} = require("../controllers/admin_review_controller");

const makeQuery = value => ({
    populate: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    then: (resolve, reject) => Promise.resolve(value).then(resolve, reject)
});

describe("Head Office duplicate Civil ID protection", () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it("blocks Subcon ID issuance while an older deployment is unresolved", async () => {
        const request = {
            _id: "64b000000000000000000001",
            civil_id: "123456789",
            status: "Pending HO Approval",
            medical_status: "Approved",
            hse_status: "Approved",
            wqt_status: "Not Required",
            save: jest.fn()
        };
        MobilizationRequest.findById.mockReturnValue(makeQuery(request));
        MobilizationRequest.find.mockReturnValue(makeQuery([]));
        SubcontractorEmployee.find.mockReturnValue(makeQuery([{
            employment_status: "Active",
            current_site_id: { site_name: "Old Site" }
        }]));

        const response = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn()
        };
        await processHeadOfficeApproval({
            body: {
                requestId: request._id,
                action: "Approved",
                subcon_id: "SAS-OLD-2026-0001",
                joining_date: "2026-12-10"
            },
            user: { id: "ho-user", scopeType: "global" }
        }, response);

        expect(response.status).toHaveBeenCalledWith(409);
        expect(response.json.mock.calls[0][0].message).toContain("Old Site");
        expect(response.json.mock.calls[0][0].message).toContain("Demobilize that profile in Site Management");
        expect(request.save).not.toHaveBeenCalled();
        expect(SubcontractorEmployee.updateMany).not.toHaveBeenCalled();
    });

    it("activates a legacy pending profile using its joining date without a room assignment", async () => {
        const joiningDate = new Date("2026-12-10T00:00:00.000Z");
        const request = {
            _id: "64b000000000000000000001",
            status: "Approved",
            joining_date: joiningDate,
            submission_history: [],
            save: jest.fn().mockResolvedValue(undefined)
        };
        const employee = {
            employment_status: "Pending Allocation",
            history: [],
            save: jest.fn().mockResolvedValue(undefined)
        };
        MobilizationRequest.findById.mockResolvedValue(request);
        SubcontractorEmployee.findOne.mockResolvedValue(employee);

        const response = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn()
        };
        await allocateSiteAccommodation({
            body: {
                requestId: request._id,
                joining_date: "2026-12-10"
            },
            user: { id: "site-manager", role: "SITE_MANAGER", scopeType: "global" }
        }, response);

        expect(response.status).toHaveBeenCalledWith(200);
        expect(employee.employment_status).toBe("Active");
        expect(employee.joining_date).toEqual(joiningDate);
        expect(request.current_stage).toBe("Active");
        expect(request.submission_history[0].action).toBe("Profile Activated");
        expect(employee.save).toHaveBeenCalled();
        expect(request.save).toHaveBeenCalled();
    });

    it("prevents Site Management from changing the joining date set by HO", async () => {
        const request = {
            _id: "64b000000000000000000001",
            status: "Approved",
            joining_date: new Date("2026-12-10T00:00:00.000Z"),
            submission_history: [],
            save: jest.fn()
        };
        const employee = {
            employment_status: "Pending Allocation",
            history: [],
            save: jest.fn()
        };
        MobilizationRequest.findById.mockResolvedValue(request);
        SubcontractorEmployee.findOne.mockResolvedValue(employee);

        const response = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn()
        };
        await allocateSiteAccommodation({
            body: {
                requestId: request._id,
                joining_date: "2026-12-11"
            },
            user: { id: "site-manager", scopeType: "global" }
        }, response);

        expect(response.status).toHaveBeenCalledWith(409);
        expect(employee.save).not.toHaveBeenCalled();
        expect(request.save).not.toHaveBeenCalled();
    });

    it("allows an HO override only with an audit reason and leaves the previous profile intact", async () => {
        const request = {
            _id: "64b000000000000000000001",
            civil_id: "123456789",
            employee_name: "New Worker",
            nationality: "Omani",
            dob: new Date("1990-01-01"),
            mobile_number: "90000000",
            civil_expire: new Date("2030-01-01"),
            status: "Pending HO Approval",
            medical_status: "Approved",
            hse_status: "Approved",
            wqt_status: "Not Required",
            designation_id: { title: "Technician" },
            target_site_id: { _id: "site-id", site_name: "New Site", site_code: "NS" },
            sub_company_id: { _id: "supplier-id", supplier_name: "Supplier", contact_email: "supplier@example.invalid" },
            accommodation_type: "2SS",
            sponsor_company: "Sponsor",
            medical_file_url: "/medical.pdf",
            hse_file_url: "/hse.pdf",
            submission_history: [],
            save: jest.fn().mockResolvedValue(undefined)
        };
        const previousProfile = {
            subcon_id: "SAS-OLD-2026-0001",
            employment_status: "Active",
            current_site_id: { site_name: "Old Site" },
            history: []
        };
        MobilizationRequest.findById.mockReturnValue(makeQuery(request));
        MobilizationRequest.find.mockReturnValue(makeQuery([]));
        MobilizationRequest.findOne.mockResolvedValue(null);
        SubcontractorEmployee.find.mockReturnValue(makeQuery([previousProfile]));
        SubcontractorEmployee.findOne.mockResolvedValue(null);

        const response = {
            status: jest.fn().mockReturnThis(),
            json: jest.fn()
        };
        await processHeadOfficeApproval({
            body: {
                requestId: request._id,
                action: "Approved",
                subcon_id: "SAS-NS-2026-0001",
                joining_date: "2026-12-10",
                civil_id_override_reason: "Worker is moving to a new project under separate authorization.",
                comment: "Approved by HO"
            },
            user: { id: "ho-user", role: "HO", scopeType: "global" }
        }, response);

        expect(response.status).toHaveBeenCalledWith(200);
        expect(previousProfile.employment_status).toBe("Active");
        expect(request.submission_history.some(entry => entry.action === "Civil ID Conflict Override")).toBe(true);
        expect(request.joining_date.toISOString().slice(0, 10)).toBe("2026-12-10");
        expect(request.current_stage).toBe("Active");
        const provisionedProfile = SubcontractorEmployee.mock.calls
            .map(call => call[0])
            .find(profile => profile && profile.subcon_id === "SAS-NS-2026-0001");
        expect(provisionedProfile.employment_status).toBe("Active");
        expect(provisionedProfile.joining_date.toISOString().slice(0, 10)).toBe("2026-12-10");
        expect(provisionedProfile.room_number).toBeUndefined();
    });
});
