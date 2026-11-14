import { normalizeForMatch } from '@/lib/steps/validateComment';

/**
 * Finds `anchor` inside `text` with the same matching rules as validation (accents, case and
 * whitespace runs ignored) and returns the [start, end) range in the original text, or null.
 */
export function findAnchor(text: string, anchor: string): [number, number] | null {
  const needle = normalizeForMatch(anchor);
  if (!needle) return null;
  // Normalize char by char, remembering which original index each normalized char came from.
  let norm = '';
  const from: number[] = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const width = ch.length;
    if (/\s/.test(ch)) {
      if (norm && !norm.endsWith(' ')) {
        norm += ' ';
        from.push(i);
      }
    } else {
      for (const c of normalizeForMatch(ch)) {
        norm += c;
        from.push(i);
      }
    }
    i += width;
  }
  const at = norm.indexOf(needle);
  if (at < 0) return null;
  const last = from[at + needle.length - 1];
  const lastCp = text.codePointAt(last)!;
  return [from[at], last + String.fromCodePoint(lastCp).length];
}
