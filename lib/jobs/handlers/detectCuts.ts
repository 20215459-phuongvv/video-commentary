import { query, tx } from '@/db/client';
import { logActivity } from '@/lib/activity';
import type { SessionUser } from '@/lib/auth/types';
import { readBurnedNumbers as realReadNumbers } from '@/lib/ffmpeg/numberOcr';
import { detectScenes as realDetectScenes } from '@/lib/ffmpeg/scenes';
import { registerHandler, type JobHandler } from '@/lib/jobs/queue';
import { writeSegments } from '@/lib/segments/apply';
import { buildNumberedSegments, type NumberedSeg } from '@/lib/segments/numbered';
import { fromBoundaries } from '@/lib/segments/rules';
import { getValidatedSetting } from '@/lib/settings';
import { invalidateNumbered } from '@/lib/storage';

export type DetectCutsDeps = {
  detectScenes?: typeof realDetectScenes;
  readNumbers?: typeof realReadNumbers;
};

type ProjectRow = { owner_id: number | string; mode: 'numbered' | 'raw'; proxy_path: string | null; duration_sec: number | string | null };

export function createDetectCutsHandler(deps: DetectCutsDeps = {}): JobHandler {
  const detect = deps.detectScenes ?? realDetectScenes;
  const readNumbers = deps.readNumbers ?? realReadNumbers;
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

    let numbered: NumberedSeg[] | null = null;
    let numberCount: number | undefined;
    let fallback = false;
    if (p.mode === 'numbered') {
      // The numbers burned into the video (any corner) define the segments; no Gemini call here.
      try {
        let lastPct = 0;
        const hits = await readNumbers(p.proxy_path, {
          userId: ownerId,
          durationSec: duration,
          onProgress: (pct) => {
            if (pct - lastPct < 5) return;
            lastPct = pct;
            void setProgress(50 + Math.round(pct * 0.3)).catch(() => {});
          },
          debug: process.env.OCR_DEBUG === '1',
        });
        console.log(`[detect_cuts] project=${id} OCR hits (${hits.length}):`, JSON.stringify(hits));
        // Gemini returns accurate timestamps — no need to snap to scene cuts.
        // Pass empty cuts so buildNumberedSegments uses hit timestamps as-is.
        numbered = buildNumberedSegments(hits, [], duration);
        console.log(`[detect_cuts] project=${id} buildNumberedSegments result: ${numbered ? numbered.length + ' segs' : 'null (fallback)'}`);
        if (numbered) console.log(`[detect_cuts] project=${id} segment starts:`, JSON.stringify(numbered.map(s => ({ idx: s.idx, label: s.label, start: s.startSec, end: s.endSec, excluded: s.excluded }))));
        if (numbered) numberCount = hits.length;
        else {
          fallback = true;
          await logActivity(owner, 'project.detect_cuts_fallback', String(id), { reason: hits.length ? 'count_mismatch' : 'no_numbers', hitCount: hits.length });
        }
      } catch (e) {
        fallback = true;
        await logActivity(owner, 'project.detect_cuts_fallback', String(id), { error: e instanceof Error ? e.message : String(e) });
      }
    }
    const segs = numbered ?? fromBoundaries(cuts, duration);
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
    await logActivity(owner, 'project.detect_cuts', String(id), { mode: p.mode, segmentCount: segs.length, ...(numberCount !== undefined ? { numberCount } : {}), fallback });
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
