// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buttonByText, byLabel, click, reply, tick, type } from '../ui-helpers.test-util';
import SettingsPage from './page';

const toastSuccess = vi.fn();
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: (...a: unknown[]) => toastSuccess(...a) } }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const SETTINGS = {
  settings: {
    optionCount: { value: 3, default: 3, min: 3, max: 5 },
    burnInSeconds: { value: 3, default: 3, min: 0.5, max: 30 },
    sceneThreshold: { value: 0.3, default: 0.3, min: 0.05, max: 0.95 },
    geminiModel: { value: 'gemini-2.5-flash', default: 'gemini-2.5-flash' },
  },
};
type Call = { url: string; method: string; body: any };
let root: Root;
let container: HTMLElement;
let calls: Call[];
let handler: (c: Call) => unknown;

beforeEach(async () => {
  calls = [];
  toastSuccess.mockClear();
  handler = () => reply({ ok: true });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const c = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    if (url === '/api/admin/settings' && c.method === 'GET') return reply(SETTINGS);
    if (url.startsWith('/api/admin/prompts') && c.method === 'GET') {
      const name = new URL(url, 'http://x').searchParams.get('name');
      return reply({
        versions: [{ version: 2, active: true, length: 40 }, { version: 1, active: false, length: 30 }],
        activeVersion: 2,
        activeBody: `active ${name} {N}`,
        fileDefaultBody: 'file default',
      });
    }
    return handler(c);
  }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(createElement(SettingsPage)); });
  await tick();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('settings page', () => {
  it('loads the four settings with min/max hints', () => {
    expect(byLabel(container, 'Số phương án bình luận').value).toBe('3');
    expect(byLabel(container, 'Model Gemini').value).toBe('gemini-2.5-flash');
    expect(container.textContent).toContain('3 đến 5');
    expect(container.textContent).toContain('0,5 đến 30');
  });

  it('shows per-field Vietnamese validation messages and does not send', async () => {
    await type(byLabel(container, 'Số phương án bình luận'), '6');
    await type(byLabel(container, 'Số giây hiển thị số'), '99');
    await type(byLabel(container, 'Ngưỡng tách cảnh'), '0.01');
    await type(byLabel(container, 'Model Gemini'), 'bad model');
    await click(buttonByText(container, 'Lưu cài đặt'));
    expect(container.textContent).toContain('Giá trị phải là số nguyên từ 3 đến 5');
    expect(container.textContent).toContain('Giá trị phải từ 0,5 đến 30');
    expect(container.textContent).toContain('Giá trị phải từ 0,05 đến 0,95');
    expect(container.textContent).toContain('Tên model chỉ gồm chữ, số, . _ - /');
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('saves valid values once, disables the button while saving and toasts', async () => {
    let release!: (v: unknown) => void;
    handler = () => new Promise((r) => { release = r; });
    await type(byLabel(container, 'Số phương án bình luận'), '4');
    await click(buttonByText(container, 'Lưu cài đặt'));
    expect(buttonByText(container, 'Đang lưu...')!.disabled).toBe(true);
    await click(buttonByText(container, 'Đang lưu...'));
    await act(async () => release(reply({ ok: true })));
    await tick();
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts).toHaveLength(1);
    expect(puts[0].body).toEqual({ optionCount: 4, burnInSeconds: 3, sceneThreshold: 0.3, geminiModel: 'gemini-2.5-flash' });
    expect(toastSuccess).toHaveBeenCalled();
  });

  it('maps server INVALID_SETTING to Vietnamese text', async () => {
    handler = () => reply({ error: 'Invalid value SERVER-TEXT', code: 'INVALID_SETTING', field: 'optionCount' }, 400);
    await click(buttonByText(container, 'Lưu cài đặt'));
    await tick();
    expect(container.textContent).toContain('Giá trị cài đặt không hợp lệ');
    expect(container.textContent).not.toContain('SERVER-TEXT');
  });

  it('prompt tab: preloads the active body, counts characters and saves a new version', async () => {
    await click(buttonByText(container, 'Prompt'));
    await tick();
    const ta = byLabel(container, 'Nội dung prompt');
    expect(ta.value).toBe('active describe {N}');
    expect(container.textContent).toContain('19 ký tự');
    expect(container.textContent).toContain('{N}');
    expect(container.textContent).toContain('Phiên bản 2');
    await type(ta, 'no placeholder here at all');
    expect(container.textContent).toContain('Prompt mô tả phải chứa {N}');
    expect(buttonByText(container, 'Lưu thành phiên bản mới')!.disabled).toBe(true);
    await type(ta, 'a new body with {N} in it');
    await click(buttonByText(container, 'Lưu thành phiên bản mới'));
    await tick();
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ url: '/api/admin/prompts', body: { name: 'describe', body: 'a new body with {N} in it' } });
  });

  it('prompt tab: activate an older version and restore the file default', async () => {
    await click(buttonByText(container, 'Prompt'));
    await tick();
    await click(buttonByText(container, 'Kích hoạt'));
    await tick();
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ body: { name: 'describe', activate: 1 } });
    await click(buttonByText(container, 'Khôi phục mặc định (file)'));
    await tick();
    expect(calls.filter((c) => c.method === 'POST')[1]).toMatchObject({ body: { name: 'describe', restoreDefault: true } });
  });
});
