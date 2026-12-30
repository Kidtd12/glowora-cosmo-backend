const { z } = require('zod');
const { sql, beginTransaction } = require('../config/database');
const { sendSuccess, sendError } = require('../utils/response');
const { notifyAdmins } = require('../utils/notificationService');
const { logActivity } = require('../utils/activityLogger');

const sellerApplicationSchema = z.object({
    businessName: z.string().trim().min(2, 'Business name must contain at least 2 characters.').max(150),
    businessDescription: z.string().trim().max(500, 'Business description cannot exceed 500 characters.').optional().nullable()
});

// POST /api/sellers/apply
const applyAsSeller = async (req, res) => {
    const validation = sellerApplicationSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid application information.',
            validation.error.issues.map((issue) => issue.message)
        );
    }

    const { businessName, businessDescription } = validation.data;
    const userID = req.user.userID;
    let tx;

    try {
        tx = await beginTransaction();

        const existingApplication = await tx.request()
            .input('UserID', sql.Int, userID)
            .query(`
                SELECT ApplicationID, Status
                FROM SellerApplications WITH (UPDLOCK, HOLDLOCK)
                WHERE UserID = @UserID
                  AND Status IN ('Pending', 'Approved')
            `);

        if (existingApplication.recordset.length > 0) {
            await tx.rollback();
            return sendError(res, 409, 'You already have a pending or approved seller application.');
        }

        const result = await tx.request()
            .input('UserID', sql.Int, userID)
            .input('BusinessName', sql.NVarChar(150), businessName)
            .input('BusinessDescription', sql.NVarChar(500), businessDescription || null)
            .query(`
                INSERT INTO SellerApplications (UserID, BusinessName, BusinessDescription)
                OUTPUT INSERTED.ApplicationID, INSERTED.BusinessName, INSERTED.BusinessDescription,
                       INSERTED.Status, INSERTED.SubmittedAt
                VALUES (@UserID, @BusinessName, @BusinessDescription)
            `);

        const application = result.recordset[0];

        await notifyAdmins(
            {
                title: 'New Seller Application',
                message: `${req.user.fullName} submitted a seller application for "${businessName}".`,
                type: 'SellerApplication'
            },
            tx.transaction
        );

        await tx.commit();

        await logActivity({
            userID,
            action: 'SELLER_APPLIED',
            entityType: 'SellerApplication',
            entityID: application.ApplicationID,
            details: `Business: ${businessName}`,
            ipAddress: req.ip
        });

        return sendSuccess(
            res,
            201,
            'Seller application submitted successfully!',
            application,
            { application }
        );
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Seller application error:', error.message);
        return sendError(res, 500, 'Unable to submit seller application.');
    }
};

// GET /api/sellers/application-status
const getMyApplicationStatus = async (req, res) => {
    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT
                    sa.ApplicationID,
                    sa.BusinessName,
                    sa.BusinessDescription,
                    sa.Status,
                    sa.SubmittedAt,
                    sa.ReviewedAt,
                    sa.RejectionReason
                FROM SellerApplications sa
                WHERE sa.UserID = @UserID
                ORDER BY sa.SubmittedAt DESC
            `);

        return sendSuccess(res, 200, 'Seller application history retrieved.', {
            latest: result.recordset[0] || null,
            applications: result.recordset
        });
    } catch (error) {
        console.error('Get application status error:', error.message);
        return sendError(res, 500, 'Unable to retrieve application status.');
    }
};

// GET /api/sellers/profile
const getSellerProfile = async (req, res) => {
    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT
                    sp.SellerID,
                    sp.UserID,
                    sp.ApplicationID,
                    sp.IsSuspended,
                    sp.SuspensionReason,
                    sp.SuspendedAt,
                    sp.CreatedAt,
                    u.FullName,
                    u.Email,
                    u.PhoneNumber,
                    sa.BusinessName,
                    sa.BusinessDescription,
                    s.StoreID,
                    s.StoreName,
                    s.StoreSlug,
                    s.IsActive AS StoreIsActive
                FROM SellerProfiles sp
                INNER JOIN Users u ON sp.UserID = u.UserID
                INNER JOIN SellerApplications sa ON sp.ApplicationID = sa.ApplicationID
                LEFT JOIN Stores s ON sp.SellerID = s.SellerID
                WHERE sp.UserID = @UserID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Seller profile not found.');
        }

        return sendSuccess(res, 200, 'Seller profile retrieved.', result.recordset[0]);
    } catch (error) {
        console.error('Get seller profile error:', error.message);
        return sendError(res, 500, 'Unable to retrieve seller profile.');
    }
};

// GET /api/sellers/dashboard
const getSellerDashboard = async (req, res) => {
    try {
        const userID = req.user.userID;

        const profileResult = await new sql.Request()
            .input('UserID', sql.Int, userID)
            .query(`
                SELECT
                    sp.SellerID,
                    sp.UserID,
                    sp.IsSuspended,
                    sp.SuspensionReason,
                    sp.CreatedAt AS SellerSince,
                    sa.BusinessName,
                    s.StoreID,
                    s.StoreName,
                    s.StoreSlug,
                    s.Description AS StoreDescription,
                    s.LogoURL,
                    s.BannerURL,
                    s.ContactEmail,
                    s.ContactPhone,
                    s.IsActive AS StoreIsActive
                FROM SellerProfiles sp
                INNER JOIN SellerApplications sa ON sp.ApplicationID = sa.ApplicationID
                LEFT JOIN Stores s ON sp.SellerID = s.SellerID
                WHERE sp.UserID = @UserID
            `);

        if (profileResult.recordset.length === 0) {
            return sendError(res, 404, 'Seller profile not found.');
        }

        const profile = profileResult.recordset[0];
        const storeID = profile.StoreID;

        let productsSummary = {
            totalProducts: 0,
            publishedProducts: 0,
            draftProducts: 0,
            inactiveProducts: 0
        };
        let inventorySummary = {
            totalUnitsInStock: 0,
            totalReservedUnits: 0,
            lowStockCount: 0,
            outOfStockCount: 0
        };
        let ordersSummary = {
            totalOrders: 0,
            pendingOrders: 0,
            processingOrders: 0,
            shippedOrders: 0,
            completedOrders: 0,
            cancelledOrders: 0,
            totalSales: 0,
            totalCommission: 0,
            netEarnings: 0
        };

        if (storeID) {
            const [prodRes, invRes, ordRes] = await Promise.all([
                new sql.Request()
                    .input('StoreID', sql.Int, storeID)
                    .query(`
                        SELECT
                            COUNT(*) AS TotalProducts,
                            SUM(CASE WHEN Status = 'Active' THEN 1 ELSE 0 END) AS PublishedProducts,
                            SUM(CASE WHEN Status = 'Draft' THEN 1 ELSE 0 END) AS DraftProducts,
                            SUM(CASE WHEN Status = 'Inactive' THEN 1 ELSE 0 END) AS InactiveProducts
                        FROM Products
                        WHERE StoreID = @StoreID
                    `),
                new sql.Request()
                    .input('StoreID', sql.Int, storeID)
                    .query(`
                        SELECT
                            ISNULL(SUM(i.QuantityInStock), 0) AS TotalUnitsInStock,
                            ISNULL(SUM(i.ReservedQuantity), 0) AS TotalReservedUnits,
                            SUM(CASE WHEN i.QuantityInStock > 0 AND i.QuantityInStock <= i.ReorderLevel THEN 1 ELSE 0 END) AS LowStockCount,
                            SUM(CASE WHEN i.QuantityInStock = 0 THEN 1 ELSE 0 END) AS OutOfStockCount
                        FROM Products p
                        LEFT JOIN Inventory i ON p.ProductID = i.ProductID
                        WHERE p.StoreID = @StoreID
                    `),
                new sql.Request()
                    .input('StoreID', sql.Int, storeID)
                    .query(`
                        SELECT
                            COUNT(*) AS TotalOrders,
                            SUM(CASE WHEN FulfillmentStatus = 'Pending' THEN 1 ELSE 0 END) AS PendingOrders,
                            SUM(CASE WHEN FulfillmentStatus = 'Processing' THEN 1 ELSE 0 END) AS ProcessingOrders,
                            SUM(CASE WHEN FulfillmentStatus = 'Shipped' THEN 1 ELSE 0 END) AS ShippedOrders,
                            SUM(CASE WHEN FulfillmentStatus = 'Delivered' THEN 1 ELSE 0 END) AS CompletedOrders,
                            SUM(CASE WHEN FulfillmentStatus = 'Cancelled' THEN 1 ELSE 0 END) AS CancelledOrders,
                            ISNULL(SUM(CASE WHEN FulfillmentStatus <> 'Cancelled' THEN Subtotal ELSE 0 END), 0) AS TotalSales,
                            ISNULL(SUM(CASE WHEN FulfillmentStatus <> 'Cancelled' THEN CommissionAmount ELSE 0 END), 0) AS TotalCommission,
                            ISNULL(SUM(CASE WHEN FulfillmentStatus <> 'Cancelled' THEN SellerAmount ELSE 0 END), 0) AS NetEarnings
                        FROM SellerOrders
                        WHERE StoreID = @StoreID
                    `)
            ]);

            const p = prodRes.recordset[0];
            productsSummary = {
                totalProducts: p.TotalProducts || 0,
                publishedProducts: p.PublishedProducts || 0,
                draftProducts: p.DraftProducts || 0,
                inactiveProducts: p.InactiveProducts || 0
            };

            const i = invRes.recordset[0];
            inventorySummary = {
                totalUnitsInStock: i.TotalUnitsInStock || 0,
                totalReservedUnits: i.TotalReservedUnits || 0,
                lowStockCount: i.LowStockCount || 0,
                outOfStockCount: i.OutOfStockCount || 0
            };

            const o = ordRes.recordset[0];
            ordersSummary = {
                totalOrders: o.TotalOrders || 0,
                pendingOrders: o.PendingOrders || 0,
                processingOrders: o.ProcessingOrders || 0,
                shippedOrders: o.ShippedOrders || 0,
                completedOrders: o.CompletedOrders || 0,
                cancelledOrders: o.CancelledOrders || 0,
                totalSales: Number(o.TotalSales || 0),
                totalCommission: Number(o.TotalCommission || 0),
                netEarnings: Number(o.NetEarnings || 0)
            };
        }

        const dashboard = {
            sellerProfile: {
                sellerID: profile.SellerID,
                businessName: profile.BusinessName,
                isSuspended: Boolean(profile.IsSuspended),
                suspensionReason: profile.SuspensionReason,
                sellerSince: profile.SellerSince
            },
            store: storeID
                ? {
                    storeID: profile.StoreID,
                    storeName: profile.StoreName,
                    storeSlug: profile.StoreSlug,
                    description: profile.StoreDescription,
                    logoURL: profile.LogoURL,
                    bannerURL: profile.BannerURL,
                    contactEmail: profile.ContactEmail,
                    contactPhone: profile.ContactPhone,
                    isActive: Boolean(profile.StoreIsActive)
                }
                : null,
            products: productsSummary,
            inventory: inventorySummary,
            orders: ordersSummary
        };

        return sendSuccess(res, 200, 'Seller dashboard loaded successfully.', dashboard);
    } catch (error) {
        console.error('Seller dashboard error:', error.message);
        return sendError(res, 500, 'Unable to load seller dashboard.');
    }
};

module.exports = {
    applyAsSeller,
    getMyApplicationStatus,
    getSellerProfile,
    getSellerDashboard
};
