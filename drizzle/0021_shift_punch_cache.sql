-- Read model for Shifts only. Cursor and its events commit atomically.
CREATE TABLE IF NOT EXISTS shift_punch_sync (
  stream_id CHAR(36) PRIMARY KEY,
  link_set JSON NOT NULL,
  cursor_id VARCHAR(20) NOT NULL,
  revision INT NOT NULL,
  complete BOOLEAN NOT NULL,
  checked_utc DATETIME(3) NOT NULL
);

CREATE TABLE IF NOT EXISTS shift_punch_cache (
  stream_id CHAR(36) NOT NULL,
  event_id CHAR(64) NOT NULL,
  worker_id INT NOT NULL,
  link_key CHAR(64) NOT NULL,
  event_utc CHAR(27) NOT NULL,
  event_type VARCHAR(16) NOT NULL,
  PRIMARY KEY (stream_id, event_id),
  INDEX idx_shift_punch_worker (stream_id, worker_id, event_utc)
);
