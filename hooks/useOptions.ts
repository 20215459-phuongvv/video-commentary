'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { JobStatus } from './useJob';

export type Lang = 'vi' | 'es' | 'pt';
export type PerLang = Record<Lang, string>;
export type OptionView = {
  id: number;
  optionNo: number;
  reasoning: string;
  selected: boolean;
  edited: boolean;
  anchors: PerLang;
  texts: PerLang;
  problems: string[];
};
export type OptionSegment = {
  segmentId: number;
  idx: number;
  /** Number burned into the video, when known; shown instead of idx. */
  label?: number | null;
  startSec: number;
  endSec: number;
  description: string;
  stale: boolean;
  commentsStale: boolean;
  options: OptionView[];
};

const LOAD_ERROR = 'Không tải được danh sách bình luận.';

/**
 * Loads GET /api/projects/:id/options while `enabled`. Refetches exactly once each time
 * `jobStatus` (the comment job) turns done or failed. `setSegments` takes server responses.
 */
export function useOptions(projectId: number, { enabled = true, jobStatus = null }: { enabled?: boolean; jobStatus?: JobStatus | null } = {}) {
  const [segments, setSegments] = useState<OptionSegment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const res = await fetch(`/api/projects/${projectId}/options`);
      if (!res.ok) throw new Error(String(res.status));
      const d = (await res.json()) as { segments: OptionSegment[] };
      if (mine !== seq.current) return;
      setSegments(d.segments);
      setError(null);
    } catch {
      if (mine === seq.current) setError(LOAD_ERROR);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);

  const ended = jobStatus === 'done' || jobStatus === 'failed';
  const first = useRef(true);
  useEffect(() => {
    // The initial load covers a job that had already ended at mount.
    if (first.current) {
      first.current = false;
      return;
    }
    if (ended) void reload();
  }, [ended, reload]);

  return { segments, loading, error, reload, setSegments };
}
