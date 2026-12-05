-- Manual only: run each statement after inspecting its target. No startup DDL.
USE `SBO`;

-- All four columns must be absent before running the ALTER statements below.
-- On a partial installation, add only the missing columns; do not rerun existing ADDs.
SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = 'SBO'
  AND TABLE_NAME IN ('worker_schedule_settings','worker_policy_hours')
  AND COLUMN_NAME IN ('hours_include_break','break_minutes')
ORDER BY TABLE_NAME, COLUMN_NAME;

ALTER TABLE `SBO`.`worker_schedule_settings`
  ADD COLUMN `hours_include_break` BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN `break_minutes` INT NULL DEFAULT NULL;

ALTER TABLE `SBO`.`worker_policy_hours`
  ADD COLUMN `hours_include_break` BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN `break_minutes` INT NULL DEFAULT NULL;

-- Existing canonical hours and historical records remain unchanged.
-- FALSE / NULL preserves the old meaning: net hours and the policy's break for each date.
SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = 'SBO'
  AND TABLE_NAME IN ('worker_schedule_settings','worker_policy_hours')
  AND COLUMN_NAME IN ('hours_include_break','break_minutes')
ORDER BY TABLE_NAME, COLUMN_NAME;
