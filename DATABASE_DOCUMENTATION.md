# Glowora Database Documentation

Database engine: **Microsoft SQL Server** (`GloworaDB`)  
Driver: `mssql` + `msnodesqlv8` (ODBC Driver 18 for SQL Server)

## Tables Overview (28 Total)

### Existing Core Tables (27 — preserved intact)

| Table | Purpose | Key Constraints |
|-------|---------|-----------------|
| `Users` | User accounts (hashed passwords) | UQ `Email` |
| `Roles` | `Customer`, `Seller`, `Admin` | UQ `RoleName` |
| `UserRoles` | Many-to-many user/role mapping | PK `(UserID, RoleID)` |
| `Addresses` | Customer shipping addresses | FK `UserID` |
| `SellerApplications` | Seller onboarding applications | CK `Status` (`Pending`, `Approved`, `Rejected`) |
| `SellerProfiles` | Approved seller records | UQ `UserID`, UQ `ApplicationID` |
| `Stores` | Multi-vendor storefronts (1 per seller) | UQ `SellerID`, UQ `StoreSlug` |
| `Categories` | Hierarchical product categories | UQ `CategoryName`, self-FK `ParentCategoryID` |
| `Products` | Vendor product catalog | UQ `(StoreID, SKU)`, CK `Price > 0`, CK `Status` (`Draft`/`Active`/`Inactive`) |
| `ProductImages` | Product gallery images | FK `ProductID` |
| `Inventory` | Live stock & reserved counts per product | UQ `ProductID`, CK `QuantityInStock >= 0`, CK `ReservedQuantity <= QuantityInStock` |
| `StockMovements` | Immutable stock audit log | CK `MovementType` (`StockIn`/`Sale`/`Return`/`Adjustment`), CK `Quantity > 0` |
| `Carts` | User shopping carts | Filtered UQ `UserID WHERE Status = 'Active'` |
| `CartItems` | Line items inside carts | UQ `(CartID, ProductID)`, CK `Quantity > 0` |
| `Orders` | Parent customer order | UQ `OrderNumber`, CK `OrderStatus`, CK `PaymentStatus` |
| `SellerOrders` | Vendor-specific order splits with commission | UQ `(OrderID, StoreID)`, CK `FulfillmentStatus` |
| `OrderItems` | Purchased item snapshots per vendor order | CK `UnitPrice > 0`, `Quantity > 0` |
| `Payments` | Payment transactions & references | Filtered UQ `TransactionReference`, CK `PaymentStatus` |
| `CommissionRates` | Platform commission percentage history | Filtered UQ `IsActive WHERE IsActive = 1` |
| `Coupons` | Promotional discount codes | UQ `CouponCode`, CK date/type/usage |
| `CouponRedemptions` | Coupon usage per order | UQ `OrderID` |
| `SellerPayouts` | Seller payout ledger (schema ready) | CK `PayoutStatus` |
| `SellerPayoutItems` | Line items linked to payouts | UQ `SellerOrderID` |
| `Reviews` | Customer product reviews & ratings | UQ `(UserID, ProductID)`, CK `Rating 1..5`, CK `Status` |
| `Wishlists` | One wishlist per user | UQ `UserID` |
| `WishlistItems` | Products saved in wishlist | UQ `(WishlistID, ProductID)` |
| `Notifications` | In-app notifications per user | FK `UserID` |

### New Table Added by Migration 001

| Table | Purpose |
|-------|---------|
| `ActivityLogs` | Admin-auditable system activity trail (`LogID`, `UserID`, `Action`, `EntityType`, `EntityID`, `Details`, `IPAddress`, `CreatedAt`) |

## Migration 001 (`database/migrations/001_enhance_schema.sql`)

All changes are idempotent (safe to re-run) and non-destructive:

- `SellerProfiles`: added `IsSuspended`, `SuspensionReason`, `SuspendedAt`, `UpdatedAt`.
- `Stores`: added `BannerURL`, `ContactEmail`, `ContactPhone`, `UpdatedAt`.
- `Products`: added `DiscountPrice` (with `CK_Products_DiscountPrice`), `IsFeatured`, `Attributes` (with `ISJSON` check).
- `Categories`: added `UpdatedAt`.
- `Orders`: added `ShippingSnapshot`, `CancellationReason`, `CancelledAt`, `Notes`.
- `SellerOrders`: added `RejectionReason`, `TrackingNumber`, `UpdatedAt`.
- `Payments`: added `Currency` (default `'ETB'`), `IdempotencyKey` (filtered unique index), `GatewayResponse`, `UpdatedAt`.
- `Reviews`: added `UpdatedAt`.
- Created `ActivityLogs`.
- Added 19 targeted non-clustered performance indexes covering products, images, stock movements, orders, seller orders, order items, payments, reviews, notifications, addresses, applications, and activity logs.

## Running Migrations Safely

```bash
npm run migrate
```

The runner (`src/utils/runMigrations.js`) reads all `.sql` files in `database/migrations/` in alphabetical order, splits on `GO` batch separators, and executes each batch sequentially.

## Key Relationships

```text
Users 1──1 Wishlists 1──* WishlistItems *──1 Products
Users 1──* Carts 1──* CartItems *──1 Products
Users 1──* Addresses
Users 1──* SellerApplications 1──1 SellerProfiles 1──1 Stores 1──* Products
Categories (self-parent) 1──* Products 1──1 Inventory
Products 1──* StockMovements
Products 1──* ProductImages
Products 1──* Reviews (linked to OrderItems for verified-purchase badge)
Orders 1──* SellerOrders 1──* OrderItems
Orders 1──* Payments
Orders 1──0..1 CouponRedemptions *──1 Coupons
Users 1──* Notifications
Users 1──* ActivityLogs
```
