/*
  Glowora Database Migration 001: Enhance Existing Schema
  Safe to run multiple times (idempotent). Preserves all existing data.
*/

-- 1. SellerProfiles: suspension tracking
IF COL_LENGTH('dbo.SellerProfiles', 'IsSuspended') IS NULL
    ALTER TABLE dbo.SellerProfiles
        ADD IsSuspended BIT NOT NULL CONSTRAINT DF_SellerProfiles_IsSuspended DEFAULT (0);
GO

IF COL_LENGTH('dbo.SellerProfiles', 'SuspensionReason') IS NULL
    ALTER TABLE dbo.SellerProfiles
        ADD SuspensionReason NVARCHAR(500) NULL;
GO

IF COL_LENGTH('dbo.SellerProfiles', 'SuspendedAt') IS NULL
    ALTER TABLE dbo.SellerProfiles
        ADD SuspendedAt DATETIME2 NULL;
GO

IF COL_LENGTH('dbo.SellerProfiles', 'UpdatedAt') IS NULL
    ALTER TABLE dbo.SellerProfiles
        ADD UpdatedAt DATETIME2 NULL;
GO

-- 2. Stores: banner, contact info, updated timestamp
IF COL_LENGTH('dbo.Stores', 'BannerURL') IS NULL
    ALTER TABLE dbo.Stores
        ADD BannerURL NVARCHAR(500) NULL;
GO

IF COL_LENGTH('dbo.Stores', 'ContactEmail') IS NULL
    ALTER TABLE dbo.Stores
        ADD ContactEmail NVARCHAR(150) NULL;
GO

IF COL_LENGTH('dbo.Stores', 'ContactPhone') IS NULL
    ALTER TABLE dbo.Stores
        ADD ContactPhone NVARCHAR(30) NULL;
GO

IF COL_LENGTH('dbo.Stores', 'UpdatedAt') IS NULL
    ALTER TABLE dbo.Stores
        ADD UpdatedAt DATETIME2 NULL;
GO

-- 3. Products: discount price, featured flag, JSON attributes
IF COL_LENGTH('dbo.Products', 'DiscountPrice') IS NULL
    ALTER TABLE dbo.Products
        ADD DiscountPrice DECIMAL(12, 2) NULL;
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE name = 'CK_Products_DiscountPrice' AND parent_object_id = OBJECT_ID('dbo.Products')
)
    ALTER TABLE dbo.Products
        ADD CONSTRAINT CK_Products_DiscountPrice
        CHECK (DiscountPrice IS NULL OR (DiscountPrice > 0 AND DiscountPrice < Price));
GO

IF COL_LENGTH('dbo.Products', 'IsFeatured') IS NULL
    ALTER TABLE dbo.Products
        ADD IsFeatured BIT NOT NULL CONSTRAINT DF_Products_IsFeatured DEFAULT (0);
GO

IF COL_LENGTH('dbo.Products', 'Attributes') IS NULL
    ALTER TABLE dbo.Products
        ADD Attributes NVARCHAR(MAX) NULL;
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.check_constraints
    WHERE name = 'CK_Products_Attributes_Json' AND parent_object_id = OBJECT_ID('dbo.Products')
)
    ALTER TABLE dbo.Products
        ADD CONSTRAINT CK_Products_Attributes_Json
        CHECK (Attributes IS NULL OR ISJSON(Attributes) = 1);
GO

-- 4. Categories: updated timestamp
IF COL_LENGTH('dbo.Categories', 'UpdatedAt') IS NULL
    ALTER TABLE dbo.Categories
        ADD UpdatedAt DATETIME2 NULL;
GO

-- 5. Orders: shipping snapshot, cancellation metadata, notes
IF COL_LENGTH('dbo.Orders', 'ShippingSnapshot') IS NULL
    ALTER TABLE dbo.Orders
        ADD ShippingSnapshot NVARCHAR(MAX) NULL;
GO

IF COL_LENGTH('dbo.Orders', 'CancellationReason') IS NULL
    ALTER TABLE dbo.Orders
        ADD CancellationReason NVARCHAR(500) NULL;
GO

IF COL_LENGTH('dbo.Orders', 'CancelledAt') IS NULL
    ALTER TABLE dbo.Orders
        ADD CancelledAt DATETIME2 NULL;
GO

IF COL_LENGTH('dbo.Orders', 'Notes') IS NULL
    ALTER TABLE dbo.Orders
        ADD Notes NVARCHAR(500) NULL;
GO

-- 6. SellerOrders: tracking, rejection reason, updated timestamp
IF COL_LENGTH('dbo.SellerOrders', 'RejectionReason') IS NULL
    ALTER TABLE dbo.SellerOrders
        ADD RejectionReason NVARCHAR(500) NULL;
GO

IF COL_LENGTH('dbo.SellerOrders', 'TrackingNumber') IS NULL
    ALTER TABLE dbo.SellerOrders
        ADD TrackingNumber NVARCHAR(100) NULL;
GO

IF COL_LENGTH('dbo.SellerOrders', 'UpdatedAt') IS NULL
    ALTER TABLE dbo.SellerOrders
        ADD UpdatedAt DATETIME2 NULL;
GO

-- 7. Payments: currency, idempotency key, gateway response, updated timestamp
IF COL_LENGTH('dbo.Payments', 'Currency') IS NULL
    ALTER TABLE dbo.Payments
        ADD Currency NVARCHAR(10) NOT NULL CONSTRAINT DF_Payments_Currency DEFAULT ('ETB');
GO

IF COL_LENGTH('dbo.Payments', 'IdempotencyKey') IS NULL
    ALTER TABLE dbo.Payments
        ADD IdempotencyKey NVARCHAR(100) NULL;
GO

IF NOT EXISTS (
    SELECT 1 FROM sys.indexes
    WHERE name = 'UX_Payments_IdempotencyKey' AND object_id = OBJECT_ID('dbo.Payments')
)
    CREATE UNIQUE NONCLUSTERED INDEX UX_Payments_IdempotencyKey
        ON dbo.Payments (IdempotencyKey)
        WHERE IdempotencyKey IS NOT NULL;
GO

IF COL_LENGTH('dbo.Payments', 'GatewayResponse') IS NULL
    ALTER TABLE dbo.Payments
        ADD GatewayResponse NVARCHAR(MAX) NULL;
GO

IF COL_LENGTH('dbo.Payments', 'UpdatedAt') IS NULL
    ALTER TABLE dbo.Payments
        ADD UpdatedAt DATETIME2 NULL;
GO

-- 8. Reviews: updated timestamp
IF COL_LENGTH('dbo.Reviews', 'UpdatedAt') IS NULL
    ALTER TABLE dbo.Reviews
        ADD UpdatedAt DATETIME2 NULL;
GO

-- 9. ActivityLogs table for admin system activity auditing
IF OBJECT_ID('dbo.ActivityLogs', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.ActivityLogs (
        LogID INT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        UserID INT NULL,
        Action NVARCHAR(100) NOT NULL,
        EntityType NVARCHAR(100) NULL,
        EntityID INT NULL,
        Details NVARCHAR(1000) NULL,
        IPAddress NVARCHAR(64) NULL,
        CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_ActivityLogs_CreatedAt DEFAULT (SYSDATETIME()),
        CONSTRAINT FK_ActivityLogs_Users FOREIGN KEY (UserID) REFERENCES dbo.Users(UserID)
    );
END;
GO

-- 10. Performance indexes
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Products_StoreID_Status' AND object_id = OBJECT_ID('dbo.Products'))
    CREATE NONCLUSTERED INDEX IX_Products_StoreID_Status ON dbo.Products (StoreID, Status);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Products_CategoryID_Status' AND object_id = OBJECT_ID('dbo.Products'))
    CREATE NONCLUSTERED INDEX IX_Products_CategoryID_Status ON dbo.Products (CategoryID, Status);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Products_Status_CreatedAt' AND object_id = OBJECT_ID('dbo.Products'))
    CREATE NONCLUSTERED INDEX IX_Products_Status_CreatedAt ON dbo.Products (Status, CreatedAt DESC);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Products_IsFeatured_Status' AND object_id = OBJECT_ID('dbo.Products'))
    CREATE NONCLUSTERED INDEX IX_Products_IsFeatured_Status ON dbo.Products (IsFeatured, Status) WHERE IsFeatured = 1;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_ProductImages_ProductID_Order' AND object_id = OBJECT_ID('dbo.ProductImages'))
    CREATE NONCLUSTERED INDEX IX_ProductImages_ProductID_Order ON dbo.ProductImages (ProductID, IsPrimary DESC, DisplayOrder ASC);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_StockMovements_ProductID_CreatedAt' AND object_id = OBJECT_ID('dbo.StockMovements'))
    CREATE NONCLUSTERED INDEX IX_StockMovements_ProductID_CreatedAt ON dbo.StockMovements (ProductID, CreatedAt DESC);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Orders_UserID_CreatedAt' AND object_id = OBJECT_ID('dbo.Orders'))
    CREATE NONCLUSTERED INDEX IX_Orders_UserID_CreatedAt ON dbo.Orders (UserID, CreatedAt DESC);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Orders_OrderStatus_CreatedAt' AND object_id = OBJECT_ID('dbo.Orders'))
    CREATE NONCLUSTERED INDEX IX_Orders_OrderStatus_CreatedAt ON dbo.Orders (OrderStatus, CreatedAt DESC);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SellerOrders_StoreID_Status' AND object_id = OBJECT_ID('dbo.SellerOrders'))
    CREATE NONCLUSTERED INDEX IX_SellerOrders_StoreID_Status ON dbo.SellerOrders (StoreID, FulfillmentStatus, CreatedAt DESC);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SellerOrders_OrderID' AND object_id = OBJECT_ID('dbo.SellerOrders'))
    CREATE NONCLUSTERED INDEX IX_SellerOrders_OrderID ON dbo.SellerOrders (OrderID);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_OrderItems_SellerOrderID' AND object_id = OBJECT_ID('dbo.OrderItems'))
    CREATE NONCLUSTERED INDEX IX_OrderItems_SellerOrderID ON dbo.OrderItems (SellerOrderID);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_OrderItems_ProductID' AND object_id = OBJECT_ID('dbo.OrderItems'))
    CREATE NONCLUSTERED INDEX IX_OrderItems_ProductID ON dbo.OrderItems (ProductID);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Payments_OrderID' AND object_id = OBJECT_ID('dbo.Payments'))
    CREATE NONCLUSTERED INDEX IX_Payments_OrderID ON dbo.Payments (OrderID, CreatedAt DESC);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Reviews_ProductID_Status' AND object_id = OBJECT_ID('dbo.Reviews'))
    CREATE NONCLUSTERED INDEX IX_Reviews_ProductID_Status ON dbo.Reviews (ProductID, Status, CreatedAt DESC);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Notifications_UserID_IsRead_CreatedAt' AND object_id = OBJECT_ID('dbo.Notifications'))
    CREATE NONCLUSTERED INDEX IX_Notifications_UserID_IsRead_CreatedAt ON dbo.Notifications (UserID, IsRead, CreatedAt DESC);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Addresses_UserID' AND object_id = OBJECT_ID('dbo.Addresses'))
    CREATE NONCLUSTERED INDEX IX_Addresses_UserID ON dbo.Addresses (UserID, IsDefault DESC);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SellerApplications_UserID_Status' AND object_id = OBJECT_ID('dbo.SellerApplications'))
    CREATE NONCLUSTERED INDEX IX_SellerApplications_UserID_Status ON dbo.SellerApplications (UserID, Status);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_ActivityLogs_UserID_CreatedAt' AND object_id = OBJECT_ID('dbo.ActivityLogs'))
    CREATE NONCLUSTERED INDEX IX_ActivityLogs_UserID_CreatedAt ON dbo.ActivityLogs (UserID, CreatedAt DESC);
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_ActivityLogs_Action_CreatedAt' AND object_id = OBJECT_ID('dbo.ActivityLogs'))
    CREATE NONCLUSTERED INDEX IX_ActivityLogs_Action_CreatedAt ON dbo.ActivityLogs (Action, CreatedAt DESC);
GO
