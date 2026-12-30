import {
    buildProviderAccountUsageRecordId,
    buildQualifiedPluginContributionKey,
    type ConnectedServiceUsageSourceV1,
    type ProviderAccountUsageRecordKeyV1,
    type ProviderAccountUsageSnapshotV1,
    type PluginConnectedAccountDescriptorContributionV2,
} from '@happier-dev/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderAccountUsageOrganizationContext } from '@happier-dev/protocol/connect/accountUsage';
import { ConnectedServiceUsageSourceV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import type { ProviderAccountUsageAdoptionV1 } from './adoption';

type PreparedAdoption = Readonly<{
    status: 'adopted' | 'already_adopted';
    fromRecordId: string;
    toRecordId: string;
    snapshot: ProviderAccountUsageSnapshotV1 | null;
    commit(): Readonly<{
        status: 'adopted' | 'already_adopted';
        fromRecordId: string;
        toRecordId: string;
    }>;
}>;

type ProviderAccountUsageStore = Readonly<{
    recordSnapshot(
        snapshot: ProviderAccountUsageSnapshotV1,
        observation?: Readonly<{
            sources?: readonly ConnectedServiceUsageSourceV1[];
    }>,
    ): Readonly<{
        status: 'snapshot_advanced' | 'source_linked' | 'duplicate' | 'older';
        recordId: string;
        snapshotAdvanced: boolean;
        sourceLinked: boolean;
    }>;
    resolveRecordId(recordId: string): ProviderAccountUsageSnapshotV1 | null;
    resolveBySource(source: ConnectedServiceUsageSourceV1): ProviderAccountUsageSnapshotV1 | null;
    listSnapshots(): readonly ProviderAccountUsageSnapshotV1[];
    retainSourcesForProfile(input: Readonly<{
        serviceId: ConnectedServiceUsageSourceV1['serviceId'];
        profileId: string;
        context: ProviderAccountUsageOrganizationContext | null;
        usageIdentity?: PluginConnectedAccountDescriptorContributionV2['usageIdentity'];
    }>): void;
    prepareAdoption(adoption: ProviderAccountUsageAdoptionV1): PreparedAdoption;
}>;

type StoreModule = Readonly<{
    createProviderAccountUsageStore(): ProviderAccountUsageStore;
    isProviderAccountUsageStoreMutationAccepted(result: Readonly<{
        status: 'snapshot_advanced' | 'source_linked' | 'duplicate' | 'older';
        recordId: string;
        snapshotAdvanced: boolean;
        sourceLinked: boolean;
    }>): boolean;
}>;

async function loadStoreModule(): Promise<StoreModule | null> {
    return await import('./store').catch(() => null) as StoreModule | null;
}

function createKey(accountSubjectId: string): ProviderAccountUsageRecordKeyV1 {
    return {
        providerId: 'claude',
        accountSubjectId,
        subjectKind: accountSubjectId.startsWith('provisional:') ? 'unknown' : 'subscription',
        quotaScope: 'account',
    };
}

function createSnapshot(overrides: Partial<ProviderAccountUsageSnapshotV1> = {}): ProviderAccountUsageSnapshotV1 {
    const recordKey = overrides.recordKey ?? createKey('sub_stable_1');
    return {
        v: 1,
        recordId: buildProviderAccountUsageRecordId(recordKey),
        recordKey,
        providerId: recordKey.providerId,
        accountSubject: {
            kind: recordKey.accountSubjectId.startsWith('provisional:') ? 'provisionalLocalSubject' : 'providerSubject',
            id: recordKey.accountSubjectId,
        },
        observedAtMs: 1_000,
        fetchedAtMs: 1_000,
        staleAfterMs: 300_000,
        source: 'runtimeSignal',
        confidence: 'confirmed',
        state: 'loaded_data',
        planLabel: 'Team',
        accountLabel: 'same visible label',
        meters: [],
        ...overrides,
    };
}

describe('provider account usage store', () => {
    it('publishes only live local snapshot advances to recovery observers', async () => {
        const { createProviderAccountUsageStore } = await import('./store');
        const { readQuotaRecoveryProviderBindings, readQuotaRecoveryTrigger } = await import('../usageLimitRecovery/readQuotaRecoveryTrigger');
        const store = createProviderAccountUsageStore();
        const basis = createSnapshot({ recordKey: { ...createKey('account-a'), providerId: 'openai-codex' } });
        const quota = (at: number, used: number): ProviderAccountUsageSnapshotV1 => ({
            ...basis, observedAtMs: at, fetchedAtMs: at,
            meters: [{ meterId: 'weekly', label: 'Weekly', details: { limitCategory: 'usage_limit' },
                used, limit: 100, unit: 'count', status: 'ok', utilizationPct: used, resetsAt: 12_000 }],
        });
        const checks: number[] = [];
        const unsubscribe = store.subscribeToAdvancedSnapshots((previous, snapshot) => {
            if (readQuotaRecoveryProviderBindings(snapshot.providerId).includesAgent('codex')
                && readQuotaRecoveryTrigger(previous, snapshot, 5_000)?.matchesAllowance('weekly')) checks.push(snapshot.fetchedAtMs);
        });
        store.recordSnapshot(quota(1_000, 100));
        store.recordSnapshot(quota(2_000, 40)); // Hydration can carry a provider timestamp and original source.
        expect(checks).toEqual([]);
        store.recordSnapshot(quota(3_000, 100), { live: true });
        store.recordSnapshot(quota(4_000, 40), { live: true });
        store.recordSnapshot(quota(4_000, 40), { live: true });
        expect(checks).toEqual([4_000]);
        unsubscribe();
    });

    it.each([
        { serviceId: 'claude-subscription', providerId: 'claude', requiredContext: 'organization', quotaScope: 'organization', organizationId: 'org-one' },
        { serviceId: 'openai-codex', providerId: 'openai-codex', requiredContext: undefined, quotaScope: 'account', organizationId: null },
    ] as const)('removes wrong semantic provider aliases while retaining the current $serviceId allowance', async (input) => {
        const module = await loadStoreModule();
        const store = module!.createProviderAccountUsageStore();
        const profileSource = { serviceId: input.serviceId, profileId: 'primary', bindingKind: 'profile' } as const;
        const oldGroupSource = { ...profileSource, bindingKind: 'group_member', groupId: 'old-group' } as const;
        const currentGroupSource = { ...oldGroupSource, groupId: 'current-group' } as const;
        const otherProfileSource = { ...oldGroupSource, profileId: 'other' } as const;
        const qualifiedServiceId = ConnectedServiceUsageSourceV1Schema.parse(profileSource).serviceId;
        const snapshot = (providerId: string) => createSnapshot({ recordKey: {
            providerId, accountSubjectId: 'account-user', subjectKind: 'account', quotaScope: input.quotaScope,
            ...(input.organizationId ? { quotaScopeId: input.organizationId } : {}),
        } });
        const wrongProviderSnapshot = snapshot(qualifiedServiceId);
        const currentSnapshot = snapshot(input.providerId);
        store.recordSnapshot(wrongProviderSnapshot, { sources: [profileSource, oldGroupSource, otherProfileSource] });
        store.recordSnapshot(currentSnapshot, { sources: [currentGroupSource] });

        store.retainSourcesForProfile({ ...profileSource,
            context: { providerAccountId: 'account-user', providerOrganizationId: input.organizationId },
            usageIdentity: { providerId: input.providerId, ...(input.requiredContext ? { requiredContext: input.requiredContext } : {}) },
        });

        expect(store.resolveBySource(currentGroupSource)?.recordId).toBe(currentSnapshot.recordId);
        expect(store.resolveBySource(profileSource)).toBeNull();
        expect(store.resolveBySource(oldGroupSource)).toBeNull();
        expect(store.resolveBySource(otherProfileSource)?.recordId).toBe(wrongProviderSnapshot.recordId);
        expect(store.resolveRecordId(wrongProviderSnapshot.recordId)).toEqual(wrongProviderSnapshot);
        expect(store.listSnapshots()).toHaveLength(2);
    });

    it('retains an opaque account allowance for a declared provider while the current user is unknown', async () => {
        const module = await loadStoreModule();
        const store = module!.createProviderAccountUsageStore();
        const source = {
            serviceId: buildQualifiedPluginContributionKey({ pluginId: 'example.opaque', localId: 'account' }),
            profileId: 'primary', bindingKind: 'profile',
        } as const;
        const snapshot = createSnapshot({ recordKey: {
            providerId: 'opaque-provider', accountSubjectId: 'opaque-subscription', subjectKind: 'subscription', quotaScope: 'account',
        } });
        store.recordSnapshot(snapshot, { sources: [source] });
        store.retainSourcesForProfile({ ...source, context: null, usageIdentity: { providerId: 'opaque-provider' } });
        expect(store.resolveBySource(source)?.recordId).toBe(snapshot.recordId);
        store.retainSourcesForProfile({ ...source,
            context: { providerAccountId: 'account-user', providerOrganizationId: null },
            usageIdentity: { providerId: 'opaque-provider' },
        });
        expect(store.resolveBySource(source)).toBeNull();
        expect(store.resolveRecordId(snapshot.recordId)).toEqual(snapshot);
    });

    it('removes every mismatching source for a profile while preserving matching sources and account records', async () => {
        const module = await loadStoreModule();
        const store = module!.createProviderAccountUsageStore();
        const profileSource = { serviceId: 'claude-subscription', profileId: 'primary', bindingKind: 'profile' } as const;
        const oldGroupSource = { ...profileSource, bindingKind: 'group_member', groupId: 'old-group', groupGeneration: 1 } as const;
        const currentGroupSource = { ...oldGroupSource, groupId: 'current-group', groupGeneration: 2 } as const;
        const otherProfileSource = { ...oldGroupSource, profileId: 'other' } as const;
        const reboundSource = { ...oldGroupSource, groupId: 'rebound-group' } as const;
        const organizationSnapshot = (organizationId: string) => createSnapshot({ recordKey: {
            providerId: 'claude', accountSubjectId: 'account-user', subjectKind: 'account',
            quotaScope: 'organization', quotaScopeId: organizationId,
        } });
        const oldSnapshot = organizationSnapshot('org-a');
        const currentSnapshot = organizationSnapshot('org-b');
        store.recordSnapshot(oldSnapshot, { sources: [profileSource, oldGroupSource, otherProfileSource, reboundSource] });
        store.recordSnapshot(currentSnapshot, { sources: [currentGroupSource, reboundSource] });

        store.retainSourcesForProfile({ ...profileSource, context: {
            providerAccountId: 'account-user', providerOrganizationId: 'org-b',
        } });

        expect(store.resolveBySource(profileSource)).toBeNull();
        expect(store.resolveBySource(oldGroupSource)).toBeNull();
        expect(store.resolveBySource(currentGroupSource)?.recordId).toBe(currentSnapshot.recordId);
        expect(store.resolveBySource(reboundSource)?.recordId).toBe(currentSnapshot.recordId);
        expect(store.resolveBySource(otherProfileSource)?.recordId).toBe(oldSnapshot.recordId);
        expect(store.resolveRecordId(oldSnapshot.recordId)).toEqual(oldSnapshot);
        expect(store.listSnapshots()).toHaveLength(2);
        store.retainSourcesForProfile({ ...profileSource, context: null });
        expect(store.resolveBySource(currentGroupSource)).toBeNull();
        expect(store.resolveBySource(otherProfileSource)?.recordId).toBe(oldSnapshot.recordId);
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('retains independently fresher subscription facts without advancing the quota observation', async () => {
        const module = await loadStoreModule();
        const store = module!.createProviderAccountUsageStore();
        const previous = createSnapshot({ subscription: { status: 'subscribed', renewal: 'on', observedAtMs: 900, staleAfterMs: 60_000 } });
        store.recordSnapshot(previous);
        const refreshed = createSnapshot({ subscription: { ...previous.subscription!, observedAtMs: 950 } });
        expect(store.recordSnapshot(refreshed).status).toBe('snapshot_advanced');
        expect(store.resolveRecordId(previous.recordId)).toMatchObject({ fetchedAtMs: 1_000, observedAtMs: 1_000, subscription: { observedAtMs: 950 } });
        expect(store.recordSnapshot(previous).status).toBe('duplicate');
        expect(store.resolveRecordId(previous.recordId)?.subscription?.observedAtMs).toBe(950);
    });

    it('retains a valid subscription when a newer quota observation has no subscription result', async () => {
        const module = await loadStoreModule();
        expect(module).not.toBeNull();
        const store = module!.createProviderAccountUsageStore();
        const previous = createSnapshot({
            subscription: {
                status: 'subscribed', renewal: 'off', observedAtMs: 900,
                staleAfterMs: 60_000, currentPeriodEndAtMs: 1_800_000_000_000,
            },
        });
        store.recordSnapshot(previous);
        store.recordSnapshot(createSnapshot({
            fetchedAtMs: 2_000,
            observedAtMs: 2_000,
            subscription: undefined,
        }));
        expect(store.resolveRecordId(previous.recordId)?.subscription).toEqual(previous.subscription);
    });

    it('uses the typed status as the only mutation-acceptance authority', async () => {
        const module = await loadStoreModule();
        expect(module).not.toBeNull();
        const recordId = createSnapshot().recordId;
        expect(module!.isProviderAccountUsageStoreMutationAccepted({
            status: 'duplicate',
            recordId,
            snapshotAdvanced: true,
            sourceLinked: true,
        })).toBe(false);
        expect(module!.isProviderAccountUsageStoreMutationAccepted({
            status: 'snapshot_advanced',
            recordId,
            snapshotAdvanced: false,
            sourceLinked: false,
        })).toBe(true);
    });

    it('records one stable provider-subject snapshot and resolves explicit sources without exposing alias lookup', async () => {
        const module = await loadStoreModule();
        expect(module).not.toBeNull();
        const store = module!.createProviderAccountUsageStore();
        const stableSnapshot = createSnapshot({ accountLabel: 'same@example.com' });
        const firstProvisionalKey = createKey('provisional:native');
        const secondProvisionalKey = createKey('provisional:connected');

        expect(store.recordSnapshot(stableSnapshot, {
            sources: [{
                serviceId: 'anthropic',
                profileId: 'work',
                bindingKind: 'profile',
            }],
        })).toEqual({
            status: 'snapshot_advanced',
            recordId: stableSnapshot.recordId,
            snapshotAdvanced: true,
            sourceLinked: true,
        });

        store.recordSnapshot(createSnapshot({
            recordKey: firstProvisionalKey,
            accountSubject: { kind: 'provisionalLocalSubject', id: firstProvisionalKey.accountSubjectId },
            accountLabel: 'same@example.com',
        }));
        store.recordSnapshot(createSnapshot({
            recordKey: secondProvisionalKey,
            accountSubject: { kind: 'provisionalLocalSubject', id: secondProvisionalKey.accountSubjectId },
            accountLabel: 'same@example.com',
        }));

        expect('resolveByAlias' in store).toBe(false);
        expect(store.resolveBySource({
            serviceId: 'anthropic',
            profileId: 'work',
            bindingKind: 'profile',
        })?.recordId).toBe(stableSnapshot.recordId);
        expect(store.listSnapshots().map((snapshot) => snapshot.recordKey.accountSubjectId).sort()).toEqual([
            'provisional:connected',
            'provisional:native',
            'sub_stable_1',
        ]);
    });

    it('uses explicit connected-service sources when resolving group-member policy state', async () => {
        const module = await loadStoreModule();
        expect(module).not.toBeNull();
        const store = module!.createProviderAccountUsageStore();
        const snapshot = createSnapshot();

        store.recordSnapshot(snapshot, {
            sources: [{
                serviceId: 'anthropic',
                profileId: 'work',
                bindingKind: 'group_member',
                groupId: 'team',
                groupGeneration: 7,
            }],
        });

        expect(store.resolveBySource({
            serviceId: 'anthropic',
            profileId: 'work',
            bindingKind: 'group_member',
            groupId: 'team',
            groupGeneration: 7,
        })?.recordId).toBe(snapshot.recordId);
        expect(store.resolveBySource({
            serviceId: 'anthropic',
            profileId: 'work',
            bindingKind: 'group_member',
            groupId: 'team',
            groupGeneration: 6,
        })).toBeNull();
    });

    it('does not derive source lookup authority without an explicit source link', async () => {
        const module = await loadStoreModule();
        expect(module).not.toBeNull();
        const store = module!.createProviderAccountUsageStore();
        const snapshot = createSnapshot();

        store.recordSnapshot(snapshot);

        expect(store.resolveBySource({
            serviceId: 'anthropic',
            profileId: 'alias-only',
            bindingKind: 'profile',
        })).toBeNull();
    });

    it('classifies effective snapshot revisions, new source edges, duplicates, and older delivery', async () => {
        const module = await loadStoreModule();
        expect(module).not.toBeNull();
        const store = module!.createProviderAccountUsageStore();
        const sourceA: ConnectedServiceUsageSourceV1 = {
            serviceId: 'anthropic',
            profileId: 'work',
            bindingKind: 'profile',
        };
        const sourceB: ConnectedServiceUsageSourceV1 = {
            serviceId: 'anthropic',
            profileId: 'work',
            bindingKind: 'group_member',
            groupId: 'team',
            groupGeneration: 7,
        };
        const initial = createSnapshot({ fetchedAtMs: 2_000, observedAtMs: 2_000 });

        expect(store.recordSnapshot(initial, { sources: [sourceA] })).toEqual({
            status: 'snapshot_advanced',
            recordId: initial.recordId,
            snapshotAdvanced: true,
            sourceLinked: true,
        });
        expect(store.recordSnapshot(initial, { sources: [sourceA] })).toEqual({
            status: 'duplicate',
            recordId: initial.recordId,
            snapshotAdvanced: false,
            sourceLinked: false,
        });
        expect(store.recordSnapshot(createSnapshot({
            fetchedAtMs: 1_000,
            observedAtMs: 1_000,
            planLabel: 'outdated',
        }))).toEqual({
            status: 'older',
            recordId: initial.recordId,
            snapshotAdvanced: false,
            sourceLinked: false,
        });
        expect(store.recordSnapshot(createSnapshot({
            fetchedAtMs: 1_000,
            observedAtMs: 1_000,
            planLabel: 'outdated',
        }), { sources: [sourceB] })).toEqual({
            status: 'source_linked',
            recordId: initial.recordId,
            snapshotAdvanced: false,
            sourceLinked: true,
        });
        expect(store.resolveBySource(sourceB)).toEqual(initial);

        expect(store.recordSnapshot(createSnapshot({
            fetchedAtMs: 2_000,
            observedAtMs: 2_000,
            planLabel: 'Enterprise',
        }), { sources: [sourceA, sourceB] })).toEqual({
            status: 'snapshot_advanced',
            recordId: initial.recordId,
            snapshotAdvanced: true,
            sourceLinked: false,
        });
        expect(store.resolveRecordId(initial.recordId)?.planLabel).toBe('Enterprise');
    });

    it('adopts provisional records into stable records with a redirect', async () => {
        const module = await loadStoreModule();
        expect(module).not.toBeNull();
        const store = module!.createProviderAccountUsageStore();
        const provisionalKey = createKey('provisional:native');
        const stableKey = createKey('sub_stable_2');
        const fromRecordId = buildProviderAccountUsageRecordId(provisionalKey);
        const toRecordId = buildProviderAccountUsageRecordId(stableKey);

        store.recordSnapshot(createSnapshot({
            recordKey: provisionalKey,
            recordId: fromRecordId,
            accountSubject: { kind: 'provisionalLocalSubject', id: provisionalKey.accountSubjectId },
        }));

        const adoption: ProviderAccountUsageAdoptionV1 = {
            providerId: 'claude',
            fromRecordId,
            toRecordId,
            stableRecordKey: stableKey,
            proof: { kind: 'provider_account_id_match' },
            observedAtMs: 2_000,
        };

        const prepared = store.prepareAdoption(adoption);
        expect(prepared).toEqual(expect.objectContaining({
            status: 'adopted',
            fromRecordId,
            toRecordId,
            snapshot: expect.objectContaining({
                recordId: toRecordId,
                recordKey: stableKey,
            }),
        }));
        expect(store.resolveRecordId(fromRecordId)?.recordId).toBe(fromRecordId);
        expect(store.resolveRecordId(toRecordId)).toBeNull();

        expect(prepared.commit()).toEqual({ status: 'adopted', fromRecordId, toRecordId });
        expect(store.prepareAdoption(adoption).commit()).toEqual({ status: 'already_adopted', fromRecordId, toRecordId });

        store.recordSnapshot(createSnapshot({
            recordKey: stableKey,
            recordId: toRecordId,
            accountSubject: { kind: 'providerSubject', id: stableKey.accountSubjectId },
        }));

        expect(store.resolveRecordId(fromRecordId)?.recordId).toBe(toRecordId);
        expect('resolveByAlias' in store).toBe(false);
    });

    it('rejects cross-provider and materially cross-scope adoption before mutation', async () => {
        const module = await loadStoreModule();
        expect(module).not.toBeNull();
        const store = module!.createProviderAccountUsageStore();
        const provisionalKey = createKey('provisional:native');
        const provisional = createSnapshot({
            recordKey: provisionalKey,
            accountSubject: { kind: 'provisionalLocalSubject', id: provisionalKey.accountSubjectId },
        });
        store.recordSnapshot(provisional);

        const crossProviderKey: ProviderAccountUsageRecordKeyV1 = {
            providerId: 'openai-codex',
            accountSubjectId: 'acct-stable',
            subjectKind: 'account',
            quotaScope: 'account',
        };
        expect(() => store.prepareAdoption({
            providerId: 'openai-codex',
            fromRecordId: provisional.recordId,
            toRecordId: buildProviderAccountUsageRecordId(crossProviderKey),
            stableRecordKey: crossProviderKey,
            proof: { kind: 'provider_account_id_match' },
            observedAtMs: 2_000,
        })).toThrow(/provider/i);

        const crossScopeKey = createKey('sub-stable-model') as ProviderAccountUsageRecordKeyV1;
        const materiallyCrossScopeKey: ProviderAccountUsageRecordKeyV1 = {
            ...crossScopeKey,
            quotaScope: 'model',
            quotaScopeId: 'gpt-5',
        };
        expect(() => store.prepareAdoption({
            providerId: 'claude',
            fromRecordId: provisional.recordId,
            toRecordId: buildProviderAccountUsageRecordId(materiallyCrossScopeKey),
            stableRecordKey: materiallyCrossScopeKey,
            proof: { kind: 'provider_account_id_match' },
            observedAtMs: 2_000,
        })).toThrow(/scope/i);

        expect(store.resolveRecordId(provisional.recordId)?.recordId).toBe(provisional.recordId);
    });

    it('moves explicit source links during provisional record adoption without deriving source authority from adoption data', async () => {
        const module = await loadStoreModule();
        expect(module).not.toBeNull();
        const store = module!.createProviderAccountUsageStore();
        const provisionalKey = createKey('provisional:connected');
        const stableKey = createKey('sub_stable_4');
        const fromRecordId = buildProviderAccountUsageRecordId(provisionalKey);
        const toRecordId = buildProviderAccountUsageRecordId(stableKey);

        store.recordSnapshot(createSnapshot({
            recordKey: provisionalKey,
            recordId: fromRecordId,
            accountSubject: { kind: 'provisionalLocalSubject', id: provisionalKey.accountSubjectId },
        }), {
            sources: [{
                serviceId: 'anthropic',
                profileId: 'work',
                bindingKind: 'group_member',
                groupId: 'team',
                groupGeneration: 7,
            }],
        });

        store.prepareAdoption({
            providerId: 'claude',
            fromRecordId,
            toRecordId,
            stableRecordKey: stableKey,
            proof: { kind: 'provider_account_id_match' },
            observedAtMs: 2_000,
        }).commit();

        expect(store.resolveBySource({
            serviceId: 'anthropic',
            profileId: 'work',
            bindingKind: 'group_member',
            groupId: 'team',
            groupGeneration: 7,
        })?.recordId).toBe(toRecordId);
        expect(store.resolveBySource({
            serviceId: 'anthropic',
            profileId: 'alias-only',
            bindingKind: 'profile',
        })).toBeNull();
    });

    it('keeps the latest provisional snapshot visible immediately when adoption arrives before the stable snapshot', async () => {
        const module = await loadStoreModule();
        expect(module).not.toBeNull();
        const store = module!.createProviderAccountUsageStore();
        const provisionalKey = createKey('provisional:native');
        const stableKey = createKey('sub_stable_3');
        const fromRecordId = buildProviderAccountUsageRecordId(provisionalKey);
        const toRecordId = buildProviderAccountUsageRecordId(stableKey);

        store.recordSnapshot(createSnapshot({
            recordKey: provisionalKey,
            recordId: fromRecordId,
            accountSubject: { kind: 'provisionalLocalSubject', id: provisionalKey.accountSubjectId },
            observedAtMs: 3_000,
            fetchedAtMs: 3_000,
        }));

        store.prepareAdoption({
            providerId: 'claude',
            fromRecordId,
            toRecordId,
            stableRecordKey: stableKey,
            proof: { kind: 'provider_account_id_match' },
            observedAtMs: 3_500,
        }).commit();

        const redirected = store.resolveRecordId(fromRecordId);
        expect(redirected?.recordId).toBe(toRecordId);
        expect(redirected?.recordKey).toEqual(stableKey);
        expect(redirected?.accountSubject).toEqual({
            kind: 'providerSubject',
            id: stableKey.accountSubjectId,
        });
        expect('resolveByAlias' in store).toBe(false);
    });

    it('replaces a retained future-dated usage observation with a current observation', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(10_000);
        const module = await loadStoreModule();
        const store = module!.createProviderAccountUsageStore();
        const future = createSnapshot({ fetchedAtMs: 100_000, observedAtMs: 100_000, planLabel: 'Poisoned' });
        const current = createSnapshot({ fetchedAtMs: 10_000, observedAtMs: 10_000, planLabel: 'Recovered' });

        store.recordSnapshot(future);
        expect(store.recordSnapshot(current).status).toBe('snapshot_advanced');
        expect(store.resolveRecordId(current.recordId)).toMatchObject({
            fetchedAtMs: 10_000,
            planLabel: 'Recovered',
        });
    });
});
