const crypto = require('crypto');
const { z } = require('zod');
const { sql, beginTransaction } = require('../config/database');
const { sendSuccess, sendError } = require('../utils/response');
const { createNotification } = require('../utils/notificationService');
const { logActivity } = require('../utils/activityLogger');
const { loadCartSummary } = require('./cartController');
const {
    SUPPORTED_METHODS,
    getProviderStatus,
    generateTransactionReference,
    initiatePayment
} = require('../services/paymentService');

const checkoutSchema = z.object({
    addressID: z.coerce.number().int().positive('Please select a valid shipping address.'),
    paymentMethod: z.enum(['CashOnDelivery', 'Chapa', 'Telebirr']).default('CashOnDelivery'),
    couponCode: z.string().trim().max(50).optional().nullable(),
    notes: z.string().trim().max(500).optional().nullable(),
    idempotencyKey: z.string().trim().min(8).max(100).optional().nullable()
});

const generateOrderNumber = () => {
    const now = new Date();
    const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
    return `GLW-${ymd}-${rand}`;
};

// GET /api/checkout/review
const reviewCheckout = async (req, res) => {
    try {
        const couponCode = typeof req.query.couponCode === 'string' ? req.query.couponCode : null;
        const [cart, addressesRes] = await Promise.all([
            loadCartSummary(req.user.userID, couponCode),
            new sql.Request()
                .input('UserID', sql.Int, req.user.userID)
                .query(`
                    SELECT AddressID, ReceiverName, PhoneNumber, Region, City,
                           SubCity, Woreda, StreetAddress, Landmark, IsDefault
                    FROM Addresses
                    WHERE UserID = @UserID
                    ORDER BY IsDefault DESC, CreatedAt DESC
                `)
        ]);

        const issues = [];
        if (cart.items.length === 0) {
            issues.push('Your cart is empty.');
        }
        for (const item of cart.items) {
            if (!item.isPurchasable) {
                issues.push(`${item.productName}: ${item.unavailableReason}`);
            }
        }

        return sendSuccess(res, 200, 'Checkout summary ready.', {
            cart,
            addresses: addressesRes.recordset,
            paymentMethods: getProviderStatus(),
            readyToPlaceOrder: issues.length === 0 && addressesRes.recordset.length > 0,
            issues
        });
    } catch (error) {
        console.error('Review checkout error:', error.message);
        return sendError(res, 500, 'Unable to prepare checkout summary.');
    }
};

// POST /api/checkout
const placeOrder = async (req, res) => {
    const validation = checkoutSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid checkout data.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const { addressID, paymentMethod, couponCode, notes, idempotencyKey } = validation.data;
    const userID = req.user.userID;

    if (!SUPPORTED_METHODS.includes(paymentMethod)) {
        return sendError(res, 400, 'Unsupported payment method.');
    }

    // Fail fast if online gateway isn't configured (before mutating stock or cart)
    if (paymentMethod !== 'CashOnDelivery') {
        const providerStatus = getProviderStatus()[paymentMethod];
        if (!providerStatus || !providerStatus.available) {
            return sendError(
                res,
                503,
                `${paymentMethod} is not yet configured on this server. Please use CashOnDelivery or configure gateway credentials.`
            );
        }
    }

    let tx;
    try {
        tx = await beginTransaction();

        // 0. Check idempotency key on Payments to prevent duplicate order placement
        if (idempotencyKey) {
            const existingPay = await tx.request()
                .input('IdempotencyKey', sql.NVarChar(100), idempotencyKey)
                .query('SELECT OrderID FROM Payments WHERE IdempotencyKey = @IdempotencyKey');
            if (existingPay.recordset.length > 0) {
                await tx.rollback();
                return sendError(res, 409, 'This checkout request has already been processed.');
            }
        }

        // 1. Validate shipping address belongs to user
        const addrRes = await tx.request()
            .input('AddressID', sql.Int, addressID)
            .input('UserID', sql.Int, userID)
            .query(`
                SELECT AddressID, ReceiverName, PhoneNumber, Region, City,
                       SubCity, Woreda, StreetAddress, Landmark
                FROM Addresses
                WHERE AddressID = @AddressID AND UserID = @UserID
            `);

        if (addrRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Shipping address not found.');
        }

        const shippingAddress = addrRes.recordset[0];

        // 2. Lock user's active cart
        const cartRes = await tx.request()
            .input('UserID', sql.Int, userID)
            .query(`
                SELECT CartID
                FROM Carts WITH (UPDLOCK, HOLDLOCK)
                WHERE UserID = @UserID AND Status = 'Active'
            `);

        if (cartRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 400, 'Your cart is empty.');
        }

        const cartID = cartRes.recordset[0].CartID;

        // 3. Load cart items with locked Inventory rows to prevent overselling
        const itemsRes = await tx.request()
            .input('CartID', sql.Int, cartID)
            .query(`
                SELECT
                    ci.CartItemID, ci.ProductID, ci.Quantity,
                    p.ProductName, p.Price, p.DiscountPrice, p.Status AS ProductStatus,
                    p.StoreID, s.StoreName, s.IsActive AS StoreIsActive,
                    sp.UserID AS SellerUserID, sp.IsSuspended AS SellerIsSuspended,
                    c.IsActive AS CategoryIsActive,
                    i.QuantityInStock, i.ReservedQuantity, i.ReorderLevel
                FROM CartItems ci
                INNER JOIN Products p ON ci.ProductID = p.ProductID
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                INNER JOIN Categories c ON p.CategoryID = c.CategoryID
                INNER JOIN Inventory i WITH (UPDLOCK, ROWLOCK) ON p.ProductID = i.ProductID
                WHERE ci.CartID = @CartID
            `);

        if (itemsRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 400, 'Your cart is empty.');
        }

        // Validate every line item against live DB state and stock
        const storeGroups = new Map();
        let orderSubtotal = 0;

        for (const item of itemsRes.recordset) {
            if (item.ProductStatus !== 'Active' || !item.StoreIsActive || item.SellerIsSuspended || !item.CategoryIsActive) {
                await tx.rollback();
                return sendError(res, 400, `"${item.ProductName}" is no longer available for purchase.`);
            }

            const available = item.QuantityInStock - item.ReservedQuantity;
            if (item.Quantity > available) {
                await tx.rollback();
                return sendError(
                    res,
                    409,
                    `Insufficient stock for "${item.ProductName}". Available: ${Math.max(0, available)}, requested: ${item.Quantity}.`
                );
            }

            const unitPrice = item.DiscountPrice !== null && item.DiscountPrice !== undefined
                ? Number(item.DiscountPrice)
                : Number(item.Price);
            const lineTotal = Number((unitPrice * item.Quantity).toFixed(2));
            orderSubtotal += lineTotal;

            if (!storeGroups.has(item.StoreID)) {
                storeGroups.set(item.StoreID, {
                    storeID: item.StoreID,
                    storeName: item.StoreName,
                    sellerUserID: item.SellerUserID,
                    subtotal: 0,
                    items: []
                });
            }

            const group = storeGroups.get(item.StoreID);
            group.subtotal = Number((group.subtotal + lineTotal).toFixed(2));
            group.items.push({
                productID: item.ProductID,
                productName: item.ProductName,
                unitPrice,
                quantity: item.Quantity,
                lineTotal,
                remainingStockAfter: item.QuantityInStock - item.Quantity,
                reorderLevel: item.ReorderLevel
            });
        }

        orderSubtotal = Number(orderSubtotal.toFixed(2));

        // 4. Active commission rate from DB
        const commRes = await tx.request()
            .query(`
                SELECT TOP 1 CommissionPercentage
                FROM CommissionRates
                WHERE IsActive = 1
                ORDER BY EffectiveFrom DESC
            `);
        const commissionRate = commRes.recordset.length > 0
            ? Number(commRes.recordset[0].CommissionPercentage)
            : 0;

        // 5. Optional coupon validation & reservation
        let discountAmount = 0;
        let couponRecord = null;
        if (couponCode) {
            const cRes = await tx.request()
                .input('CouponCode', sql.NVarChar(50), couponCode.toUpperCase())
                .query(`
                    SELECT * FROM Coupons WITH (UPDLOCK, ROWLOCK)
                    WHERE UPPER(CouponCode) = @CouponCode
                      AND IsActive = 1
                      AND StartDate <= SYSDATETIME()
                      AND EndDate >= SYSDATETIME()
                `);

            if (cRes.recordset.length === 0) {
                await tx.rollback();
                return sendError(res, 400, 'Invalid or expired coupon code.');
            }

            const c = cRes.recordset[0];
            if (c.UsageLimit !== null && c.UsedCount >= c.UsageLimit) {
                await tx.rollback();
                return sendError(res, 400, 'This coupon has reached its usage limit.');
            }
            if (orderSubtotal < Number(c.MinimumOrderAmount)) {
                await tx.rollback();
                return sendError(res, 400, `Minimum order amount for this coupon is ${c.MinimumOrderAmount}.`);
            }

            if (c.DiscountType === 'Percentage') {
                discountAmount = orderSubtotal * (Number(c.DiscountValue) / 100);
                if (c.MaximumDiscount !== null) {
                    discountAmount = Math.min(discountAmount, Number(c.MaximumDiscount));
                }
            } else {
                discountAmount = Number(c.DiscountValue);
            }
            discountAmount = Number(Math.min(discountAmount, orderSubtotal).toFixed(2));
            couponRecord = c;
        }

        const shippingFee = Number(process.env.DEFAULT_SHIPPING_FEE ?? 100);
        const totalAmount = Number(Math.max(0, orderSubtotal - discountAmount + shippingFee).toFixed(2));
        const orderNumber = generateOrderNumber();

        // 6. Insert parent Order
        const orderRes = await tx.request()
            .input('UserID', sql.Int, userID)
            .input('AddressID', sql.Int, addressID)
            .input('OrderNumber', sql.NVarChar(50), orderNumber)
            .input('Subtotal', sql.Decimal(12, 2), orderSubtotal)
            .input('ShippingFee', sql.Decimal(12, 2), shippingFee)
            .input('DiscountAmount', sql.Decimal(12, 2), discountAmount)
            .input('TotalAmount', sql.Decimal(12, 2), totalAmount)
            .input('ShippingSnapshot', sql.NVarChar(sql.MAX), JSON.stringify(shippingAddress))
            .input('Notes', sql.NVarChar(500), notes || null)
            .query(`
                INSERT INTO Orders (
                    UserID, AddressID, OrderNumber, Subtotal, ShippingFee, DiscountAmount,
                    TotalAmount, OrderStatus, PaymentStatus, ShippingSnapshot, Notes
                )
                OUTPUT INSERTED.OrderID, INSERTED.OrderNumber, INSERTED.OrderStatus,
                       INSERTED.PaymentStatus, INSERTED.CreatedAt
                VALUES (
                    @UserID, @AddressID, @OrderNumber, @Subtotal, @ShippingFee, @DiscountAmount,
                    @TotalAmount, 'Pending', 'Pending', @ShippingSnapshot, @Notes
                )
            `);

        const parentOrder = orderRes.recordset[0];
        const sellerOrdersCreated = [];

        // 7. Create SellerOrders, OrderItems, decrement Inventory atomically, log StockMovements
        for (const group of storeGroups.values()) {
            const commissionAmount = Number((group.subtotal * (commissionRate / 100)).toFixed(2));
            const sellerAmount = Number((group.subtotal - commissionAmount).toFixed(2));

            const soRes = await tx.request()
                .input('OrderID', sql.Int, parentOrder.OrderID)
                .input('StoreID', sql.Int, group.storeID)
                .input('Subtotal', sql.Decimal(12, 2), group.subtotal)
                .input('CommissionRate', sql.Decimal(5, 2), commissionRate)
                .input('CommissionAmount', sql.Decimal(12, 2), commissionAmount)
                .input('SellerAmount', sql.Decimal(12, 2), sellerAmount)
                .query(`
                    INSERT INTO SellerOrders (
                        OrderID, StoreID, Subtotal, CommissionRate, CommissionAmount, SellerAmount, FulfillmentStatus
                    )
                    OUTPUT INSERTED.SellerOrderID, INSERTED.StoreID, INSERTED.Subtotal,
                           INSERTED.CommissionRate, INSERTED.CommissionAmount, INSERTED.SellerAmount,
                           INSERTED.FulfillmentStatus
                    VALUES (
                        @OrderID, @StoreID, @Subtotal, @CommissionRate, @CommissionAmount, @SellerAmount, 'Pending'
                    )
                `);

            const sellerOrder = soRes.recordset[0];

            for (const item of group.items) {
                await tx.request()
                    .input('SellerOrderID', sql.Int, sellerOrder.SellerOrderID)
                    .input('ProductID', sql.Int, item.productID)
                    .input('ProductName', sql.NVarChar(200), item.productName)
                    .input('UnitPrice', sql.Decimal(12, 2), item.unitPrice)
                    .input('Quantity', sql.Int, item.quantity)
                    .input('LineTotal', sql.Decimal(12, 2), item.lineTotal)
                    .query(`
                        INSERT INTO OrderItems (SellerOrderID, ProductID, ProductName, UnitPrice, Quantity, LineTotal)
                        VALUES (@SellerOrderID, @ProductID, @ProductName, @UnitPrice, @Quantity, @LineTotal)
                    `);

                const decRes = await tx.request()
                    .input('ProductID', sql.Int, item.productID)
                    .input('Qty', sql.Int, item.quantity)
                    .query(`
                        UPDATE Inventory
                        SET QuantityInStock = QuantityInStock - @Qty,
                            UpdatedAt = SYSDATETIME()
                        WHERE ProductID = @ProductID
                          AND (QuantityInStock - ReservedQuantity) >= @Qty;
                        SELECT @@ROWCOUNT AS Affected;
                    `);

                if (decRes.recordset[0].Affected !== 1) {
                    await tx.rollback();
                    return sendError(res, 409, `Insufficient stock for "${item.productName}". Please refresh your cart.`);
                }

                await tx.request()
                    .input('ProductID', sql.Int, item.productID)
                    .input('Qty', sql.Int, item.quantity)
                    .input('Note', sql.NVarChar(300), `Order ${orderNumber}`)
                    .query(`
                        INSERT INTO StockMovements (ProductID, MovementType, Quantity, Note)
                        VALUES (@ProductID, 'Sale', @Qty, @Note)
                    `);

                if (item.remainingStockAfter <= item.reorderLevel) {
                    await createNotification(
                        {
                            userID: group.sellerUserID,
                            title: item.remainingStockAfter === 0 ? 'Product Out of Stock' : 'Low Stock Alert',
                            message: `"${item.productName}" now has ${item.remainingStockAfter} unit(s) left after order ${orderNumber}.`,
                            type: 'LowStock'
                        },
                        tx.transaction
                    );
                }
            }

            await createNotification(
                {
                    userID: group.sellerUserID,
                    title: 'New Order Received',
                    message: `You received a new order (${orderNumber}) worth ${group.subtotal.toFixed(2)} ETB for ${group.storeName}.`,
                    type: 'NewOrder'
                },
                tx.transaction
            );

            sellerOrdersCreated.push({
                ...sellerOrder,
                storeName: group.storeName,
                items: group.items
            });
        }

        // 8. Record coupon redemption if used
        if (couponRecord && discountAmount > 0) {
            await tx.request()
                .input('CouponID', sql.Int, couponRecord.CouponID)
                .input('UserID', sql.Int, userID)
                .input('OrderID', sql.Int, parentOrder.OrderID)
                .input('DiscountAmount', sql.Decimal(12, 2), discountAmount)
                .query(`
                    INSERT INTO CouponRedemptions (CouponID, UserID, OrderID, DiscountAmount)
                    VALUES (@CouponID, @UserID, @OrderID, @DiscountAmount);

                    UPDATE Coupons
                    SET UsedCount = UsedCount + 1
                    WHERE CouponID = @CouponID;
                `);
        }

        // 9. Create Payment record
        const txRef = generateTransactionReference(paymentMethod === 'CashOnDelivery' ? 'COD' : paymentMethod === 'Chapa' ? 'CHP' : 'TLB');
        const payRes = await tx.request()
            .input('OrderID', sql.Int, parentOrder.OrderID)
            .input('PaymentMethod', sql.NVarChar(40), paymentMethod)
            .input('TransactionReference', sql.NVarChar(150), txRef)
            .input('Amount', sql.Decimal(12, 2), totalAmount)
            .input('IdempotencyKey', sql.NVarChar(100), idempotencyKey || null)
            .query(`
                INSERT INTO Payments (OrderID, PaymentMethod, TransactionReference, Amount, PaymentStatus, Currency, IdempotencyKey)
                OUTPUT INSERTED.PaymentID, INSERTED.PaymentMethod, INSERTED.TransactionReference,
                       INSERTED.Amount, INSERTED.PaymentStatus, INSERTED.Currency
                VALUES (@OrderID, @PaymentMethod, @TransactionReference, @Amount, 'Pending', 'ETB', @IdempotencyKey)
            `);
        const payment = payRes.recordset[0];

        // 10. Mark cart as Converted
        await tx.request()
            .input('CartID', sql.Int, cartID)
            .query(`
                UPDATE Carts
                SET Status = 'Converted', UpdatedAt = SYSDATETIME()
                WHERE CartID = @CartID
            `);

        // 11. Notify customer
        await createNotification(
            {
                userID,
                title: 'Order Placed Successfully',
                message: `Your order ${orderNumber} totaling ${totalAmount.toFixed(2)} ETB has been placed.`,
                type: 'OrderStatus'
            },
            tx.transaction
        );

        await tx.commit();

        // Optional external gateway initialization after commit (so DB order is safely recorded)
        let gatewayInfo = null;
        if (paymentMethod !== 'CashOnDelivery') {
            try {
                gatewayInfo = await initiatePayment({
                    paymentMethod,
                    orderNumber,
                    amount: totalAmount,
                    currency: 'ETB',
                    customer: req.user,
                    reference: txRef
                });
            } catch (gatewayError) {
                gatewayInfo = {
                    status: 'Pending',
                    error: gatewayError.message
                };
            }
        }

        await logActivity({
            userID,
            action: 'ORDER_PLACED',
            entityType: 'Order',
            entityID: parentOrder.OrderID,
            details: `Order ${orderNumber} (${totalAmount} ETB, ${paymentMethod})`,
            ipAddress: req.ip
        });

        return sendSuccess(res, 201, 'Order placed successfully!', {
            order: {
                orderID: parentOrder.OrderID,
                orderNumber: parentOrder.OrderNumber,
                subtotal: orderSubtotal,
                shippingFee,
                discountAmount,
                totalAmount,
                orderStatus: parentOrder.OrderStatus,
                paymentStatus: parentOrder.PaymentStatus,
                shippingAddress,
                createdAt: parentOrder.CreatedAt
            },
            sellerOrders: sellerOrdersCreated,
            payment,
            gateway: gatewayInfo
        });
    } catch (error) {
        if (tx) await tx.rollback();
        if (error.number === 2601 || error.number === 2627) {
            return sendError(res, 409, 'Duplicate order or payment request detected.');
        }
        console.error('Checkout error:', error.message);
        return sendError(res, 500, 'Unable to complete checkout. Please try again.');
    }
};

module.exports = { reviewCheckout, placeOrder };
