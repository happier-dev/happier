import type { ProviderUsageReadAccount } from './useProviderUsageReadAccount';
import * as React from 'react';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

import { useAuth } from '@/auth/context/AuthContext';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import {
    useServerFeaturesRuntimeSnapshot,
} from '@/sync/domains/features/featureDecisionRuntime';
import {
    normalizeConnectedServiceQuotaProfileRefs,
    type ConnectedServiceQuotaProfileRefInput,
    type LegacyConnectedServiceQuotaProfileRefInput,
    type NormalizedConnectedServiceQuotaProfileRef,
    type NormalizedLegacyConnectedServiceQuotaProfileRef,
} from '@/sync/domains/connectedServices/connectedServiceQuotaProfileRefs';
import {
    resolveBuiltInConnectedAccountQuotaTransport,
    type BuiltInConnectedAccountQuotaNegotiation,
} from '@/sync/domains/connectedServices/resolveBuiltInConnectedAccountQuotaTransport';
import {
    resolveConnectedAccountUiNegotiation,
} from '@/sync/domains/connectedServices/resolveConnectedAccountUiNegotiation';
import { useProfile } from '@/sync/store/hooks';
import { retainKeyedRows, retainShallow } from '@/sync/domains/state/structuralSharing';

import type {
    ConnectedServiceQuotaSnapshotV1} from '@happier-dev/protocol/connect/connected-service-schemas';
import type {
    ProviderAccountUsageRecordId} from '@happier-dev/protocol/connect/account-usage-primitives';
import type {
    QualifiedConnectedAccountProfileV4,
    QualifiedConnectedAccountQuotaSnapshotV4,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { readQualifiedConnectedAccountGroupQuotaRefusalsV4 } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import type { QualifiedConnectedAccountGroupV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { projectQuotaRefusals } from '@happier-dev/protocol/connect/connectedServiceComparableQuota';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { ConnectedServiceQuotaSnapshotV1Schema } from '@happier-dev/protocol/connect/connected-service-schemas';
import type { ConnectedServiceId } from '@happier-dev/protocol/connect/connected-service-bindings';
import { useCredentialScopedAccountModeResolver } from './useCredentialScopedAccountModeResolver';
import {
    buildQuotaSnapshotScopeKey,
    getQuotaSnapshotEntry,
    refreshQuotaSnapshot,
    retainQuotaSnapshotCached,
    retainQuotaSnapshotOnce,
    retainQuotaSnapshotPolling,
    subscribeQuotaSnapshotEntry,
    type QuotaSnapshotLoadContext,
} from './connectedServiceQuotaSnapshotStore';
import {
    buildQualifiedQuotaCredentialScope,
    buildQualifiedQuotaSnapshotScopeKey,
    getQualifiedQuotaSnapshotEntry,
    loadQualifiedQuotaSnapshotOnce,
    refreshQualifiedQuotaSnapshot,
    retainQualifiedQuotaSnapshotPolling,
    subscribeQualifiedQuotaSnapshotEntry,
    type QualifiedQuotaSnapshotStoreContext,
} from '@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore';
import {
    useConnectedServiceLegacyOperationAdmission,
} from './useConnectedServiceLegacyOperationAdmission';

type LegacyQuotaRegistration = Readonly<{
    kind: 'legacy';
    key: string;
    profileKey: string;
    loadContext: QuotaSnapshotLoadContext;
}>;

type QualifiedQuotaRegistration = Readonly<{
    kind: 'v4';
    key: string;
    profileKey: string;
    /** Present only when a released scalar caller is projected through V4. */
    legacyProfile?: Readonly<{
        serviceId: ConnectedServiceId;
        profileId: string;
    }>;
    loadContext: QualifiedQuotaSnapshotStoreContext;
}>;

type QuotaRegistration =
    | LegacyQuotaRegistration
    | QualifiedQuotaRegistration;

export type ConnectedServiceQuotaSnapshotForUi =
    | ConnectedServiceQuotaSnapshotV1
    | QualifiedConnectedAccountQuotaSnapshotV4;

export type ConnectedServiceQuotaSnapshotsResult = Readonly<{
    /**
     * The normalized refs this hook observes, in the canonical order.
     *
     * Callers that need the same keyed refs (badge and summary projections)
     * read them from here instead of normalizing the same input a second time.
     */
    profiles: ReadonlyArray<NormalizedConnectedServiceQuotaProfileRef>;
    snapshotsByKey: Readonly<Record<string, ConnectedServiceQuotaSnapshotForUi | null>>;
    /** Canonical PAU record ids from opened V4 responses; absent for legacy quota transport. */
    usageRecordIdsByKey: Readonly<Record<string, ProviderAccountUsageRecordId | null>>;
    loadingByKey: Readonly<Record<string, boolean>>;
    /** A read of this account completed (with or without a snapshot). */
    readByKey: Readonly<Record<string, boolean>>;
    refreshingByKey: Readonly<Record<string, boolean>>;
    errorsByKey: Readonly<Record<string, string | null>>;
    backoffRetryAtByKey: Readonly<Partial<Record<string, number>>>;
    refreshableKeys: readonly string[];
    /** Refresh only the selected accounts, or all admitted accounts when keys are omitted. */
    refresh(keys?: readonly string[]): Promise<void>;
}>;

type LegacyConnectedServiceQuotaSnapshotsResult = Omit<ConnectedServiceQuotaSnapshotsResult, 'profiles' | 'snapshotsByKey'> & Readonly<{
    profiles: ReadonlyArray<NormalizedLegacyConnectedServiceQuotaProfileRef>;
    snapshotsByKey: Readonly<Record<string, ConnectedServiceQuotaSnapshotV1 | null>>;
}>;

/**
 * `poll`: retain change-driven currentness while mounted, with foreground/reconnect and failed-read
 * catch-up. Negotiated predecessor transport also retains its acquisition cadence.
 * `once`: read once per launch if nothing was read yet, without retaining acquisition.
 * `cache_only`: never read; show what this launch already has.
 */
export type ConnectedServiceQuotaSnapshotsFetchPolicy = 'poll' | 'once' | 'cache_only';

const QUALIFIED_PROFILE_KEYS = ['connectedAccountsV4'] as const;
const GROUP_PROFILE_KEYS = ['connectedAccountGroupsV4'] as const;
const NO_PROFILE_KEYS = [] as const;
const NO_GROUPS: readonly QualifiedConnectedAccountGroupV4[] = Object.freeze([]);
const NO_QUALIFIED_ACCOUNTS: readonly QualifiedConnectedAccountProfileV4[] = Object.freeze([]);

function buildProfilesSignature(
    profiles: ReadonlyArray<NormalizedConnectedServiceQuotaProfileRef>,
): string {
    return profiles
        .map((profile) => profile.kind === 'legacy'
            ? `${profile.kind}\u0000${profile.key}\u0000${profile.serviceId}\u0000${profile.profileId}`
            : `${profile.kind}\u0000${profile.key}\u0000${profile.ref.service.pluginId}\u0000${profile.ref.service.localId}\u0000${profile.ref.accountId}`)
        .join('\u0001');
}

const legacyQuotaProjectionCache = new WeakMap<
    QualifiedConnectedAccountQuotaSnapshotV4,
    Map<string, ConnectedServiceQuotaSnapshotV1>
>();

function projectQualifiedQuotaForLegacyUi(params: Readonly<{
    snapshot: QualifiedConnectedAccountQuotaSnapshotV4;
    serviceId: ConnectedServiceId;
    profileId: string;
}>): ConnectedServiceQuotaSnapshotV1 {
    const cacheKey = `${params.serviceId}\u0000${params.profileId}`;
    let byProfile = legacyQuotaProjectionCache.get(params.snapshot);
    const cached = byProfile?.get(cacheKey);
    if (cached) return cached;
    const { ref: _qualifiedRef, ...quota } = params.snapshot;
    const projected = ConnectedServiceQuotaSnapshotV1Schema.parse({
        ...quota,
        serviceId: params.serviceId,
        profileId: params.profileId,
    });
    if (!byProfile) {
        byProfile = new Map();
        legacyQuotaProjectionCache.set(params.snapshot, byProfile);
    }
    byProfile.set(cacheKey, projected);
    return projected;
}

const refusedQuotaProjectionCache = new WeakMap<
    QualifiedConnectedAccountQuotaSnapshotV4,
    Readonly<{ refusalKey: string; projected: QualifiedConnectedAccountQuotaSnapshotV4 }>
>();

/** An account that one of its pools saw refused has nothing left until its reset, whatever its last reading says. */
function projectRefusedQuota(
    snapshot: QualifiedConnectedAccountQuotaSnapshotV4,
    groups: readonly QualifiedConnectedAccountGroupV4[],
): QualifiedConnectedAccountQuotaSnapshotV4 {
    const serviceKey = buildQualifiedPluginContributionKey(snapshot.ref.service);
    const nowMs = Date.now();
    const refusals = groups
        .filter(group => buildQualifiedPluginContributionKey(group.ref.service) === serviceKey)
        .flatMap(group => readQualifiedConnectedAccountGroupQuotaRefusalsV4(group.members))
        .filter(refusal => refusal.accountId === snapshot.ref.accountId && refusal.untilMs > nowMs);
    if (refusals.length === 0) return snapshot;
    const refusalKey = JSON.stringify(refusals);
    const cached = refusedQuotaProjectionCache.get(snapshot);
    if (cached?.refusalKey === refusalKey) return cached.projected;
    const projected = projectQuotaRefusals(snapshot, refusals, nowMs);
    refusedQuotaProjectionCache.set(snapshot, { refusalKey, projected });
    return projected;
}

type QuotaSnapshotOptions = Readonly<{
    account?: ProviderUsageReadAccount | null;
    fetchPolicy?: ConnectedServiceQuotaSnapshotsFetchPolicy;
    /** Undefined polls all accounts and null polls none. Cached observations remain available. */
    pollAccountKey?: string | null;
}>;

export function useConnectedServiceQuotaSnapshots(
    profiles: ReadonlyArray<LegacyConnectedServiceQuotaProfileRefInput>,
    options?: QuotaSnapshotOptions,
): LegacyConnectedServiceQuotaSnapshotsResult;
export function useConnectedServiceQuotaSnapshots(
    profiles: ReadonlyArray<ConnectedServiceQuotaProfileRefInput>,
    options?: QuotaSnapshotOptions,
): ConnectedServiceQuotaSnapshotsResult;
export function useConnectedServiceQuotaSnapshots(
    profiles: ReadonlyArray<ConnectedServiceQuotaProfileRefInput>,
    options: QuotaSnapshotOptions = {},
): ConnectedServiceQuotaSnapshotsResult {
    // Presentation starts and stops loading by subscription: a retained host hidden and shown again
    // renders only when an entry changed while it was hidden.
    const presentation = useLayoutPresentationSignal();
    const auth = useAuth();
    const { account } = options;
    const usesFocusedAccount = account === undefined;
    const accountRead = account?.read;
    const credentials = usesFocusedAccount ? auth.credentials : accountRead?.credentials;
    const focusedQuotasEnabled = useFeatureEnabled(usesFocusedAccount ? 'connectedServices.quotas' : null);
    const quotasEnabled = account?.quotasEnabled ?? (usesFocusedAccount && focusedQuotasEnabled);
    const activeServer = useActiveServerSnapshot();
    const focusedFeatures = useServerFeaturesRuntimeSnapshot({ enabled: usesFocusedAccount && quotasEnabled });
    const serverFeatures = account?.serverFeatures ?? focusedFeatures;
    const credentialScope =
        quotasEnabled && credentials
            ? account?.scopeKey ?? (activeServer.serverId ? buildQualifiedQuotaCredentialScope(credentials, activeServer) : '')
            : '';
    const fetchPolicy = options.fetchPolicy ?? 'poll';
    const pollAccountKey = options.pollAccountKey;
    const resolveAccountMode = useCredentialScopedAccountModeResolver({ credentials, credentialScope, request: accountRead?.request });
    const assertLegacyOperationAllowed =
        useConnectedServiceLegacyOperationAdmission();

    const normalizedInput = React.useMemo(
        () => normalizeConnectedServiceQuotaProfileRefs(profiles),
        [profiles],
    );
    const profilesSignature = React.useMemo(
        () => buildProfilesSignature(normalizedInput),
        [normalizedInput],
    );
    // Re-held by signature so a fresh input array carrying the same refs keeps
    // one identity, and every downstream memo/subscription stays stable.
    const normalizedProfiles = React.useMemo(() => normalizedInput, [profilesSignature]);
    const negotiation: BuiltInConnectedAccountQuotaNegotiation =
        resolveConnectedAccountUiNegotiation(serverFeatures);
    // Exact V4 refs and predecessor-server reads do not need the V4 profile inventory.
    const needsQualifiedProfiles = credentialScope !== '' && negotiation === 'advertised-v4'
        && normalizedProfiles.some(profile => profile.kind === 'legacy');
    const usesFocusedInventory = usesFocusedAccount && needsQualifiedProfiles;
    const readsFocusedGroups = usesFocusedAccount && credentialScope !== '';
    const focusedAccounts = useProfile(profile => usesFocusedInventory ? profile.connectedAccountsV4 : NO_QUALIFIED_ACCOUNTS,
        usesFocusedInventory ? QUALIFIED_PROFILE_KEYS : NO_PROFILE_KEYS);
    const qualifiedAccounts = needsQualifiedProfiles ? account?.profile.connectedAccountsV4 ?? focusedAccounts : NO_QUALIFIED_ACCOUNTS;
    const focusedGroups = useProfile(profile => readsFocusedGroups ? profile.connectedAccountGroupsV4 : NO_GROUPS,
        readsFocusedGroups ? GROUP_PROFILE_KEYS : NO_PROFILE_KEYS);
    const groups = account?.profile.connectedAccountGroupsV4 ?? focusedGroups;
    const publishedLoadContexts = React.useRef<ReadonlyArray<QuotaRegistration>>([]);
    const loadContexts = React.useMemo(() => {
        if (!credentials || !credentialScope) {
            publishedLoadContexts.current = retainKeyedRows(publishedLoadContexts.current, [], row => row.profileKey);
            return publishedLoadContexts.current;
        }
        const incoming = normalizedProfiles.flatMap<QuotaRegistration>(
            (quotaProfile) => {
            const serverBasis = {
                serverId: activeServer.serverId,
                generation: activeServer.generation,
            };
            if (quotaProfile.kind === 'qualified') {
                // A direct V4 ref has no scalar compatibility representation.
                // Never infer one or fall back when the server cannot prove V4.
                if (negotiation !== 'advertised-v4') return [];
                const loadContext: QualifiedQuotaSnapshotStoreContext = {
                    credentials,
                    credentialScope,
                    serverBasis,
                    accountRead,
                    ref: quotaProfile.ref,
                };
                return [{
                    kind: 'v4' as const,
                    key: buildQualifiedQuotaSnapshotScopeKey(loadContext),
                    profileKey: quotaProfile.key,
                    loadContext,
                }];
            }
            const transport =
                resolveBuiltInConnectedAccountQuotaTransport({
                    negotiation,
                    profile: quotaProfile,
                    qualifiedAccounts,
            });
            if (!transport) return [];
            if (transport.kind === 'v4') {
                const loadContext: QualifiedQuotaSnapshotStoreContext = {
                    credentials,
                    credentialScope,
                    serverBasis,
                    accountRead,
                    ref: transport.ref,
                };
                return [{
                    kind: 'v4' as const,
                    key:
                        buildQualifiedQuotaSnapshotScopeKey(loadContext),
                    profileKey: quotaProfile.key,
                    legacyProfile: transport.legacyProfile,
                    loadContext,
                }];
            }
            return [{
                kind: 'legacy' as const,
                key: buildQuotaSnapshotScopeKey(
                    credentialScope,
                    quotaProfile.serviceId,
                    quotaProfile.profileId,
                ),
                profileKey: quotaProfile.key,
                loadContext: {
                    transport: 'legacy' as const,
                    credentials,
                    credentialScope,
                    serverBasis,
                    accountRead,
                    serviceId: quotaProfile.serviceId,
                    profileId: quotaProfile.profileId,
                    resolveAccountMode,
                },
            }];
            },
        );
        // Account activity may change without changing any admitted quota transport.
        // Publish the same registrations so existing observations keep their lifetime.
        publishedLoadContexts.current = retainKeyedRows(publishedLoadContexts.current, incoming, row => row.profileKey);
        return publishedLoadContexts.current;
    }, [
        accountRead,
        activeServer.generation,
        activeServer.serverId,
        credentialScope,
        credentials,
        negotiation,
        normalizedProfiles,
        qualifiedAccounts,
        resolveAccountMode,
    ]);
    const [version, bumpVersion] = React.useReducer((value: number) => value + 1, 0);

    React.useEffect(() => {
        if (loadContexts.length === 0) return;
        // A hidden host only notes that an entry changed, and presents it when shown again.
        let changedWhileHidden = false;
        const onEntryChange = () => {
            if (presentation.get()) bumpVersion();
            else changedWhileHidden = true;
        };
        const unsubs = loadContexts.map((registration) =>
            registration.kind === 'v4'
                ? subscribeQualifiedQuotaSnapshotEntry(registration.key, onEntryChange)
                : subscribeQuotaSnapshotEntry(registration.key, onEntryChange));
        const unfollow = followSignal(presentation, (presented) => {
            if (!presented || !changedWhileHidden) return;
            changedWhileHidden = false;
            bumpVersion();
        });
        return () => {
            unfollow();
            for (const unsub of unsubs) unsub();
        };
    }, [loadContexts, presentation]);

    React.useEffect(() => {
        if (fetchPolicy !== 'cache_only') return;
        return followSignal(presentation, (presented) => {
            if (!presented) return;
            const releases = loadContexts.flatMap((registration) =>
                registration.kind === 'v4' ? [] : [retainQuotaSnapshotCached(registration.loadContext)]);
            return () => {
                for (const release of releases) release();
            };
        });
    }, [fetchPolicy, loadContexts, presentation]);

    React.useEffect(() => {
        if (fetchPolicy !== 'once') return;
        return followSignal(presentation, (presented) => {
            if (!presented) return;
            const releases = loadContexts.map((registration) =>
                registration.kind === 'v4'
                    ? loadQualifiedQuotaSnapshotOnce(registration.key, registration.loadContext)
                    : retainQuotaSnapshotOnce(registration.key, registration.loadContext));
            return () => {
                for (const release of releases) release();
            };
        });
    }, [fetchPolicy, loadContexts, presentation]);

    React.useEffect(() => {
        if (fetchPolicy !== 'poll') return;
        return followSignal(presentation, (presented) => {
            if (!presented) return;
            const registrations = pollAccountKey === undefined ? loadContexts
                : loadContexts.filter(registration => registration.profileKey === pollAccountKey);
            const releases = registrations.map((registration) =>
                registration.kind === 'v4'
                    ? retainQualifiedQuotaSnapshotPolling(registration.key, registration.loadContext)
                    : retainQuotaSnapshotPolling(registration.key, registration.loadContext));
            return () => {
                for (const release of releases) release();
            };
        });
    }, [fetchPolicy, loadContexts, pollAccountKey, presentation]);

    const refresh = React.useCallback(async (keys?: readonly string[]) => {
        const selected = keys ? new Set(keys) : null;
        await Promise.all(loadContexts.filter((registration) => !selected || selected.has(registration.profileKey)).map((registration) => {
            if (registration.kind === 'v4') {
                if (getQualifiedQuotaSnapshotEntry(registration.key).supported === false) return;
                return refreshQualifiedQuotaSnapshot(registration.key, registration.loadContext);
            }
            return refreshQuotaSnapshot(registration.key, {
                ...registration.loadContext,
                assertOperationAllowed: (operation, signal) => assertLegacyOperationAllowed(
                    registration.loadContext.serviceId, operation, signal,
                ),
            });
        }));
    }, [assertLegacyOperationAllowed, loadContexts]);

    const published = React.useRef<ConnectedServiceQuotaSnapshotsResult | undefined>(undefined);
    return React.useMemo(() => {
        const snapshotsByKey: Record<string, ConnectedServiceQuotaSnapshotForUi | null> = {};
        const usageRecordIdsByKey: Record<string, ProviderAccountUsageRecordId | null> = {};
        const loadingByKey: Record<string, boolean> = {};
        const readByKey: Record<string, boolean> = {};
        const refreshingByKey: Record<string, boolean> = {};
        const errorsByKey: Record<string, string | null> = {};
        const backoffRetryAtByKey: Partial<Record<string, number>> = {};
        const refreshableKeys: string[] = [];
        void version;
        for (const registration of loadContexts) {
            if (registration.kind === 'v4') {
                const entry =
                    getQualifiedQuotaSnapshotEntry(registration.key);
                const snapshot = entry.snapshot && projectRefusedQuota(entry.snapshot, groups);
                snapshotsByKey[registration.profileKey] = snapshot
                    ? registration.legacyProfile
                        ? projectQualifiedQuotaForLegacyUi({
                            snapshot,
                            serviceId: registration.legacyProfile.serviceId,
                            profileId: registration.legacyProfile.profileId,
                        })
                        : snapshot
                    : null;
                loadingByKey[registration.profileKey] = entry.loading;
                usageRecordIdsByKey[registration.profileKey] = entry.usageRecordId;
                readByKey[registration.profileKey] = entry.read;
                refreshingByKey[registration.profileKey] = entry.refreshing;
                errorsByKey[registration.profileKey] = entry.error;
                if (entry.backoffRetryAtMs !== null) backoffRetryAtByKey[registration.profileKey] = entry.backoffRetryAtMs;
                if (entry.supported !== false) refreshableKeys.push(registration.profileKey);
                continue;
            }
            const entry = getQuotaSnapshotEntry(registration.key);
            snapshotsByKey[registration.profileKey] = entry.snapshot;
            usageRecordIdsByKey[registration.profileKey] = null;
            loadingByKey[registration.profileKey] = entry.loading;
            readByKey[registration.profileKey] = entry.read;
            refreshingByKey[registration.profileKey] = entry.refreshing;
            errorsByKey[registration.profileKey] = entry.error;
            refreshableKeys.push(registration.profileKey);
        }

        // Stores already publish stable entries by account. Preserve the unchanged facts when
        // combining those entries, so a snapshot update doesn't also publish new status maps.
        const previous = published.current;
        const next = {
            profiles: normalizedProfiles,
            snapshotsByKey: retainShallow(previous?.snapshotsByKey, snapshotsByKey),
            usageRecordIdsByKey: retainShallow(previous?.usageRecordIdsByKey, usageRecordIdsByKey),
            loadingByKey: retainShallow(previous?.loadingByKey, loadingByKey),
            readByKey: retainShallow(previous?.readByKey, readByKey),
            refreshingByKey: retainShallow(previous?.refreshingByKey, refreshingByKey),
            errorsByKey: retainShallow(previous?.errorsByKey, errorsByKey),
            backoffRetryAtByKey: retainShallow(previous?.backoffRetryAtByKey, backoffRetryAtByKey),
            refreshableKeys: retainShallow(previous?.refreshableKeys, refreshableKeys),
            refresh,
        } satisfies ConnectedServiceQuotaSnapshotsResult;
        published.current = retainShallow(previous, next);
        return published.current;
    }, [groups, loadContexts, normalizedProfiles, refresh, version]);
}
