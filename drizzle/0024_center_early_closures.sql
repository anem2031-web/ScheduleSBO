CREATE TABLE IF NOT EXISTS center_early_closures (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  work_date DATE NOT NULL,
  center_id INT NOT NULL,
  closure_time TIME NULL,
  revision INT NOT NULL DEFAULT 1,
  updated_by INT NOT NULL,
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_closure_date_center (work_date, center_id)
);
