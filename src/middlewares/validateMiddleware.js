const { sendError } = require('../utils/response');

const validate = (schema, source = 'body') => {
    return (req, res, next) => {
        const result = schema.safeParse(req[source]);
        if (!result.success) {
            const errors = result.error.issues.map((issue) => {
                const field = issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
                return `${field}${issue.message}`;
            });
            return sendError(res, 400, 'Validation failed.', errors);
        }

        if (source === 'body') {
            req.body = result.data;
        } else {
            req.validated = req.validated || {};
            req.validated[source] = result.data;
        }
        return next();
    };
};

module.exports = { validate };
