import { afterEach, describe, expect, it, vi } from 'vitest';
import { assertSameOrigin, assertUploadRequest, HttpError, readJson } from './http';

const req = (headers: Record<string, string>, body?: string, url = 'http://app.local/api/x', method = 'POST') =>
  new Request(url, { method, headers, body });

const codeOf = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === 'function' ? p() : p);
    return null;
  } catch (e) {
    expect(e).toBeInstanceOf(HttpError);
    return [(e as HttpError).status, (e as HttpError).code];
  }
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('readJson', () => {
  it('parses an application/json body (charset allowed)', async () => {
    expect(await readJson(req({ 'content-type': 'application/json; charset=utf-8' }, '{"a":1}'))).toEqual({ a: 1 });
  });
  it('rejects text/plain (a cross-site simple request) with 415 UNSUPPORTED_MEDIA_TYPE', async () => {
    expect(await codeOf(readJson(req({ 'content-type': 'text/plain' }, '{"a":1}')))).toEqual([415, 'UNSUPPORTED_MEDIA_TYPE']);
  });
  it('rejects a missing content type with 415', async () => {
    expect(await codeOf(readJson(req({}, '{"a":1}')))).toEqual([415, 'UNSUPPORTED_MEDIA_TYPE']);
  });
  it('form-encoded is rejected too', async () => {
    expect(await codeOf(readJson(req({ 'content-type': 'application/x-www-form-urlencoded' }, 'a=1')))).toEqual([415, 'UNSUPPORTED_MEDIA_TYPE']);
  });
  it('invalid JSON is 400', async () => {
    expect(await codeOf(readJson(req({ 'content-type': 'application/json' }, '{nope')))).toEqual([400, undefined]);
  });
  it('allowEmpty returns {} for an empty JSON request, but still requires the JSON content type', async () => {
    expect(await readJson(req({ 'content-type': 'application/json' }), { allowEmpty: true })).toEqual({});
    expect(await codeOf(readJson(req({}), { allowEmpty: true }))).toEqual([415, 'UNSUPPORTED_MEDIA_TYPE']);
  });
  it('without allowEmpty an empty body is 400', async () => {
    expect(await codeOf(readJson(req({ 'content-type': 'application/json' })))).toEqual([400, undefined]);
  });
  it('a foreign Origin is 403 BAD_ORIGIN even with a JSON content type', async () => {
    expect(await codeOf(readJson(req({ 'content-type': 'application/json', origin: 'https://evil.test' }, '{}')))).toEqual([403, 'BAD_ORIGIN']);
  });
});

describe('assertSameOrigin', () => {
  it('no Origin header passes (same-origin GET-like or non-browser client)', () => {
    expect(() => assertSameOrigin(req({}))).not.toThrow();
  });
  it('Origin matching the Host header passes', () => {
    expect(() => assertSameOrigin(req({ origin: 'http://app.local', host: 'app.local' }))).not.toThrow();
    expect(() => assertSameOrigin(req({ origin: 'http://APP.local:3000' }, undefined, 'http://app.local:3000/api/x'))).not.toThrow();
  });
  it('Origin matching APP_URL passes even when Host differs (reverse proxy)', () => {
    vi.stubEnv('APP_URL', 'https://app.example.com');
    expect(() => assertSameOrigin(req({ origin: 'https://app.example.com', host: '127.0.0.1:3000' }))).not.toThrow();
  });
  it('foreign or null Origin is 403 BAD_ORIGIN', async () => {
    expect(await codeOf(() => assertSameOrigin(req({ origin: 'https://evil.test', host: 'app.local' })))).toEqual([403, 'BAD_ORIGIN']);
    expect(await codeOf(() => assertSameOrigin(req({ origin: 'null' })))).toEqual([403, 'BAD_ORIGIN']);
  });
});

describe('assertUploadRequest', () => {
  it('requires X-Requested-With: fetch or application/octet-stream', async () => {
    expect(await codeOf(() => assertUploadRequest(req({}, 'x', undefined, 'PUT')))).toEqual([415, 'UNSUPPORTED_MEDIA_TYPE']);
    expect(await codeOf(() => assertUploadRequest(req({ 'content-type': 'text/plain' }, 'x', undefined, 'PUT')))).toEqual([415, 'UNSUPPORTED_MEDIA_TYPE']);
    expect(() => assertUploadRequest(req({ 'x-requested-with': 'fetch' }, 'x', undefined, 'PUT'))).not.toThrow();
    expect(() => assertUploadRequest(req({ 'content-type': 'application/octet-stream' }, 'x', undefined, 'PUT'))).not.toThrow();
  });
  it('checks the Origin too', async () => {
    expect(await codeOf(() => assertUploadRequest(req({ 'x-requested-with': 'fetch', origin: 'https://evil.test' }, 'x', undefined, 'PUT')))).toEqual([
      403,
      'BAD_ORIGIN',
    ]);
  });
});
