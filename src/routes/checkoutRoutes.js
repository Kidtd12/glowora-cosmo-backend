const express = require('express');
const { reviewCheckout, placeOrder } = require('../controllers/checkoutController');
const { protect } = require('../middlewares/authMiddleware');
const { sensitiveLimiter } = require('../middlewares/rateLimitMiddleware');

const router = express.Router();

router.use(protect);

router.get('/review', reviewCheckout);
router.post('/', sensitiveLimiter, placeOrder);

module.exports = router;
