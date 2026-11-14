import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { exec, query } from './client';

const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations/', import.meta.url));

/** Apply unapplied *.sql files in db/migrations in name order. Idempotent. */
export async function migrate(): Promise<void> {
  await exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
  );
  const applied = new Set((await query<{ name: string }>('SELECT name FROM schema_migrations')).map((r) => r.name));
  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(MIGRATIONS_DIR + file, 'utf8');
    const literal = file.replace(/'/g, "''");
    // Single multi-statement script: runs in one implicit transaction, so the
    // schema change and its tracking row commit or fail together.
    await exec(`${sql}\nINSERT INTO schema_migrations(name) VALUES ('${literal}');`);
  }
}
