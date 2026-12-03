function getWqtOutstandingCount(requests) {
    return requests.filter(request => {
        const designationTitle = request.designation_id && request.designation_id.title;
        const wqtStatus = String(request.wqt_status || "Pending").trim();
        const isOpenApplication = !["Approved", "Rejected", "Cancelled"].includes(request.status);
        return isOpenApplication && /welder/i.test(String(designationTitle || "")) && wqtStatus !== "Approved";
    }).length;
}

module.exports = { getWqtOutstandingCount };
