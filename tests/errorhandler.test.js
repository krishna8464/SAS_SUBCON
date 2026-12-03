const multer = require("multer");
const { errorHandler } = require("../middleware/errorhandler");

const createRequest = ({ path, multipart = true, accept = "*/*" }) => ({
    path,
    originalUrl: `/mobilization${path}`,
    method: "POST",
    is: jest.fn(() => multipart ? "multipart/form-data" : false),
    get: jest.fn((name) => name.toLowerCase() === "accept" ? accept : undefined)
});

const createResponse = () => {
    const response = {
        status: jest.fn(),
        json: jest.fn(),
        render: jest.fn()
    };
    response.status.mockReturnValue(response);
    return response;
};

describe("user-facing request errors", () => {
    beforeEach(() => {
        jest.spyOn(console, "warn").mockImplementation(() => {});
        jest.spyOn(console, "error").mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it("explains the PDF size limit without returning a Multer or JSON parsing error", () => {
        const request = createRequest({ path: "/submit-worker" });
        const response = createResponse();

        errorHandler(new multer.MulterError("LIMIT_FILE_SIZE"), request, response, jest.fn());

        expect(response.status).toHaveBeenCalledWith(413);
        expect(response.json).toHaveBeenCalledWith({
            message: "This PDF is larger than 5 MB. Please choose a smaller file and try again."
        });
        expect(response.render).not.toHaveBeenCalled();
    });

    it("uses the spreadsheet limit for Excel imports", () => {
        const request = createRequest({ path: "/bulk-parse-excel" });
        const response = createResponse();

        errorHandler(new multer.MulterError("LIMIT_FILE_SIZE"), request, response, jest.fn());

        expect(response.status).toHaveBeenCalledWith(413);
        expect(response.json).toHaveBeenCalledWith({
            message: "The spreadsheet is larger than 10 MB. Please choose a smaller .xlsx file and try again."
        });
    });

    it("explains unsupported upload formats instead of showing the middleware error", () => {
        const request = createRequest({ path: "/submit-worker" });
        const response = createResponse();

        errorHandler(
            new Error("Invalid file type! Only official PDF documents are authorized for upload."),
            request,
            response,
            jest.fn()
        );

        expect(response.status).toHaveBeenCalledWith(400);
        expect(response.json).toHaveBeenCalledWith({
            message: "Please choose a PDF file for each document."
        });
    });

    it("explains oversized request data in plain language", () => {
        const request = createRequest({ path: "/submit-worker", multipart: false });
        const response = createResponse();
        const error = new Error("request entity too large");
        error.type = "entity.too.large";

        errorHandler(error, request, response, jest.fn());

        expect(response.status).toHaveBeenCalledWith(413);
        expect(response.json).toHaveBeenCalledWith({
            message: "The submitted information is too large to process. Please reduce it and try again."
        });
    });

    it("returns JSON rather than an HTML page to fetch requests that accept any content type", () => {
        const request = createRequest({ path: "/submit-worker", multipart: false });
        const response = createResponse();

        errorHandler(new Error("database credentials or stack details"), request, response, jest.fn());

        expect(response.status).toHaveBeenCalledWith(500);
        expect(response.json).toHaveBeenCalledWith({
            message: "We couldn't complete that request. Please try again. If it keeps happening, contact your administrator."
        });
        expect(response.render).not.toHaveBeenCalled();
    });
});
