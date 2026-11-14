import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeDb, createTestDb, resetDb } from '@/db/testing';
import { getSetting, setSetting } from './settings';

beforeAll(() => createTestDb());
afterAll(() => closeDb());
beforeEach(() => resetDb());

describe('settings', () => {
  it('returns the fallback when unset and the stored value after set (upsert)', async () => {
    expect(await getSetting('sceneThreshold', 0.3)).toBe(0.3);
    await setSetting('sceneThreshold', 0.5);
    expect(await getSetting('sceneThreshold', 0.3)).toBe(0.5);
    await setSetting('sceneThreshold', 0.1);
    expect(await getSetting('sceneThreshold', 0.3)).toBe(0.1);
    await setSetting('obj', { a: 1 });
    expect(await getSetting('obj', {})).toEqual({ a: 1 });
  });
});
