// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reply, tick } from '../../admin/ui-helpers.test-util';
import ProjectEditorPage from './page';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('next/navigation', () => ({ useParams: () => ({ id: '7' }) }));
vi.mock('next/link', () => ({ default: ({ children, href }: any) => createElement('a', { href }, children) }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;
let project: any;
let jobs: any[];
let jobStatus: Record<number, any>;
let calls: string[];

const ENGLISH = /\b(failed|error|ffmpeg|timed out|Internal|proxy)\b/i;

beforeEach(() => {
  project = { id: 7, title: 'P', mode: 'raw', status: 'ready_for_edit', durationSec: 10, hasSource: true, hasProxy: true, hasNumbered: false };
  jobs = [];
  jobStatus = {};
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    if (url === '/api/projects/7') return reply(project);
    if (url === '/api/projects/7/jobs') return reply({ jobs });
    if (url === '/api/projects/7/segments') return reply({ segments: [{ id: 1, idx: 1, startSec: 0, endSec: 10, description: '', descriptionEdited: false, stale: false }] });
    if (url === '/api/projects/7/options') return reply({ segments: [] });
    const m = /^\/api\/jobs\/(\d+)$/.exec(url);
    if (m) return reply(jobStatus[Number(m[1])]);
    return reply({}, 404);
  }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const mount = async () => {
  await act(async () => {
    root.render(createElement(ProjectEditorPage));
  });
  await tick();
  await tick();
};

describe('project editor page', () => {
  it('a failed detect_cuts job shows a Vietnamese failed banner without raw English', async () => {
    project.status = 'failed';
    jobs = [
      { id: 1, type: 'proxy', status: 'done', progress: 100, error: null },
      { id: 2, type: 'detect_cuts', status: 'failed', progress: 50, error: 'ffmpeg exited with code 1: scene detection timed out' },
    ];
    await mount();
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe('Xử lý video thất bại. Vui lòng thử lại.');
    expect(container.textContent).not.toMatch(ENGLISH);
  });

  it('after a reload during a render, the running burn_in job shows progress and the project is refetched once when it ends', async () => {
    vi.useFakeTimers();
    jobs = [{ id: 5, type: 'burn_in', status: 'running', progress: 40, error: null }];
    jobStatus[5] = { status: 'running', progress: 40, error: null };
    await act(async () => {
      root.render(createElement(ProjectEditorPage));
    });
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
    }
    const bar = [...container.querySelectorAll('[role="progressbar"]')].find((b) => b.parentElement?.textContent?.includes('Đang xuất video'));
    expect(bar?.getAttribute('aria-valuenow')).toBe('40');
    const projectFetches = () => calls.filter((u) => u === '/api/projects/7').length;
    const before = projectFetches();
    jobs = [{ id: 5, type: 'burn_in', status: 'done', progress: 100, error: null }];
    jobStatus[5] = { status: 'done', progress: 100, error: null };
    project.hasNumbered = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2100);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(projectFetches()).toBe(before + 1);
    expect(container.textContent).not.toContain('Đang xuất video');
    expect(container.textContent).toContain('Tải video có số');
  });
});
