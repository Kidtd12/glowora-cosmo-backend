const { z } = require('zod');
const { sql } = require('../config/database');
const {
    sendSuccess,
    sendError,
    parsePositiveInt,
    parsePagination,
    buildPaginationMeta
} = require('../utils/response');

const createReviewSchema = z.object({
    productID: z.coerce.number().int().positive(),
    rating: z.coerce.number().int().min(1, 'Rating must be between 1 and 5.').max(5, 'Rating must be between 1 and 5.'),
    comment: z.string().trim().max(1000).optional().nullable()
});

const updateReviewSchema = z.object({
    rating: z.coerce.number().int().min(1).max(5).optional(),
    comment: z.string().trim().max(1000).optional().nullable()
}).refine((d) => d.rating !== undefined || d.comment !== undefined, {
    message: 'Provide rating or comment to update.'
});

// GET /api/reviews/product/:productId (Public)
const getProductReviews = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    if (!productID) {
        return sendError(res, 400, 'Invalid product ID.');
    }

    try {
        const { page, limit, offset } = parsePagination(req.query);

        const [summaryRes, distRes, reviewsRes] = await Promise.all([
            new sql.Request()
                .input('ProductID', sql.Int, productID)
                .query(`
                    SELECT
                        COUNT(*) AS TotalReviews,
                        ISNULL(AVG(CAST(Rating AS FLOAT)), 0) AS AverageRating
                    FROM Reviews
                    WHERE ProductID = @ProductID AND Status = 'Approved'
                `),
            new sql.Request()
                .input('ProductID', sql.Int, productID)
                .query(`
                    SELECT Rating, COUNT(*) AS Count
                    FROM Reviews
                    WHERE ProductID = @ProductID AND Status = 'Approved'
                    GROUP BY Rating
                `),
            new sql.Request()
                .input('ProductID', sql.Int, productID)
                .input('Offset', sql.Int, offset)
                .input('Limit', sql.Int, limit)
                .query(`
                    SELECT
                        r.ReviewID, r.UserID, u.FullName AS ReviewerName,
                        r.ProductID, r.Rating, r.Comment, r.Status,
                        CASE WHEN r.OrderItemID IS NOT NULL THEN 1 ELSE 0 END AS IsVerifiedPurchase,
                        r.CreatedAt, r.UpdatedAt
                    FROM Reviews r
                    INNER JOIN Users u ON r.UserID = u.UserID
                    WHERE r.ProductID = @ProductID AND r.Status = 'Approved'
                    ORDER BY r.CreatedAt DESC
                    OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
                `)
        ]);

        const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
        for (const row of distRes.recordset) {
            distribution[row.Rating] = row.Count;
        }

        const total = summaryRes.recordset[0].TotalReviews;
        const averageRating = Number(Number(summaryRes.recordset[0].AverageRating || 0).toFixed(2));

        return sendSuccess(res, 200, 'Product reviews retrieved successfully.', {
            summary: {
                totalReviews: total,
                averageRating,
                ratingDistribution: distribution
            },
            reviews: reviewsRes.recordset.map((r) => ({
                ...r,
                IsVerifiedPurchase: Boolean(r.IsVerifiedPurchase)
            })),
            pagination: buildPaginationMeta(total, page, limit)
        });
    } catch (error) {
        console.error('Get product reviews error:', error.message);
        return sendError(res, 500, 'Unable to retrieve product reviews.');
    }
};

// POST /api/reviews (Authenticated eligible customer)
const createReview = async (req, res) => {
    const validation = createReviewSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid review data.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const { productID, rating, comment } = validation.data;
    const userID = req.user.userID;

    try {
        const prodRes = await new sql.Request()
            .input('ProductID', sql.Int, productID)
            .query('SELECT ProductID FROM Products WHERE ProductID = @ProductID');

        if (prodRes.recordset.length === 0) {
            return sendError(res, 404, 'Product not found.');
        }

        // Check if customer already reviewed this product (enforced by UQ_Reviews_User_Product too)
        const dupRes = await new sql.Request()
            .input('UserID', sql.Int, userID)
            .input('ProductID', sql.Int, productID)
            .query('SELECT ReviewID FROM Reviews WHERE UserID = @UserID AND ProductID = @ProductID');

        if (dupRes.recordset.length > 0) {
            return sendError(res, 409, 'You have already submitted a review for this product.');
        }

        // Verify purchase eligibility: customer must have purchased (non-cancelled) this product
        const purchaseRes = await new sql.Request()
            .input('UserID', sql.Int, userID)
            .input('ProductID', sql.Int, productID)
            .query(`
                SELECT TOP 1 oi.OrderItemID
                FROM OrderItems oi
                INNER JOIN SellerOrders so ON oi.SellerOrderID = so.SellerOrderID
                INNER JOIN Orders o ON so.OrderID = o.OrderID
                WHERE o.UserID = @UserID
                  AND oi.ProductID = @ProductID
                  AND so.FulfillmentStatus = 'Delivered'
                ORDER BY o.CreatedAt DESC
            `);

        if (purchaseRes.recordset.length === 0) {
            return sendError(
                res,
                403,
                'Only customers who have received this product can submit a review.'
            );
        }

        const orderItemID = purchaseRes.recordset[0].OrderItemID;

        const insertRes = await new sql.Request()
            .input('UserID', sql.Int, userID)
            .input('ProductID', sql.Int, productID)
            .input('OrderItemID', sql.Int, orderItemID)
            .input('Rating', sql.Int, rating)
            .input('Comment', sql.NVarChar(1000), comment || null)
            .query(`
                INSERT INTO Reviews (UserID, ProductID, OrderItemID, Rating, Comment, Status)
                OUTPUT INSERTED.ReviewID, INSERTED.UserID, INSERTED.ProductID, INSERTED.OrderItemID,
                       INSERTED.Rating, INSERTED.Comment, INSERTED.Status, INSERTED.CreatedAt
                VALUES (@UserID, @ProductID, @OrderItemID, @Rating, @Comment, 'Approved')
            `);

        const review = insertRes.recordset[0];
        return sendSuccess(res, 201, 'Thank you! Your review has been submitted.', {
            ...review,
            IsVerifiedPurchase: Boolean(review.OrderItemID)
        });
    } catch (error) {
        if (error.number === 2601 || error.number === 2627) {
            return sendError(res, 409, 'You have already reviewed this product.');
        }
        console.error('Create review error:', error.message);
        return sendError(res, 500, 'Unable to submit review.');
    }
};

// PUT /api/reviews/:reviewId (Owner only)
const updateReview = async (req, res) => {
    const reviewID = parsePositiveInt(req.params.reviewId);
    if (!reviewID) {
        return sendError(res, 400, 'Invalid review ID.');
    }

    const validation = updateReviewSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid review update data.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const { rating, comment } = validation.data;

    try {
        const request = new sql.Request()
            .input('ReviewID', sql.Int, reviewID)
            .input('UserID', sql.Int, req.user.userID);
        const sets = ['UpdatedAt = SYSDATETIME()'];

        if (rating !== undefined) {
            request.input('Rating', sql.Int, rating);
            sets.push('Rating = @Rating');
        }
        if (comment !== undefined) {
            request.input('Comment', sql.NVarChar(1000), comment);
            sets.push('Comment = @Comment');
        }

        const result = await request.query(`
            UPDATE Reviews
            SET ${sets.join(', ')}
            OUTPUT INSERTED.*
            WHERE ReviewID = @ReviewID AND UserID = @UserID
        `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Review not found or you do not own this review.');
        }

        return sendSuccess(res, 200, 'Review updated successfully.', result.recordset[0]);
    } catch (error) {
        console.error('Update review error:', error.message);
        return sendError(res, 500, 'Unable to update review.');
    }
};

// DELETE /api/reviews/:reviewId (Owner or Admin)
const deleteReview = async (req, res) => {
    const reviewID = parsePositiveInt(req.params.reviewId);
    if (!reviewID) {
        return sendError(res, 400, 'Invalid review ID.');
    }

    try {
        const isAdmin = req.user.roles?.includes('Admin');
        const request = new sql.Request().input('ReviewID', sql.Int, reviewID);
        let where = 'WHERE ReviewID = @ReviewID';
        if (!isAdmin) {
            request.input('UserID', sql.Int, req.user.userID);
            where += ' AND UserID = @UserID';
        }

        const result = await request.query(`
            DELETE FROM Reviews
            OUTPUT DELETED.ReviewID
            ${where}
        `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Review not found or permission denied.');
        }

        return sendSuccess(res, 200, 'Review deleted successfully.');
    } catch (error) {
        console.error('Delete review error:', error.message);
        return sendError(res, 500, 'Unable to delete review.');
    }
};

// GET /api/reviews/my
const getMyReviews = async (req, res) => {
    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT r.ReviewID, r.ProductID, p.ProductName, r.Rating, r.Comment, r.Status,
                       CASE WHEN r.OrderItemID IS NOT NULL THEN 1 ELSE 0 END AS IsVerifiedPurchase,
                       r.CreatedAt, r.UpdatedAt
                FROM Reviews r
                INNER JOIN Products p ON r.ProductID = p.ProductID
                WHERE r.UserID = @UserID
                ORDER BY r.CreatedAt DESC
            `);

        return sendSuccess(
            res,
            200,
            'Your reviews retrieved successfully.',
            result.recordset.map((r) => ({ ...r, IsVerifiedPurchase: Boolean(r.IsVerifiedPurchase) }))
        );
    } catch (error) {
        console.error('Get my reviews error:', error.message);
        return sendError(res, 500, 'Unable to retrieve your reviews.');
    }
};

module.exports = {
    getProductReviews,
    createReview,
    updateReview,
    deleteReview,
    getMyReviews
};
