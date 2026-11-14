CREATE UNIQUE INDEX jobs_one_active_per_project_type ON jobs (project_id, type)
  WHERE status IN ('queued','running') AND type IN ('describe','comment','burn_in');
