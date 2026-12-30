# Glowora API Documentation

Base URL: `http://localhost:5050/api`

## Response Format

Success:
```json
{
  "success": true,
  "message": "Operation completed successfully.",
  "data": {}
}
```
Error:
```json
{
  "success": false,
  "message": "Invalid request.",
  "errors": []
}
```

Note: Existing legacy endpoints (`register`, `login`, `me`, `seller-applications`, `sellers/store`, `sellers/products`, `products/:id/images`) also keep top-level compatibility keys (`token`, `user`, `product`, `store`, `images`, `count`, `applications`) alongside `data`.

Authentication header for protected routes:
```
Authorization: Bearer <JWT_TOKEN>
```

---

## Health

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/` | Public | API welcome message |
| GET | `/api/health` | Public | Health check with timestamp |

---

## Authentication (`/api/auth`)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/auth/register` | Public | Register a new Customer (`fullName`, `email`, `phoneNumber?`, `password`) |
| POST | `/api/auth/login` | Public | Authenticate user and receive JWT (`email`, `password`) |
| GET | `/api/auth/me` | Protected | Return fresh DB profile, roles, and seller status |

---

## Users & Addresses (`/api/users`)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/users/profile` | Protected | Get logged-in user profile |
| PUT/PATCH | `/api/users/profile` | Protected | Update `fullName`, `phoneNumber` |
| PUT | `/api/users/change-password` | Protected | Change password (`currentPassword`, `newPassword`) |
| DELETE | `/api/users/account` | Protected | Soft-deactivate account (requires `{ password }`) |
| GET | `/api/users/addresses` | Protected | List saved shipping addresses |
| POST | `/api/users/addresses` | Protected | Create address (`receiverName`, `phoneNumber`, `region`, `city`, `subCity?`, `woreda?`, `streetAddress`, `landmark?`, `isDefault?`) |
| PUT/PATCH | `/api/users/addresses/:addressId` | Protected | Update own address |
| DELETE | `/api/users/addresses/:addressId` | Protected | Delete own address (blocked if linked to orders) |

---

## Sellers (`/api/sellers`)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| POST | `/api/sellers/apply` | Protected | Submit seller application (`businessName`, `businessDescription?`) |
| GET | `/api/sellers/application-status` | Protected | Track own application status & history |
| GET | `/api/sellers/profile` | Seller | Get seller profile and store summary |
| GET | `/api/sellers/dashboard` | Seller | Real-time metrics: products, inventory, orders, sales, commission, net earnings |
| GET | `/api/sellers/store` | Seller | Get own store |
| POST | `/api/sellers/store` | Seller (active) | Create store (`storeName`, `description?`, `logoURL?`, `bannerURL?`, `contactEmail?`, `contactPhone?`) |
| PUT/PATCH | `/api/sellers/store` | Seller (active) | Update own store details & active status |
| POST | `/api/sellers/store/logo` | Seller (active) | Upload store logo (`multipart/form-data`, field `logo`) |
| POST | `/api/sellers/store/banner` | Seller (active) | Upload store banner (`multipart/form-data`, field `banner`) |
| GET | `/api/sellers/products` | Seller | List own products (supports `?page`, `limit`, `status`, `search`) |
| POST | `/api/sellers/products` | Seller (active) | Create product (`productName`, `sku`, `price`, `categoryID`, `discountPrice?`, `description?`, `brand?`, `stockQuantity?`, `reorderLevel?`, `status?`, `attributes?`) |
| PUT/PATCH | `/api/sellers/products/:productId` | Seller (active) | Update own product |
| PATCH | `/api/sellers/products/:productId/status` | Seller (active) | Update status (`Draft`, `Active`, `Inactive`) |
| DELETE | `/api/sellers/products/:productId` | Seller (active) | Delete product (safely archives to `Inactive` if it has order/review history) |
| POST | `/api/sellers/products/:productId/images` | Seller (active) | Upload up to 5 images (max 8 total per product, field `images`, magic-byte verified) |
| PATCH | `/api/sellers/products/:productId/images/reorder` | Seller (active) | Reorder images (`{ imageIDs: [id1, id2, ...] }`) |
| PATCH | `/api/sellers/products/:productId/images/:imageId/primary` | Seller (active) | Set primary image |
| DELETE | `/api/sellers/products/:productId/images/:imageId` | Seller (active) | Delete product image & auto-promote next primary |
| GET | `/api/sellers/inventory` | Seller | Inventory summary & list (`?filter=low_stock\|out_of_stock`) |
| GET | `/api/sellers/products/:productId/inventory` | Seller | View stock for own product |
| PUT/PATCH | `/api/sellers/products/:productId/inventory` | Seller (active) | Update stock (`movementType`+`quantity`, `newQuantityInStock`, or `reorderLevel`, `note?`) |
| GET | `/api/sellers/products/:productId/inventory/movements` | Seller | Paginated `StockMovements` history |
| GET | `/api/sellers/orders` | Seller | List seller's own vendor orders (`?page`, `limit`, `status`) |
| GET | `/api/sellers/orders/:sellerOrderId` | Seller | View own vendor order details (strict seller isolation) |
| PATCH | `/api/sellers/orders/:sellerOrderId/status` | Seller (active) | Transition status (`Processing`, `Shipped`, `Delivered`, `Cancelled`; `trackingNumber?`, `rejectionReason?`) |

---

## Public Stores (`/api/stores`)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/stores` | Public | List active stores (`?page`, `limit`, `search`) |
| GET | `/api/stores/:identifier` | Public | Get active store by `StoreID` or `StoreSlug` |
| GET | `/api/stores/:identifier/products` | Public | Paginated active products for a store |

---

## Categories (`/api/categories`)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/categories` | Public / Admin | Active categories (`?tree=true` for hierarchy; Admins can pass `?includeInactive=true`) |
| GET | `/api/categories/:id` | Public / Admin | Category details & active children |
| POST | `/api/categories` | Admin | Create category (`categoryName`, `description?`, `parentCategoryID?`, `isActive?`) |
| PUT/PATCH | `/api/categories/:id` | Admin | Update category |
| DELETE | `/api/categories/:id` | Admin | Delete category (blocked if products or subcategories exist) |

---

## Products (`/api/products`)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/products` | Public | Search/filter/sort/paginate (`?search`, `brand`, `categoryId`, `storeId`, `minPrice`, `maxPrice`, `inStock=true`, `featured=true`, `sort=price_asc\|price_desc\|newest\|popularity`, `page`, `limit`) |
| GET | `/api/products/featured` | Public | Featured active products |
| GET | `/api/products/new-arrivals` | Public | Newest active products |
| GET | `/api/products/best-sellers` | Public | Best-selling active products |
| GET | `/api/products/:productId` | Public / Owner / Admin | Product details with images, stock, ratings |
| GET | `/api/products/:productId/images` | Public | Ordered product images |
| GET | `/api/products/:productId/related` | Public | Related products by category/brand |

---

## Cart (`/api/cart`)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/cart` | Protected | View cart with live DB prices, vendor breakdown, optional `?couponCode=` preview |
| POST | `/api/cart/items` | Protected | Add product (`{ productID, quantity }`) |
| PUT/PATCH | `/api/cart/items/:cartItemId` | Protected | Update quantity (`{ quantity }`) |
| DELETE | `/api/cart/items/:cartItemId` | Protected | Remove item from cart |
| DELETE | `/api/cart` | Protected | Clear all items in cart |

---

## Checkout & Orders (`/api/checkout`, `/api/orders`)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/checkout/review` | Protected | Preview cart, saved addresses, available payment methods, validation issues |
| POST | `/api/checkout` | Protected | Place multi-vendor order (`{ addressID, paymentMethod, couponCode?, notes?, idempotencyKey? }`) |
| GET | `/api/orders` | Protected | Customer order history (`?page`, `limit`, `status`) |
| GET | `/api/orders/:orderId` | Protected | Order detail with vendor splits, items, shipping snapshot, and payments |
| POST | `/api/orders/:orderId/cancel` | Protected | Cancel eligible order (`Pending`/`Confirmed`) & restore stock |

---

## Payments (`/api/payments`)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/payments/methods` | Public | Payment methods & gateway configuration status |
| POST | `/api/payments/initiate` | Protected | Initiate payment for an existing unpaid order (`{ orderID, paymentMethod, idempotencyKey? }`) |
| GET | `/api/payments/order/:orderId` | Protected / Admin | View payment history for an order |
| POST | `/api/payments/webhooks/chapa` | HMAC Verified | Chapa webhook callback (`x-chapa-signature` verified with `CHAPA_WEBHOOK_SECRET`) |
| POST | `/api/payments/:paymentId/confirm-cod` | Admin | Confirm Cash on Delivery payment collected |

---

## Reviews (`/api/reviews`)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/reviews/product/:productId` | Public | Approved reviews, average rating & 1–5 rating distribution |
| GET | `/api/reviews/my` | Protected | Logged-in customer's own reviews |
| POST | `/api/reviews` | Protected | Submit review (verified-purchase check: requires delivered order item) |
| PUT/PATCH | `/api/reviews/:reviewId` | Protected | Update own review |
| DELETE | `/api/reviews/:reviewId` | Protected / Admin | Delete own review (or any review as Admin) |

---

## Wishlist (`/api/wishlist`)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/wishlist` | Protected | List wishlisted products |
| GET | `/api/wishlist/check/:productId` | Protected | Check `{ isWishlisted: boolean }` |
| POST | `/api/wishlist/items` | Protected | Add product (`{ productID }`) |
| DELETE | `/api/wishlist/items/:productId` | Protected | Remove product |

---

## Notifications (`/api/notifications`)

| Method | Endpoint | Auth | Description |
|--------|----------|------|-------------|
| GET | `/api/notifications` | Protected | Paginated notifications & `unreadCount` (`?unreadOnly=true`) |
| PATCH | `/api/notifications/read-all` | Protected | Mark all notifications as read |
| PATCH | `/api/notifications/:notificationId/read` | Protected | Mark one notification as read |
| DELETE | `/api/notifications/:notificationId` | Protected | Delete notification |

---

## Admin (`/api/admin` — Admin role required)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/admin/dashboard` | Real-time platform stats |
| GET | `/api/admin/seller-applications` | Filter by `?status=Pending\|Approved\|Rejected\|All` |
| PUT | `/api/admin/seller-applications/:id/approve` | Approve seller, create `SellerProfile`, grant `Seller` role |
| PUT | `/api/admin/seller-applications/:id/reject` | Reject with `{ rejectionReason }` |
| GET | `/api/admin/sellers` | List sellers (`?suspended=true\|false`) |
| PATCH | `/api/admin/sellers/:sellerId/suspend` | Suspend seller (`{ reason? }`) |
| PATCH | `/api/admin/sellers/:sellerId/reactivate` | Reactivate seller |
| GET | `/api/admin/users` | Paginated users with roles (`?search`) |
| PATCH | `/api/admin/users/:userId/status` | Activate/deactivate user (`{ isActive: boolean }`) |
| GET | `/api/admin/stores` | List all stores |
| PATCH | `/api/admin/stores/:storeId/status` | Enable/disable store (`{ isActive: boolean }`) |
| GET | `/api/admin/products` | List all products (`?status`, `search`) |
| PATCH | `/api/admin/products/:productId` | Update `status` and/or `isFeatured` |
| GET | `/api/admin/orders` | List all orders (`?status`, `search`) |
| POST | `/api/admin/orders/:orderId/cancel` | Cancel order, restore stock, refund paid status |
| GET | `/api/admin/payments` | List all payment records (`?status`) |
| GET | `/api/admin/reviews` | List all reviews (`?status`) |
| PATCH | `/api/admin/reviews/:reviewId/status` | Moderate review (`Pending`, `Approved`, `Rejected`) |
| GET | `/api/admin/coupons` | List coupons |
| POST | `/api/admin/coupons` | Create coupon |
| GET | `/api/admin/commission-rate` | View commission rate history |
| PUT | `/api/admin/commission-rate` | Set active platform commission percentage |
| POST | `/api/admin/announcements` | Broadcast notification (`All`, `Customer`, `Seller`, `Admin`) |
| GET | `/api/admin/activity-logs` | View paginated system audit logs |
