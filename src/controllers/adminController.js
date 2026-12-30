const { z } = require('zod');
const { sql, beginTransaction } = require('../config/database');
const {
    sendSuccess,
    sendError,
    parsePositiveInt,
    parsePagination,
    buildPaginationMeta
} = require('../utils/response');
const { createNotification } = require('../utils/notificationService');
const { logActivity } = require('../utils/activityLogger');
const { restoreSellerOrderStock } = require('../utils/orderTransitions');

const rejectSchema = z.object({
    rejectionReason: z.string().trim().min(2, 'Please provide a rejection reason.').max(500)
});

const suspendSchema = z.object({
    reason: z.string().trim().min(2, 'Please provide a suspension reason.').max(500).optional()
});

const announcementSchema = z.object({
    title: z.string().trim().min(2).max(150),
    message: z.string().trim().min(2).max(1000),
    targetRole: z.enum(['All', 'Customer', 'Seller', 'Admin']).default('All')
});

const couponSchema = z.object({
    couponCode: z.string().trim().toUpperCase().min(3).max(50),
    discountType: z.enum(['Percentage', 'Fixed']),
    discountValue: z.coerce.number().positive(),
    maximumDiscount: z.coerce.number().positive().optional().nullable(),
    minimumOrderAmount: z.coerce.number().min(0).default(0),
    usageLimit: z.coerce.number().int().positive().optional().nullable(),
    startDate: z.string().datetime(),
    endDate: z.string().datetime(),
    isActive: z.boolean().default(true)
});

// GET /api/admin/dashboard
const getDashboardStats = async (req, res) => {
    try {
        const [usersRes, sellersRes, storesRes, productsRes, ordersRes, paymentsRes, reviewsRes] = await Promise.all([
            new sql.Request().query(`
                SELECT
                    COUNT(*) AS TotalUsers,
                    SUM(CASE WHEN IsActive = 1 THEN 1 ELSE 0 END) AS ActiveUsers
                FROM Users
            `),
            new sql.Request().query(`
                SELECT
                    (SELECT COUNT(*) FROM SellerProfiles) AS TotalSellers,
                    (SELECT COUNT(*) FROM SellerProfiles WHERE IsSuspended = 1) AS SuspendedSellers,
                    (SELECT COUNT(*) FROM SellerApplications WHERE Status = 'Pending') AS PendingApplications
            `),
            new sql.Request().query(`
                SELECT
                    COUNT(*) AS TotalStores,
                    SUM(CASE WHEN IsActive = 1 THEN 1 ELSE 0 END) AS ActiveStores
                FROM Stores
            `),
            new sql.Request().query(`
                SELECT
                    COUNT(*) AS TotalProducts,
                    SUM(CASE WHEN Status = 'Active' THEN 1 ELSE 0 END) AS ActiveProducts,
                    SUM(CASE WHEN Status = 'Draft' THEN 1 ELSE 0 END) AS DraftProducts,
                    SUM(CASE WHEN Status = 'Inactive' THEN 1 ELSE 0 END) AS InactiveProducts
                FROM Products
            `),
            new sql.Request().query(`
                SELECT
                    COUNT(*) AS TotalOrders,
                    SUM(CASE WHEN OrderStatus = 'Pending' THEN 1 ELSE 0 END) AS PendingOrders,
                    SUM(CASE WHEN OrderStatus = 'Delivered' THEN 1 ELSE 0 END) AS DeliveredOrders,
                    SUM(CASE WHEN OrderStatus = 'Cancelled' THEN 1 ELSE 0 END) AS CancelledOrders,
                    ISNULL(SUM(CASE WHEN OrderStatus <> 'Cancelled' THEN TotalAmount ELSE 0 END), 0) AS GrossRevenue
                FROM Orders
            `),
            new sql.Request().query(`
                SELECT
                    ISNULL(SUM(CASE WHEN PaymentStatus = 'Successful' THEN Amount ELSE 0 END), 0) AS CollectedPayments,
                    SUM(CASE WHEN PaymentStatus = 'Pending' THEN 1 ELSE 0 END) AS PendingPayments
                FROM Payments
            `),
            new sql.Request().query(`
                SELECT
                    COUNT(*) AS TotalReviews,
                    SUM(CASE WHEN Status = 'Pending' THEN 1 ELSE 0 END) AS PendingReviews
                FROM Reviews
            `)
        ]);

        const stats = {
            users: usersRes.recordset[0],
            sellers: sellersRes.recordset[0],
            stores: storesRes.recordset[0],
            products: productsRes.recordset[0],
            orders: {
                ...ordersRes.recordset[0],
                GrossRevenue: Number(ordersRes.recordset[0].GrossRevenue || 0)
            },
            payments: {
                CollectedPayments: Number(paymentsRes.recordset[0].CollectedPayments || 0),
                PendingPayments: paymentsRes.recordset[0].PendingPayments || 0
            },
            reviews: reviewsRes.recordset[0]
        };

        return sendSuccess(res, 200, 'Welcome to the Glowora Admin Dashboard!', stats, {
            admin: req.user,
            stats
        });
    } catch (error) {
        console.error('Admin dashboard error:', error.message);
        return sendError(res, 500, 'Unable to load dashboard statistics.');
    }
};

// GET /api/admin/seller-applications
const getSellerApplications = async (req, res) => {
    try {
        const status = req.query.status || 'Pending';
        const allowedStatuses = ['Pending', 'Approved', 'Rejected', 'All'];
        if (!allowedStatuses.includes(status)) {
            return sendError(res, 400, 'Invalid status filter. Use Pending, Approved, Rejected, or All.');
        }

        const request = new sql.Request();
        let where = '';
        if (status !== 'All') {
            request.input('Status', sql.NVarChar(20), status);
            where = 'WHERE sa.Status = @Status';
        }

        const result = await request.query(`
            SELECT
                sa.ApplicationID, sa.UserID, u.FullName, u.Email, u.PhoneNumber,
                sa.BusinessName, sa.BusinessDescription, sa.Status,
                sa.SubmittedAt, sa.ReviewedAt, sa.RejectionReason
            FROM SellerApplications sa
            INNER JOIN Users u ON sa.UserID = u.UserID
            ${where}
            ORDER BY sa.SubmittedAt DESC
        `);

        return sendSuccess(res, 200, 'Seller applications retrieved.', result.recordset, {
            count: result.recordset.length,
            applications: result.recordset
        });
    } catch (error) {
        console.error('Get seller applications error:', error.message);
        return sendError(res, 500, 'Unable to retrieve seller applications.');
    }
};

// PUT /api/admin/seller-applications/:id/approve
const approveSellerApplication = async (req, res) => {
    const applicationID = parsePositiveInt(req.params.id);
    if (!applicationID) {
        return sendError(res, 400, 'Invalid application ID.');
    }

    const adminID = req.user.userID;
    let tx;

    try {
        tx = await beginTransaction();

        const appRes = await tx.request()
            .input('ApplicationID', sql.Int, applicationID)
            .query(`
                SELECT ApplicationID, UserID, BusinessName, Status
                FROM SellerApplications WITH (UPDLOCK, ROWLOCK)
                WHERE ApplicationID = @ApplicationID
            `);

        if (appRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Seller application not found.');
        }

        const application = appRes.recordset[0];
        if (application.Status !== 'Pending') {
            await tx.rollback();
            return sendError(res, 400, 'This application has already been reviewed.');
        }

        // Look up Seller role dynamically (no hardcoded RoleID)
        const roleRes = await tx.request()
            .query("SELECT RoleID FROM Roles WHERE RoleName = 'Seller'");

        if (roleRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 500, 'Seller role not found in database.');
        }
        const sellerRoleID = roleRes.recordset[0].RoleID;

        await tx.request()
            .input('ApplicationID', sql.Int, applicationID)
            .input('UserID', sql.Int, application.UserID)
            .input('AdminID', sql.Int, adminID)
            .input('SellerRoleID', sql.Int, sellerRoleID)
            .query(`
                UPDATE SellerApplications
                SET Status = 'Approved',
                    ReviewedAt = SYSDATETIME(),
                    ReviewedBy = @AdminID
                WHERE ApplicationID = @ApplicationID;

                IF NOT EXISTS (SELECT 1 FROM SellerProfiles WHERE UserID = @UserID)
                BEGIN
                    INSERT INTO SellerProfiles (UserID, ApplicationID)
                    VALUES (@UserID, @ApplicationID);
                END;

                IF NOT EXISTS (SELECT 1 FROM UserRoles WHERE UserID = @UserID AND RoleID = @SellerRoleID)
                BEGIN
                    INSERT INTO UserRoles (UserID, RoleID)
                    VALUES (@UserID, @SellerRoleID);
                END;
            `);

        await createNotification(
            {
                userID: application.UserID,
                title: 'Seller Application Approved!',
                message: `Congratulations! Your application for "${application.BusinessName}" has been approved. You can now create your store.`,
                type: 'SellerApplication'
            },
            tx.transaction
        );

        await tx.commit();

        await logActivity({
            userID: adminID,
            action: 'SELLER_APPROVED',
            entityType: 'SellerApplication',
            entityID: applicationID,
            details: `Approved seller user #${application.UserID} (${application.BusinessName})`,
            ipAddress: req.ip
        });

        return sendSuccess(
            res,
            200,
            'Seller application approved successfully!',
            { applicationID, sellerUserID: application.UserID },
            { applicationID, sellerID: application.UserID }
        );
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Approve seller error:', error.message);
        return sendError(res, 500, 'Unable to approve seller application.');
    }
};

// PUT /api/admin/seller-applications/:id/reject
const rejectSellerApplication = async (req, res) => {
    const applicationID = parsePositiveInt(req.params.id);
    if (!applicationID) {
        return sendError(res, 400, 'Invalid application ID.');
    }

    const validation = rejectSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Please provide a valid rejection reason.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const { rejectionReason } = validation.data;
    const adminID = req.user.userID;
    let tx;

    try {
        tx = await beginTransaction();

        const appRes = await tx.request()
            .input('ApplicationID', sql.Int, applicationID)
            .query(`
                SELECT ApplicationID, UserID, BusinessName, Status
                FROM SellerApplications WITH (UPDLOCK, ROWLOCK)
                WHERE ApplicationID = @ApplicationID
            `);

        if (appRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Seller application not found.');
        }

        const app = appRes.recordset[0];
        if (app.Status !== 'Pending') {
            await tx.rollback();
            return sendError(res, 400, 'This application has already been reviewed.');
        }

        await tx.request()
            .input('ApplicationID', sql.Int, applicationID)
            .input('AdminID', sql.Int, adminID)
            .input('Reason', sql.NVarChar(500), rejectionReason)
            .query(`
                UPDATE SellerApplications
                SET Status = 'Rejected',
                    ReviewedAt = SYSDATETIME(),
                    ReviewedBy = @AdminID,
                    RejectionReason = @Reason
                WHERE ApplicationID = @ApplicationID
            `);

        await createNotification(
            {
                userID: app.UserID,
                title: 'Seller Application Update',
                message: `Your seller application for "${app.BusinessName}" was not approved. Reason: ${rejectionReason}`,
                type: 'SellerApplication'
            },
            tx.transaction
        );

        await tx.commit();

        await logActivity({
            userID: adminID,
            action: 'SELLER_REJECTED',
            entityType: 'SellerApplication',
            entityID: applicationID,
            details: `Rejected application #${applicationID}: ${rejectionReason}`,
            ipAddress: req.ip
        });

        return sendSuccess(res, 200, 'Seller application rejected successfully!', { applicationID }, { applicationID });
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Reject seller error:', error.message);
        return sendError(res, 500, 'Unable to reject seller application.');
    }
};

// GET /api/admin/sellers
const getSellers = async (req, res) => {
    try {
        const suspended = req.query.suspended;
        let where = '';
        if (suspended === 'true') where = 'WHERE sp.IsSuspended = 1';
        else if (suspended === 'false') where = 'WHERE sp.IsSuspended = 0';

        const result = await new sql.Request().query(`
            SELECT
                sp.SellerID, sp.UserID, u.FullName, u.Email, u.PhoneNumber, u.IsActive AS UserIsActive,
                sa.BusinessName, sp.IsSuspended, sp.SuspensionReason, sp.SuspendedAt, sp.CreatedAt,
                s.StoreID, s.StoreName, s.StoreSlug, s.IsActive AS StoreIsActive,
                (SELECT COUNT(*) FROM Products p WHERE p.StoreID = s.StoreID) AS ProductCount,
                ISNULL((SELECT SUM(so.Subtotal) FROM SellerOrders so WHERE so.StoreID = s.StoreID AND so.FulfillmentStatus <> 'Cancelled'), 0) AS TotalSales
            FROM SellerProfiles sp
            INNER JOIN Users u ON sp.UserID = u.UserID
            INNER JOIN SellerApplications sa ON sp.ApplicationID = sa.ApplicationID
            LEFT JOIN Stores s ON sp.SellerID = s.SellerID
            ${where}
            ORDER BY sp.CreatedAt DESC
        `);

        return sendSuccess(res, 200, 'Sellers retrieved successfully.', result.recordset.map((r) => ({
            ...r,
            IsSuspended: Boolean(r.IsSuspended),
            UserIsActive: Boolean(r.UserIsActive),
            TotalSales: Number(r.TotalSales || 0)
        })));
    } catch (error) {
        console.error('Get sellers error:', error.message);
        return sendError(res, 500, 'Unable to retrieve sellers.');
    }
};

// PATCH /api/admin/sellers/:sellerId/suspend
const suspendSeller = async (req, res) => {
    const sellerID = parsePositiveInt(req.params.sellerId);
    if (!sellerID) return sendError(res, 400, 'Invalid seller ID.');

    const validation = suspendSchema.safeParse(req.body || {});
    const reason = validation.success && validation.data.reason
        ? validation.data.reason
        : 'Suspended by administrator';

    let tx;
    try {
        tx = await beginTransaction();

        const result = await tx.request()
            .input('SellerID', sql.Int, sellerID)
            .input('Reason', sql.NVarChar(500), reason)
            .query(`
                UPDATE SellerProfiles
                SET IsSuspended = 1, SuspensionReason = @Reason, SuspendedAt = SYSDATETIME(), UpdatedAt = SYSDATETIME()
                OUTPUT INSERTED.SellerID, INSERTED.UserID
                WHERE SellerID = @SellerID
            `);

        if (result.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Seller not found.');
        }

        await createNotification(
            {
                userID: result.recordset[0].UserID,
                title: 'Seller Account Suspended',
                message: `Your seller account has been suspended. Reason: ${reason}`,
                type: 'AdminAlert'
            },
            tx.transaction
        );

        await tx.commit();

        await logActivity({
            userID: req.user.userID,
            action: 'SELLER_SUSPENDED',
            entityType: 'Seller',
            entityID: sellerID,
            details: reason,
            ipAddress: req.ip
        });

        return sendSuccess(res, 200, 'Seller suspended successfully.', { sellerID, isSuspended: true });
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Suspend seller error:', error.message);
        return sendError(res, 500, 'Unable to suspend seller.');
    }
};

// PATCH /api/admin/sellers/:sellerId/reactivate
const reactivateSeller = async (req, res) => {
    const sellerID = parsePositiveInt(req.params.sellerId);
    if (!sellerID) return sendError(res, 400, 'Invalid seller ID.');

    let tx;
    try {
        tx = await beginTransaction();

        const result = await tx.request()
            .input('SellerID', sql.Int, sellerID)
            .query(`
                UPDATE SellerProfiles
                SET IsSuspended = 0, SuspensionReason = NULL, SuspendedAt = NULL, UpdatedAt = SYSDATETIME()
                OUTPUT INSERTED.SellerID, INSERTED.UserID
                WHERE SellerID = @SellerID
            `);

        if (result.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Seller not found.');
        }

        await createNotification(
            {
                userID: result.recordset[0].UserID,
                title: 'Seller Account Reactivated',
                message: 'Your seller account has been reactivated. You can now resume managing your store and products.',
                type: 'AdminAlert'
            },
            tx.transaction
        );

        await tx.commit();

        await logActivity({
            userID: req.user.userID,
            action: 'SELLER_REACTIVATED',
            entityType: 'Seller',
            entityID: sellerID,
            ipAddress: req.ip
        });

        return sendSuccess(res, 200, 'Seller reactivated successfully.', { sellerID, isSuspended: false });
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Reactivate seller error:', error.message);
        return sendError(res, 500, 'Unable to reactivate seller.');
    }
};

// GET /api/admin/users
const getUsers = async (req, res) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

        const countReq = new sql.Request();
        const dataReq = new sql.Request()
            .input('Offset', sql.Int, offset)
            .input('Limit', sql.Int, limit);

        let where = '';
        if (search) {
            where = 'WHERE u.FullName LIKE @Search OR u.Email LIKE @Search';
            countReq.input('Search', sql.NVarChar(160), `%${search}%`);
            dataReq.input('Search', sql.NVarChar(160), `%${search}%`);
        }

        const countRes = await countReq.query(`SELECT COUNT(*) AS Total FROM Users u ${where}`);
        const dataRes = await dataReq.query(`
            SELECT
                u.UserID, u.FullName, u.Email, u.PhoneNumber, u.IsActive, u.CreatedAt, u.UpdatedAt,
                STRING_AGG(r.RoleName, ',') AS Roles
            FROM Users u
            LEFT JOIN UserRoles ur ON u.UserID = ur.UserID
            LEFT JOIN Roles r ON ur.RoleID = r.RoleID
            ${where}
            GROUP BY u.UserID, u.FullName, u.Email, u.PhoneNumber, u.IsActive, u.CreatedAt, u.UpdatedAt
            ORDER BY u.CreatedAt DESC
            OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
        `);

        return sendSuccess(res, 200, 'Users retrieved successfully.', {
            users: dataRes.recordset.map((u) => ({
                ...u,
                IsActive: Boolean(u.IsActive),
                Roles: u.Roles ? u.Roles.split(',') : []
            })),
            pagination: buildPaginationMeta(countRes.recordset[0].Total, page, limit)
        });
    } catch (error) {
        console.error('Get users error:', error.message);
        return sendError(res, 500, 'Unable to retrieve users.');
    }
};

// PATCH /api/admin/users/:userId/status
const updateUserStatus = async (req, res) => {
    const userID = parsePositiveInt(req.params.userId);
    if (!userID) return sendError(res, 400, 'Invalid user ID.');

    if (typeof req.body?.isActive !== 'boolean') {
        return sendError(res, 400, 'isActive boolean field is required.');
    }

    if (userID === req.user.userID && req.body.isActive === false) {
        return sendError(res, 400, 'You cannot deactivate your own admin account.');
    }

    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, userID)
            .input('IsActive', sql.Bit, req.body.isActive)
            .query(`
                UPDATE Users
                SET IsActive = @IsActive, UpdatedAt = SYSDATETIME()
                OUTPUT INSERTED.UserID, INSERTED.Email, INSERTED.IsActive
                WHERE UserID = @UserID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'User not found.');
        }

        await logActivity({
            userID: req.user.userID,
            action: req.body.isActive ? 'USER_ACTIVATED' : 'USER_SUSPENDED',
            entityType: 'User',
            entityID: userID,
            ipAddress: req.ip
        });

        return sendSuccess(
            res,
            200,
            req.body.isActive ? 'User activated successfully.' : 'User suspended successfully.',
            result.recordset[0]
        );
    } catch (error) {
        console.error('Update user status error:', error.message);
        return sendError(res, 500, 'Unable to update user status.');
    }
};

// GET /api/admin/stores
const getAllStores = async (req, res) => {
    try {
        const result = await new sql.Request().query(`
            SELECT
                s.StoreID, s.SellerID, s.StoreName, s.StoreSlug, s.Description,
                s.LogoURL, s.BannerURL, s.ContactEmail, s.ContactPhone,
                s.IsActive, s.CreatedAt, s.UpdatedAt,
                u.FullName AS OwnerName, u.Email AS OwnerEmail,
                sp.IsSuspended AS SellerIsSuspended,
                (SELECT COUNT(*) FROM Products p WHERE p.StoreID = s.StoreID) AS ProductCount
            FROM Stores s
            INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
            INNER JOIN Users u ON sp.UserID = u.UserID
            ORDER BY s.CreatedAt DESC
        `);

        return sendSuccess(res, 200, 'Stores retrieved successfully.', result.recordset);
    } catch (error) {
        console.error('Get all stores error:', error.message);
        return sendError(res, 500, 'Unable to retrieve stores.');
    }
};

// PATCH /api/admin/stores/:storeId/status
const updateStoreStatus = async (req, res) => {
    const storeID = parsePositiveInt(req.params.storeId);
    if (!storeID) return sendError(res, 400, 'Invalid store ID.');
    if (typeof req.body?.isActive !== 'boolean') {
        return sendError(res, 400, 'isActive boolean field is required.');
    }

    try {
        const result = await new sql.Request()
            .input('StoreID', sql.Int, storeID)
            .input('IsActive', sql.Bit, req.body.isActive)
            .query(`
                UPDATE Stores
                SET IsActive = @IsActive, UpdatedAt = SYSDATETIME()
                OUTPUT INSERTED.StoreID, INSERTED.StoreName, INSERTED.IsActive
                WHERE StoreID = @StoreID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Store not found.');
        }

        return sendSuccess(res, 200, 'Store status updated successfully.', result.recordset[0]);
    } catch (error) {
        console.error('Update store status error:', error.message);
        return sendError(res, 500, 'Unable to update store status.');
    }
};

// GET /api/admin/products
const getAllProducts = async (req, res) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const statusFilter = ['Draft', 'Active', 'Inactive'].includes(req.query.status)
            ? req.query.status
            : null;
        const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

        const countReq = new sql.Request();
        const dataReq = new sql.Request()
            .input('Offset', sql.Int, offset)
            .input('Limit', sql.Int, limit);

        const conds = [];
        if (statusFilter) {
            conds.push('p.Status = @Status');
            countReq.input('Status', sql.NVarChar(20), statusFilter);
            dataReq.input('Status', sql.NVarChar(20), statusFilter);
        }
        if (search) {
            conds.push('(p.ProductName LIKE @Search OR p.SKU LIKE @Search OR p.Brand LIKE @Search)');
            countReq.input('Search', sql.NVarChar(200), `%${search}%`);
            dataReq.input('Search', sql.NVarChar(200), `%${search}%`);
        }

        const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
        const countRes = await countReq.query(`SELECT COUNT(*) AS Total FROM Products p ${where}`);
        const dataRes = await dataReq.query(`
            SELECT
                p.ProductID, p.ProductName, p.Brand, p.SKU, p.Price, p.DiscountPrice,
                p.Status, p.IsFeatured, p.CreatedAt, p.UpdatedAt,
                c.CategoryName, s.StoreName,
                ISNULL(i.QuantityInStock, 0) AS QuantityInStock
            FROM Products p
            INNER JOIN Categories c ON p.CategoryID = c.CategoryID
            INNER JOIN Stores s ON p.StoreID = s.StoreID
            LEFT JOIN Inventory i ON p.ProductID = i.ProductID
            ${where}
            ORDER BY p.CreatedAt DESC
            OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
        `);

        return sendSuccess(res, 200, 'Products retrieved successfully.', {
            products: dataRes.recordset.map((p) => ({
                ...p,
                Price: Number(p.Price),
                DiscountPrice: p.DiscountPrice !== null ? Number(p.DiscountPrice) : null,
                IsFeatured: Boolean(p.IsFeatured)
            })),
            pagination: buildPaginationMeta(countRes.recordset[0].Total, page, limit)
        });
    } catch (error) {
        console.error('Admin get products error:', error.message);
        return sendError(res, 500, 'Unable to retrieve products.');
    }
};

// PATCH /api/admin/products/:productId (approve status or toggle featured)
const updateAdminProduct = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    if (!productID) return sendError(res, 400, 'Invalid product ID.');

    const { status, isFeatured } = req.body || {};
    if (status === undefined && isFeatured === undefined) {
        return sendError(res, 400, 'Provide status or isFeatured.');
    }
    if (status !== undefined && !['Draft', 'Active', 'Inactive'].includes(status)) {
        return sendError(res, 400, 'Invalid status.');
    }
    if (isFeatured !== undefined && typeof isFeatured !== 'boolean') {
        return sendError(res, 400, 'isFeatured must be boolean.');
    }

    try {
        const request = new sql.Request().input('ProductID', sql.Int, productID);
        const sets = ['UpdatedAt = SYSDATETIME()'];
        if (status !== undefined) {
            request.input('Status', sql.NVarChar(20), status);
            sets.push('Status = @Status');
        }
        if (isFeatured !== undefined) {
            request.input('IsFeatured', sql.Bit, isFeatured);
            sets.push('IsFeatured = @IsFeatured');
        }

        const result = await request.query(`
            UPDATE Products
            SET ${sets.join(', ')}
            OUTPUT INSERTED.ProductID, INSERTED.ProductName, INSERTED.Status, INSERTED.IsFeatured
            WHERE ProductID = @ProductID
        `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Product not found.');
        }

        await logActivity({
            userID: req.user.userID,
            action: 'ADMIN_PRODUCT_UPDATED',
            entityType: 'Product',
            entityID: productID,
            details: JSON.stringify({ status, isFeatured }),
            ipAddress: req.ip
        });

        return sendSuccess(res, 200, 'Product updated successfully.', result.recordset[0]);
    } catch (error) {
        console.error('Admin update product error:', error.message);
        return sendError(res, 500, 'Unable to update product.');
    }
};

// GET /api/admin/orders
const getAllOrders = async (req, res) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const statusFilter = ['Pending', 'Confirmed', 'Processing', 'Shipped', 'Delivered', 'Cancelled'].includes(req.query.status)
            ? req.query.status
            : null;
        const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

        const countReq = new sql.Request();
        const dataReq = new sql.Request()
            .input('Offset', sql.Int, offset)
            .input('Limit', sql.Int, limit);

        const conds = [];
        if (statusFilter) {
            conds.push('o.OrderStatus = @Status');
            countReq.input('Status', sql.NVarChar(30), statusFilter);
            dataReq.input('Status', sql.NVarChar(30), statusFilter);
        }
        if (search) {
            conds.push('(o.OrderNumber LIKE @Search OR u.Email LIKE @Search OR u.FullName LIKE @Search)');
            countReq.input('Search', sql.NVarChar(160), `%${search}%`);
            dataReq.input('Search', sql.NVarChar(160), `%${search}%`);
        }

        const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
        const countRes = await countReq.query(`
            SELECT COUNT(*) AS Total
            FROM Orders o
            INNER JOIN Users u ON o.UserID = u.UserID
            ${where}
        `);

        const dataRes = await dataReq.query(`
            SELECT
                o.OrderID, o.OrderNumber, o.UserID, u.FullName AS CustomerName, u.Email AS CustomerEmail,
                o.Subtotal, o.ShippingFee, o.DiscountAmount, o.TotalAmount,
                o.OrderStatus, o.PaymentStatus, o.CreatedAt, o.UpdatedAt,
                (SELECT COUNT(*) FROM SellerOrders so WHERE so.OrderID = o.OrderID) AS VendorCount
            FROM Orders o
            INNER JOIN Users u ON o.UserID = u.UserID
            ${where}
            ORDER BY o.CreatedAt DESC
            OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
        `);

        return sendSuccess(res, 200, 'Orders retrieved successfully.', {
            orders: dataRes.recordset.map((o) => ({
                ...o,
                Subtotal: Number(o.Subtotal),
                ShippingFee: Number(o.ShippingFee),
                DiscountAmount: Number(o.DiscountAmount),
                TotalAmount: Number(o.TotalAmount)
            })),
            pagination: buildPaginationMeta(countRes.recordset[0].Total, page, limit)
        });
    } catch (error) {
        console.error('Admin get orders error:', error.message);
        return sendError(res, 500, 'Unable to retrieve orders.');
    }
};

// POST /api/admin/orders/:orderId/cancel (Admin dispute/cancellation)
const adminCancelOrder = async (req, res) => {
    const orderID = parsePositiveInt(req.params.orderId);
    if (!orderID) return sendError(res, 400, 'Invalid order ID.');

    const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 500)
        : 'Cancelled by administrator';

    let tx;
    try {
        tx = await beginTransaction();

        const orderRes = await tx.request()
            .input('OrderID', sql.Int, orderID)
            .query(`
                SELECT OrderID, OrderNumber, OrderStatus, PaymentStatus, UserID
                FROM Orders WITH (UPDLOCK, ROWLOCK)
                WHERE OrderID = @OrderID
            `);

        if (orderRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Order not found.');
        }

        const order = orderRes.recordset[0];
        if (order.OrderStatus === 'Cancelled') {
            await tx.rollback();
            return sendError(res, 400, 'Order is already cancelled.');
        }

        const soRes = await tx.request()
            .input('OrderID', sql.Int, orderID)
            .query(`
                SELECT SellerOrderID, FulfillmentStatus
                FROM SellerOrders
                WHERE OrderID = @OrderID
            `);

        for (const so of soRes.recordset) {
            if (so.FulfillmentStatus !== 'Cancelled') {
                await tx.request()
                    .input('SellerOrderID', sql.Int, so.SellerOrderID)
                    .input('Reason', sql.NVarChar(500), reason)
                    .query(`
                        UPDATE SellerOrders
                        SET FulfillmentStatus = 'Cancelled', RejectionReason = @Reason, UpdatedAt = SYSDATETIME()
                        WHERE SellerOrderID = @SellerOrderID
                    `);

                if (so.FulfillmentStatus !== 'Delivered') {
                    await restoreSellerOrderStock(
                        so.SellerOrderID,
                        `Admin cancelled order ${order.OrderNumber}`,
                        tx.transaction
                    );
                }
            }
        }

        await tx.request()
            .input('OrderID', sql.Int, orderID)
            .input('Reason', sql.NVarChar(500), reason)
            .query(`
                UPDATE Orders
                SET OrderStatus = 'Cancelled', CancellationReason = @Reason,
                    CancelledAt = SYSDATETIME(), UpdatedAt = SYSDATETIME(),
                    PaymentStatus = CASE WHEN PaymentStatus = 'Paid' THEN 'Refunded' ELSE PaymentStatus END
                WHERE OrderID = @OrderID;

                UPDATE Payments
                SET PaymentStatus = 'Refunded', UpdatedAt = SYSDATETIME()
                WHERE OrderID = @OrderID AND PaymentStatus = 'Successful';
            `);

        await createNotification(
            {
                userID: order.UserID,
                title: 'Order Cancelled',
                message: `Your order ${order.OrderNumber} was cancelled by Glowora Support. Reason: ${reason}`,
                type: 'OrderCancelled'
            },
            tx.transaction
        );

        await tx.commit();

        await logActivity({
            userID: req.user.userID,
            action: 'ADMIN_ORDER_CANCELLED',
            entityType: 'Order',
            entityID: orderID,
            details: `${order.OrderNumber}: ${reason}`,
            ipAddress: req.ip
        });

        return sendSuccess(res, 200, 'Order cancelled successfully.');
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Admin cancel order error:', error.message);
        return sendError(res, 500, 'Unable to cancel order.');
    }
};

// GET /api/admin/payments
const getAllPayments = async (req, res) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const statusFilter = ['Pending', 'Successful', 'Failed', 'Refunded'].includes(req.query.status)
            ? req.query.status
            : null;

        const countReq = new sql.Request();
        const dataReq = new sql.Request()
            .input('Offset', sql.Int, offset)
            .input('Limit', sql.Int, limit);

        let where = '';
        if (statusFilter) {
            where = 'WHERE p.PaymentStatus = @Status';
            countReq.input('Status', sql.NVarChar(20), statusFilter);
            dataReq.input('Status', sql.NVarChar(20), statusFilter);
        }

        const countRes = await countReq.query(`SELECT COUNT(*) AS Total FROM Payments p ${where}`);
        const dataRes = await dataReq.query(`
            SELECT
                p.PaymentID, p.OrderID, o.OrderNumber, u.FullName AS CustomerName,
                p.PaymentMethod, p.TransactionReference, p.Amount, p.Currency,
                p.PaymentStatus, p.PaidAt, p.CreatedAt
            FROM Payments p
            INNER JOIN Orders o ON p.OrderID = o.OrderID
            INNER JOIN Users u ON o.UserID = u.UserID
            ${where}
            ORDER BY p.CreatedAt DESC
            OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
        `);

        return sendSuccess(res, 200, 'Payments retrieved successfully.', {
            payments: dataRes.recordset.map((p) => ({ ...p, Amount: Number(p.Amount) })),
            pagination: buildPaginationMeta(countRes.recordset[0].Total, page, limit)
        });
    } catch (error) {
        console.error('Admin get payments error:', error.message);
        return sendError(res, 500, 'Unable to retrieve payments.');
    }
};

// GET /api/admin/reviews
const getAllReviews = async (req, res) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const statusFilter = ['Pending', 'Approved', 'Rejected'].includes(req.query.status)
            ? req.query.status
            : null;

        const countReq = new sql.Request();
        const dataReq = new sql.Request()
            .input('Offset', sql.Int, offset)
            .input('Limit', sql.Int, limit);

        let where = '';
        if (statusFilter) {
            where = 'WHERE r.Status = @Status';
            countReq.input('Status', sql.NVarChar(20), statusFilter);
            dataReq.input('Status', sql.NVarChar(20), statusFilter);
        }

        const countRes = await countReq.query(`SELECT COUNT(*) AS Total FROM Reviews r ${where}`);
        const dataRes = await dataReq.query(`
            SELECT
                r.ReviewID, r.UserID, u.FullName AS ReviewerName,
                r.ProductID, p.ProductName, r.Rating, r.Comment, r.Status,
                CASE WHEN r.OrderItemID IS NOT NULL THEN 1 ELSE 0 END AS IsVerifiedPurchase,
                r.CreatedAt, r.UpdatedAt
            FROM Reviews r
            INNER JOIN Users u ON r.UserID = u.UserID
            INNER JOIN Products p ON r.ProductID = p.ProductID
            ${where}
            ORDER BY r.CreatedAt DESC
            OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
        `);

        return sendSuccess(res, 200, 'Reviews retrieved successfully.', {
            reviews: dataRes.recordset,
            pagination: buildPaginationMeta(countRes.recordset[0].Total, page, limit)
        });
    } catch (error) {
        console.error('Admin get reviews error:', error.message);
        return sendError(res, 500, 'Unable to retrieve reviews.');
    }
};

// PATCH /api/admin/reviews/:reviewId/status
const updateReviewStatus = async (req, res) => {
    const reviewID = parsePositiveInt(req.params.reviewId);
    if (!reviewID) return sendError(res, 400, 'Invalid review ID.');

    const status = req.body?.status;
    if (!['Pending', 'Approved', 'Rejected'].includes(status)) {
        return sendError(res, 400, 'Status must be Pending, Approved, or Rejected.');
    }

    try {
        const result = await new sql.Request()
            .input('ReviewID', sql.Int, reviewID)
            .input('Status', sql.NVarChar(20), status)
            .query(`
                UPDATE Reviews
                SET Status = @Status, UpdatedAt = SYSDATETIME()
                OUTPUT INSERTED.ReviewID, INSERTED.Status
                WHERE ReviewID = @ReviewID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Review not found.');
        }

        return sendSuccess(res, 200, `Review status updated to ${status}.`, result.recordset[0]);
    } catch (error) {
        console.error('Update review status error:', error.message);
        return sendError(res, 500, 'Unable to update review status.');
    }
};

// GET /api/admin/activity-logs
const getActivityLogs = async (req, res) => {
    try {
        const { page, limit, offset } = parsePagination(req.query, 30, 100);
        const countRes = await new sql.Request().query('SELECT COUNT(*) AS Total FROM ActivityLogs');
        const dataRes = await new sql.Request()
            .input('Offset', sql.Int, offset)
            .input('Limit', sql.Int, limit)
            .query(`
                SELECT al.LogID, al.UserID, u.FullName, u.Email, al.Action,
                       al.EntityType, al.EntityID, al.Details, al.IPAddress, al.CreatedAt
                FROM ActivityLogs al
                LEFT JOIN Users u ON al.UserID = u.UserID
                ORDER BY al.CreatedAt DESC, al.LogID DESC
                OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
            `);

        return sendSuccess(res, 200, 'Activity logs retrieved successfully.', {
            logs: dataRes.recordset,
            pagination: buildPaginationMeta(countRes.recordset[0].Total, page, limit)
        });
    } catch (error) {
        console.error('Get activity logs error:', error.message);
        return sendError(res, 500, 'Unable to retrieve activity logs.');
    }
};

// POST /api/admin/announcements
const sendAnnouncement = async (req, res) => {
    const validation = announcementSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid announcement payload.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const { title, message, targetRole } = validation.data;
    try {
        let query;
        const request = new sql.Request()
            .input('Title', sql.NVarChar(150), title)
            .input('Message', sql.NVarChar(1000), message);

        if (targetRole === 'All') {
            query = `
                INSERT INTO Notifications (UserID, Title, Message, NotificationType)
                SELECT UserID, @Title, @Message, 'Announcement'
                FROM Users WHERE IsActive = 1;
                SELECT @@ROWCOUNT AS SentCount;
            `;
        } else {
            request.input('RoleName', sql.NVarChar(30), targetRole);
            query = `
                INSERT INTO Notifications (UserID, Title, Message, NotificationType)
                SELECT DISTINCT ur.UserID, @Title, @Message, 'Announcement'
                FROM UserRoles ur
                INNER JOIN Roles r ON ur.RoleID = r.RoleID
                INNER JOIN Users u ON ur.UserID = u.UserID
                WHERE r.RoleName = @RoleName AND u.IsActive = 1;
                SELECT @@ROWCOUNT AS SentCount;
            `;
        }

        const result = await request.query(query);
        return sendSuccess(res, 201, 'Announcement sent successfully.', {
            sentCount: result.recordset[0].SentCount
        });
    } catch (error) {
        console.error('Send announcement error:', error.message);
        return sendError(res, 500, 'Unable to send announcement.');
    }
};

// POST /api/admin/coupons
const createCoupon = async (req, res) => {
    const validation = couponSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid coupon data.',
            validation.error.issues.map((i) => i.message)
        );
    }
    const c = validation.data;
    if (c.discountType === 'Percentage' && c.discountValue > 100) {
        return sendError(res, 400, 'Percentage discount cannot exceed 100.');
    }
    if (new Date(c.endDate) <= new Date(c.startDate)) {
        return sendError(res, 400, 'End date must be after start date.');
    }

    try {
        const result = await new sql.Request()
            .input('CouponCode', sql.NVarChar(50), c.couponCode)
            .input('DiscountType', sql.NVarChar(20), c.discountType)
            .input('DiscountValue', sql.Decimal(12, 2), c.discountValue)
            .input('MaximumDiscount', sql.Decimal(12, 2), c.maximumDiscount ?? null)
            .input('MinimumOrderAmount', sql.Decimal(12, 2), c.minimumOrderAmount)
            .input('UsageLimit', sql.Int, c.usageLimit ?? null)
            .input('StartDate', sql.DateTime2, new Date(c.startDate))
            .input('EndDate', sql.DateTime2, new Date(c.endDate))
            .input('IsActive', sql.Bit, c.isActive)
            .query(`
                INSERT INTO Coupons (
                    CouponCode, DiscountType, DiscountValue, MaximumDiscount,
                    MinimumOrderAmount, UsageLimit, StartDate, EndDate, IsActive
                )
                OUTPUT INSERTED.*
                VALUES (
                    @CouponCode, @DiscountType, @DiscountValue, @MaximumDiscount,
                    @MinimumOrderAmount, @UsageLimit, @StartDate, @EndDate, @IsActive
                )
            `);
        return sendSuccess(res, 201, 'Coupon created successfully.', result.recordset[0]);
    } catch (error) {
        if (error.number === 2601 || error.number === 2627) {
            return sendError(res, 409, 'A coupon with this code already exists.');
        }
        console.error('Create coupon error:', error.message);
        return sendError(res, 500, 'Unable to create coupon.');
    }
};

// GET /api/admin/coupons
const getCoupons = async (req, res) => {
    try {
        const result = await new sql.Request().query('SELECT * FROM Coupons ORDER BY CreatedAt DESC');
        return sendSuccess(res, 200, 'Coupons retrieved successfully.', result.recordset);
    } catch (error) {
        console.error('Get coupons error:', error.message);
        return sendError(res, 500, 'Unable to retrieve coupons.');
    }
};

// GET /api/admin/commission-rate
const getCommissionRate = async (req, res) => {
    try {
        const result = await new sql.Request().query('SELECT * FROM CommissionRates ORDER BY IsActive DESC, EffectiveFrom DESC');
        return sendSuccess(res, 200, 'Commission rates retrieved.', result.recordset);
    } catch (error) {
        console.error('Get commission rate error:', error.message);
        return sendError(res, 500, 'Unable to retrieve commission rates.');
    }
};

// PUT /api/admin/commission-rate
const updateCommissionRate = async (req, res) => {
    const pct = Number(req.body?.commissionPercentage);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
        return sendError(res, 400, 'Commission percentage must be between 0 and 100.');
    }

    let tx;
    try {
        tx = await beginTransaction();
        await tx.request().query(`
            UPDATE CommissionRates
            SET IsActive = 0, EffectiveTo = SYSDATETIME()
            WHERE IsActive = 1
        `);
        const result = await tx.request()
            .input('Percentage', sql.Decimal(5, 2), pct)
            .query(`
                INSERT INTO CommissionRates (CommissionPercentage, EffectiveFrom, IsActive)
                OUTPUT INSERTED.*
                VALUES (@Percentage, SYSDATETIME(), 1)
            `);
        await tx.commit();
        return sendSuccess(res, 200, 'Commission rate updated successfully.', result.recordset[0]);
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Update commission rate error:', error.message);
        return sendError(res, 500, 'Unable to update commission rate.');
    }
};

module.exports = {
    getDashboardStats,
    getSellerApplications,
    approveSellerApplication,
    rejectSellerApplication,
    getSellers,
    suspendSeller,
    reactivateSeller,
    getUsers,
    updateUserStatus,
    getAllStores,
    updateStoreStatus,
    getAllProducts,
    updateAdminProduct,
    getAllOrders,
    adminCancelOrder,
    getAllPayments,
    getAllReviews,
    updateReviewStatus,
    getActivityLogs,
    sendAnnouncement,
    createCoupon,
    getCoupons,
    getCommissionRate,
    updateCommissionRate
};
