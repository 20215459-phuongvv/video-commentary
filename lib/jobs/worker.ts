import { query, tx } from '@/db/client';
import { claimNext, getHandler, requeueForRetry, type Job } from './queue';

export const HEARTBEAT_MS = 10_000;
export const STALE_AFTER_SEC = 60;
export const POLL_MS = 1_000;
const MAX_ERROR = 2000;

/** Fail fast with an operator-readable message when migrations have not been applied. */
export async function ensureSchema(): Promise<void> {
  try {
    await query('SELECT 1 FROM jobs LIMIT 1');
    await query('SELECT 1 FROM projects LIMIT 1');
  } catch {
    throw new Error('Database tables are missing. Run `npm run db:migrate` before starting the worker.');
  }
}

/**
 * Stale threshold used by the sweep that runs once when the worker boots.
 *
 * SINGLE-WORKER ASSUMPTION: the deployment runs exactly one worker process (see docs/DEPLOY.md).
 * When it boots, no other process can be executing a `running` job, so any job whose heartbeat is
 * older than a couple of heartbeat periods belongs to the previous (crashed/restarted) process and
 * is dead. With two or more worker processes this would fail a job that another live worker is
 * running, so set WORKER_BOOT_SWEEP=off there: the boot sweep then uses the normal STALE_AFTER_SEC
 * threshold.
 */
export const BOOT_STALE_AFTER_SEC = 15;
/** How often the running worker re-sweeps; live jobs keep their heartbeat fresh, so this is safe. */
export const SWEEP_INTERVAL_MS = 30_000;

/**
 * Project status to restore when a job of a given type dies mid-run, guarded on the status the job
 * itself set. burn_in leaves the project status alone.
 */
const STATUS_RESET: { type: string; from: string; to: string }[] = [
  { type: 'describe', from: 'describing', to: 'ready_for_edit' },
  { type: 'comment', from: 'commenting', to: 'described' },
  { type: 'proxy', from: 'processing', to: 'failed' },
  { type: 'detect_cuts', from: 'ready_for_cuts', to: 'failed' },
];
const resetCase = (col: 'from' | 'to') =>
  STATUS_RESET.map((r) => `WHEN '${r.type}' THEN '${r[col]}'`).join(' ');

/**
 * Fail running jobs whose heartbeat is stale (the worker that owned them died) and, in the same
 * transaction, put their project back into a status from which the user can retry. The project
 * reset is guarded on the status the job set, so a newer status is never clobbered. Returns the
 * number of failed jobs.
 */
export async function sweepStaleJobs(staleAfterSec = STALE_AFTER_SEC): Promise<number> {
  const staleCond = `status = 'running' AND (heartbeat_at IS NULL OR heartbeat_at < now() - make_interval(secs => $1))`;
  return tx(async (q) => {
    // Lock order as everywhere else: project rows first (ordered), then jobs.
    const cands = await q<{ project_id: number | string }>(
      `SELECT DISTINCT project_id FROM jobs WHERE ${staleCond} AND project_id IS NOT NULL ORDER BY project_id`,
      [staleAfterSec],
    );
    const ids = cands.map((c) => Number(c.project_id));
    if (ids.length) await q('SELECT id FROM projects WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [ids]);
    const rows = await q<{ id: number }>(
      `WITH failed AS (
         UPDATE jobs SET status = 'failed', error = 'worker restarted'
          WHERE ${staleCond} AND (project_id IS NULL OR project_id = ANY($2::bigint[]))
          RETURNING id, type, project_id
       ), reset AS (
         UPDATE projects p SET status = CASE f.type ${resetCase('to')} END, updated_at = now()
           FROM failed f
          WHERE p.id = f.project_id AND p.status = CASE f.type ${resetCase('from')} END
          RETURNING p.id
       )
       SELECT id FROM failed`,
      [staleAfterSec, ids],
    );
    return rows.length;
  });
}

/** Boot-time sweep threshold: short unless WORKER_BOOT_SWEEP=off (needed when running more than one worker). */
export function bootStaleAfterSec(env: Record<string, string | undefined> = process.env): number {
  return env.WORKER_BOOT_SWEEP === 'off' ? STALE_AFTER_SEC : BOOT_STALE_AFTER_SEC;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, MAX_ERROR);

async function run(job: Job, heartbeatMs: number): Promise<void> {
  const handler = getHandler(job.type);
  // Every write is guarded by status = 'running' so a job swept to failed is never overwritten.
  let lost = false;
  const guarded = async (sql: string, params: unknown[]): Promise<boolean> => {
    if (lost) return false;
    const rows = await query(`${sql} AND status = 'running' RETURNING id`, [job.id, ...params]);
    if (rows.length === 0) {
      lost = true;
      console.warn(`worker: job ${job.id} is no longer running (swept?); dropping further updates`);
      return false;
    }
    return true;
  };
  if (!handler) {
    await guarded("UPDATE jobs SET status = 'failed', error = $2 WHERE id = $1", [`no handler for ${job.type}`]);
    return;
  }
  const beat = setInterval(() => {
    guarded('UPDATE jobs SET heartbeat_at = now() WHERE id = $1', [])
      .then(() => {
        if (lost) clearInterval(beat);
      })
      .catch((e) => console.error('heartbeat failed', e));
  }, heartbeatMs);
  try {
    await handler(job, async (pct) => {
      const p = Math.min(100, Math.max(0, Math.round(Number(pct) || 0)));
      await guarded('UPDATE jobs SET progress = $2 WHERE id = $1', [p]);
    });
    await guarded("UPDATE jobs SET status = 'done', progress = 100, error = NULL WHERE id = $1", []);
  } catch (e) {
    const msg = errorText(e);
    await guarded("UPDATE jobs SET status = 'failed', error = $2 WHERE id = $1", [msg]);
    // Auto-retry: re-queue if attempts remain, so the next poll picks it up after a delay.
    if (job.attempts < job.max_attempts) {
      console.log(`worker: job ${job.id} failed (attempt ${job.attempts}/${job.max_attempts}), will retry: ${msg}`);
      // Delay before requeue so we don't hammer a struggling service.
      setTimeout(() => requeueForRetry(job.id), RETRY_DELAY_MS).unref();
    } else {
      console.error(`worker: job ${job.id} failed permanently after ${job.attempts} attempts: ${msg}`);
    }
  } finally {
    clearInterval(beat);
  }
}

/** Claim and run one job. Returns false when the queue was empty. */
export async function processOne(opts: { heartbeatMs?: number } = {}): Promise<boolean> {
  const job = await claimNext();
  if (!job) return false;
  await run(job, opts.heartbeatMs ?? HEARTBEAT_MS);
  return true;
}

/** Default number of jobs to process concurrently. */
export const DEFAULT_CONCURRENCY = 2;

/** Delay before a requeued (retry) job becomes claimable again, in milliseconds. */
export const RETRY_DELAY_MS = 5_000;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done);
  });

const sweep = async (staleAfterSec: number) => {
  try {
    const swept = await sweepStaleJobs(staleAfterSec);
    if (swept) console.log(`worker: failed ${swept} stale job(s)`);
  } catch (e) {
    console.error('worker: stale-job sweep failed', e);
  }
};

/**
 * Sweep stale jobs (short boot threshold, see BOOT_STALE_AFTER_SEC), then process jobs
 * concurrently up to `concurrency` at a time until `signal` aborts (running jobs finish first).
 * Re-sweeps every `sweepIntervalMs` with the normal STALE_AFTER_SEC threshold so a job whose
 * owner died is recovered without a restart.
 */
export async function startWorker(
  opts: {
    pollMs?: number;
    signal?: AbortSignal;
    heartbeatMs?: number;
    sweepIntervalMs?: number;
    bootStaleAfterSec?: number;
    concurrency?: number;
  } = {},
): Promise<void> {
  const { pollMs = POLL_MS, signal, heartbeatMs, sweepIntervalMs = SWEEP_INTERVAL_MS } = opts;
  const concurrency = Math.max(1, opts.concurrency ?? DEFAULT_CONCURRENCY);
  const bootSec = opts.bootStaleAfterSec ?? bootStaleAfterSec();
  const bootSwept = await sweepStaleJobs(bootSec);
  if (bootSwept) console.log(`worker: failed ${bootSwept} stale job(s)`);
  // The periodic sweep runs beside the job loop: a long job must not delay recovery of another one.
  let inFlight: Promise<void> | null = null;
  const timer = setInterval(() => {
    if (!inFlight) inFlight = sweep(STALE_AFTER_SEC).finally(() => (inFlight = null));
  }, sweepIntervalMs);

  // Track active concurrent jobs so we can fill slots as they free up.
  const active = new Set<Promise<boolean>>();
  try {
    while (!signal?.aborted) {
      // Fill up to `concurrency` slots.
      while (active.size < concurrency && !signal?.aborted) {
        const p = processOne({ heartbeatMs }).finally(() => active.delete(p));
        active.add(p);
        // processOne resolves quickly (false) when queue is empty; break to avoid a busy loop.
        if (!(await Promise.race([p, new Promise<boolean>((r) => setTimeout(() => r(true), 0))]))) break;
      }
      // If nothing is active, poll-wait; otherwise wait for at least one to finish.
      if (active.size === 0) {
        await sleep(pollMs, signal);
      } else {
        await Promise.race([...active].map((p) => p.then(() => undefined)));
      }
    }
  } finally {
    clearInterval(timer);
    await inFlight;
    // Wait for all in-flight jobs to finish on shutdown.
    await Promise.allSettled([...active]);
  }
}
