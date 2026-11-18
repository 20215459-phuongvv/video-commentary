import { query } from '@/db/client';
import type { ExportRow } from './excel';
import { analyzeSegments, type ExportWarning } from './summary';

export type { ExportWarning };

type Row = {
  idx: number;
  start_sec: number | string;
  end_sec: number | string;
  description: string | null;
  comments_stale: boolean;
  has_sel: boolean;
  text_vi: string | null;
  text_es: string | null;
  text_pt: string | null;
  problems: string[] | null;
};

/** One export row per segment that has a selected option, plus the segment numbers lacking one and non-blocking warnings. */
export async function loadExportRows(projectId: number): Promise<{ rows: ExportRow[]; missing: number[]; warnings: ExportWarning[] }> {
  const data = await query<Row>(
    `SELECT s.idx, s.start_sec, s.end_sec, s.description, s.comments_stale,
            o.id IS NOT NULL AS has_sel, o.text_vi, o.text_es, o.text_pt, o.problems
       FROM segments s
       LEFT JOIN LATERAL (SELECT * FROM comment_options c WHERE c.segment_id = s.id AND c.selected ORDER BY c.option_no LIMIT 1) o ON true
      WHERE s.project_id = $1 AND NOT s.excluded ORDER BY s.idx`,
    [projectId],
  );
  const rows: ExportRow[] = data
    .filter((r) => r.has_sel)
    .map((r) => ({
      startSec: Number(r.start_sec),
      endSec: Number(r.end_sec),
      description: r.description ?? '',
      vi: r.text_vi ?? '',
      es: r.text_es ?? '',
      pt: r.text_pt ?? '',
    }));
  const { missing, warnings } = analyzeSegments(
    data.map((r) => ({
      idx: Number(r.idx),
      description: r.description ?? '',
      commentsStale: r.comments_stale,
      selectedProblems: r.has_sel ? r.problems ?? [] : null,
    })),
  );
  return { rows, missing, warnings };
}
