-- 081: WhatsApp Business Cloud API EOD Report Sharing, Recipients & Delivery Tracking

CREATE TABLE IF NOT EXISTS whatsapp_eod_recipients (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  location_id BIGINT UNSIGNED NULL,
  role_type ENUM('store_manager','assistant_store_manager','floor_operations_manager','senior_management','authorized_contact') NOT NULL,
  employee_id BIGINT UNSIGNED NULL,
  recipient_name VARCHAR(120) NOT NULL,
  phone_number VARCHAR(24) NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_wa_recip_loc_phone (location_id, phone_number),
  KEY idx_wa_recip_loc (location_id, is_active),
  CONSTRAINT fk_wa_recip_loc FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_wa_recip_emp FOREIGN KEY (employee_id) REFERENCES employees (id) ON DELETE SET NULL,
  CONSTRAINT fk_wa_recip_cb FOREIGN KEY (created_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS whatsapp_eod_deliveries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  report_type ENUM('department_eod','consolidated_eod') NOT NULL,
  share_mode ENUM('pdf_and_summary','summary_only') NOT NULL DEFAULT 'pdf_and_summary',
  report_id BIGINT UNSIGNED NULL,
  business_date DATE NOT NULL,
  location_id BIGINT UNSIGNED NOT NULL,
  recipient_id BIGINT UNSIGNED NULL,
  phone_number VARCHAR(24) NOT NULL,
  recipient_name VARCHAR(120) NOT NULL,
  dedupe_key VARCHAR(160) NOT NULL,
  provider_message_id VARCHAR(160) NULL,
  message_body TEXT NOT NULL,
  secure_pdf_token VARCHAR(96) NULL,
  token_expires_at DATETIME(3) NULL,
  status ENUM('pending','sent','delivered','read','failed') NOT NULL DEFAULT 'pending',
  failure_reason VARCHAR(500) NULL,
  retry_count INT NOT NULL DEFAULT 0,
  last_retry_at DATETIME(3) NULL,
  sent_by BIGINT UNSIGNED NOT NULL,
  sent_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_wa_dedupe (dedupe_key),
  KEY idx_wa_deliv_date (business_date, location_id, status),
  KEY idx_wa_deliv_report (report_type, report_id),
  CONSTRAINT fk_wa_deliv_loc FOREIGN KEY (location_id) REFERENCES locations (id) ON DELETE CASCADE,
  CONSTRAINT fk_wa_deliv_recip FOREIGN KEY (recipient_id) REFERENCES whatsapp_eod_recipients (id) ON DELETE SET NULL,
  CONSTRAINT fk_wa_deliv_sent_by FOREIGN KEY (sent_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS whatsapp_eod_retry_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  delivery_id BIGINT UNSIGNED NOT NULL,
  attempt_no INT NOT NULL,
  status ENUM('sent','failed') NOT NULL,
  provider_message_id VARCHAR(160) NULL,
  failure_reason VARCHAR(500) NULL,
  retried_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_wa_retry_deliv (delivery_id, attempt_no),
  CONSTRAINT fk_wa_retry_deliv FOREIGN KEY (delivery_id) REFERENCES whatsapp_eod_deliveries (id) ON DELETE CASCADE,
  CONSTRAINT fk_wa_retry_by FOREIGN KEY (retried_by) REFERENCES employees (id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
