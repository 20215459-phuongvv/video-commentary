import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeDb, createTestDb, resetDb } from '@/db/testing';
import { query } from '@/db/client';
import { getPrompt, defaultPrompt } from '@/lib/prompts/templates';
import { getValidatedSetting } from '@/lib/settings';
import * as users from './users/route';
import * as userItem from './users/[email]/route';
import * as settings from './settings/route';
import * as prompts from './prompts/route';

beforeAll(async () => { await createTestDb(); });
afterAll(async () => { await closeDb(); });
beforeEach(async () => {
  await resetDb();
  Object.assign(process.env, { MODE: 'test', SESSION_SECRET: 'test-secret-0123456789-0123456789-abcdef', KEY_ENCRYPTION_SECRET: 'k'.repeat(32), DATABASE_URL: 'postgres://unused' });
});

const json = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://x${url}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });

async function cookieFor(email: string) {
  Object.assign(process.env, { MODE: 'production', GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' });
  const { SESSION_COOKIE, signSession } = await import('@/lib/auth/session');
  return { cookie: `${SESSION_COOKIE}=${await signSession(email)}` };
}
const allow = (email: string, role: 'admin' | 'user' = 'user') =>
  query('INSERT INTO allowed_emails (email, role, added_by) VALUES ($1,$2,$3)', [email, role, 'seed']);
const addUser = (body: unknown) => users.POST(json('POST', '/api/admin/users', body));
const patchUser = (email: string, role: string, h = {}) =>
  userItem.PATCH(json('PATCH', `/api/admin/users/${encodeURIComponent(email)}`, { role }, h), { params: { email: encodeURIComponent(email) } });
const delUser = (email: string, h = {}) =>
  userItem.DELETE(json('DELETE', `/api/admin/users/${encodeURIComponent(email)}`, undefined, h), { params: { email: encodeURIComponent(email) } });
const logs = (action: string) => query<{ target: string | null; detail: any }>('SELECT target, detail FROM activity_logs WHERE action = $1', [action]);

describe('admin users', () => {
  it('lists, adds with normalized email and rejects duplicates case-insensitively', async () => {
    const res = await addUser({ email: '  Alice@Example.COM ', role: 'user' });
    expect(res.status).toBe(201);
    const dup = await addUser({ email: 'ALICE@example.com', role: 'admin' });
    expect(dup.status).toBe(409);
    expect((await dup.json()).code).toBe('EMAIL_EXISTS');
    expect((await addUser({ email: 'not-an-email', role: 'user' })).status).toBe(400);
    expect((await addUser({ email: 'b@x.io', role: 'root' })).status).toBe(400);
    const list = await (await users.GET(json('GET', '/api/admin/users'))).json();
    expect(list.users).toEqual([expect.objectContaining({ email: 'alice@example.com', role: 'user', addedBy: 'test-admin@local' })]);
    expect((await query('SELECT email FROM allowed_emails')).map((r: any) => r.email)).toEqual(['alice@example.com']);
  });

  it('cannot remove the last admin', async () => {
    await allow('a@x.io', 'admin');
    await allow('u@x.io');
    const res = await delUser('a@x.io');
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('LAST_ADMIN');
    expect((await patchUser('a@x.io', 'user')).status).toBe(409);
    expect((await delUser('u@x.io')).status).toBe(200);
    expect((await delUser('nobody@x.io')).status).toBe(404);
  });

  it('an admin cannot remove or demote themselves when they are the last admin, but can when another exists', async () => {
    await allow('a@x.io', 'admin');
    const h = await cookieFor('a@x.io');
    expect((await delUser('a@x.io', h)).status).toBe(409);
    expect((await patchUser('a@x.io', 'user', h)).status).toBe(409);
    await allow('b@x.io', 'admin');
    expect((await patchUser('a@x.io', 'user', h)).status).toBe(200);
  });

  it('concurrent demotions of the last two admins leave at least one admin', async () => {
    await allow('a@x.io', 'admin');
    await allow('b@x.io', 'admin');
    const rs = await Promise.all([patchUser('a@x.io', 'user'), patchUser('b@x.io', 'user'), delUser('a@x.io'), delUser('b@x.io')]);
    expect(rs.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
    const admins = await query("SELECT 1 FROM allowed_emails WHERE role = 'admin'");
    expect(admins.length).toBeGreaterThanOrEqual(1);
  });

  it('removing an email keeps the users row', async () => {
    await allow('a@x.io', 'admin');
    await allow('u@x.io');
    await query("INSERT INTO users (email, name, role) VALUES ('u@x.io','U','user')");
    await delUser('u@x.io');
    expect((await query("SELECT 1 FROM users WHERE email='u@x.io'")).length).toBe(1);
  });

  it('each change writes an activity log row', async () => {
    await addUser({ email: 'n@x.io', role: 'user' });
    await allow('a@x.io', 'admin');
    await patchUser('n@x.io', 'admin');
    await delUser('n@x.io');
    expect((await logs('admin.user_add'))[0]).toMatchObject({ target: 'n@x.io', detail: { role: 'user' } });
    expect((await logs('admin.user_role'))[0]).toMatchObject({ target: 'n@x.io', detail: { role: 'admin' } });
    expect((await logs('admin.user_remove'))[0]).toMatchObject({ target: 'n@x.io' });
    await settings.PUT(json('PUT', '/api/admin/settings', { optionCount: 4 }));
    expect((await logs('admin.settings'))[0].detail).toEqual({ changed: { optionCount: 4 } });
    await prompts.POST(json('POST', '/api/admin/prompts', { name: 'comment', body: 'x'.repeat(30) }));
    expect(await logs('admin.prompt')).toHaveLength(1);
  });
});

describe('admin settings', () => {
  const put = (b: unknown) => settings.PUT(json('PUT', '/api/admin/settings', b));
  it('GET returns defaults and metadata', async () => {
    const body = await (await settings.GET(json('GET', '/api/admin/settings'))).json();
    expect(body.settings.optionCount).toMatchObject({ value: 3, default: 3, min: 3, max: 5 });
    expect(body.settings.burnInSeconds).toMatchObject({ value: 3, min: 0.5, max: 30 });
    expect(body.settings.sceneThreshold).toMatchObject({ value: 0.3, min: 0.05, max: 0.95 });
    expect(body.settings.geminiModel.value).toBe('gemini-2.5-flash');
  });
  it('optionCount 6 rejected', async () => {
    const res = await put({ optionCount: 6 });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'INVALID_SETTING', field: 'optionCount' });
  });
  it.each([
    ['optionCount', 2, false], ['optionCount', 3, true], ['optionCount', 5, true], ['optionCount', 4.5, false], ['optionCount', '4', false],
    ['burnInSeconds', 0.4, false], ['burnInSeconds', 0.5, true], ['burnInSeconds', 30, true], ['burnInSeconds', 30.1, false],
    ['sceneThreshold', 0.04, false], ['sceneThreshold', 0.05, true], ['sceneThreshold', 0.95, true], ['sceneThreshold', 0.96, false],
    ['geminiModel', '', false], ['geminiModel', 'gemini-2.5-pro', true], ['geminiModel', 'models/x.y_z', true], ['geminiModel', 'bad model', false], ['geminiModel', 'a'.repeat(101), false],
  ])('%s=%j valid=%s', async (k, v, ok) => {
    const res = await put({ [k]: v });
    expect(res.status).toBe(ok ? 200 : 400);
    if (ok) expect((await settings.GET(json('GET', '/x')).then((r) => r.json())).settings[k as string].value).toBe(v);
  });
  it('unknown key is 400', async () => {
    const res = await put({ nope: 1 });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('UNKNOWN_SETTING');
  });
  it('writes nothing when one key of the PUT is invalid', async () => {
    expect((await put({ optionCount: 4, burnInSeconds: 99 })).status).toBe(400);
    expect(await query('SELECT 1 FROM settings')).toHaveLength(0);
    expect(await logs('admin.settings')).toHaveLength(0);
  });
  it('validated reader falls back to the default for out-of-range stored values', async () => {
    await query("INSERT INTO settings (key, value) VALUES ('optionCount','9'), ('burnInSeconds','-1'), ('sceneThreshold','\"x\"'), ('geminiModel','\"bad model\"')");
    expect(await getValidatedSetting('optionCount')).toBe(3);
    expect(await getValidatedSetting('burnInSeconds')).toBe(3);
    expect(await getValidatedSetting('sceneThreshold')).toBe(0.3);
    expect(await getValidatedSetting('geminiModel')).toBe('gemini-2.5-flash');
  });
});

describe('admin prompts', () => {
  const post = (b: unknown) => prompts.POST(json('POST', '/api/admin/prompts', b));
  const get = (qs: string) => prompts.GET(json('GET', `/api/admin/prompts${qs}`));
  const body = (t: string) => `${t} ${'x'.repeat(30)} {N}`;

  it('saving a prompt creates version n+1 and activates it', async () => {
    expect((await post({ name: 'describe', body: body('one') })).status).toBe(201);
    const r2 = await post({ name: 'describe', body: `  ${body('two')}  ` });
    expect(await r2.json()).toMatchObject({ version: 2 });
    const list = await (await get('?name=describe')).json();
    expect(list.versions.map((v: any) => [v.version, v.active])).toEqual([[2, true], [1, false]]);
    expect(list.activeBody).toBe(body('two'));
    expect(list.fileDefaultBody).toBe(defaultPrompt('describe'));
    expect((await (await get('?name=describe&version=1')).json()).body).toBe(body('one'));
    expect(await getPrompt('describe')).toBe(body('two'));
  });
  it('two parallel creates yield n+1 and n+2 with exactly one active', async () => {
    await post({ name: 'comment', body: 'a'.repeat(25) });
    const rs = await Promise.all([post({ name: 'comment', body: 'b'.repeat(25) }), post({ name: 'comment', body: 'c'.repeat(25) })]);
    expect(rs.map((r) => r.status)).toEqual([201, 201]);
    const rows = await query<{ version: number; active: boolean }>("SELECT version, active FROM prompt_templates WHERE name='comment' ORDER BY version");
    expect(rows.map((r) => r.version)).toEqual([1, 2, 3]);
    expect(rows.filter((r) => r.active)).toHaveLength(1);
  });
  it('validates body length, name and the {N} placeholder', async () => {
    const r = await post({ name: 'describe', body: 'y'.repeat(30) });
    expect(r.status).toBe(400);
    expect((await r.json()).code).toBe('MISSING_PLACEHOLDER');
    expect((await post({ name: 'comment', body: 'y'.repeat(30) })).status).toBe(201);
    expect((await post({ name: 'comment', body: 'short' })).status).toBe(400);
    expect((await post({ name: 'comment', body: 'z'.repeat(60001) })).status).toBe(400);
    expect((await post({ name: 'other', body: 'z'.repeat(30) })).status).toBe(400);
    expect((await get('?name=other')).status).toBe(400);
  });
  it('activates an existing version (404 unknown) and restoreDefault falls back to the file', async () => {
    await post({ name: 'comment', body: 'a'.repeat(25) });
    await post({ name: 'comment', body: 'b'.repeat(25) });
    expect((await post({ name: 'comment', activate: 1 })).status).toBe(200);
    expect(await getPrompt('comment')).toBe('a'.repeat(25));
    expect((await post({ name: 'comment', activate: 9 })).status).toBe(404);
    expect((await post({ name: 'comment', restoreDefault: true })).status).toBe(200);
    expect(await getPrompt('comment')).toBe(defaultPrompt('comment'));
    expect(await query("SELECT 1 FROM prompt_templates WHERE active = true")).toHaveLength(0);
  });
  it('activity logs never contain prompt bodies', async () => {
    await post({ name: 'comment', body: 'SECRET-BODY '.repeat(5) });
    await post({ name: 'comment', activate: 1 });
    await post({ name: 'comment', restoreDefault: true });
    const rows = await query<{ detail: unknown }>("SELECT detail FROM activity_logs WHERE action='admin.prompt' ORDER BY id");
    expect(rows).toHaveLength(3);
    expect(JSON.stringify(rows)).not.toContain('SECRET-BODY');
    expect(rows[0].detail).toMatchObject({ name: 'comment', version: 1, action: 'create', length: 59 });
  });
});

describe('CSRF hardening on state-changing admin routes', () => {
  const raw = (headers: Record<string, string>, body = JSON.stringify({ email: 'csrf@x.com', role: 'admin' })) =>
    new Request('http://x/api/admin/users', { method: 'POST', headers, body });
  const added = async () => (await query('SELECT 1 FROM allowed_emails WHERE email = $1', ['csrf@x.com'])).length;

  it('a text/plain POST (cross-site simple request) is 415 UNSUPPORTED_MEDIA_TYPE and changes nothing', async () => {
    const res = await users.POST(raw({ 'content-type': 'text/plain' }));
    expect(res.status).toBe(415);
    expect(await res.json()).toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
    expect(await added()).toBe(0);
  });
  it('a foreign Origin is 403 BAD_ORIGIN and changes nothing', async () => {
    const res = await users.POST(raw({ 'content-type': 'application/json', origin: 'https://evil.test' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'BAD_ORIGIN' });
    expect(await added()).toBe(0);
  });
  it('a same-origin JSON request works', async () => {
    const res = await users.POST(raw({ 'content-type': 'application/json', origin: 'http://x' }));
    expect(res.status).toBe(201);
    expect(await added()).toBe(1);
  });
  it('settings PUT and DELETE also check the Origin', async () => {
    const put = await settings.PUT(json('PUT', '/api/admin/settings', { optionCount: 4 }, { origin: 'https://evil.test' }));
    expect(put.status).toBe(403);
    await allow('victim@x.com');
    const del = await delUser('victim@x.com', { origin: 'https://evil.test' });
    expect(del.status).toBe(403);
    expect((await query('SELECT 1 FROM allowed_emails WHERE email = $1', ['victim@x.com'])).length).toBe(1);
  });
});
