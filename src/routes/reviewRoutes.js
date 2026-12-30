const express = require('express');
const {
    getProductReviews,
    createReview,
    updateReview,
    deleteReview,
    getMyReviews
} = require('../controllers/reviewController');
const { protect } = require('../middlewares/authMiddleware');

const router = express.Router();

router.get('/product/:productId', getProductReviews);

router.use(protect);
router.get('/my', getMyReviews);
router.post('/', createReview);
router.put('/:reviewId', updateReview);
router.patch('/:reviewId', updateReview);
router.delete('/:reviewId', deleteReview);

module.exports = router;
