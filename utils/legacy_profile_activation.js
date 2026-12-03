const MobilizationRequest = require("../models/mobilization_request");
const SubcontractorEmployee = require("../models/subcontractor_employee");
const { transitionApplicationStage } = require("./application_stage");

function getValidJoiningDate(value) {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

async function updateLinkedRequest(employee, joiningDate, activatedAt, request = null) {
    if (!employee.mobilization_request_id) return;
    const linkedRequest = request || await MobilizationRequest.findById(employee.mobilization_request_id);
    if (!linkedRequest) return;

    const alreadyActive = linkedRequest.current_stage === "Active" && linkedRequest.status === "Approved";
    if (alreadyActive && linkedRequest.joining_date) return;

    linkedRequest.status = "Approved";
    linkedRequest.joining_date = joiningDate;
    transitionApplicationStage(linkedRequest, "Active", activatedAt);
    if (!Array.isArray(linkedRequest.submission_history)) linkedRequest.submission_history = [];
    linkedRequest.submission_history.push({
        action: "Profile Activated",
        by_user: "System",
        timestamp: activatedAt.toISOString(),
        notes: "Legacy profile activated because its Subcon ID and joining date are recorded. Room or bed assignment is not required."
    });
    await linkedRequest.save();
}

async function activateLegacyProfilesWithJoiningDates() {
    const pendingProfiles = await SubcontractorEmployee.find({
        employment_status: "Pending Allocation",
        subcon_id: { $exists: true, $ne: "" }
    }).select("_id subcon_id mobilization_request_id joining_date");

    let activatedCount = 0;
    for (const profile of pendingProfiles) {
        const linkedRequest = profile.mobilization_request_id
            ? await MobilizationRequest.findById(profile.mobilization_request_id).select("joining_date")
            : null;
        const joiningDate = getValidJoiningDate(linkedRequest && linkedRequest.joining_date)
            || getValidJoiningDate(profile.joining_date);
        if (!joiningDate) continue;

        const activatedAt = new Date();
        const updatedProfile = await SubcontractorEmployee.findOneAndUpdate(
            {
                _id: profile._id,
                employment_status: "Pending Allocation",
                subcon_id: { $exists: true, $ne: "" }
            },
            {
                $set: {
                    employment_status: "Active",
                    joining_date: joiningDate,
                    mobilized_at: activatedAt
                },
                $push: {
                    history: {
                        event_type: "Profile Activated",
                        from_state: "Pending Allocation",
                        to_state: "Active",
                        authorized_by: "System",
                        date: activatedAt.toISOString(),
                        notes: `Legacy profile activated with Subcon ID ${profile.subcon_id} and joining date ${joiningDate.toISOString().slice(0, 10)}. Room or bed assignment is not required.`
                    }
                }
            },
            { returnDocument: "after" }
        );
        if (!updatedProfile) continue;

        await updateLinkedRequest(updatedProfile, joiningDate, activatedAt, linkedRequest);
        activatedCount += 1;
    }

    const partialRequestUpdates = await MobilizationRequest.find({
        status: "Approved",
        current_stage: "Site Allocation",
        joining_date: { $ne: null }
    });
    for (const request of partialRequestUpdates) {
        const activatedAt = new Date();
        transitionApplicationStage(request, "Active", activatedAt);
        if (!Array.isArray(request.submission_history)) request.submission_history = [];
        request.submission_history.push({
            action: "Profile Activated",
            by_user: "System",
            timestamp: activatedAt.toISOString(),
            notes: "Application stage updated to Active because the Subcon ID and joining date are already recorded. Room or bed assignment is not required."
        });
        await request.save();
    }

    if (activatedCount || partialRequestUpdates.length) {
        console.log(`Legacy activation migration completed: ${activatedCount} employee profile(s) activated.`);
    }
    return { activatedCount, reconciledRequestCount: partialRequestUpdates.length };
}

module.exports = { activateLegacyProfilesWithJoiningDates };
