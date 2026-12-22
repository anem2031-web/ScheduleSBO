-- Shift start dates in Riyadh. The return date is exclusive.
CREATE TABLE IF NOT EXISTS worker_inactivity (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  worker_id INT NOT NULL,
  stopped_on DATE NOT NULL,
  resumed_on DATE NULL,
  stopped_by INT NOT NULL,
  resumed_by INT NULL,
  reason VARCHAR(1000) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_inactivity_worker_dates (worker_id, stopped_on, resumed_on),
  CONSTRAINT fk_inactivity_worker FOREIGN KEY (worker_id) REFERENCES workers(id),
  CONSTRAINT chk_worker_stop_range CHECK (resumed_on IS NULL OR resumed_on >= stopped_on)
);
