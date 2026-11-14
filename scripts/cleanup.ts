// Delete old project video files. Usage: npm run cleanup -- --days 30 [--yes]
//
// "Old" = projects.updated_at older than N days. updated_at is bumped on upload, processing, describe and
// comment steps (not on every segment edit), so it approximates "last pipeline activity".
// DRY-RUN BY DEFAULT: without --yes nothing is deleted. Database rows are never deleted; only the files under
// DATA_DIR/<projectId>/ (source.*, proxy.mp4, numbered.mp4, chunks/, *.tmp, upload.json) are removed and the
// source_path/proxy_path/numbered_path columns are set to NULL. Nothing outside DATA_DIR is ever touched.
import { lstat, readdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { closeDb, query } from '../db/client';
import { getConfig } from '../lib/config';

export type CleanupArgs = { days: number; yes: boolean };
export type CleanupReport = { dryRun: boolean; projects: number; files: number; bytes: number; refused: number; lines: string[] };

export function parseArgs(argv: string[]): CleanupArgs {
  let days: number | undefined;
  let yes = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--yes') yes = true;
    else if (a === '--days') {
      const v = argv[++i];
      if (v === undefined || !/^\d+$/.test(v) || Number(v) < 1) throw new Error('--days must be an integer >= 1');
      days = Number(v);
    } else throw new Error(`Unknown argument: ${a}`);
  }
  if (days === undefined) throw new Error('--days is required (integer >= 1)');
  return { days, yes };
}

const TARGET = /^(source\.[a-z0-9]+|proxy\.mp4|numbered\.mp4|upload\.json|.*\.tmp)$/i;
const inside = (root: string, p: string) => p === root || p.startsWith(root + path.sep);

async function sizeOf(p: string): Promise<{ files: number; bytes: number }> {
  const st = await lstat(p);
  if (!st.isDirectory()) return { files: 1, bytes: st.size };
  let files = 0;
  let bytes = 0;
  for (const n of await readdir(p)) {
    const s = await sizeOf(path.join(p, n));
    files += s.files;
    bytes += s.bytes;
  }
  return { files, bytes };
}

export async function runCleanup({ days, yes }: CleanupArgs): Promise<CleanupReport> {
  const dataRoot = path.resolve(getConfig().dataDir);
  let realRoot: string;
  try {
    realRoot = await realpath(dataRoot);
  } catch {
    realRoot = dataRoot;
  }
  const rep: CleanupReport = { dryRun: !yes, projects: 0, files: 0, bytes: 0, refused: 0, lines: [] };
  const old = await query<{ id: number | string }>(
    `SELECT id FROM projects p
      WHERE p.updated_at < now() - make_interval(days => $1)
        AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.project_id = p.id AND j.status IN ('queued', 'running'))
      ORDER BY id`,
    [days],
  );
  for (const r of old) {
    const id = Number(r.id);
    const dir = path.join(dataRoot, String(id));
    let st;
    try {
      st = await lstat(dir);
    } catch {
      continue; // no files on disk for this project
    }
    // The project directory must be a real directory located inside DATA_DIR (no symlink escapes).
    if (!st.isDirectory() || st.isSymbolicLink() || !inside(realRoot, await realpath(dir))) {
      rep.refused++;
      rep.lines.push(`project ${id}: REFUSED (${dir} is not a plain directory inside DATA_DIR)`);
      continue;
    }
    const targets: string[] = [];
    let refused = 0;
    for (const name of await readdir(dir)) {
      if (name !== 'chunks' && !TARGET.test(name)) continue;
      const p = path.join(dir, name);
      const s = await lstat(p);
      if (s.isSymbolicLink() || (name === 'chunks' ? !s.isDirectory() : !s.isFile())) {
        refused++;
        rep.lines.push(`project ${id}: REFUSED ${p} (symlink or unexpected type)`);
        continue;
      }
      targets.push(p);
    }
    rep.refused += refused;
    let files = 0;
    let bytes = 0;
    for (const p of targets) {
      const s = await sizeOf(p);
      files += s.files;
      bytes += s.bytes;
      rep.lines.push(`project ${id}: ${yes ? 'delete' : 'would delete'} ${p} (${s.bytes} bytes)`);
    }
    if (yes) {
      for (const p of targets) await rm(p, { recursive: true, force: true });
      if (refused === 0) {
        await query('UPDATE projects SET source_path = NULL, proxy_path = NULL, numbered_path = NULL WHERE id = $1', [id]);
      }
    }
    if (targets.length > 0) rep.projects++;
    rep.files += files;
    rep.bytes += bytes;
  }
  return rep;
}

async function main() {
  let args: CleanupArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : e}\nUsage: npm run cleanup -- --days <N> [--yes]   (dry-run unless --yes)`);
    process.exit(2);
  }
  const rep = await runCleanup(args);
  for (const l of rep.lines) console.log(l);
  const verb = rep.dryRun ? 'Would delete' : 'Deleted';
  console.log(`${verb} ${rep.files} file(s), ${rep.bytes} bytes across ${rep.projects} project(s); ${rep.refused} refused.`);
  if (rep.dryRun) console.log('Dry run: nothing was deleted. Re-run with --yes to delete.');
  await closeDb();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
