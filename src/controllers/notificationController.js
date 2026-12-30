const { sql } = require('../config/database');
const {
    sendSuccess,
    sendError,
    parsePositiveInt,
    parsePagination,
    buildPaginationMeta
} = require('../utils/response');

// GET /api/notifications
const getMyNotifications = async (req, res) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const unreadOnly = req.query.unreadOnly === 'true';

        const countReq = new sql.Request().input('UserID', sql.Int, req.user.userID);
        const dataReq = new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .input('Offset', sql.Int, offset)
            .input('Limit', sql.Int, limit);

        const where = unreadOnly ? 'WHERE UserID = @UserID AND IsRead = 0' : 'WHERE UserID = @UserID';

        const [countRes, unreadRes, dataRes] = await Promise.all([
            countReq.query(`SELECT COUNT(*) AS Total FROM Notifications ${where}`),
            new sql.Request()
                .input('UserID', sql.Int, req.user.userID)
                .query('SELECT COUNT(*) AS UnreadCount FROM Notifications WHERE UserID = @UserID AND IsRead = 0'),
            dataReq.query(`
                SELECT NotificationID, UserID, Title, Message, NotificationType, IsRead, CreatedAt
                FROM Notifications
                ${where}
                ORDER BY CreatedAt DESC, NotificationID DESC
                OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
            `)
        ]);

        return sendSuccess(res, 200, 'Notifications retrieved successfully.', {
            unreadCount: unreadRes.recordset[0].UnreadCount,
            notifications: dataRes.recordset.map((n) => ({ ...n, IsRead: Boolean(n.IsRead) })),
            pagination: buildPaginationMeta(countRes.recordset[0].Total, page, limit)
        });
    } catch (error) {
        console.error('Get notifications error:', error.message);
        return sendError(res, 500, 'Unable to retrieve notifications.');
    }
};

// PATCH /api/notifications/:notificationId/read
const markAsRead = async (req, res) => {
    const notificationID = parsePositiveInt(req.params.notificationId);
    if (!notificationID) {
        return sendError(res, 400, 'Invalid notification ID.');
    }

    try {
        const result = await new sql.Request()
            .input('NotificationID', sql.Int, notificationID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                UPDATE Notifications
                SET IsRead = 1
                OUTPUT INSERTED.NotificationID, INSERTED.IsRead
                WHERE NotificationID = @NotificationID AND UserID = @UserID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Notification not found.');
        }

        return sendSuccess(res, 200, 'Notification marked as read.', {
            notificationID,
            isRead: true
        });
    } catch (error) {
        console.error('Mark notification read error:', error.message);
        return sendError(res, 500, 'Unable to update notification.');
    }
};

// PATCH /api/notifications/read-all
const markAllAsRead = async (req, res) => {
    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                UPDATE Notifications
                SET IsRead = 1
                WHERE UserID = @UserID AND IsRead = 0;
                SELECT @@ROWCOUNT AS UpdatedCount;
            `);

        return sendSuccess(res, 200, 'All notifications marked as read.', {
            updatedCount: result.recordset[0].UpdatedCount
        });
    } catch (error) {
        console.error('Mark all notifications read error:', error.message);
        return sendError(res, 500, 'Unable to update notifications.');
    }
};

// DELETE /api/notifications/:notificationId
const deleteNotification = async (req, res) => {
    const notificationID = parsePositiveInt(req.params.notificationId);
    if (!notificationID) {
        return sendError(res, 400, 'Invalid notification ID.');
    }

    try {
        const result = await new sql.Request()
            .input('NotificationID', sql.Int, notificationID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                DELETE FROM Notifications
                OUTPUT DELETED.NotificationID
                WHERE NotificationID = @NotificationID AND UserID = @UserID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Notification not found.');
        }

        return sendSuccess(res, 200, 'Notification deleted successfully.');
    } catch (error) {
        console.error('Delete notification error:', error.message);
        return sendError(res, 500, 'Unable to delete notification.');
    }
};

module.exports = {
    getMyNotifications,
    markAsRead,
    markAllAsRead,
    deleteNotification
};
