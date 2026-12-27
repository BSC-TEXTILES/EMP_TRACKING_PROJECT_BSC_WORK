-- 096_employee_document_files.sql
-- Employee documents (ID card photo, Aadhaar card, bank passbook copy) are stored as private files.
-- * storage_key: the file in the upload folder; only the documents page can open it.
-- * uploaded_by: who added it. removed_at / removed_by: taken off the list; the row and the file stay.
-- Nothing is deleted. Safe to run twice. Mirrored in backend/src/db/ensureStoreOpsSchema.ts.

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_documents' AND COLUMN_NAME = 'storage_key');
SET @sql := IF(@has_col = 0, 'ALTER TABLE employee_documents ADD COLUMN storage_key VARCHAR(255) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_documents' AND COLUMN_NAME = 'uploaded_by');
SET @sql := IF(@has_col = 0, 'ALTER TABLE employee_documents ADD COLUMN uploaded_by BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_documents' AND COLUMN_NAME = 'removed_at');
SET @sql := IF(@has_col = 0, 'ALTER TABLE employee_documents ADD COLUMN removed_at DATETIME(3) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'employee_documents' AND COLUMN_NAME = 'removed_by');
SET @sql := IF(@has_col = 0, 'ALTER TABLE employee_documents ADD COLUMN removed_by BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
