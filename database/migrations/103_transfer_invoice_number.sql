-- 103_transfer_invoice_number.sql
-- * department_stock_transfers.invoice_no: the invoice the sent goods belong to. Older parcels have none.
-- parcels_sent stays; 0 now means the parcels were not counted.
-- Nothing is deleted. Safe to run twice. Mirrored in backend/src/db/ensureStoreOpsSchema.ts.

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'department_stock_transfers' AND COLUMN_NAME = 'invoice_no');
SET @sql := IF(@has_col = 0, 'ALTER TABLE department_stock_transfers ADD COLUMN invoice_no VARCHAR(80) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
