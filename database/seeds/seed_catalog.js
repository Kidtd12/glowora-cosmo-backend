/*
  Glowora Idempotent Catalog Seed Script
  - Preserves all pre-existing data (including UserID 1 & 2, StoreID 1, ProductID 1).
  - Creates 2 additional approved vendor stores (so Glowora showcases 3 active multi-vendor stores).
  - Seeds 12 active cosmetics products across all 7 categories with real studio product photos,
    realistic ETB pricing, discount badges, attributes, inventory, and StockMovements.
  - Safe to run multiple times without creating duplicates.
*/

const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const { sql, connectDB, closeDB, beginTransaction } = require('../../src/config/database');

const DEMO_SELLERS = [
  {
    fullName: 'Selamawit Bekele',
    email: 'selam@gloworastore.demo',
    phoneNumber: '0911234501',
    businessName: 'Selam Skin Lab',
    businessDescription: 'Botanical skincare formulations crafted for glowing, healthy skin in every climate.',
    storeName: 'Selam Skin Lab',
    storeSlug: 'selam-skin-lab',
    storeDescription: 'Dermatologist-inspired cleansers, hydrating serums, mineral sunscreens, and barrier care essentials.',
    contactEmail: 'hello@selamskinlab.example',
    contactPhone: '0911234501',
    logoURL: '/uploads/products/seed-rose-cleanser.jpg',
    bannerURL: '/uploads/products/seed-cream-jar.jpg',
  },
  {
    fullName: 'Hanna Tesfaye',
    email: 'luxe@gloworastore.demo',
    phoneNumber: '0911234502',
    businessName: 'Addis Luxe Beauty',
    businessDescription: 'Premium makeup palettes, velvet lipsticks, fine fragrances, and studio beauty tools.',
    storeName: 'Addis Luxe Beauty',
    storeSlug: 'addis-luxe-beauty',
    storeDescription: 'Editorial-grade makeup, signature rose perfumes, and rose-gold brush collections curated for beauty lovers.',
    contactEmail: 'care@addisluxebeauty.example',
    contactPhone: '0911234502',
    logoURL: '/uploads/products/seed-velvet-lipstick.jpg',
    bannerURL: '/uploads/products/seed-eyeshadow-palette.jpg',
  },
];

// Uses local studio product photos stored in uploads/products/
const PRODUCTS = [
  // Store: Glowora Beauty Store (existing StoreID 1)
  {
    storeSlug: 'glowora-beauty-store',
    categoryName: 'Skincare',
    productName: 'Radiance Vitamin C Serum',
    description: 'Concentrated 15% Vitamin C brightening serum with hyaluronic acid to visibly reduce dullness, soften fine lines, and leave skin luminous all day.',
    brand: 'Glowora',
    sku: 'GLW-SKN-101',
    price: 990,
    discountPrice: 790,
    stock: 35,
    reorderLevel: 8,
    isFeatured: true,
    imageFile: 'seed-vitamin-c-serum.jpg',
    attributes: { size: '30ml', skinType: 'All skin types', keyIngredient: '15% Vitamin C + HA' },
  },
  {
    storeSlug: 'glowora-beauty-store',
    categoryName: 'Skincare',
    productName: 'Hydrating Rose Face Cream',
    description: 'Silky rosewater and ceramide barrier moisturizer that delivers 24-hour hydration without heaviness for a plump, dewy complexion.',
    brand: 'Glowora',
    sku: 'GLW-SKN-102',
    price: 750,
    discountPrice: 599,
    stock: 28,
    reorderLevel: 6,
    isFeatured: true,
    imageFile: 'seed-cream-jar.jpg',
    attributes: { size: '50ml', skinType: 'Normal to Dry', finish: 'Dewy' },
  },
  {
    storeSlug: 'glowora-beauty-store',
    categoryName: 'Fragrance',
    productName: 'Bloom Rose Eau de Parfum',
    description: 'Romantic modern floral blending crushed damask rose, pink peony, and soft cashmere musk in a luminous glass flacon.',
    brand: 'Glowora',
    sku: 'GLW-FRG-103',
    price: 1490,
    discountPrice: 1190,
    stock: 18,
    reorderLevel: 5,
    isFeatured: true,
    imageFile: 'seed-rose-perfume.jpg',
    attributes: { size: '50ml', notes: 'Rose, Peony, Cashmere Musk', concentration: 'Eau de Parfum' },
  },
  {
    storeSlug: 'glowora-beauty-store',
    categoryName: 'Body Care',
    productName: 'Pure Hyaluronic Glow Body Oil',
    description: 'Lightweight clear botanical body oil infused with hyaluronic droplets, rosehip, and sweet almond to leave skin silky, luminous, and softly scented.',
    brand: 'Glowora',
    sku: 'GLW-BDY-104',
    price: 680,
    discountPrice: null,
    stock: 42,
    reorderLevel: 8,
    isFeatured: false,
    imageFile: 'seed-body-lotion.jpg',
    attributes: { size: '100ml', scent: 'Soft Rose & Almond', skinType: 'All skin types' },
  },

  // Store: Selam Skin Lab
  {
    storeSlug: 'selam-skin-lab',
    categoryName: 'Skincare',
    productName: 'Rosewater Foaming Cleanser',
    description: 'pH-balanced cloud-soft foaming facial wash infused with Damascus rose hydrosol and chamomile to lift away makeup without stripping.',
    brand: 'Selam Skin',
    sku: 'SSL-SKN-201',
    price: 540,
    discountPrice: 460,
    stock: 50,
    reorderLevel: 10,
    isFeatured: true,
    imageFile: 'seed-rose-cleanser.jpg',
    attributes: { size: '150ml', skinType: 'Sensitive & Combination', fragrance: 'Botanical Rose' },
  },
  {
    storeSlug: 'selam-skin-lab',
    categoryName: 'Sun Protection',
    productName: 'Invisible Glow SPF 50 Sunscreen',
    description: 'Broad-spectrum mineral SPF 50 daily shield that blends invisibly with zero white cast and leaves a smooth satin primer finish.',
    brand: 'Selam Skin',
    sku: 'SSL-SUN-202',
    price: 820,
    discountPrice: 695,
    stock: 32,
    reorderLevel: 8,
    isFeatured: true,
    imageFile: 'seed-spf50-sunscreen.jpg',
    attributes: { size: '50ml', spf: 'SPF 50 PA++++', finish: 'Invisible Satin' },
  },
  {
    storeSlug: 'selam-skin-lab',
    categoryName: 'Fragrance',
    productName: 'Midnight Velvet Rose Hair & Body Mist',
    description: 'Sumptuous faceted burgundy mist blending Turkish rose, warm amberwood, and soft vanilla to leave both hair and skin delicately perfumed all day.',
    brand: 'Selam Skin',
    sku: 'SSL-HAR-203',
    price: 950,
    discountPrice: 799,
    stock: 40,
    reorderLevel: 8,
    isFeatured: false,
    imageFile: 'seed-argan-shampoo.jpg',
    attributes: { size: '100ml', notes: 'Turkish Rose, Amberwood, Vanilla', alcoholFree: 'Hair-Safe Formula' },
  },
  {
    storeSlug: 'selam-skin-lab',
    categoryName: 'Haircare',
    productName: 'Deep Repair Keratin Hair Mask',
    description: 'Intensive weekly conditioning mask with plant keratin and rosehip oil that smooths frizz and revives stressed, brittle ends.',
    brand: 'Selam Skin',
    sku: 'SSL-HAR-204',
    price: 780,
    discountPrice: 640,
    stock: 22,
    reorderLevel: 5,
    isFeatured: false,
    imageFile: 'seed-hair-mask.jpg',
    attributes: { size: '200ml', hairType: 'All hair textures', usage: '1-2x weekly' },
  },

  // Store: Addis Luxe Beauty
  {
    storeSlug: 'addis-luxe-beauty',
    categoryName: 'Makeup',
    productName: 'Velvet Matte Crimson Lipstick',
    description: 'Weightless high-pigment matte lipstick enriched with jojoba oil for rich burgundy-crimson color that stays plush without drying lips.',
    brand: 'Addis Luxe',
    sku: 'ALB-MKP-301',
    price: 490,
    discountPrice: 349,
    stock: 60,
    reorderLevel: 12,
    isFeatured: true,
    imageFile: 'seed-velvet-lipstick.jpg',
    attributes: { shade: 'Crimson Velvet 01', finish: 'Velvet Matte', weight: '3.8g' },
  },
  {
    storeSlug: 'addis-luxe-beauty',
    categoryName: 'Makeup',
    productName: 'Luminous Silk Liquid Foundation',
    description: 'Buildable medium-coverage foundation delivering a natural skin-like glow with soft-focus blurring and comfortable all-day wear.',
    brand: 'Addis Luxe',
    sku: 'ALB-MKP-302',
    price: 1250,
    discountPrice: 999,
    stock: 26,
    reorderLevel: 6,
    isFeatured: false,
    imageFile: 'seed-foundation.jpg',
    attributes: { size: '30ml', finish: 'Natural Luminous', coverage: 'Medium Buildable' },
  },
  {
    storeSlug: 'addis-luxe-beauty',
    categoryName: 'Makeup',
    productName: 'Rose Gold 6-Shade Eyeshadow Palette',
    description: 'Curated six-pan palette blending buttery warm nudes, dusty rose, champagne shimmer, and rich burgundy for day-to-night eye looks.',
    brand: 'Addis Luxe',
    sku: 'ALB-MKP-303',
    price: 1150,
    discountPrice: 920,
    stock: 20,
    reorderLevel: 5,
    isFeatured: true,
    imageFile: 'seed-eyeshadow-palette.jpg',
    attributes: { shades: '6 Pans', finish: 'Matte & Shimmer', mirror: 'Included' },
  },
  {
    storeSlug: 'addis-luxe-beauty',
    categoryName: 'Beauty Tools',
    productName: 'Burgundy & Rose Gold 6-Piece Brush Set',
    description: 'Ultra-soft vegan synthetic brush collection with glossy burgundy handles and rose-gold ferrules for flawless blending and sculpting.',
    brand: 'Addis Luxe',
    sku: 'ALB-TLS-304',
    price: 1080,
    discountPrice: 890,
    stock: 30,
    reorderLevel: 6,
    isFeatured: true,
    imageFile: 'seed-brush-set.jpg',
    attributes: { pieces: '6 Brushes', bristles: 'Cruelty-Free Vegan Synthetic', handle: 'Burgundy & Rose Gold' },
  },
];

async function ensureDemoSeller(sellerData, tx) {
  const existingUser = await tx.request()
    .input('Email', sql.NVarChar(150), sellerData.email)
    .query('SELECT UserID FROM Users WHERE LOWER(Email) = @Email');

  let userID;
  if (existingUser.recordset.length > 0) {
    userID = existingUser.recordset[0].UserID;
  } else {
    const randomPassword = crypto.randomBytes(18).toString('base64url') + 'A1';
    const hash = await bcrypt.hash(randomPassword, 10);
    const created = await tx.request()
      .input('FullName', sql.NVarChar(150), sellerData.fullName)
      .input('Email', sql.NVarChar(150), sellerData.email)
      .input('Phone', sql.NVarChar(20), sellerData.phoneNumber)
      .input('PasswordHash', sql.NVarChar(255), hash)
      .query(`
        INSERT INTO Users (FullName, Email, PhoneNumber, PasswordHash, IsActive)
        OUTPUT INSERTED.UserID
        VALUES (@FullName, @Email, @Phone, @PasswordHash, 1)
      `);
    userID = created.recordset[0].UserID;
  }

  // Ensure Customer & Seller roles
  await tx.request()
    .input('UserID', sql.Int, userID)
    .query(`
      INSERT INTO UserRoles (UserID, RoleID)
      SELECT @UserID, r.RoleID FROM Roles r
      WHERE r.RoleName IN ('Customer', 'Seller')
        AND NOT EXISTS (SELECT 1 FROM UserRoles ur WHERE ur.UserID = @UserID AND ur.RoleID = r.RoleID)
    `);

  // Ensure approved SellerApplication
  const existingApp = await tx.request()
    .input('UserID', sql.Int, userID)
    .query(`SELECT TOP 1 ApplicationID FROM SellerApplications WHERE UserID = @UserID AND Status = 'Approved'`);

  let appID;
  if (existingApp.recordset.length > 0) {
    appID = existingApp.recordset[0].ApplicationID;
  } else {
    const appRes = await tx.request()
      .input('UserID', sql.Int, userID)
      .input('BusinessName', sql.NVarChar(150), sellerData.businessName)
      .input('BusinessDescription', sql.NVarChar(500), sellerData.businessDescription)
      .query(`
        INSERT INTO SellerApplications (UserID, BusinessName, BusinessDescription, Status, ReviewedAt)
        OUTPUT INSERTED.ApplicationID
        VALUES (@UserID, @BusinessName, @BusinessDescription, 'Approved', SYSDATETIME())
      `);
    appID = appRes.recordset[0].ApplicationID;
  }

  // Ensure SellerProfile
  const existingSP = await tx.request()
    .input('UserID', sql.Int, userID)
    .query('SELECT SellerID FROM SellerProfiles WHERE UserID = @UserID');

  let sellerID;
  if (existingSP.recordset.length > 0) {
    sellerID = existingSP.recordset[0].SellerID;
  } else {
    const spRes = await tx.request()
      .input('UserID', sql.Int, userID)
      .input('AppID', sql.Int, appID)
      .query(`
        INSERT INTO SellerProfiles (UserID, ApplicationID, IsSuspended)
        OUTPUT INSERTED.SellerID
        VALUES (@UserID, @AppID, 0)
      `);
    sellerID = spRes.recordset[0].SellerID;
  }

  // Ensure Store
  const existingStore = await tx.request()
    .input('StoreSlug', sql.NVarChar(170), sellerData.storeSlug)
    .query('SELECT StoreID FROM Stores WHERE StoreSlug = @StoreSlug');

  if (existingStore.recordset.length === 0) {
    await tx.request()
      .input('SellerID', sql.Int, sellerID)
      .input('StoreName', sql.NVarChar(150), sellerData.storeName)
      .input('StoreSlug', sql.NVarChar(170), sellerData.storeSlug)
      .input('Description', sql.NVarChar(500), sellerData.storeDescription)
      .input('LogoURL', sql.NVarChar(500), sellerData.logoURL)
      .input('BannerURL', sql.NVarChar(500), sellerData.bannerURL)
      .input('ContactEmail', sql.NVarChar(150), sellerData.contactEmail)
      .input('ContactPhone', sql.NVarChar(30), sellerData.contactPhone)
      .query(`
        INSERT INTO Stores (SellerID, StoreName, StoreSlug, Description, LogoURL, BannerURL, ContactEmail, ContactPhone, IsActive)
        VALUES (@SellerID, @StoreName, @StoreSlug, @Description, @LogoURL, @BannerURL, @ContactEmail, @ContactPhone, 1)
      `);
  }
}

async function seedCatalog() {
  await connectDB();
  const tx = await beginTransaction();

  try {
    for (const s of DEMO_SELLERS) {
      await ensureDemoSeller(s, tx);
    }

    const storesRes = await tx.request().query('SELECT StoreID, StoreSlug FROM Stores');
    const storeMap = new Map(storesRes.recordset.map((r) => [r.StoreSlug, r.StoreID]));

    const catsRes = await tx.request().query('SELECT CategoryID, CategoryName FROM Categories');
    const catMap = new Map(catsRes.recordset.map((r) => [r.CategoryName.toLowerCase(), r.CategoryID]));

    let inserted = 0;
    let skipped = 0;

    for (const p of PRODUCTS) {
      const storeID = storeMap.get(p.storeSlug);
      const categoryID = catMap.get(p.categoryName.toLowerCase());
      if (!storeID || !categoryID) {
        console.warn(`Skipping ${p.sku}: missing store (${p.storeSlug}) or category (${p.categoryName})`);
        continue;
      }

      const exists = await tx.request()
        .input('StoreID', sql.Int, storeID)
        .input('SKU', sql.NVarChar(100), p.sku)
        .query('SELECT ProductID FROM Products WHERE StoreID = @StoreID AND SKU = @SKU');

      if (exists.recordset.length > 0) {
        skipped++;
        continue;
      }

      const prodRes = await tx.request()
        .input('StoreID', sql.Int, storeID)
        .input('CategoryID', sql.Int, categoryID)
        .input('ProductName', sql.NVarChar(200), p.productName)
        .input('Description', sql.NVarChar(1000), p.description)
        .input('Brand', sql.NVarChar(100), p.brand)
        .input('SKU', sql.NVarChar(100), p.sku)
        .input('Price', sql.Decimal(12, 2), p.price)
        .input('DiscountPrice', sql.Decimal(12, 2), p.discountPrice)
        .input('IsFeatured', sql.Bit, p.isFeatured)
        .input('Attributes', sql.NVarChar(sql.MAX), JSON.stringify(p.attributes))
        .query(`
          INSERT INTO Products (
            StoreID, CategoryID, ProductName, Description, Brand, SKU,
            Price, DiscountPrice, Status, IsFeatured, Attributes, CreatedAt
          )
          OUTPUT INSERTED.ProductID
          VALUES (
            @StoreID, @CategoryID, @ProductName, @Description, @Brand, @SKU,
            @Price, @DiscountPrice, 'Active', @IsFeatured, @Attributes, SYSDATETIME()
          )
        `);

      const productID = prodRes.recordset[0].ProductID;

      await tx.request()
        .input('ProductID', sql.Int, productID)
        .input('Stock', sql.Int, p.stock)
        .input('Reorder', sql.Int, p.reorderLevel)
        .query(`
          INSERT INTO Inventory (ProductID, QuantityInStock, ReservedQuantity, ReorderLevel)
          VALUES (@ProductID, @Stock, 0, @Reorder)
        `);

      await tx.request()
        .input('ProductID', sql.Int, productID)
        .input('Stock', sql.Int, p.stock)
        .query(`
          INSERT INTO StockMovements (ProductID, MovementType, Quantity, Note)
          VALUES (@ProductID, 'StockIn', @Stock, 'Initial catalog seed stock')
        `);

      await tx.request()
        .input('ProductID', sql.Int, productID)
        .input('ImageURL', sql.NVarChar(500), `/uploads/products/${p.imageFile}`)
        .query(`
          INSERT INTO ProductImages (ProductID, ImageURL, IsPrimary, DisplayOrder)
          VALUES (@ProductID, @ImageURL, 1, 0)
        `);

      inserted++;
    }

    await tx.commit();
    console.log(`Catalog seed complete! Inserted: ${inserted}, Skipped (already exists): ${skipped}`);
  } catch (error) {
    await tx.rollback();
    console.error('Seed failed:', error.message);
    process.exitCode = 1;
  } finally {
    await closeDB();
  }
}

if (require.main === module) {
  seedCatalog();
}

module.exports = { seedCatalog };
