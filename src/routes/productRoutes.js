const express = require('express');
const {
    getPublicProducts,
    getFeaturedProducts,
    getNewArrivals,
    getBestSellers,
    getProductById,
    getRelatedProducts
} = require('../controllers/productController');
const { getProductImages } = require('../controllers/productImageController');
const { optionalAuth } = require('../middlewares/authMiddleware');

const router = express.Router();

// Collection routes must come before /:productId
router.get('/', getPublicProducts);
router.get('/featured', getFeaturedProducts);
router.get('/new-arrivals', getNewArrivals);
router.get('/best-sellers', getBestSellers);

// Product detail & sub-resources
router.get('/:productId/images', getProductImages);
router.get('/:productId/related', getRelatedProducts);
router.get('/:productId', optionalAuth, getProductById);

module.exports = router;
