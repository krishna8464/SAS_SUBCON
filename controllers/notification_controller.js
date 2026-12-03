const mongoose = require("mongoose");
const Notification = require("../models/notification");

function getRecipientId(req) {
    const userId = req.user && (req.user.id || req.user.userid);
    return mongoose.Types.ObjectId.isValid(String(userId || "")) ? userId : null;
}

const getNotifications = async (req, res) => {
    try {
        const recipientId = getRecipientId(req);
        if (!recipientId) return res.status(401).json({ message: "A valid user session is required." });

        const [notifications, unreadCount] = await Promise.all([
            Notification.find({ recipient_user_id: recipientId })
                .sort({ createdAt: -1 })
                .limit(50)
                .lean(),
            Notification.countDocuments({ recipient_user_id: recipientId, read_at: null })
        ]);
        return res.status(200).json({ notifications, unreadCount });
    } catch (error) {
        console.error("Notification inbox load failed:", error.name || "UnknownError");
        return res.status(500).json({ message: "Unable to load notifications." });
    }
};

const markNotificationRead = async (req, res) => {
    try {
        const recipientId = getRecipientId(req);
        if (!recipientId) return res.status(401).json({ message: "A valid user session is required." });
        if (!mongoose.Types.ObjectId.isValid(String(req.params.id || ""))) {
            return res.status(400).json({ message: "Choose a valid notification." });
        }

        const notification = await Notification.findOneAndUpdate(
            { _id: req.params.id, recipient_user_id: recipientId, read_at: null },
            { $set: { read_at: new Date() } },
            { returnDocument: "after" }
        );
        if (!notification) {
            const exists = await Notification.exists({ _id: req.params.id, recipient_user_id: recipientId });
            if (!exists) return res.status(404).json({ message: "Notification not found." });
        }
        return res.status(200).json({ message: "Notification marked as read." });
    } catch (error) {
        console.error("Notification read update failed:", error.name || "UnknownError");
        return res.status(500).json({ message: "Unable to update notification." });
    }
};

const markAllNotificationsRead = async (req, res) => {
    try {
        const recipientId = getRecipientId(req);
        if (!recipientId) return res.status(401).json({ message: "A valid user session is required." });
        const result = await Notification.updateMany(
            { recipient_user_id: recipientId, read_at: null },
            { $set: { read_at: new Date() } }
        );
        return res.status(200).json({ message: "Notifications marked as read.", updatedCount: result.modifiedCount || 0 });
    } catch (error) {
        console.error("Notification bulk read update failed:", error.name || "UnknownError");
        return res.status(500).json({ message: "Unable to update notifications." });
    }
};

module.exports = { getNotifications, markNotificationRead, markAllNotificationsRead };
