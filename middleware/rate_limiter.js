const rateLimit = require("express-rate-limit");

// 1. STRICT LOGIN LIMITER: Mitigate brute force credential guessing
const loginRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: process.env.NODE_ENV === "test" ? 1000 : 10, // 10 failed attempts per IP
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    statusCode: 429,
    message: { 
        status: 429,
        message: "Too many unsuccessful login attempts from this IP address. Please try again after 15 minutes."
    }
});

// 2. DOCUMENT UPLOAD LIMITER: Mitigate disk space flooding / DoS
const uploadRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: process.env.NODE_ENV === "test" ? 1000 : 40,
    standardHeaders: true,
    legacyHeaders: false,
    statusCode: 429,
    message: { 
        status: 429,
        message: "Upload rate limit exceeded. Please wait a few minutes before submitting more documents." 
    }
});

// 3. GENERAL API LIMITER: Protect API routes from aggressive scraping
const apiRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: process.env.NODE_ENV === "test" ? 5000 : 300,
    standardHeaders: true,
    legacyHeaders: false,
    statusCode: 429,
    message: { 
        status: 429,
        message: "Too many API requests. Please slow down." 
    }
});

module.exports = { loginRateLimiter, uploadRateLimiter, apiRateLimiter };
