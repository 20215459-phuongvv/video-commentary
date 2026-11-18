'use client';
import { memo, useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';
import { SegmentRow } from './SegmentRow';
import type { EditorSeg } from '@/hooks/useSegments';
import { MIN_SEG_SEC } from '@/lib/segments/rules';
import { CONFLICT_MSG, responseError, STALE_MSG } from '@/lib/ui/errors';

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const EPS = 1e-6;
const SPLIT_MSG = 'Vị trí cắt phải nằm trong đoạn, mỗi nửa dài ít nhất 0,1 giây';
const START_MSG = 'Vị trí bắt đầu mới phải để mỗi đoạn dài ít nhất 0,1 giây';

function SegmentListImpl({ projectId, segments, onSegments, reload, seek, getPlayhead, busy, describing, focusedIdx, onFocusSeg, onDescribeStarted, showDescription }: {
  projectId: number;
  segments: EditorSeg[];
  onSegments: (segs: EditorSeg[]) => void;
  reload: () => Promise<void> | void;
  seek: (sec: number) => void;
  /** Reads the live video time; not React state, so playback never re-renders this list. */
  getPlayhead: () => number;
  /** A job for this project is queued or running: structural edits are blocked. */
  busy: boolean;
  /** Descriptions are being generated: text is read-only. */
  describing: boolean;
  focusedIdx: number | null;
  onFocusSeg: (idx: number) => void;
  onDescribeStarted: (jobId: number) => void;
  /** Whether to show the description textarea and per-segment describe button (tab 2+). */
  showDescription: boolean;
}) {
  const [pending, setPending] = useState(false);
  // Always-current props for the stable callbacks below (keeps SegmentRow memoization effective).
  const p = useRef({ projectId, segments, onSegments, reload, seek, getPlayhead, onFocusSeg, onDescribeStarted });
  p.current = { projectId, segments, onSegments, reload, seek, getPlayhead, onFocusSeg, onDescribeStarted };

  const focus = useCallback((s: EditorSeg) => {
    p.current.onFocusSeg(s.idx);
    p.current.seek(s.startSec);
  }, []);

  const fail = useCallback(async (res: { status: number; json: () => Promise<unknown> }) => {
    const msg = await responseError(res);
    toast.error(msg);
    if (msg === STALE_MSG || msg === CONFLICT_MSG) await p.current.reload();
  }, []);

  const runOp = useCallback(async (body: Record<string, unknown>) => {
    setPending(true);
    try {
      const res = await fetch(`/api/projects/${p.current.projectId}/segments`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) return void (await fail(res));
      const d = (await res.json()) as { segments: EditorSeg[] };
      p.current.onSegments(d.segments);
    } catch {
      toast.error('Không thể cập nhật đoạn.');
    } finally {
      setPending(false);
    }
  }, [fail]);
  const expectOf = (s: EditorSeg) => ({ startSec: s.startSec, endSec: s.endSec });

  const onMerge = useCallback((s: EditorSeg) => void runOp({ op: 'merge', idx: s.idx, expect: expectOf(s) }), [runOp]);
  const onSplit = useCallback((s: EditorSeg) => {
    const at = r3(p.current.getPlayhead());
    if (at - s.startSec < MIN_SEG_SEC - EPS || s.endSec - at < MIN_SEG_SEC - EPS) return void toast.error(SPLIT_MSG);
    void runOp({ op: 'split', idx: s.idx, atSec: at, expect: expectOf(s) });
  }, [runOp]);
  const moveStart = useCallback((s: EditorSeg, to: number) => {
    const prev = p.current.segments.find((x) => x.idx === s.idx - 1);
    if (!prev || to - prev.startSec < MIN_SEG_SEC - EPS || s.endSec - to < MIN_SEG_SEC - EPS) return void toast.error(START_MSG);
    void runOp({ op: 'setStart', idx: s.idx, startSec: to, expect: expectOf(s) });
  }, [runOp]);
  const onToggleExcluded = useCallback((s: EditorSeg) => void runOp({ op: 'setExcluded', idx: s.idx, excluded: !s.excluded, expect: expectOf(s) }), [runOp]);
  const onSetStart = useCallback((s: EditorSeg) => moveStart(s, r3(p.current.getPlayhead())), [moveStart]);
  const onNudge = useCallback((s: EditorSeg, delta: number) => moveStart(s, r3(s.startSec + delta)), [moveStart]);

  const onSaveDescription = useCallback(async (s: EditorSeg, text: string): Promise<boolean> => {
    try {
      const res = await fetch(`/api/projects/${p.current.projectId}/segments/${s.id}/description`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ description: text, expect: expectOf(s) }),
      });
      if (!res.ok) {
        await fail(res);
        return false;
      }
      const d = (await res.json()) as { segment: EditorSeg };
      p.current.onSegments(p.current.segments.map((x) => (x.id === d.segment.id ? { ...x, description: d.segment.description, descriptionEdited: d.segment.descriptionEdited, stale: d.segment.stale } : x)));
      return true;
    } catch {
      toast.error('Không thể lưu mô tả.');
      return false;
    }
  }, [fail]);

  const onRegenerate = useCallback(async (s: EditorSeg) => {
    if (s.descriptionEdited && !window.confirm(`Đoạn ${s.idx} đã được chỉnh sửa tay. Ghi đè bằng mô tả mới?`)) return;
    setPending(true);
    try {
      const res = await fetch(`/api/projects/${p.current.projectId}/describe`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(s.descriptionEdited ? { onlySegmentIdx: s.idx, overwriteEdited: true } : { onlySegmentIdx: s.idx }),
      });
      if (!res.ok) return void toast.error(await responseError(res));
      const d = (await res.json()) as { jobId: number };
      p.current.onDescribeStarted(d.jobId);
    } catch {
      toast.error('Không thể tạo mô tả.');
    } finally {
      setPending(false);
    }
  }, []);

  const lock = busy || pending;
  return (
    <div className="space-y-2" aria-label="Danh sách đoạn">
      {segments.map((s, i) => (
        <SegmentRow
          key={s.id}
          seg={s}
          isFirst={i === 0}
          isLast={i === segments.length - 1}
          structuralDisabled={lock}
          describeDisabled={lock || describing}
          readOnly={describing}
          focused={focusedIdx === s.idx}
          showDescription={showDescription}
          onFocusSeg={focus}
          onSaveDescription={onSaveDescription}
          onMerge={onMerge}
          onSplit={onSplit}
          onSetStart={onSetStart}
          onNudge={onNudge}
          onRegenerate={onRegenerate}
          onToggleExcluded={onToggleExcluded}
        />
      ))}
    </div>
  );
}

export const SegmentList = memo(SegmentListImpl);
