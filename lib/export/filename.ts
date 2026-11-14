const FALLBACK = 'binh-luan.xlsx';

/** Lone surrogates -> U+FFFD (like String.prototype.toWellFormed), so encodeURIComponent cannot throw. */
const wellFormed = (s: string) => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');

/** Title -> file name stem: no path separators, quotes or control characters, at most 80 code points. */
function safeStem(title: string): string {
  const cleaned = wellFormed(title)
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  // Truncate by code points, never inside a surrogate pair.
  return Array.from(cleaned).slice(0, 80).join('').trim();
}

/** Content-Disposition value: ASCII-safe fallback plus RFC 5987 filename*. */
export function contentDisposition(title: string): string {
  const stem = safeStem(title);
  const utf8 = stem ? `${stem}.xlsx` : FALLBACK;
  const ascii = stem
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, (c) => (c === 'đ' ? 'd' : 'D'))
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/[%;\\"]/g, '')
    .trim();
  const fallback = ascii ? `${ascii}.xlsx` : FALLBACK;
  const encoded = encodeURIComponent(utf8).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

