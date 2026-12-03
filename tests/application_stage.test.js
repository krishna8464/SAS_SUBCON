const { transitionApplicationStage, getApplicationStageStart } = require("../utils/application_stage");

describe("application workflow stages", () => {
    it("records stage entry and exit timestamps without resetting an unchanged stage", () => {
        const request = {
            current_stage: "Site Reviews",
            stage_started_at: new Date("2026-01-01T00:00:00.000Z"),
            stage_history: [{
                stage: "Site Reviews",
                entered_at: new Date("2026-01-01T00:00:00.000Z"),
                exited_at: null
            }]
        };
        const transitionAt = new Date("2026-01-02T00:00:00.000Z");

        expect(transitionApplicationStage(request, "Site Reviews", transitionAt)).toBe(false);
        expect(transitionApplicationStage(request, "HO Approval", transitionAt)).toBe(true);
        expect(request.stage_history).toHaveLength(2);
        expect(request.stage_history[0].exited_at).toBe(transitionAt);
        expect(request.stage_started_at).toBe(transitionAt);
    });

    it("uses the current stage timestamp before legacy update or submission dates", () => {
        const request = {
            stage_started_at: "2026-01-02T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            createdAt: "2025-12-31T00:00:00.000Z"
        };

        expect(getApplicationStageStart(request).toISOString()).toBe("2026-01-02T00:00:00.000Z");
    });
});
