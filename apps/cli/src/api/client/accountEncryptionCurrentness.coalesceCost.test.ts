import axios from '@/api/client/credentialAxios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchAccountEncryptionCurrentnessFromServer } from './accountEncryptionCurrentness';

const READY_CURRENTNESS = {
  mode: 'plain' as const,
  version: 1,
  signingKeyFingerprint: null,
  contentKeyFingerprint: null,
  updatedAt: 1,
};

describe('fetchAccountEncryptionCurrentnessFromServer in-flight coalescing cost contract', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('coalesces strictly concurrent identical reads into 1 HTTP GET, isolates per-caller abort, and keeps sequential reads fresh', async () => {
    let release!: () => void;
    let entered!: () => void;
    let gate = new Promise<void>(resolve => { release = resolve; });
    let arrived = new Promise<void>(resolve => { entered = resolve; });
    let getCount = 0;

    vi.spyOn(axios, 'get').mockImplementation(async () => {
      getCount += 1;
      entered();
      await gate;
      return { status: 200, data: READY_CURRENTNESS };
    });

    const abortedController = new AbortController();
    const first = fetchAccountEncryptionCurrentnessFromServer({
      token: 'token-coalesce-1',
      serverBaseUrl: 'http://127.0.0.1:41001',
      signal: abortedController.signal,
    });
    const second = fetchAccountEncryptionCurrentnessFromServer({
      token: 'token-coalesce-1',
      serverBaseUrl: 'http://127.0.0.1:41001',
    });

    await arrived;
    expect(getCount).toBe(1);

    // Aborting caller 1 rejects caller 1 immediately without aborting caller 2.
    abortedController.abort(new DOMException('aborted', 'AbortError'));
    await expect(first).rejects.toThrow();

    release();
    await expect(second).resolves.toMatchObject({ mode: 'plain', version: 1 });
    expect(getCount).toBe(1);

    // A sequential call after settlement still issues a fresh HTTP GET (no TTL cache).
    gate = new Promise<void>(resolve => { release = resolve; });
    arrived = new Promise<void>(resolve => { entered = resolve; });
    const third = fetchAccountEncryptionCurrentnessFromServer({
      token: 'token-coalesce-1',
      serverBaseUrl: 'http://127.0.0.1:41001',
    });
    await arrived;
    release();
    await expect(third).resolves.toMatchObject({ mode: 'plain', version: 1 });
    expect(getCount).toBe(2);
  });
});
