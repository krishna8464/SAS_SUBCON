function progress(source, tracking) {
    const requested = source.requestedQty;
    const baseline = tracking.baselineCompleted;
    const vehicles = tracking.vehicles || [];
    const trackedCompleted = vehicles.filter(vehicle => vehicle.completed && !vehicle.includedInBaseline).length;
    const included = vehicles.filter(vehicle => vehicle.completed && vehicle.includedInBaseline).length;
    const knownBaseline = Number.isInteger(baseline) && baseline >= 0;
    const knownRequested = Number.isInteger(requested) && requested > 0;
    const completed = knownBaseline ? baseline + trackedCompleted : null;
    let issue = "";
    if (included && (!knownBaseline || included > baseline)) issue = "Vehicles included in the baseline exceed the confirmed baseline quantity.";
    else if (knownRequested && completed !== null && completed > requested) issue = "Completed quantity exceeds the requested quantity. Review the baseline and vehicles.";
    const fullyCompleted = knownRequested && completed !== null && completed === requested && !issue;
    return {
        baseline: knownBaseline ? baseline : null,
        trackedCompleted,
        completed,
        pending: knownRequested && completed !== null && !issue ? requested - completed : null,
        fullyCompleted,
        isCompleted: fullyCompleted && !tracking.reopened,
        issue
    };
}

function completedExpression() {
    const baseline = "$tracking.baselineCompleted";
    const vehicles = {
        $size: {
            $filter: {
                input: { $ifNull: ["$tracking.vehicles", []] },
                as: "vehicle",
                cond: { $and: [
                    { $eq: ["$$vehicle.completed", true] },
                    { $ne: ["$$vehicle.includedInBaseline", true] }
                ] }
            }
        }
    };
    const included = {
        $size: {
            $filter: {
                input: { $ifNull: ["$tracking.vehicles", []] },
                as: "vehicle",
                cond: { $and: [
                    { $eq: ["$$vehicle.completed", true] },
                    { $eq: ["$$vehicle.includedInBaseline", true] }
                ] }
            }
        }
    };
    const numericBaseline = { $cond: [{ $isNumber: baseline }, baseline, 0] };
    return { $and: [
        { $isNumber: "$source.requestedQty" },
        { $gt: ["$source.requestedQty", 0] },
        { $isNumber: baseline },
        { $gte: [baseline, 0] },
        { $lte: [included, numericBaseline] },
        { $eq: [{ $add: [numericBaseline, vehicles] }, "$source.requestedQty"] },
        { $ne: ["$tracking.reopened", true] }
    ] };
}

module.exports = { progress, completedExpression };
