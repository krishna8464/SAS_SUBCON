const fs = require("fs");
const path = require("path");

test("service worker reports 401 and 401 sessions on controlled API responses", () => {
    const sw = fs.readFileSync(path.join(__dirname, "..", "public", "sw.js"), "utf8");
    expect(sw).toContain('type: "SESSION_EXPIRED"');
    expect(sw).toContain("response.status === 401");
});

test("notification and page scripts clear expired sessions and redirect", () => {
    const notification = fs.readFileSync(path.join(__dirname, "..", "public", "js", "notification_center.js"), "utf8");
    const guard = fs.readFileSync(path.join(__dirname, "..", "public", "js", "auth_guard.js"), "utf8");
    expect(notification).toContain("response.status === 401");
    expect(notification).toContain("window.location.replace('/user/login-page')");
    expect(guard).toContain("response.status === 401");
    expect(guard).toContain("window.location.replace('/user/login-page')");
});

test("PWA and RR resilience assets avoid deprecated app metadata and stale caches", () => {
    const pwaHead = fs.readFileSync(path.join(__dirname, "..", "views", "partials", "pwa_head.ejs"), "utf8");
    const sw = fs.readFileSync(path.join(__dirname, "..", "public", "sw.js"), "utf8");
    const rr = fs.readFileSync(path.join(__dirname, "..", "public", "js", "rr_tracker.js"), "utf8");
    expect(pwaHead).not.toContain("apple-mobile-web-app-capable");
    expect(pwaHead).not.toContain("apple-mobile-web-app-status-bar-style");
    expect(sw).toContain("sas-subcon-static-v25");
    expect(rr).toContain("unhandledrejection");
    expect(rr).toContain("forceSaveOnce");
});
