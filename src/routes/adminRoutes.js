const express = require('express');
const {
    getDashboardStats,
    getSellerApplications,
    approveSellerApplication,
    rejectSellerApplication,
    getSellers,
    suspendSeller,
    reactivateSeller,
    getUsers,
    updateUserStatus,
    getAllStores,
    updateStoreStatus,
    getAllProducts,
    updateAdminProduct,
    getAllOrders,
    adminCancelOrder,
    getAllPayments,
    getAllReviews,
    updateReviewStatus,
    getActivityLogs,
    sendAnnouncement,
    createCoupon,
    getCoupons,
    getCommissionRate,
    updateCommissionRate
} = require('../controllers/adminController');
const { protect, authorize } = require('../middlewares/authMiddleware');

const router = express.Router();

// Every admin route requires authentication + Admin role
router.use(protect, authorize('Admin'));

// Dashboard
router.get('/dashboard', getDashboardStats);

// Seller applications & sellers
router.get('/seller-applications', getSellerApplications);
router.put('/seller-applications/:id/approve', approveSellerApplication);
router.put('/seller-applications/:id/reject', rejectSellerApplication);

router.get('/sellers', getSellers);
router.patch('/sellers/:sellerId/suspend', suspendSeller);
router.patch('/sellers/:sellerId/reactivate', reactivateSeller);

// Users
router.get('/users', getUsers);
router.patch('/users/:userId/status', updateUserStatus);

// Stores
router.get('/stores', getAllStores);
router.patch('/stores/:storeId/status', updateStoreStatus);

// Products
router.get('/products', getAllProducts);
router.patch('/products/:productId', updateAdminProduct);

// Orders
router.get('/orders', getAllOrders);
router.post('/orders/:orderId/cancel', adminCancelOrder);

// Payments
router.get('/payments', getAllPayments);

// Reviews
router.get('/reviews', getAllReviews);
router.patch('/reviews/:reviewId/status', updateReviewStatus);

// Coupons & Commission rates
router.get('/coupons', getCoupons);
router.post('/coupons', createCoupon);
router.get('/commission-rate', getCommissionRate);
router.put('/commission-rate', updateCommissionRate);

// Announcements & Activity logs
router.post('/announcements', sendAnnouncement);
router.get('/activity-logs', getActivityLogs);

module.exports = router;
