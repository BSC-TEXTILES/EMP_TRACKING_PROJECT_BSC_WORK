-- 066: Support employee data import batches in import_batches
ALTER TABLE import_batches MODIFY COLUMN import_type ENUM('stock','sales','employee') NOT NULL;
