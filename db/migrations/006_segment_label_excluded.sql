-- label: the number burned into the video for this segment (null when unknown, e.g. an intro).
-- excluded: the segment is left out of describe, comment and export (intro, outro, ads...).
ALTER TABLE segments ADD COLUMN label integer;
ALTER TABLE segments ADD COLUMN excluded boolean NOT NULL DEFAULT false;
