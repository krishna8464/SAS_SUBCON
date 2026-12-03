const APPLICATION_STAGES = Object.freeze([
    "Site Reviews",
    "Supplier Resubmission",
    "HO Approval",
    "Site Allocation",
    "Active",
    "Closed"
]);

function transitionApplicationStage(request, stage, timestamp = new Date()) {
    if (!request || !APPLICATION_STAGES.includes(stage)) {
        throw new TypeError("A valid application and workflow stage are required.");
    }

    if (request.current_stage === stage && request.stage_started_at) return false;

    if (!Array.isArray(request.stage_history)) request.stage_history = [];
    const currentEntry = request.stage_history[request.stage_history.length - 1];
    if (currentEntry && !currentEntry.exited_at) currentEntry.exited_at = timestamp;

    request.current_stage = stage;
    request.stage_started_at = timestamp;
    request.stage_history.push({ stage, entered_at: timestamp, exited_at: null });
    return true;
}

function getApplicationStageStart(request) {
    if (request && request.stage_started_at) return new Date(request.stage_started_at);
    if (request && request.updatedAt) return new Date(request.updatedAt);
    return request && request.createdAt ? new Date(request.createdAt) : null;
}

module.exports = { APPLICATION_STAGES, transitionApplicationStage, getApplicationStageStart };
