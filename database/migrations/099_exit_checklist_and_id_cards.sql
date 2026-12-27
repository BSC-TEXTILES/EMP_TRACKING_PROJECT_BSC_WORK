-- 099_exit_checklist_and_id_cards.sql
-- * employee_exit_items: what must be done before somebody who resigned leaves; one row per thing.
-- * employee_id_card_prints: when the ID card of an employee was printed, so new people are easy to find.
-- Nothing is deleted. Safe to run twice. Mirrored in backend/src/db/ensureStoreOpsSchema.ts.

CREATE TABLE IF NOT EXISTS employee_exit_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  last_day DATE NOT NULL,
  item_key VARCHAR(32) NOT NULL,
  status ENUM('open','done','not_needed') NOT NULL DEFAULT 'open',
  note VARCHAR(255) NULL,
  done_by BIGINT UNSIGNED NULL,
  done_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_eei_item (employee_id, last_day, item_key),
  KEY idx_eei_status (status, last_day)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS employee_id_card_prints (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  printed_by BIGINT UNSIGNED NOT NULL,
  printed_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_icp_employee (employee_id, printed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
