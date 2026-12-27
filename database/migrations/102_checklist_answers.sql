-- 102_checklist_answers.sql
-- * section_checklist_items.answer_type: how a line of a head's own checklist is answered (done / yes or no / good or poor / number / text).
-- * section_checklist_marks.answer: what was answered; 'na' when the line did not apply that day. Older days keep only done or not done.
-- Nothing is deleted. Safe to run twice. Mirrored in backend/src/db/ensureStoreOpsSchema.ts.

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'section_checklist_items' AND COLUMN_NAME = 'answer_type');
SET @sql := IF(@has_col = 0, 'ALTER TABLE section_checklist_items ADD COLUMN answer_type VARCHAR(16) NOT NULL DEFAULT ''done''', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'section_checklist_marks' AND COLUMN_NAME = 'answer');
SET @sql := IF(@has_col = 0, 'ALTER TABLE section_checklist_marks ADD COLUMN answer VARCHAR(255) NULL', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
