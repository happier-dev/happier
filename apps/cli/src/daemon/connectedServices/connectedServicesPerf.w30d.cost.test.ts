import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import {
  buildConnectedServiceCredentialRecord,
  buildProviderAccountUsageRecordId,
  QualifiedConnectedAccountCredentialSnapshotV4Schema,
  type ConnectedServiceId,
  type ConnectedServiceUsageSourceV1,
  type ProviderAccountUsageSnapshotV1,
  type QualifiedConnectedAccountServiceRef,
  type QualifiedConnectedServiceUsageSourceV4,
} from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';

import { resolveConnectedServiceCredentialResolutions } from '@/cloud/connectedServices/resolveConnectedServiceCredentials';
import {
  hydrateProviderAccountUsageStoreFromCurrentSources,
  type ProviderAccountUsageHydrationSource,
} from './accountUsage/hydration';
import { createProviderAccountUsageStore } from './accountUsage/store';
import { admitConnectedServiceAuthForSpawn } from './resolveConnectedServiceAuthForSpawn';

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeUsageSnapshot(providerId: string, accountSubjectId: string): ProviderAccountUsageSnapshotV1 {
  const recordKey = {
    providerId,
    accountSubjectId,
    subjectKind: 'account' as const,
    quotaScope: 'account' as const,
  };
  return {
    v: 1,
    recordId: buildProviderAccountUsageRecordId(recordKey),
    recordKey,
    providerId,
    accountSubject: { kind: 'providerSubject', id: accountSubjectId },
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

describe('connected services CLI/daemon performance cost contracts (W30-D)', () => {
  it('hydrates 12 usage sources concurrently with single-flight record/service deduplication and deterministic disposition order', async () => {
    const services: readonly { service: QualifiedConnectedAccountServiceRef; serviceId: string; providerId: string }[] = [
      { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, serviceId: 'happier.agent.codex/openai-codex', providerId: 'codex' },
      { service: { pluginId: 'happier.agent.claude', localId: 'anthropic' }, serviceId: 'happier.agent.claude/anthropic', providerId: 'anthropic' },
      { service: { pluginId: 'happier.agent.gemini', localId: 'gemini' }, serviceId: 'happier.agent.gemini/gemini', providerId: 'gemini' },
    ];

    const sources: ProviderAccountUsageHydrationSource[] = [];
    const snapshotsByRecordId = new Map<string, ProviderAccountUsageSnapshotV1>();
    const sourcesByRecordId = new Map<string, QualifiedConnectedServiceUsageSourceV4[]>();
    const recordIdBySourceKey = new Map<string, { recordId: string; providerAccountId: string }>();

    // 12 sources across 3 services, sharing 6 distinct provider accounts/recordIds (2 profiles per shared recordId).
    for (let i = 0; i < 12; i += 1) {
      const svc = services[i % services.length]!;
      const sharedBucket = Math.floor(i / 2);
      const accountSubjectId = `acct-shared-${sharedBucket}`;
      const snapshot = makeUsageSnapshot(svc.providerId, accountSubjectId);
      const profileId = `profile-${i}`;
      const localSource: ConnectedServiceUsageSourceV1 = {
        serviceId: svc.serviceId,
        profileId,
        bindingKind: 'profile',
      };
      const qualifiedSource: QualifiedConnectedServiceUsageSourceV4 = {
        ref: { service: svc.service, accountId: profileId },
        bindingKind: 'account',
      };
      sources.push({ localSource, qualifiedSource });
      snapshotsByRecordId.set(snapshot.recordId, snapshot);
      const existing = sourcesByRecordId.get(snapshot.recordId) ?? [];
      existing.push(qualifiedSource);
      sourcesByRecordId.set(snapshot.recordId, existing);
      recordIdBySourceKey.set(`${svc.serviceId}:${profileId}`, {
        recordId: snapshot.recordId,
        providerAccountId: accountSubjectId,
      });
    }

    let inFlightResolve = 0;
    let peakResolve = 0;
    const resolveBarrier = createDeferred();
    let resolveCalls = 0;
    const readRecordCalls = new Map<string, number>();
    const usageIdentityCalls = new Map<string, number>();
    const encryptionModeCalls = vi.fn(createAccountEncryptionCurrentnessRequestFixture({ token: 'token', encryption: null }));

    const store = createProviderAccountUsageStore();
    const hydrationPromise = hydrateProviderAccountUsageStoreFromCurrentSources({
      sources,
      resolveRecordIdForSource: async (source) => {
        resolveCalls += 1;
        inFlightResolve += 1;
        peakResolve = Math.max(peakResolve, inFlightResolve);
        if (peakResolve >= 4) resolveBarrier.resolve();
        await Promise.race([
          resolveBarrier.promise,
          new Promise((resolve) => setTimeout(resolve, 40)),
        ]);
        inFlightResolve -= 1;
        const key = `${source.ref.service.pluginId}/${source.ref.service.localId}:${source.ref.accountId}`;
        const mapped = recordIdBySourceKey.get(key)!;
        const snap = snapshotsByRecordId.get(mapped.recordId)!;
        return {
          source,
          recordId: mapped.recordId,
          providerAccountId: mapped.providerAccountId,
          fetchedAt: snap.fetchedAtMs,
          staleAfterMs: snap.staleAfterMs,
        };
      },
      resolveUsageIdentity: async (service) => {
        const key = `${service.pluginId}/${service.localId}`;
        usageIdentityCalls.set(key, (usageIdentityCalls.get(key) ?? 0) + 1);
        const match = services.find((item) => item.serviceId === key)!;
        return { providerId: match.providerId };
      },
      api: {
        currentnessRequest: encryptionModeCalls,
        readProviderAccountUsageRecord: async ({ recordId }) => {
          readRecordCalls.set(recordId, (readRecordCalls.get(recordId) ?? 0) + 1);
          const snap = snapshotsByRecordId.get(recordId)!;
          return {
            content: { t: 'plain' as const, v: snap },
            metadata: { fetchedAt: snap.fetchedAtMs, staleAfterMs: snap.staleAfterMs, status: 'ok' as const },
            sources: sourcesByRecordId.get(recordId)!,
          };
        },
      },
      credentials: { token: 'token', encryption: null },
      store,
      nowMs: 1_001,
    });

    const result = await hydrationPromise;

    // Cost contract: parallel bounded resolution + single-flight per-record, per-service, and encryption-mode reads.
    expect(resolveCalls).toBe(12);
    expect(peakResolve).toBeGreaterThanOrEqual(4);
    expect(encryptionModeCalls).toHaveBeenCalledTimes(1);
    expect(usageIdentityCalls.size).toBe(3);
    for (const count of usageIdentityCalls.values()) {
      expect(count).toBe(1);
    }
    expect(readRecordCalls.size).toBe(snapshotsByRecordId.size);
    for (const count of readRecordCalls.values()) {
      expect(count).toBe(1);
    }

    // Deterministic order and full store hydration parity.
    expect(result.dispositions.map((item) => item.source.profileId)).toEqual(
      sources.map((item) => item.localSource.profileId),
    );
    expect(result.dispositions.every((item) => item.status === 'hydrated_fresh')).toBe(true);
    for (const source of sources) {
      expect(store.resolveBySource(source.localSource)).not.toBeNull();
    }
  });

  it('resolves multiple connected service credential bindings concurrently while preserving deterministic map order', async () => {
    const bindings: readonly { serviceId: ConnectedServiceId; profileId: string; kind: 'oauth' | 'token' }[] = [
      { serviceId: 'openai-codex', profileId: 'codex-work', kind: 'oauth' },
      { serviceId: 'claude-subscription', profileId: 'claude-work', kind: 'oauth' },
      { serviceId: 'gemini', profileId: 'gemini-work', kind: 'token' },
      { serviceId: 'openai', profileId: 'openai-work', kind: 'token' },
    ];
    let inFlight = 0;
    let peak = 0;
    const barrier = createDeferred();

    const resolutions = await resolveConnectedServiceCredentialResolutions({
      credentials: { token: 'fixture', encryption: null },
      api: { getAccountEncryptionMode: async () => 'plain' },
      bindings: bindings.map(({ serviceId, profileId }) => ({ serviceId, profileId })),
      readCredential: async ({ ref }) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        if (peak >= bindings.length) barrier.resolve();
        await Promise.race([
          barrier.promise,
          new Promise((resolve) => setTimeout(resolve, 40)),
        ]);
        inFlight -= 1;
        const binding = bindings.find((item) => item.profileId === ref.accountId)!;
        const record = binding.kind === 'oauth'
          ? buildConnectedServiceCredentialRecord({
              now: 1_000,
              serviceId: binding.serviceId,
              profileId: binding.profileId,
              kind: 'oauth',
              oauth: {
                accessToken: `access-${binding.profileId}`,
                refreshToken: `refresh-${binding.profileId}`,
                idToken: null,
                scope: null,
                tokenType: null,
                providerAccountId: `acct-${binding.profileId}`,
                providerEmail: null,
              },
            })
          : buildConnectedServiceCredentialRecord({
              now: 1_000,
              serviceId: binding.serviceId,
              profileId: binding.profileId,
              kind: 'token',
              token: {
                token: `sk-${binding.profileId}`,
                providerAccountId: `acct-${binding.profileId}`,
                providerEmail: null,
              },
            });
        return QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
          ref,
          authenticationModeId: binding.kind === 'oauth' ? 'oauth' : 'api-key',
          revisionSemantics: 'revisioned',
          credentialRevision: `csr_0123456789ABCDEFGHJKMNPQR${bindings.indexOf(binding)}`,
          configurationRevision: null,
          content: { t: 'plain', v: record },
          metadata: { scopes: [] },
        });
      },
    });

    // Cost contract: all 4 bindings resolve concurrently rather than serially.
    expect(peak).toBe(bindings.length);
    // Deterministic order & values.
    expect([...resolutions.keys()]).toEqual(bindings.map((binding) => binding.serviceId));
    for (const binding of bindings) {
      expect(resolutions.get(binding.serviceId)?.record.profileId).toBe(binding.profileId);
    }
  });

  it('runs spawn preflight profile reads and credential refreshes concurrently across multiple connected services', async () => {
    const services = [
      { pluginId: 'happier.agent.codex', localId: 'openai-codex', key: 'happier.agent.codex/openai-codex', accountId: 'codex-1' },
      { pluginId: 'happier.agent.claude', localId: 'anthropic', key: 'happier.agent.claude/anthropic', accountId: 'claude-1' },
      { pluginId: 'happier.agent.gemini', localId: 'gemini', key: 'happier.agent.gemini/gemini', accountId: 'gemini-1' },
    ] as const;

    let readInFlight = 0;
    let peakRead = 0;
    const readBarrier = createDeferred();

    let refreshInFlight = 0;
    let peakRefresh = 0;
    const refreshBarrier = createDeferred();

    const admitted = await admitConnectedServiceAuthForSpawn({
      agentId: 'codex',
      materializationKey: 'w30d-spawn-preflight',
      credentials: { token: 'fixture', encryption: null },
      api: { getAccountEncryptionMode: async () => 'plain' } as never,
      connectedServicesBindingsRaw: {
        v: 2,
        bindingsByServiceId: Object.fromEntries(
          services.map((svc) => [svc.key, { source: 'connected' as const, selection: 'profile' as const, profileId: svc.accountId }]),
        ),
      },
      resolveQualifiedPurposeBindingSnapshot: () => ({
        bindings: services.map((svc) => ({
          purpose: { pluginId: svc.pluginId, localId: 'runtime' },
          serviceRefs: [{ pluginId: svc.pluginId, localId: svc.localId }],
          target: {
            kind: 'account' as const,
            account: { service: { pluginId: svc.pluginId, localId: svc.localId }, accountId: svc.accountId },
          },
          allowedCredentialKinds: ['oauth' as const, 'token' as const],
        })),
      }) as never,
      qualifiedConnectedAccountApi: {
        readGroup: async () => null,
        listAccounts: async ({ service }) => {
          readInFlight += 1;
          peakRead = Math.max(peakRead, readInFlight);
          if (peakRead >= services.length) readBarrier.resolve();
          await Promise.race([
            readBarrier.promise,
            new Promise((resolve) => setTimeout(resolve, 40)),
          ]);
          readInFlight -= 1;
          const match = services.find((svc) => svc.pluginId === service.pluginId && svc.localId === service.localId);
          return {
            service,
            accounts: match ? [{
              ref: { service, accountId: match.accountId },
              status: 'connected' as const,
              kind: 'oauth' as const,
              authenticationModeId: 'oauth',
              revisionSemantics: 'revisioned' as const,
              credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQ0',
              configurationReady: true,
              configurationRevision: null,
              scopes: [],
            }] : [],
          };
        },
      },
      credentialRefreshService: {
        refreshQualifiedConnectedAccountCredentialForSpawnPreflight: async ({ profile }: { profile: Record<string, unknown> }) => {
          refreshInFlight += 1;
          peakRefresh = Math.max(peakRefresh, refreshInFlight);
          if (peakRefresh >= services.length) refreshBarrier.resolve();
          await Promise.race([
            refreshBarrier.promise,
            new Promise((resolve) => setTimeout(resolve, 40)),
          ]);
          refreshInFlight -= 1;
          return {
            status: 'ready' as const,
            profile: {
              ...profile,
              credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQ1',
            },
          };
        },
      } as never,
      nowMs: () => 1_000,
    });

    expect(admitted).not.toBeNull();
    expect(peakRead).toBe(services.length);
    expect(peakRefresh).toBe(services.length);
    expect(admitted?.credentialBindings.map((binding) => binding.serviceId)).toEqual(
      services.map((svc) => svc.key),
    );
  });
});
