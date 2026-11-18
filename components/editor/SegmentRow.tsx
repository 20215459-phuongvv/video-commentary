'use client';
import { memo, useEffect, useRef, useState } from 'react';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { formatRange } from '@/lib/format/time';
import type { EditorSeg } from '@/hooks/useSegments';

export const SAVE_DEBOUNCE_MS = 800;
type Save = 'idle' | 'saving' | 'saved' | 'error';

function SegmentRowImpl({ seg, isFirst, isLast, structuralDisabled, describeDisabled, readOnly, focused, showDescription, onFocusSeg, onSaveDescription, onMerge, onSplit, onSetStart, onNudge, onRegenerate, onToggleExcluded }: {
  seg: EditorSeg;
  isFirst: boolean;
  isLast: boolean;
  structuralDisabled: boolean;
  describeDisabled: boolean;
  readOnly: boolean;
  focused: boolean;
  showDescription: boolean;
  onFocusSeg: (s: EditorSeg) => void;
  /** Resolves true when saved. The row passes the text it wants stored. */
  onSaveDescription: (s: EditorSeg, text: string) => Promise<boolean>;
  onMerge: (s: EditorSeg) => void;
  onSplit: (s: EditorSeg) => void;
  onSetStart: (s: EditorSeg) => void;
  onNudge: (s: EditorSeg, delta: number) => void;
  onRegenerate: (s: EditorSeg) => void;
  /** Leave the segment out of (or put it back into) describe, comment and export. */
  onToggleExcluded: (s: EditorSeg) => void;
}) {
  const [text, setText] = useState(seg.description);
  const [save, setSave] = useState<Save>('idle');
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const running = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  const latest = useRef({ seg, text, onSaveDescription });
  latest.current = { seg, text, onSaveDescription };
  const wrap = useRef<HTMLDivElement>(null);

  // Take server updates (describe job, regenerate, refetch) unless the user has unsaved edits or a save is running.
  useEffect(() => {
    if (!dirty.current && !running.current) setText(seg.description);
  }, [seg.description]);

  // Autosize.
  useEffect(() => {
    const el = wrap.current?.querySelector('textarea');
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  /** At most one save in flight; edits made meanwhile are coalesced into one follow-up save of the latest text. */
  const flush = (): Promise<void> => {
    clearTimeout(timer.current);
    if (running.current) {
      again.current = true;
      return running.current;
    }
    if (!dirty.current) return Promise.resolve();
    const p = (async () => {
      try {
        do {
          again.current = false;
          if (!dirty.current) break;
          const { seg: s, text: t, onSaveDescription: saveFn } = latest.current;
          if (t.trim() === s.description) {
            dirty.current = false;
            setSave('idle');
            break;
          }
          setSave('saving');
          const ok = await saveFn(s, t);
          if (!ok) {
            setSave('error');
            break;
          }
          if (latest.current.text === t) dirty.current = false;
          setSave('saved');
        } while (again.current && dirty.current);
      } finally {
        running.current = null;
      }
    })();
    running.current = p;
    return p;
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      void flushRef.current();
    },
    [],
  );

  const onChange = (v: string) => {
    dirty.current = true;
    setText(v);
    setSave('idle');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flushRef.current(), SAVE_DEBOUNCE_MS);
  };

  /** Row actions first wait for any pending description save so the op never races it. */
  const act = (fn: (s: EditorSeg) => void) => async () => {
    await flush();
    fn(latest.current.seg);
  };

  const range = formatRange(seg.startSec, seg.endSec);
  return (
    <div
      data-segment-row={seg.idx}
      onClick={() => onFocusSeg(seg)}
      className={cn('space-y-2 rounded-lg border bg-background p-3', focused && 'border-primary ring-1 ring-primary/40', seg.excluded && 'opacity-60')}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="default" className="min-w-6 justify-center" title={`Đoạn ${seg.idx}`}>{seg.label ?? (seg.excluded ? '–' : seg.idx)}</Badge>
        <span className="font-mono text-xs text-muted-foreground">{range}</span>
        {seg.excluded && <Badge variant="secondary" title="Không mô tả, không bình luận, không xuất">Đã loại</Badge>}
        {seg.stale && <Badge variant="warning">Cần tạo lại</Badge>}
        {seg.descriptionEdited && <Badge variant="info" title="Mô tả đã được chỉnh sửa tay">Đã chỉnh sửa</Badge>}
        <span className="ml-auto text-xs text-muted-foreground" aria-live="polite">
          {save === 'saving' && 'Đang lưu…'}
          {save === 'saved' && 'Đã lưu'}
          {save === 'error' && <span className="text-destructive">Lỗi lưu</span>}
        </span>
      </div>
      <div ref={wrap}>
      {showDescription && !seg.excluded && (
      <Textarea
        aria-label={`Mô tả đoạn ${seg.idx}`}
        value={text}
        rows={2}
        readOnly={readOnly}
        placeholder="Chưa có mô tả"
        className="min-h-12 resize-none"
        onFocus={() => onFocusSeg(seg)}
        onBlur={() => void flushRef.current()}
        onChange={(e) => onChange(e.target.value)}
      />
      )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
        <Button type="button" size="xs" variant="outline" disabled={structuralDisabled || isLast} onClick={act(onMerge)}>Gộp với đoạn sau</Button>
        <Button type="button" size="xs" variant="outline" disabled={structuralDisabled} onClick={act(onSplit)}>Tách tại playhead</Button>
        <Button type="button" size="xs" variant="outline" disabled={structuralDisabled || isFirst} onClick={act(onSetStart)}>Đặt bắt đầu = playhead</Button>
        <Button type="button" size="icon-xs" variant="outline" aria-label="Lùi bắt đầu 0,1 giây" disabled={structuralDisabled || isFirst} onClick={act((x) => onNudge(x, -0.1))}><ChevronLeftIcon /></Button>
        <Button type="button" size="icon-xs" variant="outline" aria-label="Tiến bắt đầu 0,1 giây" disabled={structuralDisabled || isFirst} onClick={act((x) => onNudge(x, 0.1))}><ChevronRightIcon /></Button>
        {showDescription && !seg.excluded && <Button type="button" size="xs" variant="secondary" disabled={describeDisabled} onClick={act(onRegenerate)}>Mô tả lại đoạn này</Button>}
        <Button type="button" size="xs" variant="outline" disabled={structuralDisabled} onClick={act(onToggleExcluded)}>{seg.excluded ? 'Khôi phục đoạn' : 'Loại bỏ đoạn'}</Button>
      </div>
    </div>
  );
}

export const SegmentRow = memo(SegmentRowImpl);
