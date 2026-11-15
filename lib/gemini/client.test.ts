import { describe, expect, it, vi } from 'vitest';
import { RealGeminiTransport, TransientError, type GeminiSdk } from './client';

const req = { model: 'gemini-x', parts: [{ text: 'hi' }] };

function sdk(over: { generateContent?: (p: any) => Promise<any>; upload?: (p: any) => Promise<any>; get?: (p: any) => Promise<any> }): GeminiSdk {
  return {
    models: { generateContent: over.generateContent ?? (async () => ({ text: 'ok', usageMetadata: {} })) },
    files: {
      upload: over.upload ?? (async () => ({ name: 'files/1', state: 'ACTIVE', uri: 'u', mimeType: 'video/mp4' })),
      get: over.get ?? (async () => ({ name: 'files/1', state: 'ACTIVE', uri: 'u', mimeType: 'video/mp4' })),
    },
  };
}
const never = () => new Promise<any>(() => {});

describe('RealGeminiTransport usage', () => {
  it('counts thinking tokens as output and tool-use prompt tokens as input', async () => {
    const t = new RealGeminiTransport({
      sdk: async () =>
        sdk({
          generateContent: async () => ({
            text: 'x',
            usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 300, toolUsePromptTokenCount: 7 },
          }),
        }),
    });
    expect((await t.generate('k', req)).usage).toEqual({ inputTokens: 107, outputTokens: 320 });
  });
  it('missing counts are zero', async () => {
    const t = new RealGeminiTransport({ sdk: async () => sdk({ generateContent: async () => ({ text: 'x' }) }) });
    expect((await t.generate('k', req)).usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });
});

describe('RealGeminiTransport timeouts', () => {
  it('generate times out with a TransientError and aborts the SDK call', async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const t = new RealGeminiTransport({
        generateTimeoutMs: 1000,
        sdk: async () =>
          sdk({
            generateContent: (p) => {
              signal = p.config.abortSignal;
              return never();
            },
          }),
      });
      const p = t.generate('k', req);
      const assertion = expect(p).rejects.toThrow(TransientError);
      await vi.advanceTimersByTimeAsync(1001);
      await assertion;
      await expect(p).rejects.toThrow('Gemini request timed out');
      expect(signal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('defaults to 15 minutes for generate and 20 minutes for upload', () => {
    const t = new RealGeminiTransport() as any;
    expect(t.generateTimeoutMs).toBe(15 * 60 * 1000);
    expect(t.uploadTimeoutMs).toBe(20 * 60 * 1000);
  });

  it('upload times out (including PROCESSING polls) with a TransientError and stops polling', async () => {
    vi.useFakeTimers();
    try {
      const get = vi.fn(async () => ({ name: 'files/1', state: 'PROCESSING' }));
      const t = new RealGeminiTransport({
        uploadTimeoutMs: 10_000,
        pollMs: 1000,
        sdk: async () => sdk({ upload: async () => ({ name: 'files/1', state: 'PROCESSING' }), get }),
      });
      const p = t.uploadFile('k', '/tmp/x.mp4');
      const assertion = expect(p).rejects.toThrow('Gemini upload timed out');
      await vi.advanceTimersByTimeAsync(10_001);
      await assertion;
      const polls = get.mock.calls.length;
      expect(polls).toBeGreaterThan(3);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(get.mock.calls.length).toBe(polls);
    } finally {
      vi.useRealTimers();
    }
  });

  it('upload that never returns times out', async () => {
    vi.useFakeTimers();
    try {
      const t = new RealGeminiTransport({ uploadTimeoutMs: 5000, sdk: async () => sdk({ upload: never }) });
      const p = t.uploadFile('k', '/tmp/x.mp4');
      const assertion = expect(p).rejects.toBeInstanceOf(TransientError);
      await vi.advanceTimersByTimeAsync(5001);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('a slow upload that becomes ACTIVE before the deadline succeeds', async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      const t = new RealGeminiTransport({
        uploadTimeoutMs: 10_000,
        pollMs: 1000,
        sdk: async () =>
          sdk({
            upload: async () => ({ name: 'files/1', state: 'PROCESSING' }),
            get: async () => (++n < 3 ? { name: 'files/1', state: 'PROCESSING' } : { name: 'files/1', state: 'ACTIVE', uri: 'u', mimeType: 'video/mp4' }),
          }),
      });
      const p = t.uploadFile('k', '/tmp/x.mp4');
      await vi.advanceTimersByTimeAsync(3500);
      await expect(p).resolves.toEqual({ fileUri: 'u', mimeType: 'video/mp4' });
    } finally {
      vi.useRealTimers();
    }
  });
});
