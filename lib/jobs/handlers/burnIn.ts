import path from 'node:path';
import { query } from '@/db/client';
import { logActivity } from '@/lib/activity';
import type { SessionUser } from '@/lib/auth/types';
import { renderNumbered } from '@/lib/ffmpeg/burnIn';
import { registerHandler, type JobHandler } from '@/lib/jobs/queue';
import { loadSegments } from '@/lib/segments/apply';
import { getValidatedSetting } from '@/lib/settings';
import { projectDir } from '@/lib/storage';

type ProjectRow = { owner_id: number | string; source_path: string | null };

export const burnInHandler: JobHandler = async (job, setProgress) => {
  if (job.project_id == null) throw new Error('burn_in job needs a project');
  const id = job.project_id;
  const [p] = await query<ProjectRow>('SELECT owner_id, source_path FROM projects WHERE id = $1', [id]);
  if (!p) throw new Error('project not found');
  if (!p.source_path) throw new Error('project has no source video');
  const segs = (await loadSegments(query, id)).filter((s) => !s.excluded);
  if (!segs.length) throw new Error('project has no segments');
  const showSec = await getValidatedSetting('burnInSeconds');
  const dest = path.join(projectDir(id), 'numbered.mp4');

  await setProgress(0);
  let lastPct = 0;
  const pending: Promise<void>[] = [];
  await renderNumbered(p.source_path, dest, segs, showSec, (pct) => {
    if (pct - lastPct >= 5) {
      lastPct = pct;
      pending.push(setProgress(pct).catch(() => {}));
    }
  });
  await Promise.all(pending);
  await query('UPDATE projects SET numbered_path = $2, updated_at = now() WHERE id = $1', [id, dest]);
  await logActivity({ id: Number(p.owner_id) } as SessionUser, 'project.burn_in', String(id), { segmentCount: segs.length, showSec });
  await setProgress(100);
};

registerHandler('burn_in', burnInHandler);
