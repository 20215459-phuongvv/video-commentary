// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useOptions } from './useOptions';
import type { JobStatus } from './useJob';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;
let fetchMock: any;
let state: ReturnType<typeof useOptions>;

function H({ jobStatus, enabled = true }: { jobStatus: JobStatus | null; enabled?: boolean }) {
  state = useOptions(7, { jobStatus, enabled });
  return null;
}
const render = async (p: { jobStatus: JobStatus | null; enabled?: boolean }) => {
  await act(async () => root.render(createElement(H, p)));
};

beforeEach(() => {
  fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ segments: [{ segmentId: 1, idx: 1, options: [] }] }) }));
  vi.stubGlobal('fetch', fetchMock);
  container = document.createElement('div');
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

describe('useOptions', () => {
  it('loads once, then refetches exactly once after the comment job finishes', async () => {
    await render({ jobStatus: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/projects/7/options');
    expect(state.segments).toHaveLength(1);
    await render({ jobStatus: 'queued' });
    await render({ jobStatus: 'running' });
    await render({ jobStatus: 'running' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await render({ jobStatus: 'done' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await render({ jobStatus: 'done' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('a failed job also refetches once; disabled hook does not fetch', async () => {
    await render({ jobStatus: null, enabled: false });
    expect(fetchMock).toHaveBeenCalledTimes(0);
    await render({ jobStatus: 'running', enabled: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await render({ jobStatus: 'failed', enabled: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shows a Vietnamese error when loading fails', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ error: 'Internal server error' }) });
    await render({ jobStatus: null });
    expect(state.error).toBe('Không tải được danh sách bình luận.');
  });
});
