# Glowora Multi-Vendor Cosmetics Marketplace Backend

A secure, modular, production-ready REST API backend for **Glowora**, a multi-vendor cosmetics and beauty products marketplace built with **Node.js**, **Express 5**, and **Microsoft SQL Server** (`mssql` + `msnodesqlv8`).

## Architecture Overview

```text
cos_backend/
├── database/
│   ├── schema.sql
│   └── migrations/
│       └── 001_enhance_schema.sql   # Idempotent schema enhancements & indexes
├── src/
│   ├── app.js                       # Express app, Helmet, CORS, rate limiting, routes
│   ├── server.js                    # Startup, env validation, graceful shutdown
│   ├── config/
│   │   └── database.js              # SQL Server pool & transaction wrapper
│   ├── controllers/
│   │   ├── adminController.js       # Admin dashboard, users, sellers, orders, logs, coupons
│   │   ├── authController.js        # Registration, login, /me
│   │   ├── cartController.js        # Private cart with live DB pricing & coupon preview
│   │   ├── categoryController.js    # Hierarchical categories CRUD
│   │   ├── checkoutController.js    # Multi-vendor checkout, stock locking, COD/gateway
│   │   ├── inventoryController.js   # Stock levels, adjustments, StockMovements history
│   │   ├── notificationController.js# In-app REST notifications
│   │   ├── orderController.js       # Customer & seller order lifecycle + transitions
│   │   ├── paymentController.js     # Payment methods, initiate, COD confirm, Chapa webhook
│   │   ├── productController.js     # Seller CRUD + public search/filter/sort/discovery
│   │   ├── productImageController.js# Multi-upload, magic-byte check, primary, reorder, delete
│   │   ├── reviewController.js      # Verified-purchase reviews & rating distribution
│   │   ├── sellerController.js      # Applications, profile, real-time dashboard metrics
│   │   ├── storeController.js       # Store CRUD, logo/banner upload, public browsing
│   │   ├── userController.js        # Profile, password change, deactivation, addresses
│   │   └── wishlistController.js    # Private customer wishlist
│   ├── middlewares/
│   │   ├── authMiddleware.js        # JWT + live DB active/role verification, suspension guard
│   │   ├── errorMiddleware.js       # Centralized JSON 404 & safe error handling
│   │   ├── rateLimitMiddleware.js   # Sliding-window rate limiters
│   │   ├── uploadMiddleware.js      # Multer disk storage + MIME/ext/size guards
│   │   └── validateMiddleware.js    # Reusable Zod middleware
│   ├── routes/                      # Clean Express routers mounted under /api/*
│   ├── services/
│   │   └── paymentService.js        # Payment abstraction (COD, Chapa, Telebirr)
│   └── utils/
│       ├── activityLogger.js        # Non-blocking audit logging to ActivityLogs
│       ├── errors.js                # AppError helper
│       ├── fileValidation.js        # Magic-byte JPEG/PNG/WebP checker & safe unlink
│       ├── notificationService.js   # Single & admin broadcast notifications
│       ├── orderTransitions.js      # State machines, parent sync, stock restore
│       ├── response.js              # Consistent JSON response & pagination helpers
│       ├── runMigrations.js         # Batch-aware SQL migration runner
│       └── slug.js                  # Slug generator & safe URL validator
├── tests/
│   └── api.test.js                  # 15-suite live SQL Server integration tests
├── uploads/
│   ├── products/
│   └── stores/
├── .env.example
├── .gitignore
├── package.json
├── API_DOCUMENTATION.md
├── DATABASE_DOCUMENTATION.md
├── SETUP_GUIDE.md
└── README.md
```

## Quick Start

1. Configure `.env` (copy from `.env.example` — never commit `.env`).
2. Install dependencies: `npm install`
3. Run idempotent migrations: `npm run migrate`
4. Start development server: `npm run dev` (runs at `http://localhost:5050`)
5. Run integration tests: `npm test`

## Roles

- **Customer** — Browse catalog/stores, manage profile & addresses, cart, checkout, orders, cancel eligible orders, verified reviews, wishlist, notifications, apply as seller.
- **Seller** — All Customer abilities plus seller dashboard, store management, logo/banner upload, product CRUD, image management, inventory tracking, and isolated fulfillment of their own `SellerOrders`.
- **Admin** — Full platform oversight: dashboard stats, approve/reject/suspend/reactivate sellers, manage users, stores, products (including featuring), categories, orders, COD payment confirmation, reviews, coupons, commission rates, announcements, and activity logs.

## Security Highlights

- Parameterized SQL queries across the entire codebase (zero string interpolation of user input).
- `bcryptjs` (cost 12) password hashing; hashes are never returned in responses.
- JWT verification backed by live SQL Server lookup checking `IsActive` and fresh roles (instant revocation on deactivation, immediate access on seller approval).
- Magic-byte file validation (JPEG/PNG/WebP) rejecting spoofed uploads and preventing path traversal.
- Transactional inventory locking (`UPDLOCK, ROWLOCK`) preventing overselling and negative stock.
- Helmet security headers, configurable CORS, 1 MB JSON body limit, in-memory rate limiting, idempotency keys on checkout/payments, and HMAC-SHA256 webhook verification with `crypto.timingSafeEqual`.
- Centralized error handling prevents exposing internal SQL Server errors or stack traces.

## Remaining External Integrations

- **Chapa**: Architecture and HMAC webhook handler are ready; add `CHAPA_SECRET_KEY` and `CHAPA_WEBHOOK_SECRET` (plus callback/return URLs) in `.env` to activate live payments.
- **Telebirr**: Provider status and placeholder adapter are in place; requires Ethio Telecom merchant credentials (`TELEBIRR_*`) and RSA signing certificate integration.
- **Email (SMTP)**: Password reset and email verification are documented in `SETUP_GUIDE.md` and require an SMTP provider before activation.
