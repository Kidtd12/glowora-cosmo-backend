const { sql, beginTransaction } = require('../config/database');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { sendSuccess, sendError } = require('../utils/response');
const { logActivity } = require('../utils/activityLogger');

const registerSchema = z.object({
    fullName: z.string().trim().min(2, 'Full name must be at least 2 characters.').max(150),
    email: z.string().trim().toLowerCase().email('Please provide a valid email address.').max(150),
    phoneNumber: z.string().trim().min(7).max(20).optional().nullable(),
    password: z
        .string()
        .min(8, 'Password must be at least 8 characters long.')
        .max(128)
        .regex(/[A-Za-z]/, 'Password must contain at least one letter.')
        .regex(/\d/, 'Password must contain at least one number.')
});

const loginSchema = z.object({
    email: z.string().trim().toLowerCase().email('Please provide a valid email address.'),
    password: z.string().min(1, 'Password is required.')
});

const signToken = (user, roles) => {
    return jwt.sign(
        {
            userID: user.UserID,
            email: user.Email,
            roles
        },
        process.env.JWT_SECRET,
        { expiresIn: process.env.JWT_EXPIRES_IN || '1d' }
    );
};

// POST /api/auth/register
const register = async (req, res) => {
    const validation = registerSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid registration data.',
            validation.error.issues.map((issue) => issue.message)
        );
    }

    const { fullName, email, phoneNumber, password } = validation.data;
    let tx;

    try {
        tx = await beginTransaction();

        const existingUser = await tx.request()
            .input('Email', sql.NVarChar(150), email)
            .query('SELECT UserID FROM Users WHERE LOWER(Email) = @Email');

        if (existingUser.recordset.length > 0) {
            await tx.rollback();
            return sendError(res, 409, 'An account with this email already exists.');
        }

        const customerRole = await tx.request()
            .query("SELECT RoleID FROM Roles WHERE RoleName = 'Customer'");

        if (customerRole.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 500, 'Customer role was not found.');
        }

        const passwordHash = await bcrypt.hash(password, 12);

        const userResult = await tx.request()
            .input('FullName', sql.NVarChar(150), fullName)
            .input('Email', sql.NVarChar(150), email)
            .input('PhoneNumber', sql.NVarChar(20), phoneNumber || null)
            .input('PasswordHash', sql.NVarChar(255), passwordHash)
            .query(`
                INSERT INTO Users (FullName, Email, PhoneNumber, PasswordHash, IsActive)
                OUTPUT INSERTED.UserID, INSERTED.CreatedAt
                VALUES (@FullName, @Email, @PhoneNumber, @PasswordHash, 1)
            `);

        const userID = userResult.recordset[0].UserID;
        const roleID = customerRole.recordset[0].RoleID;

        await tx.request()
            .input('UserID', sql.Int, userID)
            .input('RoleID', sql.Int, roleID)
            .query('INSERT INTO UserRoles (UserID, RoleID) VALUES (@UserID, @RoleID)');

        await tx.commit();

        await logActivity({
            userID,
            action: 'USER_REGISTERED',
            entityType: 'User',
            entityID: userID,
            details: `Registered customer account (${email})`,
            ipAddress: req.ip
        });

        const userPayload = {
            userID,
            fullName,
            email,
            phoneNumber: phoneNumber || null,
            role: 'Customer',
            roles: ['Customer']
        };

        return sendSuccess(
            res,
            201,
            'Your Glowora account has been created successfully!',
            userPayload,
            { user: userPayload }
        );
    } catch (error) {
        if (tx) await tx.rollback();
        if (error.number === 2601 || error.number === 2627) {
            return sendError(res, 409, 'An account with this email already exists.');
        }
        console.error('Registration error:', error.message);
        return sendError(res, 500, 'Registration failed.');
    }
};

// POST /api/auth/login
const login = async (req, res) => {
    const validation = loginSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(res, 400, 'Please provide a valid email and password.');
    }

    const { email, password } = validation.data;

    try {
        const result = await new sql.Request()
            .input('Email', sql.NVarChar(150), email)
            .query(`
                SELECT
                    u.UserID,
                    u.FullName,
                    u.Email,
                    u.PhoneNumber,
                    u.PasswordHash,
                    u.IsActive,
                    r.RoleName
                FROM Users u
                INNER JOIN UserRoles ur ON u.UserID = ur.UserID
                INNER JOIN Roles r ON ur.RoleID = r.RoleID
                WHERE LOWER(u.Email) = @Email
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 401, 'Invalid email or password.');
        }

        const user = result.recordset[0];

        if (!user.IsActive) {
            return sendError(res, 403, 'Your account is inactive.');
        }

        const passwordMatches = await bcrypt.compare(password, user.PasswordHash);
        if (!passwordMatches) {
            return sendError(res, 401, 'Invalid email or password.');
        }

        const roles = result.recordset.map((row) => row.RoleName);
        const token = signToken(user, roles);

        const userPayload = {
            userID: user.UserID,
            fullName: user.FullName,
            email: user.Email,
            phoneNumber: user.PhoneNumber,
            roles
        };

        await logActivity({
            userID: user.UserID,
            action: 'USER_LOGIN',
            entityType: 'User',
            entityID: user.UserID,
            ipAddress: req.ip
        });

        return sendSuccess(
            res,
            200,
            'Login successful!',
            { token, user: userPayload },
            { token, user: userPayload }
        );
    } catch (error) {
        console.error('Login error:', error.message);
        return sendError(res, 500, 'Something went wrong during login.');
    }
};

// GET /api/auth/me
const getMe = async (req, res) => {
    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT
                    u.UserID,
                    u.FullName,
                    u.Email,
                    u.PhoneNumber,
                    u.IsActive,
                    u.CreatedAt,
                    u.UpdatedAt,
                    sp.SellerID,
                    sp.IsSuspended AS IsSellerSuspended
                FROM Users u
                LEFT JOIN SellerProfiles sp ON u.UserID = sp.UserID
                WHERE u.UserID = @UserID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'User not found.');
        }

        const u = result.recordset[0];
        const userPayload = {
            userID: u.UserID,
            fullName: u.FullName,
            email: u.Email,
            phoneNumber: u.PhoneNumber,
            isActive: Boolean(u.IsActive),
            roles: req.user.roles,
            sellerID: u.SellerID || null,
            isSellerSuspended: Boolean(u.IsSellerSuspended),
            createdAt: u.CreatedAt,
            updatedAt: u.UpdatedAt
        };

        return sendSuccess(
            res,
            200,
            'Authenticated successfully!',
            userPayload,
            { user: userPayload }
        );
    } catch (error) {
        console.error('Get me error:', error.message);
        return sendError(res, 500, 'Unable to load user profile.');
    }
};

module.exports = { register, login, getMe };
