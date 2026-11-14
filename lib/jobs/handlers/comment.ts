import { query } from '@/db/client';
import { logActivity } from '@/lib/activity';
import type { SessionUser } from '@/lib/auth/types';
import { registerHandler, type JobHandler } from '@/lib/jobs/queue';
import { runComment, type CommentDeps } from '@/lib/steps/comment';

export function createCommentHandler(deps: CommentDeps = {}): JobHandler {
  return async (job, setProgress) => {
    if (job.project_id == null) throw new Error('comment job needs a project');
    const id = job.project_id;
    const [p] = await query<{ owner_id: number | string }>('SELECT owner_id FROM projects WHERE id = $1', [id]);
    if (!p) throw new Error('project not found');
    const payload = (job.payload ?? {}) as { onlySegmentIdx?: number; force?: boolean };
    await setProgress(0);
    const r = await runComment(id, { onlySegmentIdx: payload.onlySegmentIdx, force: payload.force }, { onProgress: setProgress, ...deps });
    // Counts only; comment texts are never logged.
    await logActivity({ id: Number(p.owner_id) } as SessionUser, 'project.comment', String(id), {
      generated: r.generated,
      skippedEmpty: r.skippedEmpty,
      retried: r.retried,
      problems: r.problems,
      failedSegments: r.failedSegments,
      partialSegments: r.partialSegments,
    });
    await setProgress(100);
  };
}

export const commentHandler = createCommentHandler();
registerHandler('comment', commentHandler);
