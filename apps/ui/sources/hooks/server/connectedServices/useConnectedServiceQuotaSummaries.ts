import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import {
    useProjectedPluginLocalizedTextResolver,
    useProjectedConnectedServicesRegistry,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { t } from '@/text';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useProfile } from '@/sync/store/hooks';
import { useStorage } from '@/sync/domains/state/storage';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useSettingsValues } from '@/sync/store/settingsReadHooks';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from './useConnectedMetadataCatalog';
import {
    connectedServiceProfileKey,
    resolveQualifiedConnectedAccountLabel,
} from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import {
    getLegacyConnectedServiceRegistryEntry,
    type ConnectedServiceRegistryEntry,
} from '@/sync/domains/connectedServices/connectedServiceRegistry';
import {
    resolveConnectedAccountUiNegotiation,
} from '@/sync/domains/connectedServices/resolveConnectedAccountUiNegotiation';
import {
    useServerFeaturesRuntimeSnapshot,
} from '@/sync/domains/features/featureDecisionRuntime';
import {
    buildSummaryMeters,
    readConnectedServiceQuotaExhaustion,
    type ConnectedServiceQuotaSummaryMeter,
} from '@/sync/domains/connectedServices/connectedServiceQuotaBadges';
import { selectQuotaMetersForModel } from '@/sync/domains/connectedServices/projectConnectedServiceQuotaSnapshotForLimitSelection';
import { shouldHideQuotaForCredentialStatus } from '@/sync/domains/connectedServices/shouldHideQuotaForCredentialStatus';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ConnectedServiceId } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ConnectedServiceQuotaRecoveryCreditsV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import type { ProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import type { ProviderAccountUsagePaceReading } from '@happier-dev/protocol/connect/deriveProviderAccountUsagePace';
import { readUsagePaceReading } from '@/sync/domains/connectedServices/accountUsage/projectUsageMeterPace';
import { resolveConnectedAccountAccessMode } from '@/components/settings/connectedServices/model/resolveConnectedAccountAccessMode';

import {
    useConnectedServiceQuotaSnapshots,
    type ConnectedServiceQuotaSnapshotsFetchPolicy,
} from './useConnectedServiceQuotaSnapshots';
import {
    normalizeConnectedServiceQuotaProfileRefs,
    resolveConnectedServiceQuotaProfilePreference,
    type ConnectedServiceQuotaProfileRefInput,
} from '@/sync/domains/connectedServices/connectedServiceQuotaProfileRefs';
import {
    resolveConnectedServiceRegistryEntryDisplayName,
    resolveQualifiedConnectedServiceRegistryDisplayName,
    resolveQualifiedConnectedServiceRegistryEntry,
} from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import {
    type PluginLocalizedTextResolver,
} from '@/sync/domains/plugins/ui/i18n';

import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import type { ProviderAccountSubscriptionV1 } from '@happier-dev/protocol/connect/accountSubscription';

export { buildSummaryMeters, type ConnectedServiceQuotaSummaryMeter } from '@/sync/domains/connectedServices/connectedServiceQuotaBadges';

export type ConnectedServiceQuotaSummary = Readonly<{
    key: string;
    /** Exact V4 owner identity; legacy scalar ids never escape this boundary. */
    service: PluginContributionIdentityV1;
    /** Present only for a released built-in V2/V3 compatibility projection. */
    legacyServiceId: ConnectedServiceId | null;
    /** Descriptor-derived display label, or the bounded generic fallback. */
    serviceLabel: string;
    profileId: string;
    profileLabel: string | null;
    planLabel: string | null;
    primaryMeter: ConnectedServiceQuotaSummaryMeter | null;
    meters: ReadonlyArray<ConnectedServiceQuotaSummaryMeter>;
    /** The admitted observation already read for these windows. Kept only in memory. */
    paceReading?: ProviderAccountUsagePaceReading;
    /** The summary can prove exhaustion from the full observed set, including unshown credits. */
    quotaExhausted?: boolean;
    /** When the server read this snapshot (epoch ms), for an honest "as of". */
    fetchedAt: number;
    /** How long the producer says this read stays fresh; absent when it gives no window. */
    staleAfterMs?: number;
    /** The account's usage resets (Codex), as this read reported them; null when it has none. */
    recoveryCredits: ConnectedServiceQuotaRecoveryCreditsV1 | null;
    /** The subscription carried by the qualified quota observation. */
    subscription?: ProviderAccountSubscriptionV1;
} & ConnectedServiceQuotaAccountIdentity>;

/**
 * Who a connected account is, for people, and which provider it belongs to. The fields are carried as
 * they are: every surface renders them through the one identity presenter
 * (`useConnectedAccountIdentityPrivacy().present`), which applies "Hide account emails and IDs".
 */
export type ConnectedServiceQuotaAccountIdentity = Readonly<{
    /** Groups one provider's accounts (the service's `pluginId/localId`). */
    serviceGroupKey: string;
    /** The nickname someone chose in Happier, when present. */
    profileLabel?: string | null;
    /** The nickname if present, otherwise the name supplied by the provider. */
    accountLabel: string | null;
    /** The provider's email for the account, when it reports one. */
    accountEmail: string | null;
    accountId: string;
}>;

/** A connected account with no usage to show: its read is still running, or it answered without any. */
export type ConnectedServiceAccountWithoutUsage = Readonly<{
    key: string;
    serviceLabel: string;
    legacyServiceId: ConnectedServiceId | null;
    state: 'loading' | 'unavailable' | 'no_usage_observed';
} & ConnectedServiceQuotaAccountIdentity>;

export type ConnectedServiceQuotaAccountPresentation = ConnectedServiceQuotaAccountIdentity & Pick<ConnectedServiceQuotaSummary,
    'key' | 'service' | 'legacyServiceId' | 'serviceLabel' | 'profileId' | 'profileLabel'>;

/** A connected account that needs a new sign-in: no usage is read for it until it signs in again. */
export type ConnectedServiceAccountNeedingSignIn = Readonly<{
    key: string;
    ref: Readonly<{ service: PluginContributionIdentityV1; accountId: string }>;
    /** The method the Home still knows for the account: null when its sign-in no longer exists. */
    authenticationModeId?: string | null;
    serviceLabel: string;
    legacyServiceId: ConnectedServiceId | null;
} & ConnectedServiceQuotaAccountIdentity>;

function resolveQualifiedSummaryService(params: Readonly<{
    ref: Readonly<{ service: PluginContributionIdentityV1; accountId: string }>;
    labelsByKey: Readonly<Record<string, string | undefined>>;
    registryEntries: readonly ConnectedServiceRegistryEntry[];
    localizePluginText: PluginLocalizedTextResolver;
}>): Readonly<{
    service: PluginContributionIdentityV1;
    legacyServiceId: ConnectedServiceId | null;
    serviceLabel: string;
    profileId: string;
    profileLabel: string | null;
}> {
    const entry = resolveQualifiedConnectedServiceRegistryEntry({ entries: params.registryEntries }, params.ref.service);
    const legacyServiceId = entry?.legacyServiceId ?? null;
    return {
        service: params.ref.service,
        legacyServiceId,
        serviceLabel: resolveQualifiedConnectedServiceRegistryDisplayName(
            { entries: params.registryEntries }, params.ref.service, t, params.localizePluginText),
        profileId: params.ref.accountId,
        profileLabel: resolveQualifiedConnectedAccountLabel({
            labelsByKey: params.labelsByKey,
            service: params.ref.service,
            accountId: params.ref.accountId,
        }),
    };
}

function resolveLegacySummaryService(params: Readonly<{
    serviceId: ConnectedServiceId;
    profileId: string;
    labelsByKey: Readonly<Record<string, string | undefined>>;
    localizePluginText: PluginLocalizedTextResolver;
}>): Readonly<{
    service: PluginContributionIdentityV1;
    legacyServiceId: ConnectedServiceId;
    serviceLabel: string;
    profileId: string;
    profileLabel: string | null;
}> | null {
    const entry = getLegacyConnectedServiceRegistryEntry(params.serviceId);
    if (!entry.service || !entry.legacyServiceId) return null;
    return {
        service: entry.service,
        legacyServiceId: entry.legacyServiceId,
        serviceLabel: resolveConnectedServiceRegistryEntryDisplayName(entry, t, params.localizePluginText),
        profileId: params.profileId,
        profileLabel: resolveQualifiedConnectedAccountLabel({
            labelsByKey: params.labelsByKey,
            service: entry.service,
            accountId: params.profileId,
        }),
    };
}

function resolveAccountIdentity(input: Readonly<{
    serviceGroupKey: string;
    profileLabel: string | null;
    displayName?: string | null;
    email?: string | null;
    accountId: string;
}>): ConnectedServiceQuotaAccountIdentity {
    return {
        serviceGroupKey: input.serviceGroupKey,
        ...(input.profileLabel ? { profileLabel: input.profileLabel } : {}),
        accountLabel: input.profileLabel ?? (input.displayName?.trim() || null),
        accountEmail: input.email?.trim() || null,
        accountId: input.accountId,
    };
}

const EMPTY_CONNECTED_ACCOUNTS: never[] = [];
const CONNECTED_ACCOUNTS_SCOPE = { profileScope: true, profile: ['id', 'connectedAccountsV4', 'connectedServicesV2'] } as const;

function useConnectedServiceQuotaAccountModel(includePoolLabels = false, scope?: ServerAccountScope | null) {
    const quotasEnabled = useFeatureEnabled('connectedServices.quotas');
    const profile = useStorage(useShallow(state => {
        const available = scope === undefined || (scope !== null && areServerAccountScopesEqual(state.profileScope, scope));
        return {
            inventoryReady: available && state.profile.id === state.profileScope?.accountId,
            connectedAccountsV4: available ? state.profile.connectedAccountsV4 : EMPTY_CONNECTED_ACCOUNTS,
            connectedServicesV2: available ? state.profile.connectedServicesV2 : EMPTY_CONNECTED_ACCOUNTS,
        };
    }), CONNECTED_ACCOUNTS_SCOPE);
    const connectedServicesRegistrySnapshot = useProjectedConnectedServicesRegistry();
    const localizePluginText = useProjectedPluginLocalizedTextResolver();
    const serverFeatures = useServerFeaturesRuntimeSnapshot({
        enabled: quotasEnabled,
    });
    const accountTransport = resolveConnectedAccountUiNegotiation(serverFeatures);

    const quotaProfileInputs = React.useMemo<ConnectedServiceQuotaProfileRefInput[]>(() => {
        if (!quotasEnabled) {
            return [];
        }

        if (accountTransport === 'advertised-v4') {
            return profile.connectedAccountsV4.flatMap((account) => (
                // Usage DISPLAY fails OPEN: skip an account ONLY for an explicit,
                // recognized needs_reauth. Absent/unknown status still shows usage.
                shouldHideQuotaForCredentialStatus(account.status)
                    ? []
                    : [{ ref: account.ref }]
            ));
        }

        // A failed/in-flight V4 capability probe has no safe scalar transport.
        // Only a proven legacy peer may enter through the generated adapter.
        if (accountTransport !== 'legacy') return [];

        const next: ConnectedServiceQuotaProfileRefInput[] = [];
        for (const service of profile.connectedServicesV2) {
            const compatibility = getLegacyConnectedServiceRegistryEntry(service.serviceId);
            if (!compatibility.service || !compatibility.legacyServiceId) continue;
            for (const entry of service.profiles ?? []) {
                // Usage DISPLAY fails OPEN: skip a profile ONLY for an explicit,
                // recognized needs_reauth. Absent/unknown/'' status still shows
                // usage (single predicate shared with every quota gate).
                if (shouldHideQuotaForCredentialStatus(entry.status)) {
                    continue;
                }
                next.push({
                    serviceId: compatibility.legacyServiceId,
                    profileId: entry.profileId,
                });
            }
        }
        return next;
    }, [
        accountTransport,
        profile.connectedAccountsV4,
        profile.connectedServicesV2,
        quotasEnabled,
    ]);

    // Identity is already Account data; feature/transport discovery only admits
    // quota reads. It cannot make a known account nameless before the first read.
    const identityProfiles = React.useMemo(() => normalizeConnectedServiceQuotaProfileRefs([
        ...profile.connectedAccountsV4.map(account => ({ ref: account.ref })),
        ...quotaProfileInputs.filter(entry => !('ref' in entry)),
    ]), [profile.connectedAccountsV4, quotaProfileInputs]);
    const labelsByKey = useConnectedMetadataCatalog(scope, selectConnectedMetadataLabels, {
        enabled: identityProfiles.length > 0 || includePoolLabels,
    });

    const accountRows = React.useMemo(() => {
        const accountsV4ByKey = new Map<string, (typeof profile.connectedAccountsV4)[number]>();
        for (const account of profile.connectedAccountsV4) {
            const key = `${account.ref.service.pluginId}\u0000${account.ref.service.localId}\u0000${account.ref.accountId}`;
            if (!accountsV4ByKey.has(key)) accountsV4ByKey.set(key, account);
        }
        const legacyProfilesByKey = new Map<string, NonNullable<(typeof profile.connectedServicesV2)[number]['profiles']>[number]>();
        for (const service of profile.connectedServicesV2) {
            for (const candidate of service.profiles ?? []) {
                const key = `${service.serviceId}\u0000${candidate.profileId}`;
                if (!legacyProfilesByKey.has(key)) legacyProfilesByKey.set(key, candidate);
            }
        }
        return identityProfiles.flatMap((entry) => {
            const summaryService = entry.kind === 'qualified'
                ? resolveQualifiedSummaryService({
                    ref: entry.ref,
                    labelsByKey,
                    registryEntries: connectedServicesRegistrySnapshot.entries,
                    localizePluginText,
                })
                : resolveLegacySummaryService({
                    serviceId: entry.serviceId,
                    profileId: entry.profileId,
                    labelsByKey,
                    localizePluginText,
                });
            if (!summaryService) return [];
            const presentation = entry.kind === 'qualified'
                ? accountsV4ByKey.get(`${entry.ref.service.pluginId}\u0000${entry.ref.service.localId}\u0000${entry.ref.accountId}`)
                : undefined;
            const isApiKey = resolveConnectedAccountAccessMode(presentation)?.kind === 'apiKey';
            const legacyProfile = entry.kind === 'qualified'
                ? undefined
                : legacyProfilesByKey.get(`${entry.serviceId}\u0000${entry.profileId}`);
            const identity = resolveAccountIdentity({
                serviceGroupKey: `${summaryService.service.pluginId}/${summaryService.service.localId}`,
                profileLabel: summaryService.profileLabel,
                displayName: presentation?.displayName ?? null,
                email: presentation?.providerIdentity?.email ?? legacyProfile?.providerEmail ?? null,
                accountId: summaryService.profileId,
            });
            return [{ entry, summaryService, identity, isApiKey }];
        });

    }, [identityProfiles, labelsByKey, connectedServicesRegistrySnapshot.entries, localizePluginText,
        profile.connectedAccountsV4, profile.connectedServicesV2]);
    // Names are numbered over this list, so it follows the Account's own order, not the quota readers' key order.
    const accountIdentities = React.useMemo(() => {
        const position = new Map(profile.connectedAccountsV4.map((account, index) => [connectedServiceProfileKey({
            serviceId: buildQualifiedPluginContributionKey(account.ref.service), profileId: account.ref.accountId,
        }), index]));
        const positionOf = (key: string) => position.get(key) ?? position.size;
        return accountRows.map(({ entry, summaryService, identity }) => ({ key: entry.key, ...summaryService, ...identity }))
            .sort((left, right) => positionOf(left.key) - positionOf(right.key));
    }, [accountRows, profile.connectedAccountsV4]);
    return { profile, quotasEnabled, accountTransport, quotaProfileInputs, accountRows, accountIdentities,
        labelsByKey, connectedServicesRegistrySnapshot, localizePluginText };
}

/** Account labels subscribe to identity inputs only, independently of quota-cache publications. */
export function useConnectedServiceAccountIdentityPresentation(includePoolLabels: boolean, scope?: ServerAccountScope | null) {
    const { accountIdentities, labelsByKey, connectedServicesRegistrySnapshot, localizePluginText } =
        useConnectedServiceQuotaAccountModel(includePoolLabels, scope);
    return { accountIdentities, labelsByKey, connectedServicesRegistrySnapshot, localizePluginText };
}

export function useConnectedServiceQuotaSummaries(options?: Readonly<{
    /** `cache_only`: summarise what this launch already read; never start a read (a hub). */
    fetchPolicy?: ConnectedServiceQuotaSnapshotsFetchPolicy;
    pollAccountKey?: string | null;
    /** When supplied, observe quota only for these exact Accounts. Identity labels remain available. */
    accountRefs?: readonly QualifiedConnectedAccountRef[];
    /** For one start: only the limits that count for its model (`null`: not known), the tightest first. */
    modelId?: string | null;
}>): Readonly<{
    summaries: ReadonlyArray<ConnectedServiceQuotaSummary>;
    /** Profile and last-known catalog identity, independent of whether any quota meters have arrived. */
    accountIdentities: ReadonlyArray<ConnectedServiceQuotaAccountPresentation>;
    /** Complete quota inventory, or null until the Account profile and transport are known. */
    quotaProfileKeys: ReadonlySet<string> | null;
    /**
     * Connected accounts with no usage to show, each with why. A `cache_only` read claims nothing
     * about an account it has not read.
     */
    accountsWithoutUsage: ReadonlyArray<ConnectedServiceAccountWithoutUsage>;
    /** Accounts that need a new sign-in (their usage is not read), for the fix beside usage. */
    accountsNeedingSignIn: ReadonlyArray<ConnectedServiceAccountNeedingSignIn>;
    /** Keys and tokens that answered without any limit: counted, never listed as "unavailable". */
    keysWithoutLimits: number;
    /** Accounts a pool is using right now (summary keys). */
    inUseAccountKeys: ReadonlySet<string>;
    /**
     * Each read account's provider-account usage record (summary key → record id), the server-minted
     * binding to its subscription and usage resets (`useProviderAccountUsageSnapshots`); null on the
     * legacy transport.
     */
    usageRecordIdsByKey: Readonly<Record<string, ProviderAccountUsageRecordId | null>>;
    /** Current read activity, separate from an explicit provider-refresh operation. */
    loadingByKey: Readonly<Record<string, boolean>>;
    isRefreshing: boolean;
    hasConnectedProfiles: boolean;
    refreshableKeys: readonly string[];
    refreshingByKey: Readonly<Record<string, boolean>>;
    errorsByKey: Readonly<Record<string, string | null>>;
    backoffRetryAtByKey: Readonly<Partial<Record<string, number>>>;
    refresh(keys?: readonly string[]): Promise<void>;
}> {
    const { profile, quotasEnabled, accountTransport, quotaProfileInputs, accountRows, accountIdentities,
        labelsByKey, connectedServicesRegistrySnapshot, localizePluginText } = useConnectedServiceQuotaAccountModel();
    const requestedAccountRefs = options?.accountRefs;
    const scopedQuotaInputs = React.useMemo(() => {
        if (!requestedAccountRefs) return quotaProfileInputs;
        const keyOf = (ref: QualifiedConnectedAccountRef) => connectedServiceProfileKey({
            serviceId: buildQualifiedPluginContributionKey(ref.service),
            profileId: ref.accountId,
        });
        const requestedKeys = new Set(requestedAccountRefs.map(keyOf));
        return quotaProfileInputs.filter(input => {
            if ('ref' in input) return requestedKeys.has(keyOf(input.ref));
            const service = getLegacyConnectedServiceRegistryEntry(input.serviceId)?.service;
            return service !== undefined && service !== null
                && requestedKeys.has(keyOf({ service, accountId: input.profileId }));
        });
    }, [quotaProfileInputs, requestedAccountRefs]);
    const groups = useProfile(profile => profile.connectedAccountGroupsV4, ['connectedAccountGroupsV4']);
    const quotaSettings = useSettingsValues([
        'connectedServicesQuotaPinnedMeterIdsByKey',
        'connectedServicesQuotaSummaryStrategyByKey',
    ]);
    const {
        profiles: connectedProfiles,
        snapshotsByKey,
        loadingByKey,
        readByKey,
        usageRecordIdsByKey,
        refreshableKeys,
        refreshingByKey,
        errorsByKey,
        backoffRetryAtByKey,
        refresh,
    } = useConnectedServiceQuotaSnapshots(scopedQuotaInputs, options);
    const quotaProfileKeys = React.useMemo(() => {
        if (requestedAccountRefs || !quotasEnabled || !profile.inventoryReady
            || (accountTransport !== 'advertised-v4' && accountTransport !== 'legacy')) return null;
        return new Set(connectedProfiles.map(profile => profile.key));
    }, [accountTransport, connectedProfiles, profile.inventoryReady, quotasEnabled, requestedAccountRefs]);
    const modelId = options?.modelId;
    const readsAccounts = (options?.fetchPolicy ?? 'poll') !== 'cache_only';
    const { summaries, accountsWithoutUsage, keysWithoutLimits } = React.useMemo(() => {
        const next: ConnectedServiceQuotaSummary[] = [];
        const withoutUsage: ConnectedServiceAccountWithoutUsage[] = [];
        let keysWithoutLimits = 0;
        const connectedProfileKeys = new Set(connectedProfiles.map(profile => profile.key));
        for (const { entry, summaryService, identity, isApiKey } of accountRows) {
            if (!quotasEnabled || !connectedProfileKeys.has(entry.key)) continue;
            const snapshot = snapshotsByKey[entry.key];
            if (!snapshot || snapshot.meters.length === 0) {
                // In flight (or not started yet) reads as loading; a finished read without usage is
                // unavailable unless the canonical snapshot says no observation exists yet. A
                // cache-only reader says nothing about an account it did not read.
                const read = readByKey[entry.key] === true && loadingByKey[entry.key] !== true;
                const failed = errorsByKey[entry.key] != null;
                const noUsageObserved = snapshot?.state === 'not_loaded';
                // A key that answered without limits reports none by design: counted, not "unavailable".
                if (read && isApiKey && !failed) {
                    keysWithoutLimits += 1;
                    continue;
                }
                if (readsAccounts || read || failed) {
                    withoutUsage.push({
                        key: entry.key,
                        serviceLabel: summaryService.serviceLabel,
                        legacyServiceId: summaryService.legacyServiceId,
                        state: failed ? 'unavailable' : noUsageObserved ? 'no_usage_observed' : read ? 'unavailable' : 'loading',
                        ...identity,
                    });
                }
                continue;
            }

            const pinnedMeterIds = resolveConnectedServiceQuotaProfilePreference(
                entry, quotaSettings.connectedServicesQuotaPinnedMeterIdsByKey,
            ) ?? [];
            const strategy = modelId !== undefined ? 'min_remaining' : resolveConnectedServiceQuotaProfilePreference(
                entry, quotaSettings.connectedServicesQuotaSummaryStrategyByKey,
            ) ?? 'primary';
            const limits = modelId === undefined ? snapshot.meters : selectQuotaMetersForModel(snapshot.meters, summaryService.service, modelId);
            const meters = buildSummaryMeters(limits, pinnedMeterIds, strategy);
            if (meters.length === 0) {
                withoutUsage.push({
                    key: entry.key, serviceLabel: summaryService.serviceLabel,
                    legacyServiceId: summaryService.legacyServiceId, state: 'unavailable', ...identity,
                });
                continue;
            }

            const paceReading = readUsagePaceReading(snapshot, usageRecordIdsByKey[entry.key], Boolean(errorsByKey[entry.key]));
            next.push({
                key: entry.key,
                ...summaryService,
                ...identity,
                planLabel: isApiKey ? null : snapshot.planLabel,
                primaryMeter: meters[0] ?? null,
                quotaExhausted: readConnectedServiceQuotaExhaustion(snapshot.meters),
                meters,
                ...(paceReading ? { paceReading } : {}),
                fetchedAt: snapshot.fetchedAt,
                ...(snapshot.staleAfterMs !== undefined ? { staleAfterMs: snapshot.staleAfterMs } : {}),
                recoveryCredits: snapshot.recoveryCredits ?? null,
                ...('ref' in snapshot && snapshot.subscription ? { subscription: snapshot.subscription } : {}),
            });
        }

        return {
            summaries: next.sort((left, right) => {
                const leftScore = left.primaryMeter?.remainingPct ?? Number.POSITIVE_INFINITY;
                const rightScore = right.primaryMeter?.remainingPct ?? Number.POSITIVE_INFINITY;
                if (leftScore !== rightScore) {
                    return leftScore - rightScore;
                }
                const serviceOrder = left.serviceLabel.localeCompare(right.serviceLabel);
                return serviceOrder !== 0
                    ? serviceOrder
                    : left.key.localeCompare(right.key);
            }),
            accountsWithoutUsage: withoutUsage,
            keysWithoutLimits,
        };
    }, [
        accountRows,
        connectedProfiles,
        quotasEnabled,
        errorsByKey,
        loadingByKey,
        modelId,
        readByKey,
        readsAccounts,
        quotaSettings.connectedServicesQuotaPinnedMeterIdsByKey,
        quotaSettings.connectedServicesQuotaSummaryStrategyByKey,
        snapshotsByKey,
        usageRecordIdsByKey,
    ]);

    const isRefreshing = React.useMemo(
        () => Object.values(loadingByKey).some(Boolean) || Object.values(refreshingByKey).some(Boolean),
        [loadingByKey, refreshingByKey],
    );

    // Signed-out accounts are not read (their usage is hidden) but still belong beside usage, with
    // their fix. V4 accounts only: the released V2 projection names its services through the adapter.
    const accountsNeedingSignIn = React.useMemo((): ConnectedServiceAccountNeedingSignIn[] => {
        if (accountTransport !== 'advertised-v4') return [];
        return profile.connectedAccountsV4.flatMap((account) => {
            if (!shouldHideQuotaForCredentialStatus(account.status)) return [];
            const summaryService = resolveQualifiedSummaryService({
                ref: account.ref,
                labelsByKey,
                registryEntries: connectedServicesRegistrySnapshot.entries,
                localizePluginText,
            });
            return [{
                key: connectedServiceProfileKey({
                    serviceId: buildQualifiedPluginContributionKey(account.ref.service),
                    profileId: account.ref.accountId,
                }),
                ref: account.ref,
                authenticationModeId: account.authenticationModeId,
                serviceLabel: summaryService.serviceLabel,
                legacyServiceId: summaryService.legacyServiceId,
                ...resolveAccountIdentity({
                    serviceGroupKey: `${account.ref.service.pluginId}/${account.ref.service.localId}`,
                    profileLabel: summaryService.profileLabel,
                    displayName: account.displayName ?? null,
                    email: account.providerIdentity?.email ?? null,
                    accountId: account.ref.accountId,
                }),
            }];
        });
    }, [accountTransport, connectedServicesRegistrySnapshot.entries, localizePluginText, profile.connectedAccountsV4, labelsByKey]);

    const inUseAccountKeys = React.useMemo(() => new Set((groups ?? []).flatMap((group) => (
        group.activeConnectedAccountId
            ? [connectedServiceProfileKey({
                serviceId: buildQualifiedPluginContributionKey(group.ref.service),
                profileId: group.activeConnectedAccountId,
            })]
            : []
    ))), [groups]);

    return {
        summaries,
        accountIdentities,
        quotaProfileKeys,
        accountsWithoutUsage,
        accountsNeedingSignIn,
        keysWithoutLimits,
        inUseAccountKeys,
        usageRecordIdsByKey,
        isRefreshing,
        loadingByKey,
        hasConnectedProfiles: connectedProfiles.length > 0,
        refreshableKeys,
        refreshingByKey,
        errorsByKey,
        backoffRetryAtByKey,
        refresh,
    };
}
