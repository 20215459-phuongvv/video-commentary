// @vitest-environment jsdom
import { act, createElement, Profiler, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommentPanel, type CommentJob } from './CommentPanel';
import { findAnchor } from './anchor';
import { Stepper, exportStepEnabled } from '@/components/editor/Stepper';
import { Timeline } from '@/components/editor/Timeline';
import { createPlayhead } from '@/components/editor/playhead';
import type { OptionSegment, OptionView } from '@/hooks/useOptions';

const toastError = vi.fn();
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => toastError(...a), success: vi.fn() } }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const opt = (id: number, optionNo: number, extra: Partial<OptionView> = {}): OptionView => ({
  id,
  optionNo,
  reasoning: `lý do ${optionNo}`,
  selected: false,
  edited: false,
  anchors: { vi: `neo${optionNo}`, es: `ancla${optionNo}`, pt: `ancora${optionNo}` },
  texts: { vi: `câu có neo${optionNo} ở đây`, es: `frase con ancla${optionNo} aquí`, pt: `frase com ancora${optionNo} aqui` },
  problems: [],
  ...extra,
});
const seg = (idx: number, startSec: number, options: OptionView[], extra: Partial<OptionSegment> = {}): OptionSegment => ({
  segmentId: 500 + idx, idx, startSec, endSec: startSec + 10, description: `mô tả ${idx}`, stale: false, commentsStale: false, options, ...extra,
});
const data = () => [
  seg(1, 0, [opt(11, 1, { selected: true }), opt(12, 2), opt(13, 3)]),
  seg(2, 10, [opt(21, 1), opt(22, 2, { problems: ['too_long_es'], texts: { vi: 'câu có neo2', es: `ancla2 ${'palabra '.repeat(17).trim()}`, pt: 'com ancora2' } })], { commentsStale: true }),
];
const IDLE: CommentJob = { running: false, status: null, progress: 0 };

const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
type Call = { url: string; method: string; body: any; resolve: (r: unknown) => void };
let calls: Call[];
let auto: ((c: Call) => unknown) | null;
let root: Root;
let container: HTMLElement;
let latest: OptionSegment[];
let seek: any;
let reload: any;
let onJobStarted: any;
let panelRenders = 0;

function Harness({ initial, job = IDLE, describing = false, commenting = false, withTimeline = false }: { initial: OptionSegment[]; job?: CommentJob; describing?: boolean; commenting?: boolean; withTimeline?: boolean }) {
  const [segs, setSegs] = useState(initial);
  const [ph] = useState(() => createPlayhead());
  (globalThis as any).__playhead = ph;
  latest = segs;
  const panel = createElement(
    Profiler,
    { id: 'panel', onRender: () => void panelRenders++ },
    createElement(CommentPanel, {
      projectId: 7, segments: segs, loading: false, error: null, onSegments: setSegs, reload, seek,
      focusedIdx: null, onFocusSeg: () => {}, job, describing, commenting, onJobStarted,
    }),
  );
  if (!withTimeline) return panel;
  const tl = segs.map((s) => ({ id: s.segmentId, idx: s.idx, startSec: s.startSec, endSec: s.endSec, description: s.description, descriptionEdited: false, stale: false }));
  return createElement('div', null, createElement(Timeline, { segments: tl, durationSec: 20, playhead: ph, focusedIdx: null, onSelect: () => {} }), panel);
}
const mount = (props: Parameters<typeof Harness>[0]) => act(() => root.render(createElement(Harness, props)));
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const card = (optionId: number) => container.querySelector(`[data-option-card="${optionId}"]`) as HTMLElement;
const segCard = (idx: number) => container.querySelector(`[data-comment-seg="${idx}"]`) as HTMLElement;
const area = (optionId: number, lang = 'vi') => card(optionId).querySelector(`textarea[data-lang="${lang}"]`) as HTMLTextAreaElement;
const radio = (optionId: number) => card(optionId).querySelector('input[type="radio"]') as HTMLInputElement;
const btnIn = (el: ParentNode, text: string) => [...el.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(text)) as HTMLButtonElement;
const click = async (el: HTMLElement) => { await act(async () => { el.click(); }); await flush(); };
function type(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => { setter.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
}
const blur = (el: HTMLElement) => act(() => { el.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); el.dispatchEvent(new FocusEvent('blur')); });
const words = (n: number, anchor = 'neo1') => [anchor, ...Array.from({ length: n - 1 }, (_, i) => `từ${i}`)].join(' ');
/** Server copy of segment `idx` after applying `fn` to the given options. */
const server = (idx: number, fn: (o: OptionView) => OptionView = (o) => o) => {
  const s = data().find((x) => x.idx === idx)!;
  return { segment: { ...s, options: s.options.map(fn) } };
};
const puts = () => calls.filter((c) => c.method === 'PUT');
const posts = () => calls.filter((c) => c.method === 'POST');
const answer = async (c: Call, body: unknown, status = 200) => { await act(async () => { c.resolve(reply(body, status)); }); await flush(); };
/** English server/job texts used in these tests; none may reach the DOM or a toast. */
const ascii = /Comment job|Unprocessable|Internal server|Option not found|Gemini|quota/;

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  auto = null;
  vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit = {}) => new Promise((resolve) => {
    const c: Call = { url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined, resolve };
    calls.push(c);
    if (auto) { const r = auto(c); if (r !== undefined) resolve(r); }
  })));
  seek = vi.fn();
  reload = vi.fn(async () => {});
  onJobStarted = vi.fn();
  toastError.mockClear();
  panelRenders = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('OptionCard', () => {
  it('word counter turns red at 18 words', () => {
    mount({ initial: data() });
    const counter = () => card(11).querySelector('[data-words="vi"]') as HTMLElement;
    expect(counter().className).not.toContain('text-destructive');
    type(area(11), words(17));
    expect(counter().textContent).toContain('17');
    expect(counter().className).not.toContain('text-destructive');
    type(area(11), words(18));
    expect(counter().textContent).toContain('18');
    expect(counter().className).toContain('text-destructive');
    expect(card(11).textContent).toContain('Tiếng Việt quá 17 từ');
  });

  it('selecting an option deselects the previous one', async () => {
    mount({ initial: data() });
    expect(radio(11).checked).toBe(true);
    await click(radio(12));
    expect(radio(12).checked).toBe(true);
    expect(radio(11).checked).toBe(false);
    expect(latest[0].options.filter((o) => o.selected).map((o) => o.id)).toEqual([12]);
    await answer(puts()[0], server(1, (o) => ({ ...o, selected: o.id === 12 })));
    expect(radio(12).checked).toBe(true);
    expect(radio(11).checked).toBe(false);
    expect(latest[1].options.some((o) => o.selected)).toBe(false);
  });

  it('editing a text re-validates and shows anchor_missing when the anchor is removed', () => {
    mount({ initial: data() });
    expect(card(12).textContent).not.toContain('Thiếu cụm neo');
    type(area(12), 'câu không còn cụm đó');
    expect(card(12).textContent).toContain('Thiếu cụm neo (Tiếng Việt)');
    type(area(12), 'câu có NEO2 lại rồi');
    expect(card(12).textContent).not.toContain('Thiếu cụm neo');
  });

  it('regenerate button is disabled while the comment job runs', () => {
    mount({ initial: data(), job: { running: true, status: 'running', progress: 40 } });
    expect(btnIn(segCard(1), 'Sinh lại đoạn này').disabled).toBe(true);
    expect(btnIn(container, 'Sinh bình luận').disabled).toBe(true);
    expect(radio(12).disabled).toBe(true);
    expect(area(12).readOnly).toBe(true);
    act(() => root.render(createElement(Harness, { initial: data() })));
  });

  it('regenerate is enabled when idle and disabled while describing or commenting', () => {
    mount({ initial: data() });
    expect(btnIn(segCard(1), 'Sinh lại đoạn này').disabled).toBe(false);
    act(() => root.unmount());
    root = createRoot(container);
    mount({ initial: data(), describing: true });
    expect(btnIn(segCard(1), 'Sinh lại đoạn này').disabled).toBe(true);
    act(() => root.unmount());
    root = createRoot(container);
    mount({ initial: data(), commenting: true });
    expect(btnIn(segCard(1), 'Sinh lại đoạn này').disabled).toBe(true);
    expect(btnIn(container, 'Sinh bình luận').disabled).toBe(true);
  });

  it('selection sends select:true and an older select response does not move the selection back', async () => {
    mount({ initial: data() });
    await click(radio(12));
    await click(radio(13));
    const [a, b] = puts();
    expect(a.url).toBe('/api/projects/7/options/12');
    expect(a.body).toEqual({ select: true });
    expect(b.url).toBe('/api/projects/7/options/13');
    await answer(b, server(1, (o) => ({ ...o, selected: o.id === 13 })));
    await answer(a, server(1, (o) => ({ ...o, selected: o.id === 12 })));
    expect(radio(13).checked).toBe(true);
    expect(radio(12).checked).toBe(false);
    expect(latest[0].options.filter((o) => o.selected).map((o) => o.id)).toEqual([13]);
    // Clicking the already selected option sends nothing.
    await click(radio(13));
    expect(puts()).toHaveLength(2);
  });

  it('typing saves after 800 ms; blur during an in-flight save sends no duplicate and the latest text follows', async () => {
    mount({ initial: data() });
    type(area(12), 'có neo2 mới');
    await tick(799);
    expect(puts()).toHaveLength(0);
    await tick(1);
    expect(puts()).toHaveLength(1);
    expect(puts()[0].body).toEqual({ texts: { vi: 'có neo2 mới' } });
    expect(card(12).textContent).toContain('Đang lưu');
    blur(area(12));
    await tick(1000);
    expect(puts()).toHaveLength(1);
    type(area(12), 'có neo2 mới hơn');
    blur(area(12));
    await tick(1000);
    expect(puts()).toHaveLength(1);
    await answer(puts()[0], server(1, (o) => (o.id === 12 ? { ...o, edited: true, texts: { ...o.texts, vi: 'có neo2 mới' } } : o)));
    expect(area(12).value).toBe('có neo2 mới hơn');
    expect(puts()).toHaveLength(2);
    expect(puts()[1].body).toEqual({ texts: { vi: 'có neo2 mới hơn' } });
    await answer(puts()[1], server(1, (o) => (o.id === 12 ? { ...o, edited: true, texts: { ...o.texts, vi: 'có neo2 mới hơn' } } : o)));
    expect(card(12).textContent).toContain('Đã lưu');
    expect(card(12).textContent).toContain('Đã chỉnh sửa');
    expect(puts()).toHaveLength(2);
  });

  it('out-of-order save responses do not revert text in other cards', async () => {
    mount({ initial: data() });
    type(area(12), 'neo2 bản A');
    await tick(800);
    type(area(13), 'neo3 bản B');
    await tick(800);
    const [s12, s13] = puts();
    // Newer request answers first (server did not yet see the older one).
    await answer(s13, server(1, (o) => (o.id === 13 ? { ...o, edited: true, texts: { ...o.texts, vi: 'neo3 bản B' } } : o)));
    expect(area(12).value).toBe('neo2 bản A');
    // Older response still shows option 13 with its old text: ignored for 13.
    await answer(s12, server(1, (o) => (o.id === 12 ? { ...o, edited: true, texts: { ...o.texts, vi: 'neo2 bản A' } } : o)));
    expect(area(13).value).toBe('neo3 bản B');
    expect(area(12).value).toBe('neo2 bản A');
    expect(latest[0].options.find((o) => o.id === 13)!.texts.vi).toBe('neo3 bản B');
    expect(latest[0].options.find((o) => o.id === 12)!.texts.vi).toBe('neo2 bản A');
  });

  it('empty text is not sent and shows a Vietnamese validation message', async () => {
    mount({ initial: data() });
    type(area(12), '   ');
    await tick(800);
    expect(puts()).toHaveLength(0);
    expect(card(12).textContent).toContain('Bình luận không được để trống');
  });

  it('server errors are shown in Vietnamese only', async () => {
    mount({ initial: data() });
    for (const [status, body, msg] of [
      [409, { error: 'Comment job is writing options', code: 'COMMENTING' }, 'Đang tạo bình luận, thử lại sau'],
      [422, { error: 'Unprocessable option text here' }, 'Giá trị không hợp lệ'],
      [500, { error: 'Internal server error happened now' }, 'Lỗi máy chủ, vui lòng thử lại sau'],
      [404, { error: 'Option not found anywhere', code: 'OPTION_NOT_FOUND' }, 'Không tìm thấy phương án bình luận'],
    ] as const) {
      toastError.mockClear();
      type(area(12), `neo2 lần ${status}`);
      await tick(800);
      await answer(puts()[puts().length - 1], body, status);
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(String(toastError.mock.calls[0][0])).toContain(msg);
      expect(String(toastError.mock.calls[0][0])).not.toMatch(ascii);
      expect(card(12).textContent).toContain('Lỗi lưu');
      expect(document.body.textContent).not.toMatch(ascii);
    }
    toastError.mockClear();
    await click(radio(13));
    await answer(puts()[puts().length - 1], { error: 'Comment job is writing options', code: 'COMMENTING' }, 409);
    expect(toastError.mock.calls[0][0]).toBe('Đang tạo bình luận, thử lại sau');
    expect(reload).toHaveBeenCalled();
  });

  it('a failed comment job shows a generic Vietnamese message, never the job error text', () => {
    mount({ initial: data(), job: { running: false, status: 'failed', progress: 30, error: 'Gemini quota exceeded for project' } as CommentJob });
    expect(container.textContent).toContain('Tạo bình luận thất bại');
    expect(document.body.textContent).not.toContain('Gemini');
    expect(document.body.textContent).not.toMatch(ascii);
  });

  it('shows anchors highlighted, badges, progress and warning summary', () => {
    mount({ initial: data() });
    expect(container.textContent).toContain('Đã chọn 1/2 đoạn');
    expect(container.textContent).toContain('1 phương án có cảnh báo');
    expect(segCard(2).textContent).toContain('Cần tạo lại bình luận');
    expect(segCard(1).textContent).not.toContain('Cần tạo lại bình luận');
    expect(segCard(1).textContent).toContain('Đã chọn');
    expect(card(11).textContent).toContain('Phương án 1');
    expect(card(11).textContent).toContain('lý do 1');
    expect(card(11).textContent).toContain('Tiếng Tây Ban Nha');
    expect(card(11).textContent).toContain('Tiếng Bồ Đào Nha');
    expect(card(11).querySelector('[data-preview="vi"] mark')?.textContent).toBe('neo1');
    expect(card(22).textContent).toContain('Tiếng Tây Ban Nha quá 17 từ');
  });

  it('focusing a segment card seeks the video to its start', () => {
    mount({ initial: data() });
    act(() => area(21).focus());
    expect(seek).toHaveBeenCalledWith(10);
  });

  it('per-segment regenerate confirms, flushes pending saves first, then posts onlySegmentIdx', async () => {
    auto = (c) => (c.method === 'POST' ? reply({ jobId: 99 }) : c.method === 'PUT' ? reply(server(1)) : undefined);
    mount({ initial: data() });
    type(area(12), 'neo2 chưa lưu');
    await click(btnIn(segCard(1), 'Sinh lại đoạn này'));
    expect(document.body.textContent).toContain('chưa chỉnh sửa');
    expect(posts()).toHaveLength(0);
    const confirmBtn = [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === 'Sinh lại') as HTMLButtonElement;
    await click(confirmBtn);
    expect(calls.map((c) => c.method)).toEqual(['PUT', 'POST']);
    expect(posts()[0].url).toBe('/api/projects/7/comment');
    expect(posts()[0].body).toEqual({ onlySegmentIdx: 1 });
    expect(onJobStarted).toHaveBeenCalledWith(99);
  });

  it('a forced regenerate is aborted when a pending edit fails to save (the unsent edit is not deleted)', async () => {
    auto = (c) => (c.method === 'POST' ? reply({ jobId: 5 }) : c.method === 'PUT' ? reply({ error: 'Internal server error' }, 500) : undefined);
    mount({ initial: data() });
    type(area(12), 'neo2 chưa lưu');
    await click(btnIn(container, 'Sinh bình luận'));
    await click(btnIn(document.body, 'Sinh lại tất cả (ghi đè phương án chưa sửa)'));
    expect(puts()).toHaveLength(1);
    expect(posts()).toHaveLength(0);
    expect(toastError).toHaveBeenCalledWith('Có chỉnh sửa chưa lưu được, hãy lưu lại trước khi sinh');
    expect(onJobStarted).not.toHaveBeenCalled();
    expect(area(12).value).toBe('neo2 chưa lưu');
  });

  it('a regenerate is aborted while a card holds an invalid (unsaveable) edit', async () => {
    auto = (c) => (c.method === 'POST' ? reply({ jobId: 5 }) : undefined);
    mount({ initial: data() });
    type(area(12), '');
    await click(btnIn(segCard(1), 'Sinh lại đoạn này'));
    const confirmBtn = [...document.body.querySelectorAll('[data-slot="dialog-content"] button')].find((b) => b.textContent === 'Sinh lại') as HTMLButtonElement;
    await click(confirmBtn);
    expect(posts()).toHaveLength(0);
    expect(toastError).toHaveBeenCalledWith('Có chỉnh sửa chưa lưu được, hãy lưu lại trước khi sinh');
  });

  it('"Sinh bình luận" offers regenerating all with force', async () => {
    auto = (c) => (c.method === 'POST' ? reply({ jobId: 5 }) : undefined);
    mount({ initial: data() });
    await click(btnIn(container, 'Sinh bình luận'));
    await click(btnIn(document.body, 'Sinh lại tất cả (ghi đè phương án chưa sửa)'));
    expect(posts()[0].body).toEqual({ force: true });
    expect(onJobStarted).toHaveBeenCalledWith(5);
  });

  it('"Sinh bình luận" without any options posts the default body directly; a 409 is mapped', async () => {
    auto = (c) => (c.method === 'POST' ? reply({ error: 'A comment job is already queued or running', code: 'JOB_ACTIVE' }, 409) : undefined);
    mount({ initial: [seg(1, 0, []), seg(2, 10, [])] });
    expect(container.textContent).toContain('Đã chọn 0/2 đoạn');
    await click(btnIn(container, 'Sinh bình luận'));
    expect(posts()[0].body).toEqual({});
    expect(toastError).toHaveBeenCalledWith('Đã có tác vụ đang chạy');
    expect(onJobStarted).not.toHaveBeenCalled();
  });

  it('the card list does not re-render on video time ticks', async () => {
    mount({ initial: data(), withTimeline: true });
    const before = panelRenders;
    const ph = (globalThis as any).__playhead;
    for (let i = 1; i <= 30; i++) act(() => ph.set(i * 0.25));
    expect(panelRenders).toBe(before);
  });
});

describe('step ④ gating', () => {
  it('needs a selected option in every segment and no comment job', () => {
    const all = [seg(1, 0, [opt(1, 1, { selected: true })]), seg(2, 10, [opt(2, 1), opt(3, 2, { selected: true })])];
    expect(exportStepEnabled(all, false)).toBe(true);
    expect(exportStepEnabled(all, true)).toBe(false);
    expect(exportStepEnabled([all[0], seg(2, 10, [opt(2, 1)])], false)).toBe(false);
    expect(exportStepEnabled([all[0], seg(2, 10, [])], false)).toBe(false);
    expect(exportStepEnabled([], false)).toBe(false);
    act(() => root.render(createElement(Stepper, { active: 3, onSelect: () => {}, commentEnabled: true, exportEnabled: exportStepEnabled([seg(1, 0, [opt(1, 1)])], false) })));
    expect((container.querySelector('[data-step="4"]') as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('findAnchor', () => {
  it('matches ignoring accents and case and maps back to the original text', () => {
    const t = 'Anh ấy ĐÃ   đá quả bóng';
    const r = findAnchor(t, 'da da');
    expect(r).not.toBeNull();
    expect(t.slice(r![0], r![1])).toBe('ĐÃ   đá');
    expect(findAnchor('xin chào', 'tạm biệt')).toBeNull();
    expect(findAnchor('xin chào', '  ')).toBeNull();
  });
});
