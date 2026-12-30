import '@/testkit/http/vendorNetworkGuard';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  openQualifiedConnectedAccountContentEnvelope,
  parseQualifiedConnectedAccountCredentialPlaintextV1,
  QualifiedConnectedAccountConfigurationSnapshotV4Schema,
  QualifiedConnectedAccountCredentialMutationV4Schema,
  QualifiedConnectedAccountCredentialSnapshotV4Schema,
  sealQualifiedConnectedAccountContentEnvelope,
} from '@happier-dev/protocol';

import axios from '@/api/client/credentialAxios';
import { createDeferred } from '@/testkit/async/deferred';
import type { StoredCredentials } from '@/persistence';
import { QualifiedConnectedAccountCredentialConflictError, type mutateQualifiedConnectedAccountCredentialHealthV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { createAdmittedPluginRuntimeFixture, retireAdmittedPluginRuntimeRegistry } from '@/plugins/testkit/admittedRuntime';

import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '../qualifiedConnectedAccountEstablishedRuntimeOwner';
import { requireConnectedAccountCryptoMaterial, resolveConnectedAccountCryptoMaterial } from '../accountScopedCryptoMaterial';
import { refreshQualifiedConnectedAccount, settleQualifiedConnectedAccountRenewals } from './refreshQualifiedConnectedAccount';
import { revokeQualifiedConnectedAccount } from '../revokeQualifiedConnectedAccount';
import { cleanupAndShutdown } from '../../lifecycle/cleanupAndShutdown';
import { getDaemonShutdownWatchdogTimeoutMs } from '../../shutdownPolicy';
import { logger } from '@/ui/logger';

// Home admits an E2EE credential write against the Account's current encryption identity.
const accountHome = vi.hoisted(() => ({ answer: vi.fn<() => unknown>() }));
vi.mock('@/api/client/credentialAxios', async importOriginal => {
  const { answerAccountEncryptionCurrentness } = await import('@/testkit/http/accountEncryptionCurrentnessHome');
  return answerAccountEncryptionCurrentness(await importOriginal<typeof import('@/api/client/credentialAxios')>(), accountHome.answer);
});

const service = Object.freeze({
  pluginId: 'happier.agent.codex',
  localId: 'openai-codex',
});
const account = Object.freeze({ service, accountId: 'account-1' });
const credentialRevision = 'csr_abcdefghijklmnopqrstuv';
const nextCredentialRevision = 'csr_bcdefghijklmnopqrstuvw';
const createdDirectories: string[] = [];
const createdRegistries: Array<Readonly<{ dispose(): Promise<void> }>> = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(createdRegistries.splice(0).map(async (registry) => {
    await registry.dispose();
  }));
  await Promise.all(createdDirectories.splice(0).map(async (directory) => {
    await rm(directory, { recursive: true, force: true });
  }));
});

async function createHarness(idToken = 'id-old', accountMode: 'plain' | 'e2ee' = 'plain', randomBytes?: (length: number) => Uint8Array, provider?: 'railway' | 'digitalocean' | 'boat', keyByte = 5) {
  const activeAccount = provider
    ? { service: { pluginId: `happier.machine.${provider}`, localId: `${provider}-account` }, accountId: account.accountId }
    : account;
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-qualified-refresh-'));
  createdDirectories.push(happyHomeDir);
  const fixture = await createAdmittedPluginRuntimeFixture({
    happyHomeDir,
    runtimeOptions: { pluginIds: [activeAccount.service.pluginId] },
  });
  const { registry, controller: reloadController } = fixture;
  createdRegistries.push(fixture);
  let retireOnRelease = false;
  const credentials: StoredCredentials = {
    token: 'happier-token',
    encryption: accountMode === 'plain' ? null : {
      type: 'legacy',
      secret: new Uint8Array(32).fill(keyByte),
    },
  };
  accountHome.answer.mockImplementation(async () => (await createAccountEncryptionCurrentnessRequestFixture(credentials)()).data);
  const contentMode = accountMode === 'plain' ? { accountMode: 'plain' as const } : {
    accountMode: 'e2ee' as const,
    material: requireConnectedAccountCryptoMaterial(credentials, resolveConnectedAccountCryptoMaterial(credentials)),
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
  };
  const configurationRevision = provider === 'railway' ? 'configuration-1' : null;
  const credentialSnapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
    ref: activeAccount,
    authenticationModeId: 'oauth',
    revisionSemantics: 'revisioned' as const,
    credentialRevision,
    configurationRevision,
    content: sealQualifiedConnectedAccountContentEnvelope({
      kind: 'credential',
      ...contentMode,
      payload: {
        v: 1,
        values: provider ? {
          token: 'access-old', refreshToken: 'refresh-old', expiresAtMs: '900',
          oauthClientId: 'fixture-client', subject: 'fixture-user', displayName: 'Fixture account',
          ...(provider === 'digitalocean' ? { teamId: 'fixture-team' } : {}),
        } : {
          accessToken: 'access-old',
          refreshToken: 'refresh-old',
          idToken,
          providerAccountId: 'account-1',
          expiresAtMs: '900',
        },
      },
      randomBytes: (length) => new Uint8Array(length),
    }),
    metadata: {
      providerIdentity: { accountId: 'account-1' },
      displayName: 'Account 1',
      scopes: ['openid'],
    },
  });
  const getAccountEncryptionMode = vi.fn(async () => accountMode);
  const mutateCredentialHealth = vi.fn(async (_input: Parameters<typeof mutateQualifiedConnectedAccountCredentialHealthV4>[0]) => ({
    success: true as const, credentialRevision, configurationRevision,
  }));
  let currentCredential = credentialSnapshot;
  const configurationContent = configurationRevision ? sealQualifiedConnectedAccountContentEnvelope({
    kind: 'configuration', ...contentMode,
    payload: { values: { workspaceId: 'fixture-workspace', projectId: 'fixture-project', environmentId: 'fixture-env' }, secretRefs: {} },
    randomBytes: length => new Uint8Array(length),
  }) : null;
  const owner = createQualifiedConnectedAccountEstablishedRuntimeOwner({
    reloadController: {
      async acquireRuntimeRegistry() {
        const lease = await reloadController.acquireRuntimeRegistry();
        return {
          ...lease,
          async release() {
            await lease.release();
            if (retireOnRelease) {
              retireOnRelease = false;
              await retireAdmittedPluginRuntimeRegistry({ controller: reloadController, registry, happyHomeDir });
            }
          },
        };
      },
      isRuntimeRegistryCurrent(candidate: typeof registry) {
        return reloadController.isRuntimeRegistryCurrent(candidate);
      },
    },
    credentials,
    getAccountEncryptionMode,
    mutateCredentialHealth,
    ...(randomBytes ? { randomBytes } : {}),
    readCredential: vi.fn(async () => currentCredential),
    readConfiguration: vi.fn(async () => configurationContent ? QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
      target: { kind: 'account', ref: activeAccount }, authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
      credentialRevision: currentCredential.credentialRevision, configurationRevision, configurationContent,
    }) : null),
    configuration: {
      read: vi.fn(async () => null),
      secrets: {
        admit: vi.fn(async () => undefined),
        has: vi.fn(async () => false),
        read: vi.fn(async () => null),
      },
    },
  });
  const acquireRefreshLease = vi.fn(async () => ({
    acquired: true,
    leaseUntil: Date.now() + 60_000,
    ownerId: 'machine-1:runtime-1',
    credentialRevision,
  }));
  const mutateCredential = vi.fn(async (_params: Readonly<{
    token: string;
    mutation: unknown;
    signal?: AbortSignal;
  }>): ReturnType<NonNullable<Parameters<typeof refreshQualifiedConnectedAccount>[0]['mutateCredential']>> => ({
    success: true as const,
    credentialRevision: nextCredentialRevision,
    configurationRevision,
  }));
  return {
    credentials,
    credentialSnapshot,
    applyCredentialWrite(write: { content: typeof credentialSnapshot.content; metadata: typeof credentialSnapshot.metadata }) {
      currentCredential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ...credentialSnapshot, credentialRevision: nextCredentialRevision, content: write.content, metadata: write.metadata,
      });
    },
    owner,
    getAccountEncryptionMode,
    acquireRefreshLease,
    mutateCredential,
    mutateCredentialHealth,
    contentMode,
    retireAfterExchange() { retireOnRelease = true; },
    isRegistryCurrent() { return reloadController.isRuntimeRegistryCurrent(registry); },
    async retireRegistry() {
      await retireAdmittedPluginRuntimeRegistry({ controller: reloadController, registry, happyHomeDir });
    },
  };
}

describe('refreshQualifiedConnectedAccount', () => {
  it.each([
    { provider: 'railway', tokenUrl: 'https://backboard.railway.com/oauth/token', remoteStatus: 'remoteUnsupported' },
    { provider: 'digitalocean', tokenUrl: 'https://cloud.digitalocean.com/v1/oauth/token', remoteStatus: 'remoteRevoked' },
    { provider: 'boat', tokenUrl: 'https://boat.dev/api/boat/oauth2/token', remoteStatus: 'remoteRevoked' },
  ] as const)('settles $provider rotation and Disconnect with the admitted bundled runtime', async ({ provider, tokenUrl, remoteStatus }) => {
    const harness = await createHarness(undefined, undefined, undefined, provider);
    const ref = harness.credentialSnapshot.ref;
    const request = vi.fn(async (input: URL | string | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === tokenUrl) {
        const fields = new URLSearchParams(await new Response(init?.body).text());
        expect(fields.get('refresh_token')).toBe('refresh-old');
        expect(fields.has('client_secret')).toBe(false);
        return Response.json({ token_type: 'Bearer', access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600,
          ...(provider === 'boat' ? { scope: 'account.read sandbox.read' } : {}) });
      }
      const form = new URLSearchParams(await new Request(url, init).text());
      if (provider === 'boat') {
        expect(url).toBe('https://boat.dev/api/boat/oauth2/revoke');
        expect(form.get('token')).toBe('refresh-new');
      } else {
        expect(url).toBe('https://cloud.digitalocean.com/v1/oauth/revoke');
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer access-new');
        expect(form.get('token')).toBe('access-new');
      }
      return Response.json({});
    });
    vi.stubGlobal('fetch', request);
    await expect(refreshQualifiedConnectedAccount({
      account: ref, token: harness.credentials.token, ownerId: 'machine-1:runtime-1', leaseMs: 60_000,
      operationId: 'rotate-grant', expectedCredential: harness.credentialSnapshot, resolveV4Support: () => 'advertised',
      establishedRuntimeOwner: harness.owner, acquireRefreshLease: harness.acquireRefreshLease, mutateCredential: harness.mutateCredential,
    })).resolves.toMatchObject({ status: 'refreshed', credentialRevision: nextCredentialRevision });
    const write = QualifiedConnectedAccountCredentialMutationV4Schema.parse(harness.mutateCredential.mock.calls[0]?.[0].mutation);
    expect(openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', ...harness.contentMode, envelope: write.content }))
      .toMatchObject({ values: { token: 'access-new', refreshToken: 'refresh-new' } });
    harness.applyCredentialWrite(write);
    const deleteCredential = vi.fn(async () => ({ success: true as const }));
    await expect(revokeQualifiedConnectedAccount({
      account: ref, token: harness.credentials.token, cleanupGroupReferences: true, resolveV4Support: () => 'advertised',
      resolveRemovalReviewSupport: () => 'absent', establishedRuntimeOwner: harness.owner, deleteCredential,
    })).resolves.toMatchObject({ status: 'deleted', remoteStatus });
    expect(deleteCredential).toHaveBeenCalledWith(expect.objectContaining({
      deletion: expect.objectContaining({ ref, expectedCredentialRevision: nextCredentialRevision }),
    }));
    expect(request).toHaveBeenCalledTimes(provider === 'railway' ? 1 : 2);
  });

  it.each([
    ['plain', 'provider_response'], ['plain', 'after_exchange'], ['plain', 'during_persist'],
    ['e2ee', 'provider_response'], ['e2ee', 'after_exchange'], ['e2ee', 'during_persist'],
  ] as const)(
    'settles the rotated token in %s mode after registry retirement %s adopts a successor publication', async (mode, timing) => {
    const harness = await createHarness('id-old', mode);
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (timing === 'provider_response') await harness.retireRegistry();
      return new Response(JSON.stringify({
        access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    if (timing === 'after_exchange') {
      harness.retireAfterExchange();
    } else if (timing === 'during_persist') {
      harness.mutateCredential.mockImplementationOnce(async () => {
        await harness.retireRegistry();
        return { success: true, credentialRevision: nextCredentialRevision, configurationRevision: null };
      });
    }
    await expect(refreshQualifiedConnectedAccount({
      account, token: harness.credentials.token, ownerId: 'machine-1:runtime-1',
      leaseMs: 60_000, operationId: 'rotate-across-reload', expectedCredential: harness.credentialSnapshot,
      resolveV4Support: () => 'advertised', establishedRuntimeOwner: harness.owner,
      acquireRefreshLease: harness.acquireRefreshLease, mutateCredential: harness.mutateCredential,
    })).resolves.toMatchObject({ status: 'refreshed', credentialRevision: nextCredentialRevision });
    expect(harness.isRegistryCurrent()).toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
    expect(harness.mutateCredential).toHaveBeenCalledOnce();
    const mutation = harness.mutateCredential.mock.calls[0]![0].mutation as {
      content: Parameters<typeof openQualifiedConnectedAccountContentEnvelope>[0]['envelope'];
      metadata: Parameters<typeof parseQualifiedConnectedAccountCredentialPlaintextV1>[0]['metadata'];
    };
    expect(parseQualifiedConnectedAccountCredentialPlaintextV1({
      ref: account,
      authenticationModeId: 'oauth',
      plaintext: openQualifiedConnectedAccountContentEnvelope({
        kind: 'credential', ...harness.contentMode, envelope: mutation.content,
      }),
      metadata: mutation.metadata,
    })).toMatchObject({ v: 1, values: { accessToken: 'access-new', refreshToken: 'refresh-new' } });
  });
  it('persists the rotated replacement when the caller cancels at the credential write boundary', async () => {
    const harness = await createHarness();
    const controller = new AbortController();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600,
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    harness.mutateCredential.mockImplementationOnce(async params => {
      controller.abort();
      params.signal?.throwIfAborted();
      return { success: true, credentialRevision: nextCredentialRevision, configurationRevision: null };
    });
    await expect(refreshQualifiedConnectedAccount({
      account, token: harness.credentials.token, ownerId: 'machine-1:runtime-1',
      leaseMs: 60_000, operationId: 'cancel-after-exchange', signal: controller.signal,
      expectedCredential: harness.credentialSnapshot, resolveV4Support: () => 'advertised',
      establishedRuntimeOwner: harness.owner, acquireRefreshLease: harness.acquireRefreshLease,
      mutateCredential: harness.mutateCredential,
    })).resolves.toMatchObject({ status: 'refreshed', credentialRevision: nextCredentialRevision });
    expect(controller.signal.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
    expect(harness.mutateCredential).toHaveBeenCalledOnce();
    expect(harness.mutateCredential.mock.calls[0]![0]).not.toHaveProperty('signal');
  });

  it('cancels before the exchange when the caller aborts during lease admission', async () => {
    const harness = await createHarness();
    const controller = new AbortController();
    vi.stubGlobal('fetch', vi.fn());
    harness.acquireRefreshLease.mockImplementationOnce(async () => {
      controller.abort();
      return { acquired: true, leaseUntil: Date.now() + 60_000, ownerId: 'machine-1:runtime-1', credentialRevision };
    });
    await expect(refreshQualifiedConnectedAccount({
      account, token: harness.credentials.token, ownerId: 'machine-1:runtime-1',
      leaseMs: 60_000, operationId: 'cancel-before-exchange', signal: controller.signal,
      expectedCredential: harness.credentialSnapshot, resolveV4Support: () => 'advertised',
      establishedRuntimeOwner: harness.owner, acquireRefreshLease: harness.acquireRefreshLease,
      mutateCredential: harness.mutateCredential,
    })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetch).not.toHaveBeenCalled();
    expect(harness.mutateCredential).not.toHaveBeenCalled();
  });

  it('lets a second Session finish a renewal after the first stops during lease acquisition', async () => {
    const first = await createHarness();
    const second = await createHarness();
    const stopped = new AbortController();
    const leaseRequested = createDeferred();
    const releaseLease = createDeferred();
    const vendor = vi.fn(async () => Response.json({
      access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600,
    }));
    vi.stubGlobal('fetch', vendor);
    const lease = await first.acquireRefreshLease();
    first.acquireRefreshLease.mockClear().mockImplementationOnce(async () => {
      leaseRequested.resolve();
      await releaseLease.promise;
      return lease;
    });

    const subject = Buffer.from(JSON.stringify({ sub: 'home-account' })).toString('base64url');
    const start = (harness: typeof first, session: string, signal?: AbortSignal) => refreshQualifiedConnectedAccount({
      account, token: `e30.${subject}.${session}`, ownerId: lease.ownerId, leaseMs: 60_000,
      operationId: session, signal, expectedCredential: harness.credentialSnapshot,
      resolveV4Support: () => 'advertised', establishedRuntimeOwner: harness.owner,
      acquireRefreshLease: harness.acquireRefreshLease, mutateCredential: harness.mutateCredential,
    });
    const firstWait = start(first, 'first', stopped.signal);
    await leaseRequested.promise;
    stopped.abort();
    const drained = vi.fn();
    const shutdown = settleQualifiedConnectedAccountRenewals().then(drained);
    try {
      await new Promise(resolve => setImmediate(resolve));
      expect(drained).not.toHaveBeenCalled();
      const secondWait = start(second, 'second');
      releaseLease.resolve();
      await expect(secondWait).resolves.toMatchObject({ status: 'refreshed', credentialRevision: nextCredentialRevision });
    } finally {
      releaseLease.resolve();
      await firstWait;
      await shutdown;
    }
    expect(vendor).toHaveBeenCalledOnce();
    expect(first.mutateCredential).toHaveBeenCalledOnce();
    expect(second.acquireRefreshLease).not.toHaveBeenCalled();
  });

  // The vendor's exchange consumes a single-use token, so a computer that cannot store the replacement must not start one.
  it('keeps the current token when the Account encryption identity moved on from this computer', async () => {
    const harness = await createHarness('id-old', 'e2ee');
    const { data } = await createAccountEncryptionCurrentnessRequestFixture({ ...harness.credentials,
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(6) } })();
    accountHome.answer.mockResolvedValue(data);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 })));
    await expect(refreshQualifiedConnectedAccount({
      account, token: harness.credentials.token, ownerId: 'machine-1:runtime-1',
      leaseMs: 60_000, operationId: 'refresh-after-identity-rotation', expectedCredential: harness.credentialSnapshot,
      resolveV4Support: () => 'advertised', establishedRuntimeOwner: harness.owner,
      acquireRefreshLease: harness.acquireRefreshLease, mutateCredential: harness.mutateCredential,
    })).rejects.toMatchObject({ code: 'account_storage_currentness_unavailable' });
    expect(fetch).not.toHaveBeenCalled();
    expect(harness.mutateCredential).not.toHaveBeenCalled();
  });

  it.each([['saves', 1], ['reports', 2]] as const)('%s the renewed sign-in when the Account changes its write form during the exchange (%s refusals)', async (_outcome, refusals) => {
    const harness = await createHarness('id-old', 'e2ee');
    const before = (await createAccountEncryptionCurrentnessRequestFixture(harness.credentials)()).data;
    const after = { ...before, accountScopedWriteV2At: 1 };
    vi.stubGlobal('fetch', vi.fn(async () => {
      accountHome.answer.mockResolvedValue(after);
      return Response.json({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 });
    }));
    const saves: unknown[] = [];
    const post = vi.spyOn(axios, 'post').mockImplementation(async (_url, body) => {
      saves.push(body);
      const { content } = QualifiedConnectedAccountCredentialMutationV4Schema.parse(body);
      const newForm = content.t === 'encrypted' && content.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX);
      return !newForm || saves.length <= refusals
        ? { status: 409, data: { error: 'account_scoped_write_policy_changed', currentness: after } }
        : { status: 200, data: { success: true, credentialRevision: nextCredentialRevision, configurationRevision: null } };
    });
    const renewal = refreshQualifiedConnectedAccount({
      account, token: harness.credentials.token, ownerId: 'machine-1:runtime-1',
      leaseMs: 60_000, operationId: 'renew-across-write-form', expectedCredential: harness.credentialSnapshot,
      resolveV4Support: () => 'advertised', establishedRuntimeOwner: harness.owner, acquireRefreshLease: harness.acquireRefreshLease,
    });
    if (refusals === 1) await expect(renewal).resolves.toMatchObject({ status: 'refreshed', credentialRevision: nextCredentialRevision });
    else await expect(renewal).rejects.toMatchObject({ providerExchange: 'succeeded', cause: { code: 'account_scoped_write_policy_changed' } });
    post.mockRestore();
    expect(fetch).toHaveBeenCalledOnce();
    expect(saves).toHaveLength(2);
    const [first, second] = saves.map(save => QualifiedConnectedAccountCredentialMutationV4Schema.parse(save));
    expect({ ...second, content: null }).toEqual({ ...first, content: null });
    expect(parseQualifiedConnectedAccountCredentialPlaintextV1({
      ref: account,
      authenticationModeId: 'oauth',
      plaintext: openQualifiedConnectedAccountContentEnvelope({
        kind: 'credential', ...harness.contentMode, envelope: second!.content,
      }),
      metadata: second!.metadata,
    })).toMatchObject({ v: 1, values: { accessToken: 'access-new', refreshToken: 'refresh-new' } });
  });

  // The provider's exchange used up the old token, so the renewed one must reach the Home.
  describe('a renewed sign-in the Home could not take at once', () => {
    const homeDown = () => Object.assign(new Error('Home unavailable'), { status: 503 });
    const superseded = (reason: 'refresh_lease_lost' | 'credential_revision_mismatch') =>
      new QualifiedConnectedAccountCredentialConflictError('connect_credential_mutation_superseded', undefined, reason);
    const saved = { success: true as const, credentialRevision: nextCredentialRevision, configurationRevision: null };
    const renew = async (leaseMs = 60_000, signal?: AbortSignal, exchange?: () => Promise<void>) => {
      const harness = await createHarness();
      vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: RequestInit) => {
        await exchange?.();
        init?.signal?.throwIfAborted();
        return Response.json({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 });
      }));
      const readCredential = vi.fn(async (): Promise<typeof harness.credentialSnapshot | null> => harness.credentialSnapshot);
      return { harness, readCredential, start: () => refreshQualifiedConnectedAccount({
        account, token: harness.credentials.token, ownerId: 'machine-1:runtime-1', leaseMs, operationId: 'save-again',
        expectedCredential: harness.credentialSnapshot, resolveV4Support: () => 'advertised', establishedRuntimeOwner: harness.owner,
        acquireRefreshLease: harness.acquireRefreshLease, mutateCredential: harness.mutateCredential, readCredential,
        ...(signal ? { signal } : {}),
      }) };
    };
    const savedTokens = (harness: Awaited<ReturnType<typeof createHarness>>) => harness.mutateCredential.mock.calls.map(([call]) => {
      const { content, metadata } = QualifiedConnectedAccountCredentialMutationV4Schema.parse(call.mutation);
      return parseQualifiedConnectedAccountCredentialPlaintextV1({ ref: account, authenticationModeId: 'oauth', metadata,
        plaintext: openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', ...harness.contentMode, envelope: content }) });
    });
    const renewedToken = expect.objectContaining({ values: expect.objectContaining({ refreshToken: 'refresh-new' }) });

    it('is saved when the Home answers again, without a second renewal', async () => {
      const { harness, start } = await renew();
      harness.mutateCredential.mockRejectedValueOnce(homeDown()).mockRejectedValueOnce(homeDown());
      await expect(start()).resolves.toMatchObject({ status: 'refreshed', credentialRevision: nextCredentialRevision });
      expect(savedTokens(harness)).toEqual([renewedToken, renewedToken, renewedToken]);
      expect(fetch).toHaveBeenCalledOnce();
    });

    it('is saved under a new lock when the old one ran out meanwhile', async () => {
      const { harness, start } = await renew();
      harness.mutateCredential.mockRejectedValueOnce(homeDown()).mockRejectedValueOnce(superseded('refresh_lease_lost'));
      await expect(start()).resolves.toMatchObject({ status: 'refreshed' });
      expect(harness.acquireRefreshLease).toHaveBeenCalledTimes(2);
      expect(savedTokens(harness)).toEqual([renewedToken, renewedToken, renewedToken]);
      expect(fetch).toHaveBeenCalledOnce();
    });

    it('is saved when the lock could not be extended during the renewal', async () => {
      const { harness, start } = await renew(2_000, undefined, async () => await new Promise(resolve => setTimeout(resolve, 1_200)));
      const lease = await harness.acquireRefreshLease();
      harness.acquireRefreshLease.mockReset().mockResolvedValueOnce(lease).mockRejectedValue(homeDown());
      await expect(start()).resolves.toMatchObject({ status: 'refreshed' });
      expect(harness.acquireRefreshLease).toHaveBeenCalledTimes(2);
      expect(savedTokens(harness)).toEqual([renewedToken]);
    });

    it('is saved when the caller gives up during the renewal', async () => {
      const caller = new AbortController();
      const { harness, start } = await renew(undefined, caller.signal, async () => caller.abort());
      await expect(start()).resolves.toMatchObject({ status: 'refreshed' });
      expect(savedTokens(harness)).toEqual([renewedToken]);
      expect(fetch).toHaveBeenCalledOnce();
    });

    it.each(['ours', 'newer'] as const)('recognizes whose sign-in the Home holds after a lost answer (%s)', async holder => {
      const { harness, readCredential, start } = await renew();
      harness.mutateCredential.mockImplementationOnce(async ({ mutation }) => {
        const { content } = QualifiedConnectedAccountCredentialMutationV4Schema.parse(mutation);
        readCredential.mockResolvedValue({ ...harness.credentialSnapshot, credentialRevision: nextCredentialRevision,
          ...(holder === 'ours' ? { content } : {}) } as typeof harness.credentialSnapshot);
        throw homeDown();
      }).mockRejectedValue(superseded('credential_revision_mismatch'));
      if (holder === 'ours') await expect(start()).resolves.toMatchObject({ status: 'refreshed', credentialRevision: nextCredentialRevision });
      else await expect(start()).rejects.toMatchObject({ providerExchange: 'succeeded', cause: { reason: 'credential_revision_mismatch' } });
      expect(harness.mutateCredential).toHaveBeenCalledTimes(2);
      expect(fetch).toHaveBeenCalledOnce();
    });

    it('finishes the same rotation on the next attempt after the initial delivery window ends', async () => {
      const { harness, start } = await renew(2_500);
      harness.mutateCredential.mockRejectedValue(homeDown());
      await expect(start()).rejects.toMatchObject({ providerExchange: 'succeeded', persistenceOutcome: 'unknown', cause: { status: 503 } });
      expect(harness.mutateCredential.mock.calls.length).toBeGreaterThan(1);
      harness.mutateCredential.mockClear().mockResolvedValue(saved);
      await expect(start()).resolves.toMatchObject({ status: 'refreshed', credentialRevision: nextCredentialRevision });
      expect(savedTokens(harness)).toEqual([renewedToken]);
      expect(fetch).toHaveBeenCalledOnce();
    });

    it('lets go of the account when the provider connection is dead', async () => {
      const limit = new AbortController();
      const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
      const caller = new AbortController();
      const { harness, start } = await renew(undefined, caller.signal);
      const exchange = vi.fn((_url: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }));
      vi.stubGlobal('fetch', exchange);
      const ended = vi.fn();
      const renewal = start().then(ended, ended);
      await vi.waitFor(() => expect(exchange).toHaveBeenCalledOnce());
      caller.abort();
      await new Promise(resolve => setImmediate(resolve));
      expect(ended).not.toHaveBeenCalled();
      limit.abort(new DOMException('The operation timed out', 'TimeoutError'));
      await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce());
      await renewal;
      timeout.mockRestore();
      expect(harness.mutateCredential).not.toHaveBeenCalled();
    });

    it('offers the retained renewal to Home during normal stop', async () => {
      const { harness, start } = await renew(2_500);
      harness.mutateCredential.mockRejectedValue(homeDown());
      await expect(start()).rejects.toMatchObject({ providerExchange: 'succeeded', persistenceOutcome: 'unknown' });
      harness.mutateCredential.mockClear().mockResolvedValue(saved);
      await settleQualifiedConnectedAccountRenewals();
      expect(savedTokens(harness)).toEqual([renewedToken]);
      expect(fetch).toHaveBeenCalledOnce();
    });

    it('warns and ends the last retained save at the service shutdown watchdog', async () => {
      const { harness, start } = await renew(2_500);
      harness.mutateCredential.mockRejectedValue(homeDown());
      await expect(start()).rejects.toMatchObject({ providerExchange: 'succeeded', persistenceOutcome: 'unknown' });
      const entered = Promise.withResolvers<AbortSignal | undefined>();
      const silentHome = Promise.withResolvers<typeof saved>();
      harness.mutateCredential.mockImplementation(async ({ signal }) => {
        entered.resolve(signal);
        const cancel = () => silentHome.reject(signal?.reason);
        signal?.addEventListener('abort', cancel, { once: true });
        try { return await silentHome.promise; }
        finally { signal?.removeEventListener('abort', cancel); }
      });
      const warn = vi.spyOn(logger, 'warn');
      const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const noop = async () => {};
      const shutdown = cleanupAndShutdown({
        source: 'happier-cli', processEnv: {}, resolvePositiveIntEnv: (_raw, fallback) => fallback,
        restartOnStaleVersionAndHeartbeat: null, connectedServiceRefreshLoopHandle: null,
        connectedServiceQuotasLoopHandle: null, apiMachine: null, machineConnectionStateCleanup: null,
        automationWorker: null, roleActivations: null, trackedSessionCount: 0,
        stopDirectPeerServer: noop, stopTailscaleTransferServeLifecycle: noop, stopControlServer: noop,
        stopKeepAwake: noop, daemonLockHandle: null, releaseDaemonLock: noop,
      });
      try {
        const signal = await entered.promise;
        await vi.advanceTimersByTimeAsync(getDaemonShutdownWatchdogTimeoutMs());
        expect.soft(signal?.aborted).toBe(true);
        expect.soft(warn).toHaveBeenCalledWith(
          expect.stringContaining('Retained Connected Account renewal could not be saved'), expect.anything(),
        );
        await vi.runOnlyPendingTimersAsync();
        expect(exit).toHaveBeenCalledWith(0);
        expect(fetch).toHaveBeenCalledOnce();
      } finally {
        silentHome.resolve(saved);
        await shutdown;
        vi.useRealTimers();
        warn.mockRestore();
        exit.mockRestore();
      }
    });

    it('is waited for when the service stops', async () => {
      const { harness, start } = await renew();
      let homeIsBack!: () => void;
      harness.mutateCredential.mockImplementationOnce(async () => {
        await new Promise<void>(resolve => { homeIsBack = resolve; });
        return saved;
      });
      const renewal = start();
      await vi.waitFor(() => expect(harness.mutateCredential).toHaveBeenCalledOnce());
      const settled = vi.fn();
      const stopping = settleQualifiedConnectedAccountRenewals().then(settled);
      await new Promise(resolve => setImmediate(resolve));
      expect(settled).not.toHaveBeenCalled();
      homeIsBack();
      await stopping;
      await expect(renewal).resolves.toMatchObject({ status: 'refreshed' });
    });
  });

  it('leaves the renewal lock to a healthy computer when another one holds superseded keys', async () => {
    const superseded = await createHarness('id-old', 'e2ee');
    // Created last, so Home reports the identity this computer holds.
    const healthy = await createHarness('id-old', 'e2ee', undefined, undefined, 6);
    let holder: string | null = null;
    const renewOn = (computer: typeof healthy, ownerId: string) => refreshQualifiedConnectedAccount({
      account, token: computer.credentials.token, ownerId, leaseMs: 120_000, operationId: `renew-${ownerId}`,
      expectedCredential: computer.credentialSnapshot, resolveV4Support: () => 'advertised',
      establishedRuntimeOwner: computer.owner, mutateCredential: computer.mutateCredential,
      // Home keeps one lock per account, until it expires or the credential changes.
      acquireRefreshLease: async () => {
        holder ??= ownerId;
        return { acquired: holder === ownerId, ownerId: holder, credentialRevision, leaseUntil: Date.now() + 120_000 };
      },
    });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600 })));
    await expect(renewOn(superseded, 'superseded')).rejects.toMatchObject({ code: 'account_storage_currentness_unavailable' });
    await expect(renewOn(healthy, 'healthy')).resolves.toMatchObject({ status: 'refreshed' });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(['not_attempted', 'unknown', 'confirmed'] as const)(
    'identifies a successful provider exchange when credential persistence is %s', async (persistenceOutcome) => {
      // Entropy is a genuine system boundary. Fail while sealing the E2EE
      // replacement, after exchange but before the Home write is attempted.
      const harness = persistenceOutcome === 'not_attempted'
        ? await createHarness('id-old', 'e2ee', () => { throw new Error('Credential encryption entropy unavailable'); })
        : await createHarness();
      vi.stubGlobal('fetch', vi.fn(async () => {
        return new Response(JSON.stringify({
          access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }));
      if (persistenceOutcome === 'unknown') {
        harness.mutateCredential.mockRejectedValueOnce(new Error('credential write response lost'));
      } else if (persistenceOutcome === 'confirmed') {
        harness.mutateCredential.mockImplementationOnce(async () => {
          return { success: true, credentialRevision: nextCredentialRevision, configurationRevision: 'unexpected-configuration' };
        });
      }

      await expect(refreshQualifiedConnectedAccount({
        account, token: harness.credentials.token, ownerId: 'machine-1:runtime-1',
        leaseMs: 60_000, operationId: 'refresh-settlement-failure', expectedCredential: harness.credentialSnapshot,
        resolveV4Support: () => 'advertised', establishedRuntimeOwner: harness.owner,
        acquireRefreshLease: harness.acquireRefreshLease, mutateCredential: harness.mutateCredential,
      })).rejects.toMatchObject({
        providerExchange: 'succeeded', persistenceOutcome,
        ...(persistenceOutcome === 'not_attempted' ? { cause: expect.objectContaining({
          message: 'Credential encryption entropy unavailable',
        }) } : {}),
      });
      // A rotated token must never cause a second OAuth exchange on settlement failure.
      expect(fetch).toHaveBeenCalledOnce();
      expect(harness.mutateCredential).toHaveBeenCalledTimes(persistenceOutcome === 'not_attempted' ? 0 : 1);
      // The export declaration travels on the same write; no health may be reported for this outcome.
      expect(harness.mutateCredentialHealth.mock.calls.filter(([{ patch }]) => !('exportProjection' in patch))).toEqual([]);
    },
  );

  it('keeps provider rejection distinct from a successful exchange with failed persistence', async () => {
    const harness = await createHarness();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant' }), {
      status: 400, headers: { 'content-type': 'application/json' },
    })));
    await expect(refreshQualifiedConnectedAccount({
      account, token: harness.credentials.token, ownerId: 'machine-1:runtime-1',
      leaseMs: 60_000, operationId: 'refresh-provider-rejected', expectedCredential: harness.credentialSnapshot,
      resolveV4Support: () => 'advertised', establishedRuntimeOwner: harness.owner,
      acquireRefreshLease: harness.acquireRefreshLease, mutateCredential: harness.mutateCredential,
    })).resolves.toMatchObject({ status: 'not_connected', result: { status: 'reconnectRequired' } });
    expect(harness.mutateCredential).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('backfills a retained account email on normal refresh even when OpenAI returns no new ID token', async () => {
    const idToken = `header.${Buffer.from(JSON.stringify({
      'https://api.openai.com/profile': { email: 'retained@example.test' },
    })).toString('base64url')}.signature`;
    const harness = await createHarness(idToken);
    expect(harness.credentialSnapshot.metadata.providerIdentity).toEqual({ accountId: 'account-1' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 3600,
    }), { status: 200, headers: { 'content-type': 'application/json' } })));

    await expect(refreshQualifiedConnectedAccount({
      account, token: harness.credentials.token, ownerId: 'machine-1:runtime-1',
      leaseMs: 60_000, operationId: 'retained-email-refresh', expectedCredential: harness.credentialSnapshot,
      resolveV4Support: () => 'advertised', establishedRuntimeOwner: harness.owner,
      acquireRefreshLease: harness.acquireRefreshLease, mutateCredential: harness.mutateCredential,
    })).resolves.toMatchObject({ status: 'refreshed', result: {
      providerIdentity: { accountId: 'account-1', email: 'retained@example.test' },
    } });
    expect(harness.mutateCredential).toHaveBeenCalledWith(expect.objectContaining({ mutation: expect.objectContaining({
      metadata: expect.objectContaining({ providerIdentity: { accountId: 'account-1', email: 'retained@example.test' } }),
    }) }));
  });

  it.each([
    ['busy', 'connected_account_refresh_lease_not_acquired'],
    ['owner', 'connected_account_refresh_lease_owner_mismatch'],
    ['revision', 'connected_account_refresh_lease_revision_mismatch'],
  ] as const)('preserves a %s lease refusal without invoking the provider', async (wiring, code) => {
    const harness = await createHarness();
    vi.stubGlobal('fetch', vi.fn());
    harness.acquireRefreshLease.mockResolvedValue({
      acquired: wiring !== 'busy',
      leaseUntil: Date.now() + 60_000,
      ownerId: wiring === 'owner' ? 'another-machine:runtime' : 'machine-1:runtime-1',
      credentialRevision: wiring === 'revision' ? nextCredentialRevision : credentialRevision,
    });

    await expect(refreshQualifiedConnectedAccount({
      account, token: harness.credentials.token, ownerId: 'machine-1:runtime-1',
      leaseMs: 60_000, operationId: 'refused-refresh', expectedCredential: harness.credentialSnapshot,
      resolveV4Support: () => 'advertised', establishedRuntimeOwner: harness.owner,
      acquireRefreshLease: harness.acquireRefreshLease, mutateCredential: harness.mutateCredential,
    })).rejects.toMatchObject({ code });
    expect(fetch).not.toHaveBeenCalled();
    expect(harness.mutateCredential).not.toHaveBeenCalled();
  });

  it('fails closed before acquiring a raw V4 lease when atomic support is absent', async () => {
    const harness = await createHarness();

    await expect(refreshQualifiedConnectedAccount({
      account,
      token: harness.credentials.token,
      ownerId: 'machine-1:runtime-1',
      leaseMs: 60_000,
      operationId: 'refresh-preflight',
      expectedCredential: harness.credentialSnapshot,
      resolveV4Support: () => 'absent',
      establishedRuntimeOwner: harness.owner,
      acquireRefreshLease: harness.acquireRefreshLease,
      mutateCredential: harness.mutateCredential,
    })).rejects.toMatchObject({
      code: 'connected_account_legacy_operation_unsupported',
    });

    expect(harness.acquireRefreshLease).not.toHaveBeenCalled();
    expect(harness.mutateCredential).not.toHaveBeenCalled();
  });

  it('refuses an unfenced snapshot before acquiring a refresh lease', async () => {
    const harness = await createHarness();
    const expectedCredential = {
      ...harness.credentialSnapshot,
      revisionSemantics: 'legacy_unfenced' as const,
      credentialRevision: null,
    };

    await expect(refreshQualifiedConnectedAccount({
      account,
      token: harness.credentials.token,
      ownerId: 'machine-1:runtime-1',
      leaseMs: 60_000,
      operationId: 'refresh-unfenced',
      expectedCredential,
      resolveV4Support: () => 'advertised',
      establishedRuntimeOwner: harness.owner,
      acquireRefreshLease: harness.acquireRefreshLease,
      mutateCredential: harness.mutateCredential,
    })).rejects.toThrow('requires a revisioned credential snapshot');

    expect(harness.acquireRefreshLease).not.toHaveBeenCalled();
    expect(harness.mutateCredential).not.toHaveBeenCalled();
  });

  it('runs the real current plugin refresh leaf and settles its exact staged replacement through K', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      access_token: 'access-new',
      refresh_token: 'refresh-new',
      id_token: 'id-new',
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })));
    const harness = await createHarness();

    await expect(refreshQualifiedConnectedAccount({
      account,
      token: harness.credentials.token,
      ownerId: 'machine-1:runtime-1',
      leaseMs: 60_000,
      operationId: 'refresh-1',
      expectedCredential: harness.credentialSnapshot,
      resolveV4Support: () => 'advertised',
      establishedRuntimeOwner: harness.owner,
      acquireRefreshLease: harness.acquireRefreshLease,
      mutateCredential: harness.mutateCredential,
    })).resolves.toMatchObject({
      status: 'refreshed',
      credentialRevision: nextCredentialRevision,
      result: {
        status: 'connected',
        displayName: 'ChatGPT',
      },
    });

    expect(harness.acquireRefreshLease).toHaveBeenCalledWith({
      token: 'happier-token',
      lease: {
        ref: account,
        expectedCredentialRevision: credentialRevision,
        ownerId: 'machine-1:runtime-1',
        ttlMs: 60_000,
      },
    });
    expect(harness.mutateCredential).toHaveBeenCalledOnce();
    const mutation = harness.mutateCredential.mock.calls[0]![0].mutation as {
      content: Parameters<typeof openQualifiedConnectedAccountContentEnvelope>[0]['envelope'];
      metadata: {
        providerIdentity: { accountId: string };
        displayName?: string;
        scopes?: readonly string[];
      };
    } & Readonly<Record<string, unknown>>;
    expect(mutation).toMatchObject({
      ref: account,
      authenticationModeId: 'oauth',
      expectedCredentialRevision: credentialRevision,
      expectedConfigurationRevision: null,
      refreshLeaseOwnerId: 'machine-1:runtime-1',
      metadata: {
        providerIdentity: { accountId: 'account-1' },
        displayName: 'ChatGPT',
        scopes: ['openid', 'profile', 'email', 'offline_access'],
      },
    });
    const plaintext = openQualifiedConnectedAccountContentEnvelope({
      kind: 'credential',
      accountMode: 'plain',
      envelope: mutation.content,
    });
    expect(parseQualifiedConnectedAccountCredentialPlaintextV1({
      ref: account,
      authenticationModeId: 'oauth',
      plaintext,
      metadata: mutation.metadata,
    })).toEqual({
      v: 1,
      values: {
        accessToken: 'access-new',
        refreshToken: 'refresh-new',
        idToken: 'id-new',
        providerAccountId: 'account-1',
        lastRefreshAtMs: expect.any(String),
      },
    });
  });

  it('does not report refresh success or mutate K when the remote outcome is unknown', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('response lost');
    }));
    const harness = await createHarness();

    await expect(refreshQualifiedConnectedAccount({
      account,
      token: harness.credentials.token,
      ownerId: 'machine-1:runtime-1',
      leaseMs: 60_000,
      operationId: 'refresh-2',
      expectedCredential: harness.credentialSnapshot,
      resolveV4Support: () => 'advertised',
      establishedRuntimeOwner: harness.owner,
      acquireRefreshLease: harness.acquireRefreshLease,
      mutateCredential: harness.mutateCredential,
    })).resolves.toMatchObject({
      status: 'outcome_unknown',
      result: { status: 'outcomeUnknown' },
    });

    expect(harness.mutateCredential).not.toHaveBeenCalled();
  });
});
