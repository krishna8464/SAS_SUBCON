const http = require("http");
const express = require("express");
const { initSocketIO, getSocketIO, broadcastGateEvent } = require("../utils/socket_service");

describe("Socket.io Real-Time Push Service Suite", () => {
    let server;
    let io;

    beforeAll((done) => {
        const testApp = express();
        server = http.createServer(testApp);
        io = initSocketIO(server);
        server.listen(0, done);
    });

    afterAll((done) => {
        if (io) io.close();
        if (server) server.close(done);
        else done();
    });

    it("should initialize Socket.io instance correctly", () => {
        expect(getSocketIO()).toBeDefined();
        expect(typeof getSocketIO().emit).toBe("function");
    });

    it("should broadcast gate events without errors", () => {
        expect(() => {
            broadcastGateEvent("gate:updated", {
                requestId: "mock_req_123",
                employee_name: "Test Worker",
                gate: "Medical",
                status: "Approved",
                supplierId: "mock_sup_456"
            });
        }).not.toThrow();
    });
});
