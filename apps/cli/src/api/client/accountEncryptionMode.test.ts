import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { acquireRequesterAccountEncryptionCurrentness } from './accountEncryptionCurrentnessObservation';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';

import {
  createScopedAccountEncryptionModeCache,
  readAccountEncryptionModeOnce,
  runWithScopedAccountEncryptionModeCache,
} from './accountEncryptionMode';

const credentials = { token: 't', encryption: null };

describe('readAccountEncryptionModeOnce', () => {
  it('uses only the caller-bound Home transport and bearer', async () => {
    const request = vi.fn(async () => ({ status: 200, data: { mode: 'plain', updatedAt: 1 } }));

    await expect(readAccountEncryptionModeOnce({ credentials, request })).resolves.toEqual({
      kind: 'resolved',
      mode: 'plain',
    });
    expect(request).toHaveBeenCalledOnce();
  });

  it.each([404, 403])('keeps observed Home %s mode-only compatibility without granting currentness', async status => {
    const accountId = `mode-compatibility-${status}`;
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`;
    const serverBaseUrl = `https://mode-compatibility-${status}.test`;
    const channel = await createRequesterCurrentnessSocketHarness();
    vi.spyOn(axios, 'get').mockResolvedValue({ status, data: { error: 'unavailable' } });
    const observation = acquireRequesterAccountEncryptionCurrentness({ accountId, token, serverBaseUrl });
    try {
      await expect(observation.read()).rejects.toMatchObject({ code: 'account_encryption_currentness_unavailable' });
      const request = vi.fn(async () => ({ status: 200, data: { mode: 'plain', updatedAt: 1 } }));
      const result = readAccountEncryptionModeOnce({ credentials: { token, encryption: null },
        scope: { token, serverBaseUrl }, usage: 'identity', request });
      if (status === 404) {
        await expect(result).resolves.toEqual({ kind: 'resolved', mode: 'plain' });
        expect(request).toHaveBeenCalledOnce();
      } else {
        await expect(result).rejects.toMatchObject({ code: 'account_encryption_currentness_unavailable' });
        expect(request).not.toHaveBeenCalled();
      }
      expect(observation.isCurrent({ mode: 'plain', updatedAt: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null })).toBe(false);
    } finally { await observation.dispose(); await channel.close(); vi.restoreAllMocks(); }
  });

  it.each([503, 'ECONNREFUSED'] as const)('reads persisted mode when the held currentness transport is unavailable (%s)', async failure => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'mode-transport' })).toString('base64url')}.fixture`;
    const serverBaseUrl = 'https://mode-transport.test';
    const channel = await createRequesterCurrentnessSocketHarness();
    const transport = vi.spyOn(axios, 'get');
    if (typeof failure === 'number') transport.mockResolvedValue({ status: failure, data: { error: 'unavailable' } });
    else transport.mockRejectedValue(Object.assign(new Error('Connection refused'), { code: failure }));
    const observation = acquireRequesterAccountEncryptionCurrentness({ accountId: 'mode-transport', token, serverBaseUrl });
    try {
      await expect(observation.read()).rejects.toMatchObject({ code: 'account_encryption_currentness_unavailable' });
      const request = vi.fn(async () => ({ status: 200, data: { mode: 'e2ee', updatedAt: 1 } }));
      await expect(readAccountEncryptionModeOnce({ credentials: { token, encryption: null },
        scope: { token, serverBaseUrl }, usage: 'identity', request }))
        .resolves.toEqual({ kind: 'resolved', mode: 'e2ee' });
      expect(request).toHaveBeenCalledOnce();
      expect(observation.isCurrent({ mode: 'e2ee', updatedAt: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null })).toBe(false);
    } finally { await observation.dispose(); await channel.close(); vi.restoreAllMocks(); }
  });

  it('retains HTTP and schema failures without interpreting an outage as plain', async () => {
    await expect(readAccountEncryptionModeOnce({
      credentials,
      request: async () => ({ status: 503, data: { mode: 'plain' } }),
    })).resolves.toEqual({ kind: 'http_error', status: 503 });
    await expect(readAccountEncryptionModeOnce({
      credentials,
      request: async () => ({ status: 200, data: { mode: 'unexpected' } }),
    })).resolves.toEqual({ kind: 'invalid_response', status: 200 });
  });

  it('reuses resolved identity encryption mode within one scoped cache while keeping refresh, fresh authority, and distinct scopes isolated', async () => {
    const cache = createScopedAccountEncryptionModeCache();
    let mode: 'plain' | 'e2ee' = 'plain';
    let calls = 0;
    const request = vi.fn(async () => {
      calls += 1;
      return { status: 200, data: { mode, updatedAt: calls } };
    });
    const scopeA = { token: 'tok-a', serverBaseUrl: 'https://home-a.test/' };
    const scopeASame = { token: 'tok-a', serverBaseUrl: 'https://home-a.test' };
    const scopeB = { token: 'tok-b', serverBaseUrl: 'https://home-a.test' };

    await runWithScopedAccountEncryptionModeCache(cache, async () => {
      // Concurrent + sequential identity reads for the same (token, serverBaseUrl) coalesce to 1 request.
      const [first, second] = await Promise.all([
        readAccountEncryptionModeOnce({ credentials: { token: scopeA.token, encryption: null }, scope: scopeA, usage: 'identity', request }),
        readAccountEncryptionModeOnce({ credentials: { token: scopeASame.token, encryption: null }, scope: scopeASame, usage: 'identity', request }),
      ]);
      const third = await readAccountEncryptionModeOnce({ credentials: { token: scopeA.token, encryption: null }, scope: scopeA, usage: 'identity', request });
      expect(first).toEqual({ kind: 'resolved', mode: 'plain' });
      expect(second).toEqual({ kind: 'resolved', mode: 'plain' });
      expect(third).toEqual({ kind: 'resolved', mode: 'plain' });
      expect(calls).toBe(1);

      // Distinct token does NOT share the cached entry.
      const other = await readAccountEncryptionModeOnce({ credentials: { token: scopeB.token, encryption: null }, scope: scopeB, usage: 'identity', request });
      expect(other).toEqual({ kind: 'resolved', mode: 'plain' });
      expect(calls).toBe(2);

      // fresh-authority ALWAYS hits the network and updates the scoped identity value.
      mode = 'e2ee';
      const fresh = await readAccountEncryptionModeOnce({
        credentials: { token: scopeA.token, encryption: null }, scope: scopeA, usage: 'fresh-authority', request,
      });
      expect(fresh).toEqual({ kind: 'resolved', mode: 'e2ee' });
      expect(calls).toBe(3);

      // An explicit refresh must override a borrowable identity read.
      const refreshIdentity = { refresh: true, usage: 'identity' as const };
      await expect(readAccountEncryptionModeOnce({
        credentials: { token: scopeA.token, encryption: null }, scope: scopeA, ...refreshIdentity, request,
      })).resolves.toEqual({ kind: 'resolved', mode: 'e2ee' });
      expect(calls).toBe(4);

      // Subsequent identity read sees the refreshed mode without an extra network call.
      const afterFresh = await readAccountEncryptionModeOnce({
        credentials: { token: scopeA.token, encryption: null }, scope: scopeA, usage: 'identity', request,
      });
      expect(afterFresh).toEqual({ kind: 'resolved', mode: 'e2ee' });
      expect(calls).toBe(4);
    });

    // Errors are never cached: a subsequent call after an http_error retries cleanly.
    const errCache = createScopedAccountEncryptionModeCache();
    let errCalls = 0;
    const flaky = vi.fn(async () => {
      errCalls += 1;
      return errCalls === 1 ? { status: 503, data: {} } : { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    });
    await runWithScopedAccountEncryptionModeCache(errCache, async () => {
      expect(await readAccountEncryptionModeOnce({ credentials: { token: 'tok-err', encryption: null }, scope: { token: 'tok-err', serverBaseUrl: 'https://home.test' }, usage: 'identity', request: flaky }))
        .toEqual({ kind: 'http_error', status: 503 });
      expect(await readAccountEncryptionModeOnce({ credentials: { token: 'tok-err', encryption: null }, scope: { token: 'tok-err', serverBaseUrl: 'https://home.test' }, usage: 'identity', request: flaky }))
        .toEqual({ kind: 'resolved', mode: 'plain' });
      expect(errCalls).toBe(2);
    });
  });

  it('observes plain -> e2ee upgrades across separate invocation caches and enforces downgrade admission on cached plain hits', async () => {
    const scope = { token: 'tok-upgrade', serverBaseUrl: 'https://home-upgrade.test' };
    let mode: 'plain' | 'e2ee' = 'plain';
    let calls = 0;
    const request = vi.fn(async () => {
      calls += 1;
      return { status: 200, data: { mode, updatedAt: calls } };
    });

    // Separate top-level invocations use fresh caches, so a plain -> e2ee upgrade is observed immediately.
    await runWithScopedAccountEncryptionModeCache(createScopedAccountEncryptionModeCache(), async () => {
      await expect(readAccountEncryptionModeOnce({
        credentials: { token: scope.token, encryption: null }, scope, usage: 'identity', request,
      })).resolves.toEqual({ kind: 'resolved', mode: 'plain' });
    });
    mode = 'e2ee';
    await runWithScopedAccountEncryptionModeCache(createScopedAccountEncryptionModeCache(), async () => {
      await expect(readAccountEncryptionModeOnce({
        credentials: { token: scope.token, encryption: null }, scope, usage: 'identity', request,
      })).resolves.toEqual({ kind: 'resolved', mode: 'e2ee' });
    });
    expect(calls).toBe(2);

    // An earlier token-only cached 'plain' (resolved OR pending-coalesced) MUST still fail closed
    // under admitCliReportedAccountMode when active E2EE credentials are passed.
    const activeE2eeCredentials = {
      token: scope.token,
      encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) },
    };
    const resolvedCache = createScopedAccountEncryptionModeCache();
    let plainCalls = 0;
    const plainRequest = vi.fn(async () => {
      plainCalls += 1;
      return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    });
    await runWithScopedAccountEncryptionModeCache(resolvedCache, async () => {
      await expect(readAccountEncryptionModeOnce({
        credentials: { token: scope.token, encryption: null }, scope, usage: 'identity', request: plainRequest,
      })).resolves.toEqual({ kind: 'resolved', mode: 'plain' });
      await expect(readAccountEncryptionModeOnce({
        credentials: activeE2eeCredentials, scope, usage: 'identity', request: plainRequest,
      })).rejects.toMatchObject({ code: 'account_mode_downgrade_unverified', canTryAgain: false });
    });
    expect(plainCalls).toBe(1);

    // Concurrent pending-coalesced read with active E2EE credentials also fails closed.
    let releasePending!: () => void;
    const gate = new Promise<void>(resolve => { releasePending = resolve; });
    const pendingRequest = vi.fn(async () => {
      await gate;
      return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
    });
    await runWithScopedAccountEncryptionModeCache(createScopedAccountEncryptionModeCache(), async () => {
      const tokenOnlyRead = readAccountEncryptionModeOnce({
        credentials: { token: scope.token, encryption: null }, scope, usage: 'identity', request: pendingRequest,
      });
      const e2eeRead = readAccountEncryptionModeOnce({
        credentials: activeE2eeCredentials, scope, usage: 'identity', request: pendingRequest,
      });
      releasePending();
      await expect(tokenOnlyRead).resolves.toEqual({ kind: 'resolved', mode: 'plain' });
      await expect(e2eeRead).rejects.toMatchObject({ code: 'account_mode_downgrade_unverified', canTryAgain: false });
    });
    expect(pendingRequest).toHaveBeenCalledOnce();
  });
});
