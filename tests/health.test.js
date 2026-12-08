const request = require("supertest");
const mongoose = require("mongoose");
const { app } = require("../index");

describe("API Health Endpoint Test Suite", () => {
    afterAll(async () => {
        try {
            await mongoose.disconnect();
        } catch (_) {}
    });

    it("should respond to GET /health with a valid JSON status payload", async () => {
        const res = await request(app).get("/health");
        expect(res.headers["content-type"]).toMatch(/json/);
        expect([200, 503]).toContain(res.statusCode);
        expect(res.body).toHaveProperty("status");
        expect(res.body).toHaveProperty("timestamp");
    });

    it("should redirect GET / to login page", async () => {
        const res = await request(app).get("/");
        expect(res.statusCode).toBe(302);
        expect(res.headers.location).toBe("/user/login-page");
    });

    it("should expose compressed static assets when gzip is accepted", async () => {
        const res = await request(app)
            .get("/js/rr_tracker.js?v=10")
            .set("Accept-Encoding", "gzip");
        expect(res.statusCode).toBe(200);
        expect(res.headers["content-type"]).toMatch(/javascript/);
        expect(res.headers["vary"]).toMatch(/Accept-Encoding/i);
    });
});
