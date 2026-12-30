const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const MAX_FILE_SIZE_MB = Number(process.env.MAX_IMAGE_SIZE_MB) || 5;
const MAX_FILE_SIZE = MAX_FILE_SIZE_MB * 1024 * 1024;
const MAX_UPLOAD_BATCH = 5;

const ALLOWED_MIME_TYPES = new Set([
    'image/jpeg',
    'image/png',
    'image/webp'
]);

const ALLOWED_EXTENSIONS = new Set([
    '.jpg',
    '.jpeg',
    '.png',
    '.webp'
]);

const createImageUploader = (subdir) => {
    const uploadDirectory = path.join(__dirname, '../../uploads', subdir);
    fs.mkdirSync(uploadDirectory, { recursive: true });

    const storage = multer.diskStorage({
        destination: (req, file, cb) => {
            cb(null, uploadDirectory);
        },
        filename: (req, file, cb) => {
            const rawExt = path.extname(file.originalname || '').toLowerCase();
            const safeExt = ALLOWED_EXTENSIONS.has(rawExt) ? (rawExt === '.jpeg' ? '.jpg' : rawExt) : '.jpg';
            cb(null, `${crypto.randomUUID()}${safeExt}`);
        }
    });

    const fileFilter = (req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase();
        if (!ALLOWED_MIME_TYPES.has(file.mimetype) || !ALLOWED_EXTENSIONS.has(ext)) {
            const err = new Error('Only JPEG, PNG, and WebP images are allowed.');
            err.statusCode = 400;
            return cb(err);
        }
        return cb(null, true);
    };

    return multer({
        storage,
        fileFilter,
        limits: {
            fileSize: MAX_FILE_SIZE,
            files: MAX_UPLOAD_BATCH
        }
    });
};

const productUpload = createImageUploader('products');
const storeUpload = createImageUploader('stores');

module.exports = {
    uploadProductImages: productUpload.array('images', MAX_UPLOAD_BATCH),
    uploadStoreLogo: storeUpload.single('logo'),
    uploadStoreBanner: storeUpload.single('banner'),
    MAX_FILE_SIZE_MB,
    MAX_UPLOAD_BATCH
};
