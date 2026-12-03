const { Userroute } = require("../routes/user_route");

const dashboardHandler = Userroute.stack.find(layer =>
    layer.route && layer.route.path === "/dashboard-view"
).route.stack.slice(-1)[0].handle;

describe("role dashboard routing", () => {
    it("sends a configured HSE user directly to the HSE review desk", () => {
        const request = {
            user: { role: "SITE_HSE" },
            accessContext: {
                isCustomRole: false,
                roleConfigured: true,
                userOverrides: {},
                permissions: { "hse-review": ["view"] }
            }
        };
        const response = { redirect: jest.fn(), render: jest.fn() };

        dashboardHandler(request, response);

        expect(response.redirect).toHaveBeenCalledWith("/admin-review/hse-deck");
        expect(response.render).not.toHaveBeenCalled();
    });

    it("sends a configured Medic user directly to the Medic review desk", () => {
        const request = {
            user: { role: "SITE_MEDIC" },
            accessContext: {
                isCustomRole: false,
                roleConfigured: true,
                userOverrides: {},
                permissions: { "medical-review": ["view"] }
            }
        };
        const response = { redirect: jest.fn(), render: jest.fn() };

        dashboardHandler(request, response);

        expect(response.redirect).toHaveBeenCalledWith("/admin-review/medic-deck");
        expect(response.render).not.toHaveBeenCalled();
    });
});
