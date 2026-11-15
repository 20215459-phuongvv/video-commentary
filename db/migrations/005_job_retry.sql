-- Add retry support: track how many times a job has been attempted and its max attempts.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS attempts int NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS max_attempts int NOT NULL DEFAULT 3;

-- Backfill existing rows so they use the new defaults.
UPDATE jobs SET attempts = 0 WHERE attempts IS NULL;
UPDATE jobs SET max_attempts = 3 WHERE max_attempts IS NULL;
