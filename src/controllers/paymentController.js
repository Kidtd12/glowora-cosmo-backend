const { z } = require('zod');
const { sql, beginTransaction } = require('../config/database');
const { sendSuccess, sendError, parsePositiveInt } = require('../utils/response');
const { createNotification } = require('../utils/notificationService');
const { logActivity } = require('../utils/activityLogger');
const {
    getProviderStatus,
    initiatePayment,
    generateTransactionReference,
    verifyHmacSignature
} = require('../services/paymentService');

const initiateSchema = z.object({
    orderID: z.coerce.number().int().positive(),
    paymentMethod: z.enum(['CashOnDelivery', 'Chapa', 'Telebirr']),
    idempotencyKey: z.string().trim().min(8).max(100).optional().nullable()
});

// GET /api/payments/methods
const getPaymentMethods = async (req, res) => {
    return sendSuccess(res, 200, 'Payment methods retrieved.', getProviderStatus());
};

// POST /api/payments/initiate
const initiateOrderPayment = async (req, res) => {
    const validation = initiateSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid payment request.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const { orderID, paymentMethod, idempotencyKey } = validation.data;

    try {
        const orderRes = await new sql.Request()
            .input('OrderID', sql.Int, orderID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT OrderID, OrderNumber, TotalAmount, OrderStatus, PaymentStatus
                FROM Orders
                WHERE OrderID = @OrderID AND UserID = @UserID
            `);

        if (orderRes.recordset.length === 0) {
            return sendError(res, 404, 'Order not found.');
        }

        const order = orderRes.recordset[0];
        if (order.OrderStatus === 'Cancelled') {
            return sendError(res, 400, 'Cannot pay for a cancelled order.');
        }
        if (order.PaymentStatus === 'Paid') {
            return sendError(res, 409, 'This order has already been paid.');
        }

        if (idempotencyKey) {
            const dup = await new sql.Request()
                .input('Key', sql.NVarChar(100), idempotencyKey)
                .query('SELECT PaymentID, TransactionReference, PaymentStatus FROM Payments WHERE IdempotencyKey = @Key');
            if (dup.recordset.length > 0) {
                return sendSuccess(res, 200, 'Existing payment record returned (idempotent).', dup.recordset[0]);
            }
        }

        const txRef = generateTransactionReference(paymentMethod === 'CashOnDelivery' ? 'COD' : paymentMethod === 'Chapa' ? 'CHP' : 'TLB');
        const gateway = await initiatePayment({
            paymentMethod,
            orderNumber: order.OrderNumber,
            amount: Number(order.TotalAmount),
            currency: 'ETB',
            customer: req.user,
            reference: txRef
        });

        const payRes = await new sql.Request()
            .input('OrderID', sql.Int, order.OrderID)
            .input('PaymentMethod', sql.NVarChar(40), paymentMethod)
            .input('TransactionReference', sql.NVarChar(150), gateway.transactionReference)
            .input('Amount', sql.Decimal(12, 2), Number(order.TotalAmount))
            .input('IdempotencyKey', sql.NVarChar(100), idempotencyKey || null)
            .input('GatewayResponse', sql.NVarChar(sql.MAX), JSON.stringify(gateway.raw || {}))
            .query(`
                INSERT INTO Payments (
                    OrderID, PaymentMethod, TransactionReference, Amount, PaymentStatus, Currency, IdempotencyKey, GatewayResponse
                )
                OUTPUT INSERTED.PaymentID, INSERTED.OrderID, INSERTED.PaymentMethod,
                       INSERTED.TransactionReference, INSERTED.Amount, INSERTED.Currency,
                       INSERTED.PaymentStatus, INSERTED.CreatedAt
                VALUES (
                    @OrderID, @PaymentMethod, @TransactionReference, @Amount, 'Pending', 'ETB', @IdempotencyKey, @GatewayResponse
                )
            `);

        return sendSuccess(res, 201, gateway.message, {
            payment: payRes.recordset[0],
            checkoutUrl: gateway.checkoutUrl
        });
    } catch (error) {
        if (error.isOperational) {
            return sendError(res, error.statusCode, error.message);
        }
        console.error('Initiate payment error:', error.message);
        return sendError(res, 500, 'Unable to initiate payment.');
    }
};

// GET /api/payments/order/:orderId (Customer's payment history for an order)
const getOrderPayments = async (req, res) => {
    const orderID = parsePositiveInt(req.params.orderId);
    if (!orderID) {
        return sendError(res, 400, 'Invalid order ID.');
    }

    try {
        const isAdmin = req.user.roles?.includes('Admin');
        const ownRes = await new sql.Request()
            .input('OrderID', sql.Int, orderID)
            .query('SELECT UserID FROM Orders WHERE OrderID = @OrderID');

        if (ownRes.recordset.length === 0) {
            return sendError(res, 404, 'Order not found.');
        }

        if (!isAdmin && ownRes.recordset[0].UserID !== req.user.userID) {
            return sendError(res, 403, 'You do not have permission to view these payment records.');
        }

        const result = await new sql.Request()
            .input('OrderID', sql.Int, orderID)
            .query(`
                SELECT PaymentID, OrderID, PaymentMethod, TransactionReference,
                       Amount, Currency, PaymentStatus, PaidAt, CreatedAt, UpdatedAt
                FROM Payments
                WHERE OrderID = @OrderID
                ORDER BY CreatedAt DESC
            `);

        return sendSuccess(res, 200, 'Payment history retrieved.', result.recordset);
    } catch (error) {
        console.error('Get order payments error:', error.message);
        return sendError(res, 500, 'Unable to retrieve payment history.');
    }
};

// POST /api/payments/webhooks/chapa (HMAC-verified callback)
const chapaWebhook = async (req, res) => {
    const secret = process.env.CHAPA_WEBHOOK_SECRET;
    if (!secret) {
        return sendError(res, 503, 'Chapa webhook secret is not configured.');
    }

    const signature = req.headers['x-chapa-signature'] || req.headers['chapa-signature'];
    const rawPayload = req.rawBody || JSON.stringify(req.body);
    if (!verifyHmacSignature(rawPayload, signature, secret)) {
        return sendError(res, 401, 'Invalid webhook signature.');
    }

    const txRef = req.body?.tx_ref;
    const paidAmount = Number(req.body?.amount);
    const status = String(req.body?.status || '').toLowerCase();

    if (!txRef) {
        return sendError(res, 400, 'Missing transaction reference.');
    }

    let tx;
    try {
        tx = await beginTransaction();

        const payRes = await tx.request()
            .input('TxRef', sql.NVarChar(150), txRef)
            .query(`
                SELECT p.PaymentID, p.OrderID, p.Amount, p.PaymentStatus, o.TotalAmount, o.OrderNumber, o.UserID
                FROM Payments p WITH (UPDLOCK, ROWLOCK)
                INNER JOIN Orders o ON p.OrderID = o.OrderID
                WHERE p.TransactionReference = @TxRef
            `);

        if (payRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Payment reference not found.');
        }

        const pay = payRes.recordset[0];
        if (pay.PaymentStatus === 'Successful') {
            await tx.commit();
            return sendSuccess(res, 200, 'Payment already processed.');
        }

        if (status === 'success') {
            if (!Number.isFinite(paidAmount) || Math.abs(paidAmount - Number(pay.TotalAmount)) > 0.01) {
                await tx.rollback();
                return sendError(res, 400, 'Payment amount mismatch detected.');
            }

            await tx.request()
                .input('PaymentID', sql.Int, pay.PaymentID)
                .input('OrderID', sql.Int, pay.OrderID)
                .input('GatewayResponse', sql.NVarChar(sql.MAX), JSON.stringify(req.body))
                .query(`
                    UPDATE Payments
                    SET PaymentStatus = 'Successful', PaidAt = SYSDATETIME(),
                        GatewayResponse = @GatewayResponse, UpdatedAt = SYSDATETIME()
                    WHERE PaymentID = @PaymentID;

                    UPDATE Orders
                    SET PaymentStatus = 'Paid',
                        OrderStatus = CASE WHEN OrderStatus = 'Pending' THEN 'Confirmed' ELSE OrderStatus END,
                        UpdatedAt = SYSDATETIME()
                    WHERE OrderID = @OrderID;
                `);

            await createNotification(
                {
                    userID: pay.UserID,
                    title: 'Payment Successful',
                    message: `Your payment of ${Number(pay.TotalAmount).toFixed(2)} ETB for order ${pay.OrderNumber} was confirmed.`,
                    type: 'PaymentSuccess'
                },
                tx.transaction
            );
        } else {
            await tx.request()
                .input('PaymentID', sql.Int, pay.PaymentID)
                .input('OrderID', sql.Int, pay.OrderID)
                .input('GatewayResponse', sql.NVarChar(sql.MAX), JSON.stringify(req.body))
                .query(`
                    UPDATE Payments
                    SET PaymentStatus = 'Failed', GatewayResponse = @GatewayResponse, UpdatedAt = SYSDATETIME()
                    WHERE PaymentID = @PaymentID;

                    UPDATE Orders SET PaymentStatus = 'Failed', UpdatedAt = SYSDATETIME() WHERE OrderID = @OrderID;
                `);
        }

        await tx.commit();
        return sendSuccess(res, 200, 'Webhook processed.');
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Chapa webhook error:', error.message);
        return sendError(res, 500, 'Unable to process webhook.');
    }
};

// POST /api/payments/:paymentId/confirm-cod (Admin confirms Cash on Delivery payment collected)
const confirmCodPayment = async (req, res) => {
    const paymentID = parsePositiveInt(req.params.paymentId);
    if (!paymentID) {
        return sendError(res, 400, 'Invalid payment ID.');
    }

    let tx;
    try {
        tx = await beginTransaction();

        const payRes = await tx.request()
            .input('PaymentID', sql.Int, paymentID)
            .query(`
                SELECT p.PaymentID, p.OrderID, p.PaymentMethod, p.Amount, p.PaymentStatus,
                       o.OrderNumber, o.UserID
                FROM Payments p WITH (UPDLOCK, ROWLOCK)
                INNER JOIN Orders o ON p.OrderID = o.OrderID
                WHERE p.PaymentID = @PaymentID
            `);

        if (payRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Payment record not found.');
        }

        const pay = payRes.recordset[0];
        if (pay.PaymentMethod !== 'CashOnDelivery') {
            await tx.rollback();
            return sendError(res, 400, 'Manual confirmation is only allowed for Cash on Delivery payments.');
        }
        if (pay.PaymentStatus === 'Successful') {
            await tx.rollback();
            return sendError(res, 409, 'This payment has already been confirmed.');
        }

        await tx.request()
            .input('PaymentID', sql.Int, paymentID)
            .input('OrderID', sql.Int, pay.OrderID)
            .query(`
                UPDATE Payments
                SET PaymentStatus = 'Successful', PaidAt = SYSDATETIME(), UpdatedAt = SYSDATETIME()
                WHERE PaymentID = @PaymentID;

                UPDATE Orders
                SET PaymentStatus = 'Paid',
                    OrderStatus = CASE WHEN OrderStatus = 'Pending' THEN 'Confirmed' ELSE OrderStatus END,
                    UpdatedAt = SYSDATETIME()
                WHERE OrderID = @OrderID;
            `);

        await createNotification(
            {
                userID: pay.UserID,
                title: 'Payment Received',
                message: `Your Cash on Delivery payment of ${Number(pay.Amount).toFixed(2)} ETB for order ${pay.OrderNumber} has been confirmed.`,
                type: 'PaymentSuccess'
            },
            tx.transaction
        );

        await tx.commit();

        await logActivity({
            userID: req.user.userID,
            action: 'COD_PAYMENT_CONFIRMED',
            entityType: 'Payment',
            entityID: paymentID,
            details: `Confirmed COD payment for order ${pay.OrderNumber}`,
            ipAddress: req.ip
        });

        return sendSuccess(res, 200, 'Cash on Delivery payment confirmed successfully.');
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Confirm COD error:', error.message);
        return sendError(res, 500, 'Unable to confirm payment.');
    }
};

module.exports = {
    getPaymentMethods,
    initiateOrderPayment,
    getOrderPayments,
    chapaWebhook,
    confirmCodPayment
};
