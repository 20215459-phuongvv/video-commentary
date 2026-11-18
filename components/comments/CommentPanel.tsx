'use client';
import { memo, useCallback, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { formatRange } from '@/lib/format/time';
import { errorMessage, jobFailedMessage, responseError } from '@/lib/ui/errors';
import type { JobStatus } from '@/hooks/useJob';
import type { OptionSegment, OptionView, PerLang } from '@/hooks/useOptions';
import { OptionCard } from './OptionCard';

export type CommentJob = { running: boolean; status: JobStatus | null; progress: number };
type Ask = { kind: 'all' } | { kind: 'one'; idx: number } | null;

const same = (a: OptionView, b: OptionView) => JSON.stringify(a) === JSON.stringify(b);
/** Keeps unchanged option objects so their memoized cards skip rendering. */
const reuse = (prev: OptionSegment, next: OptionSegment): OptionSegment => ({
  ...next,
  options: next.options.map((o) => {
    const old = prev.options.find((x) => x.id === o.id);
    return old && same(old, o) ? old : o;
  }),
});

const UNSAVED_MSG = 'Có chỉnh sửa chưa lưu được, hãy lưu lại trước khi sinh';

const SegmentCommentCard = memo(function SegmentCommentCard({ seg, focused, regenDisabled, readOnly, onFocusSeg, onRegenerate, onSelect, onSaveTexts, registerFlush }: {
  seg: OptionSegment;
  focused: boolean;
  regenDisabled: boolean;
  readOnly: boolean;
  onFocusSeg: (s: OptionSegment) => void;
  onRegenerate: (idx: number) => void;
  onSelect: (segmentId: number, optionId: number) => void;
  onSaveTexts: (segmentId: number, optionId: number, texts: Partial<PerLang>) => Promise<boolean>;
  registerFlush: (fn: () => Promise<boolean>) => () => void;
}) {
  const hasSelected = seg.options.some((o) => o.selected);
  return (
    <section
      data-segment-row={seg.idx}
      aria-label={`Đoạn ${seg.idx}`}
      onClick={() => onFocusSeg(seg)}
      onFocus={() => onFocusSeg(seg)}
      className={cn('space-y-2 rounded-lg border bg-background p-3', focused && 'border-primary ring-1 ring-primary/40')}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="default" className="min-w-6 justify-center" title={`Đoạn ${seg.idx}`}>{seg.label ?? seg.idx}</Badge>
        <span className="font-mono text-xs text-muted-foreground">{formatRange(seg.startSec, seg.endSec)}</span>
        {seg.commentsStale && <Badge variant="warning">Cần tạo lại bình luận</Badge>}
        {hasSelected && <Badge variant="success">Đã chọn</Badge>}
        <Button
          type="button"
          size="xs"
          variant="secondary"
          className="ml-auto"
          disabled={regenDisabled}
          onClick={(e) => {
            e.stopPropagation();
            onRegenerate(seg.idx);
          }}
        >
          Sinh lại đoạn này
        </Button>
      </div>
      <p className="whitespace-pre-wrap text-sm text-muted-foreground">{seg.description || 'Chưa có mô tả'}</p>
      {seg.options.length === 0 ? (
        <p className="text-sm text-muted-foreground">Chưa có bình luận.</p>
      ) : (
        <div className="space-y-2">
          {seg.options.map((o) => (
            <OptionCard key={o.id} segmentId={seg.segmentId} option={o} readOnly={readOnly} onSelect={onSelect} onSaveTexts={onSaveTexts} registerFlush={registerFlush} />
          ))}
        </div>
      )}
    </section>
  );
});

function CommentPanelImpl({ projectId, segments, loading, error, onSegments, reload, seek, focusedIdx, onFocusSeg, job, describing, commenting, onJobStarted }: {
  projectId: number;
  segments: OptionSegment[];
  loading: boolean;
  error: string | null;
  onSegments: Dispatch<SetStateAction<OptionSegment[]>>;
  reload: () => Promise<void> | void;
  seek: (sec: number) => void;
  focusedIdx: number | null;
  onFocusSeg: (idx: number) => void;
  /** The project's comment job (queued/running/ended). */
  job: CommentJob;
  /** A describe job runs or the project status is `describing`. */
  describing: boolean;
  /** Project status is `commenting`: a comment job is writing options. */
  commenting: boolean;
  onJobStarted: (jobId: number) => void;
}) {
  const [ask, setAsk] = useState<Ask>(null);
  const [starting, setStarting] = useState(false);
  // Always-current props for the stable callbacks below (keeps card memoization effective).
  const p = useRef({ projectId, segments, onSegments, reload, seek, onFocusSeg, onJobStarted });
  p.current = { projectId, segments, onSegments, reload, seek, onFocusSeg, onJobStarted };
  /** Request counter; per segment, the newest request whose full response was applied, and the select awaiting its answer. */
  const counter = useRef(0);
  const applied = useRef(new Map<number, number>());
  const pendingSelect = useRef(new Map<number, { optionId: number; seq: number }>());
  const flushers = useRef(new Set<() => Promise<boolean>>());

  const registerFlush = useCallback((fn: () => Promise<boolean>) => {
    flushers.current.add(fn);
    return () => void flushers.current.delete(fn);
  }, []);
  /** True when every card saved its pending edit (none left dirty). */
  const flushAll = async () => (await Promise.all([...flushers.current].map((f) => f()))).every(Boolean);

  /**
   * Applies a PUT response. Only a response newer than the last applied one replaces the whole segment;
   * an older one only updates the option it saved. A select still awaiting its answer keeps the radio where the user put it.
   */
  const apply = useCallback((segmentId: number, server: OptionSegment, seq: number, ownId?: number) => {
    const fresh = seq > (applied.current.get(segmentId) ?? 0);
    if (fresh) applied.current.set(segmentId, seq);
    const pend = pendingSelect.current.get(segmentId);
    p.current.onSegments((list) =>
      list.map((s) => {
        if (s.segmentId !== segmentId) return s;
        let next = s;
        if (fresh) next = reuse(s, server);
        else if (ownId !== undefined) {
          const own = server.options.find((o) => o.id === ownId);
          if (own) next = { ...s, options: s.options.map((o) => (o.id === ownId ? (same(o, { ...own, selected: o.selected }) ? o : { ...own, selected: o.selected }) : o)) };
        }
        if (pend) next = { ...next, options: next.options.map((o) => (o.selected === (o.id === pend.optionId) ? o : { ...o, selected: o.id === pend.optionId })) };
        return next;
      }),
    );
  }, []);

  const onSelect = useCallback(async (segmentId: number, optionId: number) => {
    const o = p.current.segments.find((s) => s.segmentId === segmentId)?.options.find((x) => x.id === optionId);
    if (!o || o.selected) return;
    const seq = ++counter.current;
    pendingSelect.current.set(segmentId, { optionId, seq });
    p.current.onSegments((list) =>
      list.map((s) => (s.segmentId !== segmentId ? s : { ...s, options: s.options.map((x) => (x.selected === (x.id === optionId) ? x : { ...x, selected: x.id === optionId })) })),
    );
    const done = () => {
      if (pendingSelect.current.get(segmentId)?.seq === seq) pendingSelect.current.delete(segmentId);
    };
    try {
      const res = await fetch(`/api/projects/${p.current.projectId}/options/${optionId}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ select: true }),
      });
      if (!res.ok) {
        done();
        toast.error(await responseError(res));
        await p.current.reload();
        return;
      }
      const d = (await res.json()) as { segment: OptionSegment };
      done();
      apply(segmentId, d.segment, seq);
    } catch {
      done();
      toast.error('Không thể chọn phương án.');
      await p.current.reload();
    }
  }, [apply]);

  const onSaveTexts = useCallback(async (segmentId: number, optionId: number, texts: Partial<PerLang>): Promise<boolean> => {
    const seq = ++counter.current;
    try {
      const res = await fetch(`/api/projects/${p.current.projectId}/options/${optionId}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ texts }),
      });
      if (!res.ok) {
        toast.error(await responseError(res));
        if (res.status === 404) await p.current.reload();
        return false;
      }
      const d = (await res.json()) as { segment: OptionSegment };
      apply(segmentId, d.segment, seq, optionId);
      return true;
    } catch {
      toast.error('Không thể lưu bình luận.');
      return false;
    }
  }, [apply]);

  const focusSeg = useCallback((s: OptionSegment) => {
    p.current.onFocusSeg(s.idx);
    p.current.seek(s.startSec);
  }, []);
  const onRegenerate = useCallback((idx: number) => setAsk({ kind: 'one', idx }), []);

  const start = async (body: { onlySegmentIdx?: number; force?: boolean }) => {
    setAsk(null);
    setStarting(true);
    try {
      // Pending edits go first so the job sees them as edited and keeps them. If one could not be
      // saved, a regenerate (especially a forced one) could replace the option and lose the edit.
      if (!(await flushAll())) return void toast.error(UNSAVED_MSG);
      const res = await fetch(`/api/projects/${p.current.projectId}/comment`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const d = (await res.json().catch(() => ({}))) as { jobId?: unknown; code?: string };
      if (!res.ok || typeof d.jobId !== 'number') return void toast.error(errorMessage(res.status, d));
      p.current.onJobStarted(d.jobId);
    } catch {
      toast.error('Không thể bắt đầu tạo bình luận.');
    } finally {
      setStarting(false);
    }
  };

  const anyOptions = segments.some((s) => s.options.length > 0);
  const chosen = useMemo(() => segments.filter((s) => s.options.some((o) => o.selected)).length, [segments]);
  const warned = useMemo(() => segments.reduce((n, s) => n + s.options.filter((o) => o.problems.length > 0).length, 0), [segments]);
  const readOnly = job.running || commenting;
  const locked = readOnly || describing || starting;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-background p-3">
        <Button type="button" disabled={locked || segments.length === 0} onClick={() => (anyOptions ? setAsk({ kind: 'all' }) : void start({}))}>
          Sinh bình luận
        </Button>
        <span className="text-sm font-medium">Đã chọn {chosen}/{segments.length} đoạn</span>
        {warned > 0 && <span className="text-sm text-yellow-700 dark:text-yellow-400">{warned} phương án có cảnh báo</span>}
        {job.running && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
            <span>Đang tạo bình luận</span>
            <div className="h-1.5 w-32 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={job.progress} aria-valuemin={0} aria-valuemax={100}>
              <div className="h-full bg-primary transition-all" style={{ width: `${Math.min(100, Math.max(0, job.progress))}%` }} />
            </div>
            <span>{Math.round(job.progress)}%</span>
          </div>
        )}
        {job.status === 'failed' && <span className="text-sm text-destructive" role="alert">{jobFailedMessage('comment')}</span>}
      </div>

      {loading ? (
        <p className="text-sm text-muted-foreground">Đang tải…</p>
      ) : error ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : segments.length === 0 ? (
        <p className="text-sm text-muted-foreground">Chưa có đoạn nào.</p>
      ) : (
        <div className="space-y-2" aria-label="Danh sách bình luận">
          {segments.map((s) => (
            <SegmentCommentCard
              key={s.segmentId}
              seg={s}
              focused={focusedIdx === s.idx}
              regenDisabled={locked}
              readOnly={readOnly}
              onFocusSeg={focusSeg}
              onRegenerate={onRegenerate}
              onSelect={onSelect}
              onSaveTexts={onSaveTexts}
              registerFlush={registerFlush}
            />
          ))}
        </div>
      )}

      <Dialog open={ask !== null} onOpenChange={(o) => !o && setAsk(null)}>
        <DialogContent showCloseButton={false}>
          {ask?.kind === 'one' ? (
            <>
              <DialogHeader>
                <DialogTitle>Sinh lại bình luận cho đoạn {ask.idx}?</DialogTitle>
                <DialogDescription>Các phương án chưa chỉnh sửa của đoạn này sẽ bị thay thế; phương án đã chỉnh sửa tay được giữ nguyên.</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setAsk(null)}>Hủy</Button>
                <Button type="button" onClick={() => void start({ onlySegmentIdx: ask.idx })}>Sinh lại</Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>Sinh bình luận</DialogTitle>
                <DialogDescription>Chỉ sinh cho các đoạn chưa có bình luận hoặc cần tạo lại, hay sinh lại tất cả? Phương án đã chỉnh sửa tay luôn được giữ nguyên.</DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setAsk(null)}>Hủy</Button>
                <Button type="button" variant="secondary" onClick={() => void start({ force: true })}>Sinh lại tất cả (ghi đè phương án chưa sửa)</Button>
                <Button type="button" onClick={() => void start({})}>Chỉ đoạn còn thiếu</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export const CommentPanel = memo(CommentPanelImpl);
