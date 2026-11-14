import { describe, expect, it } from 'vitest';
import { countWords, normalizeForMatch, validateOption, validateSegmentOptions } from './validateComment';

const words = (n: number, w = 'từ') => Array.from({ length: n }, () => w).join(' ');
const opt = (o: Partial<{ vi: string; es: string; pt: string; avi: string; aes: string; apt: string }> = {}) => ({
  reasoning: 'phóng đại',
  anchors: { vi: o.avi ?? 'anh áo vàng', es: o.aes ?? 'el chico de amarillo', pt: o.apt ?? 'o rapaz de amarelo' },
  text: {
    vi: o.vi ?? 'Anh áo vàng nhảy qua hàng rào như vận động viên.',
    es: o.es ?? 'El chico de amarillo salta la cerca como atleta.',
    pt: o.pt ?? 'O rapaz de amarelo pula a cerca como atleta.',
  },
});

describe('countWords', () => {
  it('counts 17 as ok and 18 as too long', () => {
    expect(countWords(words(17))).toBe(17);
    expect(validateOption(opt({ vi: `Anh áo vàng ${words(14)}` })).problems).toEqual([]);
    expect(countWords(`Anh áo vàng ${words(15)}`)).toBe(18);
    expect(validateOption(opt({ vi: `Anh áo vàng ${words(15)}` })).problems).toEqual(['too_long_vi']);
  });
  it('splits on any whitespace, trims, and counts empty as 0', () => {
    expect(countWords('')).toBe(0);
    expect(countWords('   \n\t ')).toBe(0);
    expect(countWords('  một   hai\nba\tbốn  ')).toBe(4);
  });
  it('counts Spanish and Portuguese words with accents and punctuation as single words', () => {
    expect(countWords('¡El niño está aquí, señor!')).toBe(5);
    expect(countWords('A moça não sabia que o cão já estava lá.')).toBe(10);
    const es18 = `El chico de amarillo ${words(14, 'acción')}`;
    expect(validateOption(opt({ es: es18 })).problems).toEqual(['too_long_es']);
    const pt18 = `O rapaz de amarelo ${words(14, 'coração')}`;
    expect(validateOption(opt({ pt: pt18 })).problems).toEqual(['too_long_pt']);
  });
});

describe('anchors', () => {
  it('Vietnamese anchor "anh áo vàng" found in sentence regardless of case', () => {
    expect(validateOption(opt({ vi: 'ANH ÁO VÀNG lại nhảy.' })).ok).toBe(true);
    expect(validateOption(opt({ avi: 'Anh Áo Vàng', vi: 'Thế là anh áo vàng lại nhảy.' })).ok).toBe(true);
  });
  it('matching is accent-insensitive (including đ) and whitespace-tolerant', () => {
    expect(normalizeForMatch('Đôi  Dép ĐỎ')).toBe('doi dep do');
    expect(validateOption(opt({ avi: 'đôi dép đỏ', vi: 'Doi dep do của chị gái bay mất.' })).ok).toBe(true);
    expect(validateOption(opt({ aes: 'el niño', es: 'El nino de amarillo y el chico de amarillo saltan.' })).ok).toBe(true);
    expect(validateOption(opt({ apt: 'o cão', pt: 'O CAO e o rapaz de amarelo correm.' })).ok).toBe(true);
  });
  it('anchor missing flagged per language', () => {
    expect(validateOption(opt({ vi: 'Chị gái nhảy qua hàng rào.' })).problems).toEqual(['anchor_missing_vi']);
    expect(validateOption(opt({ es: 'La chica salta la cerca.' })).problems).toEqual(['anchor_missing_es']);
    expect(validateOption(opt({ pt: 'A moça pula a cerca.' })).problems).toEqual(['anchor_missing_pt']);
    const all = validateOption(opt({ vi: 'x', es: 'y', pt: 'z' }));
    expect(all.ok).toBe(false);
    expect(all.problems).toEqual(['anchor_missing_vi', 'anchor_missing_es', 'anchor_missing_pt']);
  });
  it('an empty anchor counts as missing', () => {
    expect(validateOption(opt({ avi: '  ' })).problems).toEqual(['anchor_missing_vi']);
  });
});

describe('validateSegmentOptions', () => {
  it('three options with the same vi anchor flagged duplicate_anchor', () => {
    const r = validateSegmentOptions([opt(), opt({ avi: 'Anh Ao Vang' }), opt()]);
    expect(r.map((x) => x.problems)).toEqual([['duplicate_anchor'], ['duplicate_anchor'], ['duplicate_anchor']]);
    expect(r.every((x) => !x.ok)).toBe(true);
  });
  it('only the options sharing an anchor are flagged; distinct anchors are fine', () => {
    const b = opt({ avi: 'hàng rào', vi: 'Cái hàng rào chịu không nổi anh bạn.' });
    const r = validateSegmentOptions([opt(), b, opt()]);
    expect(r.map((x) => x.problems)).toEqual([['duplicate_anchor'], [], ['duplicate_anchor']]);
    expect(validateSegmentOptions([opt(), b]).every((x) => x.ok)).toBe(true);
  });
  it('combines single-option problems with duplicates', () => {
    const r = validateSegmentOptions([opt({ es: 'nada' }), opt()]);
    expect(r[0].problems).toEqual(['anchor_missing_es', 'duplicate_anchor']);
    expect(r[1].problems).toEqual(['duplicate_anchor']);
  });
});
