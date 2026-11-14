import path from 'node:path';
import { query } from '@/db/client';
import { makeProxy as realMakeProxy } from '@/lib/ffmpeg/proxy';
import { enqueue, registerHandler, type JobHandler } from '@/lib/jobs/queue';
import { projectDir, sourceFile } from '@/lib/storage';

export type ProxyDeps = { makeProxy?: typeof realMakeProxy };

export function createProxyHandler(deps: ProxyDeps = {}): JobHandler {
  const makeProxy = deps.makeProxy ?? realMakeProxy;
  return async (job, setProgress) => {
    if (job.project_id == null) throw new Error('proxy job needs a project');
    const id = job.project_id;
    try {
      await setProgress(0);
      const src = await sourceFile(id);
      if (!src) throw new Error('source file not found');
      const dest = path.join(projectDir(id), 'proxy.mp4');
      let lastPct = 0;
      const pending: Promise<void>[] = [];
      const { durationSec } = await makeProxy(src, dest, (pct) => {
        if (pct - lastPct >= 5) {
          lastPct = pct;
          pending.push(setProgress(pct).catch(() => {}));
        }
      });
      await Promise.all(pending);
      await query("UPDATE projects SET proxy_path = $2, duration_sec = $3, status = 'ready_for_cuts', updated_at = now() WHERE id = $1", [id, dest, durationSec]);
      await setProgress(100);
      await enqueue('detect_cuts', id, {});
    } catch (e) {
      await query("UPDATE projects SET status = 'failed', updated_at = now() WHERE id = $1", [id]);
      throw e;
    }
  };
}

export const proxyHandler = createProxyHandler();

registerHandler('proxy', proxyHandler);
