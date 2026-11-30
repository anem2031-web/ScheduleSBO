CREATE TABLE `SBO`.`worker_biometric_links` (
  `id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `worker_id` INT NOT NULL,
  `stream_id` CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `identity_id` VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  `device_user_id` VARCHAR(128) NOT NULL,
  `display_name` VARCHAR(255) NULL,
  `device_name` VARCHAR(255) NOT NULL,
  `created_by` INT NOT NULL,
  `created_at_utc` DATETIME(6) NOT NULL,
  `revoked_by` INT NULL,
  `revoked_at_utc` DATETIME(6) NULL,
  `active_worker_id` INT GENERATED ALWAYS AS (
    CASE WHEN `revoked_at_utc` IS NULL THEN `worker_id` END
  ) VIRTUAL,
  `active_identity_id` VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin
    GENERATED ALWAYS AS (
      CASE WHEN `revoked_at_utc` IS NULL THEN `identity_id` END
    ) VIRTUAL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_worker_biometric_active_worker` (`active_worker_id`),
  UNIQUE KEY `uq_worker_biometric_active_identity` (`stream_id`, `active_identity_id`),
  KEY `idx_worker_biometric_history` (`worker_id`, `created_at_utc`)
) ENGINE=InnoDB DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
