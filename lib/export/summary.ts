export type ExportWarning = { idx: number; code: 'PROBLEMS' | 'COMMENTS_STALE' | 'EMPTY_DESCRIPTION' };

export type SegmentState = {
  idx: number;
  description: string;
  commentsStale: boolean;
  /** The selected option's problems, or null when no option is selected. */
  selectedProblems: string[] | null;
};

/** Missing selections and non-blocking warnings, in idx order. Shared by the server and the panel. */
export function analyzeSegments(segs: SegmentState[]): { missing: number[]; warnings: ExportWarning[] } {
  const ordered = [...segs].sort((a, b) => a.idx - b.idx);
  const missing: number[] = [];
  const warnings: ExportWarning[] = [];
  for (const s of ordered) {
    if (s.selectedProblems === null) missing.push(s.idx);
    else if (s.selectedProblems.length > 0) warnings.push({ idx: s.idx, code: 'PROBLEMS' });
    if (s.commentsStale) warnings.push({ idx: s.idx, code: 'COMMENTS_STALE' });
    if (s.description.trim() === '') warnings.push({ idx: s.idx, code: 'EMPTY_DESCRIPTION' });
  }
  return { missing, warnings };
}
