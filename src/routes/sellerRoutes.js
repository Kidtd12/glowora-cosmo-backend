const express = require('express');
const {
    applyAsSeller,
    getMyApplicationStatus,
    getSellerProfile,
    getSellerDashboard
} = require('../controllers/sellerController');
const {
    createStore,
    getMyStore,
    updateMyStore,
    uploadStoreLogoController,
    uploadStoreBannerController
} = require('../controllers/storeController');
const {
    createProduct,
    getMyProducts,
    updateProduct,
    updateProductStatus,
    deleteProduct
} = require('../controllers/productController');
const {
    uploadProductImages: uploadProductImagesController,
    setPrimaryImage,
    reorderProductImages,
    deleteProductImage
} = require('../controllers/productImageController');
const {
    getSellerInventory,
    getProductInventory,
    updateProductInventory,
    getStockMovements
} = require('../controllers/inventoryController');
const {
    getSellerOrders,
    getSellerOrderById,
    updateSellerOrderStatus
} = require('../controllers/orderController');
const {
    protect,
    authorize,
    ensureSellerNotSuspended
} = require('../middlewares/authMiddleware');
const {
    uploadProductImages,
    uploadStoreLogo,
    uploadStoreBanner
} = require('../middlewares/uploadMiddleware');

const router = express.Router();

// Any logged-in customer can apply and track application status
router.post('/apply', protect, applyAsSeller);
router.get('/application-status', protect, getMyApplicationStatus);

// Seller profile & dashboard (accessible to approved sellers, even if viewing suspension status)
router.get('/profile', protect, authorize('Seller'), getSellerProfile);
router.get('/dashboard', protect, authorize('Seller'), getSellerDashboard);

// Store management (must be Seller & not suspended for mutations)
router.get('/store', protect, authorize('Seller'), getMyStore);
router.post('/store', protect, authorize('Seller'), ensureSellerNotSuspended, createStore);
router.put('/store', protect, authorize('Seller'), ensureSellerNotSuspended, updateMyStore);
router.patch('/store', protect, authorize('Seller'), ensureSellerNotSuspended, updateMyStore);
router.post('/store/logo', protect, authorize('Seller'), ensureSellerNotSuspended, uploadStoreLogo, uploadStoreLogoController);
router.post('/store/banner', protect, authorize('Seller'), ensureSellerNotSuspended, uploadStoreBanner, uploadStoreBannerController);

// Product management
router.get('/products', protect, authorize('Seller'), getMyProducts);
router.post('/products', protect, authorize('Seller'), ensureSellerNotSuspended, createProduct);
router.put('/products/:productId', protect, authorize('Seller'), ensureSellerNotSuspended, updateProduct);
router.patch('/products/:productId', protect, authorize('Seller'), ensureSellerNotSuspended, updateProduct);
router.patch('/products/:productId/status', protect, authorize('Seller'), ensureSellerNotSuspended, updateProductStatus);
router.delete('/products/:productId', protect, authorize('Seller'), ensureSellerNotSuspended, deleteProduct);

// Product images (specific routes before parameterized ones)
router.post('/products/:productId/images', protect, authorize('Seller'), ensureSellerNotSuspended, uploadProductImages, uploadProductImagesController);
router.patch('/products/:productId/images/reorder', protect, authorize('Seller'), ensureSellerNotSuspended, reorderProductImages);
router.patch('/products/:productId/images/:imageId/primary', protect, authorize('Seller'), ensureSellerNotSuspended, setPrimaryImage);
router.delete('/products/:productId/images/:imageId', protect, authorize('Seller'), ensureSellerNotSuspended, deleteProductImage);

// Inventory management
router.get('/inventory', protect, authorize('Seller'), getSellerInventory);
router.get('/products/:productId/inventory', protect, authorize('Seller'), getProductInventory);
router.put('/products/:productId/inventory', protect, authorize('Seller'), ensureSellerNotSuspended, updateProductInventory);
router.patch('/products/:productId/inventory', protect, authorize('Seller'), ensureSellerNotSuspended, updateProductInventory);
router.get('/products/:productId/inventory/movements', protect, authorize('Seller'), getStockMovements);

// Seller order fulfillment
router.get('/orders', protect, authorize('Seller'), getSellerOrders);
router.get('/orders/:sellerOrderId', protect, authorize('Seller'), getSellerOrderById);
router.patch('/orders/:sellerOrderId/status', protect, authorize('Seller'), ensureSellerNotSuspended, updateSellerOrderStatus);

module.exports = router;
