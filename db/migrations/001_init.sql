CREATE TABLE users (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text,
  role text NOT NULL DEFAULT 'user',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE allowed_emails (
  email text PRIMARY KEY,
  role text NOT NULL DEFAULT 'user',
  added_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_keys (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  label text NOT NULL,
  key_ciphertext text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'exhausted')),
  last_error text,
  cooldown_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE projects (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id bigint NOT NULL REFERENCES users(id),
  title text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('numbered', 'raw')),
  source_path text,
  proxy_path text,
  numbered_path text,
  duration_sec numeric,
  status text NOT NULL DEFAULT 'created',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX projects_owner_idx ON projects(owner_id);

CREATE TABLE segments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id bigint NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  idx int NOT NULL,
  start_sec numeric NOT NULL,
  end_sec numeric NOT NULL,
  description text,
  description_edited boolean NOT NULL DEFAULT false,
  stale boolean NOT NULL DEFAULT false,
  UNIQUE (project_id, idx)
);

CREATE TABLE comment_options (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  segment_id bigint NOT NULL REFERENCES segments(id) ON DELETE CASCADE,
  option_no int NOT NULL,
  reasoning text,
  selected boolean NOT NULL DEFAULT false,
  anchor_vi text,
  anchor_es text,
  anchor_pt text,
  text_vi text,
  text_es text,
  text_pt text,
  edited boolean NOT NULL DEFAULT false,
  problems text[] NOT NULL DEFAULT '{}',
  UNIQUE (segment_id, option_no)
);

CREATE TABLE usage_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  api_key_id bigint REFERENCES api_keys(id) ON DELETE SET NULL,
  user_id bigint REFERENCES users(id) ON DELETE SET NULL,
  project_id bigint REFERENCES projects(id) ON DELETE SET NULL,
  model text,
  input_tokens int NOT NULL DEFAULT 0,
  output_tokens int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE activity_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id bigint REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  target text,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE jobs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type text NOT NULL,
  project_id bigint REFERENCES projects(id) ON DELETE CASCADE,
  payload jsonb,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed')),
  progress int NOT NULL DEFAULT 0,
  error text,
  heartbeat_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_status_idx ON jobs(status);

CREATE TABLE settings (
  key text PRIMARY KEY,
  value jsonb
);

CREATE TABLE prompt_templates (
  name text NOT NULL,
  version int NOT NULL,
  body text NOT NULL,
  active boolean NOT NULL DEFAULT false,
  PRIMARY KEY (name, version)
);
