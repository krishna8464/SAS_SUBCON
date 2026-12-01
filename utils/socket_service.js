let ioInstance = null;

/**
 * Initializes the Socket.IO server engine attached to the HTTP server instance.
 */
const initSocketIO = (server) => {
    const { Server } = require("socket.io");
    const io = new Server(server, {
        cors: {
            origin: "*",
            methods: ["GET", "POST"]
        }
    });

    io.on("connection", (socket) => {
        // Allow clients to subscribe to supplier-specific event channels
        socket.on("join-supplier", (supplierId) => {
            if (supplierId && supplierId !== "NONE" && supplierId !== "null") {
                socket.join(`supplier:${String(supplierId)}`);
            }
        });

        // Allow site officers to subscribe to site-specific channels
        socket.on("join-site", (siteId) => {
            if (siteId && siteId !== "HO" && siteId !== "null") {
                socket.join(`site:${String(siteId)}`);
            }
        });
    });

    ioInstance = io;
    return io;
};

const getSocketIO = () => ioInstance;

/**
 * Broadcasts gate clearance changes in real-time to both global listeners and the target supplier room.
 */
const broadcastGateEvent = (eventName, payload) => {
    if (!ioInstance) return;
    try {
        // Emit to all connected operations desks
        ioInstance.emit(eventName, payload);

        // Target supplier specific room
        const supplierId = payload.sub_company_id || payload.supplierId || payload.supplier_id;
        if (supplierId) {
            ioInstance.to(`supplier:${String(supplierId)}`).emit(eventName, payload);
        }
    } catch (err) {
        console.error("Socket.io broadcast exception:", err.message);
    }
};

module.exports = { initSocketIO, getSocketIO, broadcastGateEvent };
