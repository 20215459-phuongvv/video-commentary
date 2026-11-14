// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reply, tick, type } from '../../admin/ui-helpers.test-util';
import NewProjectPage from './page';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;
let onCreate: () => unknown;
let onChunk: () => unknown;
let chunkHeaders: Record<string, string>[];
const ENGLISH = /File too large|Upload already completed|Internal server error|Upload parameters|Chunk|Lỗi \d{3}/;

beforeEach(async () => {
  push.mockReset();
  chunkHeaders = [];
  onCreate = () => reply({ id: 3 });
  onChunk = () => reply({ received: 1, total: 1 });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (url === '/api/projects' && method === 'POST') return onCreate();
    if (url === '/api/projects/3/upload' && method === 'GET') return reply({ received: [] });
    if (url.startsWith('/api/projects/3/upload?') && method === 'PUT') {
      chunkHeaders.push(Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])));
      return onChunk();
    }
    return reply({}, 404);
  }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(createElement(NewProjectPage));
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function submit() {
  await type(container.querySelector('#title') as HTMLInputElement, 'Phim');
  const input = container.querySelector('#file') as HTMLInputElement;
  const file = new File(['abc'], 'a.mp4', { type: 'video/mp4' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => {
    (container.querySelector('form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  for (let i = 0; i < 5; i++) await tick();
}

describe('new project page', () => {
  it('sends the CSRF upload headers with each chunk', async () => {
    await submit();
    expect(chunkHeaders[0]).toMatchObject({ 'x-requested-with': 'fetch', 'content-type': 'application/octet-stream' });
    expect(push).toHaveBeenCalledWith('/projects/3');
  });
  it.each([
    ['413 file too large', () => reply({ error: 'File too large', code: 'FILE_TOO_LARGE' }, 413), 'Tệp quá lớn'],
    ['409 upload completed', () => reply({ error: 'Upload already completed', code: 'UPLOAD_COMPLETED' }, 409), 'Video của dự án này đã được tải lên xong'],
    ['409 parameters differ', () => reply({ error: 'Upload parameters differ from the first chunk', code: 'UPLOAD_MISMATCH' }, 409), 'Tệp khác với tệp đang tải dở'],
    ['422 chunk length', () => reply({ error: 'Chunk shorter than expected', code: 'CHUNK_SIZE_MISMATCH' }, 422), 'Dữ liệu tải lên bị lỗi'],
  ])('a chunk %s shows Vietnamese text only', async (_n, fn, msg) => {
    onChunk = fn;
    await submit();
    expect(container.textContent).toContain(msg);
    expect(container.textContent).not.toMatch(ENGLISH);
  });
  it('a 500 when creating the project shows Vietnamese text only', async () => {
    onCreate = () => reply({ error: 'Internal server error' }, 500);
    await submit();
    expect(container.textContent).toContain('Lỗi máy chủ, vui lòng thử lại sau');
    expect(container.textContent).not.toMatch(ENGLISH);
  });
});
