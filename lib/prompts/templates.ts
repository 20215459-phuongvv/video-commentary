import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { query } from '@/db/client';

export type PromptName = 'describe' | 'comment';
const FILES: Record<PromptName, string> = {
  describe: 'prompt-1-describe.md',
  comment: 'prompt-2-comment.md',
};

/**
 * Directory with the default prompt files. `PROMPTS_DIR` overrides (used exclusively when set); otherwise the first of
 * module-relative (`<repo>/docs/prompts`) and cwd-relative candidates that contains the file; else the module-relative one.
 */
export function promptsDir(name: PromptName): string {
  const override = process.env.PROMPTS_DIR;
  if (override) return override;
  const candidates: string[] = [];
  try {
    candidates.push(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'docs', 'prompts'));
  } catch {
    // import.meta.url unavailable or not a file URL: fall through to cwd
  }
  candidates.push(path.join(process.cwd(), 'docs', 'prompts'));
  return candidates.find((d) => existsSync(path.join(d, FILES[name]))) ?? candidates[0];
}

/** Active DB template (highest active version), else the file default. Nothing is cached, so admin edits apply at once. */
export async function getPrompt(name: PromptName): Promise<string> {
  const [row] = await query<{ body: string }>(
    'SELECT body FROM prompt_templates WHERE name = $1 AND active = true ORDER BY version DESC LIMIT 1',
    [name],
  );
  return row ? row.body : defaultPrompt(name);
}

/** The file default, read synchronously. Throws a clear error when the file is missing. */
export function defaultPrompt(name: PromptName): string {
  const file = path.join(promptsDir(name), FILES[name]);
  if (!existsSync(file)) throw new Error(`prompt file not found: ${file}`);
  return readFileSync(file, 'utf8');
}
