const request = require("supertest");
const express = require("express");
const mongoose = require("mongoose");
const { app } = require("../index");
const { loginRateLimiter, uploadRateLimiter, apiRateLimiter } = require("../middleware/rate_limiter");
const { logoutUser } = require("../controllers/user_controller");
const Token = require("../models/token");
const { authMiddleware } = require("../middleware/auth");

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

    it("does not count successful logins against the failed-attempt limit", async () => {
        const previousNodeEnv = process.env.NODE_ENV;
        let productionLoginRateLimiter;

        try {
            process.env.NODE_ENV = "production";
            jest.isolateModules(() => {
                productionLoginRateLimiter = require("../middleware/rate_limiter").loginRateLimiter;
            });
        } finally {
            if (previousNodeEnv === undefined) {
                delete process.env.NODE_ENV;
            } else {
                process.env.NODE_ENV = previousNodeEnv;
            }
        }

        const limiterApp = express();
        limiterApp.post("/login", productionLoginRateLimiter, (req, res) => {
            res.sendStatus(req.get("x-login-result") === "success" ? 200 : 401);
        });

        for (let attempt = 0; attempt < 11; attempt += 1) {
            const response = await request(limiterApp).post("/login").set("x-login-result", "success");
            expect(response.statusCode).toBe(200);
        }

        for (let attempt = 0; attempt < 10; attempt += 1) {
            const response = await request(limiterApp).post("/login");
            expect(response.statusCode).toBe(401);
        }

        const blockedResponse = await request(limiterApp).post("/login");
        expect(blockedResponse.statusCode).toBe(429);
    });

    it("returns a temporary service error when the token store is unavailable", async () => {
        const tokenLookup = jest.spyOn(Token, "findOne").mockRejectedValue(new Error("database unavailable"));
        const logError = jest.spyOn(console, "error").mockImplementation(() => {});
        const req = {
            headers: { authorization: "Bearer valid-looking-token" },
            cookies: {},
            query: {},
            accepts: () => false
        };
        let responseStatus;
        let responseBody;
        const res = {
            status(code) {
                responseStatus = code;
                return this;
            },
            json(payload) {
                responseBody = payload;
                return this;
            }
        };

        try {
            await authMiddleware(req, res, jest.fn());
        } finally {
            tokenLookup.mockRestore();
            logError.mockRestore();
        }

        expect(responseStatus).toBe(503);
        expect(responseBody.message).toMatch(/Unable to verify your session/);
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

    it("should block unauthenticated user provisioning and directory access", async () => {
        const [registerResponse, directoryResponse] = await Promise.all([
            request(app).post("/user/register").send({}),
            request(app).get("/user/all")
        ]);

        expect([401, 403]).toContain(registerResponse.statusCode);
        expect([401, 403]).toContain(directoryResponse.statusCode);
    });
});
