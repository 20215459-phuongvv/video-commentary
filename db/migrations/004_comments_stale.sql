-- Comments of a segment are outdated (boundaries or description changed after they were generated).
ALTER TABLE segments ADD COLUMN comments_stale boolean NOT NULL DEFAULT false;
