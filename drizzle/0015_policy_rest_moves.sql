-- Manual migration after 0014_policy_center.sql, on Wardia's database (SBO).
USE `SBO`;
SELECT TABLE_SCHEMA, TABLE_NAME FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'work_policy_rest_moves';

CREATE TABLE IF NOT EXISTS `work_policy_rest_moves` (
  `id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `worker_id` INT NOT NULL,
  `original_date` DATE NOT NULL,
  `replacement_date` DATE NOT NULL,
  `status` VARCHAR(24) NOT NULL,
  `reason` TEXT NOT NULL,
  `requested_by` INT NOT NULL,
  `requested_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `decided_by` INT NULL,
  `decided_at` DATETIME(6) NULL,
  `decision_note` TEXT NULL,
  `original_snapshot` JSON NOT NULL,
  `history` JSON NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_work_policy_rest_worker` (`worker_id`,`original_date`),
  KEY `idx_work_policy_rest_queue` (`status`,`requested_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'work_policy_rest_moves'
ORDER BY ORDINAL_POSITION;
