const { sendError } = require('../utils/response');

// Lightweight in-memory sliding-window rate limiter (zero extra dependencies)
const createRateLimiter = ({ windowMs = 15 * 60 * 1000, max = 100, message = 'Too many requests. Please try again later.' } = {}) => {
    const hits = new Map();

    // Periodic cleanup of expired buckets to prevent memory growth
    const interval = setInterval(() => {
        const now = Date.now();
        for (const [key, entry] of hits.entries()) {
            if (entry.resetAt <= now) {
                hits.delete(key);
            }
        }
    }, Math.min(windowMs, 5 * 60 * 1000));
    if (typeof interval.unref === 'function') {
        interval.unref();
    }

    return (req, res, next) => {
        if (process.env.DISABLE_RATE_LIMIT === 'true') {
            return next();
        }

        const key = `${req.ip || 'unknown'}:${req.baseUrl || ''}`;
        const now = Date.now();
        let entry = hits.get(key);

        if (!entry || entry.resetAt <= now) {
            entry = { count: 0, resetAt: now + windowMs };
            hits.set(key, entry);
        }

        entry.count += 1;

        const remaining = Math.max(0, max - entry.count);
        res.setHeader('X-RateLimit-Limit', String(max));
        res.setHeader('X-RateLimit-Remaining', String(remaining));
        res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

        if (entry.count > max) {
            return sendError(res, 429, message);
        }

        return next();
    };
};

const authLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    message: 'Too many authentication attempts. Please try again in 15 minutes.'
});

const apiLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 240,
    message: 'Too many requests. Please slow down.'
});

const sensitiveLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 60,
    message: 'Too many requests for this action. Please try again later.'
});

module.exports = { createRateLimiter, authLimiter, apiLimiter, sensitiveLimiter };
