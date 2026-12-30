const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');

process.env.NODE_ENV = 'test';
process.env.DISABLE_RATE_LIMIT = 'true';
require('dotenv').config();

const app = require('../src/app');
const { sql, connectDB, closeDB } = require('../src/config/database');

const RUN_ID = `gt_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`;
const PASSWORD = 'TestPassword123';

// Minimal valid 1x1 PNG buffer (real magic bytes)
const VALID_PNG = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
);

let server;
let baseUrl;

// Track IDs created during this test run for clean teardown
const state = {
    customer: { email: `${RUN_ID}_cust@glowtest.local`, userID: null, token: null },
    customer2: { email: `${RUN_ID}_cust2@glowtest.local`, userID: null, token: null },
    seller1: { email: `${RUN_ID}_sell1@glowtest.local`, userID: null, token: null, appID: null, sellerID: null, storeID: null, productID: null },
    seller2: { email: `${RUN_ID}_sell2@glowtest.local`, userID: null, token: null, appID: null, sellerID: null, storeID: null, productID: null },
    admin: { email: `${RUN_ID}_admin@glowtest.local`, userID: null, token: null },
    categoryID: null,
    subCategoryID: null,
    addressID: null,
    cartItemID1: null,
    cartItemID2: null,
    orderID: null,
    orderToCancelID: null,
    sellerOrderID1: null,
    sellerOrderID2: null,
    paymentID: null,
    reviewID: null,
    uploadedImageIDs: [],
    uploadedImageFiles: []
};

async function api(method, route, { token, body, formData, headers = {} } = {}) {
    const reqHeaders = { ...headers };
    if (token) reqHeaders.Authorization = `Bearer ${token}`;

    const options = { method, headers: reqHeaders };
    if (formData) {
        options.body = formData;
    } else if (body !== undefined) {
        reqHeaders['Content-Type'] = 'application/json';
        options.body = JSON.stringify(body);
    }

    const res = await fetch(`${baseUrl}${route}`, options);
    const json = await res.json().catch(() => ({}));
    return { status: res.status, data: json };
}

before(async () => {
    await connectDB();
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
    // Clean up only records created during this test run (preserve all pre-existing data)
    try {
        const userIDs = [
            state.customer.userID,
            state.customer2.userID,
            state.seller1.userID,
            state.seller2.userID,
            state.admin.userID
        ].filter(Boolean);

        const productIDs = [state.seller1.productID, state.seller2.productID].filter(Boolean);
        const storeIDs = [state.seller1.storeID, state.seller2.storeID].filter(Boolean);
        const sellerIDs = [state.seller1.sellerID, state.seller2.sellerID].filter(Boolean);
        const appIDs = [state.seller1.appID, state.seller2.appID].filter(Boolean);

        if (userIDs.length > 0) {
            const uList = userIDs.join(',');

            await sql.query(`DELETE FROM ActivityLogs WHERE UserID IN (${uList})`);
            await sql.query(`DELETE FROM Notifications WHERE UserID IN (${uList}) OR Message LIKE '%${RUN_ID}%'`);
            await sql.query(`DELETE FROM Reviews WHERE UserID IN (${uList})`);
            await sql.query(`DELETE FROM WishlistItems WHERE WishlistID IN (SELECT WishlistID FROM Wishlists WHERE UserID IN (${uList}))`);
            await sql.query(`DELETE FROM Wishlists WHERE UserID IN (${uList})`);
            await sql.query(`DELETE FROM CartItems WHERE CartID IN (SELECT CartID FROM Carts WHERE UserID IN (${uList}))`);
            await sql.query(`DELETE FROM Carts WHERE UserID IN (${uList})`);
            await sql.query(`DELETE FROM CouponRedemptions WHERE UserID IN (${uList})`);
            await sql.query(`DELETE FROM Payments WHERE OrderID IN (SELECT OrderID FROM Orders WHERE UserID IN (${uList}))`);
            await sql.query(`DELETE FROM OrderItems WHERE SellerOrderID IN (SELECT SellerOrderID FROM SellerOrders WHERE OrderID IN (SELECT OrderID FROM Orders WHERE UserID IN (${uList})))`);
            await sql.query(`DELETE FROM SellerOrders WHERE OrderID IN (SELECT OrderID FROM Orders WHERE UserID IN (${uList}))`);
            await sql.query(`DELETE FROM Orders WHERE UserID IN (${uList})`);
            await sql.query(`DELETE FROM Addresses WHERE UserID IN (${uList})`);
        }

        if (productIDs.length > 0) {
            const pList = productIDs.join(',');
            await sql.query(`DELETE FROM StockMovements WHERE ProductID IN (${pList})`);
            await sql.query(`DELETE FROM ProductImages WHERE ProductID IN (${pList})`);
            await sql.query(`DELETE FROM Inventory WHERE ProductID IN (${pList})`);
            await sql.query(`DELETE FROM Products WHERE ProductID IN (${pList})`);
        }

        if (storeIDs.length > 0) {
            await sql.query(`DELETE FROM Stores WHERE StoreID IN (${storeIDs.join(',')})`);
        }
        if (sellerIDs.length > 0) {
            await sql.query(`DELETE FROM SellerProfiles WHERE SellerID IN (${sellerIDs.join(',')})`);
        }
        if (appIDs.length > 0) {
            await sql.query(`DELETE FROM SellerApplications WHERE ApplicationID IN (${appIDs.join(',')})`);
        }

        if (state.subCategoryID) {
            await sql.query(`DELETE FROM Categories WHERE CategoryID = ${state.subCategoryID}`);
        }
        if (state.categoryID) {
            await sql.query(`DELETE FROM Categories WHERE CategoryID = ${state.categoryID}`);
        }

        if (userIDs.length > 0) {
            const uList = userIDs.join(',');
            await sql.query(`DELETE FROM UserRoles WHERE UserID IN (${uList})`);
            await sql.query(`DELETE FROM Users WHERE UserID IN (${uList})`);
        }

        // Remove uploaded test image files from disk
        const { safeUnlinkByUrl } = require('../src/utils/fileValidation');
        for (const url of state.uploadedImageFiles) {
            safeUnlinkByUrl(url, 'products');
        }
    } catch (cleanupErr) {
        console.error('Cleanup error:', cleanupErr.message);
    }

    if (server) {
        await new Promise((resolve) => server.close(resolve));
    }
    await closeDB();
});

describe('Glowora Backend Full Integration Tests', () => {
    test('01. Health check and 404 handler', async () => {
        const health = await api('GET', '/api/health');
        assert.equal(health.status, 200);
        assert.equal(health.data.success, true);

        const missing = await api('GET', '/api/does-not-exist');
        assert.equal(missing.status, 404);
        assert.equal(missing.data.success, false);
    });

    test('02. Customer registration, duplicate prevention, and login', async () => {
        // Register customer 1
        const r1 = await api('POST', '/api/auth/register', {
            body: {
                fullName: 'Test Customer One',
                email: state.customer.email,
                phoneNumber: '0911000001',
                password: PASSWORD
            }
        });
        assert.equal(r1.status, 201);
        assert.equal(r1.data.success, true);
        assert.equal(r1.data.user.passwordHash, undefined);
        state.customer.userID = r1.data.user.userID;

        // Duplicate email blocked
        const dup = await api('POST', '/api/auth/register', {
            body: {
                fullName: 'Dup User',
                email: state.customer.email.toUpperCase(),
                password: PASSWORD
            }
        });
        assert.equal(dup.status, 409);

        // Weak password rejected
        const weak = await api('POST', '/api/auth/register', {
            body: {
                fullName: 'Weak User',
                email: `${RUN_ID}_weak@glowtest.local`,
                password: 'short'
            }
        });
        assert.equal(weak.status, 400);

        // Register customer 2, seller1, seller2, admin
        for (const key of ['customer2', 'seller1', 'seller2', 'admin']) {
            const reg = await api('POST', '/api/auth/register', {
                body: {
                    fullName: `GlowTest ${key}`,
                    email: state[key].email,
                    phoneNumber: '0911000099',
                    password: PASSWORD
                }
            });
            assert.equal(reg.status, 201);
            state[key].userID = reg.data.user.userID;
        }

        // Grant Admin role to test admin directly in DB
        await new sql.Request()
            .input('UserID', sql.Int, state.admin.userID)
            .query(`
                INSERT INTO UserRoles (UserID, RoleID)
                SELECT @UserID, RoleID FROM Roles WHERE RoleName = 'Admin'
            `);

        // Login everyone
        for (const key of ['customer', 'customer2', 'seller1', 'seller2', 'admin']) {
            const login = await api('POST', '/api/auth/login', {
                body: { email: state[key].email, password: PASSWORD }
            });
            assert.equal(login.status, 200);
            assert.ok(login.data.token);
            state[key].token = login.data.token;
        }

        // Wrong password fails
        const badLogin = await api('POST', '/api/auth/login', {
            body: { email: state.customer.email, password: 'WrongPassword99' }
        });
        assert.equal(badLogin.status, 401);

        // /api/auth/me returns fresh DB profile (no hash)
        const me = await api('GET', '/api/auth/me', { token: state.customer.token });
        assert.equal(me.status, 200);
        assert.equal(me.data.user.email, state.customer.email);
        assert.equal(me.data.user.passwordHash, undefined);
    });

    test('03. User profile update, password change, and address CRUD', async () => {
        const upd = await api('PUT', '/api/users/profile', {
            token: state.customer.token,
            body: { fullName: 'Updated Customer One', phoneNumber: '0911222333' }
        });
        assert.equal(upd.status, 200);
        assert.equal(upd.data.data.fullName, 'Updated Customer One');

        // Change password then change back
        const chg = await api('PUT', '/api/users/change-password', {
            token: state.customer.token,
            body: { currentPassword: PASSWORD, newPassword: 'NewPassword456' }
        });
        assert.equal(chg.status, 200);
        const chgBack = await api('PUT', '/api/users/change-password', {
            token: state.customer.token,
            body: { currentPassword: 'NewPassword456', newPassword: PASSWORD }
        });
        assert.equal(chgBack.status, 200);

        // Address CRUD
        const addr = await api('POST', '/api/users/addresses', {
            token: state.customer.token,
            body: {
                receiverName: 'Customer One',
                phoneNumber: '0911222333',
                region: 'Addis Ababa',
                city: 'Addis Ababa',
                subCity: 'Bole',
                streetAddress: 'Bole Road 123',
                isDefault: true
            }
        });
        assert.equal(addr.status, 201);
        state.addressID = addr.data.data.AddressID;

        const list = await api('GET', '/api/users/addresses', { token: state.customer.token });
        assert.equal(list.status, 200);
        assert.equal(list.data.data.length, 1);

        // Another customer cannot edit customer 1's address
        const unauthAddr = await api('PUT', `/api/users/addresses/${state.addressID}`, {
            token: state.customer2.token,
            body: { city: 'Hacked' }
        });
        assert.equal(unauthAddr.status, 404);
    });

    test('04. Authorization checks (customer blocked from seller/admin)', async () => {
        const custToSeller = await api('GET', '/api/sellers/products', { token: state.customer.token });
        assert.equal(custToSeller.status, 403);

        const custToAdmin = await api('GET', '/api/admin/dashboard', { token: state.customer.token });
        assert.equal(custToAdmin.status, 403);

        const noAuth = await api('GET', '/api/cart');
        assert.equal(noAuth.status, 401);
    });

    test('05. Seller applications and admin approval/rejection', async () => {
        const app1 = await api('POST', '/api/sellers/apply', {
            token: state.seller1.token,
            body: { businessName: `${RUN_ID} Beauty One`, businessDescription: 'Skincare store' }
        });
        assert.equal(app1.status, 201);
        state.seller1.appID = app1.data.application.ApplicationID;

        // Duplicate active application blocked
        const dupApp = await api('POST', '/api/sellers/apply', {
            token: state.seller1.token,
            body: { businessName: 'Duplicate Store' }
        });
        assert.equal(dupApp.status, 409);

        const app2 = await api('POST', '/api/sellers/apply', {
            token: state.seller2.token,
            body: { businessName: `${RUN_ID} Beauty Two`, businessDescription: 'Makeup store' }
        });
        assert.equal(app2.status, 201);
        state.seller2.appID = app2.data.application.ApplicationID;

        // Admin approves both
        const appr1 = await api('PUT', `/api/admin/seller-applications/${state.seller1.appID}/approve`, {
            token: state.admin.token
        });
        assert.equal(appr1.status, 200);

        const appr2 = await api('PUT', `/api/admin/seller-applications/${state.seller2.appID}/approve`, {
            token: state.admin.token
        });
        assert.equal(appr2.status, 200);

        // Lookup SellerIDs
        const spRes = await new sql.Request().query(
            `SELECT SellerID, UserID FROM SellerProfiles WHERE UserID IN (${state.seller1.userID}, ${state.seller2.userID})`
        );
        for (const row of spRes.recordset) {
            if (row.UserID === state.seller1.userID) state.seller1.sellerID = row.SellerID;
            if (row.UserID === state.seller2.userID) state.seller2.sellerID = row.SellerID;
        }

        // Seller can immediately call seller endpoints using fresh DB roles in protect middleware!
        const profile = await api('GET', '/api/sellers/profile', { token: state.seller1.token });
        assert.equal(profile.status, 200);
    });

    test('06. Store creation, update, and public browsing', async () => {
        const s1 = await api('POST', '/api/sellers/store', {
            token: state.seller1.token,
            body: {
                storeName: `${RUN_ID} Glow Shop One`,
                description: 'Best skincare',
                contactEmail: 'shop1@glowtest.local'
            }
        });
        assert.equal(s1.status, 201);
        state.seller1.storeID = s1.data.store.StoreID;

        const s2 = await api('POST', '/api/sellers/store', {
            token: state.seller2.token,
            body: {
                storeName: `${RUN_ID} Glow Shop Two`,
                description: 'Best makeup'
            }
        });
        assert.equal(s2.status, 201);
        state.seller2.storeID = s2.data.store.StoreID;

        // Second store for same seller rejected
        const s1Dup = await api('POST', '/api/sellers/store', {
            token: state.seller1.token,
            body: { storeName: `${RUN_ID} Second Store` }
        });
        assert.equal(s1Dup.status, 409);

        // Update store details
        const upd = await api('PUT', '/api/sellers/store', {
            token: state.seller1.token,
            body: { description: 'Updated skincare store description', contactPhone: '0911999888' }
        });
        assert.equal(upd.status, 200);
        assert.equal(upd.data.store.Description, 'Updated skincare store description');

        // Public store listing & slug lookup
        const pub = await api('GET', `/api/stores?search=${RUN_ID}`);
        assert.equal(pub.status, 200);
        assert.equal(pub.data.data.stores.length, 2);

        const bySlug = await api('GET', `/api/stores/${s1.data.store.StoreSlug}`);
        assert.equal(bySlug.status, 200);
        assert.equal(bySlug.data.data.StoreID, state.seller1.storeID);
    });

    test('07. Category CRUD (admin) + hierarchy + safe delete guard', async () => {
        // Customer cannot create category
        const unauth = await api('POST', '/api/categories', {
            token: state.customer.token,
            body: { categoryName: 'Unauthorized Cat' }
        });
        assert.equal(unauth.status, 403);

        const parent = await api('POST', '/api/categories', {
            token: state.admin.token,
            body: { categoryName: `${RUN_ID} Cat`, description: 'Test category' }
        });
        assert.equal(parent.status, 201);
        state.categoryID = parent.data.data.CategoryID;

        const child = await api('POST', '/api/categories', {
            token: state.admin.token,
            body: { categoryName: `${RUN_ID} SubCat`, parentCategoryID: state.categoryID }
        });
        assert.equal(child.status, 201);
        state.subCategoryID = child.data.data.CategoryID;

        const tree = await api('GET', '/api/categories?tree=true');
        assert.equal(tree.status, 200);
        assert.ok(tree.data.categories.length >= 1);
    });

    test('08. Product creation, update, ownership check, search, and filters', async () => {
        const p1 = await api('POST', '/api/sellers/products', {
            token: state.seller1.token,
            body: {
                productName: `${RUN_ID} Hydrating Serum`,
                description: 'Vitamin E hydrating face serum',
                brand: 'GlowTestBrand',
                sku: `${RUN_ID}-SKU-1`,
                price: 500,
                discountPrice: 400,
                categoryID: state.categoryID,
                stockQuantity: 10,
                reorderLevel: 3,
                status: 'Active',
                attributes: { size: '30ml', skinType: 'All' }
            }
        });
        assert.equal(p1.status, 201);
        state.seller1.productID = p1.data.product.ProductID;

        const p2 = await api('POST', '/api/sellers/products', {
            token: state.seller2.token,
            body: {
                productName: `${RUN_ID} Matte Lipstick`,
                description: 'Long-lasting velvet matte lipstick',
                brand: 'VelvetTest',
                sku: `${RUN_ID}-SKU-2`,
                price: 300,
                categoryID: state.categoryID,
                stockQuantity: 8,
                status: 'Active'
            }
        });
        assert.equal(p2.status, 201);
        state.seller2.productID = p2.data.product.ProductID;

        // Seller 2 cannot modify Seller 1's product
        const crossEdit = await api('PUT', `/api/sellers/products/${state.seller1.productID}`, {
            token: state.seller2.token,
            body: { price: 1 }
        });
        assert.equal(crossEdit.status, 404);

        // Cannot delete category with active products
        const delCat = await api('DELETE', `/api/categories/${state.categoryID}`, {
            token: state.admin.token
        });
        assert.equal(delCat.status, 409);

        // Search & price filter & sorting
        const searchRes = await api('GET', `/api/products?search=${RUN_ID}&sort=price_asc`);
        assert.equal(searchRes.status, 200);
        assert.equal(searchRes.data.data.products.length, 2);
        assert.equal(searchRes.data.data.products[0].ProductID, state.seller2.productID); // 300 < 400

        const filterRes = await api('GET', `/api/products?search=${RUN_ID}&minPrice=350&maxPrice=450&inStock=true`);
        assert.equal(filterRes.status, 200);
        assert.equal(filterRes.data.data.products.length, 1);
        assert.equal(filterRes.data.data.products[0].ProductID, state.seller1.productID);

        // Admin features product 1
        const feat = await api('PATCH', `/api/admin/products/${state.seller1.productID}`, {
            token: state.admin.token,
            body: { isFeatured: true }
        });
        assert.equal(feat.status, 200);

        const featList = await api('GET', '/api/products/featured');
        assert.equal(featList.status, 200);
        assert.ok(featList.data.data.products.some((p) => p.ProductID === state.seller1.productID));
    });

    test('09. Product image upload, magic-byte validation, retrieval, primary, reorder, delete', async () => {
        // Reject spoofed file (text content claiming to be image/png)
        const fakeForm = new FormData();
        fakeForm.append('images', new Blob([Buffer.from('not really an image! <?php ?>')], { type: 'image/png' }), 'evil.png');
        const badUpload = await api('POST', `/api/sellers/products/${state.seller1.productID}/images`, {
            token: state.seller1.token,
            formData: fakeForm
        });
        assert.equal(badUpload.status, 400);

        // Upload 2 real PNG images
        const form = new FormData();
        form.append('images', new Blob([VALID_PNG], { type: 'image/png' }), 'img1.png');
        form.append('images', new Blob([VALID_PNG], { type: 'image/png' }), 'img2.png');
        const up = await api('POST', `/api/sellers/products/${state.seller1.productID}/images`, {
            token: state.seller1.token,
            formData: form
        });
        assert.equal(up.status, 201);
        assert.equal(up.data.images.length, 2);
        const [img1, img2] = up.data.images;
        state.uploadedImageFiles.push(img1.ImageURL, img2.ImageURL);

        // Seller 2 cannot delete Seller 1's image
        const crossDel = await api('DELETE', `/api/sellers/products/${state.seller1.productID}/images/${img1.ImageID}`, {
            token: state.seller2.token
        });
        assert.equal(crossDel.status, 404);

        // Public retrieval works (including existing ProductID 1!)
        const pubImgs = await api('GET', `/api/products/${state.seller1.productID}/images`);
        assert.equal(pubImgs.status, 200);
        assert.equal(pubImgs.data.count, 2);

        const existingProdImgs = await api('GET', '/api/products/1/images');
        assert.equal(existingProdImgs.status, 200);
        assert.ok(existingProdImgs.data.count >= 1);

        // Set second image as primary
        const setPrim = await api('PATCH', `/api/sellers/products/${state.seller1.productID}/images/${img2.ImageID}/primary`, {
            token: state.seller1.token
        });
        assert.equal(setPrim.status, 200);
        assert.equal(setPrim.data.images[0].ImageID, img2.ImageID);

        // Reorder images
        const reorder = await api('PATCH', `/api/sellers/products/${state.seller1.productID}/images/reorder`, {
            token: state.seller1.token,
            body: { imageIDs: [img2.ImageID, img1.ImageID] }
        });
        assert.equal(reorder.status, 200);

        // Delete primary image -> remaining image becomes primary automatically
        const del = await api('DELETE', `/api/sellers/products/${state.seller1.productID}/images/${img2.ImageID}`, {
            token: state.seller1.token
        });
        assert.equal(del.status, 200);

        const afterDel = await api('GET', `/api/products/${state.seller1.productID}/images`);
        assert.equal(afterDel.data.count, 1);
        assert.equal(Boolean(afterDel.data.images[0].IsPrimary), true);
    });

    test('10. Inventory management & stock movement history', async () => {
        const inv = await api('GET', `/api/sellers/products/${state.seller1.productID}/inventory`, {
            token: state.seller1.token
        });
        assert.equal(inv.status, 200);
        assert.equal(inv.data.data.QuantityInStock, 10);

        const stockIn = await api('PUT', `/api/sellers/products/${state.seller1.productID}/inventory`, {
            token: state.seller1.token,
            body: { movementType: 'StockIn', quantity: 5, note: 'Restock batch' }
        });
        assert.equal(stockIn.status, 200);
        assert.equal(stockIn.data.data.QuantityInStock, 15);

        const moves = await api('GET', `/api/sellers/products/${state.seller1.productID}/inventory/movements`, {
            token: state.seller1.token
        });
        assert.equal(moves.status, 200);
        assert.ok(moves.data.data.movements.length >= 2);
    });

    test('11. Shopping cart isolation, multi-vendor checkout, stock deduction', async () => {
        // Add product from seller 1 (qty 2 @ 400 = 800) and seller 2 (qty 1 @ 300 = 300)
        const a1 = await api('POST', '/api/cart/items', {
            token: state.customer.token,
            body: { productID: state.seller1.productID, quantity: 2 }
        });
        assert.equal(a1.status, 200);
        assert.equal(a1.data.data.subtotal, 800);

        const a2 = await api('POST', '/api/cart/items', {
            token: state.customer.token,
            body: { productID: state.seller2.productID, quantity: 1 }
        });
        assert.equal(a2.status, 200);
        assert.equal(a2.data.data.subtotal, 1100);
        assert.equal(a2.data.data.stores.length, 2);

        // Customer 2 has an empty cart (strict isolation)
        const c2Cart = await api('GET', '/api/cart', { token: state.customer2.token });
        assert.equal(c2Cart.status, 200);
        assert.equal(c2Cart.data.data.items.length, 0);

        // Over-stock request rejected
        const over = await api('POST', '/api/cart/items', {
            token: state.customer.token,
            body: { productID: state.seller2.productID, quantity: 99 }
        });
        assert.equal(over.status, 400);

        // Review checkout
        const review = await api('GET', '/api/checkout/review', { token: state.customer.token });
        assert.equal(review.status, 200);
        assert.equal(review.data.data.readyToPlaceOrder, true);

        // Place multi-vendor COD order
        const idemKey = `idem_${RUN_ID}_001`;
        const checkout = await api('POST', '/api/checkout', {
            token: state.customer.token,
            body: {
                addressID: state.addressID,
                paymentMethod: 'CashOnDelivery',
                idempotencyKey: idemKey
            }
        });
        assert.equal(checkout.status, 201);
        assert.equal(checkout.data.data.sellerOrders.length, 2);
        assert.equal(checkout.data.data.order.subtotal, 1100);

        state.orderID = checkout.data.data.order.orderID;
        state.paymentID = checkout.data.data.payment.PaymentID;
        for (const so of checkout.data.data.sellerOrders) {
            if (so.StoreID === state.seller1.storeID) state.sellerOrderID1 = so.SellerOrderID;
            if (so.StoreID === state.seller2.storeID) state.sellerOrderID2 = so.SellerOrderID;
        }

        // Duplicate idempotency key rejected
        const dupOrder = await api('POST', '/api/checkout', {
            token: state.customer.token,
            body: { addressID: state.addressID, paymentMethod: 'CashOnDelivery', idempotencyKey: idemKey }
        });
        assert.equal(dupOrder.status, 409);

        // Verify inventory decremented atomically (15 -> 13 and 8 -> 7)
        const inv1 = await api('GET', `/api/sellers/products/${state.seller1.productID}/inventory`, {
            token: state.seller1.token
        });
        assert.equal(inv1.data.data.QuantityInStock, 13);

        const inv2 = await api('GET', `/api/sellers/products/${state.seller2.productID}/inventory`, {
            token: state.seller2.token
        });
        assert.equal(inv2.data.data.QuantityInStock, 7);
    });

    test('12. Seller order isolation, fulfillment transitions, and COD confirmation', async () => {
        // Seller 2 CANNOT access Seller 1's order
        const crossOrder = await api('GET', `/api/sellers/orders/${state.sellerOrderID1}`, {
            token: state.seller2.token
        });
        assert.equal(crossOrder.status, 404);

        // Invalid transition Pending -> Delivered rejected
        const badTrans = await api('PATCH', `/api/sellers/orders/${state.sellerOrderID1}/status`, {
            token: state.seller1.token,
            body: { status: 'Delivered' }
        });
        assert.equal(badTrans.status, 400);

        // Valid transitions: Pending -> Processing -> Shipped -> Delivered
        for (const status of ['Processing', 'Shipped', 'Delivered']) {
            const tr = await api('PATCH', `/api/sellers/orders/${state.sellerOrderID1}/status`, {
                token: state.seller1.token,
                body: { status, trackingNumber: status === 'Shipped' ? 'TRK-12345' : undefined }
            });
            assert.equal(tr.status, 200);
        }

        // Seller 2 delivers too -> parent order becomes Delivered
        for (const status of ['Processing', 'Shipped', 'Delivered']) {
            const tr = await api('PATCH', `/api/sellers/orders/${state.sellerOrderID2}/status`, {
                token: state.seller2.token,
                body: { status }
            });
            assert.equal(tr.status, 200);
        }

        const custOrder = await api('GET', `/api/orders/${state.orderID}`, {
            token: state.customer.token
        });
        assert.equal(custOrder.status, 200);
        assert.equal(custOrder.data.data.order.OrderStatus, 'Delivered');

        // Admin confirms COD payment
        const codConfirm = await api('POST', `/api/payments/${state.paymentID}/confirm-cod`, {
            token: state.admin.token
        });
        assert.equal(codConfirm.status, 200);

        // Customer payment history reflects Paid
        const payHist = await api('GET', `/api/payments/order/${state.orderID}`, {
            token: state.customer.token
        });
        assert.equal(payHist.status, 200);
        assert.equal(payHist.data.data[0].PaymentStatus, 'Successful');
    });

    test('13. Cancellation restores stock automatically', async () => {
        await api('POST', '/api/cart/items', {
            token: state.customer.token,
            body: { productID: state.seller2.productID, quantity: 2 }
        });
        const chk = await api('POST', '/api/checkout', {
            token: state.customer.token,
            body: { addressID: state.addressID, paymentMethod: 'CashOnDelivery' }
        });
        assert.equal(chk.status, 201);
        state.orderToCancelID = chk.data.data.order.orderID;

        const invAfterBuy = await api('GET', `/api/sellers/products/${state.seller2.productID}/inventory`, {
            token: state.seller2.token
        });
        assert.equal(invAfterBuy.data.data.QuantityInStock, 5); // 7 - 2

        const cancel = await api('POST', `/api/orders/${state.orderToCancelID}/cancel`, {
            token: state.customer.token,
            body: { reason: 'Changed my mind' }
        });
        assert.equal(cancel.status, 200);

        const invAfterCancel = await api('GET', `/api/sellers/products/${state.seller2.productID}/inventory`, {
            token: state.seller2.token
        });
        assert.equal(invAfterCancel.data.data.QuantityInStock, 7); // Restored!
    });

    test('14. Reviews (verified purchase), wishlist, and notifications', async () => {
        // Customer 2 (never purchased) cannot review
        const unauthReview = await api('POST', '/api/reviews', {
            token: state.customer2.token,
            body: { productID: state.seller1.productID, rating: 5, comment: 'Fake review' }
        });
        assert.equal(unauthReview.status, 403);

        // Customer 1 (delivered purchase) can review
        const rev = await api('POST', '/api/reviews', {
            token: state.customer.token,
            body: { productID: state.seller1.productID, rating: 5, comment: 'Amazing serum!' }
        });
        assert.equal(rev.status, 201);
        assert.equal(rev.data.data.IsVerifiedPurchase, true);
        state.reviewID = rev.data.data.ReviewID;

        // Duplicate review rejected
        const dupRev = await api('POST', '/api/reviews', {
            token: state.customer.token,
            body: { productID: state.seller1.productID, rating: 4, comment: 'Second review' }
        });
        assert.equal(dupRev.status, 409);

        const prodRevs = await api('GET', `/api/reviews/product/${state.seller1.productID}`);
        assert.equal(prodRevs.status, 200);
        assert.equal(prodRevs.data.data.summary.averageRating, 5);
        assert.equal(prodRevs.data.data.summary.ratingDistribution[5], 1);

        // Wishlist flow
        const wlAdd = await api('POST', '/api/wishlist/items', {
            token: state.customer.token,
            body: { productID: state.seller1.productID }
        });
        assert.equal(wlAdd.status, 201);

        const wlDup = await api('POST', '/api/wishlist/items', {
            token: state.customer.token,
            body: { productID: state.seller1.productID }
        });
        assert.equal(wlDup.status, 409);

        const wlCheck = await api('GET', `/api/wishlist/check/${state.seller1.productID}`, {
            token: state.customer.token
        });
        assert.equal(wlCheck.data.data.isWishlisted, true);

        const wlDel = await api('DELETE', `/api/wishlist/items/${state.seller1.productID}`, {
            token: state.customer.token
        });
        assert.equal(wlDel.status, 200);

        // Notifications flow
        const notifs = await api('GET', '/api/notifications', { token: state.customer.token });
        assert.equal(notifs.status, 200);
        assert.ok(notifs.data.data.notifications.length >= 1);

        const readAll = await api('PATCH', '/api/notifications/read-all', { token: state.customer.token });
        assert.equal(readAll.status, 200);
    });

    test('15. Seller dashboard, admin dashboard, suspend/reactivate, payment methods', async () => {
        const sDash = await api('GET', '/api/sellers/dashboard', { token: state.seller1.token });
        assert.equal(sDash.status, 200);
        assert.equal(sDash.data.data.orders.completedOrders, 1);
        assert.equal(sDash.data.data.orders.totalSales, 800);

        const aDash = await api('GET', '/api/admin/dashboard', { token: state.admin.token });
        assert.equal(aDash.status, 200);
        assert.ok(aDash.data.stats.users.TotalUsers >= 5);

        // Suspend and reactivate seller 2
        const susp = await api('PATCH', `/api/admin/sellers/${state.seller2.sellerID}/suspend`, {
            token: state.admin.token,
            body: { reason: 'Temporary test suspension' }
        });
        assert.equal(susp.status, 200);

        const blockedCreate = await api('POST', '/api/sellers/products', {
            token: state.seller2.token,
            body: { productName: 'Blocked', sku: 'BLK-1', price: 100, categoryID: state.categoryID }
        });
        assert.equal(blockedCreate.status, 403);

        const react = await api('PATCH', `/api/admin/sellers/${state.seller2.sellerID}/reactivate`, {
            token: state.admin.token
        });
        assert.equal(react.status, 200);

        // Payment methods report accurate credential status
        const methods = await api('GET', '/api/payments/methods');
        assert.equal(methods.status, 200);
        assert.equal(methods.data.data.CashOnDelivery.available, true);

        // Activity logs available to admin
        const logs = await api('GET', '/api/admin/activity-logs', { token: state.admin.token });
        assert.equal(logs.status, 200);
        assert.ok(logs.data.data.logs.length >= 1);
    });
});
