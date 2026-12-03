const { getSlaThresholdHours } = require("../utils/sla_service");

describe("SLA threshold configuration", () => {
    const originalValue = process.env.SLA_ESCALATION_HOURS;

    afterEach(() => {
        if (originalValue === undefined) delete process.env.SLA_ESCALATION_HOURS;
        else process.env.SLA_ESCALATION_HOURS = originalValue;
    });

    it("defaults to 24 hours and accepts an explicit whole-hour threshold", () => {
        delete process.env.SLA_ESCALATION_HOURS;
        expect(getSlaThresholdHours()).toBe(24);

        process.env.SLA_ESCALATION_HOURS = "36";
        expect(getSlaThresholdHours()).toBe(36);
    });

    it("rejects invalid escalation thresholds instead of silently choosing a value", () => {
        process.env.SLA_ESCALATION_HOURS = "0";
        expect(() => getSlaThresholdHours()).toThrow("SLA_ESCALATION_HOURS");
        process.env.SLA_ESCALATION_HOURS = "1.5";
        expect(() => getSlaThresholdHours()).toThrow("SLA_ESCALATION_HOURS");
    });
});
