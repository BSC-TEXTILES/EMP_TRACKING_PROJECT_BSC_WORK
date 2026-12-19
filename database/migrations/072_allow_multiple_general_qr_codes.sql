-- 072: Allow multiple general, campaign and custom QR codes.
-- The unique QR code value already guarantees stable, unique scan URLs.
-- Campaign IDs remain unique per campaign; general/custom codes may share entity_id 0.

SET @has := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'qr_codes' AND INDEX_NAME = 'uq_qr_entity');
SET @sql := IF(@has > 0, 'ALTER TABLE qr_codes DROP INDEX uq_qr_entity, ADD KEY idx_qr_entity (entity_type, entity_id)', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
