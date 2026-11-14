import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { getConfig } from '@/lib/config';

/**
 * Binary resolution order (production installs a system ffmpeg with libass, see docs/DEPLOY.md):
 *   1. FFMPEG_PATH / FFPROBE_PATH
 *   2. `ffmpeg` / `ffprobe` found on PATH (probed once with `-version`, cached)
 *   3. ffmpeg-static / ffprobe-static: devDependencies, a development fallback only. They are loaded
 *      lazily so a production install without dev dependencies (`npm ci --omit=dev`) still works.
 */

type Name = 'ffmpeg' | 'ffprobe';
type SpawnLike = (cmd: string, args: string[], opts: object) => { status: number | null; error?: Error };

export function resolveBinary(
  name: Name,
  deps: { configured?: string; onPath: (name: Name) => boolean; staticPath: string | null },
): string {
  if (deps.configured) return deps.configured;
  if (deps.onPath(name)) return name;
  return deps.staticPath ?? name;
}

/** `(name) => found on PATH`, decided by spawning `<name> -version` once per name. */
export function createPathProbe(spawn: SpawnLike = spawnSync as unknown as SpawnLike): (name: Name) => boolean {
  const cache = new Map<string, boolean>();
  return (name) => {
    let found = cache.get(name);
    if (found === undefined) {
      const r = spawn(name, ['-version'], { stdio: 'ignore', timeout: 10_000 });
      found = !r.error && r.status === 0;
      cache.set(name, found);
    }
    return found;
  };
}

const onPath = createPathProbe();
const req = createRequire(import.meta.url);

function staticPath(name: Name): string | null {
  try {
    if (name === 'ffmpeg') return (req('ffmpeg-static') as string | null) ?? null;
    return (req('ffprobe-static') as { path?: string } | undefined)?.path ?? null;
  } catch {
    return null; // not installed (production without dev dependencies)
  }
}

function cfg() {
  try {
    return getConfig();
  } catch {
    return { ffmpegPath: process.env.FFMPEG_PATH || undefined, ffprobePath: process.env.FFPROBE_PATH || undefined };
  }
}

/** ffmpeg binary: FFMPEG_PATH, else `ffmpeg` on PATH, else the ffmpeg-static binary (dev fallback). */
export function ffmpegBin(): string {
  return resolveBinary('ffmpeg', { configured: cfg().ffmpegPath, onPath, staticPath: staticPath('ffmpeg') });
}

/** ffprobe binary: FFPROBE_PATH, else `ffprobe` on PATH, else the ffprobe-static binary (dev fallback). */
export function ffprobeBin(): string {
  return resolveBinary('ffprobe', { configured: cfg().ffprobePath, onPath, staticPath: staticPath('ffprobe') });
}
