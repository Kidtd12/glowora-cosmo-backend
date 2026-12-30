const { z } = require('zod');
const { sql, beginTransaction } = require('../config/database');
const { sendSuccess, sendError, parsePositiveInt, parsePagination, buildPaginationMeta } = require('../utils/response');
const { createNotification } = require('../utils/notificationService');

const updateInventorySchema = z.object({
    movementType: z.enum(['StockIn', 'Adjustment', 'Return']).optional(),
    quantity: z.coerce.number().int().min(1).optional(),
    newQuantityInStock: z.coerce.number().int().min(0).optional(),
    reorderLevel: z.coerce.number().int().min(0).optional(),
    note: z.string().trim().max(300).optional().nullable()
}).refine(
    (d) =>
        (d.movementType !== undefined && d.quantity !== undefined) ||
        d.newQuantityInStock !== undefined ||
        d.reorderLevel !== undefined,
    { message: 'Provide movementType + quantity, newQuantityInStock, or reorderLevel.' }
);

// GET /api/sellers/inventory
const getSellerInventory = async (req, res) => {
    try {
        const filter = req.query.filter; // low_stock | out_of_stock | all
        let extra = '';
        if (filter === 'low_stock') {
            extra = 'AND i.QuantityInStock > 0 AND i.QuantityInStock <= i.ReorderLevel';
        } else if (filter === 'out_of_stock') {
            extra = 'AND i.QuantityInStock = 0';
        }

        const result = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT
                    p.ProductID, p.ProductName, p.SKU, p.Status, p.Price,
                    i.InventoryID,
                    ISNULL(i.QuantityInStock, 0) AS QuantityInStock,
                    ISNULL(i.ReservedQuantity, 0) AS ReservedQuantity,
                    ISNULL(i.QuantityInStock, 0) - ISNULL(i.ReservedQuantity, 0) AS AvailableStock,
                    ISNULL(i.ReorderLevel, 5) AS ReorderLevel,
                    CASE
                        WHEN ISNULL(i.QuantityInStock, 0) = 0 THEN 'OutOfStock'
                        WHEN ISNULL(i.QuantityInStock, 0) <= ISNULL(i.ReorderLevel, 5) THEN 'LowStock'
                        ELSE 'InStock'
                    END AS StockStatus,
                    i.UpdatedAt
                FROM Products p
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                LEFT JOIN Inventory i ON p.ProductID = i.ProductID
                WHERE sp.UserID = @UserID ${extra}
                ORDER BY ISNULL(i.QuantityInStock, 0) ASC, p.ProductName ASC
            `);

        const items = result.recordset;
        const summary = {
            totalProducts: items.length,
            totalUnits: items.reduce((acc, r) => acc + r.QuantityInStock, 0),
            lowStockCount: items.filter((r) => r.StockStatus === 'LowStock').length,
            outOfStockCount: items.filter((r) => r.StockStatus === 'OutOfStock').length
        };

        return sendSuccess(res, 200, 'Inventory retrieved successfully.', { summary, items });
    } catch (error) {
        console.error('Get seller inventory error:', error.message);
        return sendError(res, 500, 'Unable to retrieve inventory.');
    }
};

// GET /api/sellers/products/:productId/inventory
const getProductInventory = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    if (!productID) {
        return sendError(res, 400, 'Invalid product ID.');
    }

    try {
        const result = await new sql.Request()
            .input('ProductID', sql.Int, productID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT
                    p.ProductID, p.ProductName, p.SKU,
                    i.InventoryID, i.QuantityInStock, i.ReservedQuantity,
                    (i.QuantityInStock - i.ReservedQuantity) AS AvailableStock,
                    i.ReorderLevel, i.UpdatedAt
                FROM Products p
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                INNER JOIN Inventory i ON p.ProductID = i.ProductID
                WHERE p.ProductID = @ProductID AND sp.UserID = @UserID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Product inventory not found or you do not own this product.');
        }

        return sendSuccess(res, 200, 'Product inventory retrieved successfully.', result.recordset[0]);
    } catch (error) {
        console.error('Get product inventory error:', error.message);
        return sendError(res, 500, 'Unable to retrieve product inventory.');
    }
};

// PUT /api/sellers/products/:productId/inventory
const updateProductInventory = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    if (!productID) {
        return sendError(res, 400, 'Invalid product ID.');
    }

    const validation = updateInventorySchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid inventory update data.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const { movementType, quantity, newQuantityInStock, reorderLevel, note } = validation.data;
    let tx;

    try {
        tx = await beginTransaction();

        const invRes = await tx.request()
            .input('ProductID', sql.Int, productID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT
                    p.ProductID, p.ProductName,
                    i.InventoryID, i.QuantityInStock, i.ReservedQuantity, i.ReorderLevel
                FROM Products p
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                INNER JOIN Inventory i WITH (UPDLOCK, ROWLOCK) ON p.ProductID = i.ProductID
                WHERE p.ProductID = @ProductID AND sp.UserID = @UserID
            `);

        if (invRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Product inventory not found or you do not own this product.');
        }

        const current = invRes.recordset[0];
        let targetQty = current.QuantityInStock;
        let recordMovement = null;

        if (newQuantityInStock !== undefined) {
            targetQty = newQuantityInStock;
            const delta = targetQty - current.QuantityInStock;
            if (delta !== 0) {
                recordMovement = {
                    type: 'Adjustment',
                    qty: Math.abs(delta),
                    note: note || `Stock set from ${current.QuantityInStock} to ${targetQty}`
                };
            }
        } else if (movementType && quantity !== undefined) {
            if (movementType === 'StockIn' || movementType === 'Return') {
                targetQty = current.QuantityInStock + quantity;
            } else {
                // Adjustment defaults to subtracting only if negative not allowed—use explicit newQuantityInStock for setting
                targetQty = current.QuantityInStock + quantity;
            }
            recordMovement = {
                type: movementType,
                qty: quantity,
                note: note || `${movementType} (+${quantity})`
            };
        }

        if (targetQty < 0) {
            await tx.rollback();
            return sendError(res, 400, 'Inventory quantity cannot be negative.');
        }
        if (targetQty < current.ReservedQuantity) {
            await tx.rollback();
            return sendError(
                res,
                400,
                `Quantity in stock cannot be less than reserved quantity (${current.ReservedQuantity}).`
            );
        }

        const targetReorder = reorderLevel !== undefined ? reorderLevel : current.ReorderLevel;

        const updatedRes = await tx.request()
            .input('ProductID', sql.Int, productID)
            .input('QuantityInStock', sql.Int, targetQty)
            .input('ReorderLevel', sql.Int, targetReorder)
            .query(`
                UPDATE Inventory
                SET QuantityInStock = @QuantityInStock,
                    ReorderLevel = @ReorderLevel,
                    UpdatedAt = SYSDATETIME()
                OUTPUT INSERTED.InventoryID, INSERTED.ProductID, INSERTED.QuantityInStock,
                       INSERTED.ReservedQuantity, INSERTED.ReorderLevel, INSERTED.UpdatedAt
                WHERE ProductID = @ProductID
            `);

        if (recordMovement && recordMovement.qty > 0) {
            await tx.request()
                .input('ProductID', sql.Int, productID)
                .input('MovementType', sql.NVarChar(30), recordMovement.type)
                .input('Quantity', sql.Int, recordMovement.qty)
                .input('Note', sql.NVarChar(300), recordMovement.note.slice(0, 300))
                .query(`
                    INSERT INTO StockMovements (ProductID, MovementType, Quantity, Note)
                    VALUES (@ProductID, @MovementType, @Quantity, @Note)
                `);
        }

        if (targetQty <= targetReorder) {
            await createNotification(
                {
                    userID: req.user.userID,
                    title: targetQty === 0 ? 'Product Out of Stock' : 'Low Stock Alert',
                    message: `"${current.ProductName}" has ${targetQty} unit(s) remaining (reorder level: ${targetReorder}).`,
                    type: 'LowStock'
                },
                tx.transaction
            );
        }

        await tx.commit();

        const updated = updatedRes.recordset[0];
        return sendSuccess(res, 200, 'Inventory updated successfully.', {
            ...updated,
            AvailableStock: updated.QuantityInStock - updated.ReservedQuantity
        });
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Update inventory error:', error.message);
        return sendError(res, 500, 'Unable to update inventory.');
    }
};

// GET /api/sellers/products/:productId/inventory/movements
const getStockMovements = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    if (!productID) {
        return sendError(res, 400, 'Invalid product ID.');
    }

    try {
        const ownRes = await new sql.Request()
            .input('ProductID', sql.Int, productID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT p.ProductID
                FROM Products p
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                WHERE p.ProductID = @ProductID AND sp.UserID = @UserID
            `);

        if (ownRes.recordset.length === 0) {
            return sendError(res, 404, 'Product not found or you do not own this product.');
        }

        const { page, limit, offset } = parsePagination(req.query);
        const countRes = await new sql.Request()
            .input('ProductID', sql.Int, productID)
            .query('SELECT COUNT(*) AS Total FROM StockMovements WHERE ProductID = @ProductID');

        const movesRes = await new sql.Request()
            .input('ProductID', sql.Int, productID)
            .input('Offset', sql.Int, offset)
            .input('Limit', sql.Int, limit)
            .query(`
                SELECT MovementID, ProductID, MovementType, Quantity, Note, CreatedAt
                FROM StockMovements
                WHERE ProductID = @ProductID
                ORDER BY CreatedAt DESC, MovementID DESC
                OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
            `);

        return sendSuccess(res, 200, 'Stock movements retrieved successfully.', {
            movements: movesRes.recordset,
            pagination: buildPaginationMeta(countRes.recordset[0].Total, page, limit)
        });
    } catch (error) {
        console.error('Get stock movements error:', error.message);
        return sendError(res, 500, 'Unable to retrieve stock movements.');
    }
};

module.exports = {
    getSellerInventory,
    getProductInventory,
    updateProductInventory,
    getStockMovements
};
