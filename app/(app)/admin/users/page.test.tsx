// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buttonByText, byLabel, click, reply, tick, type } from '../ui-helpers.test-util';
import UsersPage from './page';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 1, email: 'a@x.io', name: 'A', role: 'admin' }, loading: false, logout: async () => {} }) }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let container: HTMLElement;
let calls: { url: string; method: string; body: any }[];
let handler: (c: { url: string; method: string; body: any }) => unknown;
let users: any[];

beforeEach(async () => {
  users = [
    { email: 'a@x.io', role: 'admin', addedBy: 'seed', createdAt: '2026-01-01T00:00:00Z' },
    { email: 'b@x.io', role: 'user', addedBy: 'a@x.io', createdAt: '2026-01-02T00:00:00Z' },
  ];
  calls = [];
  handler = () => reply({});
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const c = { url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    if (c.method === 'GET') return reply({ users });
    return handler(c);
  }));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => { root.render(createElement(UsersPage)); });
  await tick();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('users page', () => {
  it('renders a row per user and marks the own row', () => {
    expect(container.textContent).toContain('b@x.io');
    expect(container.querySelectorAll('tbody tr')).toHaveLength(2);
    const own = [...container.querySelectorAll('tbody tr')].find((r) => r.textContent!.includes('a@x.io'))!;
    expect(own.textContent).toContain('Bạn');
    expect(container.querySelectorAll('tbody tr')[1].textContent).not.toContain('Bạn');
  });

  it('adds a user and reloads', async () => {
    handler = () => reply({ user: {} }, 201);
    await type(byLabel(container, 'Email'), 'new@x.io');
    await type(byLabel(container, 'Vai trò'), 'admin');
    await click(buttonByText(container, 'Thêm'));
    await tick();
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ url: '/api/admin/users', body: { email: 'new@x.io', role: 'admin' } });
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(2);
  });

  it('shows Vietnamese-only errors for EMAIL_EXISTS and ignores server text', async () => {
    handler = () => reply({ error: 'Email already exists SERVER-TEXT', code: 'EMAIL_EXISTS' }, 409);
    await type(byLabel(container, 'Email'), 'b@x.io');
    await click(buttonByText(container, 'Thêm'));
    await tick();
    expect(container.textContent).toContain('Email này đã có trong danh sách');
    expect(container.textContent).not.toContain('SERVER-TEXT');
    expect(buttonByText(container, 'Thêm')!.disabled).toBe(false);
  });

  it('removes a user after confirming in the dialog', async () => {
    await click(container.querySelector('[aria-label="Xóa b@x.io"]'));
    await tick();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(document.body.textContent).toContain('b@x.io');
    await click(buttonByText(document.body, 'Xác nhận xóa'));
    await tick();
    expect(calls.find((c) => c.method === 'DELETE')).toMatchObject({ url: '/api/admin/users/b%40x.io' });
  });

  it('shows the Vietnamese LAST_ADMIN message, never the server text', async () => {
    handler = () => reply({ error: 'Cannot remove the last admin SERVER-TEXT', code: 'LAST_ADMIN' }, 409);
    await click(container.querySelector('[aria-label="Xóa a@x.io"]'));
    await tick();
    await click(buttonByText(document.body, 'Xác nhận xóa'));
    await tick();
    expect(document.body.textContent).toContain('Không thể xóa hoặc hạ quyền quản trị viên cuối cùng');
    expect(document.body.textContent).not.toContain('SERVER-TEXT');
  });

  it('changes a role through PATCH and reports LAST_ADMIN in Vietnamese', async () => {
    handler = () => reply({ error: 'x SERVER-TEXT', code: 'LAST_ADMIN' }, 409);
    await type(byLabel(container, 'Vai trò của a@x.io'), 'user');
    await tick();
    expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({ url: '/api/admin/users/a%40x.io', body: { role: 'user' } });
    expect(container.textContent).toContain('Không thể xóa hoặc hạ quyền quản trị viên cuối cùng');
    expect(container.textContent).not.toContain('SERVER-TEXT');
  });

  it('keeps one request in flight: add button is disabled while saving', async () => {
    let release!: (v: unknown) => void;
    handler = () => new Promise((r) => { release = r; });
    await type(byLabel(container, 'Email'), 'new@x.io');
    await click(buttonByText(container, 'Thêm'));
    expect(buttonByText(container, 'Thêm')!.disabled).toBe(true);
    await click(buttonByText(container, 'Thêm'));
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    await act(async () => release(reply({}, 201)));
    await tick();
    expect(byLabel(container, 'Email').value).toBe('');
    await type(byLabel(container, 'Email'), 'again@x.io');
    expect(buttonByText(container, 'Thêm')!.disabled).toBe(false);
  });
});
