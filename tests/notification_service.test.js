jest.mock("../models/user", () => ({ find: jest.fn() }));
jest.mock("../models/notification", () => ({ updateOne: jest.fn() }));
jest.mock("../models/review_routing", () => ({}));

const User = require("../models/user");
const Notification = require("../models/notification");
const { createNotificationsForRoles } = require("../utils/notification_service");

describe("role-scoped in-app notifications", () => {
    beforeEach(() => {
        jest.clearAllMocks();
        User.find.mockReturnValue({
            select: jest.fn().mockReturnThis(),
            lean: jest.fn().mockResolvedValue([{ _id: "64a1b2c3d4e5f67890123456", role: "SUPPLIER", supplier_id: "64a1b2c3d4e5f67890123457" }])
        });
        Notification.updateOne.mockResolvedValue({});
    });

    it("resolves active recipients by role and supplier/site scope", async () => {
        const count = await createNotificationsForRoles({
            roles: ["SUPPLIER"],
            supplierId: "64a1b2c3d4e5f67890123457",
            eventKey: "request:test:resubmit",
            title: "Document correction",
            message: "Worker needs a replacement document.",
            href: "/mobilization/portal"
        });

        expect(User.find).toHaveBeenCalledWith({
            status: "Active",
            $or: [
                { supplier_id: "64a1b2c3d4e5f67890123457" },
                { site_id: null, supplier_id: null }
            ]
        });
        expect(Notification.updateOne).toHaveBeenCalledWith(
            { recipient_user_id: "64a1b2c3d4e5f67890123456", event_key: "request:test:resubmit" },
            expect.objectContaining({ $setOnInsert: expect.objectContaining({ href: "/mobilization/portal" }) }),
            { upsert: true }
        );
        expect(count).toBe(1);
    });

    it("rejects unsafe notification links and safely handles users with no recipient", async () => {
        User.find.mockReturnValue({
            select: jest.fn().mockReturnThis(),
            lean: jest.fn().mockResolvedValue([{ _id: "64a1b2c3d4e5f67890123456", role: "HO" }])
        });
        await createNotificationsForRoles({
            roles: ["HO"],
            eventKey: "request:test:ready",
            title: "Ready",
            message: "Ready",
            href: "//outside.example"
        });
        expect(Notification.updateOne.mock.calls[0][1].$setOnInsert.href).toBe("/user/dashboard-view");

        User.find.mockReturnValue({
            select: jest.fn().mockReturnThis(),
            lean: jest.fn().mockResolvedValue([])
        });
        expect(await createNotificationsForRoles({
            roles: ["HO"],
            eventKey: "request:empty",
            title: "Ready",
            message: "Ready"
        })).toBe(0);
    });
});
