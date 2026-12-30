const { z } = require('zod');
const { sql } = require('../config/database');
const { sendSuccess, sendError, parsePositiveInt, parsePagination, buildPaginationMeta } = require('../utils/response');
const { toSlug, isSafeUrl } = require('../utils/slug');
const { validateUploadedImageFiles, safeUnlink, safeUnlinkByUrl } = require('../utils/fileValidation');
const { logActivity } = require('../utils/activityLogger');

const createStoreSchema = z.object({
    storeName: z.string().trim().min(2, 'Store name must contain at least 2 characters.').max(150),
    description: z.string().trim().max(500).optional().nullable(),
    logoURL: z.string().trim().max(500).refine(isSafeUrl, 'Invalid logo URL.').optional().nullable(),
    bannerURL: z.string().trim().max(500).refine(isSafeUrl, 'Invalid banner URL.').optional().nullable(),
    contactEmail: z.string().trim().email('Invalid contact email.').max(150).optional().nullable(),
    contactPhone: z.string().trim().min(7).max(30).optional().nullable()
});

const updateStoreSchema = z.object({
    storeName: z.string().trim().min(2).max(150).optional(),
    description: z.string().trim().max(500).optional().nullable(),
    logoURL: z.string().trim().max(500).refine(isSafeUrl, 'Invalid logo URL.').optional().nullable(),
    bannerURL: z.string().trim().max(500).refine(isSafeUrl, 'Invalid banner URL.').optional().nullable(),
    contactEmail: z.string().trim().email('Invalid contact email.').max(150).optional().nullable(),
    contactPhone: z.string().trim().min(7).max(30).optional().nullable(),
    isActive: z.boolean().optional()
}).refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update.'
});

// POST /api/sellers/store
const createStore = async (req, res) => {
    const validation = createStoreSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid store information.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const userID = req.user.userID;
    const { storeName, description, logoURL, bannerURL, contactEmail, contactPhone } = validation.data;
    const storeSlug = toSlug(storeName);

    if (!storeSlug) {
        return sendError(res, 400, 'Please provide a valid store name.');
    }

    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, userID)
            .input('StoreName', sql.NVarChar(150), storeName)
            .input('StoreSlug', sql.NVarChar(170), storeSlug)
            .input('Description', sql.NVarChar(500), description || null)
            .input('LogoURL', sql.NVarChar(500), logoURL || null)
            .input('BannerURL', sql.NVarChar(500), bannerURL || null)
            .input('ContactEmail', sql.NVarChar(150), contactEmail || null)
            .input('ContactPhone', sql.NVarChar(30), contactPhone || null)
            .query(`
                IF NOT EXISTS (SELECT 1 FROM SellerProfiles WHERE UserID = @UserID)
                    SELECT 'NOT_APPROVED' AS Result;
                ELSE IF EXISTS (
                    SELECT 1 FROM Stores s
                    INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                    WHERE sp.UserID = @UserID
                )
                    SELECT 'STORE_EXISTS' AS Result;
                ELSE
                BEGIN
                    INSERT INTO Stores (
                        SellerID, StoreName, StoreSlug, Description, LogoURL, BannerURL, ContactEmail, ContactPhone
                    )
                    OUTPUT
                        INSERTED.StoreID, INSERTED.SellerID, INSERTED.StoreName, INSERTED.StoreSlug,
                        INSERTED.Description, INSERTED.LogoURL, INSERTED.BannerURL,
                        INSERTED.ContactEmail, INSERTED.ContactPhone, INSERTED.IsActive, INSERTED.CreatedAt
                    SELECT SellerID, @StoreName, @StoreSlug, @Description, @LogoURL, @BannerURL, @ContactEmail, @ContactPhone
                    FROM SellerProfiles
                    WHERE UserID = @UserID;
                END;
            `);

        const row = result.recordset[0];
        if (row?.Result === 'NOT_APPROVED') {
            return sendError(res, 403, 'You must be an approved seller to create a store.');
        }
        if (row?.Result === 'STORE_EXISTS') {
            return sendError(res, 409, 'You already have a store.');
        }

        await logActivity({
            userID,
            action: 'STORE_CREATED',
            entityType: 'Store',
            entityID: row.StoreID,
            details: `Created store "${storeName}"`,
            ipAddress: req.ip
        });

        return sendSuccess(res, 201, 'Your store has been created successfully!', row, { store: row });
    } catch (error) {
        if (error.number === 2627 || error.number === 2601) {
            return sendError(res, 409, 'This store URL or store already exists.');
        }
        console.error('Create store error:', error.message);
        return sendError(res, 500, 'Unable to create your store.');
    }
};

// GET /api/sellers/store
const getMyStore = async (req, res) => {
    try {
        const result = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT
                    s.StoreID, s.SellerID, s.StoreName, s.StoreSlug, s.Description,
                    s.LogoURL, s.BannerURL, s.ContactEmail, s.ContactPhone,
                    s.IsActive, s.CreatedAt, s.UpdatedAt,
                    (SELECT COUNT(*) FROM Products p WHERE p.StoreID = s.StoreID) AS TotalProducts,
                    (SELECT COUNT(*) FROM Products p WHERE p.StoreID = s.StoreID AND p.Status = 'Active') AS ActiveProducts
                FROM Stores s
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                WHERE sp.UserID = @UserID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Store not found. Please create your store first.');
        }

        return sendSuccess(res, 200, 'Store retrieved successfully.', result.recordset[0], { store: result.recordset[0] });
    } catch (error) {
        console.error('Get my store error:', error.message);
        return sendError(res, 500, 'Unable to retrieve your store.');
    }
};

// PUT /api/sellers/store
const updateMyStore = async (req, res) => {
    const validation = updateStoreSchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid store update data.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const data = validation.data;
    try {
        const existing = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT s.StoreID
                FROM Stores s
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                WHERE sp.UserID = @UserID
            `);

        if (existing.recordset.length === 0) {
            return sendError(res, 404, 'Store not found.');
        }

        const storeID = existing.recordset[0].StoreID;
        const request = new sql.Request().input('StoreID', sql.Int, storeID);
        const sets = ['UpdatedAt = SYSDATETIME()'];

        if (data.storeName !== undefined) {
            const newSlug = toSlug(data.storeName);
            if (!newSlug) {
                return sendError(res, 400, 'Invalid store name.');
            }
            request.input('StoreName', sql.NVarChar(150), data.storeName);
            request.input('StoreSlug', sql.NVarChar(170), newSlug);
            sets.push('StoreName = @StoreName', 'StoreSlug = @StoreSlug');
        }
        if (data.description !== undefined) {
            request.input('Description', sql.NVarChar(500), data.description);
            sets.push('Description = @Description');
        }
        if (data.logoURL !== undefined) {
            request.input('LogoURL', sql.NVarChar(500), data.logoURL);
            sets.push('LogoURL = @LogoURL');
        }
        if (data.bannerURL !== undefined) {
            request.input('BannerURL', sql.NVarChar(500), data.bannerURL);
            sets.push('BannerURL = @BannerURL');
        }
        if (data.contactEmail !== undefined) {
            request.input('ContactEmail', sql.NVarChar(150), data.contactEmail);
            sets.push('ContactEmail = @ContactEmail');
        }
        if (data.contactPhone !== undefined) {
            request.input('ContactPhone', sql.NVarChar(30), data.contactPhone);
            sets.push('ContactPhone = @ContactPhone');
        }
        if (data.isActive !== undefined) {
            request.input('IsActive', sql.Bit, data.isActive);
            sets.push('IsActive = @IsActive');
        }

        const result = await request.query(`
            UPDATE Stores
            SET ${sets.join(', ')}
            OUTPUT INSERTED.*
            WHERE StoreID = @StoreID
        `);

        return sendSuccess(res, 200, 'Store updated successfully.', result.recordset[0], { store: result.recordset[0] });
    } catch (error) {
        if (error.number === 2627 || error.number === 2601) {
            return sendError(res, 409, 'This store URL is already taken by another store.');
        }
        console.error('Update store error:', error.message);
        return sendError(res, 500, 'Unable to update store.');
    }
};

// Helper for uploading store logo / banner
const uploadStoreAsset = (columnName, urlPrefix) => async (req, res) => {
    const file = req.file;
    if (!file) {
        return sendError(res, 400, 'Please upload a valid image file.');
    }

    const check = validateUploadedImageFiles([file]);
    if (!check.valid) {
        safeUnlink(file.path);
        return sendError(res, 400, 'Invalid image file content. Only real JPEG, PNG, or WebP images are allowed.');
    }

    try {
        const existing = await new sql.Request()
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT s.StoreID, s.${columnName} AS OldURL
                FROM Stores s
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                WHERE sp.UserID = @UserID
            `);

        if (existing.recordset.length === 0) {
            safeUnlink(file.path);
            return sendError(res, 404, 'Store not found.');
        }

        const { StoreID: storeID, OldURL: oldURL } = existing.recordset[0];
        const newURL = `/uploads/stores/${file.filename}`;

        const result = await new sql.Request()
            .input('StoreID', sql.Int, storeID)
            .input('NewURL', sql.NVarChar(500), newURL)
            .query(`
                UPDATE Stores
                SET ${columnName} = @NewURL, UpdatedAt = SYSDATETIME()
                OUTPUT INSERTED.*
                WHERE StoreID = @StoreID
            `);

        if (oldURL && oldURL.startsWith('/uploads/stores/')) {
            safeUnlinkByUrl(oldURL, 'stores');
        }

        return sendSuccess(res, 200, `Store ${urlPrefix} updated successfully.`, result.recordset[0]);
    } catch (error) {
        safeUnlink(file.path);
        console.error(`Upload store ${urlPrefix} error:`, error.message);
        return sendError(res, 500, `Unable to update store ${urlPrefix}.`);
    }
};

// GET /api/stores (Public)
const getPublicStores = async (req, res) => {
    try {
        const { page, limit, offset } = parsePagination(req.query);
        const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

        const countReq = new sql.Request();
        const dataReq = new sql.Request()
            .input('Offset', sql.Int, offset)
            .input('Limit', sql.Int, limit);

        let where = 'WHERE s.IsActive = 1 AND sp.IsSuspended = 0';
        if (search) {
            where += ' AND (s.StoreName LIKE @Search OR s.Description LIKE @Search)';
            countReq.input('Search', sql.NVarChar(160), `%${search}%`);
            dataReq.input('Search', sql.NVarChar(160), `%${search}%`);
        }

        const countRes = await countReq.query(`
            SELECT COUNT(*) AS Total
            FROM Stores s
            INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
            ${where}
        `);

        const total = countRes.recordset[0].Total;

        const dataRes = await dataReq.query(`
            SELECT
                s.StoreID, s.StoreName, s.StoreSlug, s.Description,
                s.LogoURL, s.BannerURL, s.ContactEmail, s.ContactPhone, s.CreatedAt,
                (SELECT COUNT(*) FROM Products p WHERE p.StoreID = s.StoreID AND p.Status = 'Active') AS ProductCount
            FROM Stores s
            INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
            ${where}
            ORDER BY s.CreatedAt DESC
            OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
        `);

        return sendSuccess(res, 200, 'Stores retrieved successfully.', {
            stores: dataRes.recordset,
            pagination: buildPaginationMeta(total, page, limit)
        });
    } catch (error) {
        console.error('Get public stores error:', error.message);
        return sendError(res, 500, 'Unable to retrieve stores.');
    }
};

// GET /api/stores/:identifier (Public - accepts StoreID or StoreSlug)
const getPublicStoreByIdentifier = async (req, res) => {
    try {
        const raw = req.params.identifier;
        const numericID = parsePositiveInt(raw);
        const request = new sql.Request();
        let where;

        if (numericID) {
            request.input('StoreID', sql.Int, numericID);
            where = 's.StoreID = @StoreID';
        } else {
            request.input('StoreSlug', sql.NVarChar(170), raw.toLowerCase().trim());
            where = 's.StoreSlug = @StoreSlug';
        }

        const result = await request.query(`
            SELECT
                s.StoreID, s.StoreName, s.StoreSlug, s.Description,
                s.LogoURL, s.BannerURL, s.ContactEmail, s.ContactPhone, s.CreatedAt,
                (SELECT COUNT(*) FROM Products p WHERE p.StoreID = s.StoreID AND p.Status = 'Active') AS ProductCount
            FROM Stores s
            INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
            WHERE ${where} AND s.IsActive = 1 AND sp.IsSuspended = 0
        `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Store not found.');
        }

        return sendSuccess(res, 200, 'Store retrieved successfully.', result.recordset[0]);
    } catch (error) {
        console.error('Get store by identifier error:', error.message);
        return sendError(res, 500, 'Unable to retrieve store.');
    }
};

// GET /api/stores/:identifier/products (Public)
const getStoreProducts = async (req, res) => {
    try {
        const raw = req.params.identifier;
        const numericID = parsePositiveInt(raw);
        const storeReq = new sql.Request();
        let storeWhere;
        if (numericID) {
            storeReq.input('StoreID', sql.Int, numericID);
            storeWhere = 's.StoreID = @StoreID';
        } else {
            storeReq.input('StoreSlug', sql.NVarChar(170), raw.toLowerCase().trim());
            storeWhere = 's.StoreSlug = @StoreSlug';
        }

        const storeRes = await storeReq.query(`
            SELECT s.StoreID, s.StoreName, s.StoreSlug
            FROM Stores s
            INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
            WHERE ${storeWhere} AND s.IsActive = 1 AND sp.IsSuspended = 0
        `);

        if (storeRes.recordset.length === 0) {
            return sendError(res, 404, 'Store not found.');
        }

        const storeID = storeRes.recordset[0].StoreID;
        const { page, limit, offset } = parsePagination(req.query);

        const countRes = await new sql.Request()
            .input('StoreID', sql.Int, storeID)
            .query(`SELECT COUNT(*) AS Total FROM Products WHERE StoreID = @StoreID AND Status = 'Active'`);

        const total = countRes.recordset[0].Total;

        const productsRes = await new sql.Request()
            .input('StoreID', sql.Int, storeID)
            .input('Offset', sql.Int, offset)
            .input('Limit', sql.Int, limit)
            .query(`
                SELECT
                    p.ProductID, p.ProductName, p.Brand, p.SKU, p.Price, p.DiscountPrice,
                    p.IsFeatured, p.CategoryID, c.CategoryName,
                    ISNULL(i.QuantityInStock, 0) - ISNULL(i.ReservedQuantity, 0) AS AvailableStock,
                    (SELECT TOP 1 pi.ImageURL FROM ProductImages pi WHERE pi.ProductID = p.ProductID ORDER BY pi.IsPrimary DESC, pi.DisplayOrder ASC) AS PrimaryImageURL,
                    (SELECT AVG(CAST(r.Rating AS FLOAT)) FROM Reviews r WHERE r.ProductID = p.ProductID AND r.Status = 'Approved') AS AverageRating,
                    (SELECT COUNT(*) FROM Reviews r WHERE r.ProductID = p.ProductID AND r.Status = 'Approved') AS ReviewCount,
                    p.CreatedAt
                FROM Products p
                INNER JOIN Categories c ON p.CategoryID = c.CategoryID
                LEFT JOIN Inventory i ON p.ProductID = i.ProductID
                WHERE p.StoreID = @StoreID AND p.Status = 'Active'
                ORDER BY p.CreatedAt DESC
                OFFSET @Offset ROWS FETCH NEXT @Limit ROWS ONLY
            `);

        return sendSuccess(res, 200, 'Store products retrieved successfully.', {
            store: storeRes.recordset[0],
            products: productsRes.recordset,
            pagination: buildPaginationMeta(total, page, limit)
        });
    } catch (error) {
        console.error('Get store products error:', error.message);
        return sendError(res, 500, 'Unable to retrieve store products.');
    }
};

module.exports = {
    createStore,
    getMyStore,
    updateMyStore,
    uploadStoreLogoController: uploadStoreAsset('LogoURL', 'logo'),
    uploadStoreBannerController: uploadStoreAsset('BannerURL', 'banner'),
    getPublicStores,
    getPublicStoreByIdentifier,
    getStoreProducts
};
