'use client';
import { useSyncExternalStore } from 'react';
import type { Playhead } from './playhead';
import { cn } from '@/lib/utils';
import { formatRange } from '@/lib/format/time';
import type { EditorSeg } from '@/hooks/useSegments';

export function Timeline({ segments, durationSec, playhead, focusedIdx, onSelect }: {
  segments: EditorSeg[];
  durationSec: number;
  playhead: Playhead;
  focusedIdx: number | null;
  onSelect: (seg: EditorSeg) => void;
}) {
  const currentTime = useSyncExternalStore(playhead.subscribe, playhead.get, () => 0);
  const total = durationSec > 0 ? durationSec : 1;
  const pct = Math.min(100, Math.max(0, (currentTime / total) * 100));
  return (
    <div className="relative flex h-10 w-full overflow-hidden rounded-md border bg-muted" role="group" aria-label="Dòng thời gian các đoạn">
      {segments.map((s) => (
        <button
          key={s.id}
          type="button"
          data-timeline-block={s.idx}
          title={`#${s.idx} ${formatRange(s.startSec, s.endSec)}`}
          aria-label={`Đoạn ${s.idx}, ${formatRange(s.startSec, s.endSec)}`}
          onClick={() => onSelect(s)}
          style={{ width: `${((s.endSec - s.startSec) / total) * 100}%` }}
          className={cn(
            'min-w-px truncate border-r border-background/70 px-0.5 text-[10px] transition-colors',
            focusedIdx === s.idx ? 'bg-primary text-primary-foreground' : 'bg-primary/20 hover:bg-primary/40',
            s.excluded && 'opacity-40',
          )}
        >
          {s.label ?? (s.excluded ? '–' : s.idx)}
        </button>
      ))}
      <div data-playhead className="pointer-events-none absolute inset-y-0 w-0.5 bg-red-500" style={{ left: `${pct}%` }} />
    </div>
  );
}
