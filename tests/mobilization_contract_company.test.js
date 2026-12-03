const Supplier = require("../models/supplier");
const { createMobilizationRequest } = require("../controllers/mobilization_controller");

const supplierId = "64b000000000000000000001";
const selectedCompanyId = "64b000000000000000000002";

function makeRequest(user, companyId) {
    return {
        user,
        files: null,
        body: {
            civil_id: "123456789",
            employee_name: "Test Worker",
            nationality: "Omani",
            dob: "1990-01-01",
            mobile_number: "90000000",
            designation_id: "64b000000000000000000003",
            civil_expire: "2030-01-01",
            accommodation_type: "2SS",
            target_site_id: "64b000000000000000000004",
            sub_company_id: companyId,
            sponsor_company: "Separate Visa Sponsor",
            urgency: "Normal",
            remarks: ""
        }
    };
}

function makeResponse() {
    return {
        status: jest.fn().mockReturnThis(),
        json: jest.fn()
    };
}

describe("mobilization contract company selection", () => {
    let supplierLookup;

    beforeEach(() => {
        supplierLookup = jest.spyOn(Supplier, "findOne").mockReturnValue({
            select: jest.fn().mockResolvedValue({ _id: supplierId })
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("always uses the logged-in supplier company, ignoring a submitted company ID", async () => {
        const response = makeResponse();
        await createMobilizationRequest(makeRequest({
            role: "SUPPLIER",
            scopeType: "supplier",
            supplier_id: supplierId
        }, selectedCompanyId), response);

        expect(supplierLookup).toHaveBeenCalledWith({ _id: supplierId, status: "Active" });
        expect(response.status).toHaveBeenCalledWith(400);
        expect(response.json.mock.calls[0][0].message).toContain("Medical and HSE PDF");
    });

    it("uses the company selected by an HO user", async () => {
        const response = makeResponse();
        await createMobilizationRequest(makeRequest({
            role: "HO",
            scopeType: "global",
            id: "64b000000000000000000005"
        }, selectedCompanyId), response);

        expect(supplierLookup).toHaveBeenCalledWith({ _id: selectedCompanyId, status: "Active" });
        expect(response.status).toHaveBeenCalledWith(400);
        expect(response.json.mock.calls[0][0].message).toContain("Medical and HSE PDF");
    });
});
