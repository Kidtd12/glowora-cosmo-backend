const jwt = require('jsonwebtoken');
const { sql } = require('../config/database');
const { sendError } = require('../utils/response');

const loadUserWithRoles = async (userID) => {
    const result = await new sql.Request()
        .input('UserID', sql.Int, userID)
        .query(`
            SELECT
                u.UserID,
                u.FullName,
                u.Email,
                u.PhoneNumber,
                u.IsActive,
                r.RoleName
            FROM Users u
            LEFT JOIN UserRoles ur ON u.UserID = ur.UserID
            LEFT JOIN Roles r ON ur.RoleID = r.RoleID
            WHERE u.UserID = @UserID
        `);

    if (result.recordset.length === 0) {
        return null;
    }

    const first = result.recordset[0];
    const roles = result.recordset
        .map((row) => row.RoleName)
        .filter(Boolean);

    return {
        userID: first.UserID,
        fullName: first.FullName,
        email: first.Email,
        phoneNumber: first.PhoneNumber,
        isActive: Boolean(first.IsActive),
        roles
    };
};

// Verify JWT token and check active user & fresh roles from SQL Server
const protect = async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return sendError(res, 401, 'Access denied. Please log in first.');
        }

        const token = authHeader.split(' ')[1];
        if (!token) {
            return sendError(res, 401, 'Access denied. Token missing.');
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (!decoded || !Number.isInteger(decoded.userID)) {
            return sendError(res, 401, 'Invalid token payload.');
        }

        const user = await loadUserWithRoles(decoded.userID);
        if (!user) {
            return sendError(res, 401, 'Account not found. Please log in again.');
        }

        if (!user.isActive) {
            return sendError(res, 403, 'Your account has been deactivated.');
        }

        req.user = user;
        return next();
    } catch (error) {
        if (error.name === 'TokenExpiredError' || error.name === 'JsonWebTokenError') {
            return sendError(res, 401, 'Invalid or expired token. Please log in again.');
        }
        console.error('Auth middleware error:', error.message);
        return sendError(res, 500, 'Authentication verification failed.');
    }
};

// Attach user if a valid Bearer token is provided; otherwise continue anonymously
const optionalAuth = async (req, res, next) => {
    try {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            return next();
        }
        const token = authHeader.split(' ')[1];
        if (!token) return next();

        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (decoded && Number.isInteger(decoded.userID)) {
            const user = await loadUserWithRoles(decoded.userID);
            if (user && user.isActive) {
                req.user = user;
            }
        }
    } catch (_) {
        // Ignore invalid optional tokens
    }
    return next();
};

// Check whether the logged-in user has at least one allowed role
const authorize = (...allowedRoles) => {
    return (req, res, next) => {
        if (!req.user || !Array.isArray(req.user.roles)) {
            return sendError(res, 401, 'Authentication required.');
        }

        const hasPermission = allowedRoles.some((role) =>
            req.user.roles.includes(role)
        );

        if (!hasPermission) {
            return sendError(res, 403, 'You do not have permission to access this resource.');
        }

        return next();
    };
};

// Verify that an approved seller is not suspended
const ensureSellerNotSuspended = async (req, res, next) => {
    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT SellerID, IsSuspended, SuspensionReason
                FROM SellerProfiles
                WHERE UserID = @UserID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 403, 'You must be an approved seller to perform this action.');
        }

        const seller = result.recordset[0];
        if (seller.IsSuspended) {
            return sendError(
                res,
                403,
                'Your seller account is currently suspended. Please contact Glowora support.'
            );
        }

        req.sellerID = seller.SellerID;
        return next();
    } catch (error) {
        console.error('Seller status check error:', error.message);
        return sendError(res, 500, 'Unable to verify seller status.');
    }
};

module.exports = { protect, optionalAuth, authorize, ensureSellerNotSuspended };
