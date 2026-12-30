const fs = require('fs');
const path = require('path');

const UPLOADS_ROOT = path.resolve(__dirname, '../../uploads');

const MAGIC_BYTES = {
    jpeg: (buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff,
    png: (buf) =>
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a,
    webp: (buf) =>
        buf.length >= 12 &&
        buf.slice(0, 4).toString('ascii') === 'RIFF' &&
        buf.slice(8, 12).toString('ascii') === 'WEBP'
};

const EXT_MAP = {
    jpeg: '.jpg',
    png: '.png',
    webp: '.webp'
};

const detectImageType = (filePath) => {
    let fd;
    try {
        fd = fs.openSync(filePath, 'r');
        const buffer = Buffer.alloc(12);
        const bytesRead = fs.readSync(fd, buffer, 0, 12, 0);
        const header = buffer.subarray(0, bytesRead);

        if (MAGIC_BYTES.jpeg(header)) return 'jpeg';
        if (MAGIC_BYTES.png(header)) return 'png';
        if (MAGIC_BYTES.webp(header)) return 'webp';
        return null;
    } finally {
        if (fd !== undefined) {
            fs.closeSync(fd);
        }
    }
};

const safeUnlink = (filePath) => {
    if (!filePath) return false;
    try {
        const resolved = path.resolve(filePath);
        if (!resolved.startsWith(UPLOADS_ROOT + path.sep)) {
            return false;
        }
        if (fs.existsSync(resolved)) {
            fs.unlinkSync(resolved);
            return true;
        }
        return false;
    } catch (error) {
        console.error('File cleanup error:', error.message);
        return false;
    }
};

const safeUnlinkByUrl = (imageUrl, subdir = 'products') => {
    if (!imageUrl || typeof imageUrl !== 'string') return false;
    const filename = path.basename(imageUrl);
    if (!filename || filename === '.' || filename === '..') return false;
    const targetDir = path.resolve(UPLOADS_ROOT, subdir);
    const fullPath = path.resolve(targetDir, filename);
    if (!fullPath.startsWith(targetDir + path.sep)) return false;
    return safeUnlink(fullPath);
};

const cleanupFiles = (files = []) => {
    for (const file of files) {
        if (file && file.path) {
            safeUnlink(file.path);
        }
    }
};

const validateUploadedImageFiles = (files = []) => {
    const invalid = [];
    for (const file of files) {
        const detected = detectImageType(file.path);
        if (!detected) {
            invalid.push(file.originalname || file.filename);
            continue;
        }
        const expectedExt = EXT_MAP[detected];
        const actualExt = path.extname(file.filename).toLowerCase();
        // Normalize .jpeg/.jpg as equivalent for jpeg
        const matchesExt =
            (detected === 'jpeg' && (actualExt === '.jpg' || actualExt === '.jpeg')) ||
            actualExt === expectedExt;
        if (!matchesExt) {
            invalid.push(file.originalname || file.filename);
        }
    }
    return {
        valid: invalid.length === 0,
        invalidFiles: invalid
    };
};

module.exports = {
    UPLOADS_ROOT,
    detectImageType,
    validateUploadedImageFiles,
    safeUnlink,
    safeUnlinkByUrl,
    cleanupFiles
};
