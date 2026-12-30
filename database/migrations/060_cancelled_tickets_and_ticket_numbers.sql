-- Migration 060: Cancelled Tickets and Ticket Numbers Tracking
-- Adds daily cancelled ticket tracking and optional ticket number / PNR reference to daily_ticket_counts

SET @has_cancelled := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'daily_ticket_counts' AND COLUMN_NAME = 'is_cancelled');
SET @sql := IF(@has_cancelled = 0, 'ALTER TABLE daily_ticket_counts ADD COLUMN is_cancelled TINYINT(1) NOT NULL DEFAULT 0 AFTER ticket_count', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @has_ticket_no := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'daily_ticket_counts' AND COLUMN_NAME = 'ticket_number');
SET @sql := IF(@has_ticket_no = 0, 'ALTER TABLE daily_ticket_counts ADD COLUMN ticket_number VARCHAR(255) NULL AFTER is_cancelled', 'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- This file used to add two example tickets for the stores with id 1 and 2. A database without those
-- stores refused them, and every later file was then never applied. Example data does not belong here.
