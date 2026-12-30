const { z } = require('zod');
const { sql } = require('../config/database');
const { sendSuccess, sendError, parsePositiveInt } = require('../utils/response');
const { logActivity } = require('../utils/activityLogger');

const categorySchema = z.object({
    categoryName: z.string().trim().min(2, 'Category name must be at least 2 characters.').max(100),
    description: z.string().trim().max(300).optional().nullable(),
    parentCategoryID: z.number().int().positive().optional().nullable(),
    isActive: z.boolean().optional()
});

// Build nested tree from flat categories list
const buildCategoryTree = (categories) => {
    const map = new Map();
    const roots = [];

    for (const cat of categories) {
        map.set(cat.CategoryID, { ...cat, children: [] });
    }
    for (const cat of categories) {
        const node = map.get(cat.CategoryID);
        if (cat.ParentCategoryID && map.has(cat.ParentCategoryID)) {
            map.get(cat.ParentCategoryID).children.push(node);
        } else {
            roots.push(node);
        }
    }
    return roots;
};

// GET /api/categories (Public - active categories)
const getCategories = async (req, res) => {
    try {
        const includeInactive =
            req.query.includeInactive === 'true' &&
            req.user?.roles?.includes('Admin');
        const asTree = req.query.tree === 'true';

        const whereClause = includeInactive ? '' : 'WHERE c.IsActive = 1';

        const result = await new sql.Request().query(`
            SELECT
                c.CategoryID,
                c.CategoryName,
                c.Description,
                c.ParentCategoryID,
                p.CategoryName AS ParentCategoryName,
                c.IsActive,
                c.CreatedAt,
                c.UpdatedAt,
                (SELECT COUNT(*) FROM Products pr WHERE pr.CategoryID = c.CategoryID AND pr.Status = 'Active') AS ActiveProductCount
            FROM Categories c
            LEFT JOIN Categories p ON c.ParentCategoryID = p.CategoryID
            ${whereClause}
            ORDER BY c.ParentCategoryID ASC, c.CategoryName ASC
        `);

        const categories = asTree ? buildCategoryTree(result.recordset) : result.recordset;

        return sendSuccess(res, 200, 'Categories retrieved successfully.', categories, {
            count: result.recordset.length,
            categories
        });
    } catch (error) {
        console.error('Get categories error:', error.message);
        return sendError(res, 500, 'Unable to retrieve categories.');
    }
};

// GET /api/categories/:id (Public)
const getCategoryById = async (req, res) => {
    const categoryID = parsePositiveInt(req.params.id);
    if (!categoryID) {
        return sendError(res, 400, 'Invalid category ID.');
    }

    try {
        const result = await new sql.Request()
            .input('CategoryID', sql.Int, categoryID)
            .query(`
                SELECT
                    c.CategoryID, c.CategoryName, c.Description, c.ParentCategoryID,
                    p.CategoryName AS ParentCategoryName, c.IsActive, c.CreatedAt, c.UpdatedAt
                FROM Categories c
                LEFT JOIN Categories p ON c.ParentCategoryID = p.CategoryID
                WHERE c.CategoryID = @CategoryID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Category not found.');
        }

        const cat = result.recordset[0];
        if (!cat.IsActive && !req.user?.roles?.includes('Admin')) {
            return sendError(res, 404, 'Category not found.');
        }

        const childrenRes = await new sql.Request()
            .input('ParentID', sql.Int, categoryID)
            .query(`
                SELECT CategoryID, CategoryName, Description, IsActive
                FROM Categories
                WHERE ParentCategoryID = @ParentID AND IsActive = 1
                ORDER BY CategoryName ASC
            `);

        return sendSuccess(res, 200, 'Category retrieved successfully.', {
            ...cat,
            children: childrenRes.recordset
        });
    } catch (error) {
        console.error('Get category error:', error.message);
        return sendError(res, 500, 'Unable to retrieve category.');
    }
};

// POST /api/categories (Admin)
const createCategory = async (req, res) => {
    const validation = categorySchema.safeParse(req.body);
    if (!validation.success) {
        return sendError(
            res,
            400,
            'Invalid category data.',
            validation.error.issues.map((i) => i.message)
        );
    }

    const { categoryName, description, parentCategoryID, isActive } = validation.data;

    try {
        if (parentCategoryID) {
            const parentRes = await new sql.Request()
                .input('ParentID', sql.Int, parentCategoryID)
                .query('SELECT CategoryID FROM Categories WHERE CategoryID = @ParentID');
            if (parentRes.recordset.length === 0) {
                return sendError(res, 400, 'Parent category does not exist.');
            }
        }

        const result = await new sql.Request()
            .input('CategoryName', sql.NVarChar(100), categoryName)
            .input('Description', sql.NVarChar(300), description || null)
            .input('ParentCategoryID', sql.Int, parentCategoryID || null)
            .input('IsActive', sql.Bit, isActive !== undefined ? isActive : true)
            .query(`
                INSERT INTO Categories (CategoryName, Description, ParentCategoryID, IsActive)
                OUTPUT INSERTED.*
                VALUES (@CategoryName, @Description, @ParentCategoryID, @IsActive)
            `);

        const created = result.recordset[0];

        await logActivity({
            userID: req.user.userID,
            action: 'CATEGORY_CREATED',
            entityType: 'Category',
            entityID: created.CategoryID,
            details: `Created category "${categoryName}"`,
            ipAddress: req.ip
        });

        return sendSuccess(res, 201, 'Category created successfully.', created);
    } catch (error) {
        if (error.number === 2601 || error.number === 2627) {
            return sendError(res, 409, 'A category with this name already exists.');
        }
        console.error('Create category error:', error.message);
        return sendError(res, 500, 'Unable to create category.');
    }
};

// PUT /api/categories/:id (Admin)
const updateCategory = async (req, res) => {
    const categoryID = parsePositiveInt(req.params.id);
    if (!categoryID) {
        return sendError(res, 400, 'Invalid category ID.');
    }

    const validation = categorySchema.partial().safeParse(req.body);
    if (!validation.success || Object.keys(validation.data).length === 0) {
        return sendError(
            res,
            400,
            'Invalid category update data.',
            validation.error ? validation.error.issues.map((i) => i.message) : undefined
        );
    }

    const { categoryName, description, parentCategoryID, isActive } = validation.data;

    if (parentCategoryID === categoryID) {
        return sendError(res, 400, 'A category cannot be its own parent.');
    }

    try {
        const exists = await new sql.Request()
            .input('CategoryID', sql.Int, categoryID)
            .query('SELECT CategoryID FROM Categories WHERE CategoryID = @CategoryID');

        if (exists.recordset.length === 0) {
            return sendError(res, 404, 'Category not found.');
        }

        if (parentCategoryID !== undefined && parentCategoryID !== null) {
            const parentRes = await new sql.Request()
                .input('ParentID', sql.Int, parentCategoryID)
                .query('SELECT CategoryID FROM Categories WHERE CategoryID = @ParentID');
            if (parentRes.recordset.length === 0) {
                return sendError(res, 400, 'Parent category does not exist.');
            }
        }

        const request = new sql.Request().input('CategoryID', sql.Int, categoryID);
        const sets = ['UpdatedAt = SYSDATETIME()'];

        if (categoryName !== undefined) {
            request.input('CategoryName', sql.NVarChar(100), categoryName);
            sets.push('CategoryName = @CategoryName');
        }
        if (description !== undefined) {
            request.input('Description', sql.NVarChar(300), description);
            sets.push('Description = @Description');
        }
        if (parentCategoryID !== undefined) {
            request.input('ParentCategoryID', sql.Int, parentCategoryID);
            sets.push('ParentCategoryID = @ParentCategoryID');
        }
        if (isActive !== undefined) {
            request.input('IsActive', sql.Bit, isActive);
            sets.push('IsActive = @IsActive');
        }

        const result = await request.query(`
            UPDATE Categories
            SET ${sets.join(', ')}
            OUTPUT INSERTED.*
            WHERE CategoryID = @CategoryID
        `);

        return sendSuccess(res, 200, 'Category updated successfully.', result.recordset[0]);
    } catch (error) {
        if (error.number === 2601 || error.number === 2627) {
            return sendError(res, 409, 'A category with this name already exists.');
        }
        console.error('Update category error:', error.message);
        return sendError(res, 500, 'Unable to update category.');
    }
};

// DELETE /api/categories/:id (Admin)
const deleteCategory = async (req, res) => {
    const categoryID = parsePositiveInt(req.params.id);
    if (!categoryID) {
        return sendError(res, 400, 'Invalid category ID.');
    }

    try {
        const usageRes = await new sql.Request()
            .input('CategoryID', sql.Int, categoryID)
            .query(`
                SELECT
                    (SELECT COUNT(*) FROM Products WHERE CategoryID = @CategoryID) AS ProductCount,
                    (SELECT COUNT(*) FROM Categories WHERE ParentCategoryID = @CategoryID) AS ChildCount
            `);

        const { ProductCount, ChildCount } = usageRes.recordset[0];
        if (ProductCount > 0) {
            return sendError(
                res,
                409,
                `Cannot delete category because ${ProductCount} product(s) are assigned to it. Reassign products or deactivate the category instead.`
            );
        }
        if (ChildCount > 0) {
            return sendError(
                res,
                409,
                `Cannot delete category because it has ${ChildCount} subcategory(ies).`
            );
        }

        const result = await new sql.Request()
            .input('CategoryID', sql.Int, categoryID)
            .query(`
                DELETE FROM Categories
                OUTPUT DELETED.CategoryID, DELETED.CategoryName
                WHERE CategoryID = @CategoryID
            `);

        if (result.recordset.length === 0) {
            return sendError(res, 404, 'Category not found.');
        }

        await logActivity({
            userID: req.user.userID,
            action: 'CATEGORY_DELETED',
            entityType: 'Category',
            entityID: categoryID,
            details: `Deleted category "${result.recordset[0].CategoryName}"`,
            ipAddress: req.ip
        });

        return sendSuccess(res, 200, 'Category deleted successfully.');
    } catch (error) {
        console.error('Delete category error:', error.message);
        return sendError(res, 500, 'Unable to delete category.');
    }
};

module.exports = {
    getCategories,
    getCategoryById,
    createCategory,
    updateCategory,
    deleteCategory
};
