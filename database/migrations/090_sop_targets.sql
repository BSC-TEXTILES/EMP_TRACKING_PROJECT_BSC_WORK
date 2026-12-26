-- 090_sop_targets.sql
-- One SOP can be assigned to many stores, floors, departments, sections, designations, roles and
-- named employees. The old single-value columns on role_sop_templates stay, but no longer decide
-- who gets an SOP. Mirrored in backend/src/db/ensureStoreOpsSchema.ts.

CREATE TABLE IF NOT EXISTS role_sop_targets (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  template_id BIGINT UNSIGNED NOT NULL,
  target_type ENUM('location','floor','department','section','designation','role','employee') NOT NULL,
  target_id BIGINT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_role_sop_target (template_id, target_type, target_id),
  KEY idx_role_sop_target_lookup (target_type, target_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The default is 'targeted' on purpose: an SOP saved without targets reaches nobody, never everyone.
SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'role_sop_templates' AND COLUMN_NAME = 'audience');
SET @s := IF(@c = 0,
  "ALTER TABLE role_sop_templates ADD COLUMN audience ENUM('everyone','targeted') NOT NULL DEFAULT 'targeted' AFTER role_id",
  'SELECT 1');
PREPARE stmt FROM @s;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Copy the existing assignments once. The setting stops a later run from bringing back targets
-- that an administrator has removed since.
SET @done := (SELECT COUNT(*) FROM system_settings WHERE setting_key = 'sop_targets_copied');

INSERT IGNORE INTO role_sop_targets (template_id, target_type, target_id)
SELECT id, 'location', location_id FROM role_sop_templates WHERE @done = 0 AND location_id IS NOT NULL
UNION ALL SELECT id, 'floor', floor_id FROM role_sop_templates WHERE @done = 0 AND floor_id IS NOT NULL
UNION ALL SELECT id, 'department', department_id FROM role_sop_templates WHERE @done = 0 AND department_id IS NOT NULL
UNION ALL SELECT id, 'section', section_id FROM role_sop_templates WHERE @done = 0 AND section_id IS NOT NULL
UNION ALL SELECT id, 'designation', designation_id FROM role_sop_templates WHERE @done = 0 AND designation_id IS NOT NULL
UNION ALL SELECT id, 'role', role_id FROM role_sop_templates WHERE @done = 0 AND role_id IS NOT NULL;

UPDATE role_sop_templates
SET audience = 'everyone', updated_at = updated_at
WHERE @done = 0 AND location_id IS NULL AND floor_id IS NULL AND department_id IS NULL
  AND section_id IS NULL AND designation_id IS NULL AND role_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM role_sop_targets g WHERE g.template_id = role_sop_templates.id);

INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES ('sop_targets_copied', 'true');
