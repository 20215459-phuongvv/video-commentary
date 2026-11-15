import { query } from '@/db/client';
import { logActivity } from '@/lib/activity';
import type { SessionUser } from '@/lib/auth/types';
import { registerHandler, type JobHandler } from '@/lib/jobs/queue';
import { runDescribe, type DescribeDeps } from '@/lib/steps/describe';

export function createDescribeHandler(deps: DescribeDeps = {}): JobHandler {
  return async (job, setProgress) => {
    if (job.project_id == null) throw new Error('describe job needs a project');
    const id = job.project_id;
    const [p] = await query<{ owner_id: number | string }>('SELECT owner_id FROM projects WHERE id = $1', [id]);
    if (!p) throw new Error('project not found');
    const payload = (job.payload ?? {}) as { onlySegmentIdx?: number; overwriteEdited?: boolean };
    await setProgress(0);
    const r = await runDescribe(id, { onlySegmentIdx: payload.onlySegmentIdx, overwriteEdited: payload.overwriteEdited }, { onProgress: setProgress, ...deps });
    await logActivity({ id: Number(p.owner_id) } as SessionUser, 'project.describe', String(id), {
      saved: r.saved,
      skipped: r.skipped,
      flagged: r.flagged,
      warnings: r.flagged,
    });
    await setProgress(100);
  };
}

export const describeHandler = createDescribeHandler();
registerHandler('describe', describeHandler);
