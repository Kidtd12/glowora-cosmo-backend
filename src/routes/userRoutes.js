const express = require('express');
const {
    getProfile,
    updateProfile,
    changePassword,
    deactivateAccount,
    getAddresses,
    createAddress,
    updateAddress,
    deleteAddress
} = require('../controllers/userController');
const { protect } = require('../middlewares/authMiddleware');
const { sensitiveLimiter } = require('../middlewares/rateLimitMiddleware');

const router = express.Router();

router.use(protect);

router.get('/profile', getProfile);
router.put('/profile', updateProfile);
router.patch('/profile', updateProfile);
router.put('/change-password', sensitiveLimiter, changePassword);
router.delete('/account', sensitiveLimiter, deactivateAccount);

router.get('/addresses', getAddresses);
router.post('/addresses', createAddress);
router.put('/addresses/:addressId', updateAddress);
router.patch('/addresses/:addressId', updateAddress);
router.delete('/addresses/:addressId', deleteAddress);

module.exports = router;
