const { sql } = require('../config/database');

const logActivity = async ({ userID = null, action, entityType = null, entityID = null, details = null, ipAddress = null }) => {
    try {
        await new sql.Request()
            .input('UserID', sql.Int, userID)
            .input('Action', sql.NVarChar(100), String(action).slice(0, 100))
            .input('EntityType', sql.NVarChar(100), entityType ? String(entityType).slice(0, 100) : null)
            .input('EntityID', sql.Int, entityID || null)
            .input('Details', sql.NVarChar(1000), details ? String(details).slice(0, 1000) : null)
            .input('IPAddress', sql.NVarChar(64), ipAddress ? String(ipAddress).slice(0, 64) : null)
            .query(`
                INSERT INTO ActivityLogs (UserID, Action, EntityType, EntityID, Details, IPAddress)
                VALUES (@UserID, @Action, @EntityType, @EntityID, @Details, @IPAddress)
            `);
    } catch (error) {
        // Non-blocking: activity logging must never break business transactions
        console.error('Activity log error:', error.message);
    }
};

module.exports = { logActivity };
