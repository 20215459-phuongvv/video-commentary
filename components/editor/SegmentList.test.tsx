// @vitest-environment jsdom
import { act, createElement, Profiler, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SegmentList } from './SegmentList';
import { Stepper, commentStepEnabled } from './Stepper';
import { Timeline } from './Timeline';
import { createPlayhead } from './playhead';
import type { EditorSeg } from '@/hooks/useSegments';

const toastError = vi.fn();
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => toastError(...a), success: vi.fn() } }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mk = (idx: number, startSec: number, endSec: number, extra: Partial<EditorSeg> = {}): EditorSeg => ({
  id: 100 + idx, idx, startSec, endSec, description: `d${idx}`, descriptionEdited: false, stale: false, ...extra,
});
const four = () => [mk(1, 0, 10), mk(2, 10, 30), mk(3, 30, 60), mk(4, 60, 100)];

const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
let fetchMock: ReturnType<typeof vi.fn>;
let root: Root;
let container: HTMLElement;
let latest: EditorSeg[];
let seek: any;
let reload: any;
let playhead = 0;

function Harness({ initial, busy = false, describing = false, onDescribeStarted }: { initial: EditorSeg[]; busy?: boolean; describing?: boolean; onDescribeStarted?: (id: number) => void }) {
  const [segs, setSegs] = useState(initial);
  latest = segs;
  return createElement(SegmentList, {
    projectId: 7, segments: segs, onSegments: setSegs, reload, seek, getPlayhead: () => playhead,
    busy, describing, focusedIdx: null, onFocusSeg: () => {}, onDescribeStarted: onDescribeStarted ?? (() => {}),
  });
}
const mount = (props: Parameters<typeof Harness>[0]) => {
  act(() => root.render(createElement(Harness, props)));
};
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const btn = (text: string, nth = 0) => {
  const all = [...container.querySelectorAll('button')].filter((b) => (b.textContent ?? '').includes(text) || b.getAttribute('aria-label')?.includes(text));
  return all[nth] as HTMLButtonElement;
};
const row = (idx: number) => container.querySelector(`[data-segment-row="${idx}"]`) as HTMLElement;
const area = (idx: number) => row(idx).querySelector('textarea') as HTMLTextAreaElement;
const click = async (el: HTMLElement) => { await act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); }); await flush(); };
function type(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
  act(() => { setter.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  seek = vi.fn();
  reload = vi.fn(async () => {});
  toastError.mockClear();
  playhead = 0;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('SegmentList', () => {
  it('focusing segment 4 calls seek with its start', () => {
    mount({ initial: four() });
    act(() => area(4).focus());
    expect(seek).toHaveBeenCalledWith(60);
  });

  it('merge button calls the merge op with the current row range and list renumbers from the response', async () => {
    const after = [mk(1, 0, 10), mk(2, 10, 60, { description: '', stale: true }), mk(3, 60, 100)];
    fetchMock.mockResolvedValueOnce(reply({ segments: after }));
    mount({ initial: four() });
    await click(btn('Gộp với đoạn sau', 1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/projects/7/segments');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ op: 'merge', idx: 2, expect: { startSec: 10, endSec: 30 } });
    expect(latest.map((s) => s.idx)).toEqual([1, 2, 3]);
    expect(container.querySelectorAll('[data-segment-row]')).toHaveLength(3);
  });

  it('stale badge shows after a merge', async () => {
    const after = [mk(1, 0, 10), mk(2, 10, 60, { description: '', stale: true }), mk(3, 60, 100)];
    fetchMock.mockResolvedValueOnce(reply({ segments: after }));
    mount({ initial: four() });
    expect(container.textContent).not.toContain('Cần tạo lại');
    await click(btn('Gộp với đoạn sau', 1));
    expect(row(2).textContent).toContain('Cần tạo lại');
    expect(row(1).textContent).not.toContain('Cần tạo lại');
  });

  it('set-start uses the current playhead time', async () => {
    playhead = 14.2345;
    fetchMock.mockResolvedValueOnce(reply({ segments: four() }));
    mount({ initial: four() });
    await click(within(2, 'Đặt bắt đầu'));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ op: 'setStart', idx: 2, startSec: 14.235, expect: { startSec: 10, endSec: 30 } });
  });

  it('split sends the playhead and nudge sends start plus or minus 0.1', async () => {
    playhead = 20;
    fetchMock.mockResolvedValue(reply({ segments: four() }));
    mount({ initial: four() });
    await click(within(2, 'Tách tại playhead'));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ op: 'split', idx: 2, atSec: 20, expect: { startSec: 10, endSec: 30 } });
    await click(within(3, 'Lùi bắt đầu 0,1 giây'));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ op: 'setStart', idx: 3, startSec: 29.9 });
    await click(within(3, 'Tiến bắt đầu 0,1 giây'));
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toMatchObject({ op: 'setStart', idx: 3, startSec: 30.1 });
  });

  it('split outside the segment does not call the API', async () => {
    playhead = 50;
    mount({ initial: four() });
    await click(within(2, 'Tách tại playhead'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith('Vị trí cắt phải nằm trong đoạn, mỗi nửa dài ít nhất 0,1 giây');
  });

  it('first segment start-related actions are disabled', () => {
    mount({ initial: four() });
    expect(within(1, 'Đặt bắt đầu').disabled).toBe(true);
    expect(within(1, 'Lùi bắt đầu').disabled).toBe(true);
    expect(within(1, 'Tiến bắt đầu').disabled).toBe(true);
    expect(within(2, 'Đặt bắt đầu').disabled).toBe(false);
    expect(within(4, 'Gộp với đoạn sau').disabled).toBe(true);
  });

  it('structural buttons are disabled while a job runs', () => {
    mount({ initial: four(), busy: true });
    for (const label of ['Gộp với đoạn sau', 'Tách tại playhead', 'Đặt bắt đầu', 'Lùi bắt đầu', 'Tiến bắt đầu', 'Mô tả lại đoạn này']) {
      expect(within(2, label).disabled).toBe(true);
    }
  });

  it('description PUT sends expect and debounces 800 ms', async () => {
    fetchMock.mockResolvedValue(reply({ segment: mk(2, 10, 30, { description: 'xyz', descriptionEdited: true }) }));
    mount({ initial: four() });
    type(area(2), 'x');
    await tick(500);
    type(area(2), 'xy');
    await tick(500);
    expect(fetchMock).not.toHaveBeenCalled();
    type(area(2), 'xyz');
    await tick(800);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/projects/7/segments/102/description');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ description: 'xyz', expect: { startSec: 10, endSec: 30 } });
    expect(latest[1]).toMatchObject({ description: 'xyz', descriptionEdited: true, stale: false });
    expect(row(2).textContent).toContain('Đã lưu');
  });

  it('saves on blur without waiting', async () => {
    fetchMock.mockResolvedValue(reply({ segment: mk(2, 10, 30, { description: 'abc', descriptionEdited: true }) }));
    mount({ initial: four() });
    act(() => area(2).focus());
    type(area(2), 'abc');
    await act(async () => { area(2).blur(); });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('409 on a structural op shows a toast and refetches', async () => {
    fetchMock.mockResolvedValueOnce(reply({ error: 'Segments changed, reload', code: 'STALE' }, 409));
    mount({ initial: four() });
    await click(btn('Gộp với đoạn sau', 1));
    expect(toastError).toHaveBeenCalledWith('Danh sách đã thay đổi, đã tải lại');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('409 on a description save shows a toast and refetches', async () => {
    fetchMock.mockResolvedValueOnce(reply({ error: 'Segments changed, reload', code: 'STALE' }, 409));
    mount({ initial: four() });
    type(area(2), 'new text');
    await tick(800);
    expect(toastError).toHaveBeenCalledWith('Danh sách đã thay đổi, đã tải lại');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('regenerate one segment posts onlySegmentIdx and reports the job id', async () => {
    fetchMock.mockResolvedValueOnce(reply({ jobId: 55 }));
    const started = vi.fn();
    mount({ initial: four(), onDescribeStarted: started });
    await click(within(3, 'Mô tả lại đoạn này'));
    expect(fetchMock.mock.calls[0][0]).toBe('/api/projects/7/describe');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ onlySegmentIdx: 3 });
    expect(started).toHaveBeenCalledWith(55);
  });

  it('regenerating an edited segment asks first and sends overwriteEdited', async () => {
    const confirmMock = vi.fn(() => true);
    vi.stubGlobal('confirm', confirmMock);
    fetchMock.mockResolvedValueOnce(reply({ jobId: 56 }));
    mount({ initial: [mk(1, 0, 10, { descriptionEdited: true }), mk(2, 10, 20)] });
    await click(within(1, 'Mô tả lại đoạn này'));
    expect(confirmMock).toHaveBeenCalled();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ onlySegmentIdx: 1, overwriteEdited: true });
  });
});

function within(idx: number, label: string): HTMLButtonElement {
  return [...row(idx).querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(label) || (b.getAttribute('aria-label') ?? '').includes(label)) as HTMLButtonElement;
}

describe('Stepper', () => {
  const render = (segs: EditorSeg[], status: string) => {
    act(() => root.render(createElement(Stepper, { active: 2, onSelect: () => {}, commentEnabled: commentStepEnabled(segs, status), exportEnabled: false })));
  };
  const step = (n: number) => container.querySelector(`[data-step="${n}"]`) as HTMLButtonElement;

  it('stepper keeps step 3 disabled while a description is empty', () => {
    render([mk(1, 0, 10), mk(2, 10, 20, { description: '  ' })], 'ready_for_edit');
    expect(step(3).disabled).toBe(true);
    expect(step(1).disabled).toBe(false);
    expect(step(2).disabled).toBe(false);
  });

  it('enables step 3 when all described and not describing; step 4 stays disabled', () => {
    render(four(), 'described');
    expect(step(3).disabled).toBe(false);
    expect(step(4).disabled).toBe(true);
    render(four(), 'describing');
    expect(step(3).disabled).toBe(true);
  });
});


const deferred = () => {
  const resolvers: ((v: unknown) => void)[] = [];
  fetchMock.mockImplementation(() => new Promise((res) => resolvers.push(res)));
  return resolvers;
};
const okSeg = (idx: number, d: string) => reply({ segment: mk(idx, idx === 2 ? 10 : 0, idx === 2 ? 30 : 10, { description: d, descriptionEdited: true }) });
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });

describe('description save serialization', () => {
  it('blur during an in-flight save sends exactly one extra PUT with the latest text after the first returns', async () => {
    const res = deferred();
    mount({ initial: four() });
    act(() => area(2).focus());
    type(area(2), 'a');
    await tick(800);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    type(area(2), 'ab');
    await act(async () => { area(2).blur(); });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    res[0](okSeg(2, 'a'));
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).description).toBe('ab');
    res[1](okSeg(2, 'ab'));
    await settle();
    await tick(2000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(area(2).value).toBe('ab');
    expect(latest[1].description).toBe('ab');
  });

  it('a second save is only sent after the first returns, so responses cannot arrive out of order', async () => {
    const res = deferred();
    mount({ initial: four() });
    type(area(2), 'a');
    await tick(800);
    type(area(2), 'ab');
    await tick(800);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    res[0](okSeg(2, 'a'));
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    res[1](okSeg(2, 'ab'));
    await settle();
    expect(area(2).value).toBe('ab');
    expect(latest[1].description).toBe('ab');
  });

  it('typing during an in-flight save keeps the typed text', async () => {
    const res = deferred();
    mount({ initial: four() });
    type(area(2), 'a');
    await tick(800);
    type(area(2), 'abc');
    res[0](okSeg(2, 'a'));
    await settle();
    expect(area(2).value).toBe('abc');
  });

  it('a structural action waits for the row save before sending the op', async () => {
    const res = deferred();
    mount({ initial: four() });
    type(area(2), 'x');
    await click(within(2, 'Gộp với đoạn sau'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/description');
    res[0](okSeg(2, 'x'));
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ op: 'merge', idx: 2 });
  });
});

describe('client validation and Vietnamese errors', () => {
  const VI_SPLIT = 'Vị trí cắt phải nằm trong đoạn, mỗi nửa dài ít nhất 0,1 giây';
  const VI_START = 'Vị trí bắt đầu mới phải để mỗi đoạn dài ít nhất 0,1 giây';
  it('split needs both halves of at least 0.1 s', async () => {
    mount({ initial: four() });
    for (const p of [10.05, 29.95, 10, 30]) {
      playhead = p;
      await click(within(2, 'Tách tại playhead'));
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(4);
    expect(toastError).toHaveBeenLastCalledWith(VI_SPLIT);
    playhead = 10.1;
    fetchMock.mockResolvedValue(reply({ segments: four() }));
    await click(within(2, 'Tách tại playhead'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it('setStart must keep the previous and current segment at least 0.1 s', async () => {
    mount({ initial: four() });
    for (const p of [0.05, 29.95, 30]) {
      playhead = p;
      await click(within(2, 'Đặt bắt đầu'));
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenLastCalledWith(VI_START);
  });
  it('a nudge that would leave a segment shorter than 0.1 s is refused', async () => {
    mount({ initial: [mk(1, 0, 10), mk(2, 10, 10.1), mk(3, 10.1, 20)] });
    await click(within(2, 'Tiến bắt đầu 0,1 giây'));
    await click(within(3, 'Lùi bắt đầu 0,1 giây'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledTimes(2);
  });
  it('a 422 shows only Vietnamese text', async () => {
    fetchMock.mockResolvedValueOnce(reply({ error: 'Segment 3 does not exist' }, 422));
    mount({ initial: four() });
    await click(within(2, 'Gộp với đoạn sau'));
    const msg = String(toastError.mock.calls[0][0]);
    expect(msg).toBe('Giá trị không hợp lệ, vị trí đoạn nằm ngoài phạm vi cho phép');
    expect(container.textContent).not.toMatch(/Segment|does not exist/);
  });
  it('a describe 409 job-active shows the mapped Vietnamese message', async () => {
    fetchMock.mockResolvedValueOnce(reply({ error: 'A describe job is already queued or running', code: 'JOB_ACTIVE' }, 409));
    mount({ initial: four() });
    await click(within(2, 'Mô tả lại đoạn này'));
    expect(toastError).toHaveBeenCalledWith('Đã có tác vụ đang chạy');
  });
});

describe('playhead updates stay out of the list render path', () => {
  it('a timeupdate re-renders Timeline but not the segment rows', async () => {
    const store = createPlayhead();
    const commits: string[] = [];
    const segs = four();
    const stable = { projectId: 7, segments: segs, onSegments: () => {}, reload: async () => {}, seek: () => {}, getPlayhead: () => store.get(), busy: false, describing: false, focusedIdx: null, onFocusSeg: () => {}, onDescribeStarted: () => {} };
    act(() =>
      root.render(
        createElement('div', null,
          createElement(Timeline, { segments: segs, durationSec: 100, playhead: store, focusedIdx: null, onSelect: () => {} }),
          createElement(Profiler, { id: 'list', onRender: () => commits.push('list') }, createElement(SegmentList, stable)),
        ),
      ),
    );
    const before = commits.length;
    const marker = () => (container.querySelector('[data-playhead]') as HTMLElement).style.left;
    expect(marker()).toBe('0%');
    act(() => store.set(50));
    expect(marker()).toBe('50%');
    expect(commits.length).toBe(before);
  });
});
