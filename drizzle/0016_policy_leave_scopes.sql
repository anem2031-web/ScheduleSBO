-- Run manually in SBO after 0014 and 0015. Inspect columns first; no application startup DDL.
USE `SBO`;

ALTER TABLE `SBO`.`requests`
  MODIFY COLUMN `leaveKind` ENUM('sick','annual','emergency','permission') NULL,
  MODIFY COLUMN `permissionMode` ENUM('excused','make_up','departure') NULL,
  ADD COLUMN `leave_scope` ENUM('day','period','interval') NOT NULL DEFAULT 'day',
  ADD COLUMN `assignment_id` INT NULL;

-- Preserve the meaning of existing time-limited permissions; this does not alter attendance.
UPDATE `SBO`.`requests` SET `leave_scope`='interval' WHERE `leaveKind`='permission';
