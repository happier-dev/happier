import * as undici from 'undici';
import { describe, expect, it, vi } from 'vitest';
import { loadUndici } from './loadUndici';

vi.mock('undici', async (importOriginal) => {
  const runtime = await importOriginal<typeof import('undici')>();
  return { ...runtime, fetch: vi.fn(runtime.fetch) };
});

describe('loadUndici', () => {
  it('returns the mocked undici module across concurrent calls', async () => {
    const loaded = await Promise.all([loadUndici(), loadUndici(), loadUndici()]);

    for (const module of loaded) {
      expect(vi.isMockFunction(module.fetch)).toBe(true);
      expect(module.fetch).toBe(undici.fetch);
    }
  });
});
