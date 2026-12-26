-- 094_employee_requests_and_head_location.sql
-- * employee_requests: a head asks for an employee of another department; the Data Analyst or Super Admin decides.
--   pending_key holds the employee id while a request is open, so there is never more than one.
-- * head_location_sharing: whether a head agreed to share their place while on duty.
-- * head_location_points: the places sent by the head's phone between check-in and check-out.
-- Nothing is deleted. Safe to run twice. Mirrored in backend/src/db/ensureStoreOpsSchema.ts.

CREATE TABLE IF NOT EXISTS employee_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  location_id BIGINT UNSIGNED NOT NULL,
  assignment_id BIGINT UNSIGNED NOT NULL,
  from_department_id BIGINT UNSIGNED NULL,
  from_section_id BIGINT UNSIGNED NULL,
  from_floor_id BIGINT UNSIGNED NULL,
  to_department_id BIGINT UNSIGNED NULL,
  to_section_id BIGINT UNSIGNED NULL,
  reason VARCHAR(255) NULL,
  status ENUM('pending','approved','rejected','cancelled') NOT NULL DEFAULT 'pending',
  pending_key BIGINT UNSIGNED NULL,
  requested_by BIGINT UNSIGNED NOT NULL,
  reviewed_by BIGINT UNSIGNED NULL,
  reviewed_at DATETIME(3) NULL,
  review_note VARCHAR(255) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_er_pending (pending_key),
  KEY idx_er_location (location_id, status),
  KEY idx_er_requester (requested_by, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS head_location_sharing (
  employee_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  sharing TINYINT(1) NOT NULL DEFAULT 0,
  agreed_at DATETIME(3) NULL,
  stopped_at DATETIME(3) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS head_location_points (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  employee_id BIGINT UNSIGNED NOT NULL,
  location_id BIGINT UNSIGNED NULL,
  latitude DECIMAL(10,7) NOT NULL,
  longitude DECIMAL(10,7) NOT NULL,
  accuracy_m INT NULL,
  distance_m INT NULL,
  inside_store TINYINT(1) NULL,
  recorded_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hlp_employee (employee_id, recorded_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
