import { describe, expect, it, vi } from 'vitest';
import { createPathProbe, resolveBinary } from './binaries';

describe('resolveBinary', () => {
  it('FFMPEG_PATH (configured) wins over everything', () => {
    const onPath = vi.fn(() => true);
    expect(resolveBinary('ffmpeg', { configured: '/opt/ff/ffmpeg', onPath, staticPath: '/static/ffmpeg' })).toBe('/opt/ff/ffmpeg');
    expect(onPath).not.toHaveBeenCalled();
  });
  it('then the system binary on PATH', () => {
    expect(resolveBinary('ffmpeg', { onPath: () => true, staticPath: '/static/ffmpeg' })).toBe('ffmpeg');
    expect(resolveBinary('ffprobe', { onPath: () => true, staticPath: '/static/ffprobe' })).toBe('ffprobe');
  });
  it('then the ffmpeg-static / ffprobe-static fallback (dev only)', () => {
    expect(resolveBinary('ffmpeg', { onPath: () => false, staticPath: '/static/ffmpeg' })).toBe('/static/ffmpeg');
  });
  it('with nothing available it still returns the bare name (spawn then fails with a clear ENOENT)', () => {
    expect(resolveBinary('ffprobe', { onPath: () => false, staticPath: null })).toBe('ffprobe');
  });
});

describe('createPathProbe', () => {
  it('spawns `<name> -version` once per name and caches the answer', () => {
    const spawn = vi.fn((name: string, _args: string[], _opts: object) => ({ status: name === 'ffmpeg' ? 0 : null, error: name === 'ffmpeg' ? undefined : new Error('ENOENT') }));
    const onPath = createPathProbe(spawn as any);
    expect(onPath('ffmpeg')).toBe(true);
    expect(onPath('ffmpeg')).toBe(true);
    expect(onPath('ffprobe')).toBe(false);
    expect(onPath('ffprobe')).toBe(false);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[0][1]).toEqual(['-version']);
  });
});
