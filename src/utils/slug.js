const toSlug = (text) => {
    if (typeof text !== 'string') return '';
    return text
        .trim()
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 160);
};

const isSafeUrl = (value) => {
    if (!value) return true;
    if (typeof value !== 'string') return false;
    const trimmed = value.trim();
    if (trimmed.startsWith('/uploads/')) {
        return !trimmed.includes('..');
    }
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch (_) {
        return false;
    }
};

module.exports = { toSlug, isSafeUrl };
