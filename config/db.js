const mongoose = require("mongoose");
require("dotenv").config();

const mongoUrl = process.env.MONGO_URL || process.env.Mongo_url || "mongodb://127.0.0.1:27017/sas_subcon";
const connection = mongoose.connect(mongoUrl, {
    serverSelectionTimeoutMS: process.env.NODE_ENV === "test" ? 2000 : 10000
}).catch(err => {
    if (process.env.NODE_ENV !== "test") {
        console.error("MongoDB Connection Notice:", err.message);
    }
    return null;
});

let gfsBucket;

mongoose.connection.once("open", () => {
    // 🌟 INJECTS NATIVE GRIDFS STREAMING STORAGE BUCKET CHANNELS
    gfsBucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
        bucketName: "workforce_docs" // Automatically creates workforce_docs.files and workforce_docs.chunks collections
    });
    console.log("GridFS local binary document storage bucket initialized successfully.");
});

// Function to safely access the global bucket instance across other controller files
const getGfsBucket = () => {
    if (!gfsBucket) throw new Error("Database Bucket has not been fully established yet.");
    return gfsBucket;
};

module.exports = { connection, getGfsBucket };