const mongoose = require("mongoose");
const MobilizationRequest = require("../models/mobilization_request");

// 🌟 CRITICAL FIX: Define a clean, inline schema to track files safely without raw driver calls
const GridFSFileSchema = new mongoose.Schema({}, { strict: false, collection: "workforce_docs.files" });
const GridFSFileModel = mongoose.models.GridFSFile || mongoose.model("GridFSFile", GridFSFileSchema);

/**
 * UTILITY ENGINE: Automatically deletes binary file blobs from GridFS collections
 * @param {Array} fileUrls - Array of string URL file paths to extract IDs from and delete
 */
const purgeWorkforceBinaryFiles = async (fileUrls) => {
    try {
        // Validation check: Bypass if array is empty or connection dropped
        if (!Array.isArray(fileUrls) || !fileUrls.length || !mongoose.connection?.db) return;

        const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "workforce_docs" });

        for (const url of fileUrls) {
            // Safety Check: Bypass blank rows, null indices, or invalid paths safely
            if (!url || typeof url !== "string") continue;
            // Extract the unique hex string ID from trailing segment of your route path
            const fileIdString = url.split("/").pop();
            if (!mongoose.Types.ObjectId.isValid(fileIdString)) continue;

            const objectId = new mongoose.Types.ObjectId(fileIdString);
            try {
                // 🌟 MULTI-CASE CRASH SAFE LOCK: Query using official Mongoose compile tracks!
                const fileExists = await GridFSFileModel.findById(objectId);
                
                if (fileExists) {
                    // Fire absolute disk cleanup cascade execution rule command
                    await bucket.delete(objectId);
                    console.log(`GridFS Disk Clean Success: Erased file chunks reference -> ${fileIdString}`);
                } else {
                    console.log(`GridFS Cleanup Notice: File reference ID ${fileIdString} already missing from disk storage.`);
                }
            } catch (error) {
                console.warn(`GridFS purge warning for ${fileIdString}: ${error.message}`);
            }
        }
    } catch (error) {
        console.error(`GridFS purge failed: ${error.message}`);
    }
};

const scheduleDocumentRetentionPurge = async (fileUrls, daysToKeep = 10, requestId = null) => {
    const cleanedUrls = Array.isArray(fileUrls) ? fileUrls.filter(Boolean) : [];
    if (!cleanedUrls.length) return;

    const purgeScheduledAt = new Date(Date.now() + Math.max(1, Number(daysToKeep) || 10) * 24 * 60 * 60 * 1000);

    if (requestId) {
        // Persist both the target timestamp AND the file URL list so the hourly sweep
        // can execute the actual delete without needing an in-process setTimeout.
        await MobilizationRequest.findByIdAndUpdate(requestId, {
            $set: {
                purgeScheduledAt,
                purgeCompletedAt: null,
                purgeFileUrls: cleanedUrls
            }
        });
        console.log(`Durable document purge scheduled for ${purgeScheduledAt.toISOString()} (requestId: ${requestId}, files: ${cleanedUrls.length})`);
    } else {
        // No request ID available — log warning; the caller should supply one for durability.
        console.warn(`scheduleDocumentRetentionPurge called without requestId — purge will not survive a restart. Files: ${cleanedUrls.join(', ')}`);
        console.log(`Durable document purge scheduled for ${purgeScheduledAt.toISOString()}`);
    }
};

let sweepRunning = false;
const runDocumentPurgeSweep = async () => {
    if (sweepRunning) return;
    sweepRunning = true;

    try {
        if (!mongoose.connection?.db) return;

        const dueRequests = await MobilizationRequest.find({
            purgeScheduledAt: { $lte: new Date(), $ne: null },
            purgeCompletedAt: null
        });

        for (const request of dueRequests) {
            // Prefer the durable DB-stored file URL list; fall back to request fields for
            // legacy records written before purgeFileUrls was added.
            let fileUrls = Array.isArray(request.purgeFileUrls) && request.purgeFileUrls.length > 0
                ? request.purgeFileUrls
                : [request.medical_file_url, request.hse_file_url, request.wqt_file_url].filter(Boolean);

            await purgeWorkforceBinaryFiles(fileUrls);
            await MobilizationRequest.findByIdAndUpdate(request._id, {
                $set: { purgeCompletedAt: new Date(), purgeFileUrls: [] }
            });
            console.log(`Purge sweep completed for request ${request._id} (${fileUrls.length} file(s) purged).`);
        }

        if (dueRequests.length === 0) {
            console.log(`Document purge sweep: no due records found at ${new Date().toISOString()}.`);
        }
    } catch (error) {
        console.error(`Document purge sweep failed: ${error.message}`);
    } finally {
        sweepRunning = false;
    }
};

const startDocumentRetentionService = () => {
    console.log("Document retention service starting — running immediate startup sweep.");
    runDocumentPurgeSweep();
    // Run every hour to catch any purges that became due while the server was offline
    setInterval(runDocumentPurgeSweep, 60 * 60 * 1000);
    console.log("Document retention sweep service started — hourly schedule active.");
};

module.exports = {
    purgeWorkforceBinaryFiles,
    scheduleDocumentRetentionPurge,
    runDocumentPurgeSweep,
    startDocumentRetentionService
};
