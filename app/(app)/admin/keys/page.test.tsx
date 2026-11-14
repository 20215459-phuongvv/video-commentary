// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buttonByText, byLabel, click, reply, tick, type } from '../ui-helpers.test-util';
import KeysPage from './page';

const toastError = vi.fn();
vi.mock('sonner', () => ({ toast: { error: (...a: unknown[]) => toastError(...a), success: vi.fn() } }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;
let handler: (method: string) => unknown;
const ENGLISH = /already exists|required|not found|Internal server error|rejected/i;

beforeEach(async () => {
  toastError.mockReset();
  handler = () => reply({});
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method === 'GET') return reply({ keys: [{ id: 1, label: 'A', status: 'active', last4: 'abcd', last_error: null, cooldown_until: null }] });
    return handler(method);
  }));
  vi.stubGlobal('confirm', () => true);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(createElement(KeysPage));
  });
  await tick();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const addKey = async () => {
  await type(byLabel(container, 'Nhãn'), 'B');
  await type(byLabel(container, 'Gemini API key'), 'AIzaSy-secret');
  await click(buttonByText(container, 'Thêm key'));
  await tick();
};

describe('keys page errors are Vietnamese', () => {
  it.each([
    [409, { error: 'This key already exists', code: 'KEY_EXISTS' }, 'API key này đã tồn tại'],
    [400, { error: 'label and key are required', code: 'INVALID_KEY' }, 'Cần nhập tên và giá trị API key'],
    [500, { error: 'Internal server error' }, 'Lỗi máy chủ, vui lòng thử lại sau'],
    [403, { error: 'Cross-origin request rejected', code: 'BAD_ORIGIN' }, 'Yêu cầu bị từ chối vì không xuất phát từ trang của ứng dụng'],
  ])('add key %i shows the mapped message, never server text', async (status, body, msg) => {
    handler = () => reply(body, status);
    await addKey();
    expect(toastError).toHaveBeenCalledWith(msg);
    expect(String(toastError.mock.calls[0][0])).not.toMatch(ENGLISH);
    expect(container.textContent).not.toMatch(ENGLISH);
  });
  it('a failed delete shows the mapped message', async () => {
    handler = () => reply({ error: 'Key not found' }, 404);
    await click(buttonByText(container, 'Xóa'));
    await tick();
    expect(toastError).toHaveBeenCalledWith('Không tìm thấy dữ liệu');
  });
});
