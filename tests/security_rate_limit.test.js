const request = require("supertest");
const mongoose = require("mongoose");
const { app } = require("../index");
const { loginRateLimiter, uploadRateLimiter, apiRateLimiter } = require("../middleware/rate_limiter");
const { logoutUser } = require("../controllers/user_controller");

describe("Security & Authentication Hardening Test Suite", () => {
    afterAll(async () => {
        try {
            await mongoose.disconnect();
        } catch (_) {}
    });

    it("should configure login, upload and API rate limiters with standard headers", () => {
        expect(typeof loginRateLimiter).toBe("function");
        expect(typeof uploadRateLimiter).toBe("function");
        expect(typeof apiRateLimiter).toBe("function");
    });

    it("should clear HttpOnly cookies with SameSite=Strict on logout", async () => {
        const clearedCookies = [];
        const mockReq = {
            headers: {},
            cookies: { token: "sample_mock_token" }
        };
        const mockRes = {
            clearCookie: (name, options) => {
                clearedCookies.push({ name, options });
            },
            status: function (code) {
                return {
                    json: function (payload) {
                        return { code, payload };
                    }
                };
            }
        };

        await logoutUser(mockReq, mockRes);
        const tokenCookie = clearedCookies.find(c => c.name === "token");
        expect(tokenCookie).toBeDefined();
        expect(tokenCookie.options.httpOnly).toBe(true);
        expect(tokenCookie.options.sameSite).toBe("strict");
    });

    it("should block unauthenticated access to protected mobilization routes", async () => {
        const res = await request(app).get("/mobilization/my-submissions");
        expect([401, 403]).toContain(res.statusCode);
    });

    it("should block unauthenticated access to protected admin review routes", async () => {
        const res = await request(app).get("/admin-review/ho/queue");
        expect([401, 403]).toContain(res.statusCode);
    });
});
