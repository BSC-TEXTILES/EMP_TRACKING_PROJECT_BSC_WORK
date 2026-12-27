import { execute, queryOne } from './index.js';
const DEFAULT_STORE_DIRECTORY = [
    {
        slug: 'ground',
        levelName: 'Ground Floor',
        title: 'Daily Wear & Blouse Sections',
        icon: 'layers',
        imageUrl: 'https://images.unsplash.com/photo-1583391733958-65e2782b5fb2?auto=format&fit=crop&q=80&w=1200',
        description: 'High-volume daily wear, comfortable cottons, synthetics, and essential blouse materials.',
        sections: [
            { slug: 'sec_g_1', name: 'Cotton Sarees', items: ['9 Yard Saree', 'Belgaum Saree', 'Chiffon Ambar', 'Cotton Fancy', 'Cotton Saree', 'Devara Saree', 'Dola Fancy', 'Gadwal Fancy', 'Ilakal Cotton', 'Kerala Cotton', 'Linen Brasso', 'Linen Cotton', 'Linen Dola Silk', 'Linen Fancy', 'Linen Printed', 'Mulmul Cotton', 'Pure Cotton', 'Ready Saree', 'Seico Cotton', 'Voil Saree'] },
            { slug: 'sec_g_2', name: 'Blouse Counter', items: ['Blouse Material', 'Blouse Mtr Than', 'Blouse Rdy Pc Bndle', 'Blouse Ready Piece', 'Last Piece Net Rate', 'Lining Cloth', 'Longcloth', 'Poplene', 'Readymade Blouse', 'Saree Fall', 'Saree Petticoat Satin', 'Saree Pettycoat', 'Saree Shape Wear'] },
            { slug: 'sec_g_3', name: 'Synthetic Sarees', items: ['Catalog Fancy', 'Crape Silk Fancy', 'Designer Fancy', 'Embroidery Saree GF', 'Fancy Saree GF', 'Georgette Embroidery', 'Heavy Embroidery', 'Net Embroidery', 'Print Fancy', 'Synthetic Arco Border', 'Synthetic Border', 'Synthetic Chiffon', 'Synthetic Fancy', 'Synthetic Georgette', 'Synthetic Group', 'Synthetic Renial', 'Synthetic Saree GF', 'Synthetic Satin Border', 'Synthetic Turkey', 'Vichitra Embroidery'] },
            { slug: 'sec_g_4', name: 'Artsilk Sarees', items: ['Arni Saree GF', 'Artsilk Embose', 'Artsilk Fancy', 'Artsilk Paithani', 'Artsilk Saree Dryclean', 'Artsilk Soft Saree', 'Artsilk Tissue Saree'] },
            { slug: 'sec_g_5', name: 'Rawsilk Sarees', items: ['Art Crape Contrast', 'Art Crape Self', 'Georjett Saree DC', 'Raw Silk Saree Dryclean', 'Rawsilk Banarasi', 'Rawsilk Embroidery', 'Rawsilk Group', 'Satin Fancy', 'Softy Fancy'] },
        ],
    },
    {
        slug: 'first',
        levelName: 'First Floor',
        title: 'Exclusive Pure Silks & Designer Wear',
        icon: 'sparkles',
        imageUrl: 'https://images.unsplash.com/photo-1605001011157-72782b71946c?auto=format&fit=crop&q=80&w=1200',
        description: 'Premium destination featuring exclusive collections, pure silks, and intricate designer pieces.',
        sections: [
            { slug: 'sec_1_1', name: 'Exclusive Sarees', items: ['Exclusive Banarasi', 'Exclusive Bandani', 'Exclusive Designer', 'Exclusive Dola Silk', 'Exclusive Fancy Saree', 'Exclusive Kathan Silk', 'Exclusive Net Saree', 'Exclusive Tussar Saree', 'Pure Georgette Saree'] },
            { slug: 'sec_1_2', name: 'Fancy Cotton', items: ['Cotton 9 Yard Saree', 'Exclusive Cotton Saree', 'Fancy Cotton Saree', 'Fancy Ilkal Saree', 'Jijamatha Thop Saree', 'Narayanpet Saree', 'Paithani Thop Saree', 'Pure Silk Mix Cotton Saree', 'Silk Mix Thop Saree'] },
            { slug: 'sec_1_3', name: 'Artmix', items: ['Art Resham Saree', 'Art Resham Stonework', 'Art Resham Work Saree', 'Art Silk Saree Paithani', 'Nylon Banaras', 'Nylon Banaras 9 Yard', 'Silk/Art Mix Saree', 'Soft Silk/Art Mix Saree'] },
            { slug: 'sec_1_4', name: 'Fancy Sarees', items: ['Art Crepe Printed', 'Fancy Chiffon Saree', 'Fancy Crepe Saree', 'Fancy Dola Silk Saree', 'Fancy Embroidery Saree', 'Fancy Georgette Saree', 'Fancy Kolkata Saree', 'Fancy Linen Saree', 'Fancy Organza Saree', 'Fancy Roll', 'Fancy Saree FF', 'Fancy Satin Saree', 'Fancy Semi Khathai', 'Fancy Soft Saree', 'Fancy Tissue Saree', 'Fancy Turkey Saree', 'Fancy Work Saree', 'Oldfancy', 'Oldpure', 'Rawsilk Fancy Saree', 'Saree Bel', 'Silk Fancy Saree'] },
            { slug: 'sec_1_5', name: 'Pure Silk', items: ['Banaras Pure Satin Silk', 'Crepe Silk Saree', 'Gold Touch Jari Saree', 'Kalki Handloom Saree', 'Malai/Soft Silk Saree', 'Printed Silk Saree', 'Pure Banaras Saree', 'Pure Gadwal Saree', 'Pure Khatan Silk Saree', 'Pure Silk 9 Yard', 'Pure Silk Pavda Pce', 'Pure Silk Pure Zari', 'Pure Silk Saree', 'Pure Silk Soft Saree', 'Pure Silk Tissue', 'Pure Silk Saree Box', 'Silk Madi Plain', 'Silk Madi Work', 'Silk Mix Madi Saree', 'Silkee Pure Silk', 'Silver Touch Jari Saree'] },
            { slug: 'sec_1_6', name: 'Dress Material (Premium)', items: ['Premium unstitched fabric combinations', 'Bridal Fabric Sets'] },
        ],
    },
    {
        slug: 'second',
        levelName: 'Second Floor',
        title: 'Dress Materials, Kurtis & Innerwear',
        icon: 'shirt',
        imageUrl: 'https://images.unsplash.com/photo-1567401893414-76b7b1e5a7a5?auto=format&fit=crop&q=80&w=1200',
        description: "Contemporary ladies' wear, unstitched dress materials, comfortable innerwear, and kids section.",
        sections: [
            { slug: 'sec_2_1', name: 'Ladies Top', items: ['Chudidhar Pant', 'Cotton Pant', 'Girls Nightwear', 'Ladies Cardigan', 'Ladies Chudidar', 'Ladies Crop Top', 'Ladies Frock', 'Ladies Gown', 'Ladies Inner Wear', 'Ladies Jeans', 'Ladies Jeggings', 'Ladies Kurthi', 'Ladies Leggings', 'Ladies Nighty', 'Ladies Palazzo', 'Ladies Pant', 'Ladies Patiyala', 'Ladies Shawl', 'Ladies Shirt', 'Ladies Shorts', 'Ladies Skirt', 'Ladies Sweater', 'Ladies Sweatshirt', 'Ladies T-Shirt', 'Ladies Top'] },
            { slug: 'sec_2_2', name: 'Dress Material', items: ['Banarasi Dress Material', 'Boutique Dress Material', 'Chanderi Dress Material', 'Chiffon Dress Material', 'Chudidhar Material', 'Cotton Dress Material', 'Crape Dress Material', 'Designer Dress Material', 'Dress Material Box', 'Dress Material SF', 'Fancy Dress Material', 'Georgette Dress Material', 'Handloom Dress Material', 'Kerala Dress Material', 'Khatan Dress Material', 'Linen Dress Material', 'Net Dress Material', 'Printed Dress Material', 'Pure Silk Dress Material', 'Synthetic Dress Material', 'Unstitched Dress Material', 'Work Dress Material'] },
            { slug: 'sec_2_3', name: 'Ladies Innerwear', items: ['Bra', 'Camisole', 'Innerwear Set', 'Panty', 'Shapewear', 'Slip', 'Thermal Set'] },
            { slug: 'sec_2_4', name: 'Accessories', items: ['Dupatta', 'Leggings Ankle', 'Stole'] },
            { slug: 'sec_2_5', name: 'Kids Wear', items: ['Baba Suit', 'Frock', 'Kids Nightwear', 'Shirts', 'T-Shirts', 'Shorts', 'Skirts'] },
        ],
    },
    {
        slug: 'third',
        levelName: 'Third Floor',
        title: 'Menswear, Accessories & Home',
        icon: 'briefcase',
        imageUrl: 'https://images.unsplash.com/photo-1602810318383-e386cc2a3ccf?auto=format&fit=crop&q=80&w=1200',
        description: 'Menswear from casual to ethnic, suiting fabrics, complete home furnishings, and dhoties.',
        sections: [
            { slug: 'sec_3_1', name: 'Mens Readymade', items: ["Men's 3/4", "Men's Apron", "Men's Barmoda", "Men's Denim Jacket", "Men's Footwear", "Men's Jacket", "Men's Jeans", "Men's Jeans Scheme", "Men's Jerkin", "Men's Night Pant", "Men's Night Suit", "Men's Raincoat", "Men's Raincoat 18", "Men's Shirt", "Men's Shirt Dhothi Set", "Men's Shirt Formals", "Men's Shirt Kurtha", "Men's Silk Shirt", "Men's Sweat Shirt", "Men's Sweatter", "Men's T-Shirt", "Men's Trouser", "Men's Trouser Formals", "Men's White Shirt", "Men's Winter Jacket", 'Offer Accessories 18', 'Offer Accessories 5', 'Shorts'] },
            { slug: 'sec_3_2', name: 'Mens Undergarments', items: ['Banian Color', 'Banian White', 'Banian White Premium', 'Boxer Brief', 'Boxers', 'Brief', 'Brief Premium', 'Trunk', 'Trunk Premium'] },
            { slug: 'sec_3_3', name: 'Suiting & Shirting', items: ['Ethnic Fabric', 'Pant-Shirt Piece Packed', 'Shirting', 'Shirting 120+', 'Shirting Big Width', 'Shirting Big Width 275+', 'Shirting Big Width 550+', 'Shirting Last Piece', 'Shirting Linen', 'Shirting Piece Packed', 'Shirting Silk', 'Silk Shirting Piece', 'Suiting', 'Suiting 1000+', 'Suiting 300+', 'Suiting 500+', 'Suiting Last Piece', 'Suiting Piece Packed', 'Suiting Than'] },
            { slug: 'sec_3_4', name: 'Mens Ethnic Wear', items: ['Festival Kurtha Set', "Men's Blazer", "Men's Coat Suit 2Pcs", "Men's Coat Suit 3Pcs", "Men's Coat Suit 5Pcs", "Men's Dhothi Set", "Men's Ethenic Kurtha", "Men's Ethenic Pyjama", "Men's Indo Western Suit", "Men's Jodhpuri Suit", "Men's Kurtha Jacket Set", "Men's Kurtha Set", "Men's Mojdi", "Men's Pyjama", "Men's Safa", "Men's Semi Indo Western", "Men's Sherwani", "Men's Sherwani Veil", "Men's Waistcoat", 'Silk Shirting Piece'] },
            { slug: 'sec_3_5', name: 'Dhoties Section', items: ['Dhothi Pair', 'Dhothi Set', 'Dhothi Single', 'Dhothi Spl Disc', 'Gandhi Topi', 'Haara', 'Jamkhana Sqft A', 'Kambli', 'Long Cloths', 'Lungi Checks', 'Lungi Print', 'Lungi White', 'Madi', 'Madi-Shally Set', 'Neerpanche', 'Patta/Poplene', 'Peta', 'Ready Curtain', 'Ready Drawer', 'Ready Net', 'Shawl', 'Shelly', 'Shining Cloth', 'Silk Madi-Shalley Set', 'Topi', 'Towel 50+', 'Vastra'] },
            { slug: 'sec_3_6', name: 'Mens Accessories', items: ['Face Mask', 'Handkerchief', "Men's Accessories A", "Men's Accessories C", "Men's Artificial Jewellery", "Men's Back Bag", "Men's Belt", "Men's Bow Tie", "Men's Deodrant Spray", "Men's Footwear", "Men's Perfume", "Men's Pin Cuflinks", "Men's Pocket Square", "Men's Sandal", "Men's Shoes", "Men's Skull", "Men's Socks", "Men's Sunglass", "Men's Suspenders", "Men's Tie", "Men's Tie Combo Set", "Men's Wallet", "Men's Watch", 'Offer Accessories 12', 'Offer Accessories 18', 'Offer Accessories 28', 'Offer Accessories 5', 'Room Freshner', 'Sports Cap', 'Talcum Powder'] },
            { slug: 'sec_3_7', name: 'Home Furnishing', items: ['Bed Cloth', 'Bed Sheets', 'Bedsheet Fitted/Protector Set', 'Bedspread Print', 'Bedspread Set', 'Blanket', 'Carpet', 'Chapi', 'Curtain Accessories', 'Curtain Cloth', 'Curtain Track', 'Dewan Set', 'Dohar/Quilt', 'Floor Mat Pvc', 'Floor Mat Pvc 18%', 'Furnishings', 'Grass Roll Mat', 'Haara', 'Home Accessories', 'Home Accessories A', 'Jamkhana', 'Kichen Apron', 'Korea/Mink Blanket', 'Kurl-On Mattresses 18', 'Mat', "Men's Sweatter", 'Mufler', 'Napkins', 'Pillow Cover', 'Plastic Mat', 'Polo/Light Blanket', 'Ready Curtain', 'Ready Drawer', 'Ready Mattresses', 'Ready Net', 'Ready Pillow', 'Shawl', 'Slim Mattresses', 'Sofa Material', 'Sofa Material A', 'Table Cloth', 'Table Mat Pvc', 'Towel', 'Towel 50+', 'Turkey Towel', 'Umbrella', 'Winter Cap', 'Yoga Mat'] },
        ],
    },
];
/** Which department the sections that come with the app belong to. Home Furnishing has none. */
const DEPARTMENT_OF = [
    ['Saree Department', ['sec_g_1', 'sec_g_2', 'sec_g_3', 'sec_g_4', 'sec_g_5', 'sec_1_1', 'sec_1_2', 'sec_1_3', 'sec_1_4', 'sec_1_5']],
    ['Ladies Department', ['sec_1_6', 'sec_2_1', 'sec_2_2', 'sec_2_3', 'sec_2_4']],
    ['Kids Department', ['sec_2_5']],
    ['Mens Department', ['sec_3_1', 'sec_3_2', 'sec_3_3', 'sec_3_4', 'sec_3_5', 'sec_3_6']],
];
let ready = null;
/** Once for each start of the server. */
export function ensureStoreDirectorySchemaAndSeed() {
    ready ??= prepare().catch((err) => { ready = null; throw err; });
    return ready;
}
async function prepare() {
    await execute(`CREATE TABLE IF NOT EXISTS store_directory_floors (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    slug VARCHAR(64) NOT NULL,
    level_name VARCHAR(120) NOT NULL,
    title VARCHAR(180) NOT NULL,
    description TEXT NULL,
    icon VARCHAR(64) NOT NULL DEFAULT 'layers',
    image_url VARCHAR(500) NULL,
    sort_order INT NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_store_dir_floor_slug (slug),
    KEY idx_store_dir_floor_sort (sort_order)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS store_directory_sections (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    floor_id BIGINT UNSIGNED NOT NULL,
    slug VARCHAR(80) NOT NULL,
    name VARCHAR(160) NOT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_store_dir_sec_slug (floor_id, slug),
    KEY idx_store_dir_sec_floor (floor_id, sort_order)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    await execute(`CREATE TABLE IF NOT EXISTS store_directory_items (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    section_id BIGINT UNSIGNED NOT NULL,
    name VARCHAR(200) NOT NULL,
    image_url VARCHAR(500) NULL,
    video_url VARCHAR(500) NULL,
    notes TEXT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY idx_store_dir_item_sec (section_id, sort_order)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    // Who added it: a head changes what heads of their store added, never the managers' own list.
    await execute('ALTER TABLE store_directory_sections ADD COLUMN created_by BIGINT UNSIGNED NULL').catch(() => { });
    await execute('ALTER TABLE store_directory_items ADD COLUMN created_by BIGINT UNSIGNED NULL').catch(() => { });
    // The directory is one list for all stores, and each store has its own department rows: the name links them.
    const departmentIsNew = await execute('ALTER TABLE store_directory_sections ADD COLUMN department_name VARCHAR(160) NULL').then(() => true, () => false);
    await execute(`CREATE TABLE IF NOT EXISTS store_directory_progress (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    employee_id BIGINT UNSIGNED NOT NULL,
    floor_id BIGINT UNSIGNED NOT NULL,
    completed TINYINT(1) NOT NULL DEFAULT 1,
    completed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_store_dir_progress (employee_id, floor_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`).catch(() => { });
    const cntRow = await queryOne('SELECT COUNT(*) AS cnt FROM store_directory_floors').catch(() => null);
    if (cntRow && Number(cntRow.cnt) === 0) {
        for (let fi = 0; fi < DEFAULT_STORE_DIRECTORY.length; fi++) {
            const fl = DEFAULT_STORE_DIRECTORY[fi];
            const fRes = await execute(`INSERT INTO store_directory_floors (slug, level_name, title, description, icon, image_url, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?)`, [fl.slug, fl.levelName, fl.title, fl.description, fl.icon, fl.imageUrl, fi]);
            const floorId = fRes.insertId;
            for (let si = 0; si < fl.sections.length; si++) {
                const sec = fl.sections[si];
                const sRes = await execute(`INSERT INTO store_directory_sections (floor_id, slug, name, sort_order)
           VALUES (?, ?, ?, ?)`, [floorId, sec.slug, sec.name, si]);
                const sectionId = sRes.insertId;
                for (let ii = 0; ii < sec.items.length; ii++) {
                    await execute(`INSERT INTO store_directory_items (section_id, name, sort_order) VALUES (?, ?, ?)`, [sectionId, sec.items[ii], ii]);
                }
            }
        }
    }
    // Only when the column is new, so a department somebody changed or emptied later stays as it is.
    if (departmentIsNew) {
        for (const [name, slugs] of DEPARTMENT_OF) {
            await execute(`UPDATE store_directory_sections SET department_name = ? WHERE department_name IS NULL AND slug IN (${slugs.map(() => '?').join(',')})`, [name, ...slugs]);
        }
    }
}
//# sourceMappingURL=ensureStoreDirectorySeed.js.map