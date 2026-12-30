# Glowora Backend Setup Guide

## Prerequisites

- **Node.js** `22.x` (tested on `v22.17.1`)
- **Microsoft SQL Server** (Express / Developer / Standard)
- **ODBC Driver 18 for SQL Server** (installed on Windows)
- **SQL Server Management Studio (SSMS)** (optional, for inspection)

## 1. Environment Configuration

Copy `.env.example` to `.env` and fill in your real values:

```env
PORT=5050
NODE_ENV=development
CORS_ORIGIN=http://localhost:3000,http://localhost:5173

DB_SERVER=YOUR_MACHINE_NAME
DB_INSTANCE=SQLEXPRESS
DB_NAME=GloworaDB

# Generate a strong JWT secret:
# node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
JWT_SECRET=your_strong_random_secret
JWT_EXPIRES_IN=1d

DEFAULT_SHIPPING_FEE=100
MAX_IMAGES_PER_PRODUCT=8
MAX_IMAGE_SIZE_MB=5
```

> Never commit `.env` to Git. `.gitignore` already excludes it.

## 2. Install Dependencies

```bash
cd cos_backend
npm install
```

## 3. Run Database Migrations

Migration scripts are idempotent and preserve all existing data:

```bash
npm run migrate
```

## 4. Start the Server

Development (auto-reload with nodemon):
```bash
npm run dev
```

Production:
```bash
npm start
```

Verify health:
```
GET http://localhost:5050/api/health
```

## 5. Run Automated Tests

```bash
npm test
```

The test suite runs 15 end-to-end integration test groups against your configured `GloworaDB`, verifies authorization isolation, magic-byte image validation, multi-vendor order splits, stock deduction & cancellation restore, reviews, wishlist, notifications, and admin management, and automatically cleans up every test record it created without touching pre-existing data.

## 6. External Payment Gateway Setup (Optional)

### Cash on Delivery (COD)
Works immediately with zero external configuration.

### Chapa
1. Create a merchant account at Chapa and obtain your secret key and webhook secret.
2. Add to `.env`:
   ```env
   CHAPA_SECRET_KEY=CHASECK_...
   CHAPA_WEBHOOK_SECRET=your_webhook_secret
   CHAPA_BASE_URL=https://api.chapa.co/v1
   CHAPA_CALLBACK_URL=https://your-domain.com/api/payments/webhooks/chapa
   CHAPA_RETURN_URL=https://your-frontend.com/payment-complete
   ```
3. Point Chapa's webhook setting to `POST /api/payments/webhooks/chapa`.

### Telebirr
Requires Ethio Telecom merchant onboarding (`TELEBIRR_BASE_URL`, `TELEBIRR_APP_ID`, `TELEBIRR_APP_KEY`, `TELEBIRR_PUBLIC_KEY`, `TELEBIRR_SHORT_CODE`, `TELEBIRR_NOTIFY_URL`, `TELEBIRR_RETURN_URL`) and RSA request signing/verification with your merchant certificate.

## 7. Email Integration (Optional — Future)

Password reset and email verification flows require an SMTP service (e.g., SendGrid, Brevo, Amazon SES, or SMTP relay). Add `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM` once credentials are available.

## 8. Troubleshooting

- **ODBC / Connection error**: Ensure SQL Server (`SQLEXPRESS`) service is running and `DB_SERVER` / `DB_INSTANCE` match SSMS.
- **Invalid JWT_SECRET error on startup**: Ensure `JWT_SECRET` in `.env` is at least 16 characters (32+ recommended).
- **Images blocked by frontend**: Ensure `CORS_ORIGIN` includes your frontend origin (Helmet already sets `crossOriginResourcePolicy: 'cross-origin'`).
