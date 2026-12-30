const sendSuccess = (res, statusCode = 200, message = 'Operation completed successfully.', data = null, extra = {}) => {
    const payload = {
        success: true,
        message
    };

    if (data !== null && data !== undefined) {
        payload.data = data;
    }

    Object.assign(payload, extra);
    return res.status(statusCode).json(payload);
};

const sendError = (res, statusCode = 500, message = 'Internal server error.', errors = null) => {
    const payload = {
        success: false,
        message
    };

    if (errors && errors.length > 0) {
        payload.errors = errors;
    }

    return res.status(statusCode).json(payload);
};

const parsePositiveInt = (value) => {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        return null;
    }
    return parsed;
};

const parsePagination = (query, defaultLimit = 20, maxLimit = 100) => {
    const pageRaw = Number(query.page);
    const limitRaw = Number(query.limit);

    const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
    const limit = Number.isInteger(limitRaw) && limitRaw > 0
        ? Math.min(limitRaw, maxLimit)
        : defaultLimit;
    const offset = (page - 1) * limit;

    return { page, limit, offset };
};

const buildPaginationMeta = (total, page, limit) => {
    const totalPages = Math.max(1, Math.ceil(total / limit));
    return {
        total,
        page,
        limit,
        totalPages,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1
    };
};

module.exports = {
    sendSuccess,
    sendError,
    parsePositiveInt,
    parsePagination,
    buildPaginationMeta
};
