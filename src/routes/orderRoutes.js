const express = require('express');
const {
    getMyOrders,
    getMyOrderById,
    cancelMyOrder
} = require('../controllers/orderController');
const { protect } = require('../middlewares/authMiddleware');

const router = express.Router();

router.use(protect);

router.get('/', getMyOrders);
router.get('/:orderId', getMyOrderById);
router.post('/:orderId/cancel', cancelMyOrder);

module.exports = router;
