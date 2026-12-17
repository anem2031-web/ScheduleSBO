CREATE TABLE IF NOT EXISTS worker_profile_photos (
  worker_id INT NOT NULL PRIMARY KEY,
  employee_id VARCHAR(50) NOT NULL,
  source_pin VARCHAR(128) NOT NULL,
  source_link_id CHAR(36) NULL,
  source_sha256 CHAR(64) NOT NULL,
  jpeg_base64 TEXT NOT NULL,
  imported_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_worker_photo_pin (source_pin),
  UNIQUE KEY uq_worker_photo_sha (source_sha256),
  CONSTRAINT fk_worker_photo_worker FOREIGN KEY (worker_id) REFERENCES workers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
