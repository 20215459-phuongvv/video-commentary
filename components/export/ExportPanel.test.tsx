// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ExportPanel } from './ExportPanel';
import type { OptionSegment, OptionView } from '@/hooks/useOptions';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
const opt = (selected: boolean, problems: string[] = []): OptionView => ({ id: 1, optionNo: 1, reasoning: '', selected, edited: false, anchors: { vi: '', es: '', pt: '' }, texts: { vi: 'x', es: 'y', pt: 'z' }, problems });
const seg = (idx: number, options: OptionView[], extra: Partial<OptionSegment> = {}): OptionSegment => ({ segmentId: idx, idx, startSec: 0, endSec: 1, description: 'm', stale: false, commentsStale: false, options, ...extra });

let root: Root | null = null;
let el: HTMLElement | null = null;
afterEach(() => { act(() => root?.unmount()); el?.remove(); root = null; });
function mount(segments: OptionSegment[], onGo = vi.fn()) {
  el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
  act(() => root!.render(createElement(ExportPanel, { projectId: 7, segments, onGoToComment: onGo })));
  return { el, onGo };
}

describe('ExportPanel', () => {
  it('shows missing chips, disables the download and navigates on click', () => {
    const { el, onGo } = mount([seg(1, [opt(true)]), seg(2, [opt(false)]), seg(3, [])]);
    expect(el.textContent).toContain('Đã chọn 1/3 đoạn');
    const chips = [...el.querySelectorAll('button[data-missing]')];
    expect(chips.map((c) => c.textContent)).toEqual(['2', '3']);
    act(() => (chips[1] as HTMLElement).click());
    expect(onGo).toHaveBeenCalledWith(3);
    const btn = el.querySelector('[data-testid="download"]') as HTMLElement;
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    expect(btn.tagName).toBe('BUTTON');
    expect(el.querySelector('a[download]')).toBeNull();
  });
  it('enables a download link and summarizes warnings in Vietnamese', () => {
    const { el } = mount([
      seg(1, [opt(true, ['too_long_es'])]),
      seg(2, [opt(true)], { commentsStale: true }),
      seg(3, [opt(true)], { description: '' }),
    ]);
    const a = el.querySelector('a[download]') as HTMLAnchorElement;
    expect(a.getAttribute('href')).toBe('/api/projects/7/export');
    expect(a.textContent).toBe('Tải file Excel');
    const t = el.textContent!;
    expect(t).toContain('1 phương án đã chọn còn cảnh báo (đoạn 1)');
    expect(t).toContain('1 đoạn có bình luận cần tạo lại (đoạn 2)');
    expect(t).toContain('1 đoạn chưa có mô tả (đoạn 3)');
    expect(t).toContain('Cảnh báo không chặn việc xuất file');
    expect(t).not.toMatch(/PROBLEMS|COMMENTS_STALE|EMPTY_DESCRIPTION|too_long/);
  });
});
