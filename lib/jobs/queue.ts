import { query } from '@/db/client';

export const JOB_TYPES = ['proxy', 'detect_cuts', 'burn_in', 'describe', 'comment'] as const;
export type JobType = (typeof JOB_TYPES)[number];
export type JobStatus = 'queued' | 'running' | 'done' | 'failed';

export interface Job {
  id: number;
  type: string;
  project_id: number | null;
  payload: Record<string, unknown> | null;
  status: JobStatus;
  progress: number;
  error: string | null;
  attempts: number;
  max_attempts: number;
}

export type SetProgress = (pct: number) => Promise<void>;
export type JobHandler = (job: Job, setProgress: SetProgress) => Promise<void>;

const handlers = new Map<string, JobHandler>();

export function registerHandler(type: JobType, fn: JobHandler): void {
  handlers.set(type, fn);
}
export function getHandler(type: string): JobHandler | undefined {
  return handlers.get(type);
}
/** Test helper. */
export function clearHandlers(): void {
  handlers.clear();
}

export function isJobType(t: unknown): t is JobType {
  return typeof t === 'string' && (JOB_TYPES as readonly string[]).includes(t);
}

export class JobAlreadyActiveError extends Error {
  name = 'JobAlreadyActiveError';
  constructor(type: string) {
    super(`A ${type} job is already queued or running for this project`);
  }
}

const isUniqueViolation = (e: unknown): boolean => {
  const x = e as { code?: unknown; cause?: { code?: unknown } } | null;
  return x?.code === '23505' || x?.cause?.code === '23505';
};

export async function enqueue(type: JobType, projectId: number, payload: object): Promise<number> {
  if (!isJobType(type)) throw new Error(`Unknown job type: ${String(type)}`);
  try {
    const rows = await query<{ id: number | string }>(
      'INSERT INTO jobs (type, project_id, payload) VALUES ($1, $2, $3::jsonb) RETURNING id',
      [type, projectId, JSON.stringify(payload ?? {})],
    );
    return Number(rows[0].id);
  } catch (e) {
    if (isUniqueViolation(e)) throw new JobAlreadyActiveError(type);
    throw e;
  }
}

const toJob = (r: Job): Job => ({
  ...r,
  id: Number(r.id),
  project_id: r.project_id == null ? null : Number(r.project_id),
});

/** Atomically claim the oldest queued job, or null when none. Safe across concurrent workers. */
export async function claimNext(): Promise<Job | null> {
  const rows = await query<Job>(
    `UPDATE jobs SET status = 'running', heartbeat_at = now(), attempts = attempts + 1
      WHERE id = (SELECT id FROM jobs WHERE status = 'queued' ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING id, type, project_id, payload, status, progress, error, attempts, max_attempts`,
  );
  return rows[0] ? toJob(rows[0]) : null;
}

/** Re-queue a failed job for retry if it hasn't exceeded max_attempts. Returns true if requeued. */
export async function requeueForRetry(jobId: number): Promise<boolean> {
  const rows = await query<{ id: number }>(
    `UPDATE jobs SET status = 'queued', error = NULL, progress = 0
      WHERE id = $1 AND status = 'failed' AND attempts < max_attempts RETURNING id`,
    [jobId],
  );
  return rows.length > 0;
}
