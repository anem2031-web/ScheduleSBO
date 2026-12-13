-- Run once in the Wardia database before deploying. No historical rows are changed.
CREATE TABLE IF NOT EXISTS work_break_policies (
 id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
 scope ENUM('organization','center','department','worker') NOT NULL,
 target_id INT NOT NULL,
 effective_from DATE NOT NULL,
 slots JSON DEFAULT NULL,
 grace_minutes INT NOT NULL,
 created_by INT NOT NULL,
 reason TEXT NOT NULL,
 created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
 UNIQUE KEY uq_break_scope_day (scope, target_id, effective_from)
);
CREATE TABLE IF NOT EXISTS work_break_days (
 worker_id INT NOT NULL,
 work_date DATE NOT NULL,
 rule_id INT DEFAULT NULL,
 slots JSON NOT NULL,
 grace_minutes INT NOT NULL,
 approved_by INT NOT NULL,
 approved_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
 PRIMARY KEY (worker_id, work_date)
);
SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('work_break_policies','work_break_days')
ORDER BY TABLE_NAME, ORDINAL_POSITION;
