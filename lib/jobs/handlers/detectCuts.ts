import { query, tx } from '@/db/client';
import { logActivity } from '@/lib/activity';
import type { SessionUser } from '@/lib/auth/types';
import { detectScenes as realDetectScenes, snapGuessesPreservingCount } from '@/lib/ffmpeg/scenes';
import { getPool, type GeminiPool } from '@/lib/gemini/pool';
import { registerHandler, type JobHandler } from '@/lib/jobs/queue';
import { writeSegments } from '@/lib/segments/apply';
import { proposeNumberedStarts as realPropose } from '@/lib/segments/propose';
import { fromBoundaries } from '@/lib/segments/rules';
import { getValidatedSetting } from '@/lib/settings';
import { invalidateNumbered } from '@/lib/storage';

export type DetectCutsDeps = {
  getPool?: () => Pick<GeminiPool, 'generate'>;
  detectScenes?: typeof realDetectScenes;
  propose?: typeof realPropose;
};

type ProjectRow = { owner_id: number | string; mode: 'numbered' | 'raw'; proxy_path: string | null; duration_sec: number | string | null };

export function createDetectCutsHandler(deps: DetectCutsDeps = {}): JobHandler {
  const detect = deps.detectScenes ?? realDetectScenes;
  const propose = deps.propose ?? realPropose;
  const poolOf = deps.getPool ?? getPool;
  const run: JobHandler = async (job, setProgress) => {
    const id = job.project_id!;
    const [p] = await query<ProjectRow>('SELECT owner_id, mode, proxy_path, duration_sec FROM projects WHERE id = $1', [id]);
    if (!p) throw new Error('project not found');
    if (!p.proxy_path || p.duration_sec === null) throw new Error('project has no proxy video yet');
    const ownerId = Number(p.owner_id);
    const duration = Number(p.duration_sec);
    const owner = { id: ownerId } as SessionUser;

    await setProgress(0);
    const threshold = await getValidatedSetting('sceneThreshold');
    const cuts = await detect(p.proxy_path, threshold);
    await setProgress(50);

    let starts = cuts;
    let fallback = false;
    let geminiCount: number | undefined;
    let segs = fromBoundaries(cuts, duration);
    if (p.mode === 'numbered') {
      try {
        const model = await getValidatedSetting('geminiModel');
        const proposed = await propose(
          { localPath: p.proxy_path },
          { pool: poolOf(), userId: ownerId, projectId: id, durationSec: duration, model },
        );
        // Segment 1 always begins at the start of the video; the rest snap to the nearest scene cut
        // within a tight 0.5 s window so the stored start_sec stays close to what Gemini actually
        // observed as the segment boundary (wider windows caused comment/timestamp drift).
        starts = [0, ...snapGuessesPreservingCount(proposed.slice(1), cuts, 0.5, duration)];
        const numbered = fromBoundaries(starts, duration);
        if (numbered.length !== proposed.length) {
          fallback = true;
          starts = cuts;
          await logActivity(owner, 'project.detect_cuts_fallback', String(id), {
            reason: 'count_mismatch',
            geminiCount: proposed.length,
            segmentCount: numbered.length,
          });
        } else {
          geminiCount = proposed.length;
          segs = numbered;
        }
      } catch (e) {
        fallback = true;
        starts = cuts;
        await logActivity(owner, 'project.detect_cuts_fallback', String(id), { error: e instanceof Error ? e.message : String(e) });
      }
    }
    if (fallback || p.mode !== 'numbered') segs = fromBoundaries(starts, duration);
    await setProgress(80);

    await tx(async (q) => {
      const [{ n }] = await q<{ n: number | string }>(
        "SELECT count(*) AS n FROM segments WHERE project_id = $1 AND btrim(coalesce(description, '')) <> ''",
        [id],
      );
      if (Number(n) > 0) throw new Error('segments already exist');
      await writeSegments(q, id, segs);
      await q("UPDATE projects SET status = 'ready_for_edit', updated_at = now() WHERE id = $1", [id]);
    });
    await invalidateNumbered(id);
    await logActivity(owner, 'project.detect_cuts', String(id), { mode: p.mode, segmentCount: segs.length, ...(geminiCount !== undefined ? { geminiCount } : {}), fallback });
    await setProgress(100);
  };
  return async (job, setProgress) => {
    if (job.project_id == null) throw new Error('detect_cuts job needs a project');
    try {
      await run(job, setProgress);
    } catch (e) {
      // Like the proxy handler: never leave the project spinning in ready_for_cuts. Guarded so a newer
      // status (e.g. a concurrent recovery) is not overwritten.
      await query("UPDATE projects SET status = 'failed', updated_at = now() WHERE id = $1 AND status = 'ready_for_cuts'", [job.project_id]).catch(
        (err) => console.error('detect_cuts: could not mark project failed', err),
      );
      throw e;
    }
  };
}

export const detectCutsHandler = createDetectCutsHandler();
registerHandler('detect_cuts', detectCutsHandler);
