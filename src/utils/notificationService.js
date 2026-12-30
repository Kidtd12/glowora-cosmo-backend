const { sql } = require('../config/database');

const createNotification = async ({ userID, title, message, type = 'General' }, transaction = null) => {
    if (!userID || !title || !message) return null;
    try {
        const req = transaction ? new sql.Request(transaction) : new sql.Request();
        const result = await req
            .input('UserID', sql.Int, userID)
            .input('Title', sql.NVarChar(150), String(title).slice(0, 150))
            .input('Message', sql.NVarChar(1000), String(message).slice(0, 1000))
            .input('NotificationType', sql.NVarChar(50), String(type).slice(0, 50))
            .query(`
                INSERT INTO Notifications (UserID, Title, Message, NotificationType)
                OUTPUT INSERTED.NotificationID, INSERTED.UserID, INSERTED.Title, INSERTED.Message,
                       INSERTED.NotificationType, INSERTED.IsRead, INSERTED.CreatedAt
                VALUES (@UserID, @Title, @Message, @NotificationType)
            `);
        return result.recordset[0];
    } catch (error) {
        console.error('Create notification error:', error.message);
        return null;
    }
};

const notifyAdmins = async ({ title, message, type = 'AdminAlert' }, transaction = null) => {
    try {
        const req = transaction ? new sql.Request(transaction) : new sql.Request();
        await req
            .input('Title', sql.NVarChar(150), String(title).slice(0, 150))
            .input('Message', sql.NVarChar(1000), String(message).slice(0, 1000))
            .input('NotificationType', sql.NVarChar(50), String(type).slice(0, 50))
            .query(`
                INSERT INTO Notifications (UserID, Title, Message, NotificationType)
                SELECT ur.UserID, @Title, @Message, @NotificationType
                FROM UserRoles ur
                INNER JOIN Roles r ON ur.RoleID = r.RoleID
                INNER JOIN Users u ON ur.UserID = u.UserID
                WHERE r.RoleName = 'Admin' AND u.IsActive = 1
            `);
    } catch (error) {
        console.error('Notify admins error:', error.message);
    }
};

module.exports = { createNotification, notifyAdmins };
