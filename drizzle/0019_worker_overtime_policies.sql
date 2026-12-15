CREATE TABLE IF NOT EXISTS worker_overtime_policies (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  worker_id INT NOT NULL,
  effective_from DATE NOT NULL,
  overtime_mode ENUM('daily','weekly') NOT NULL,
  weekly_minutes INT NOT NULL DEFAULT 3780,
  created_by INT NOT NULL,
  reason TEXT NOT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX idx_worker_overtime_effective (worker_id, effective_from, id)
);

-- Set defaults once, starting Sunday at 04:30 Riyadh time.
INSERT INTO worker_overtime_policies (worker_id,effective_from,overtime_mode,weekly_minutes,created_by,reason)
SELECT s.workerId, DATE_SUB(DATE(UTC_TIMESTAMP() - INTERVAL 90 MINUTE), INTERVAL (DAYOFWEEK(UTC_TIMESTAMP() - INTERVAL 90 MINUTE)-1) DAY),
  IF(MAX(LOWER(CONCAT_WS(' ',s.branch,b.code,b.nameAr,b.nameEn)) REGEXP '(^|[[:space:]])(الملقا|الملقى|malqa|almalqa)($|[[:space:]])'),'weekly','daily'),
  3780,0,'تهيئة طريقة احتساب الإضافي من مركز العامل عند الترقية'
FROM worker_schedule_settings s
LEFT JOIN branches b ON CONVERT(s.branch USING utf8mb4) COLLATE utf8mb4_unicode_ci IN
  (CONVERT(b.code USING utf8mb4),CONVERT(b.nameAr USING utf8mb4),CONVERT(b.nameEn USING utf8mb4),CAST(b.id AS CHAR CHARACTER SET utf8mb4))
WHERE NOT EXISTS (SELECT 1 FROM worker_overtime_policies p WHERE p.worker_id=s.workerId)
GROUP BY s.workerId;
