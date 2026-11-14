import { LANGS, type CommentOption } from './commentSchema';

export const MAX_WORDS = 17;

export type Problem =
  | 'too_long_vi'
  | 'too_long_es'
  | 'too_long_pt'
  | 'anchor_missing_vi'
  | 'anchor_missing_es'
  | 'anchor_missing_pt'
  | 'duplicate_anchor'
  /** Set when saving: a segment's first generation came back with fewer options than needed. */
  | 'too_few_options';

export type Validation = { ok: boolean; problems: Problem[] };
type OptionLike = Pick<CommentOption, 'anchors' | 'text'>;

/** Words = whitespace-separated tokens of the trimmed string; empty is 0. */
export function countWords(s: string): number {
  const t = s.trim();
  return t ? t.split(/\s+/).length : 0;
}

/** Lower-case, accents stripped (NFD marks removed, đ -> d), whitespace collapsed. */
export function normalizeForMatch(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Checks one option on its own: word limit and anchor-in-text per language. */
export function validateOption(opt: OptionLike): Validation {
  const problems: Problem[] = [];
  for (const l of LANGS) if (countWords(opt.text[l]) > MAX_WORDS) problems.push(`too_long_${l}`);
  for (const l of LANGS) {
    const a = normalizeForMatch(opt.anchors[l]);
    if (!a || !normalizeForMatch(opt.text[l]).includes(a)) problems.push(`anchor_missing_${l}`);
  }
  return { ok: problems.length === 0, problems };
}

/** Checks all options of one segment: each option on its own, plus `duplicate_anchor` for options sharing a vi anchor. */
export function validateSegmentOptions(options: OptionLike[]): Validation[] {
  const keys = options.map((o) => normalizeForMatch(o.anchors.vi));
  return options.map((o, i) => {
    const { problems } = validateOption(o);
    if (keys[i] && keys.some((k, j) => j !== i && k === keys[i])) problems.push('duplicate_anchor');
    return { ok: problems.length === 0, problems };
  });
}
