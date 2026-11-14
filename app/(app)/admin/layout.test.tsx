// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import AdminLayout from './layout';

let auth: any;
vi.mock('@/context/AuthContext', () => ({ useAuth: () => auth }));
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

async function render() {
  const c = document.createElement('div');
  await act(async () => { createRoot(c).render(createElement(AdminLayout, null, createElement('p', null, 'SECRET-CHILD'))); });
  return c.textContent;
}
describe('admin layout guard', () => {
  it('renders nothing while loading', async () => {
    auth = { user: null, loading: true };
    expect(await render()).toBe('');
  });
  it('shows the Vietnamese denial to non-admins without the children', async () => {
    auth = { user: { role: 'user' }, loading: false };
    const t = await render();
    expect(t).toContain('Bạn không có quyền truy cập');
    expect(t).not.toContain('SECRET-CHILD');
  });
  it('renders children for admins', async () => {
    auth = { user: { role: 'admin' }, loading: false };
    expect(await render()).toContain('SECRET-CHILD');
  });
});
