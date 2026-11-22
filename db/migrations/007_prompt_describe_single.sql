-- Rename 'describe-single' back to 'describe' in prompt_templates (if any rows exist).
-- Then update the CHECK constraint to only allow 'describe' and 'comment'.
UPDATE prompt_templates SET name = 'describe' WHERE name = 'describe-single';

ALTER TABLE prompt_templates
  DROP CONSTRAINT IF EXISTS prompt_templates_name_check;

ALTER TABLE prompt_templates
  ADD CONSTRAINT prompt_templates_name_check
  CHECK (name IN ('describe', 'comment'));
