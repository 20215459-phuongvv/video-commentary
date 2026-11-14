'use client';
import { memo, useMemo } from 'react';
import { analyzeSegments, type ExportWarning } from '@/lib/export/summary';
import type { OptionSegment } from '@/hooks/useOptions';

const WARNING_TEXT: Record<ExportWarning['code'], (n: number) => string> = {
  PROBLEMS: (n) => `${n} phương án đã chọn còn cảnh báo`,
  COMMENTS_STALE: (n) => `${n} đoạn có bình luận cần tạo lại`,
  EMPTY_DESCRIPTION: (n) => `${n} đoạn chưa có mô tả`,
};
const CODES = ['PROBLEMS', 'COMMENTS_STALE', 'EMPTY_DESCRIPTION'] as const;

function ExportPanelImpl({ projectId, segments, onGoToComment }: {
  projectId: number;
  segments: OptionSegment[];
  /** Switches to step 3 and focuses the segment. */
  onGoToComment: (idx: number) => void;
}) {
  // Derived from the shared options state; the server's 409 stays the source of truth at download time.
  const { missing, warnings } = useMemo(
    () => analyzeSegments(segments.map((s) => {
      const sel = s.options.find((o) => o.selected);
      return { idx: s.idx, description: s.description, commentsStale: s.commentsStale, selectedProblems: sel ? sel.problems : null };
    })),
    [segments],
  );
  const total = segments.length;
  const ready = total > 0 && missing.length === 0;
  const btn = 'inline-flex h-8 items-center rounded-lg px-3 text-sm font-medium';

  return (
    <div className="space-y-4 rounded-lg border bg-background p-5">
      <p className="text-sm font-medium">Đã chọn {total - missing.length}/{total} đoạn</p>

      {missing.length > 0 && (
        <div className="space-y-2">
          <p className="text-sm text-destructive">Các đoạn chưa chọn bình luận:</p>
          <div className="flex flex-wrap gap-1.5">
            {missing.map((idx) => (
              <button
                key={idx}
                type="button"
                data-missing
                aria-label={`Đi tới đoạn ${idx}`}
                className="rounded-full border border-destructive/40 px-2.5 py-0.5 text-xs text-destructive hover:bg-destructive/10"
                onClick={() => onGoToComment(idx)}
              >
                {idx}
              </button>
            ))}
          </div>
        </div>
      )}

      {warnings.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-sm text-amber-700 dark:text-amber-400">
          {CODES.map((code) => {
            const idxs = [...new Set(warnings.filter((w) => w.code === code).map((w) => w.idx))];
            return idxs.length ? <li key={code}>{WARNING_TEXT[code](idxs.length)} (đoạn {idxs.join(', ')})</li> : null;
          })}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {ready ? (
          <a className={`${btn} bg-primary text-primary-foreground hover:bg-primary/80`} href={`/api/projects/${projectId}/export`} download>
            Tải file Excel
          </a>
        ) : (
          <button type="button" data-testid="download" aria-disabled="true" disabled className={`${btn} cursor-not-allowed bg-muted text-muted-foreground opacity-60`}>
            Tải file Excel
          </button>
        )}
        <p className="text-xs text-muted-foreground">Cảnh báo không chặn việc xuất file.</p>
      </div>
    </div>
  );
}

export const ExportPanel = memo(ExportPanelImpl);
