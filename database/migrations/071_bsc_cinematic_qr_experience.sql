-- 071: Cinematic storefront QR destinations, campaigns, public store profiles and privacy-conscious analytics.
-- Additive only. Existing QR codes and scan history are preserved.

-- 1. Campaigns and custom QR destinations
CREATE TABLE IF NOT EXISTS qr_campaigns (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(160) NOT NULL,
  slug VARCHAR(100) NOT NULL,
  description VARCHAR(500) NULL,
  store_code VARCHAR(24) NULL,
  landing_page VARCHAR(64) NOT NULL DEFAULT 'home',
  social_enabled TINYINT(1) NOT NULL DEFAULT 1,
  animation_enabled TINYINT(1) NOT NULL DEFAULT 1,
  status ENUM('active','inactive') NOT NULL DEFAULT 'active',
  starts_at DATETIME(3) NULL,
  ends_at DATETIME(3) NULL,
  created_by BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_qr_campaign_slug (slug),
  CONSTRAINT fk_qr_campaign_creator FOREIGN KEY (created_by) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. Extend QR codes with dynamic destination and experience configuration
ALTER TABLE qr_codes MODIFY COLUMN entity_type ENUM('location','floor','section','general','campaign') NOT NULL;

SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_codes' AND COLUMN_NAME = 'destination_type');
SET @sql := IF(@has = 0, "ALTER TABLE qr_codes ADD COLUMN destination_type ENUM('store_directory','website','campaign','custom') NOT NULL DEFAULT 'store_directory' AFTER label", 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_codes' AND COLUMN_NAME = 'landing_page');
SET @sql := IF(@has = 0, "ALTER TABLE qr_codes ADD COLUMN landing_page VARCHAR(64) NOT NULL DEFAULT 'home' AFTER destination_type", 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_codes' AND COLUMN_NAME = 'custom_url');
SET @sql := IF(@has = 0, 'ALTER TABLE qr_codes ADD COLUMN custom_url VARCHAR(500) NULL AFTER landing_page', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_codes' AND COLUMN_NAME = 'campaign_id');
SET @sql := IF(@has = 0, 'ALTER TABLE qr_codes ADD COLUMN campaign_id BIGINT UNSIGNED NULL AFTER custom_url', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_codes' AND COLUMN_NAME = 'store_code');
SET @sql := IF(@has = 0, 'ALTER TABLE qr_codes ADD COLUMN store_code VARCHAR(24) NULL AFTER campaign_id', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_codes' AND COLUMN_NAME = 'animation_enabled');
SET @sql := IF(@has = 0, 'ALTER TABLE qr_codes ADD COLUMN animation_enabled TINYINT(1) NOT NULL DEFAULT 1 AFTER store_code', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_codes' AND COLUMN_NAME = 'social_enabled');
SET @sql := IF(@has = 0, 'ALTER TABLE qr_codes ADD COLUMN social_enabled TINYINT(1) NOT NULL DEFAULT 1 AFTER animation_enabled', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_codes' AND INDEX_NAME = 'idx_qr_destination');
SET @sql := IF(@has = 0, 'ALTER TABLE qr_codes ADD KEY idx_qr_destination (destination_type, status), ADD KEY idx_qr_campaign (campaign_id)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has := (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_codes' AND CONSTRAINT_NAME = 'fk_qr_campaign');
SET @sql := IF(@has = 0, 'ALTER TABLE qr_codes ADD CONSTRAINT fk_qr_campaign FOREIGN KEY (campaign_id) REFERENCES qr_campaigns (id) ON DELETE SET NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 3. Privacy-conscious scan fields. visitor_hash is a salted one-way hash, never an identity.
SET @has := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_scan_history' AND COLUMN_NAME = 'visitor_hash');
SET @sql := IF(@has = 0, 'ALTER TABLE qr_scan_history ADD COLUMN visitor_hash CHAR(64) NULL AFTER ip, ADD COLUMN device_category ENUM(\'mobile\',\'tablet\',\'desktop\',\'other\') NOT NULL DEFAULT \'other\' AFTER visitor_hash, ADD COLUMN referrer VARCHAR(255) NULL AFTER device_category', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_scan_history' AND INDEX_NAME = 'idx_qr_scan_time');
SET @sql := IF(@has = 0, 'ALTER TABLE qr_scan_history ADD KEY idx_qr_scan_time (scanned_at), ADD KEY idx_qr_visitor (qr_id, visitor_hash)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- 4. Public store profile (approved storefront info only; empty fields are never invented)
CREATE TABLE IF NOT EXISTS store_public_profiles (
  location_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  tagline VARCHAR(200) NULL,
  description TEXT NULL,
  phone VARCHAR(32) NULL,
  email VARCHAR(160) NULL,
  hours VARCHAR(255) NULL,
  maps_url VARCHAR(500) NULL,
  hero_image_url VARCHAR(500) NULL,
  updated_by BIGINT UNSIGNED NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_store_profile_location FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_store_profile_actor FOREIGN KEY (updated_by) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS storefront_settings (
  setting_key VARCHAR(100) NOT NULL PRIMARY KEY,
  setting_value TEXT NULL,
  updated_by BIGINT UNSIGNED NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_storefront_settings_actor FOREIGN KEY (updated_by) REFERENCES employees (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Default social keys stay empty until an administrator enters official URLs.
INSERT IGNORE INTO storefront_settings (setting_key, setting_value) VALUES
  ('social.instagram', ''),
  ('social.facebook', ''),
  ('social.youtube', ''),
  ('brand.tagline', 'Complete Family Store'),
  ('brand.legacy', '88 Years of Legacy Since 1938'),
  ('brand.about', 'BSC Textiles has served families since 1938. From its early beginnings, the store has grown into a trusted family retail destination with three stores across Karnataka.');

-- 5. General BSC website QR code. BEL/DAV/SHI location QR codes already exist from migration 070.
INSERT IGNORE INTO qr_codes
  (unique_code, entity_type, entity_id, location_id, label, destination_type, landing_page, animation_enabled, social_enabled, status)
VALUES
  ('BSC-GENERAL-WEBSITE', 'general', 0, NULL, 'BSC Textiles — General Website', 'website', 'home', 1, 1, 'active');

-- Existing location QR codes open the cinematic website focused on that store.
UPDATE qr_codes SET destination_type = 'store_directory', landing_page = 'home'
WHERE entity_type = 'location' AND unique_code <> 'BSC-GENERAL-WEBSITE';
