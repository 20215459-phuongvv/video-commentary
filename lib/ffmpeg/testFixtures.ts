import { spawnSync } from 'node:child_process';
import { ffmpegBin } from './binaries';

/** Three 2 s solid-colour clips (black, white, black; high luma contrast so the scene score clears 0.3) joined: cuts at 2 s and 4 s. */
export function genThreeClips(out: string) {
  const src = (c: string) => ['-f', 'lavfi', '-i', `color=c=${c}:size=160x120:rate=10:duration=2`];
  const args = ['-y', ...src('black'), ...src('white'), ...src('black'), '-filter_complex', 'concat=n=3:v=1:a=0', '-pix_fmt', 'yuv420p', out];
  const r = spawnSync(ffmpegBin(), args);
  if (r.status !== 0) throw new Error(String(r.stderr));
}
