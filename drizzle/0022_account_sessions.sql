ALTER TABLE `users` ADD COLUMN `sessionVersion` INT NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX `uq_users_email` ON `users` (`email`);
