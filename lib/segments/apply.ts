import { z } from 'zod';
import { tx, type Query } from '@/db/client';
import { HttpError } from '@/lib/http';
import { invalidateNumbered } from '@/lib/storage';
import { fromBoundaries, mergeWithNext, setStart, split, type Seg } from './rules';

export const SegmentOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('merge'), idx: z.number().int().min(1), expect: z.object({ startSec: z.number().finite(), endSec: z.number().finite() }) }),
  z.object({ op: z.literal('split'), idx: z.number().int().min(1), atSec: z.number().finite(), expect: z.object({ startSec: z.number().finite(), endSec: z.number().finite() }) }),
  z.object({ op: z.literal('setStart'), idx: z.number().int().min(1), startSec: z.number().finite(), expect: z.object({ startSec: z.number().finite(), endSec: z.number().finite() }) }),
  z.object({ op: z.literal('replaceAll'), starts: z.array(z.number().finite()).max(5000), confirm: z.boolean().optional() }),
  z.object({ op: z.literal('setExcluded'), idx: z.number().int().min(1), excluded: z.boolean(), expect: z.object({ startSec: z.number().finite(), endSec: z.number().finite() }) }),
]);
export type SegmentOpInput = z.infer<typeof SegmentOp>;

/** `label`: number burned into the video (null if unknown); `excluded`: left out of describe/comment/export. */
export type SegmentRow = Seg & { id: number; label: number | null; excluded: boolean };
/** Segment as written by `writeSegments`; label/excluded default to null/false. */
export type NewSeg = Seg & { label?: number | null; excluded?: boolean };

/** Test seam: runs inside the op's transaction between its read and its write. */
export const testHooks: { afterRead?: (q: Query) => Promise<void> } = {};

type DbRow = { id: number; idx: number; start_sec: number | string; end_sec: number | string; description: string | null; description_edited: boolean; stale: boolean; label: number | null; excluded: boolean };
const toRow = (r: DbRow): SegmentRow => ({
  id: Number(r.id),
  idx: Number(r.idx),
  startSec: Number(r.start_sec),
  endSec: Number(r.end_sec),
  description: r.description ?? '',
  descriptionEdited: r.description_edited,
  stale: r.stale,
  label: r.label === null ? null : Number(r.label),
  excluded: r.excluded,
});

export async function loadSegments(q: Query, projectId: number): Promise<SegmentRow[]> {
  const rows = await q<DbRow>(
    'SELECT id, idx, start_sec, end_sec, description, description_edited, stale, label, excluded FROM segments WHERE project_id = $1 ORDER BY idx',
    [projectId],
  );
  return rows.map(toRow);
}

/**
 * Applies one editing op to a project's segments in a single transaction.
 * `replaceAll` is destructive: all segments and their comment options are removed,
 * so it needs `confirm: true` when any description or comment option exists.
 * Returns the rows after the change.
 */
export async function applySegmentOp(projectId: number, op: SegmentOpInput): Promise<SegmentRow[]> {
  try {
    const rows = await tx(async (q) => {
      const proj = await q<{ duration_sec: number | string | null }>('SELECT duration_sec FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
      if (!proj.length) throw new HttpError(404, 'Project not found');
      if (proj[0].duration_sec === null) throw new HttpError(400, 'Project duration is not known yet');
      const duration = Number(proj[0].duration_sec);
      const old = await loadSegments(q, projectId);
      await testHooks.afterRead?.(q);

      // next[i] pairs with ids[i]: the existing row it continues, or null for a new row.
      let next: Seg[];
      let ids: (number | null)[] = old.map((s) => s.id);
      let removed: number[] = [];
      if (op.op !== 'replaceAll') {
        // Guard against stale indices (double click, concurrent edit): the client's view of the target must match.
        const cur = old.find((s) => s.idx === op.idx);
        const tol = 0.0005;
        if (!cur || Math.abs(cur.startSec - op.expect.startSec) > tol || Math.abs(cur.endSec - op.expect.endSec) > tol) {
          throw new HttpError(409, 'Segments changed, reload', 'STALE');
        }
      }
      if (op.op === 'replaceAll') {
        const [{ n }] = await q<{ n: number | string }>(
          'SELECT count(*) AS n FROM comment_options WHERE segment_id IN (SELECT id FROM segments WHERE project_id = $1)',
          [projectId],
        );
        if (!op.confirm && (old.some((s) => s.description.trim() !== '') || Number(n) > 0)) {
          throw new HttpError(409, 'Replacing all segments discards existing descriptions and comments; confirmation is needed (confirm: true)', 'CONFIRM_REQUIRED');
        }
        next = fromBoundaries(op.starts, duration);
        removed = old.map((s) => s.id);
        ids = next.map(() => null);
      } else if (op.op === 'merge') {
        next = mergeWithNext(old, op.idx);
        const i = old.findIndex((s) => s.idx === op.idx);
        removed = [old[i + 1].id];
        ids.splice(i + 1, 1);
      } else if (op.op === 'split') {
        next = split(old, op.idx, op.atSec);
        ids.splice(old.findIndex((s) => s.idx === op.idx) + 1, 0, null);
      } else if (op.op === 'setExcluded') {
        next = old; // ranges unchanged; only the flag is written below
      } else {
        next = setStart(old, op.idx, op.startSec, duration);
      }

      if (removed.length) await q('DELETE FROM segments WHERE id = ANY($1::bigint[])', [removed]);
      // UNIQUE(project_id, idx): park the survivors on negative idx so renumbering never collides.
      await q('UPDATE segments SET idx = -idx WHERE project_id = $1', [projectId]);
      for (let i = 0; i < next.length; i++) {
        const s = next[i];
        const id = ids[i];
        if (id === null) {
          await q(
            'INSERT INTO segments (project_id, idx, start_sec, end_sec, description, description_edited, stale, comments_stale) VALUES ($1,$2,$3,$4,$5,$6,$7,$7)',
            [projectId, s.idx, s.startSec, s.endSec, s.description, s.descriptionEdited, s.stale],
          );
        } else {
          // Text columns are written only when the op changed them, so a concurrent text edit is never overwritten by the snapshot.
          const prev = old.find((o) => o.id === id)!;
          await q('UPDATE segments SET idx = $2, start_sec = $3, end_sec = $4 WHERE id = $1', [id, s.idx, s.startSec, s.endSec]);
          if (prev.description !== s.description || prev.descriptionEdited !== s.descriptionEdited) {
            await q('UPDATE segments SET description = $2, description_edited = $3 WHERE id = $1', [id, s.description, s.descriptionEdited]);
          }
          if (prev.stale !== s.stale) await q('UPDATE segments SET stale = $2 WHERE id = $1', [id, s.stale]);
          // The op made this segment stale (or changed an already stale one): its comments are outdated too.
          if (s.stale && (!prev.stale || prev.startSec !== s.startSec || prev.endSec !== s.endSec)) {
            await q('UPDATE segments SET comments_stale = true WHERE id = $1', [id]);
          }
        }
      }
      if (op.op === 'setExcluded') {
        await q('UPDATE segments SET excluded = $3 WHERE project_id = $1 AND idx = $2', [projectId, op.idx, op.excluded]);
      }
      return loadSegments(q, projectId);
    });
    // Ranges/numbering changed: the burned-in video is outdated (after commit, best effort).
    await invalidateNumbered(projectId);
    return rows;
  } catch (e) {
    if (e instanceof RangeError) throw new HttpError(422, e.message);
    throw e;
  }
}

export const OP_ACTION = { merge: 'segments.merge', split: 'segments.split', setStart: 'segments.set_start', replaceAll: 'segments.replace_all', setExcluded: 'segments.set_excluded' } as const;

/** Replaces all of a project's segments with `segs` (rows are inserted as given). Call inside a transaction. */
export async function writeSegments(q: Query, projectId: number, segs: NewSeg[]): Promise<void> {
  await q('DELETE FROM segments WHERE project_id = $1', [projectId]);
  for (const s of segs) {
    await q(
      'INSERT INTO segments (project_id, idx, start_sec, end_sec, description, description_edited, stale, comments_stale, label, excluded) VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9)',
      [projectId, s.idx, s.startSec, s.endSec, s.description, s.descriptionEdited, s.stale, s.label ?? null, s.excluded ?? false],
    );
  }
}
