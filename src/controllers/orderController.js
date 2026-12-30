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
const {
    canTransitionSellerOrder,
    syncParentOrderStatus,
    restoreSellerOrderStock
} = require('../utils/orderTransitions');

const sellerStatusSchema = z.object({
    status: z.enum(['Processing', 'Shipped', 'Delivered', 'Cancelled']),
    trackingNumber: z.string().trim().max(100).optional().nullable(),
    rejectionReason: z.string().trim().max(500).optional().nullable()
});

// ==========================================
// CUSTOMER ORDER ENDPOINTS
// ==========================================

// GET /api/orders (Customer's order history)
const getMyOrders = async (req, res) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const statusFilter = ['Pending', 'Confirmed', 'Processing', 'Shipped', 'Delivered', 'Cancelled'].includes(req.query.status)
            ? req.query.status
            : null;

        const countReq = new sql.Request().input('UserID', sql.Int, req.user.userID);
        const dataReq = new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .input('Offset', sql.Int, offset)
            .input('Limit', sql.Int, limit);

        let where = 'WHERE o.UserID = @UserID';
        if (statusFilter) {
            where += ' AND o.OrderStatus = @Status';
            countReq.input('Status', sql.NVarChar(30), statusFilter);
            dataReq.input('Status', sql.NVarChar(30), statusFilter);
        }

        const countRes = await countReq.query(`SELECT COUNT(*) AS Total FROM Orders o ${where}`);
        const dataRes = await dataReq.query(`
            SELECT
                o.OrderID, o.OrderNumber, o.Subtotal, o.ShippingFee, o.DiscountAmount,
                o.TotalAmount, o.OrderStatus, o.PaymentStatus, o.CreatedAt, o.UpdatedAt,
                (SELECT COUNT(*) FROM SellerOrders so WHERE so.OrderID = o.OrderID) AS VendorCount,
                (SELECT COUNT(*) FROM OrderItems oi INNER JOIN SellerOrders so ON oi.SellerOrderID = so.SellerOrderID WHERE so.OrderID = o.OrderID) AS ItemCount,
                (SELECT TOP 1 p.PaymentMethod FROM Payments p WHERE p.OrderID = o.OrderID ORDER BY p.CreatedAt DESC) AS PaymentMethod
            FROM Orders o
            ${where}
            ORDER BY o.CreatedAt DESC
            OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
        `);

        return sendSuccess(res, 200, 'Orders retrieved successfully.', {
            orders: dataRes.recordset.map((r) => ({
                ...r,
                Subtotal: Number(r.Subtotal),
                ShippingFee: Number(r.ShippingFee),
                DiscountAmount: Number(r.DiscountAmount),
                TotalAmount: Number(r.TotalAmount)
            })),
            pagination: buildPaginationMeta(countRes.recordset[0].Total, page, limit)
        });
    } catch (error) {
        console.error('Get my orders error:', error.message);
        return sendError(res, 500, 'Unable to retrieve your orders.');
    }
};

// GET /api/orders/:orderId (Customer's single order detail)
const getMyOrderById = async (req, res) => {
    const orderID = parsePositiveInt(req.params.orderId);
    if (!orderID) {
        return sendError(res, 400, 'Invalid order ID.');
    }

    try {
        const orderRes = await new sql.Request()
            .input('OrderID', sql.Int, orderID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT o.*
                FROM Orders o
                WHERE o.OrderID = @OrderID AND o.UserID = @UserID
            `);

        if (orderRes.recordset.length === 0) {
            return sendError(res, 404, 'Order not found.');
        }

        const order = orderRes.recordset[0];
        let shippingAddress = null;
        if (order.ShippingSnapshot) {
            try {
                shippingAddress = JSON.parse(order.ShippingSnapshot);
            } catch (_) {
                shippingAddress = null;
            }
        }

        const [soRes, itemsRes, payRes] = await Promise.all([
            new sql.Request()
                .input('OrderID', sql.Int, orderID)
                .query(`
                    SELECT so.SellerOrderID, so.StoreID, s.StoreName, s.StoreSlug,
                           so.Subtotal, so.FulfillmentStatus, so.TrackingNumber,
                           so.RejectionReason, so.CreatedAt, so.UpdatedAt
                    FROM SellerOrders so
                    INNER JOIN Stores s ON so.StoreID = s.StoreID
                    WHERE so.OrderID = @OrderID
                    ORDER BY so.SellerOrderID ASC
                `),
            new sql.Request()
                .input('OrderID', sql.Int, orderID)
                .query(`
                    SELECT oi.OrderItemID, oi.SellerOrderID, oi.ProductID,
                           oi.ProductName, oi.UnitPrice, oi.Quantity, oi.LineTotal,
                           (SELECT TOP 1 pi.ImageURL FROM ProductImages pi WHERE pi.ProductID = oi.ProductID ORDER BY pi.IsPrimary DESC, pi.DisplayOrder ASC) AS PrimaryImageURL
                    FROM OrderItems oi
                    INNER JOIN SellerOrders so ON oi.SellerOrderID = so.SellerOrderID
                    WHERE so.OrderID = @OrderID
                `),
            new sql.Request()
                .input('OrderID', sql.Int, orderID)
                .query(`
                    SELECT PaymentID, PaymentMethod, TransactionReference, Amount,
                           Currency, PaymentStatus, PaidAt, CreatedAt
                    FROM Payments
                    WHERE OrderID = @OrderID
                    ORDER BY CreatedAt DESC
                `)
        ]);

        const itemsBySO = new Map();
        for (const item of itemsRes.recordset) {
            if (!itemsBySO.has(item.SellerOrderID)) itemsBySO.set(item.SellerOrderID, []);
            itemsBySO.get(item.SellerOrderID).push({
                ...item,
                UnitPrice: Number(item.UnitPrice),
                LineTotal: Number(item.LineTotal)
            });
        }

        const sellerOrders = soRes.recordset.map((so) => ({
            ...so,
            Subtotal: Number(so.Subtotal),
            items: itemsBySO.get(so.SellerOrderID) || []
        }));

        const { ShippingSnapshot, ...orderRest } = order;
        return sendSuccess(res, 200, 'Order details retrieved successfully.', {
            order: {
                ...orderRest,
                Subtotal: Number(orderRest.Subtotal),
                ShippingFee: Number(orderRest.ShippingFee),
                DiscountAmount: Number(orderRest.DiscountAmount),
                TotalAmount: Number(orderRest.TotalAmount),
                shippingAddress
            },
            sellerOrders,
            payments: payRes.recordset.map((p) => ({ ...p, Amount: Number(p.Amount) }))
        });
    } catch (error) {
        console.error('Get order details error:', error.message);
        return sendError(res, 500, 'Unable to retrieve order details.');
    }
};

// POST /api/orders/:orderId/cancel (Customer cancels eligible order)
const cancelMyOrder = async (req, res) => {
    const orderID = parsePositiveInt(req.params.orderId);
    if (!orderID) {
        return sendError(res, 400, 'Invalid order ID.');
    }

    const reason = typeof req.body?.reason === 'string'
        ? req.body.reason.trim().slice(0, 500)
        : 'Cancelled by customer';

    let tx;
    try {
        tx = await beginTransaction();

        const orderRes = await tx.request()
            .input('OrderID', sql.Int, orderID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT OrderID, OrderNumber, OrderStatus, PaymentStatus
                FROM Orders WITH (UPDLOCK, ROWLOCK)
                WHERE OrderID = @OrderID AND UserID = @UserID
            `);

        if (orderRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Order not found.');
        }

        const order = orderRes.recordset[0];
        if (!['Pending', 'Confirmed'].includes(order.OrderStatus)) {
            await tx.rollback();
            return sendError(
                res,
                400,
                `Orders with status "${order.OrderStatus}" cannot be cancelled.`
            );
        }

        const soRes = await tx.request()
            .input('OrderID', sql.Int, orderID)
            .query(`
                SELECT so.SellerOrderID, so.FulfillmentStatus, sp.UserID AS SellerUserID
                FROM SellerOrders so
                INNER JOIN Stores s ON so.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                WHERE so.OrderID = @OrderID
            `);

        const nonCancellable = soRes.recordset.some((so) =>
            ['Shipped', 'Delivered'].includes(so.FulfillmentStatus)
        );
        if (nonCancellable) {
            await tx.rollback();
            return sendError(res, 400, 'One or more vendor shipments have already shipped and cannot be cancelled.');
        }

        for (const so of soRes.recordset) {
            if (so.FulfillmentStatus !== 'Cancelled') {
                await tx.request()
                    .input('SellerOrderID', sql.Int, so.SellerOrderID)
                    .input('Reason', sql.NVarChar(500), reason)
                    .query(`
                        UPDATE SellerOrders
                        SET FulfillmentStatus = 'Cancelled',
                            RejectionReason = @Reason,
                            UpdatedAt = SYSDATETIME()
                        WHERE SellerOrderID = @SellerOrderID
                    `);

                await restoreSellerOrderStock(
                    so.SellerOrderID,
                    `Cancelled order ${order.OrderNumber}`,
                    tx.transaction
                );

                await createNotification(
                    {
                        userID: so.SellerUserID,
                        title: 'Order Cancelled by Customer',
                        message: `Order ${order.OrderNumber} was cancelled by the customer. Stock has been restored.`,
                        type: 'OrderCancelled'
                    },
                    tx.transaction
                );
            }
        }

        await tx.request()
            .input('OrderID', sql.Int, orderID)
            .input('Reason', sql.NVarChar(500), reason)
            .query(`
                UPDATE Orders
                SET OrderStatus = 'Cancelled',
                    CancellationReason = @Reason,
                    CancelledAt = SYSDATETIME(),
                    UpdatedAt = SYSDATETIME()
                WHERE OrderID = @OrderID
            `);

        if (order.PaymentStatus === 'Paid') {
            await tx.request()
                .input('OrderID', sql.Int, orderID)
                .query(`
                    UPDATE Orders SET PaymentStatus = 'Refunded' WHERE OrderID = @OrderID;
                    UPDATE Payments SET PaymentStatus = 'Refunded', UpdatedAt = SYSDATETIME()
                    WHERE OrderID = @OrderID AND PaymentStatus = 'Successful';
                `);
        }

        await tx.commit();

        await logActivity({
            userID: req.user.userID,
            action: 'ORDER_CANCELLED',
            entityType: 'Order',
            entityID: orderID,
            details: `Order ${order.OrderNumber} cancelled by customer: ${reason}`,
            ipAddress: req.ip
        });

        return sendSuccess(res, 200, 'Order cancelled successfully and stock restored.');
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Cancel order error:', error.message);
        return sendError(res, 500, 'Unable to cancel order.');
    }
};

// ==========================================
// SELLER ORDER ENDPOINTS
// ==========================================

// GET /api/sellers/orders
const getSellerOrders = async (req, res) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const statusFilter = ['Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled'].includes(req.query.status)
            ? req.query.status
            : null;

        const countReq = new sql.Request().input('UserID', sql.Int, req.user.userID);
        const dataReq = new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .input('Offset', sql.Int, offset)
            .input('Limit', sql.Int, limit);

        let where = 'WHERE sp.UserID = @UserID';
        if (statusFilter) {
            where += ' AND so.FulfillmentStatus = @Status';
            countReq.input('Status', sql.NVarChar(30), statusFilter);
            dataReq.input('Status', sql.NVarChar(30), statusFilter);
        }

        const countRes = await countReq.query(`
            SELECT COUNT(*) AS Total
            FROM SellerOrders so
            INNER JOIN Stores s ON so.StoreID = s.StoreID
            INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
            ${where}
        `);

        const dataRes = await dataReq.query(`
            SELECT
                so.SellerOrderID, so.OrderID, o.OrderNumber, so.StoreID, s.StoreName,
                so.Subtotal, so.CommissionRate, so.CommissionAmount, so.SellerAmount,
                so.FulfillmentStatus, so.TrackingNumber, so.RejectionReason,
                o.PaymentStatus, o.OrderStatus AS ParentOrderStatus,
                u.FullName AS CustomerName,
                so.CreatedAt, so.UpdatedAt,
                (SELECT COUNT(*) FROM OrderItems oi WHERE oi.SellerOrderID = so.SellerOrderID) AS ItemCount
            FROM SellerOrders so
            INNER JOIN Orders o ON so.OrderID = o.OrderID
            INNER JOIN Users u ON o.UserID = u.UserID
            INNER JOIN Stores s ON so.StoreID = s.StoreID
            INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
            ${where}
            ORDER BY so.CreatedAt DESC
            OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
        `);

        return sendSuccess(res, 200, 'Seller orders retrieved successfully.', {
            orders: dataRes.recordset.map((r) => ({
                ...r,
                Subtotal: Number(r.Subtotal),
                CommissionRate: Number(r.CommissionRate),
                CommissionAmount: Number(r.CommissionAmount),
                SellerAmount: Number(r.SellerAmount)
            })),
            pagination: buildPaginationMeta(countRes.recordset[0].Total, page, limit)
        });
    } catch (error) {
        console.error('Get seller orders error:', error.message);
        return sendError(res, 500, 'Unable to retrieve seller orders.');
    }
};

// GET /api/sellers/orders/:sellerOrderId
const getSellerOrderById = async (req, res) => {
    const sellerOrderID = parsePositiveInt(req.params.sellerOrderId);
    if (!sellerOrderID) {
        return sendError(res, 400, 'Invalid seller order ID.');
    }

    try {
        const orderRes = await new sql.Request()
            .input('SellerOrderID', sql.Int, sellerOrderID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT
                    so.SellerOrderID, so.OrderID, o.OrderNumber, so.StoreID, s.StoreName,
                    so.Subtotal, so.CommissionRate, so.CommissionAmount, so.SellerAmount,
                    so.FulfillmentStatus, so.TrackingNumber, so.RejectionReason,
                    o.PaymentStatus, o.OrderStatus AS ParentOrderStatus, o.ShippingSnapshot, o.Notes,
                    u.FullName AS CustomerName, u.PhoneNumber AS CustomerPhone,
                    so.CreatedAt, so.UpdatedAt
                FROM SellerOrders so
                INNER JOIN Orders o ON so.OrderID = o.OrderID
                INNER JOIN Users u ON o.UserID = u.UserID
                INNER JOIN Stores s ON so.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                WHERE so.SellerOrderID = @SellerOrderID AND sp.UserID = @UserID
            `);

        if (orderRes.recordset.length === 0) {
            return sendError(res, 404, 'Seller order not found or access denied.');
        }

        const so = orderRes.recordset[0];
        let shippingAddress = null;
        if (so.ShippingSnapshot) {
            try {
                shippingAddress = JSON.parse(so.ShippingSnapshot);
            } catch (_) {
                shippingAddress = null;
            }
        }

        const itemsRes = await new sql.Request()
            .input('SellerOrderID', sql.Int, sellerOrderID)
            .query(`
                SELECT oi.OrderItemID, oi.ProductID, oi.ProductName, oi.UnitPrice, oi.Quantity, oi.LineTotal,
                       (SELECT TOP 1 pi.ImageURL FROM ProductImages pi WHERE pi.ProductID = oi.ProductID ORDER BY pi.IsPrimary DESC, pi.DisplayOrder ASC) AS PrimaryImageURL
                FROM OrderItems oi
                WHERE oi.SellerOrderID = @SellerOrderID
            `);

        const { ShippingSnapshot, ...soRest } = so;
        return sendSuccess(res, 200, 'Seller order details retrieved.', {
            ...soRest,
            Subtotal: Number(soRest.Subtotal),
            CommissionRate: Number(soRest.CommissionRate),
            CommissionAmount: Number(soRest.CommissionAmount),
            SellerAmount: Number(soRest.SellerAmount),
            shippingAddress,
            items: itemsRes.recordset.map((i) => ({
                ...i,
                UnitPrice: Number(i.UnitPrice),
                LineTotal: Number(i.LineTotal)
            }))
        });
    } catch (error) {
        console.error('Get seller order by id error:', error.message);
        return sendError(res, 500, 'Unable to retrieve seller order.');
    }
};

// PATCH /api/sellers/orders/:sellerOrderId/status
const updateSellerOrderStatus = async (req, res) => {
    const sellerOrderID = parsePositiveInt(req.params.sellerOrderId);
    if (!sellerOrderID) {
        return sendError(res, 400, 'Invalid seller order ID.');
    }

    const validation = sellerStatusSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid status update.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const { status: nextStatus, trackingNumber, rejectionReason } = validation.data;
    let tx;

    try {
        tx = await beginTransaction();

        const soRes = await tx.request()
            .input('SellerOrderID', sql.Int, sellerOrderID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT
                    so.SellerOrderID, so.OrderID, so.FulfillmentStatus,
                    o.OrderNumber, o.UserID AS CustomerUserID, s.StoreName
                FROM SellerOrders so WITH (UPDLOCK, ROWLOCK)
                INNER JOIN Orders o ON so.OrderID = o.OrderID
                INNER JOIN Stores s ON so.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                WHERE so.SellerOrderID = @SellerOrderID AND sp.UserID = @UserID
            `);

        if (soRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Seller order not found or access denied.');
        }

        const so = soRes.recordset[0];
        if (!canTransitionSellerOrder(so.FulfillmentStatus, nextStatus)) {
            await tx.rollback();
            return sendError(
                res,
                400,
                `Invalid status transition from "${so.FulfillmentStatus}" to "${nextStatus}".`
            );
        }

        if (nextStatus === 'Cancelled' && (!rejectionReason || !rejectionReason.trim())) {
            await tx.rollback();
            return sendError(res, 400, 'Please provide a reason when cancelling/rejecting an order.');
        }

        await tx.request()
            .input('SellerOrderID', sql.Int, sellerOrderID)
            .input('FulfillmentStatus', sql.NVarChar(30), nextStatus)
            .input('TrackingNumber', sql.NVarChar(100), trackingNumber || null)
            .input('RejectionReason', sql.NVarChar(500), nextStatus === 'Cancelled' ? rejectionReason : null)
            .query(`
                UPDATE SellerOrders
                SET FulfillmentStatus = @FulfillmentStatus,
                    TrackingNumber = COALESCE(@TrackingNumber, TrackingNumber),
                    RejectionReason = COALESCE(@RejectionReason, RejectionReason),
                    UpdatedAt = SYSDATETIME()
                WHERE SellerOrderID = @SellerOrderID
            `);

        if (nextStatus === 'Cancelled') {
            await restoreSellerOrderStock(
                sellerOrderID,
                `Seller cancelled order ${so.OrderNumber}`,
                tx.transaction
            );
        }

        const parentStatus = await syncParentOrderStatus(so.OrderID, tx.transaction);

        // If all items delivered on COD, mark COD payment as successful? Better left explicit or admin/seller COD confirmation endpoint.
        await createNotification(
            {
                userID: so.CustomerUserID,
                title: `Order Update: ${nextStatus}`,
                message: `Your items from ${so.StoreName} (order ${so.OrderNumber}) are now ${nextStatus}.${trackingNumber ? ` Tracking: ${trackingNumber}` : ''}`,
                type: nextStatus === 'Cancelled' ? 'OrderCancelled' : 'OrderStatus'
            },
            tx.transaction
        );

        await tx.commit();

        await logActivity({
            userID: req.user.userID,
            action: 'SELLER_ORDER_STATUS_UPDATED',
            entityType: 'SellerOrder',
            entityID: sellerOrderID,
            details: `${so.OrderNumber}: ${so.FulfillmentStatus} -> ${nextStatus}`,
            ipAddress: req.ip
        });

        return sendSuccess(res, 200, `Order status updated to ${nextStatus}.`, {
            sellerOrderID,
            fulfillmentStatus: nextStatus,
            parentOrderStatus: parentStatus,
            trackingNumber: trackingNumber || null
        });
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Update seller order status error:', error.message);
        return sendError(res, 500, 'Unable to update order status.');
    }
};

module.exports = {
    getMyOrders,
    getMyOrderById,
    cancelMyOrder,
    getSellerOrders,
    getSellerOrderById,
    updateSellerOrderStatus
};
