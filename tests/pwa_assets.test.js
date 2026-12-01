const request = require("supertest");
const mongoose = require("mongoose");
const { app } = require("../index");

describe("PWA asset delivery", () => {
    afterAll(async () => {
        await mongoose.disconnect();
    });

    it("renders install metadata on the login page", async () => {
        const response = await request(app).get("/user/login-page");

        expect(response.statusCode).toBe(200);
        expect(response.text).toContain('<link rel="manifest" href="/manifest.json">');
        expect(response.text).toContain('name="apple-mobile-web-app-capable" content="yes"');
        expect(response.text).toContain('<script defer src="/js/pwa.js"></script>');
    });

    it("serves a valid PWA manifest with the required icons", async () => {
        const response = await request(app).get("/manifest.json");

        expect(response.statusCode).toBe(200);
        expect(response.headers["content-type"]).toMatch(/application\/manifest\+json/);
        expect(response.body).toMatchObject({
            name: "SAS_SUBCON Workforce Mobilization",
            short_name: "SAS_SUBCON",
            start_url: "/",
            display: "standalone",
            background_color: "#0b1120",
            theme_color: "#0284c7"
        });
        expect(response.body.icons.map((icon) => icon.src)).toEqual([
            "/icons/icon-192x192.png",
            "/icons/icon-512x512.png"
        ]);
    });

    it("serves the service worker with root scope and JavaScript MIME", async () => {
        const response = await request(app).get("/sw.js");

        expect(response.statusCode).toBe(200);
        expect(response.headers["service-worker-allowed"]).toBe("/");
        expect(response.headers["content-type"]).toMatch(/javascript/);
    });

    it("serves offline fallback and PNG install icons", async () => {
        const [offlinePage, icon192, icon512] = await Promise.all([
            request(app).get("/offline.html"),
            request(app).get("/icons/icon-192x192.png"),
            request(app).get("/icons/icon-512x512.png")
        ]);

        expect(offlinePage.statusCode).toBe(200);
        expect(offlinePage.text).toContain("You're offline");
        expect(icon192.headers["content-type"]).toMatch(/image\/png/);
        expect(icon512.headers["content-type"]).toMatch(/image\/png/);
    });
});
