const express = require('express');
const {
    getPaymentMethods,
    initiateOrderPayment,
    getOrderPayments,
    chapaWebhook,
    confirmCodPayment
} = require('../controllers/paymentController');
const { protect, authorize } = require('../middlewares/authMiddleware');
const { sensitiveLimiter } = require('../middlewares/rateLimitMiddleware');

const router = express.Router();

router.get('/methods', getPaymentMethods);
router.post('/webhooks/chapa', chapaWebhook);

router.post('/initiate', protect, sensitiveLimiter, initiateOrderPayment);
router.get('/order/:orderId', protect, getOrderPayments);
router.post('/:paymentId/confirm-cod', protect, authorize('Admin'), confirmCodPayment);

module.exports = router;
