'use client';
import { useEffect, useState } from 'react';

export type JobStatus = 'queued' | 'running' | 'done' | 'failed';
export interface JobState {
  status: JobStatus | null;
  progress: number;
  error: string | null;
}

export const JOB_POLL_MS = 2000;
const FETCH_ERROR = 'Không tải được trạng thái';

/** Polls GET /api/jobs/:id every 2s until the job is done or failed. No polling when id is null/undefined. */
export function useJob(id: number | null | undefined): JobState {
  const [state, setState] = useState<JobState>({ status: null, progress: 0, error: null });

  useEffect(() => {
    setState({ status: null, progress: 0, error: null });
    if (id == null) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async () => {
      let finished = false;
      try {
        const res = await fetch(`/api/jobs/${id}`);
        if (!res.ok) throw new Error(String(res.status));
        const j = (await res.json()) as { status: JobStatus; progress: number; error: string | null };
        if (cancelled) return;
        setState({ status: j.status, progress: j.progress, error: j.error });
        finished = j.status === 'done' || j.status === 'failed';
      } catch {
        if (cancelled) return;
        setState((s) => ({ ...s, error: FETCH_ERROR }));
      }
      if (!cancelled && !finished) timer = setTimeout(tick, JOB_POLL_MS);
    };
    void tick();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [id]);

  return state;
}
