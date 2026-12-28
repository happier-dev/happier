import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { createTwiceReplacedRecoveryAccount, startReplacedRecoveryHome } from '@/testkit/auth/rotatedRecoveryAccount';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import {
  buildProviderAccountUsageRecordId,
  sealProviderAccountUsageSnapshot,
  type ConnectedServiceUsageSourceV1,
  type ProviderAccountUsageSnapshotV1,
  type QualifiedConnectedAccountServiceRef,
  type QualifiedConnectedServiceUsageSourceV4,
} from '@happier-dev/protocol';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { setImmediate } from 'node:timers/promises';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import {
  readQualifiedProviderAccountUsageRecordV4,
  resolveQualifiedProviderAccountUsageSourceV4,
} from '@/api/client/qualifiedConnectedAccountApi';

import {
  hydrateProviderAccountUsageStoreFromCurrentSources,
  type ProviderAccountUsageHydrationSource,
} from './hydration';
import { createProviderAccountUsageStore } from './store';
import { activateConnectedServiceQuotaAutomationAfterProviderAccountUsageHydration } from './startupActivation';

const predecessorUsageWritePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });

const qualifiedService: QualifiedConnectedAccountServiceRef = {
  pluginId: 'happier.agent.codex',
  localId: 'openai-codex',
};

const localGroupSource: ConnectedServiceUsageSourceV1 = {
  serviceId: 'happier.agent.codex/openai-codex',
  profileId: 'work',
  bindingKind: 'group_member',
  groupId: 'team',
  groupGeneration: 4,
};

const qualifiedGroupSource: QualifiedConnectedServiceUsageSourceV4 = {
  ref: {
    service: qualifiedService,
    accountId: 'work',
  },
  bindingKind: 'group_member',
  groupId: 'team',
  groupGeneration: 4,
};

function createSnapshot(): ProviderAccountUsageSnapshotV1 {
  const recordKey = {
    providerId: 'codex',
    accountSubjectId: 'acct-work',
    subjectKind: 'account' as const,
    quotaScope: 'account' as const,
  };
  return {
    v: 1,
    recordId: buildProviderAccountUsageRecordId(recordKey),
    recordKey,
    providerId: 'codex',
    accountSubject: { kind: 'providerSubject', id: 'acct-work' },
    observedAtMs: 1_000,
    fetchedAtMs: 1_000,
    staleAfterMs: 60_000,
    source: 'connectedServiceProbe',
    confidence: 'confirmed',
    state: 'loaded_data',
    planLabel: null,
    accountLabel: null,
    meters: [],
  };
}

function v4HydrationSource(): ProviderAccountUsageHydrationSource {
  return {
    localSource: localGroupSource,
    qualifiedSource: qualifiedGroupSource,
  };
}

describe('hydrateProviderAccountUsageStoreFromCurrentSources', () => {
  it.each([false, true])('starts both record reads and acquires credentials only for opened records (missing: %s)', async (missing) => {
    const snapshot = createSnapshot();
    const siblingAccountSubject = 'acct-personal';
    const siblingKey = { ...snapshot.recordKey, accountSubjectId: siblingAccountSubject };
    const siblingSnapshot = { ...snapshot, recordKey: siblingKey,
      accountSubject: { ...snapshot.accountSubject, id: siblingAccountSubject }, recordId: buildProviderAccountUsageRecordId(siblingKey) };
    const rows = [
      { source: v4HydrationSource(), snapshot },
      { source: {
        localSource: { ...localGroupSource, profileId: 'personal' },
        qualifiedSource: { ...qualifiedGroupSource, ref: { service: qualifiedService, accountId: 'personal' } },
      }, snapshot: siblingSnapshot },
    ] as const;
    const firstStarted = Promise.withResolvers<void>();
    const releaseFirst = Promise.withResolvers<void>();
    const readRecord = vi.fn(async ({ recordId }: { recordId: typeof snapshot.recordId }) => {
      const row = rows.find(candidate => candidate.snapshot.recordId === recordId)!;
      if (row === rows[0]) {
        firstStarted.resolve();
        await releaseFirst.promise;
        if (missing) return null;
      }
      return { content: { t: 'plain' as const, v: row.snapshot },
        metadata: { fetchedAt: 1_000, staleAfterMs: 60_000, status: 'ok' as const },
        sources: [row.source.qualifiedSource] };
    });
    const resolveService = vi.fn(async () => null);
    const readCredential = vi.fn(async (source: QualifiedConnectedServiceUsageSourceV4) => ({
      providerAccountId: 'acct-' + source.ref.accountId, providerOrganizationId: null,
    }));
    const store = createProviderAccountUsageStore();
    const pending = hydrateProviderAccountUsageStoreFromCurrentSources({
      sources: rows.map(row => row.source),
      async resolveRecordIdForSource(source) {
        const row = rows.find(candidate => candidate.source.qualifiedSource.ref.accountId === source.ref.accountId)!;
        return { source, recordId: row.snapshot.recordId, providerAccountId: row.snapshot.recordKey.accountSubjectId,
          fetchedAt: row.snapshot.fetchedAtMs, staleAfterMs: row.snapshot.staleAfterMs };
      },
      api: { currentnessRequest: createAccountEncryptionCurrentnessRequestFixture({ token: 'token', encryption: null }), readProviderAccountUsageRecord: readRecord },
      credentials: { token: 'token', encryption: null },
      store,
      resolveUsageIdentity: resolveService,
      resolveCurrentProviderAccountIdentityForSource: readCredential,
      nowMs: 1_001,
    });
    await Promise.race([firstStarted.promise, pending]);
    await setImmediate();
    const readsWhileHeld = readRecord.mock.calls.length;
    const accountsWhileHeld = readCredential.mock.calls.map(([source]) => source.ref.accountId);
    releaseFirst.resolve();
    const result = await pending;
    expect(readsWhileHeld).toBe(2);
    expect(accountsWhileHeld).toEqual(['personal']);
    expect(readRecord).toHaveBeenCalledTimes(2);
    expect(resolveService).toHaveBeenCalledTimes(1);
    expect(readCredential.mock.calls.map(([source]) => source.ref.accountId))
      .toEqual(missing ? ['personal'] : ['personal', 'work']);
    expect(result.dispositions.map(row => row.status)).toEqual([missing ? 'missing' : 'hydrated_fresh', 'hydrated_fresh']);
    expect(store.resolveBySource(rows[1].source.localSource)?.recordId).toBe(siblingSnapshot.recordId);
  });

  it('finishes empty startup hydration without an Account encryption mode request', async () => {
    const currentnessRequest = vi.fn(async () => ({ status: 200, data: {} }));
    const result = await hydrateProviderAccountUsageStoreFromCurrentSources({
      sources: [],
      resolveRecordIdForSource: async () => null,
      api: { currentnessRequest, readProviderAccountUsageRecord: async () => null },
      credentials: { token: 'token', encryption: null },
      store: createProviderAccountUsageStore(),
      nowMs: 1_000,
    });
    expect(result).toEqual({ hydratedRecordIds: [], dispositions: [] });
    expect(currentnessRequest).not.toHaveBeenCalled();
  });

  it('withdraws an actually refused exact source while preserving accepted siblings and recovers on the next read', async () => {
    const snapshot = createSnapshot();
    const store = createProviderAccountUsageStore();
    const siblingSource: ConnectedServiceUsageSourceV1 = { ...localGroupSource, groupId: 'accepted-team' };
    let refused = false;
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (String(url).includes('/sources/resolve?')) return refused
        ? { status: 409, data: { error: 'ownership_unproven' } }
        : { status: 200, data: { source: qualifiedGroupSource, recordId: snapshot.recordId,
          providerAccountId: 'acct-work', fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs } };
      return { status: 200, data: { content: { t: 'plain', v: snapshot },
        metadata: { fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, status: 'ok' }, sources: [qualifiedGroupSource] } };
    });
    const hydrate = () => hydrateProviderAccountUsageStoreFromCurrentSources({
      sources: [v4HydrationSource()],
      resolveRecordIdForSource: source => resolveQualifiedProviderAccountUsageSourceV4({ token: 'token', source }),
      api: { currentnessRequest: createAccountEncryptionCurrentnessRequestFixture({ token: 'token', encryption: null }),
        readProviderAccountUsageRecord: ({ recordId }) => readQualifiedProviderAccountUsageRecordV4({ token: 'token', recordId }) },
      credentials: { token: 'token', encryption: null }, store, nowMs: snapshot.fetchedAtMs + 1,
    });
    try {
      expect((await hydrate()).dispositions[0]?.status).toBe('hydrated_fresh');
      store.recordSnapshot(snapshot, { sources: [siblingSource] });
      refused = true;
      await expect(resolveQualifiedProviderAccountUsageSourceV4({ token: 'token', source: qualifiedGroupSource }))
        .rejects.toMatchObject({ code: 'ownership_unproven', status: 409 });
      expect((await hydrate()).dispositions).toEqual([{ source: localGroupSource, status: 'ownership_unproven' }]);
      expect(store.resolveBySource(localGroupSource)).toBeNull();
      expect(store.resolveBySource(siblingSource)?.recordId).toBe(snapshot.recordId);
      expect(store.resolveRecordId(snapshot.recordId)?.recordId).toBe(snapshot.recordId);
      refused = false;
      expect((await hydrate()).dispositions[0]?.status).toBe('hydrated_fresh');
      expect(store.resolveBySource(localGroupSource)?.recordId).toBe(snapshot.recordId);
    } finally {
      get.mockRestore();
    }
  });

  it.each([
    ['plain', undefined, 'org-current', false, undefined, undefined],
    ['e2ee', undefined, 'org-current', false, undefined, undefined],
    ['plain', 'org-old', 'org-current', false, undefined, undefined],
    ['plain', 'org-current', null, false, undefined, undefined],
    ['plain', 'org-current', 'org-current', true, undefined, undefined],
    ['plain', 'org-current', 'org-current', true, 'semantic-provider', 'semantic-provider'],
    ['plain', 'org-current', 'org-current', false, 'semantic-provider', 'happier.agent.codex/openai-codex'],
  ] as const)('admits %s scoped usage only with declared current organization proof (%s, %s)', async (mode, observedOrganization, currentOrganization, expectedHydrated, declaredProvider, observedProvider) => {
    const base = createSnapshot();
    const recordKey = { ...base.recordKey, ...(observedProvider ? { providerId: observedProvider } : {}),
      ...(observedOrganization ? { quotaScope: 'organization' as const, quotaScopeId: observedOrganization } : {}),
    };
    const snapshot = { ...base, providerId: recordKey.providerId, recordKey, recordId: buildProviderAccountUsageRecordId(recordKey) };
    const secret = new Uint8Array(32).fill(9);
    const credentials = { token: 'token', encryption: mode === 'plain' ? null : { type: 'legacy' as const, secret } };
    const sealed = sealProviderAccountUsageSnapshot({ writePolicy: predecessorUsageWritePolicy, snapshot, material: { type: 'legacy', secret },
      randomBytes: (length) => new Uint8Array(length).fill(7) });
    const store = createProviderAccountUsageStore();
    const result = await hydrateProviderAccountUsageStoreFromCurrentSources({
      sources: [v4HydrationSource()],
      resolveUsageIdentity: async () => ({ requiredContext: 'organization', ...(declaredProvider ? { providerId: declaredProvider } : {}) }),
      resolveCurrentProviderAccountIdentityForSource: async () => currentOrganization ? {
        providerAccountId: 'acct-work', providerOrganizationId: currentOrganization,
      } : null,
      resolveRecordIdForSource: async (source) => ({ source, recordId: snapshot.recordId,
        providerAccountId: 'acct-work', fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs }),
      api: { currentnessRequest: createAccountEncryptionCurrentnessRequestFixture(credentials),
        readProviderAccountUsageRecord: async () => ({
          content: mode === 'plain' ? { t: 'plain' as const, v: snapshot }
            : { t: 'encrypted' as const, c: sealed.ciphertext },
          metadata: { fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, status: 'ok' as const },
          sources: [qualifiedGroupSource],
        }),
      },
      credentials, store, nowMs: 1_001,
    });
    expect(store.resolveBySource(localGroupSource)?.recordId ?? null).toBe(expectedHydrated ? snapshot.recordId : null);
    expect(result.dispositions[0]?.status).toBe(expectedHydrated ? 'hydrated_fresh' : 'ownership_unproven');
  });

  it('hydrates a V4 record only when the exact qualified source is linked by the owner', async () => {
    const snapshot = createSnapshot();
    const store = createProviderAccountUsageStore();
    const readProviderAccountUsageRecord = vi.fn(async () => ({
      content: { t: 'plain' as const, v: snapshot },
      metadata: {
        fetchedAt: snapshot.fetchedAtMs,
        staleAfterMs: snapshot.staleAfterMs,
        status: 'ok' as const,
      },
      sources: [qualifiedGroupSource],
    }));

    const result = await hydrateProviderAccountUsageStoreFromCurrentSources({
      sources: [v4HydrationSource()],
      resolveRecordIdForSource: async (source) => ({
        source,
        recordId: snapshot.recordId,
        providerAccountId: 'acct-work',
        fetchedAt: snapshot.fetchedAtMs,
        staleAfterMs: snapshot.staleAfterMs,
      }),
      api: {
        currentnessRequest: createAccountEncryptionCurrentnessRequestFixture({ token: 'token', encryption: null }),
        readProviderAccountUsageRecord,
      },
      credentials: { token: 'token', encryption: null },
      store,
      nowMs: snapshot.fetchedAtMs + 1,
    });

    expect(result).toEqual({
      hydratedRecordIds: [snapshot.recordId],
      dispositions: [{
        source: localGroupSource,
        status: 'hydrated_fresh',
        recordId: snapshot.recordId,
      }],
    });
    expect(readProviderAccountUsageRecord).toHaveBeenCalledWith({
      recordId: snapshot.recordId,
    });
    expect(store.resolveBySource(localGroupSource)?.recordId).toBe(snapshot.recordId);
  });

  it('refuses a V4 response whose source relation is for another group generation', async () => {
    const snapshot = createSnapshot();
    const store = createProviderAccountUsageStore();

    const result = await hydrateProviderAccountUsageStoreFromCurrentSources({
      sources: [v4HydrationSource()],
      resolveRecordIdForSource: async (source) => ({
        source,
        recordId: snapshot.recordId,
        providerAccountId: 'acct-work',
        fetchedAt: snapshot.fetchedAtMs,
        staleAfterMs: snapshot.staleAfterMs,
      }),
      api: {
        currentnessRequest: createAccountEncryptionCurrentnessRequestFixture({ token: 'token', encryption: null }),
        readProviderAccountUsageRecord: async () => ({
          content: { t: 'plain' as const, v: snapshot },
          metadata: {
            fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs,
            status: 'ok' as const,
          },
          sources: [{ ...qualifiedGroupSource, groupGeneration: 3 }],
        }),
      },
      credentials: { token: 'token', encryption: null },
      store,
      nowMs: snapshot.fetchedAtMs + 1,
    });

    expect(result.dispositions).toEqual([{
      source: localGroupSource,
      status: 'ownership_unproven',
    }]);
    expect(store.listSnapshots()).toEqual([]);
  });

  it.each(['before', 'after', 'root_only', 'currentness_retry', 'history_retry', 'corrupt'] as const)(
    'opens the V4 encrypted record through recovery rotation and startup (%s)', async rotation => {
    const snapshot = {
      ...createSnapshot(),
      recoveryCreditDetails: { grant: { remainingCount: 2, appliesToProviderLimitIds: ['weekly'], unavailableReason: 'cooldown' as const } },
      subscription: {
        status: 'subscribed' as const, renewal: 'off' as const,
        observedAtMs: 900, staleAfterMs: 60_000,
        currentPeriodEndAtMs: 1_800_000_000_000,
      },
    };
    // After a replacement Home names the new content root and serves the earlier key only as signed history.
    const scope = { homeId: 'srv_usage_hydration', accountId: 'usage-hydration-account' };
    const replaced = rotation === 'before' || rotation === 'root_only' ? null : await createTwiceReplacedRecoveryAccount(scope);
    const home = replaced ? await startReplacedRecoveryHome({ ...scope, account: replaced }) : null;
    if (home) onTestFinished(() => home.close());
    const machineKey = replaced?.legacyContentKey ?? new Uint8Array(32).fill(7);
    const encryption = { type: 'dataKey' as const, machineKey, publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey };
    const rotated = rotation === 'root_only';
    const contentRoot = new Uint8Array(32).fill(19);
    const token = `e30.${Buffer.from(JSON.stringify({ sub: scope.accountId })).toString('base64url')}.sig`;
    const credentials = { token, encryption: replaced
      ? { type: 'legacy' as const, secret: replaced.current, recoveryLocator: replaced.locator, legacyContentKey: machineKey }
      : rotated ? { type: 'rotatedContent' as const, contentRoot, recoveryLocator: new Uint8Array(32).fill(10) } : encryption };
    const selected = rotated ? createSnapshot() : snapshot;
    const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
    const sealed = rotated ? { ciphertext: sealAccountScopedBlobCiphertext({ kind: 'provider_account_usage_snapshot',
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
        material: { type: 'contentRoot', contentRoot }, payload: selected, randomBytes: length => new Uint8Array(length).fill(6) }),
      subscription: undefined, recoveryCreditDetails: undefined }
      : sealProviderAccountUsageSnapshot({ writePolicy: predecessorUsageWritePolicy,
      material: encryption,
      snapshot,
      randomBytes: (length) => new Uint8Array(length).fill(6),
    });
    const store = createProviderAccountUsageStore();
    const { deriveAccountXWingDraft11PublicKey } = await import('@happier-dev/protocol/crypto/xWingDraft11');
    const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionKeyFingerprintV1');
    if (home && rotation === 'currentness_retry') home.state.currentnessStatus = 503;
    if (home && rotation === 'history_retry') home.state.historyStatus = 503;
    const currentnessRequest = rotated ? async () => {
      const fingerprint = computeAccountEncryptionMigrateKeyFingerprintV1(await deriveAccountXWingDraft11PublicKey(contentRoot));
      return { status: 200, data: { mode: 'e2ee', version: 1, updatedAt: 2, signingKeyFingerprint: null, settingsVersion: 1,
        contentKeyFingerprint: fingerprint, rotatedContentKeyFingerprint: fingerprint, accountScopedWriteV2At: 1 } };
    } : home ? undefined
      : createAccountEncryptionCurrentnessRequestFixture(credentials);

    const hydrate = () => hydrateProviderAccountUsageStoreFromCurrentSources({
      sources: [v4HydrationSource()],
      resolveRecordIdForSource: async (source) => ({
        source,
        recordId: snapshot.recordId,
        providerAccountId: 'acct-work',
        fetchedAt: snapshot.fetchedAtMs,
        staleAfterMs: snapshot.staleAfterMs,
      }),
      api: {
        currentnessRequest,
        readProviderAccountUsageRecord: async () => ({
          content: {
            t: 'encrypted' as const, c: rotation === 'corrupt' ? 'invalid-ciphertext' : sealed.ciphertext,
            subscription: sealed.subscription, recoveryCreditDetails: sealed.recoveryCreditDetails,
          },
          metadata: {
            fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs,
            status: 'ok' as const,
          },
          sources: [qualifiedGroupSource],
        }),
      },
      credentials,
      store,
      nowMs: snapshot.fetchedAtMs + 1,
    });
    if (home) {
      const startLoop = vi.fn(() => ({ stop: vi.fn() }));
      const onHydrationRetry = vi.fn(() => {
        home.state.currentnessStatus = 200;
        home.state.historyStatus = 200;
      });
      const outcome = await runWithServerHttpBaseUrl(home.origin, () =>
        activateConnectedServiceQuotaAutomationAfterProviderAccountUsageHydration({
          enabled: true,
          awaitReadiness: async () => {},
          createCoordinator: () => ({ listStatusReadAccounts: async () => [qualifiedGroupSource.ref] }),
          hydrate: async () => {
            await hydrate();
            return {};
          },
          startLoop,
          retryIntervalMs: 1,
          onHydrationRetry,
          onActivationError: vi.fn(),
        }));
      if (rotation === 'corrupt') {
        expect(outcome).toMatchObject({ status: 'quota_policy_disabled' });
        expect(onHydrationRetry).not.toHaveBeenCalled();
        expect(startLoop).not.toHaveBeenCalled();
        return;
      }
      expect(outcome).toMatchObject({ status: 'active' });
      expect(startLoop).toHaveBeenCalledOnce();
      expect(onHydrationRetry).toHaveBeenCalledTimes(rotation === 'currentness_retry' || rotation === 'history_retry' ? 1 : 0);
      expect(home.state.historyReads).toBe(rotation === 'history_retry' ? 2 : 1);
    } else {
      expect((await hydrate()).hydratedRecordIds).toEqual([snapshot.recordId]);
    }
    expect(store.resolveBySource(localGroupSource)?.recordId).toBe(snapshot.recordId);
    expect(store.resolveBySource(localGroupSource)?.subscription).toEqual(selected.subscription);
    expect(store.resolveBySource(localGroupSource)?.recoveryCreditDetails).toEqual(selected.recoveryCreditDetails);
  });

  it('hydrates future-dated evidence as stale and schedules a bounded refresh', async () => {
    const snapshot = {
      ...createSnapshot(),
      observedAtMs: 100_000,
      fetchedAtMs: 100_000,
    };
    const store = createProviderAccountUsageStore();

    const result = await hydrateProviderAccountUsageStoreFromCurrentSources({
      sources: [v4HydrationSource()],
      resolveRecordIdForSource: async (source) => ({
        source,
        recordId: snapshot.recordId,
        providerAccountId: 'acct-work',
        fetchedAt: snapshot.fetchedAtMs,
        staleAfterMs: snapshot.staleAfterMs,
      }),
      api: {
        currentnessRequest: createAccountEncryptionCurrentnessRequestFixture({ token: 'token', encryption: null }),
        readProviderAccountUsageRecord: async () => ({
          content: { t: 'plain' as const, v: snapshot },
          metadata: {
            fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs,
            status: 'ok' as const,
          },
          sources: [qualifiedGroupSource],
        }),
      },
      credentials: { token: 'token', encryption: null },
      store,
      nowMs: 10_000,
    });

    expect(result.dispositions).toEqual([{
      source: expect.objectContaining({
        profileId: 'work',
        bindingKind: 'group_member',
        groupId: 'team',
        groupGeneration: 4,
      }),
      status: 'hydrated_stale',
      recordId: snapshot.recordId,
    }]);
  });
});
