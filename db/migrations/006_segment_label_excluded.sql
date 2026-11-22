-- label: the number burned into the video for this segment (null when unknown, e.g. an intro).
-- excluded: the segment is left out of describe, comment and export (intro, outro, ads...).
ALTER TABLE segments ADD COLUMN IF NOT EXISTS label integer;
ALTER TABLE segments ADD COLUMN IF NOT EXISTS excluded boolean NOT NULL DEFAULT false;
