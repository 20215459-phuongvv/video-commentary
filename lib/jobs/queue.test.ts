import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, resetDb, closeDb } from '@/db/testing';
import { query } from '@/db/client';
import { JobAlreadyActiveError, claimNext, enqueue, registerHandler, clearHandlers } from './queue';
import { processOne, startWorker, sweepStaleJobs, ensureSchema } from './worker';

let projectId: number;

beforeAll(() => createTestDb());
afterAll(() => closeDb());
beforeEach(async () => {
  await resetDb();
  clearHandlers();
  const [u] = await query<{ id: number }>("INSERT INTO users (email, name, role) VALUES ('a@x', 'A', 'user') RETURNING id");
  const [p] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode) VALUES ($1, 't', 'raw') RETURNING id", [u.id]);
  projectId = Number(p.id);
});

const job = async (id: number) => (await query<any>('SELECT * FROM jobs WHERE id = $1', [id]))[0];

describe('job queue', () => {
  it('claims each queued job exactly once with two concurrent workers', async () => {
    const ids = [await enqueue('proxy', projectId, {}), await enqueue('describe', projectId, {})];
    const [a, b] = await Promise.all([claimNext(), claimNext()]);
    expect(a && b).toBeTruthy();
    expect([Number(a!.id), Number(b!.id)].sort()).toEqual(ids.sort());
    expect(await claimNext()).toBeNull();
    expect((await job(ids[0])).status).toBe('running');
  });

  it('enqueue rejects unknown job types and returns the id', async () => {
    await expect(enqueue('bogus' as any, projectId, {})).rejects.toThrow(/Unknown job type/);
    const id = await enqueue('comment', projectId, { a: 1 });
    expect(typeof id).toBe('number');
    expect((await job(id)).payload).toEqual({ a: 1 });
  });

  it('handler throwing marks job failed with the message', async () => {
    registerHandler('proxy', async () => {
      throw new Error('boom');
    });
    const id = await enqueue('proxy', projectId, {});
    await processOne();
    const j = await job(id);
    expect(j.status).toBe('failed');
    expect(j.error).toBe('boom');
  });

  it('trims long error messages to 2000 chars', async () => {
    registerHandler('proxy', async () => {
      throw new Error('x'.repeat(5000));
    });
    const id = await enqueue('proxy', projectId, {});
    await processOne();
    expect((await job(id)).error).toHaveLength(2000);
  });

  it('job with no handler fails with "no handler for <type>"', async () => {
    const id = await enqueue('burn_in', projectId, {});
    await processOne();
    const j = await job(id);
    expect(j.status).toBe('failed');
    expect(j.error).toBe('no handler for burn_in');
  });

  it('successful handler marks done at 100', async () => {
    registerHandler('proxy', async () => {});
    const id = await enqueue('proxy', projectId, {});
    expect(await processOne()).toBe(true);
    expect(await processOne()).toBe(false);
    const j = await job(id);
    expect([j.status, j.progress]).toEqual(['done', 100]);
  });

  it('progress is persisted (and clamped)', async () => {
    const seen: number[] = [];
    let id = 0;
    registerHandler('proxy', async (_j, setProgress) => {
      await setProgress(40);
      seen.push((await job(id)).progress);
      await setProgress(250);
      seen.push((await job(id)).progress);
      await setProgress(-5);
      seen.push((await job(id)).progress);
    });
    id = await enqueue('proxy', projectId, {});
    await processOne();
    expect(seen).toEqual([40, 100, 0]);
  });

  it('heartbeat is refreshed while a handler runs', async () => {
    let id = 0;
    registerHandler('proxy', async () => {
      await query("UPDATE jobs SET heartbeat_at = now() - interval '1 hour' WHERE id = $1", [id]);
      await new Promise((r) => setTimeout(r, 120));
      const [r] = await query<{ fresh: boolean }>("SELECT heartbeat_at > now() - interval '1 minute' AS fresh FROM jobs WHERE id = $1", [id]);
      expect(r.fresh).toBe(true);
    });
    id = await enqueue('proxy', projectId, {});
    await processOne({ heartbeatMs: 20 });
    expect((await job(id)).status).toBe('done');
  });

  it('stale running job is failed on worker startup', async () => {
    const stale = await enqueue('proxy', projectId, {});
    const fresh = await enqueue('proxy', projectId, {});
    await query("UPDATE jobs SET status='running', heartbeat_at = now() - interval '5 minutes' WHERE id = $1", [stale]);
    await query("UPDATE jobs SET status='running', heartbeat_at = now() WHERE id = $1", [fresh]);
    expect(await sweepStaleJobs()).toBe(1);
    expect(await job(stale)).toMatchObject({ status: 'failed', error: 'worker restarted' });
    expect((await job(fresh)).status).toBe('running');
  });

  describe('job swept while its handler runs', () => {
    const sweepMidHandler = async (id: number) => {
      await query("UPDATE jobs SET heartbeat_at = now() - interval '5 minutes' WHERE id = $1", [id]);
      expect(await sweepStaleJobs()).toBe(1);
    };

    it('a handler finishing successfully does not overwrite failed', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      let id = 0;
      registerHandler('proxy', async (_j, setProgress) => {
        await setProgress(20);
        await sweepMidHandler(id);
        await setProgress(80);
      });
      id = await enqueue('proxy', projectId, {});
      await processOne({ heartbeatMs: 10 });
      expect(await job(id)).toMatchObject({ status: 'failed', error: 'worker restarted', progress: 20 });
    });

    it('a handler throwing after the sweep keeps the sweep error', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      let id = 0;
      registerHandler('proxy', async () => {
        await sweepMidHandler(id);
        throw new Error('late boom');
      });
      id = await enqueue('proxy', projectId, {});
      await processOne();
      expect(await job(id)).toMatchObject({ status: 'failed', error: 'worker restarted' });
    });
  });

  it('startWorker sweeps, processes queued jobs, and stops on abort', async () => {
    const stale = await enqueue('proxy', projectId, {});
    await query("UPDATE jobs SET status='running', heartbeat_at = now() - interval '5 minutes' WHERE id = $1", [stale]);
    registerHandler('describe', async () => {});
    const id = await enqueue('describe', projectId, {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const ac = new AbortController();
    const p = startWorker({ pollMs: 10, signal: ac.signal });
    for (let i = 0; i < 100 && (await job(id)).status !== 'done'; i++) await new Promise((r) => setTimeout(r, 20));
    ac.abort();
    await p;
    expect((await job(id)).status).toBe('done');
    expect((await job(stale)).error).toBe('worker restarted');
  });

  it('ensureSchema tells the operator to migrate when tables are missing', async () => {
    await query('ALTER TABLE jobs RENAME TO jobs_x');
    try {
      await expect(ensureSchema()).rejects.toThrow(/npm run db:migrate/);
    } finally {
      await query('ALTER TABLE jobs_x RENAME TO jobs');
    }
  });
});

describe('stale-job sweep resets the project status (crash/restart recovery)', () => {
  const projStatus = async () => (await query<any>('SELECT status FROM projects WHERE id = $1', [projectId]))[0].status;
  const runningJob = async (type: any, ageSec: number) => {
    // Inserted directly as running so a concurrently polling worker can never claim it as queued.
    const [r] = await query<{ id: number }>(
      `INSERT INTO jobs (type, project_id, payload, status, heartbeat_at) VALUES ($1, $2, '{}'::jsonb, 'running', now() - make_interval(secs => $3)) RETURNING id`,
      [type, projectId, ageSec],
    );
    return Number(r.id);
  };

  it.each([
    ['describe', 'describing', 'ready_for_edit'],
    ['comment', 'commenting', 'described'],
    ['proxy', 'processing', 'failed'],
    ['detect_cuts', 'ready_for_cuts', 'failed'],
  ])('boot sweep fails a %s job with a 20 s old heartbeat and resets %s -> %s', async (type, from, to) => {
    await query('UPDATE projects SET status = $2 WHERE id = $1', [projectId, from]);
    const id = await runningJob(type, 20);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const ac = new AbortController();
    ac.abort();
    await startWorker({ pollMs: 10, signal: ac.signal });
    expect(await job(id)).toMatchObject({ status: 'failed', error: 'worker restarted' });
    expect(await projStatus()).toBe(to);
  });

  it('boot sweep with WORKER_BOOT_SWEEP=off uses the normal threshold (20 s heartbeat survives)', async () => {
    await query("UPDATE projects SET status = 'describing' WHERE id = $1", [projectId]);
    const id = await runningJob('describe', 20);
    const ac = new AbortController();
    ac.abort();
    vi.stubEnv('WORKER_BOOT_SWEEP', 'off');
    try {
      await startWorker({ pollMs: 10, signal: ac.signal });
    } finally {
      vi.unstubAllEnvs();
    }
    expect((await job(id)).status).toBe('running');
    expect(await projStatus()).toBe('describing');
  });

  it('burn_in needs no project status change', async () => {
    await query("UPDATE projects SET status = 'described' WHERE id = $1", [projectId]);
    const id = await runningJob('burn_in', 120);
    expect(await sweepStaleJobs()).toBe(1);
    expect((await job(id)).status).toBe('failed');
    expect(await projStatus()).toBe('described');
  });

  it('the guarded reset does not clobber a different current status', async () => {
    await query("UPDATE projects SET status = 'commented' WHERE id = $1", [projectId]);
    const id = await runningJob('describe', 120);
    expect(await sweepStaleJobs()).toBe(1);
    expect((await job(id)).status).toBe('failed');
    expect(await projStatus()).toBe('commented');
  });

  it('after the sweep a new describe job can be enqueued (index no longer blocks)', async () => {
    await query("UPDATE projects SET status = 'describing' WHERE id = $1", [projectId]);
    await runningJob('describe', 120);
    await expect(enqueue('describe', projectId, {})).rejects.toBeInstanceOf(JobAlreadyActiveError);
    await sweepStaleJobs();
    await expect(enqueue('describe', projectId, {})).resolves.toBeGreaterThan(0);
  });

  it('the periodic sweep fails a job that went stale while the worker runs, but leaves a live job alone', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await query("UPDATE projects SET status = 'describing' WHERE id = $1", [projectId]);
    const [u] = await query<{ id: number }>("INSERT INTO users (email, name, role) VALUES ('b@x', 'B', 'user') RETURNING id");
    const [p2] = await query<{ id: number }>("INSERT INTO projects (owner_id, title, mode, status) VALUES ($1, 't2', 'raw', 'commenting') RETURNING id", [u.id]);
    const live = await enqueue('comment', Number(p2.id), {});
    await query(`UPDATE jobs SET status='running', heartbeat_at = now() WHERE id = $1`, [live]);
    const ac = new AbortController();
    const w = startWorker({ pollMs: 5, signal: ac.signal, sweepIntervalMs: 20 });
    // Became stale after boot (boot sweep has already run).
    await new Promise((r) => setTimeout(r, 30));
    const dead = await runningJob('describe', 120);
    for (let i = 0; i < 100 && (await job(dead)).status === 'running'; i++) await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    await w;
    expect((await job(dead)).status).toBe('failed');
    expect(await projStatus()).toBe('ready_for_edit');
    expect((await job(live)).status).toBe('running');
    expect((await query<any>('SELECT status FROM projects WHERE id = $1', [p2.id]))[0].status).toBe('commenting');
  });
});

describe('one active job per project and type', () => {
  it('two simultaneous describe enqueues: exactly one wins, the other throws JobAlreadyActiveError', async () => {
    const r = await Promise.allSettled([enqueue('describe', projectId, {}), enqueue('describe', projectId, {})]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    const bad = r.find((x) => x.status === 'rejected') as PromiseRejectedResult;
    expect(bad.reason).toBeInstanceOf(JobAlreadyActiveError);
  });
  it('allows a new job after the first is done or failed, and other types in parallel', async () => {
    const id = await enqueue('describe', projectId, {});
    await enqueue('proxy', projectId, {});
    await enqueue('proxy', projectId, {});
    await query("UPDATE jobs SET status='failed' WHERE id=$1", [id]);
    const id2 = await enqueue('describe', projectId, {});
    await query("UPDATE jobs SET status='done' WHERE id=$1", [id2]);
    await expect(enqueue('describe', projectId, {})).resolves.toBeGreaterThan(0);
  });
});
