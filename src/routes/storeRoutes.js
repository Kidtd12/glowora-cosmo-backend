const express = require('express');
const {
    getPublicStores,
    getPublicStoreByIdentifier,
    getStoreProducts
} = require('../controllers/storeController');

const router = express.Router();

router.get('/', getPublicStores);
router.get('/:identifier/products', getStoreProducts);
router.get('/:identifier', getPublicStoreByIdentifier);

module.exports = router;
