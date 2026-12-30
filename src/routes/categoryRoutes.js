const express = require('express');
const {
    getCategories,
    getCategoryById,
    createCategory,
    updateCategory,
    deleteCategory
} = require('../controllers/categoryController');
const { protect, optionalAuth, authorize } = require('../middlewares/authMiddleware');

const router = express.Router();

router.get('/', optionalAuth, getCategories);
router.get('/:id', optionalAuth, getCategoryById);

router.post('/', protect, authorize('Admin'), createCategory);
router.put('/:id', protect, authorize('Admin'), updateCategory);
router.patch('/:id', protect, authorize('Admin'), updateCategory);
router.delete('/:id', protect, authorize('Admin'), deleteCategory);

module.exports = router;
