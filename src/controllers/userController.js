const bcrypt = require('bcryptjs');
const { z } = require('zod');
const { sql, beginTransaction } = require('../config/database');
const { sendSuccess, sendError, parsePositiveInt } = require('../utils/response');
const { logActivity } = require('../utils/activityLogger');

const updateProfileSchema = z.object({
    fullName: z.string().trim().min(2).max(150).optional(),
    phoneNumber: z.string().trim().min(7).max(20).optional().nullable()
}).refine((data) => data.fullName !== undefined || data.phoneNumber !== undefined, {
    message: 'Provide at least one field to update.'
});

const changePasswordSchema = z.object({
    currentPassword: z.string().min(1, 'Current password is required.'),
    newPassword: z
        .string()
        .min(8, 'New password must be at least 8 characters long.')
        .max(128)
        .regex(/[A-Za-z]/, 'New password must contain at least one letter.')
        .regex(/\d/, 'New password must contain at least one number.')
});

const addressSchema = z.object({
    receiverName: z.string().trim().min(2).max(150),
    phoneNumber: z.string().trim().min(7).max(20),
    region: z.string().trim().min(2).max(100),
    city: z.string().trim().min(2).max(100),
    subCity: z.string().trim().max(100).optional().nullable(),
    woreda: z.string().trim().max(100).optional().nullable(),
    streetAddress: z.string().trim().min(3).max(300),
    landmark: z.string().trim().max(200).optional().nullable(),
    isDefault: z.boolean().optional()
});

// GET /api/users/profile
const getProfile = async (req, res) => {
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
        const profile = {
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

        return sendSuccess(res, 200, 'Profile retrieved successfully.', profile);
    } catch (error) {
        console.error('Get profile error:', error.message);
        return sendError(res, 500, 'Unable to retrieve profile.');
    }
};

// PUT /api/users/profile
const updateProfile = async (req, res) => {
    const validation = updateProfileSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid profile data.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const { fullName, phoneNumber } = validation.data;

    try {
        const request = new sql.Request().input('UserID', sql.Int, req.user.userID);
        const setClauses = ['UpdatedAt = SYSDATETIME()'];

        if (fullName !== undefined) {
            request.input('FullName', sql.NVarChar(150), fullName);
            setClauses.push('FullName = @FullName');
        }
        if (phoneNumber !== undefined) {
            request.input('PhoneNumber', sql.NVarChar(20), phoneNumber);
            setClauses.push('PhoneNumber = @PhoneNumber');
        }

        const result = await request.query(`
            UPDATE Users
            SET ${setClauses.join(', ')}
            OUTPUT INSERTED.UserID, INSERTED.FullName, INSERTED.Email,
                   INSERTED.PhoneNumber, INSERTED.IsActive, INSERTED.UpdatedAt
            WHERE UserID = @UserID
        `);

        const updated = result.recordset[0];
        return sendSuccess(res, 200, 'Profile updated successfully.', {
            userID: updated.UserID,
            fullName: updated.FullName,
            email: updated.Email,
            phoneNumber: updated.PhoneNumber,
            isActive: Boolean(updated.IsActive),
            roles: req.user.roles,
            updatedAt: updated.UpdatedAt
        });
    } catch (error) {
        console.error('Update profile error:', error.message);
        return sendError(res, 500, 'Unable to update profile.');
    }
};

// PUT /api/users/change-password
const changePassword = async (req, res) => {
    const validation = changePasswordSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid password data.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const { currentPassword, newPassword } = validation.data;

    if (currentPassword === newPassword) {
        return sendError(res, 400, 'New password must be different from the current password.');
    }

    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query('SELECT PasswordHash FROM Users WHERE UserID = @UserID');

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'User not found.');
        }

        const matches = await bcrypt.compare(currentPassword, result.recordset[0].PasswordHash);
        if (!matches) {
            return sendError(res, 401, 'Current password is incorrect.');
        }

        const newHash = await bcrypt.hash(newPassword, 12);
        await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .input('PasswordHash', sql.NVarChar(255), newHash)
            .query(`
                UPDATE Users
                SET PasswordHash = @PasswordHash, UpdatedAt = SYSDATETIME()
                WHERE UserID = @UserID
            `);

        await logActivity({
            userID: req.user.userID,
            action: 'PASSWORD_CHANGED',
            entityType: 'User',
            entityID: req.user.userID,
            ipAddress: req.ip
        });

        return sendSuccess(res, 200, 'Password changed successfully.');
    } catch (error) {
        console.error('Change password error:', error.message);
        return sendError(res, 500, 'Unable to change password.');
    }
};

// DELETE /api/users/account (soft deactivation)
const deactivateAccount = async (req, res) => {
    const password = req.body?.password;
    if (!password || typeof password !== 'string') {
        return sendError(res, 400, 'Please confirm your password to deactivate your account.');
    }

    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query('SELECT PasswordHash FROM Users WHERE UserID = @UserID');

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'User not found.');
        }

        const matches = await bcrypt.compare(password, result.recordset[0].PasswordHash);
        if (!matches) {
            return sendError(res, 401, 'Incorrect password.');
        }

        await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                UPDATE Users
                SET IsActive = 0, UpdatedAt = SYSDATETIME()
                WHERE UserID = @UserID
            `);

        await logActivity({
            userID: req.user.userID,
            action: 'ACCOUNT_DEACTIVATED',
            entityType: 'User',
            entityID: req.user.userID,
            ipAddress: req.ip
        });

        return sendSuccess(res, 200, 'Your account has been deactivated.');
    } catch (error) {
        console.error('Deactivate account error:', error.message);
        return sendError(res, 500, 'Unable to deactivate account.');
    }
};

// GET /api/users/addresses
const getAddresses = async (req, res) => {
    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT AddressID, UserID, ReceiverName, PhoneNumber, Region, City,
                       SubCity, Woreda, StreetAddress, Landmark, IsDefault, CreatedAt
                FROM Addresses
                WHERE UserID = @UserID
                ORDER BY IsDefault DESC, CreatedAt DESC
            `);

        return sendSuccess(res, 200, 'Addresses retrieved successfully.', result.recordset);
    } catch (error) {
        console.error('Get addresses error:', error.message);
        return sendError(res, 500, 'Unable to retrieve addresses.');
    }
};

// POST /api/users/addresses
const createAddress = async (req, res) => {
    const validation = addressSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid address information.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const data = validation.data;
    let tx;

    try {
        tx = await beginTransaction();

        const countRes = await tx.request()
            .input('UserID', sql.Int, req.user.userID)
            .query('SELECT COUNT(*) AS Total FROM Addresses WHERE UserID = @UserID');

        const makeDefault = data.isDefault === true || countRes.recordset[0].Total === 0;

        if (makeDefault) {
            await tx.request()
                .input('UserID', sql.Int, req.user.userID)
                .query('UPDATE Addresses SET IsDefault = 0 WHERE UserID = @UserID');
        }

        const result = await tx.request()
            .input('UserID', sql.Int, req.user.userID)
            .input('ReceiverName', sql.NVarChar(150), data.receiverName)
            .input('PhoneNumber', sql.NVarChar(20), data.phoneNumber)
            .input('Region', sql.NVarChar(100), data.region)
            .input('City', sql.NVarChar(100), data.city)
            .input('SubCity', sql.NVarChar(100), data.subCity || null)
            .input('Woreda', sql.NVarChar(100), data.woreda || null)
            .input('StreetAddress', sql.NVarChar(300), data.streetAddress)
            .input('Landmark', sql.NVarChar(200), data.landmark || null)
            .input('IsDefault', sql.Bit, makeDefault)
            .query(`
                INSERT INTO Addresses (
                    UserID, ReceiverName, PhoneNumber, Region, City,
                    SubCity, Woreda, StreetAddress, Landmark, IsDefault
                )
                OUTPUT INSERTED.*
                VALUES (
                    @UserID, @ReceiverName, @PhoneNumber, @Region, @City,
                    @SubCity, @Woreda, @StreetAddress, @Landmark, @IsDefault
                )
            `);

        await tx.commit();
        return sendSuccess(res, 201, 'Address added successfully.', result.recordset[0]);
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Create address error:', error.message);
        return sendError(res, 500, 'Unable to add address.');
    }
};

// PUT /api/users/addresses/:addressId
const updateAddress = async (req, res) => {
    const addressID = parsePositiveInt(req.params.addressId);
    if (!addressID) {
        return sendError(res, 400, 'Invalid address ID.');
    }

    const validation = addressSchema.partial().safeParse(req.body);
    if (!validation.success || Object.keys(validation.data).length === 0) {
        return sendError(
            res,
            400,
            'Invalid address update data.',
            validation.error ? validation.error.issues.map((i) => i.message) : undefined
        );
    }

    const data = validation.data;
    let tx;

    try {
        tx = await beginTransaction();

        const existing = await tx.request()
            .input('AddressID', sql.Int, addressID)
            .input('UserID', sql.Int, req.user.userID)
            .query('SELECT AddressID FROM Addresses WHERE AddressID = @AddressID AND UserID = @UserID');

        if (existing.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Address not found.');
        }

        if (data.isDefault === true) {
            await tx.request()
                .input('UserID', sql.Int, req.user.userID)
                .query('UPDATE Addresses SET IsDefault = 0 WHERE UserID = @UserID');
        }

        const fieldMap = {
            receiverName: ['ReceiverName', sql.NVarChar(150)],
            phoneNumber: ['PhoneNumber', sql.NVarChar(20)],
            region: ['Region', sql.NVarChar(100)],
            city: ['City', sql.NVarChar(100)],
            subCity: ['SubCity', sql.NVarChar(100)],
            woreda: ['Woreda', sql.NVarChar(100)],
            streetAddress: ['StreetAddress', sql.NVarChar(300)],
            landmark: ['Landmark', sql.NVarChar(200)],
            isDefault: ['IsDefault', sql.Bit]
        };

        const updateReq = tx.request()
            .input('AddressID', sql.Int, addressID)
            .input('UserID', sql.Int, req.user.userID);
        const sets = [];

        for (const [key, [col, type]] of Object.entries(fieldMap)) {
            if (data[key] !== undefined) {
                updateReq.input(col, type, data[key]);
                sets.push(`${col} = @${col}`);
            }
        }

        const result = await updateReq.query(`
            UPDATE Addresses
            SET ${sets.join(', ')}
            OUTPUT INSERTED.*
            WHERE AddressID = @AddressID AND UserID = @UserID
        `);

        await tx.commit();
        return sendSuccess(res, 200, 'Address updated successfully.', result.recordset[0]);
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Update address error:', error.message);
        return sendError(res, 500, 'Unable to update address.');
    }
};

// DELETE /api/users/addresses/:addressId
const deleteAddress = async (req, res) => {
    const addressID = parsePositiveInt(req.params.addressId);
    if (!addressID) {
        return sendError(res, 400, 'Invalid address ID.');
    }

    try {
        const orderRef = await new sql.Request()
            .input('AddressID', sql.Int, addressID)
            .query('SELECT TOP 1 OrderID FROM Orders WHERE AddressID = @AddressID');

        if (orderRef.recordset.length > 0) {
            return sendError(res, 409, 'This address is linked to existing orders and cannot be deleted.');
        }

        const result = await new sql.Request()
            .input('AddressID', sql.Int, addressID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                DELETE FROM Addresses
                OUTPUT DELETED.AddressID, DELETED.IsDefault
                WHERE AddressID = @AddressID AND UserID = @UserID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Address not found.');
        }

        if (result.recordset[0].IsDefault) {
            await new sql.Request()
                .input('UserID', sql.Int, req.user.userID)
                .query(`
                    UPDATE Addresses
                    SET IsDefault = 1
                    WHERE AddressID = (
                        SELECT TOP 1 AddressID FROM Addresses
                        WHERE UserID = @UserID
                        ORDER BY CreatedAt DESC
                    )
                `);
        }

        return sendSuccess(res, 200, 'Address deleted successfully.');
    } catch (error) {
        console.error('Delete address error:', error.message);
        return sendError(res, 500, 'Unable to delete address.');
    }
};

module.exports = {
    getProfile,
    updateProfile,
    changePassword,
    deactivateAccount,
    getAddresses,
    createAddress,
    updateAddress,
    deleteAddress
};
