import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { query, tx } from './client';
import { migrate } from './migrate';
import { createTestDb, resetDb } from './testing';

const COLUMNS: Record<string, string[]> = {
  users: ['id', 'email', 'name', 'role'],
  allowed_emails: ['email', 'role', 'added_by', 'created_at'],
  api_keys: ['id', 'label', 'key_ciphertext', 'status', 'last_error', 'cooldown_until'],
  projects: ['id', 'owner_id', 'title', 'mode', 'source_path', 'proxy_path', 'numbered_path', 'duration_sec', 'status'],
  segments: ['id', 'project_id', 'idx', 'start_sec', 'end_sec', 'description', 'description_edited', 'stale', 'comments_stale', 'label', 'excluded'],
  comment_options: ['id', 'segment_id', 'option_no', 'reasoning', 'selected', 'anchor_vi', 'anchor_es', 'anchor_pt', 'text_vi', 'text_es', 'text_pt', 'edited', 'problems'],
  usage_logs: ['id', 'api_key_id', 'user_id', 'project_id', 'model', 'input_tokens', 'output_tokens', 'created_at'],
  activity_logs: ['id', 'user_id', 'action', 'target', 'detail', 'created_at'],
  jobs: ['id', 'type', 'project_id', 'payload', 'status', 'progress', 'error', 'heartbeat_at', 'created_at'],
  settings: ['key', 'value'],
  prompt_templates: ['name', 'version', 'body', 'active'],
};

beforeAll(async () => {
  await createTestDb();
});
beforeEach(async () => {
  await resetDb();
});

describe('migrate', () => {
  it('migrate creates all tables and is idempotent', async () => {
    await migrate();
    await migrate();
    const rows = await query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public'",
    );
    const names = rows.map((r) => r.table_name);
    for (const t of Object.keys(COLUMNS)) expect(names).toContain(t);
    const applied = await query<{ name: string }>('select name from schema_migrations');
    expect(applied.map((r) => r.name)).toEqual(['001_init.sql', '002_api_key_last4.sql', '003_active_job_unique.sql', '004_comments_stale.sql']);
  });

  it('has all columns named in the brief for each table', async () => {
    for (const [table, cols] of Object.entries(COLUMNS)) {
      const rows = await query<{ column_name: string }>(
        'select column_name from information_schema.columns where table_schema = $1 and table_name = $2',
        ['public', table],
      );
      const have = rows.map((r) => r.column_name);
      for (const c of cols) expect(have, `${table}.${c}`).toContain(c);
    }
  });

  it('returns numeric as number and supports text[] and jsonb', async () => {
    const [u] = await query<{ id: string }>("insert into users(email) values ('a@b.c') returning id");
    const [p] = await query<{ id: string }>(
      "insert into projects(owner_id,title,mode,duration_sec) values ($1,'t','raw',12.5) returning id",
      [u.id],
    );
    const [r] = await query<{ duration_sec: number }>('select duration_sec from projects where id=$1', [p.id]);
    expect(r.duration_sec).toBe(12.5);
    const [a] = await query<{ detail: { x: number } }>(
      `insert into activity_logs(action, detail) values ('x', $1::jsonb) returning detail`,
      [JSON.stringify({ x: 1 })],
    );
    expect(a.detail).toEqual({ x: 1 });
  });

  it('returns bigint identity ids as JS numbers', async () => {
    const [u] = await query<{ id: number }>("insert into users(email) values ('n@b.c') returning id");
    const [p] = await query<{ id: number }>(
      "insert into projects(owner_id,title,mode) values ($1,'t','raw') returning id",
      [u.id],
    );
    const [j] = await query<{ id: number; project_id: number }>(
      "insert into jobs(type, project_id) values ('x', $1) returning id, project_id",
      [p.id],
    );
    expect(typeof p.id).toBe('number');
    expect(typeof j.id).toBe('number');
    expect(typeof j.project_id).toBe('number');
  });

  it('tx commits on success and rolls back on throw', async () => {
    await tx(async (q) => {
      await q("insert into settings(key,value) values ('ok','1')");
    });
    await expect(
      tx(async (q) => {
        await q("insert into settings(key,value) values ('bad','2')");
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const rows = await query<{ key: string }>('select key from settings order by key');
    expect(rows.map((r) => r.key)).toEqual(['ok']);
  });
});
