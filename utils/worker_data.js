const OMAN_COUNTRY_CODE = "+968";

function normalizeWorkerName(value) {
    if (typeof value !== "string") return "";
    const name = value.trim().replace(/\s+/g, " ");
    if (!/^[A-Za-z]+(?: [A-Za-z]+)*$/.test(name)) return "";

    return name
        .split(" ")
        .map(word => word[0].toUpperCase() + word.slice(1).toLowerCase())
        .join(" ");
}

function normalizeOmanMobileNumber(value) {
    if (typeof value !== "string") return "";
    const localNumber = value.trim();
    if (!/^\d{8}$/.test(localNumber)) return "";
    return `${OMAN_COUNTRY_CODE}${localNumber}`;
}

module.exports = { normalizeOmanMobileNumber, normalizeWorkerName };
