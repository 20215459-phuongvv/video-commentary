import type { Lang } from '@/hooks/useOptions';

export const LANG_LABEL: Record<Lang, string> = { vi: 'Tiếng Việt', es: 'Tiếng Tây Ban Nha', pt: 'Tiếng Bồ Đào Nha' };

const PROBLEM: Record<string, string> = {
  too_long_vi: 'Tiếng Việt quá 17 từ',
  too_long_es: 'Tiếng Tây Ban Nha quá 17 từ',
  too_long_pt: 'Tiếng Bồ Đào Nha quá 17 từ',
  anchor_missing_vi: 'Thiếu cụm neo (Tiếng Việt)',
  anchor_missing_es: 'Thiếu cụm neo (Tiếng Tây Ban Nha)',
  anchor_missing_pt: 'Thiếu cụm neo (Tiếng Bồ Đào Nha)',
  duplicate_anchor: 'Cụm neo trùng với phương án khác',
  too_few_options: 'Đoạn này có ít phương án hơn yêu cầu',
};

/** Vietnamese label for a validation problem code; unknown codes get a generic label. */
export function problemLabel(code: string): string {
  return PROBLEM[code] ?? 'Cảnh báo khác';
}
