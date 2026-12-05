-- Manual migration only. Run against the Wardia database (SBO).
USE `SBO`;
-- Inspect existing table names first; CREATE IF NOT EXISTS never repairs a mismatched definition.
SELECT TABLE_SCHEMA, TABLE_NAME FROM information_schema.TABLES
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN
('work_policy_versions','worker_policy_hours','work_policy_evaluations',
 'work_policy_reviews','work_policy_review_events','work_policy_outbox');

CREATE TABLE IF NOT EXISTS `work_policy_versions` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(120) NOT NULL,
  `effective_from` DATE NOT NULL,
  `engine_version` VARCHAR(32) NOT NULL DEFAULT 'wardia-policy-v1',
  `rules` JSON NOT NULL,
  `created_by` INT NOT NULL,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `reason` TEXT NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_work_policy_effective` (`effective_from`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS `worker_policy_hours` (
  `id` INT NOT NULL AUTO_INCREMENT,
  `worker_id` INT NOT NULL,
  `effective_from` DATE NOT NULL,
  `required_minutes` INT NOT NULL,
  `weekly_rest_day` INT NULL,
  `created_by` INT NOT NULL,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `reason` TEXT NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_worker_policy_hours_effective` (`worker_id`,`effective_from`,`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS `work_policy_evaluations` (
  `id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `worker_id` INT NOT NULL,
  `work_date` DATE NOT NULL,
  `policy_version_id` INT NOT NULL,
  `content_hash` CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `input_snapshot` JSON NOT NULL,
  `result_snapshot` JSON NOT NULL,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  KEY `idx_work_policy_evaluation_content` (`worker_id`,`work_date`,`policy_version_id`,`content_hash`),
  KEY `idx_work_policy_evaluation_day` (`worker_id`,`work_date`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS `work_policy_reviews` (
  `id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `case_key` CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `worker_id` INT NOT NULL,
  `work_date` DATE NOT NULL,
  `period_id` INT NULL,
  `kind` VARCHAR(32) NOT NULL,
  `minutes` DECIMAL(10,4) NOT NULL DEFAULT 0,
  `note` TEXT NOT NULL,
  `status` VARCHAR(32) NOT NULL DEFAULT 'awaiting_explanation',
  `evaluation_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `issue_hash` CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `explanation` TEXT NULL,
  `attendance_claim` VARCHAR(16) NULL,
  `departure_authorization` VARCHAR(16) NULL,
  `explained_by` INT NULL,
  `explained_at` DATETIME(6) NULL,
  `resolution` VARCHAR(32) NULL,
  `resolution_note` TEXT NULL,
  `resolved_by` INT NULL,
  `resolved_at` DATETIME(6) NULL,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  `updated_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_work_policy_review_case` (`case_key`),
  KEY `idx_work_policy_review_queue` (`status`,`work_date`,`worker_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS `work_policy_review_events` (
  `id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `review_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `actor_id` INT NULL,
  `action` VARCHAR(32) NOT NULL,
  `before_snapshot` JSON NULL,
  `after_snapshot` JSON NOT NULL,
  `reason` TEXT NULL,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  KEY `idx_work_policy_review_event` (`review_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE IF NOT EXISTS `work_policy_outbox` (
  `id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `event_key` CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `worker_id` INT NOT NULL,
  `work_date` DATE NOT NULL,
  `action` VARCHAR(64) NOT NULL,
  `payload` JSON NOT NULL,
  `status` VARCHAR(24) NOT NULL DEFAULT 'pending',
  `attempts` INT NOT NULL DEFAULT 0,
  `claimed_at` DATETIME(6) NULL,
  `completed_at` DATETIME(6) NULL,
  `last_error` VARCHAR(500) NULL,
  `created_at` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_work_policy_outbox_event` (`event_key`),
  KEY `idx_work_policy_outbox_pending` (`status`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

-- Capture the old required hours before any future-dated card changes.
-- This preserves all earlier days. Re-running does not append another baseline.
INSERT INTO `worker_policy_hours`
  (`worker_id`,`effective_from`,`required_minutes`,`weekly_rest_day`,`created_by`,`reason`)
SELECT s.`workerId`, '1000-01-01', ROUND(s.`requiredHoursPerDay` * 60), s.`weeklyRestDay`, 0,
  'حفظ الساعات السابقة عند تجهيز مركز السياسات'
FROM `worker_schedule_settings` s
WHERE NOT EXISTS (SELECT 1 FROM `worker_policy_hours` h WHERE h.`worker_id` = s.`workerId`);

-- Verification. Publishing the first policy is a separate, authorized action in the UI.
SELECT TABLE_NAME,
  (SELECT COUNT(*) FROM information_schema.COLUMNS c
   WHERE c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME) AS column_count
FROM information_schema.TABLES t
WHERE t.TABLE_SCHEMA = DATABASE() AND t.TABLE_NAME IN
('work_policy_versions','worker_policy_hours','work_policy_evaluations',
 'work_policy_reviews','work_policy_review_events','work_policy_outbox')
ORDER BY TABLE_NAME;
