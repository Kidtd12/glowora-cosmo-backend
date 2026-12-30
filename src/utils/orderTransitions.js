const { sql } = require('../config/database');

// Valid transitions matching SQL Server CHECK constraints
const SELLER_ORDER_TRANSITIONS = {
    Pending: ['Processing', 'Cancelled'],
    Processing: ['Shipped', 'Cancelled'],
    Shipped: ['Delivered'],
    Delivered: [],
    Cancelled: []
};

const ORDER_STATUS_TRANSITIONS = {
    Pending: ['Confirmed', 'Processing', 'Cancelled'],
    Confirmed: ['Processing', 'Shipped', 'Cancelled'],
    Processing: ['Shipped', 'Cancelled'],
    Shipped: ['Delivered'],
    Delivered: [],
    Cancelled: []
};

const canTransitionSellerOrder = (currentStatus, nextStatus) => {
    const allowed = SELLER_ORDER_TRANSITIONS[currentStatus] || [];
    return allowed.includes(nextStatus);
};

const canTransitionOrder = (currentStatus, nextStatus) => {
    const allowed = ORDER_STATUS_TRANSITIONS[currentStatus] || [];
    return allowed.includes(nextStatus);
};

// Recompute aggregate parent Orders.OrderStatus from its SellerOrders
const syncParentOrderStatus = async (orderID, transaction) => {
    const res = await new sql.Request(transaction)
        .input('OrderID', sql.Int, orderID)
        .query(`
            SELECT FulfillmentStatus FROM SellerOrders WHERE OrderID = @OrderID
        `);

    const statuses = res.recordset.map((r) => r.FulfillmentStatus);
    if (statuses.length === 0) return null;

    let derived = 'Pending';
    if (statuses.every((s) => s === 'Cancelled')) {
        derived = 'Cancelled';
    } else if (statuses.every((s) => s === 'Delivered' || s === 'Cancelled')) {
        derived = 'Delivered';
    } else if (statuses.every((s) => s === 'Shipped' || s === 'Delivered' || s === 'Cancelled')) {
        derived = 'Shipped';
    } else if (statuses.some((s) => s === 'Processing' || s === 'Shipped' || s === 'Delivered')) {
        derived = 'Processing';
    }

    await new sql.Request(transaction)
        .input('OrderID', sql.Int, orderID)
        .input('OrderStatus', sql.NVarChar(30), derived)
        .query(`
            UPDATE Orders
            SET OrderStatus = @OrderStatus,
                UpdatedAt = SYSDATETIME(),
                CancelledAt = CASE WHEN @OrderStatus = 'Cancelled' AND CancelledAt IS NULL THEN SYSDATETIME() ELSE CancelledAt END
            WHERE OrderID = @OrderID
              AND (OrderStatus <> @OrderStatus)
        `);

    return derived;
};

// Restore stock & reserved quantity for all items of a SellerOrder (used on cancellation)
const restoreSellerOrderStock = async (sellerOrderID, note, transaction) => {
    const itemsRes = await new sql.Request(transaction)
        .input('SellerOrderID', sql.Int, sellerOrderID)
        .query(`
            SELECT ProductID, Quantity
            FROM OrderItems
            WHERE SellerOrderID = @SellerOrderID
        `);

    for (const item of itemsRes.recordset) {
        await new sql.Request(transaction)
            .input('ProductID', sql.Int, item.ProductID)
            .input('Qty', sql.Int, item.Quantity)
            .query(`
                UPDATE Inventory
                SET QuantityInStock = QuantityInStock + @Qty,
                    UpdatedAt = SYSDATETIME()
                WHERE ProductID = @ProductID
            `);

        await new sql.Request(transaction)
            .input('ProductID', sql.Int, item.ProductID)
            .input('Qty', sql.Int, item.Quantity)
            .input('Note', sql.NVarChar(300), note.slice(0, 300))
            .query(`
                INSERT INTO StockMovements (ProductID, MovementType, Quantity, Note)
                VALUES (@ProductID, 'Return', @Qty, @Note)
            `);
    }
};

module.exports = {
    SELLER_ORDER_TRANSITIONS,
    ORDER_STATUS_TRANSITIONS,
    canTransitionSellerOrder,
    canTransitionOrder,
    syncParentOrderStatus,
    restoreSellerOrderStock
};
