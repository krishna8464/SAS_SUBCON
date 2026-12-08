const express = require("express");
const { connection } = require("./config/db");
const { Userroute } = require("./routes/user_route");
const { Siteroute } = require("./routes/sites_route");
const { Supplierroute } = require("./routes/suppliers_route");
const { Designationroute } = require("./routes/designation_route");
const { Mobilizationroute } = require("./routes/mobilization_route");
const { AdminReviewRoute } = require("./routes/admin_review_route");
const { RrTrackerRoute } = require("./routes/rr_tracker_route");
const { startDocumentRetentionService } = require("./utils/document_purger");
const { startSlaEscalationService } = require("./utils/sla_service");
const { activateLegacyProfilesWithJoiningDates } = require("./utils/legacy_profile_activation");
const mongoose = require("mongoose");

require("dotenv").config();
const cors = require("cors");
const cookieParser = require("cookie-parser");
const compression = require("compression");
const path = require("path");
const { logger } = require("./middleware/logger");
const { errorHandler } = require("./middleware/errorhandler");

const http = require("http");
const { initSocketIO } = require("./utils/socket_service");

const app = express();
if (process.env.NODE_ENV === "production") {
    app.set("trust proxy", 1);
}
app.disable("x-powered-by");
app.use(compression({
    level: 6,
    threshold: 1024,
    filter: (req, res) => {
        if (req.headers["x-no-compression"]) return false;
        return compression.filter(req, res);
    }
}));
const PORT = Number(process.env.PORT) || 9002;
const server = http.createServer(app);
const io = initSocketIO(server);
app.set("io", io);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.get("/manifest.json", (req, res, next) => {
    res.type("application/manifest+json");
    res.sendFile(path.join(__dirname, "public", "manifest.json"), (error) => {
        if (error) next(error);
    });
});
app.get("/sw.js", (req, res, next) => {
    res.setHeader("Service-Worker-Allowed", "/");
    res.setHeader("Cache-Control", "no-cache");
    res.type("application/javascript");
    res.sendFile(path.join(__dirname, "public", "sw.js"), (error) => {
        if (error) next(error);
    });
});
app.use(express.static(path.join(__dirname, "public"), {
    maxAge: process.env.NODE_ENV === "production" ? "1h" : 0,
    etag: true,
    immutable: false
}));
app.get("/favicon.ico", (req, res) => {
    res.setHeader("Content-Type", "image/svg+xml");
    res.sendFile(path.join(__dirname, "public", "images", "sas-subcon-favicon.svg"));
});
app.use(cors({ origin: "*" }));

// Health check endpoint
app.get("/health", async (req, res) => {
    try {
        const dbState = mongoose.connection.readyState; // 0=disconnected, 1=connected, 2=connecting, 3=disconnecting
        const isDbConnected = dbState === 1;
        
        // Check GridFS bucket accessibility
        let gridFsOk = false;
        if (isDbConnected && mongoose.connection.db) {
            try {
                const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "workforce_docs" });
                // Quick check - list files with limit 1
                const cursor = bucket.find().limit(1);
                await cursor.hasNext();
                gridFsOk = true;
            } catch (e) {
                gridFsOk = false;
            }
        }

        if (isDbConnected && gridFsOk) {
            return res.status(200).json({ 
                status: "healthy", 
                timestamp: new Date().toISOString(),
                mongodb: "connected",
                gridfs: "accessible"
            });
        } else {
            return res.status(503).json({ 
                status: "degraded", 
                timestamp: new Date().toISOString(),
                mongodb: isDbConnected ? "connected" : "disconnected",
                gridfs: gridFsOk ? "accessible" : "unavailable"
            });
        }
    } catch (error) {
        return res.status(503).json({ 
            status: "unhealthy", 
            timestamp: new Date().toISOString(),
            error: error.message 
        });
    }
});

// Base Route Root
app.get("/", async(req, res) => {
    try {
        return res.redirect("/user/login-page");
    } catch (error) {
        return res.redirect("/user/login-page");
    }
});

// Mounted Application Gateways API Modules
app.use("/user", Userroute);
app.use("/site", Siteroute);
app.use("/supplier", Supplierroute);
app.use("/designation", Designationroute);
app.use("/mobilization", Mobilizationroute);
app.use("/admin-review", AdminReviewRoute);
app.use("/rr-tracker", RrTrackerRoute);

// Handle invalid routes
app.use(logger, (req, res) => {
    res.status(404).send({ error: 'Not found' });
});

// 🌟 FIXED: MOUNTED ERROR HANDLER HERE AT THE ABSOLUTE BOTTOM TO WORK CORRECTLY
app.use(errorHandler);

if (process.env.NODE_ENV !== "test") {
    server.listen(PORT, async () => {
        try {
            await connection;
            console.log("server is connect to DB");
            console.log(`server is connected to ${PORT}`);
            
            activateLegacyProfilesWithJoiningDates().catch(error => {
                console.error("Legacy employee activation migration failed:", error.message);
            });
            // Start durable document retention service (survives restarts via purgeScheduledAt)
            startDocumentRetentionService();
            console.log("Document retention sweep service started (runs hourly).");
            startSlaEscalationService();
        } catch (error) {
            console.log(error);
            console.log("Not able to connect to DB");
        }
    });
}

module.exports = { app, server };
