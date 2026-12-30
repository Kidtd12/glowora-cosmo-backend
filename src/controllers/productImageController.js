const { sql, beginTransaction } = require('../config/database');
const { sendSuccess, sendError, parsePositiveInt } = require('../utils/response');
const {
    validateUploadedImageFiles,
    cleanupFiles,
    safeUnlinkByUrl
} = require('../utils/fileValidation');

const MAX_IMAGES_PER_PRODUCT = Number(process.env.MAX_IMAGES_PER_PRODUCT) || 8;

// POST /api/sellers/products/:productId/images
const uploadProductImages = async (req, res) => {
    const uploadedFiles = req.files || [];
    const productID = parsePositiveInt(req.params.productId);

    if (!productID) {
        cleanupFiles(uploadedFiles);
        return sendError(res, 400, 'Invalid product ID.');
    }

    if (uploadedFiles.length === 0) {
        return sendError(res, 400, 'Please select at least one image.');
    }

    // Validate real file contents (magic bytes), not just MIME header
    const contentCheck = validateUploadedImageFiles(uploadedFiles);
    if (!contentCheck.valid) {
        cleanupFiles(uploadedFiles);
        return sendError(
            res,
            400,
            'One or more uploaded files are not valid JPEG, PNG, or WebP images.',
            contentCheck.invalidFiles
        );
    }

    let tx;
    try {
        tx = await beginTransaction();

        const productResult = await tx.request()
            .input('ProductID', sql.Int, productID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT p.ProductID
                FROM Products p
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                WHERE p.ProductID = @ProductID AND sp.UserID = @UserID
            `);

        if (productResult.recordset.length === 0) {
            await tx.rollback();
            cleanupFiles(uploadedFiles);
            return sendError(res, 404, 'Product not found or you do not own this product.');
        }

        const countResult = await tx.request()
            .input('ProductID', sql.Int, productID)
            .query(`
                SELECT COUNT(*) AS ImageCount, ISNULL(MAX(DisplayOrder), -1) AS MaxOrder
                FROM ProductImages WITH (UPDLOCK, HOLDLOCK)
                WHERE ProductID = @ProductID
            `);

        const { ImageCount: imageCount, MaxOrder: maxOrder } = countResult.recordset[0];

        if (imageCount + uploadedFiles.length > MAX_IMAGES_PER_PRODUCT) {
            await tx.rollback();
            cleanupFiles(uploadedFiles);
            return sendError(
                res,
                400,
                `Maximum of ${MAX_IMAGES_PER_PRODUCT} images allowed per product. Currently has ${imageCount}.`
            );
        }

        const savedImages = [];
        for (let i = 0; i < uploadedFiles.length; i++) {
            const file = uploadedFiles[i];
            const imageURL = `/uploads/products/${file.filename}`;
            const isPrimary = imageCount === 0 && i === 0;
            const displayOrder = maxOrder + 1 + i;

            const result = await tx.request()
                .input('ProductID', sql.Int, productID)
                .input('ImageURL', sql.NVarChar(500), imageURL)
                .input('IsPrimary', sql.Bit, isPrimary)
                .input('DisplayOrder', sql.Int, displayOrder)
                .query(`
                    INSERT INTO ProductImages (ProductID, ImageURL, IsPrimary, DisplayOrder)
                    OUTPUT INSERTED.ImageID, INSERTED.ProductID, INSERTED.ImageURL,
                           INSERTED.IsPrimary, INSERTED.DisplayOrder, INSERTED.CreatedAt
                    VALUES (@ProductID, @ImageURL, @IsPrimary, @DisplayOrder)
                `);

            savedImages.push(result.recordset[0]);
        }

        await tx.commit();

        return sendSuccess(
            res,
            201,
            'Product images uploaded successfully.',
            savedImages,
            { count: savedImages.length, images: savedImages }
        );
    } catch (error) {
        if (tx) await tx.rollback();
        cleanupFiles(uploadedFiles);
        console.error('Upload product images error:', error.message);
        return sendError(res, 500, 'Unable to upload product images.');
    }
};

// GET /api/products/:productId/images (Public)
const getProductImages = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    if (!productID) {
        return sendError(res, 400, 'Invalid product ID.');
    }

    try {
        const result = await new sql.Request()
            .input('ProductID', sql.Int, productID)
            .query(`
                SELECT ImageID, ProductID, ImageURL, IsPrimary, DisplayOrder, CreatedAt
                FROM ProductImages
                WHERE ProductID = @ProductID
                ORDER BY IsPrimary DESC, DisplayOrder ASC, ImageID ASC
            `);

        return sendSuccess(
            res,
            200,
            'Product images retrieved successfully.',
            result.recordset,
            { count: result.recordset.length, images: result.recordset }
        );
    } catch (error) {
        console.error('Get product images error:', error.message);
        return sendError(res, 500, 'Unable to retrieve product images.');
    }
};

// PATCH /api/sellers/products/:productId/images/:imageId/primary
const setPrimaryImage = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    const imageID = parsePositiveInt(req.params.imageId);
    if (!productID || !imageID) {
        return sendError(res, 400, 'Invalid product or image ID.');
    }

    let tx;
    try {
        tx = await beginTransaction();

        const ownRes = await tx.request()
            .input('ProductID', sql.Int, productID)
            .input('ImageID', sql.Int, imageID)
            .input('UserID', sql.Int, req.user.userID)
            .query(`
                SELECT pi.ImageID
                FROM ProductImages pi
                INNER JOIN Products p ON pi.ProductID = p.ProductID
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                WHERE pi.ImageID = @ImageID AND pi.ProductID = @ProductID AND sp.UserID = @UserID
            `);

        if (ownRes.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Image not found or you do not own this product.');
        }

        await tx.request()
            .input('ProductID', sql.Int, productID)
            .input('ImageID', sql.Int, imageID)
            .query(`
                UPDATE ProductImages SET IsPrimary = 0 WHERE ProductID = @ProductID;
                UPDATE ProductImages SET IsPrimary = 1 WHERE ImageID = @ImageID AND ProductID = @ProductID;
            `);

        const updatedRes = await tx.request()
            .input('ProductID', sql.Int, productID)
            .query(`
                SELECT ImageID, ProductID, ImageURL, IsPrimary, DisplayOrder, CreatedAt
                FROM ProductImages
                WHERE ProductID = @ProductID
                ORDER BY IsPrimary DESC, DisplayOrder ASC, ImageID ASC
            `);

        await tx.commit();
        return sendSuccess(res, 200, 'Primary image updated successfully.', updatedRes.recordset, {
            images: updatedRes.recordset
        });
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Set primary image error:', error.message);
        return sendError(res, 500, 'Unable to update primary image.');
    }
};

// PATCH /api/sellers/products/:productId/images/reorder
const reorderProductImages = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    if (!productID) {
        return sendError(res, 400, 'Invalid product ID.');
    }

    const orderList = req.body?.imageIDs;
    if (!Array.isArray(orderList) || orderList.length === 0 || !orderList.every((id) => parsePositiveInt(id))) {
        return sendError(res, 400, 'Provide a non-empty array of valid imageIDs.');
    }

    let tx;
    try {
        tx = await beginTransaction();

        const ownRes = await tx.request()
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
            await tx.rollback();
            return sendError(res, 404, 'Product not found or you do not own this product.');
        }

        for (let i = 0; i < orderList.length; i++) {
            await tx.request()
                .input('ProductID', sql.Int, productID)
                .input('ImageID', sql.Int, Number(orderList[i]))
                .input('DisplayOrder', sql.Int, i)
                .query(`
                    UPDATE ProductImages
                    SET DisplayOrder = @DisplayOrder
                    WHERE ProductID = @ProductID AND ImageID = @ImageID
                `);
        }

        const updatedRes = await tx.request()
            .input('ProductID', sql.Int, productID)
            .query(`
                SELECT ImageID, ProductID, ImageURL, IsPrimary, DisplayOrder, CreatedAt
                FROM ProductImages
                WHERE ProductID = @ProductID
                ORDER BY IsPrimary DESC, DisplayOrder ASC, ImageID ASC
            `);

        await tx.commit();
        return sendSuccess(res, 200, 'Image display order updated successfully.', updatedRes.recordset, {
            images: updatedRes.recordset
        });
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Reorder images error:', error.message);
        return sendError(res, 500, 'Unable to reorder images.');
    }
};

// DELETE /api/sellers/products/:productId/images/:imageId
const deleteProductImage = async (req, res) => {
    const productID = parsePositiveInt(req.params.productId);
    const imageID = parsePositiveInt(req.params.imageId);

    if (!productID || !imageID) {
        return sendError(res, 400, 'Invalid product or image ID.');
    }

    let tx;
    try {
        tx = await beginTransaction();

        const result = await tx.request()
            .input('UserID', sql.Int, req.user.userID)
            .input('ProductID', sql.Int, productID)
            .input('ImageID', sql.Int, imageID)
            .query(`
                SELECT pi.ImageID, pi.ImageURL, pi.IsPrimary
                FROM ProductImages pi
                INNER JOIN Products p ON pi.ProductID = p.ProductID
                INNER JOIN Stores s ON p.StoreID = s.StoreID
                INNER JOIN SellerProfiles sp ON s.SellerID = sp.SellerID
                WHERE pi.ImageID = @ImageID
                  AND pi.ProductID = @ProductID
                  AND sp.UserID = @UserID
            `);

        if (result.recordset.length === 0) {
            await tx.rollback();
            return sendError(res, 404, 'Image not found or you do not own this product.');
        }

        const image = result.recordset[0];

        await tx.request()
            .input('ImageID', sql.Int, imageID)
            .input('ProductID', sql.Int, productID)
            .query('DELETE FROM ProductImages WHERE ImageID = @ImageID AND ProductID = @ProductID');

        if (image.IsPrimary) {
            await tx.request()
                .input('ProductID', sql.Int, productID)
                .query(`
                    UPDATE ProductImages SET IsPrimary = 0 WHERE ProductID = @ProductID;
                    UPDATE ProductImages
                    SET IsPrimary = 1
                    WHERE ImageID = (
                        SELECT TOP 1 ImageID
                        FROM ProductImages
                        WHERE ProductID = @ProductID
                        ORDER BY DisplayOrder ASC, ImageID ASC
                    );
                `);
        }

        await tx.commit();

        // Remove physical file safely only after DB commit succeeds
        safeUnlinkByUrl(image.ImageURL, 'products');

        return sendSuccess(res, 200, 'Product image deleted successfully.');
    } catch (error) {
        if (tx) await tx.rollback();
        console.error('Delete product image error:', error.message);
        return sendError(res, 500, 'Unable to delete product image.');
    }
};

module.exports = {
    uploadProductImages,
    getProductImages,
    setPrimaryImage,
    reorderProductImages,
    deleteProductImage
};
