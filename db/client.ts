import { getConfig } from '@/lib/config';

export type Query = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

export interface Driver {
  query: Query;
  /** Run a multi-statement script (no params). Atomic on both drivers. */
  exec(sql: string): Promise<void>;
  tx<T>(fn: (q: Query) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

let driver: Driver | null = null;
let driverPromise: Promise<Driver> | null = null;

type Runner = { query: (s: string, p?: unknown[]) => Promise<{ rows: unknown[] }> };
const run =
  (c: Runner): Query =>
  async <T>(sql: string, params?: unknown[]) =>
    (await c.query(sql, params)).rows as T[];

async function createPgDriver(url: string): Promise<Driver> {
  const pg = (await import('pg')).default;
  // Return numeric / bigint as JS numbers so both drivers behave alike.
  pg.types.setTypeParser(1700, (v: string) => parseFloat(v));
  pg.types.setTypeParser(20, (v: string) => parseInt(v, 10));
  const pool = new pg.Pool({ connectionString: url });
  return {
    query: run(pool),
    async exec(sql) {
      await pool.query(sql);
    },
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(run(client));
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

export async function createPgliteDriver(dir?: string): Promise<Driver> {
  const { PGlite } = await import('@electric-sql/pglite');
  const parsers = { 1700: (v: string) => parseFloat(v), 20: (v: string) => parseInt(v, 10) };
  const db = dir ? new PGlite(dir, { parsers }) : new PGlite({ parsers });
  await db.waitReady;
  return {
    query: run(db),
    async exec(sql) {
      await db.exec(sql);
    },
    tx: (fn) => db.transaction((t) => fn(run(t))),
    close: () => db.close(),
  };
}

/** Replace the active driver (used by tests). Closes any previous one. */
export async function setDriver(d: Driver | null): Promise<void> {
  const prev = driver;
  driver = d;
  driverPromise = d ? Promise.resolve(d) : null;
  if (prev && prev !== d) await prev.close();
}

function getDriver(): Promise<Driver> {
  if (!driverPromise) {
    const cfg = getConfig();
    const p = (
      cfg.dbDriver === 'pglite'
        ? createPgliteDriver(process.env.PGLITE_DIR || undefined)
        : createPgDriver(cfg.databaseUrl)
    ).then((d) => (driver = d));
    p.catch(() => {
      if (driverPromise === p) driverPromise = null;
    });
    driverPromise = p;
  }
  return driverPromise;
}

export const query: Query = async (sql, params) => (await getDriver()).query(sql, params);

export async function exec(sql: string): Promise<void> {
  await (await getDriver()).exec(sql);
}

export async function tx<T>(fn: (q: Query) => Promise<T>): Promise<T> {
  return (await getDriver()).tx(fn);
}

export async function closeDb(): Promise<void> {
  await setDriver(null);
}
