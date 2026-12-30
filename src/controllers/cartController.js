const { z } = require('zod');
const { sql, beginTransaction } = require('../config/database');
const { sendSuccess, sendError, parsePositiveInt } = require('../utils/response');

const addItemSchema = z.object({
    productID: z.coerce.number().int().positive('Invalid product ID.'),
    quantity: z.coerce.number().int().min(1, 'Quantity must be at least 1.').max(100)
});

const updateItemSchema = z.object({
    quantity: z.coerce.number().int().min(1, 'Quantity must be at least 1.').max(100)
});

// Get or create an Active cart for a user
const getOrCreateActiveCart = async (userID, transaction = null) => {
    const req1 = transaction ? new sql.Request(transaction) : new sql.Request();
    const existing = await req1
        .input('UserID', sql.Int, userID)
        .query(`SELECT CartID FROM Carts WHERE UserID = @UserID AND Status = 'Active'`);

    if (existing.recordset.length > 0) {
        return existing.recordset[0].CartID;
    }

    try {
        const req2 = transaction ? new sql.Request(transaction) : new sql.Request();
        const created = await req2
            .input('UserID', sql.Int, userID)
            .query(`
                INSERT INTO Carts (UserID, Status)
                OUTPUT INSERTED.CartID
                VALUES (@UserID, 'Active')
            `);
        return created.recordset[0].CartID;
    } catch (error) {
        if (error.number === 2601 || error.number === 2627) {
            const retryReq = transaction ? new sql.Request(transaction) : new sql.Request();
            const retry = await retryReq
                .input('UserID', sql.Int, userID)
                .query(`SELECT CartID FROM Carts WHERE UserID = @UserID AND Status = 'Active'`);
            return retry.recordset[0].CartID;
        }
        throw error;
    }
};

// Build full trusted cart summary using live DB prices & stock
const loadCartSummary = async (userID, couponCode = null) => {
    const cartRes = await new sql.Request()
        .input('UserID', sql.Int, userID)
        .query(`SELECT CartID, Status, CreatedAt, UpdatedAt FROM Carts WHERE UserID = @UserID AND Status = 'Active'`);

    if (cartRes.recordset.length === 0) {
        return {
            cartID: null,
            items: [],
            stores: [],
            itemCount: 0,
            totalUnits: 0,
            subtotal: 0,
            productSavings: 0,
            couponDiscount: 0,
            appliedCoupon: null,
            shippingFee: 0,
            total: 0
        };
    }

    const cart = cartRes.recordset[0];

    const itemsRes = await new sql.Request()
        .input('CartID', sql.Int, cart.CartID)
        .query(`
            SELECT
                ci.CartItemID,
                ci.ProductID,
                ci.Quantity,
                ci.AddedAt,
                p.ProductName,
                p.Brand,
                p.SKU,
                p.Price,
                p.DiscountPrice,
                p.Status AS ProductStatus,
                p.StoreID,
                s.StoreName,
                s.StoreSlug,
                s.IsActive AS StoreIsActive,
                sp.IsSuspended AS SellerIsSuspended,
                c.IsActive AS CategoryIsActive,
                ISNULL(i.QuantityInStock, 0) - ISNULL(i.ReservedQuantity, 0) AS AvailableStock,
                (SELECT TOP 1 pi.ImageURL FROM ProductImages pi WHERE pi.ProductID = p.ProductID ORDER BY pi.IsPrimary DESC, pi.DisplayOrder ASC) AS PrimaryImageURL
            FROM CartItems ci
            INNER JOIN Products p ON ci.ProductID = p.ProductID
            INNER JOIN Stores s ON p.StoreID = s.StoreID
            INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
            INNER JOIN Categories c ON p.CategoryID = c.CategoryID
            LEFT JOIN Inventory i ON p.ProductID = i.ProductID
            WHERE ci.CartID = @CartID
            ORDER BY ci.AddedAt DESC
        `);

    let subtotal = 0;
    let productSavings = 0;
    let totalUnits = 0;
    const storeMap = new Map();

    const items = itemsRes.recordset.map((row) => {
        const regularPrice = Number(row.Price);
        const unitPrice = row.DiscountPrice !== null && row.DiscountPrice !== undefined
            ? Number(row.DiscountPrice)
            : regularPrice;
        const lineTotal = Number((unitPrice * row.Quantity).toFixed(2));
        const savings = Number(((regularPrice - unitPrice) * row.Quantity).toFixed(2));
        const isPurchasable =
            row.ProductStatus === 'Active' &&
            Boolean(row.StoreIsActive) &&
            !row.SellerIsSuspended &&
            Boolean(row.CategoryIsActive) &&
            row.AvailableStock >= row.Quantity;

        subtotal += lineTotal;
        productSavings += savings;
        totalUnits += row.Quantity;

        if (!storeMap.has(row.StoreID)) {
            storeMap.set(row.StoreID, {
                storeID: row.StoreID,
                storeName: row.StoreName,
                storeSlug: row.StoreSlug,
                subtotal: 0,
                itemCount: 0
            });
        }
        const st = storeMap.get(row.StoreID);
        st.subtotal = Number((st.subtotal + lineTotal).toFixed(2));
        st.itemCount += 1;

        return {
            cartItemID: row.CartItemID,
            productID: row.ProductID,
            productName: row.ProductName,
            brand: row.Brand,
            sku: row.SKU,
            storeID: row.StoreID,
            storeName: row.StoreName,
            storeSlug: row.StoreSlug,
            primaryImageURL: row.PrimaryImageURL,
            regularPrice,
            unitPrice,
            quantity: row.Quantity,
            lineTotal,
            availableStock: Math.max(0, row.AvailableStock),
            isPurchasable,
            unavailableReason: isPurchasable
                ? null
                : row.ProductStatus !== 'Active' || !row.StoreIsActive || row.SellerIsSuspended || !row.CategoryIsActive
                    ? 'Product is currently unavailable.'
                    : `Only ${Math.max(0, row.AvailableStock)} item(s) available in stock.`
        };
    });

    subtotal = Number(subtotal.toFixed(2));
    productSavings = Number(productSavings.toFixed(2));

    let couponDiscount = 0;
    let appliedCoupon = null;

    if (couponCode && subtotal > 0) {
        const couponRes = await new sql.Request()
            .input('CouponCode', sql.NVarChar(50), couponCode.trim().toUpperCase())
            .query(`
                SELECT *
                FROM Coupons
                WHERE UPPER(CouponCode) = @CouponCode
                  AND IsActive = 1
                  AND StartDate <= SYSDATETIME()
                  AND EndDate >= SYSDATETIME()
            `);

        if (couponRes.recordset.length > 0) {
            const c = couponRes.recordset[0];
            const meetsUsage = c.UsageLimit === null || c.UsedCount < c.UsageLimit;
            const meetsMin = subtotal >= Number(c.MinimumOrderAmount);

            if (meetsUsage && meetsMin) {
                if (c.DiscountType === 'Percentage') {
                    couponDiscount = subtotal * (Number(c.DiscountValue) / 100);
                    if (c.MaximumDiscount !== null) {
                        couponDiscount = Math.min(couponDiscount, Number(c.MaximumDiscount));
                    }
                } else {
                    couponDiscount = Number(c.DiscountValue);
                }
                couponDiscount = Number(Math.min(couponDiscount, subtotal).toFixed(2));
                appliedCoupon = {
                    couponID: c.CouponID,
                    couponCode: c.CouponCode,
                    discountType: c.DiscountType,
                    discountValue: Number(c.DiscountValue),
                    discountAmount: couponDiscount
                };
            }
        }
    }

    const defaultShipping = Number(process.env.DEFAULT_SHIPPING_FEE ?? 100);
    const shippingFee = items.length > 0 ? defaultShipping : 0;
    const total = Number(Math.max(0, subtotal - couponDiscount + shippingFee).toFixed(2));

    return {
        cartID: cart.CartID,
        items,
        stores: Array.from(storeMap.values()),
        itemCount: items.length,
        totalUnits,
        subtotal,
        productSavings,
        couponDiscount,
        appliedCoupon,
        shippingFee,
        total
    };
};

// GET /api/cart
const getCart = async (req, res) => {
    try {
        const couponCode = typeof req.query.couponCode === 'string' ? req.query.couponCode : null;
        const cart = await loadCartSummary(req.user.userID, couponCode);
        return sendSuccess(res, 200, 'Cart retrieved successfully.', cart);
    } catch (error) {
        console.error('Get cart error:', error.message);
        return sendError(res, 500, 'Unable to retrieve your cart.');
    }
};

// POST /api/cart/items
const addToCart = async (req, res) => {
    const validation = addItemSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid cart item data.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const { productID, quantity } = validation.data;
    let tx;

    try {
        tx = await beginTransaction();

        const prodRes = await tx.request()
            .input('ProductID', sql.Int, productID)
            .query(`
                SELECT
                    p.ProductID, p.ProductName, p.Status,
                    s.IsActive AS StoreIsActive,
                    sp.IsSuspended AS SellerIsSuspended,
                    c.IsActive AS CategoryIsActive,
                    ISNULL(i.QuantityInStock, 0) - ISNULL(i.ReservedQuantity, 0) AS AvailableStock
                FROM Products p
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                INNER JOIN Categories c ON p.CategoryID = c.CategoryID
                LEFT JOIN Inventory i ON p.ProductID = i.ProductID
                WHERE p.ProductID = @ProductID
            `);

        if (prodRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Product not found.');
        }

        const prod = prodRes.recordset[0];
        if (
            prod.Status !== 'Active' ||
            !prod.StoreIsActive ||
            prod.SellerIsSuspended ||
            !prod.CategoryIsActive
        ) {
            await tx.rollback();
            return sendError(res, 400, 'This product is not currently available for purchase.');
        }

        const cartID = await getOrCreateActiveCart(req.user.userID, tx.transaction);

        const existingItem = await tx.request()
            .input('CartID', sql.Int, cartID)
            .input('ProductID', sql.Int, productID)
            .query('SELECT CartItemID, Quantity FROM CartItems WHERE CartID = @CartID AND ProductID = @ProductID');

        const nextQuantity =
            existingItem.recordset.length > 0
                ? existingItem.recordset[0].Quantity + quantity
                : quantity;

        if (nextQuantity > prod.AvailableStock) {
            await tx.rollback();
            return sendError(
                res,
                400,
                `Insufficient stock for "${prod.ProductName}". Available: ${Math.max(0, prod.AvailableStock)}.`
            );
        }

        if (existingItem.recordset.length > 0) {
            await tx.request()
                .input('CartItemID', sql.Int, existingItem.recordset[0].CartItemID)
                .input('Quantity', sql.Int, nextQuantity)
                .query('UPDATE CartItems SET Quantity = @Quantity WHERE CartItemID = @CartItemID');
        } else {
            await tx.request()
                .input('CartID', sql.Int, cartID)
                .input('ProductID', sql.Int, productID)
                .input('Quantity', sql.Int, nextQuantity)
                .query('INSERT INTO CartItems (CartID, ProductID, Quantity) VALUES (@CartID, @ProductID, @Quantity)');
        }

        await tx.request()
            .input('CartID', sql.Int, cartID)
            .query('UPDATE Carts SET UpdatedAt = SYSDATETIME() WHERE CartID = @CartID');

        await tx.commit();

        const cart = await loadCartSummary(req.user.userID);
        return sendSuccess(res, 200, 'Item added to cart.', cart);
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Add to cart error:', error.message);
        return sendError(res, 500, 'Unable to add item to cart.');
    }
};

// PUT /api/cart/items/:cartItemId
const updateCartItem = async (req, res) => {
    const cartItemID = parsePositiveInt(req.params.cartItemId);
    if (!cartItemID) {
        return sendError(res, 400, 'Invalid cart item ID.');
    }

    const validation = updateItemSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid quantity.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const { quantity } = validation.data;

    try {
        const ownRes = await new sql.Request()
            .input('CartItemID', sql.Int, cartItemID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT
                    ci.CartItemID, ci.CartID, p.ProductName, p.Status,
                    s.IsActive AS StoreIsActive, sp.IsSuspended AS SellerIsSuspended,
                    c.IsActive AS CategoryIsActive,
                    ISNULL(i.QuantityInStock, 0) - ISNULL(i.ReservedQuantity, 0) AS AvailableStock
                FROM CartItems ci
                INNER JOIN Carts ca ON ci.CartID = ca.CartID
                INNER JOIN Products p ON ci.ProductID = p.ProductID
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                INNER JOIN Categories c ON p.CategoryID = c.CategoryID
                LEFT JOIN Inventory i ON p.ProductID = i.ProductID
                WHERE ci.CartItemID = @CartItemID
                  AND ca.UserID = @UserID
                  AND ca.Status = 'Active'
            `);

        if (ownRes.recordset.length === 0) {
            return sendError(res, 404, 'Cart item not found.');
        }

        const item = ownRes.recordset[0];
        if (item.Status !== 'Active' || !item.StoreIsActive || item.SellerIsSuspended || !item.CategoryIsActive) {
            return sendError(res, 400, 'This product is no longer available.');
        }
        if (quantity > item.AvailableStock) {
            return sendError(
                res,
                400,
                `Insufficient stock for "${item.ProductName}". Available: ${Math.max(0, item.AvailableStock)}.`
            );
        }

        await new sql.Request()
            .input('CartItemID', sql.Int, cartItemID)
            .input('CartID', sql.Int, item.CartID)
            .input('Quantity', sql.Int, quantity)
            .query(`
                UPDATE CartItems SET Quantity = @Quantity WHERE CartItemID = @CartItemID;
                UPDATE Carts SET UpdatedAt = SYSDATETIME() WHERE CartID = @CartID;
            `);

        const cart = await loadCartSummary(req.user.userID);
        return sendSuccess(res, 200, 'Cart item updated successfully.', cart);
    } catch (error) {
        console.error('Update cart item error:', error.message);
        return sendError(res, 500, 'Unable to update cart item.');
    }
};

// DELETE /api/cart/items/:cartItemId
const removeCartItem = async (req, res) => {
    const cartItemID = parsePositiveInt(req.params.cartItemId);
    if (!cartItemID) {
        return sendError(res, 400, 'Invalid cart item ID.');
    }

    try {
        const result = await new sql.Request()
            .input('CartItemID', sql.Int, cartItemID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                DELETE ci
                OUTPUT DELETED.CartID
                FROM CartItems ci
                INNER JOIN Carts ca ON ci.CartID = ca.CartID
                WHERE ci.CartItemID = @CartItemID
                  AND ca.UserID = @UserID
                  AND ca.Status = 'Active'
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Cart item not found.');
        }

        await new sql.Request()
            .input('CartID', sql.Int, result.recordset[0].CartID)
            .query('UPDATE Carts SET UpdatedAt = SYSDATETIME() WHERE CartID = @CartID');

        const cart = await loadCartSummary(req.user.userID);
        return sendSuccess(res, 200, 'Item removed from cart.', cart);
    } catch (error) {
        console.error('Remove cart item error:', error.message);
        return sendError(res, 500, 'Unable to remove item from cart.');
    }
};

// DELETE /api/cart
const clearCart = async (req, res) => {
    try {
        await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                DELETE ci
                FROM CartItems ci
                INNER JOIN Carts ca ON ci.CartID = ca.CartID
                WHERE ca.UserID = @UserID AND ca.Status = 'Active';

                UPDATE Carts
                SET UpdatedAt = SYSDATETIME()
                WHERE UserID = @UserID AND Status = 'Active';
            `);

        const cart = await loadCartSummary(req.user.userID);
        return sendSuccess(res, 200, 'Cart cleared successfully.', cart);
    } catch (error) {
        console.error('Clear cart error:', error.message);
        return sendError(res, 500, 'Unable to clear cart.');
    }
};

module.exports = {
    getCart,
    addToCart,
    updateCartItem,
    removeCartItem,
    clearCart,
    loadCartSummary
};
