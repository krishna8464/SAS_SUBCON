function normalizeCivilId(value) {
    return String(value || "").trim().replace(/[\s-]+/g, "").toUpperCase();
}

function isValidCivilId(value) {
    return /^\d{8}$/.test(normalizeCivilId(value));
}

function civilIdMatchRegex(value) {
    const normalized = normalizeCivilId(value);
    if (!normalized) return /^$/;
    const escapedCharacters = Array.from(normalized, character =>
        character.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    );
    return new RegExp(`^${escapedCharacters.join("[\\s-]*")}$`, "i");
}

module.exports = { normalizeCivilId, isValidCivilId, civilIdMatchRegex };
