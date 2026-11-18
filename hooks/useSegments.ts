'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Seg } from '@/lib/segments/rules';

/** `label`: number burned into the video (null if unknown); `excluded`: left out of describe/comment/export. */
export type EditorSeg = Seg & { id: number; label?: number | null; excluded?: boolean };

/** Loads GET /api/projects/:id/segments; `reload` refetches, `setSegments` replaces the list from an op response. */
export function useSegments(projectId: number) {
  const [segments, setSegments] = useState<EditorSeg[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const res = await fetch(`/api/projects/${projectId}/segments`);
      if (!res.ok) throw new Error(String(res.status));
      const d = (await res.json()) as { segments: EditorSeg[] };
      if (mine !== seq.current) return;
      setSegments(d.segments);
      setError(null);
    } catch {
      if (mine === seq.current) setError('Không tải được danh sách đoạn.');
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { segments, loading, error, reload, setSegments };
}
