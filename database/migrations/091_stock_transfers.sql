-- 091_stock_transfers.sql
-- Parcels sent from one store or department to another. The pieces leave the sender's stock when
-- they are sent and enter the receiver's stock only when the receiver confirms them.
-- pieces_received holds good pieces only: sent = received + damaged + missing.
-- Safe to run twice. Mirrored in backend/src/db/ensureStoreOpsSchema.ts.

CREATE TABLE IF NOT EXISTS department_stock_transfers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  transfer_no VARCHAR(48) NOT NULL,
  from_location_id BIGINT UNSIGNED NOT NULL,
  from_department_id BIGINT UNSIGNED NOT NULL,
  from_section_id BIGINT UNSIGNED NULL,
  to_location_id BIGINT UNSIGNED NOT NULL,
  to_department_id BIGINT UNSIGNED NOT NULL,
  to_section_id BIGINT UNSIGNED NULL,
  received_section_id BIGINT UNSIGNED NULL,
  parcels_sent INT NOT NULL,
  pieces_sent DECIMAL(12,2) NOT NULL,
  unit VARCHAR(24) NOT NULL DEFAULT 'pcs',
  lr_number VARCHAR(80) NULL,
  remarks VARCHAR(500) NULL,
  status ENUM('in_transit','received','received_with_difference','cancelled') NOT NULL DEFAULT 'in_transit',
  sent_by BIGINT UNSIGNED NOT NULL,
  sent_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  parcels_received INT NULL,
  pieces_received DECIMAL(12,2) NULL,
  pieces_damaged DECIMAL(12,2) NULL,
  pieces_missing DECIMAL(12,2) NULL,
  received_by BIGINT UNSIGNED NULL,
  received_at DATETIME(3) NULL,
  difference_note VARCHAR(500) NULL,
  cancelled_by BIGINT UNSIGNED NULL,
  cancelled_at DATETIME(3) NULL,
  cancel_reason VARCHAR(255) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_dstf_no (transfer_no),
  KEY idx_dstf_from (from_location_id, from_department_id, sent_at),
  KEY idx_dstf_to (to_location_id, to_department_id, status),
  KEY idx_dstf_status (status, sent_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'department_stock_transactions' AND COLUMN_NAME = 'transfer_id');
SET @s := IF(@c = 0,
  'ALTER TABLE department_stock_transactions ADD COLUMN transfer_id BIGINT UNSIGNED NULL AFTER reference_no, ADD KEY idx_dst_transfer (transfer_id)',
  'SELECT 1');
PREPARE stmt FROM @s;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
