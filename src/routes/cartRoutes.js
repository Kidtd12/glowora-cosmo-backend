const express = require('express');
const {
    getCart,
    addToCart,
    updateCartItem,
    removeCartItem,
    clearCart
} = require('../controllers/cartController');
const { protect } = require('../middlewares/authMiddleware');

const router = express.Router();

router.use(protect);

router.get('/', getCart);
router.delete('/', clearCart);
router.post('/items', addToCart);
router.put('/items/:cartItemId', updateCartItem);
router.patch('/items/:cartItemId', updateCartItem);
router.delete('/items/:cartItemId', removeCartItem);

module.exports = router;
