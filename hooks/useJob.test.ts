// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useJob, type JobState } from './useJob';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let last: JobState;
function Probe({ id }: { id: number | null | undefined }) {
  last = useJob(id);
  return null;
}
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

let fetchMock: ReturnType<typeof vi.fn>;
const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(id: number | null | undefined) {
  const el = document.createElement('div');
  const root = createRoot(el);
  act(() => root.render(createElement(Probe, { id })));
  return root;
}

describe('useJob', () => {
  it('polls every 2s while running and stops at done', async () => {
    fetchMock
      .mockResolvedValueOnce(reply({ status: 'running', progress: 10, error: null }))
      .mockResolvedValueOnce(reply({ status: 'running', progress: 50, error: null }))
      .mockResolvedValue(reply({ status: 'done', progress: 100, error: null }));
    const root = mount(7);
    await flush();
    expect(last).toMatchObject({ status: 'running', progress: 10 });
    await tick(2000);
    expect(last.progress).toBe(50);
    await tick(2000);
    expect(last).toMatchObject({ status: 'done', progress: 100 });
    const n = fetchMock.mock.calls.length;
    await tick(10000);
    expect(fetchMock.mock.calls.length).toBe(n);
    act(() => root.unmount());
  });

  it('does not poll for null id', async () => {
    const root = mount(null);
    await tick(10000);
    expect(fetchMock).not.toHaveBeenCalled();
    act(() => root.unmount());
  });

  it('stops polling on unmount', async () => {
    fetchMock.mockResolvedValue(reply({ status: 'running', progress: 1, error: null }));
    const root = mount(1);
    await flush();
    act(() => root.unmount());
    const n = fetchMock.mock.calls.length;
    await tick(10000);
    expect(fetchMock.mock.calls.length).toBe(n);
  });

  it('exposes an error and keeps polling when fetch fails', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('net'))
      .mockResolvedValue(reply({ status: 'done', progress: 100, error: null }));
    const root = mount(1);
    await flush();
    expect(last.error).toBe('Không tải được trạng thái');
    await tick(2000);
    expect(last).toMatchObject({ status: 'done', error: null });
    act(() => root.unmount());
  });
});
