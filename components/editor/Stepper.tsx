'use client';
import { cn } from '@/lib/utils';
import type { EditorSeg } from '@/hooks/useSegments';

export const STEPS = [
  { n: 1, label: 'Tải lên & đánh số' },
  { n: 2, label: 'Mô tả' },
  { n: 3, label: 'Bình luận' },
  { n: 4, label: 'Xuất Excel' },
] as const;

/** Step 3 needs every segment described and no describe run in progress. */
export function commentStepEnabled(all: Pick<EditorSeg, 'description' | 'excluded'>[], status: string): boolean {
  const segments = all.filter((s) => !s.excluded);
  return segments.length > 0 && status !== 'describing' && segments.every((s) => s.description.trim() !== '');
}

/** Step 4 needs a selected comment option in every segment and no comment job running. */
export function exportStepEnabled(segments: { options: { selected: boolean }[] }[], commentBusy: boolean): boolean {
  return !commentBusy && segments.length > 0 && segments.every((s) => s.options.some((o) => o.selected));
}

export function Stepper({ active, onSelect, commentEnabled, exportEnabled }: {
  active: number;
  onSelect: (n: number) => void;
  commentEnabled: boolean;
  exportEnabled: boolean;
}) {
  const enabled = (n: number) => (n === 3 ? commentEnabled : n === 4 ? exportEnabled : true);
  return (
    <nav aria-label="Các bước" className="flex flex-wrap gap-2">
      {STEPS.map((s) => {
        const ok = enabled(s.n);
        return (
          <button
            key={s.n}
            type="button"
            data-step={s.n}
            disabled={!ok}
            aria-current={active === s.n ? 'step' : undefined}
            onClick={() => onSelect(s.n)}
            className={cn(
              'flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50',
              active === s.n ? 'border-primary bg-primary/10 font-medium' : 'bg-background hover:bg-muted',
            )}
          >
            <span className={cn('flex size-5 items-center justify-center rounded-full text-xs', active === s.n ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')}>{s.n}</span>
            {s.label}
          </button>
        );
      })}
    </nav>
  );
}
