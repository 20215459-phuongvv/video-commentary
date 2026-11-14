/**
 * Test helpers for DB-backed tests.
 *
 *   beforeAll(() => createTestDb());   // fresh in-memory pglite, migrated
 *   beforeEach(() => resetDb());       // empty all tables between tests
 *   afterAll(() => closeDb());         // optional
 *
 * If TEST_DATABASE_URL is set, tests run against that real Postgres instead
 * (resetDb then empties every public table there except schema_migrations).
 */
import { closeDb, createPgliteDriver, query, setDriver } from './client';
import { migrate } from './migrate';

export { closeDb };

export async function createTestDb(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (url) {
    process.env.DATABASE_URL = url;
    process.env.DB_DRIVER = 'pg';
    process.env.MODE ??= 'test';
    process.env.KEY_ENCRYPTION_SECRET ??= 'test';
    process.env.SESSION_SECRET ??= 'test';
    await setDriver(null);
  } else {
    await setDriver(await createPgliteDriver());
  }
  await migrate();
}

export async function resetDb(): Promise<void> {
  const rows = await query<{ tablename: string }>(
    "select tablename from pg_tables where schemaname = 'public' and tablename <> 'schema_migrations'",
  );
  if (rows.length === 0) return;
  const list = rows.map((r) => `"${r.tablename}"`).join(', ');
  await query(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
}
