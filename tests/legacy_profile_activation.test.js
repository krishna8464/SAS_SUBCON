jest.mock("../models/mobilization_request", () => ({
    findById: jest.fn(),
    find: jest.fn()
}));
jest.mock("../models/subcontractor_employee", () => ({
    find: jest.fn(),
    findOneAndUpdate: jest.fn()
}));

const MobilizationRequest = require("../models/mobilization_request");
const SubcontractorEmployee = require("../models/subcontractor_employee");
const { activateLegacyProfilesWithJoiningDates } = require("../utils/legacy_profile_activation");

describe("legacy profile activation", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        MobilizationRequest.find.mockResolvedValue([]);
    });

    it("activates a pending profile when its Subcon ID and HO joining date exist", async () => {
        const joiningDate = new Date("2026-12-10T00:00:00.000Z");
        const request = {
            status: "Approved",
            current_stage: "Site Allocation",
            joining_date: joiningDate,
            submission_history: [],
            save: jest.fn().mockResolvedValue(undefined)
        };
        const profile = {
            _id: "64b000000000000000000002",
            subcon_id: "SAS-NS-2026-0001",
            mobilization_request_id: "64b000000000000000000001",
            joining_date: null
        };
        const updatedProfile = { ...profile };
        SubcontractorEmployee.find.mockReturnValue({
            select: jest.fn().mockResolvedValue([profile])
        });
        MobilizationRequest.findById.mockReturnValue({
            select: jest.fn().mockResolvedValue(request)
        });
        SubcontractorEmployee.findOneAndUpdate.mockResolvedValue(updatedProfile);

        const result = await activateLegacyProfilesWithJoiningDates();

        expect(SubcontractorEmployee.findOneAndUpdate).toHaveBeenCalledWith(
            expect.objectContaining({ employment_status: "Pending Allocation" }),
            expect.objectContaining({
                $set: expect.objectContaining({
                    employment_status: "Active",
                    joining_date: joiningDate
                }),
                $push: expect.objectContaining({
                    history: expect.objectContaining({ to_state: "Active" })
                })
            }),
            { returnDocument: "after" }
        );
        expect(request.current_stage).toBe("Active");
        expect(request.submission_history[0].action).toBe("Profile Activated");
        expect(request.save).toHaveBeenCalled();
        expect(result).toEqual({ activatedCount: 1, reconciledRequestCount: 0 });
    });

    it("leaves legacy profiles pending when no joining date has been recorded", async () => {
        SubcontractorEmployee.find.mockReturnValue({
            select: jest.fn().mockResolvedValue([{
                _id: "64b000000000000000000002",
                subcon_id: "SAS-NS-2026-0001",
                joining_date: null,
                mobilization_request_id: null
            }])
        });

        const result = await activateLegacyProfilesWithJoiningDates();

        expect(SubcontractorEmployee.findOneAndUpdate).not.toHaveBeenCalled();
        expect(result).toEqual({ activatedCount: 0, reconciledRequestCount: 0 });
    });
});
