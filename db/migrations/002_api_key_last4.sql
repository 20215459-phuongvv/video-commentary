-- Display-only suffix and a SHA-256 hash for duplicate detection, so listing keys
-- or checking duplicates never needs to decrypt anything.
ALTER TABLE api_keys ADD COLUMN last4 text NOT NULL DEFAULT '';
ALTER TABLE api_keys ADD COLUMN key_hash text;
CREATE UNIQUE INDEX api_keys_key_hash_uniq ON api_keys (key_hash) WHERE key_hash IS NOT NULL;
