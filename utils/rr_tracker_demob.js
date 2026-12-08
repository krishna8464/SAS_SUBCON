const mongoose = require("mongoose");
const Demob = require("../models/rr_tracker_demob");

const identifierKey = value => value.trim().replace(/\s+/g, " ").toUpperCase();
let indexesReady;

async function transaction(work) {
    if (!indexesReady) {
        indexesReady = Demob.createIndexes().catch(error => { indexesReady = undefined; throw error; });
    }
    await indexesReady;
    return mongoose.connection.transaction(work);
}

function errorResponse(res, error, action) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    if (error.name === "ValidationError" || error.name === "CastError") return res.status(400).json({ message: "Invalid demobilization or tracker data." });
    if (error.code === 11000) return res.status(409).json({ message: "This vehicle is already reserved for another RR. Release that reservation before allocating it again." });
    if (error.name === "VersionError") return res.status(409).json({ message: "This record was changed by another user. Reload and try again." });
    if (error.code === 20 || error.codeName === "IllegalOperation") return res.status(503).json({ message: "Vehicle allocation requires MongoDB transactions. Configure a replica set and try again." });
    console.error(`RR demobilization ${action} failed:`, error);
    return res.status(500).json({ message: `Unable to ${action}. Please try again.` });
}

function problem(statusCode, message) {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

module.exports = { identifierKey, transaction, errorResponse, problem };
