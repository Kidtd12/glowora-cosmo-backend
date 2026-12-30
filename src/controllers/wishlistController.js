const { sql } = require('../config/database');
const { sendSuccess, sendError, parsePositiveInt } = require('../utils/response');

const getOrCreateWishlist = async (userID) => {
    const existing = await new sql.Request()
        .input('UserID', sql.Int, userID)
        .query('SELECT WishlistID FROM Wishlists WHERE UserID = @UserID');

    if (existing.recordset.length > 0) {
        return existing.recordset[0].WishlistID;
    }

    try {
        const created = await new sql.Request()
            .input('UserID', sql.Int, userID)
            .query(`
                INSERT INTO Wishlists (UserID)
                OUTPUT INSERTED.WishlistID
                VALUES (@UserID)
            `);
        return created.recordset[0].WishlistID;
    } catch (error) {
        if (error.number === 2601 || error.number === 2627) {
            const retry = await new sql.Request()
                .input('UserID', sql.Int, userID)
                .query('SELECT WishlistID FROM Wishlists WHERE UserID = @UserID');
            return retry.recordset[0].WishlistID;
        }
        throw error;
    }
};

// GET /api/wishlist
const getWishlist = async (req, res) => {
    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT
                    wi.WishlistItemID,
                    wi.ProductID,
                    wi.AddedAt,
                    p.ProductName,
                    p.Brand,
                    p.Price,
                    p.DiscountPrice,
                    p.Status,
                    p.StoreID,
                    s.StoreName,
                    s.StoreSlug,
                    ISNULL(i.QuantityInStock, 0) - ISNULL(i.ReservedQuantity, 0) AS AvailableStock,
                    (SELECT TOP 1 pi.ImageURL FROM ProductImages pi WHERE pi.ProductID = p.ProductID ORDER BY pi.IsPrimary DESC, pi.DisplayOrder ASC) AS PrimaryImageURL
                FROM Wishlists w
                INNER JOIN WishlistItems wi ON w.WishlistID = wi.WishlistID
                INNER JOIN Products p ON wi.ProductID = p.ProductID
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                LEFT JOIN Inventory i ON p.ProductID = i.ProductID
                WHERE w.UserID = @UserID
                ORDER BY wi.AddedAt DESC
            `);

        const items = result.recordset.map((r) => ({
            ...r,
            Price: Number(r.Price),
            DiscountPrice: r.DiscountPrice !== null && r.DiscountPrice !== undefined ? Number(r.DiscountPrice) : null,
            AvailableStock: Math.max(0, r.AvailableStock)
        }));

        return sendSuccess(res, 200, 'Wishlist retrieved successfully.', {
            count: items.length,
            items
        });
    } catch (error) {
        console.error('Get wishlist error:', error.message);
        return sendError(res, 500, 'Unable to retrieve wishlist.');
    }
};

// POST /api/wishlist/items
const addToWishlist = async (req, res) => {
    const productID = parsePositiveInt(req.body?.productID);
    if (!productID) {
        return sendError(res, 400, 'Valid productID is required.');
    }

    try {
        const prodRes = await new sql.Request()
            .input('ProductID', sql.Int, productID)
            .query('SELECT ProductID FROM Products WHERE ProductID = @ProductID');

        if (prodRes.recordset.length === 0) {
            return sendError(res, 404, 'Product not found.');
        }

        const wishlistID = await getOrCreateWishlist(req.user.userID);

        const result = await new sql.Request()
            .input('WishlistID', sql.Int, wishlistID)
            .input('ProductID', sql.Int, productID)
            .query(`
                INSERT INTO WishlistItems (WishlistID, ProductID)
                OUTPUT INSERTED.WishlistItemID, INSERTED.WishlistID, INSERTED.ProductID, INSERTED.AddedAt
                VALUES (@WishlistID, @ProductID)
            `);

        return sendSuccess(res, 201, 'Product added to wishlist.', result.recordset[0]);
    } catch (error) {
        if (error.number === 2601 || error.number === 2627) {
            return sendError(res, 409, 'This product is already in your wishlist.');
        }
        console.error('Add to wishlist error:', error.message);
        return sendError(res, 500, 'Unable to add product to wishlist.');
    }
};

// DELETE /api/wishlist/items/:productId
const removeFromWishlist = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    if (!productID) {
        return sendError(res, 400, 'Invalid product ID.');
    }

    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .input('ProductID', sql.Int, productID)
            .query(`
                DELETE wi
                OUTPUT DELETED.WishlistItemID
                FROM WishlistItems wi
                INNER JOIN Wishlists w ON wi.WishlistID = w.WishlistID
                WHERE w.UserID = @UserID AND wi.ProductID = @ProductID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Product not found in your wishlist.');
        }

        return sendSuccess(res, 200, 'Product removed from wishlist.');
    } catch (error) {
        console.error('Remove from wishlist error:', error.message);
        return sendError(res, 500, 'Unable to remove product from wishlist.');
    }
};

// GET /api/wishlist/check/:productId
const checkWishlist = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    if (!productID) {
        return sendError(res, 400, 'Invalid product ID.');
    }

    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .input('ProductID', sql.Int, productID)
            .query(`
                SELECT wi.WishlistItemID
                FROM WishlistItems wi
                INNER JOIN Wishlists w ON wi.WishlistID = w.WishlistID
                WHERE w.UserID = @UserID AND wi.ProductID = @ProductID
            `);

        return sendSuccess(res, 200, 'Wishlist status checked.', {
            productID,
            isWishlisted: result.recordset.length > 0
        });
    } catch (error) {
        console.error('Check wishlist error:', error.message);
        return sendError(res, 500, 'Unable to check wishlist status.');
    }
};

module.exports = {
    getWishlist,
    addToWishlist,
    removeFromWishlist,
    checkWishlist
};
