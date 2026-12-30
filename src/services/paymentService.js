const crypto = require('crypto');

/*
  Glowora Payment Provider Abstraction
  - CashOnDelivery (COD): fully operational out of the box
  - Chapa: architecture ready; requires CHAPA_SECRET_KEY & CHAPA_WEBHOOK_SECRET in .env
  - Telebirr: architecture ready; requires TELEBIRR_* credentials in .env

  Never invents API credentials and never trusts frontend-only payment confirmations.
*/

const SUPPORTED_METHODS = ['CashOnDelivery', 'Chapa', 'Telebirr'];

const getProviderStatus = () => {
    return {
        CashOnDelivery: {
            available: true,
            mode: 'live',
            description: 'Pay in cash when your order is delivered.'
        },
        Chapa: {
            available: Boolean(process.env.CHAPA_SECRET_KEY && process.env.CHAPA_WEBHOOK_SECRET),
            mode: process.env.CHAPA_SECRET_KEY ? 'configured' : 'awaiting_credentials',
            missingEnv: [
                !process.env.CHAPA_SECRET_KEY ? 'CHAPA_SECRET_KEY' : null,
                !process.env.CHAPA_WEBHOOK_SECRET ? 'CHAPA_WEBHOOK_SECRET' : null
            ].filter(Boolean)
        },
        Telebirr: {
            available: Boolean(
                process.env.TELEBIRR_BASE_URL &&
                process.env.TELEBIRR_APP_ID &&
                process.env.TELEBIRR_APP_KEY &&
                process.env.TELEBIRR_SHORT_CODE
            ),
            mode: process.env.TELEBIRR_APP_ID ? 'configured' : 'awaiting_credentials',
            missingEnv: [
                !process.env.TELEBIRR_BASE_URL ? 'TELEBIRR_BASE_URL' : null,
                !process.env.TELEBIRR_APP_ID ? 'TELEBIRR_APP_ID' : null,
                !process.env.TELEBIRR_APP_KEY ? 'TELEBIRR_APP_KEY' : null,
                !process.env.TELEBIRR_SHORT_CODE ? 'TELEBIRR_SHORT_CODE' : null
            ].filter(Boolean)
        }
    };
};

const generateTransactionReference = (prefix = 'GLW') => {
    const timestamp = Date.now().toString(36).toUpperCase();
    const random = crypto.randomBytes(4).toString('hex').toUpperCase();
    return `${prefix}-${timestamp}-${random}`;
};

const initiatePayment = async ({ paymentMethod, orderNumber, amount, currency = 'ETB', customer, reference }) => {
    if (paymentMethod === 'CashOnDelivery') {
        return {
            provider: 'CashOnDelivery',
            status: 'Pending',
            transactionReference: reference || generateTransactionReference('COD'),
            checkoutUrl: null,
            message: 'Cash on Delivery selected. Payment will be collected upon delivery.',
            raw: { method: 'CashOnDelivery', orderNumber, amount, currency }
        };
    }

    if (paymentMethod === 'Chapa') {
        if (!process.env.CHAPA_SECRET_KEY) {
            const err = new Error('Chapa payment gateway is not configured on this server.');
            err.statusCode = 503;
            err.isOperational = true;
            throw err;
        }
        // Chapa initialization contract (only executed when real credentials exist)
        const baseUrl = (process.env.CHAPA_BASE_URL || 'https://api.chapa.co/v1').replace(/\/$/, '');
        const txRef = reference || generateTransactionReference('CHP');
        const response = await fetch(`${baseUrl}/transaction/initialize`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${process.env.CHAPA_SECRET_KEY}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                amount: String(amount),
                currency,
                email: customer.email,
                first_name: customer.fullName.split(' ')[0] || customer.fullName,
                last_name: customer.fullName.split(' ').slice(1).join(' ') || 'Customer',
                phone_number: customer.phoneNumber || undefined,
                tx_ref: txRef,
                callback_url: process.env.CHAPA_CALLBACK_URL || undefined,
                return_url: process.env.CHAPA_RETURN_URL || undefined
            })
        });
        const data = await response.json();
        if (!response.ok || data.status !== 'success') {
            const err = new Error(data.message || 'Unable to initialize Chapa payment.');
            err.statusCode = 502;
            err.isOperational = true;
            throw err;
        }
        return {
            provider: 'Chapa',
            status: 'Pending',
            transactionReference: txRef,
            checkoutUrl: data.data?.checkout_url || null,
            message: 'Redirect customer to Chapa checkout URL to complete payment.',
            raw: data
        };
    }

    if (paymentMethod === 'Telebirr') {
        if (
            !process.env.TELEBIRR_BASE_URL ||
            !process.env.TELEBIRR_APP_ID ||
            !process.env.TELEBIRR_APP_KEY ||
            !process.env.TELEBIRR_SHORT_CODE
        ) {
            const err = new Error('Telebirr payment gateway is not configured on this server.');
            err.statusCode = 503;
            err.isOperational = true;
            throw err;
        }
        const err = new Error('Telebirr signing/transport requires merchant certificate configuration. See SETUP_GUIDE.md.');
        err.statusCode = 503;
        err.isOperational = true;
        throw err;
    }

    const err = new Error(`Unsupported payment method: ${paymentMethod}`);
    err.statusCode = 400;
    err.isOperational = true;
    throw err;
};

// Verify HMAC-SHA256 webhook signature securely using constant-time comparison
const verifyHmacSignature = (rawBody, signatureHeader, secret) => {
    if (!rawBody || !signatureHeader || !secret) {
        return false;
    }
    const expected = crypto
        .createHmac('sha256', secret)
        .update(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody))
        .digest('hex');

    const provided = String(signatureHeader).trim();
    const expectedBuf = Buffer.from(expected, 'utf8');
    const providedBuf = Buffer.from(provided, 'utf8');

    if (expectedBuf.length !== providedBuf.length) {
        return false;
    }
    return crypto.timingSafeEqual(expectedBuf, providedBuf);
};

module.exports = {
    SUPPORTED_METHODS,
    getProviderStatus,
    generateTransactionReference,
    initiatePayment,
    verifyHmacSignature
};
