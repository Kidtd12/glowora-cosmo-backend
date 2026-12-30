const { z } = require('zod');
const { sql, beginTransaction } = require('../config/database');
const {
    sendSuccess,
    sendError,
    parsePositiveInt,
    parsePagination,
    buildPaginationMeta
} = require('../utils/response');
const { logActivity } = require('../utils/activityLogger');
const { safeUnlinkByUrl } = require('../utils/fileValidation');

const moneySchema = z
    .union([z.number(), z.string()])
    .transform((v) => Number(v))
    .refine((v) => Number.isFinite(v) && v > 0 && v < 10000000000, 'Price must be positive.')
    .refine((v) => /^\d+(\.\d{1,2})?$/.test(String(v)), 'Price can have at most 2 decimal places.');

const createProductSchema = z.object({
    productName: z.string().trim().min(2, 'Product name must be between 2 and 200 characters.').max(200),
    description: z.string().trim().max(1000).optional().nullable(),
    brand: z.string().trim().max(100).optional().nullable(),
    sku: z.string().trim().min(1, 'SKU is required.').max(100),
    price: moneySchema,
    discountPrice: moneySchema.optional().nullable(),
    categoryID: z.coerce.number().int().positive('Invalid category ID.'),
    stockQuantity: z.coerce.number().int().min(0).default(0),
    reorderLevel: z.coerce.number().int().min(0).default(5),
    status: z.enum(['Draft', 'Active', 'Inactive']).optional(),
    attributes: z.record(z.string(), z.unknown()).optional().nullable()
});

const updateProductSchema = z.object({
    productName: z.string().trim().min(2).max(200).optional(),
    description: z.string().trim().max(1000).optional().nullable(),
    brand: z.string().trim().max(100).optional().nullable(),
    sku: z.string().trim().min(1).max(100).optional(),
    price: moneySchema.optional(),
    discountPrice: moneySchema.optional().nullable(),
    categoryID: z.coerce.number().int().positive().optional(),
    status: z.enum(['Draft', 'Active', 'Inactive']).optional(),
    attributes: z.record(z.string(), z.unknown()).optional().nullable()
}).refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update.'
});

const formatProductRow = (row) => {
    let parsedAttributes = null;
    if (row.Attributes) {
        try {
            parsedAttributes = JSON.parse(row.Attributes);
        } catch (_) {
            parsedAttributes = null;
        }
    }
    return {
        ...row,
        Price: Number(row.Price),
        DiscountPrice: row.DiscountPrice !== null && row.DiscountPrice !== undefined ? Number(row.DiscountPrice) : null,
        EffectivePrice:
            row.DiscountPrice !== null && row.DiscountPrice !== undefined
                ? Number(row.DiscountPrice)
                : Number(row.Price),
        IsFeatured: Boolean(row.IsFeatured),
        Attributes: parsedAttributes,
        AverageRating:
            row.AverageRating !== null && row.AverageRating !== undefined
                ? Number(Number(row.AverageRating).toFixed(2))
                : 0,
        ReviewCount: row.ReviewCount || 0
    };
};

// POST /api/sellers/products
const createProduct = async (req, res) => {
    const validation = createProductSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid product data.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const {
        productName,
        description,
        brand,
        sku,
        price,
        discountPrice,
        categoryID,
        stockQuantity,
        reorderLevel,
        status,
        attributes
    } = validation.data;

    if (discountPrice !== undefined && discountPrice !== null && discountPrice >= price) {
        return sendError(res, 400, 'Discount price must be less than the regular price.');
    }

    const userID = req.user.userID;
    let tx;

    try {
        tx = await beginTransaction();

        const storeResult = await tx.request()
            .input('UserID', sql.Int, userID)
            .query(`
                SELECT s.StoreID
                FROM SellerProfiles sp
                INNER JOIN Stores s ON sp.SellerID = s.SellerID
                WHERE sp.UserID = @UserID AND s.IsActive = 1 AND sp.IsSuspended = 0
            `);

        if (storeResult.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 403, 'You need an approved seller profile and active store.');
        }

        const storeID = storeResult.recordset[0].StoreID;

        const categoryResult = await tx.request()
            .input('CategoryID', sql.Int, categoryID)
            .query('SELECT CategoryID FROM Categories WHERE CategoryID = @CategoryID AND IsActive = 1');

        if (categoryResult.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 400, 'Selected category does not exist or is inactive.');
        }

        const productStatus = status || 'Draft';
        const attributesJson = attributes ? JSON.stringify(attributes) : null;

        const productResult = await tx.request()
            .input('StoreID', sql.Int, storeID)
            .input('CategoryID', sql.Int, categoryID)
            .input('ProductName', sql.NVarChar(200), productName)
            .input('Description', sql.NVarChar(1000), description || null)
            .input('Brand', sql.NVarChar(100), brand || null)
            .input('SKU', sql.NVarChar(100), sku)
            .input('Price', sql.Decimal(12, 2), price)
            .input('DiscountPrice', sql.Decimal(12, 2), discountPrice ?? null)
            .input('Status', sql.NVarChar(20), productStatus)
            .input('Attributes', sql.NVarChar(sql.MAX), attributesJson)
            .query(`
                INSERT INTO Products (
                    StoreID, CategoryID, ProductName, Description, Brand, SKU,
                    Price, DiscountPrice, Status, Attributes, CreatedAt
                )
                OUTPUT INSERTED.*
                VALUES (
                    @StoreID, @CategoryID, @ProductName, @Description, @Brand, @SKU,
                    @Price, @DiscountPrice, @Status, @Attributes, SYSDATETIME()
                )
            `);

        const product = productResult.recordset[0];

        await tx.request()
            .input('ProductID', sql.Int, product.ProductID)
            .input('QuantityInStock', sql.Int, stockQuantity)
            .input('ReorderLevel', sql.Int, reorderLevel)
            .query(`
                INSERT INTO Inventory (ProductID, QuantityInStock, ReservedQuantity, ReorderLevel)
                VALUES (@ProductID, @QuantityInStock, 0, @ReorderLevel)
            `);

        if (stockQuantity > 0) {
            await tx.request()
                .input('ProductID', sql.Int, product.ProductID)
                .input('Quantity', sql.Int, stockQuantity)
                .query(`
                    INSERT INTO StockMovements (ProductID, MovementType, Quantity, Note)
                    VALUES (@ProductID, 'StockIn', @Quantity, 'Initial stock on product creation')
                `);
        }

        await tx.commit();

        await logActivity({
            userID,
            action: 'PRODUCT_CREATED',
            entityType: 'Product',
            entityID: product.ProductID,
            details: `Created product "${productName}" (SKU: ${sku})`,
            ipAddress: req.ip
        });

        const formatted = formatProductRow({
            ...product,
            QuantityInStock: stockQuantity,
            ReservedQuantity: 0,
            ReorderLevel: reorderLevel
        });

        return sendSuccess(
            res,
            201,
            productStatus === 'Draft'
                ? 'Product created successfully as Draft.'
                : 'Product created successfully.',
            formatted,
            { product: formatted }
        );
    } catch (error) {
        if (tx) await tx.rollback();
        if (error.number === 2601 || error.number === 2627) {
            return sendError(res, 409, 'This SKU already exists in your store.');
        }
        console.error('Create product error:', error.message);
        return sendError(res, 500, 'Unable to create product. Please try again.');
    }
};

// GET /api/sellers/products
const getMyProducts = async (req, res) => {
    try {
        const userID = req.user.userID;
        const { page, limit, offset } = parsePagination(req.query, 50, 100);
        const statusFilter = ['Draft', 'Active', 'Inactive'].includes(req.query.status)
            ? req.query.status
            : null;
        const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

        const countReq = new sql.Request().input('UserID', sql.Int, userID);
        const dataReq = new sql.Request()
            .input('UserID', sql.Int, userID)
            .input('Offset', sql.Int, offset)
            .input('Limit', sql.Int, limit);

        let where = 'WHERE sp.UserID = @UserID';
        if (statusFilter) {
            where += ' AND p.Status = @Status';
            countReq.input('Status', sql.NVarChar(20), statusFilter);
            dataReq.input('Status', sql.NVarChar(20), statusFilter);
        }
        if (search) {
            where += ' AND (p.ProductName LIKE @Search OR p.SKU LIKE @Search OR p.Brand LIKE @Search)';
            countReq.input('Search', sql.NVarChar(200), `%${search}%`);
            dataReq.input('Search', sql.NVarChar(200), `%${search}%`);
        }

        const countRes = await countReq.query(`
            SELECT COUNT(*) AS Total
            FROM Products p
            INNER JOIN Stores s ON p.StoreID = s.StoreID
            INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
            ${where}
        `);
        const total = countRes.recordset[0].Total;

        const result = await dataReq.query(`
            SELECT
                p.ProductID, p.StoreID, p.ProductName, p.Description, p.Brand, p.SKU,
                p.Price, p.DiscountPrice, p.Status, p.IsFeatured, p.Attributes,
                p.CategoryID, c.CategoryName,
                ISNULL(i.QuantityInStock, 0) AS QuantityInStock,
                ISNULL(i.ReservedQuantity, 0) AS ReservedQuantity,
                ISNULL(i.ReorderLevel, 5) AS ReorderLevel,
                (SELECT TOP 1 pi.ImageURL FROM ProductImages pi WHERE pi.ProductID = p.ProductID ORDER BY pi.IsPrimary DESC, pi.DisplayOrder ASC) AS PrimaryImageURL,
                (SELECT COUNT(*) FROM ProductImages pi WHERE pi.ProductID = p.ProductID) AS ImageCount,
                p.CreatedAt, p.UpdatedAt
            FROM Products p
            INNER JOIN Stores s ON p.StoreID = s.StoreID
            INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
            INNER JOIN Categories c ON p.CategoryID = c.CategoryID
            LEFT JOIN Inventory i ON p.ProductID = i.ProductID
            ${where}
            ORDER BY p.CreatedAt DESC
            OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
        `);

        const products = result.recordset.map(formatProductRow);
        return sendSuccess(res, 200, 'Seller products retrieved successfully.', products, {
            count: products.length,
            products,
            pagination: buildPaginationMeta(total, page, limit)
        });
    } catch (error) {
        console.error('Get seller products error:', error.message);
        return sendError(res, 500, 'Unable to retrieve your products.');
    }
};

// PUT /api/sellers/products/:productId
const updateProduct = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    if (!productID) {
        return sendError(res, 400, 'Invalid product ID.');
    }

    const validation = updateProductSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid product update data.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const data = validation.data;
    try {
        const ownRes = await new sql.Request()
            .input('ProductID', sql.Int, productID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT p.ProductID, p.Price, p.DiscountPrice
                FROM Products p
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                WHERE p.ProductID = @ProductID AND sp.UserID = @UserID
            `);

        if (ownRes.recordset.length === 0) {
            return sendError(res, 404, 'Product not found or you do not own this product.');
        }

        const current = ownRes.recordset[0];
        const nextPrice = data.price !== undefined ? data.price : Number(current.Price);
        const nextDiscount =
            data.discountPrice !== undefined
                ? data.discountPrice
                : current.DiscountPrice !== null
                    ? Number(current.DiscountPrice)
                    : null;

        if (nextDiscount !== null && nextDiscount >= nextPrice) {
            return sendError(res, 400, 'Discount price must be less than the regular price.');
        }

        if (data.categoryID !== undefined) {
            const catRes = await new sql.Request()
                .input('CategoryID', sql.Int, data.categoryID)
                .query('SELECT CategoryID FROM Categories WHERE CategoryID = @CategoryID AND IsActive = 1');
            if (catRes.recordset.length === 0) {
                return sendError(res, 400, 'Selected category does not exist or is inactive.');
            }
        }

        const request = new sql.Request().input('ProductID', sql.Int, productID);
        const sets = ['UpdatedAt = SYSDATETIME()'];

        if (data.productName !== undefined) {
            request.input('ProductName', sql.NVarChar(200), data.productName);
            sets.push('ProductName = @ProductName');
        }
        if (data.description !== undefined) {
            request.input('Description', sql.NVarChar(1000), data.description);
            sets.push('Description = @Description');
        }
        if (data.brand !== undefined) {
            request.input('Brand', sql.NVarChar(100), data.brand);
            sets.push('Brand = @Brand');
        }
        if (data.sku !== undefined) {
            request.input('SKU', sql.NVarChar(100), data.sku);
            sets.push('SKU = @SKU');
        }
        if (data.price !== undefined) {
            request.input('Price', sql.Decimal(12, 2), data.price);
            sets.push('Price = @Price');
        }
        if (data.discountPrice !== undefined) {
            request.input('DiscountPrice', sql.Decimal(12, 2), data.discountPrice);
            sets.push('DiscountPrice = @DiscountPrice');
        }
        if (data.categoryID !== undefined) {
            request.input('CategoryID', sql.Int, data.categoryID);
            sets.push('CategoryID = @CategoryID');
        }
        if (data.status !== undefined) {
            request.input('Status', sql.NVarChar(20), data.status);
            sets.push('Status = @Status');
        }
        if (data.attributes !== undefined) {
            request.input('Attributes', sql.NVarChar(sql.MAX), data.attributes ? JSON.stringify(data.attributes) : null);
            sets.push('Attributes = @Attributes');
        }

        const result = await request.query(`
            UPDATE Products
            SET ${sets.join(', ')}
            OUTPUT INSERTED.*
            WHERE ProductID = @ProductID
        `);

        const formatted = formatProductRow(result.recordset[0]);
        return sendSuccess(res, 200, 'Product updated successfully.', formatted, { product: formatted });
    } catch (error) {
        if (error.number === 2601 || error.number === 2627) {
            return sendError(res, 409, 'This SKU already exists in your store.');
        }
        console.error('Update product error:', error.message);
        return sendError(res, 500, 'Unable to update product.');
    }
};

// PATCH /api/sellers/products/:productId/status
const updateProductStatus = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    if (!productID) {
        return sendError(res, 400, 'Invalid product ID.');
    }

    const status = req.body?.status;
    if (!['Draft', 'Active', 'Inactive'].includes(status)) {
        return sendError(res, 400, 'Status must be Draft, Active, or Inactive.');
    }

    try {
        const result = await new sql.Request()
            .input('ProductID', sql.Int, productID)
            .input('UserID', sql.Int, req.user.userID)
            .input('Status', sql.NVarChar(20), status)
            .query(`
                UPDATE p
                SET p.Status = @Status, p.UpdatedAt = SYSDATETIME()
                OUTPUT INSERTED.ProductID, INSERTED.ProductName, INSERTED.Status, INSERTED.UpdatedAt
                FROM Products p
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                WHERE p.ProductID = @ProductID AND sp.UserID = @UserID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Product not found or you do not own this product.');
        }

        return sendSuccess(res, 200, `Product status updated to ${status}.`, result.recordset[0]);
    } catch (error) {
        console.error('Update product status error:', error.message);
        return sendError(res, 500, 'Unable to update product status.');
    }
};

// DELETE /api/sellers/products/:productId (safe archive if ordered, full delete otherwise)
const deleteProduct = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    if (!productID) {
        return sendError(res, 400, 'Invalid product ID.');
    }

    let tx;
    try {
        tx = await beginTransaction();

        const ownRes = await tx.request()
            .input('ProductID', sql.Int, productID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT p.ProductID, p.ProductName
                FROM Products p
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                WHERE p.ProductID = @ProductID AND sp.UserID = @UserID
            `);

        if (ownRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Product not found or you do not own this product.');
        }

        const refsRes = await tx.request()
            .input('ProductID', sql.Int, productID)
            .query(`
                SELECT
                    (SELECT COUNT(*) FROM OrderItems WHERE ProductID = @ProductID) AS OrderRefs,
                    (SELECT COUNT(*) FROM Reviews WHERE ProductID = @ProductID) AS ReviewRefs
            `);

        const { OrderRefs, ReviewRefs } = refsRes.recordset[0];
        if (OrderRefs > 0 || ReviewRefs > 0) {
            await tx.request()
                .input('ProductID', sql.Int, productID)
                .query(`
                    UPDATE Products
                    SET Status = 'Inactive', UpdatedAt = SYSDATETIME()
                    WHERE ProductID = @ProductID
                `);
            await tx.commit();
            return sendSuccess(res, 200, 'Product has order/review history, so it was safely archived (set to Inactive).', {
                productID,
                archived: true,
                status: 'Inactive'
            });
        }

        const imgsRes = await tx.request()
            .input('ProductID', sql.Int, productID)
            .query('SELECT ImageURL FROM ProductImages WHERE ProductID = @ProductID');

        await tx.request().input('ProductID', sql.Int, productID).query(`
            DELETE FROM CartItems WHERE ProductID = @ProductID;
            DELETE FROM WishlistItems WHERE ProductID = @ProductID;
            DELETE FROM StockMovements WHERE ProductID = @ProductID;
            DELETE FROM Inventory WHERE ProductID = @ProductID;
            DELETE FROM ProductImages WHERE ProductID = @ProductID;
            DELETE FROM Products WHERE ProductID = @ProductID;
        `);

        await tx.commit();

        for (const img of imgsRes.recordset) {
            safeUnlinkByUrl(img.ImageURL, 'products');
        }

        return sendSuccess(res, 200, 'Product deleted successfully.', {
            productID,
            archived: false
        });
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Delete product error:', error.message);
        return sendError(res, 500, 'Unable to delete product.');
    }
};

// Shared public product list query builder
const queryPublicProducts = async ({ whereExtra = '', params = [], orderBy = 'p.CreatedAt DESC', page = 1, limit = 20 }) => {
    const offset = (page - 1) * limit;
    const countReq = new sql.Request();
    const dataReq = new sql.Request()
        .input('Offset', sql.Int, offset)
        .input('Limit', sql.Int, limit);

    for (const p of params) {
        countReq.input(p.name, p.type, p.value);
        dataReq.input(p.name, p.type, p.value);
    }

    const baseWhere = `
        WHERE p.Status = 'Active'
          AND s.IsActive = 1
          AND sp.IsSuspended = 0
          AND c.IsActive = 1
          ${whereExtra}
    `;

    const countRes = await countReq.query(`
        SELECT COUNT(*) AS Total
        FROM Products p
        INNER JOIN Stores s ON p.StoreID = s.StoreID
        INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
        INNER JOIN Categories c ON p.CategoryID = c.CategoryID
        LEFT JOIN Inventory i ON p.ProductID = i.ProductID
        ${baseWhere}
    `);

    const total = countRes.recordset[0].Total;

    const dataRes = await dataReq.query(`
        SELECT
            p.ProductID, p.ProductName, p.Description, p.Brand, p.SKU,
            p.Price, p.DiscountPrice, p.Status, p.IsFeatured, p.Attributes,
            p.CategoryID, c.CategoryName,
            p.StoreID, s.StoreName, s.StoreSlug,
            ISNULL(i.QuantityInStock, 0) AS QuantityInStock,
            ISNULL(i.ReservedQuantity, 0) AS ReservedQuantity,
            ISNULL(i.QuantityInStock, 0) - ISNULL(i.ReservedQuantity, 0) AS AvailableStock,
            (SELECT TOP 1 pi.ImageURL FROM ProductImages pi WHERE pi.ProductID = p.ProductID ORDER BY pi.IsPrimary DESC, pi.DisplayOrder ASC) AS PrimaryImageURL,
            (SELECT AVG(CAST(r.Rating AS FLOAT)) FROM Reviews r WHERE r.ProductID = p.ProductID AND r.Status = 'Approved') AS AverageRating,
            (SELECT COUNT(*) FROM Reviews r WHERE r.ProductID = p.ProductID AND r.Status = 'Approved') AS ReviewCount,
            ISNULL((SELECT SUM(oi.Quantity) FROM OrderItems oi INNER JOIN SellerOrders so ON oi.SellerOrderID = so.SellerOrderID WHERE oi.ProductID = p.ProductID AND so.FulfillmentStatus <> 'Cancelled'), 0) AS TotalSold,
            p.CreatedAt, p.UpdatedAt
        FROM Products p
        INNER JOIN Stores s ON p.StoreID = s.StoreID
        INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
        INNER JOIN Categories c ON p.CategoryID = c.CategoryID
        LEFT JOIN Inventory i ON p.ProductID = i.ProductID
        ${baseWhere}
        ORDER BY ${orderBy}
        OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
    `);

    return {
        products: dataRes.recordset.map(formatProductRow),
        pagination: buildPaginationMeta(total, page, limit)
    };
};

// GET /api/products (Public search, filter, sort, paginate)
const getPublicProducts = async (req, res) => {
    try {
        const { page, limit } = parsePagination(req.query);
        const params = [];
        const filters = [];

        if (typeof req.query.search === 'string' && req.query.search.trim()) {
            filters.push('AND (p.ProductName LIKE @Search OR p.Brand LIKE @Search OR p.Description LIKE @Search)');
            params.push({ name: 'Search', type: sql.NVarChar(200), value: `%${req.query.search.trim()}%` });
        }

        if (typeof req.query.brand === 'string' && req.query.brand.trim()) {
            filters.push('AND p.Brand LIKE @Brand');
            params.push({ name: 'Brand', type: sql.NVarChar(110), value: `%${req.query.brand.trim()}%` });
        }

        if (req.query.categoryId) {
            const catID = parsePositiveInt(req.query.categoryId);
            if (!catID) return sendError(res, 400, 'Invalid categoryId filter.');
            filters.push('AND (p.CategoryID = @CategoryID OR c.ParentCategoryID = @CategoryID)');
            params.push({ name: 'CategoryID', type: sql.Int, value: catID });
        }

        if (req.query.storeId) {
            const storeID = parsePositiveInt(req.query.storeId);
            if (!storeID) return sendError(res, 400, 'Invalid storeId filter.');
            filters.push('AND p.StoreID = @StoreID');
            params.push({ name: 'StoreID', type: sql.Int, value: storeID });
        }

        if (req.query.minPrice !== undefined) {
            const minPrice = Number(req.query.minPrice);
            if (!Number.isFinite(minPrice) || minPrice < 0) {
                return sendError(res, 400, 'Invalid minPrice filter.');
            }
            filters.push('AND COALESCE(p.DiscountPrice, p.Price) >= @MinPrice');
            params.push({ name: 'MinPrice', type: sql.Decimal(12, 2), value: minPrice });
        }

        if (req.query.maxPrice !== undefined) {
            const maxPrice = Number(req.query.maxPrice);
            if (!Number.isFinite(maxPrice) || maxPrice < 0) {
                return sendError(res, 400, 'Invalid maxPrice filter.');
            }
            filters.push('AND COALESCE(p.DiscountPrice, p.Price) <= @MaxPrice');
            params.push({ name: 'MaxPrice', type: sql.Decimal(12, 2), value: maxPrice });
        }

        if (req.query.inStock === 'true') {
            filters.push('AND (ISNULL(i.QuantityInStock, 0) - ISNULL(i.ReservedQuantity, 0)) > 0');
        }

        if (req.query.featured === 'true') {
            filters.push('AND p.IsFeatured = 1');
        }

        const sortMap = {
            price_asc: 'COALESCE(p.DiscountPrice, p.Price) ASC, p.ProductID DESC',
            price_desc: 'COALESCE(p.DiscountPrice, p.Price) DESC, p.ProductID DESC',
            newest: 'p.CreatedAt DESC, p.ProductID DESC',
            popularity: 'TotalSold DESC, ReviewCount DESC, p.CreatedAt DESC'
        };
        const orderBy = sortMap[req.query.sort] || sortMap.newest;

        const data = await queryPublicProducts({
            whereExtra: filters.join(' '),
            params,
            orderBy,
            page,
            limit
        });

        return sendSuccess(res, 200, 'Products retrieved successfully.', data);
    } catch (error) {
        console.error('Get public products error:', error.message);
        return sendError(res, 500, 'Unable to retrieve products.');
    }
};

// GET /api/products/featured
const getFeaturedProducts = async (req, res) => {
    try {
        const { page, limit } = parsePagination(req.query, 12, 50);
        const data = await queryPublicProducts({
            whereExtra: 'AND p.IsFeatured = 1',
            orderBy: 'p.CreatedAt DESC',
            page,
            limit
        });
        return sendSuccess(res, 200, 'Featured products retrieved successfully.', data);
    } catch (error) {
        console.error('Get featured products error:', error.message);
        return sendError(res, 500, 'Unable to retrieve featured products.');
    }
};

// GET /api/products/new-arrivals
const getNewArrivals = async (req, res) => {
    try {
        const { page, limit } = parsePagination(req.query, 12, 50);
        const data = await queryPublicProducts({
            orderBy: 'p.CreatedAt DESC, p.ProductID DESC',
            page,
            limit
        });
        return sendSuccess(res, 200, 'New arrivals retrieved successfully.', data);
    } catch (error) {
        console.error('Get new arrivals error:', error.message);
        return sendError(res, 500, 'Unable to retrieve new arrivals.');
    }
};

// GET /api/products/best-sellers
const getBestSellers = async (req, res) => {
    try {
        const { page, limit } = parsePagination(req.query, 12, 50);
        const data = await queryPublicProducts({
            orderBy: 'TotalSold DESC, ReviewCount DESC, p.CreatedAt DESC',
            page,
            limit
        });
        return sendSuccess(res, 200, 'Best-selling products retrieved successfully.', data);
    } catch (error) {
        console.error('Get best sellers error:', error.message);
        return sendError(res, 500, 'Unable to retrieve best-selling products.');
    }
};

// GET /api/products/:productId (Public details; owner/admin can view Draft/Inactive)
const getProductById = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    if (!productID) {
        return sendError(res, 400, 'Invalid product ID.');
    }

    try {
        const result = await new sql.Request()
            .input('ProductID', sql.Int, productID)
            .query(`
                SELECT
                    p.ProductID, p.StoreID, p.CategoryID, p.ProductName, p.Description,
                    p.Brand, p.SKU, p.Price, p.DiscountPrice, p.Status, p.IsFeatured, p.Attributes,
                    p.CreatedAt, p.UpdatedAt,
                    c.CategoryName, c.IsActive AS CategoryIsActive,
                    s.StoreName, s.StoreSlug, s.LogoURL AS StoreLogoURL, s.IsActive AS StoreIsActive,
                    sp.UserID AS OwnerUserID, sp.IsSuspended AS SellerIsSuspended,
                    ISNULL(i.QuantityInStock, 0) AS QuantityInStock,
                    ISNULL(i.ReservedQuantity, 0) AS ReservedQuantity,
                    ISNULL(i.ReorderLevel, 5) AS ReorderLevel,
                    ISNULL(i.QuantityInStock, 0) - ISNULL(i.ReservedQuantity, 0) AS AvailableStock,
                    (SELECT AVG(CAST(r.Rating AS FLOAT)) FROM Reviews r WHERE r.ProductID = p.ProductID AND r.Status = 'Approved') AS AverageRating,
                    (SELECT COUNT(*) FROM Reviews r WHERE r.ProductID = p.ProductID AND r.Status = 'Approved') AS ReviewCount
                FROM Products p
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                INNER JOIN Categories c ON p.CategoryID = c.CategoryID
                LEFT JOIN Inventory i ON p.ProductID = i.ProductID
                WHERE p.ProductID = @ProductID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Product not found.');
        }

        const row = result.recordset[0];
        const isOwner = req.user && req.user.userID === row.OwnerUserID;
        const isAdmin = req.user && req.user.roles?.includes('Admin');
        const isPubliclyVisible =
            row.Status === 'Active' &&
            Boolean(row.StoreIsActive) &&
            !row.SellerIsSuspended &&
            Boolean(row.CategoryIsActive);

        if (!isPubliclyVisible && !isOwner && !isAdmin) {
            return sendError(res, 404, 'Product not found.');
        }

        const imagesRes = await new sql.Request()
            .input('ProductID', sql.Int, productID)
            .query(`
                SELECT ImageID, ProductID, ImageURL, IsPrimary, DisplayOrder, CreatedAt
                FROM ProductImages
                WHERE ProductID = @ProductID
                ORDER BY IsPrimary DESC, DisplayOrder ASC
            `);

        const { OwnerUserID, SellerIsSuspended, CategoryIsActive, StoreIsActive, ...publicFields } = row;
        const product = formatProductRow(publicFields);
        product.images = imagesRes.recordset;

        return sendSuccess(res, 200, 'Product retrieved successfully.', product);
    } catch (error) {
        console.error('Get product by id error:', error.message);
        return sendError(res, 500, 'Unable to retrieve product.');
    }
};

// GET /api/products/:productId/related
const getRelatedProducts = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    if (!productID) {
        return sendError(res, 400, 'Invalid product ID.');
    }

    try {
        const refRes = await new sql.Request()
            .input('ProductID', sql.Int, productID)
            .query('SELECT CategoryID, Brand FROM Products WHERE ProductID = @ProductID');

        if (refRes.recordset.length === 0) {
            return sendError(res, 404, 'Product not found.');
        }

        const { CategoryID, Brand } = refRes.recordset[0];
        const limit = Math.min(parsePositiveInt(req.query.limit) || 8, 24);

        const data = await queryPublicProducts({
            whereExtra: 'AND p.ProductID <> @ExcludeID AND (p.CategoryID = @CategoryID OR (@Brand IS NOT NULL AND p.Brand = @Brand))',
            params: [
                { name: 'ExcludeID', type: sql.Int, value: productID },
                { name: 'CategoryID', type: sql.Int, value: CategoryID },
                { name: 'Brand', type: sql.NVarChar(100), value: Brand || null }
            ],
            orderBy: 'CASE WHEN p.CategoryID = @CategoryID THEN 0 ELSE 1 END, p.CreatedAt DESC',
            page: 1,
            limit
        });

        return sendSuccess(res, 200, 'Related products retrieved successfully.', data.products);
    } catch (error) {
        console.error('Get related products error:', error.message);
        return sendError(res, 500, 'Unable to retrieve related products.');
    }
};

module.exports = {
    createProduct,
    getMyProducts,
    updateProduct,
    updateProductStatus,
    deleteProduct,
    getPublicProducts,
    getFeaturedProducts,
    getNewArrivals,
    getBestSellers,
    getProductById,
    getRelatedProducts
};
