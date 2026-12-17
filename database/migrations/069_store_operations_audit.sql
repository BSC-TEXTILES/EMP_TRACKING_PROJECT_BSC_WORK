-- 069: Store Operations Audit — 12-section SOP master, draft/submitted audits,
-- Need Action issue workflow (priority, corrective action, due date, verification),
-- issue history, evidence attachments, and the 44-task BSC opening SOP seed.
--
-- Non-destructive and idempotent: only widens column types, adds columns/tables
-- and inserts seed rows keyed by seed_key (INSERT IGNORE). Existing tasks,
-- audits and items are never modified or removed. Existing audit reports are
-- marked 'submitted' through the new column's default, matching how they were saved.

-- ---------------------------------------------------------------- sop_tasks
-- Department was a 4-value ENUM; the BSC SOP uses 12 sections. VARCHAR keeps every existing value.
ALTER TABLE sop_tasks MODIFY COLUMN department VARCHAR(120) NOT NULL;
ALTER TABLE sop_tasks MODIFY COLUMN description TEXT NULL;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sop_tasks' AND COLUMN_NAME = 'tag');
SET @s := IF(@c = 0, 'ALTER TABLE sop_tasks ADD COLUMN tag VARCHAR(120) NULL AFTER title', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sop_tasks' AND COLUMN_NAME = 'location_id');
SET @s := IF(@c = 0, 'ALTER TABLE sop_tasks ADD COLUMN location_id BIGINT UNSIGNED NULL AFTER floor_id', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sop_tasks' AND COLUMN_NAME = 'version');
SET @s := IF(@c = 0, 'ALTER TABLE sop_tasks ADD COLUMN version INT NOT NULL DEFAULT 1 AFTER is_active', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'sop_tasks' AND COLUMN_NAME = 'seed_key');
SET @s := IF(@c = 0, 'ALTER TABLE sop_tasks ADD COLUMN seed_key VARCHAR(40) NULL AFTER version, ADD UNIQUE KEY uq_sop_tasks_seed_key (seed_key)', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- ------------------------------------------------------ floor_audit_reports
SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'floor_audit_reports' AND COLUMN_NAME = 'status');
SET @s := IF(@c = 0, "ALTER TABLE floor_audit_reports ADD COLUMN status ENUM('draft','submitted') NOT NULL DEFAULT 'submitted' AFTER shift", 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'floor_audit_reports' AND COLUMN_NAME = 'declared_at');
SET @s := IF(@c = 0, 'ALTER TABLE floor_audit_reports ADD COLUMN declared_at DATETIME(3) NULL AFTER submitted_at', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'floor_audit_reports' AND COLUMN_NAME = 'verified_by');
SET @s := IF(@c = 0, 'ALTER TABLE floor_audit_reports ADD COLUMN verified_by BIGINT UNSIGNED NULL AFTER declared_at, ADD COLUMN verified_at DATETIME(3) NULL AFTER verified_by', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

-- -------------------------------------------------------- floor_audit_items
ALTER TABLE floor_audit_items MODIFY COLUMN task_description_snapshot TEXT NULL;
ALTER TABLE floor_audit_items MODIFY COLUMN department_snapshot VARCHAR(120) NOT NULL;
ALTER TABLE floor_audit_items MODIFY COLUMN action_status
  ENUM('open','in_progress','resolved','pending_verification','reopened') NOT NULL DEFAULT 'open';

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'floor_audit_items' AND COLUMN_NAME = 'tag_snapshot');
SET @s := IF(@c = 0, 'ALTER TABLE floor_audit_items ADD COLUMN tag_snapshot VARCHAR(120) NULL AFTER task_title_snapshot', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'floor_audit_items' AND COLUMN_NAME = 'sop_version_snapshot');
SET @s := IF(@c = 0, 'ALTER TABLE floor_audit_items ADD COLUMN sop_version_snapshot INT NULL AFTER sort_order_snapshot', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'floor_audit_items' AND COLUMN_NAME = 'na_reason');
SET @s := IF(@c = 0, 'ALTER TABLE floor_audit_items ADD COLUMN na_reason VARCHAR(500) NULL AFTER notes', 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'floor_audit_items' AND COLUMN_NAME = 'issue_priority');
SET @s := IF(@c = 0, "ALTER TABLE floor_audit_items
  ADD COLUMN issue_priority ENUM('low','medium','high','critical') NULL AFTER na_reason,
  ADD COLUMN assigned_department VARCHAR(120) NULL AFTER issue_priority,
  ADD COLUMN corrective_action VARCHAR(1000) NULL AFTER assigned_department,
  ADD COLUMN due_date DATE NULL AFTER corrective_action,
  ADD COLUMN resolution_notes VARCHAR(1000) NULL AFTER due_date,
  ADD COLUMN resolved_at DATETIME(3) NULL AFTER resolution_notes,
  ADD COLUMN verified_by BIGINT UNSIGNED NULL AFTER reviewed_at,
  ADD COLUMN verified_at DATETIME(3) NULL AFTER verified_by,
  ADD KEY idx_audit_item_due (action_status, due_date)", 'SELECT 1');
PREPARE st FROM @s; EXECUTE st; DEALLOCATE PREPARE st;

CREATE TABLE IF NOT EXISTS floor_audit_item_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  item_id BIGINT UNSIGNED NOT NULL,
  actor_id BIGINT UNSIGNED NULL,
  action VARCHAR(40) NOT NULL,
  from_status VARCHAR(40) NULL,
  to_status VARCHAR(40) NULL,
  notes VARCHAR(1000) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_audit_item_history_item (item_id, created_at),
  CONSTRAINT fk_audit_item_history_item FOREIGN KEY (item_id) REFERENCES floor_audit_items (id) ON DELETE CASCADE,
  CONSTRAINT fk_audit_item_history_actor FOREIGN KEY (actor_id) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS floor_audit_item_evidence (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  item_id BIGINT UNSIGNED NOT NULL,
  file_id BIGINT UNSIGNED NOT NULL,
  uploaded_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_audit_item_evidence (item_id, file_id),
  KEY idx_audit_item_evidence_file (file_id),
  CONSTRAINT fk_audit_evidence_item FOREIGN KEY (item_id) REFERENCES floor_audit_items (id) ON DELETE CASCADE,
  CONSTRAINT fk_audit_evidence_file FOREIGN KEY (file_id) REFERENCES files (id) ON DELETE CASCADE,
  CONSTRAINT fk_audit_evidence_uploader FOREIGN KEY (uploaded_by) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------- 44-task BSC Opening SOP master
-- Common to every floor and store (floor_id / location_id NULL). Wording follows the
-- reference report with floor-specific phrases ("3rd floor") made floor-neutral.
INSERT IGNORE INTO sop_tasks (seed_key, department, tag, title, description, shift, sort_order, is_active) VALUES
('bsc-open-01','Ambience & Environment','Ceiling & Track Lights','Ceiling Panels, Cove & Focus Spotlight Illumination','Turn on all primary ceiling panels, cove lighting, and focus spotlights directed at formal suit racks, ethnic sherwani mannequins, and curtain display rods; confirm zero flickering or fused bulbs.','morning',1,1),
('bsc-open-02','Ambience & Environment','HVAC Climate Control','Central HVAC & Zone Temperature Calibration (22°C–24°C)','Verify central air conditioning chillers and air-handling vents are operational and calibrated between 22°C and 24°C across men''s apparel aisles, home furnishing galleries, and tailor fitting rooms.','morning',2,1),
('bsc-open-03','Ambience & Environment','Acoustics & Aroma','Background Acoustic Playlist & Aroma Diffuser Check','Start store background acoustic playlist at comfortable ambient volume (under 60 dB) with zero speaker distortion; confirm automated citrus-cedar aroma diffusers have sufficient oil cartridges and are active.','morning',3,1),
('bsc-open-04','Ambience & Environment','Foyer Climate Barrier','Escalator Foyer Air Curtains & Dust Barrier Check','Verify the floor''s escalator landing air curtains and ventilation blowers run smoothly at full velocity to block dust and warm air drafts from lower floors.','morning',4,1),
('bsc-open-05','Ambience & Environment','Digital Displays & Signage','Promotional LED Video Walls & Brand Digital Panels','Power up all vertical promotional LED totems and brand shop-in-shop digital screens; confirm crisp resolution, current seasonal campaign creatives, and zero screen freeze.','morning',5,1),
('bsc-open-06','National & International Brands','Brand: Louis Philippe','Louis Philippe Shop-in-Shop (Gods & Kings, Permapress)','Audit Louis Philippe SIS counter: verify 3D crest logo backlight is active, formal shirts have collar stiffeners inserted with top buttons fastened, and cufflink/pocket-square pairings follow LP visual merchandising guidelines.','morning',6,1),
('bsc-open-07','National & International Brands','Brand: Van Heusen','Van Heusen Formalwear & Worldwear Collection','Inspect Van Heusen shirt and trouser gondolas: confirm all shirt plackets are steamed and crease-free, hangers are aligned with uniform 1.5-inch spacing, and necktie coordinates on display arms are properly knotted.','morning',7,1),
('bsc-open-08','National & International Brands','Brand: Allen Solly','Allen Solly Friday Dressing & Smart Casuals','Audit Allen Solly casual polo and chino bays: verify chinos are size-tagged (28 to 38), polo shirts follow the approved color-blocking gradient on shelving, and size stickers are intact on shirt plackets.','morning',8,1),
('bsc-open-09','National & International Brands','Brands: Peter England & USPA','Peter England & U.S. Polo Assn. Racks & Folding Tables','Inspect Peter England formal/casual racks (sizes 38–44) and USPA nesting tables: ensure t-shirts and polos are folded with acrylic folding boards showing chest logos, and promotional price callouts are accurate.','morning',9,1),
('bsc-open-10','National & International Brands','Brand: Levi''s','Levi''s Red Tab Denim Wall & Fit Categorization','Inspect Levi''s denim wall: confirm jeans are stacked strictly by cut (511 Slim, 501 Original, 512 Slim Taper) with rear leather Two-Horse patches facing forward and waist tags (28 to 38) clearly visible.','morning',10,1),
('bsc-open-11','National & International Brands','Premium Suiting & Smart Casuals','Rare Rabbit, Blackberrys, Arrow & Park Avenue Premium Bays','Audit contemporary smart casuals and suits across Rare Rabbit, Blackberrys, Arrow, and Park Avenue: ensure mannequin outfits match current seasonal themes, jackets are steamed, and brand hangers match each bay.','morning',11,1),
('bsc-open-12','National & International Brands','Tags & Loss Prevention','Brand SIS Barcode Integrity & EAS Anti-Theft Sensor Audit','Spot-check branded shirts, trousers, and blazers to verify ERP MRP/discount tags are intact and electronic article surveillance (EAS) hard sensor pins are securely clamped through internal seams without fabric damage.','morning',12,1),
('bsc-open-13','Men''s Formal, Casual & Ethnic','Men''s Suits & Blazers','Formal Suiting & Blazer Section Visual Merchandising','Inspect two-piece and three-piece suit racks, blazers, and waistcoats; ensure all lapels lie flat, shoulder pads are aligned, sleeve brand labels face the aisle, and garments are steamed and wrinkle-free.','morning',13,1),
('bsc-open-14','Men''s Formal, Casual & Ethnic','Men''s Shirts','Men''s Formal & Casual Shirt Size Progression (38 to 46)','Inspect formal and casual shirt racks; verify strict size order (38, 39, 40, 42, 44, 46) with color blocking from whites/pastels to dark patterns; replace any broken or mismatched hangers.','morning',14,1),
('bsc-open-15','Men''s Formal, Casual & Ethnic','Formal Trousers','Formal Trouser Display Racks & Non-Slip Hanger Grips','Verify flat-front and pleated formal trousers are hung with sharp front crease alignment; ensure rubber non-slip hanger clamps grip firmly so trousers do not slip onto the floor.','morning',15,1),
('bsc-open-16','Men''s Formal, Casual & Ethnic','Chinos & Denims','Casual Denim & Chino Folding Wall Alignment','Ensure denim and chino wall cubicles are stacked precisely by waist size (28 to 40) and fit (slim, regular, relaxed) with back-pocket labels visible and folded edges flush.','morning',16,1),
('bsc-open-17','Men''s Formal, Casual & Ethnic','Ethnic Sherwanis & Indo-Western','Groom Wedding Sherwanis & Indo-Western Showcase','Inspect ethnic sherwani, bandhgala, and indo-western mannequins; verify matching safas, stoles, kalgi brooches, and pocket squares are immaculately styled and dust-free.','morning',17,1),
('bsc-open-18','Men''s Formal, Casual & Ethnic','Kurtas, Modi Jackets & Pattu Panche','Ready-Made Kurta Pyjamas, Modi Jackets & Traditional Dhotis','Align festive kurta sets by chest size (36–46) with buttoned Modi waistcoats; verify traditional gold-zari border dhotis, silk panche sets, and angavastrams are neatly stacked in clear poly-sleeves.','morning',18,1),
('bsc-open-19','Innerwear & Loungewear','Brand: Jockey Core Line','Jockey Core Shop-in-Shop Gondola & Size Dividers','Inspect Jockey core collection (briefs, trunks, ribbed/square-cut vests, modern classics): verify size dividers (S, M, L, XL, XXL) are properly positioned, blister packs are intact, and no empty pegs remain.','morning',19,1),
('bsc-open-20','Innerwear & Loungewear','Athleisure & Sportswear','Jockey Move / Athleisure, Track Pants & Gym Wear Wall','Audit athleisure track pants, shorts, and quick-dry training tees: ensure proper hanger alignment, size color coding, and intact MRP barcode tags.','morning',20,1),
('bsc-open-21','Innerwear & Loungewear','Loungewear & Boxers','Premium Innerwear, Boxers, Sleepwear & Thermals','Verify woven cotton boxer shorts, modal sleepwear, lounge pants, and thermals (Van Heusen, VIP, Enamor) are sorted by size and fabric with tamper-evident pack seals intact.','morning',21,1),
('bsc-open-22','Innerwear & Loungewear','Socks & Multi-Pack Vests','Men''s Cotton/Bamboo Socks Carousel & Economy Vest Packs','Ensure socks carousels (ankle, crew, formal, sports) are pegged by brand and color, and 2-pack/3-pack cotton vests (75cm–105cm) are fully replenished on shelves.','morning',22,1),
('bsc-open-23','Suiting & Shirting Fabrics','Wool & Poly-Viscose Bolts','Suiting Fabric Bolts Display (Raymond, Siyaram, Reid & Taylor)','Audit suiting rolls: verify fabric bolts are stacked flush on wooden shelving with gold-stamped selvage borders (100% Wool, Poly-Viscose, Terry-Rayon) facing front and yarn count labels visible.','morning',23,1),
('bsc-open-24','Suiting & Shirting Fabrics','Linen & Cotton Shirting','Shirting Bolts & Pure Linen Fabric Rolls (Linen Club, Arvind)','Inspect shirting rolls; ensure pure linen, Giza cotton, and Egyptian cotton bolts are rolled tightly without sagging; verify 1.2m and 1.6m cut pieces carry accurate per-meter price tags.','morning',24,1),
('bsc-open-25','Suiting & Shirting Fabrics','Swatch Books & Cutting Desk','Customer Fabric Swatch Catalogs & Master Cutting Table','Verify Raymond, Siyaram, and Linen Club seasonal swatch ring binders are arranged on customer viewing tables with updated price lists, and brass measuring yardsticks/shears are ready.','morning',25,1),
('bsc-open-26','Suiting & Shirting Fabrics','Combo Gift Packs','Safari Suit & Pant-Shirt Combo Gift Box Stacking','Inspect pre-packed pant-shirt and safari gift combo boxes; confirm box seals are intact, transparent display windows are scratch-free, and boxes are tiered neatly by price range.','morning',26,1),
('bsc-open-27','Home Furnishings & Decor','Curtains & Drapes','Curtains, Sheers & Drapery Gallery Display','Inspect curtain gallery; check blackout, sheer, and jacquard drape display rods are level, pleats are steamed, length callout tags (7ft / 9ft) are clearly visible, and tiebacks are uniform.','morning',27,1),
('bsc-open-28','Home Furnishings & Decor','Blinds & Track Demo','Window Roller Blinds & Curtain Track Demo Units','Test sample zebra blinds, wooden Venetian blinds, and motorized/manual curtain tracks to ensure smooth pull-cord glide and clean demonstration operation.','morning',28,1),
('bsc-open-29','Home Furnishings & Decor','Bedsheets, Quilts & Mockup Bed','Bed Linen, Comforters & Mockup Bed Presentation','Align king/queen bedsheet sets (Bombay Dyeing, Spaces, D''Decor), duvet covers, and comforters by thread count (200–400 TC) and color; inspect display mockup bed for crisp hospital-corner tucking.','morning',29,1),
('bsc-open-30','Home Furnishings & Decor','Towels, Cushions & Mats','Bath Towels, Cushions, Mattress Protectors & Rugs Rack','Restack bath towel pyramids by GSM and color; fluff decorative cushions on display sofas; verify mattress protector swatches and anti-skid bath/door mats are neatly clamped and size-tagged.','morning',30,1),
('bsc-open-31','In-House Tailoring & Alteration','Tailoring Equipment','Tailoring Machinery, Steam Press & Thread Cone Readiness','Inspect master tailoring desk: test industrial sewing and overlock machines, verify gravity-feed steam iron press temperature, inspect scissor sharpness, and confirm matching thread cone stock.','morning',31,1),
('bsc-open-32','In-House Tailoring & Alteration','Measurement Tools','Master Tailor Measurement Tapes, Chalk & Pattern Station','Verify master tailors have calibrated metric/inch measuring tapes, non-marking tailor chalks, French curves, and clean fitting pins ready at the measurement podium.','morning',32,1),
('bsc-open-33','In-House Tailoring & Alteration','Alteration Delivery Queue','Tailor Job Slips & Today''s Customer Delivery Queue','Review pending alteration register; organize trouser hem, waist, and jacket sleeve jobs promised for today''s delivery by promised time slot and verify customer contact numbers.','morning',33,1),
('bsc-open-34','Trial Rooms & Housekeeping','Trial Rooms Inspection','Men''s Trial Rooms Sanitation, Mirrors & Wooden Hangers','Inspect all men''s trial rooms; sanitize door latches and full-length mirrors; verify smooth curtain/door operation, clean wall hooks, footstools, shoehorns, and wooden suit hangers.','morning',34,1),
('bsc-open-35','Trial Rooms & Housekeeping','Aisles & Vitrines','Main Aisle Dust Mopping & Accessory Glass Vitrine Polish','Confirm morning dust mopping and floor buffing are complete across suit galleries, brand bays, and curtain aisles; polish glass vitrines displaying ties, cufflinks, wallets, and leather belts.','morning',35,1),
('bsc-open-36','Billing Counter, Cash & Security','POS & Payment Hardware','Floor Billing POS Terminals, Scanners & EDC Machines','Power up the floor billing terminals; load thermal receipt rolls; test handheld barcode scanners, card/UPI EDC terminals, EAS hard-tag detachers, and alteration token printing.','morning',36,1),
('bsc-open-37','Billing Counter, Cash & Security','Till Opening Float','Cash Drawer Opening Float & UV Detector Verification','Count opening cash float (10, 20, 50, 100, 500 denominations) in billing drawers with head cashier; verify counterfeit currency UV detector lamp functionality.','morning',37,1),
('bsc-open-38','Billing Counter, Cash & Security','Bags & Packaging Stock','BSC Carry Bags, Suit Garment Covers & Gift Packaging Stock','Check replenishment of BSC branded matte shopping bags (small, medium, jumbo), zippered suit cover bags, and gift box ribbon spools at the billing desk.','morning',38,1),
('bsc-open-39','Staff Grooming & Floor Operations','Morning Briefing','Morning Team Briefing, Daily Sales Targets & Zone Allocation','Conduct morning floor huddle; communicate daily sales targets across men''s brands, suiting, and home furnishings; review VIP groom appointments and assign floor coverage zones.','morning',39,1),
('bsc-open-40','Staff Grooming & Floor Operations','Staff Grooming','Staff Formal Dress Code, Grooming & Official ID Badges','Verify all floor fashion advisors adhere to formal dress code (black trousers, navy blazer/formal shirt, polished formal shoes) with visible BSC official ID badges.','morning',40,1),
('bsc-open-41','Stock Inward & Floor Refilling','Stock Inward & GRN','Morning Stock Inward & GRN Carton Verification','Verify incoming floor cartons from central warehouse against Goods Receipt Note (GRN); check barcode stickers, MRP tags, and garment condition before moving onto the sales floor.','morning',41,1),
('bsc-open-42','Stock Inward & Floor Refilling','Floor Stock Refilling','Size-Set Replenishment & Back-Store Stock Refilling','Refill missing sizes (38–46 shirts, 28–40 denims, S–XXL innerwear) from the floor back-store bins onto primary display racks and folding tables.','morning',42,1),
('bsc-open-43','Floor Maintenance & Facility','Fixtures & Hardware','Racks, Gondolas, Trial Room Locks & Mirrors Stability Check','Check all garment display rods, wooden shelving, trial room door latches, curtain tracks, and mirrors for structural stability or loose fittings; log any repair tickets immediately.','morning',43,1),
('bsc-open-44','Floor Maintenance & Facility','Safety & Civil Maintenance','Electrical Panels, Fire Extinguishers & Escalator Landing Safety','Inspect the floor fire extinguishers (pressure needle in green zone), illuminated emergency exit signs, escalator landing plates, and electrical panels for safe operation.','morning',44,1);
