const multer = require('multer');
const { sendError } = require('../utils/response');

const notFoundHandler = (req, res) => {
    return sendError(res, 404, `Route not found: ${req.method} ${req.originalUrl}`);
};

const errorHandler = (err, req, res, next) => {
    if (res.headersSent) {
        return next(err);
    }

    // Handle invalid JSON body syntax errors
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
        return sendError(res, 400, 'Invalid JSON payload.');
    }

    // Handle Multer upload errors cleanly
    if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
            return sendError(res, 400, 'Uploaded file exceeds the maximum allowed size.');
        }
        if (err.code === 'LIMIT_FILE_COUNT') {
            return sendError(res, 400, 'Too many files uploaded at once.');
        }
        if (err.code === 'LIMIT_UNEXPECTED_FILE') {
            return sendError(res, 400, 'Unexpected file field name.');
        }
        return sendError(res, 400, 'File upload error.');
    }

    // Handle custom operational errors
    if (err.isOperational) {
        return sendError(res, err.statusCode || 400, err.message, err.errors);
    }

    // Handle custom file filter errors
    if (err.statusCode === 400 && err.message) {
        return sendError(res, 400, err.message);
    }

    // Log internal errors without exposing details to clients
    console.error('Unhandled error:', err.message);
    if (process.env.NODE_ENV === 'development') {
        console.error(err.stack);
    }

    return sendError(res, 500, 'An unexpected server error occurred.');
};

module.exports = { notFoundHandler, errorHandler };
