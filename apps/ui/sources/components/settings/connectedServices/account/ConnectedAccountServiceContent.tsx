import * as React from 'react';
import { isConnectedAccountSignInRetired } from '@/sync/domains/connectedServices/parseDisplayableCredentialHealthStatus';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import type {
    ConnectedServiceId} from '@happier-dev/protocol/connect/connected-service-bindings';
import {
    isAccountDirectConnectedAccountModeV1,
    type PluginConnectedAccountAuthenticationModeV2,
} from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import type {
    QualifiedConnectedAccountProfileV4} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type {
    QualifiedConnectedAccountRef,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import { buildCredentialsSecretRoute, CONNECTED_SERVICES_COLLECTION_ROUTE } from '../collection/connectedServicesCollectionRoutes';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { QualifiedAccountDetail } from './QualifiedAccountDetail';
import { SharedWithTeamsForSource } from '@/components/settings/teams/credentials/SharedWithTeamsSourceAdministration';
import {
    presentQualifiedConnectedAccountTarget,
    type QualifiedConnectedAccountTargetPresentation,
} from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';
import { QualifiedPoolDetail } from '../pools/QualifiedPoolDetail';
import { useConnectedAccountIdentityPrivacy } from '@/hooks/ui/useConnectedAccountIdentityPrivacy';
import { QualifiedPoolDraft, type QualifiedPoolDraftSubmission, type QualifiedPoolSharedCandidate } from '../pools/QualifiedPoolDraftView';
import { useHomeTeamCredentialModelCatalog } from '@/hooks/teams/useHomeTeamCredentialModelCatalog';
import { resourceSharerLabel } from '@/components/settings/teams/credentials/teamCredentialPresentation';
import { useLockedTeamLabel } from '@/components/settings/teams/useLockedTeamLabel';
import { teamCredentialDetailPath } from '@/components/settings/teams/teamsRoutes';
import type { QualifiedPoolDetailMutations } from '../pools/QualifiedPoolDetailView';
import type {
    UseQualifiedConnectedAccountGroupsResult,
} from '@/hooks/server/connectedServices/useQualifiedConnectedAccountGroups';
import { Modal } from '@/modal';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { deriveConnectedServiceAuthGroupIdFromName } from '@/sync/domains/connectedServices/deriveConnectedServiceAuthGroupIdFromName';
import {
    isConnectedAccountConfigurationBlocked,
    isConnectedAccountServiceConfigurationBlocked,
    type ConnectedAccountServiceConfigurationStatusByModeId,
} from '@/sync/domains/connectedServices/configurationReadiness';
import {
    buildConnectedAccountSettingsRoute,
    type ConnectedAccountSettingsRouteFocus,
} from '@/sync/domains/connectedServices/connectedAccountSettingsRoute';
import { isConnectedAccountKeyCheckedAtFirstUse } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { getPreferredLanguage, t } from '@/text';
import { resolveConnectedAccountModeTitle } from '../model/resolveConnectedAccountModeTitle';
import { resolveConnectedAccountAccessMode } from '../model/resolveConnectedAccountAccessMode';
import {
    isConnectedServiceRuntimeCooldownError,
    resolveConnectedServiceSettingsErrorMessage,
    resolveConnectedServiceRuntimeCooldownOverrideBody,
} from '../connectedServiceSettingsErrors';
import { resolveProjectedLocalizedText } from '@/components/plugins/surfaces/resolvePluginDisplayString';
import { ConnectedAccountKeySection } from './ConnectedAccountKeySection';
import { ConnectedAccountActionApprovalNotice } from '../ConnectedAccountActionApprovalNotice';

export type ConnectedAccountServiceProfile = QualifiedConnectedAccountProfileV4;

/** Stable empty fallback so an absent `accountLabels` prop does not churn memos. */
const EMPTY_ACCOUNT_LABELS: Readonly<Record<string, string>> = Object.freeze({});

const EMPTY_GROUPS: UseQualifiedConnectedAccountGroupsResult = {
    status: 'unsupported',
    source: null,
    groups: [],
    error: null,
    observationError: null,
    mutating: false,
    refresh: async () => {},
    refreshObservedGroup: async () => {},
    create: async () => null,
    patch: async () => null,
    delete: async () => false,
    addMember: async () => null,
    patchMember: async () => null,
    removeMember: async () => null,
    setActiveAccount: async () => null,
};

/** Single-row screen for a focus that no longer resolves to a live entity. */
function FocusedScreenNotice(props: Readonly<{
    testID: string;
    /** The service the missing or loading account or pool belongs to: the page's one title. */
    pageTitle: string;
    title: string;
    subtitle?: string;
}>) {
    return (
        <ItemList testID={props.testID}>
            <SettingsPageHeader title={props.pageTitle} alwaysShowTitle />
            <ItemGroup>
                <Item
                    testID={`${props.testID}:row`}
                    title={props.title}
                    {...(props.subtitle ? { subtitle: props.subtitle } : {})}
                    mode="info"
                    showChevron={false}
                />
            </ItemGroup>
        </ItemList>
    );
}

/**
 * The focused screens the single `connected-services/account` route renders,
 * selected by its route focus:
 *
 * - `account`: that account's own detail screen;
 * - `group`: that pool's own detail screen;
 * - `newPool`: a pool draft.
 *
 * Drilling in NAVIGATES (a real stack entry with back), so selection lives in
 * the URL rather than in local state. Each focused screen owns its own list.
 */
export const ConnectedAccountServiceContent = React.memo(function ConnectedAccountServiceContent(props: Readonly<{
    serverId?: string;
    teamCredentialResourcesEnabled?: boolean;
    localize?: (value: Parameters<typeof resolveProjectedLocalizedText>[0]) => string;
    title: string;
    /** The service's brand alone, for copy that says "account" itself. */
    brand?: string;
    quotaResetSupported?: boolean;
    service: QualifiedConnectedAccountRef['service'];
    legacyServiceId?: ConnectedServiceId | null;
    focus?: ConnectedAccountSettingsRouteFocus | null;
    modes: readonly PluginConnectedAccountAuthenticationModeV2[];
    accounts: readonly ConnectedAccountServiceProfile[];
    serviceConfigurationStatusByModeId?: ConnectedAccountServiceConfigurationStatusByModeId;
    accountLabels?: Readonly<Record<string, string | undefined>>;
    labelsByKey?: Readonly<Record<string, string | undefined>>;
    groups?: UseQualifiedConnectedAccountGroupsResult;
    busy: boolean;
    isControllerCurrent(): boolean;
    /** Explicit page execution admission; null keeps Account data readable without machine effects. */
    machineId?: string | null;
    /** Test placement uses the selected Machine even when its optional Account augmentation is absent. */
    testConnectionMachineId?: string;
    /** The service declares a connection test. */
    offersConnectionTest?: boolean;
    machineSetupSection?: React.ReactNode;
    machineScopeLine?: React.ReactNode;
    /** The selected account retains its page while this controller-owned sign-in runs. */
    signInFlow?: React.ReactNode;
    signInUnavailable?: React.ReactNode;
    /** The account detail's in-place rename (lab D2). */
    onRenameAccount?(account: QualifiedConnectedAccountRef, label: string): void | boolean | Promise<void | boolean>;
    onConfigureAccount?(account: QualifiedConnectedAccountRef): void;
    onConfigureService?(modeId: string): void;
    canReconnectAccount?(account: ConnectedAccountServiceProfile): boolean;
    onBeginReconnect?(account: ConnectedAccountServiceProfile, intent: 'reconnect' | 'replaceCredential'): void;
    /** The presented profile binds credential revision before the shared Action approval. */
    onDisconnectAccount?(account: ConnectedAccountServiceProfile): Promise<boolean>;
}>) {
    const locale = getPreferredLanguage();
    const router = useRouter();
    const groups = props.groups ?? EMPTY_GROUPS;
    const { present } = useConnectedAccountIdentityPrivacy();
    const accountLabels = props.accountLabels ?? EMPTY_ACCOUNT_LABELS;
    const labelsByKey = props.labelsByKey ?? EMPTY_ACCOUNT_LABELS;
    const service = props.service;
    const focus = props.focus ?? null;
    const accounts = React.useMemo(
        () => props.accounts.filter((account) => (
            account.ref.service.pluginId === props.service.pluginId
            && account.ref.service.localId === props.service.localId
        )),
        [
            props.accounts,
            props.service.localId,
            props.service.pluginId,
        ],
    );
    // Pools are an optional server capability: a live transport is not permission
    // to show them. The server bit decides here exactly as it does on every other
    // connected-services surface, and every pool affordance below reads this flag.
    const accountGroupsEnabled = useFeatureEnabled('connectedServices.accountGroups');
    const poolsAvailable = accountGroupsEnabled && groups.source !== null;
    // Automatic fallback is its OWN server capability, gated independently of
    // pools: a server can serve pools and still refuse to run fallback. The gate
    // is registered fail-closed, so a missing or malformed bit disables the
    // controls rather than offering a switch the server will not honor.
    const accountFallbackEnabled = useFeatureEnabled('connectedServices.accountFallback');
    const autoQuotaResetEnabled = useFeatureEnabled('connectedServices.autoQuotaReset');
    const autoDisablePlanInvalidEnabled = useFeatureEnabled('connectedServices.autoDisablePlanInvalid');
    const quotaLimitSelectionEnabled = useFeatureEnabled('connectedServices.poolQuotaLimitSelection');
    const focusedGroup = focus?.kind === 'group'
        ? groups.groups.find((candidate) => candidate.ref.groupId === focus.groupId) ?? null
        : null;
    const sharedCatalog = useHomeTeamCredentialModelCatalog({
        serverId: props.serverId,
        enabled: props.teamCredentialResourcesEnabled === true && poolsAvailable
            && (focus?.kind === 'group' || focus?.kind === 'newPool'),
    });
    const lockedLabel = useLockedTeamLabel(sharedCatalog.scope, sharedCatalog.resources.map(resource => resource.displayName));
    const sharedPoolCandidates = React.useMemo<readonly QualifiedPoolSharedCandidate[]>(() =>
        sharedCatalog.resources.flatMap(resource => {
            const source = resource.sourcePresentation;
            if (resource.teamId === null || source?.kind !== 'connected_service' || source.service.pluginId !== service.pluginId
                || source.service.localId !== service.localId) return [];
            const key = `${resource.teamId}:${resource.id}`;
            return [{
                teamCredential: { teamId: resource.teamId, resourceId: resource.id },
                title: sharedCatalog.displayNames[resource.id] || lockedLabel(resource.displayName)?.title || t('teams.credentials.title'),
                subtitle: [sharedCatalog.teamNameById[resource.teamId], sharedCatalog.displayNames[resource.id] === null ? resourceSharerLabel(resource) : null]
                    .filter(Boolean).join(' · ') || undefined,
                eligible: resource.poolMemberEligible === true && sharedCatalog.resourceStatusByKey.get(key)?.kind === 'current',
            }];
        }), [lockedLabel, service.localId, service.pluginId, sharedCatalog.displayNames, sharedCatalog.resourceStatusByKey, sharedCatalog.resources, sharedCatalog.teamNameById]);
    /** Drill into an account or a pool as a real stack entry. */
    const openFocus = React.useCallback((next: ConnectedAccountSettingsRouteFocus) => {
        const route = buildConnectedAccountSettingsRoute(service, next);
        if (route) router.push(route);
    }, [router, service]);

    /** Return to the service after deleting a pool or discarding its draft. */
    const leaveFocusedScreen = React.useCallback(() => {
        if (router.canGoBack()) {
            router.back();
            return;
        }
        const route = buildConnectedAccountSettingsRoute(service);
        if (route) router.replace(route);
    }, [router, service]);

    const [creatingPool, setCreatingPool] = React.useState(false);
    /** Creates the drafted pool with its members (threading each returned group), then opens it. */
    const createPoolFromDraft = React.useCallback(async (draft: QualifiedPoolDraftSubmission) => {
        const groupId = deriveConnectedServiceAuthGroupIdFromName({
            name: draft.displayName,
            existingGroupIds: groups.groups.map((group) => group.ref.groupId),
        });
        if (!groupId) {
            await Modal.alert(
                t('connectedServices.detail.groupActions.invalidGroupIdTitle'),
                t('connectedServices.detail.groupActions.invalidGroupIdBody'),
            );
            return;
        }
        setCreatingPool(true);
        try {
            let current = await groups.create({ groupId, displayName: draft.displayName });
            if (!current) return;
            const requestedMembers = [
                ...draft.accountIds.flatMap(accountId => {
                    const account = accounts.find(candidate => candidate.ref.accountId === accountId);
                    return account ? [{ account: account.ref }] : [];
                }),
                ...(draft.teamCredentials ?? []).map(teamCredential => ({ teamCredential })),
            ];
            for (const member of requestedMembers) {
                const next = await groups.addMember({ group: current, ...member });
                if (!next) break;
                current = next;
            }
            const route = buildConnectedAccountSettingsRoute(service, { kind: 'group', groupId: current.ref.groupId });
            if (route) router.replace(route);
        } finally {
            setCreatingPool(false);
        }
    }, [accounts, groups, router, service]);

    /**
     * The pool detail's mutation surface. Two decisions stay with this owner
     * rather than the presentational view: the runtime-cooldown override prompt
     * (`setActiveAccount` rethrows so exactly ONE caller decides whether to
     * retry) and leaving a pool screen whose pool was just deleted.
     */
    const poolMutations = React.useMemo<QualifiedPoolDetailMutations>(() => ({
        mutating: groups.mutating,
        patch: groups.patch,
        patchMember: groups.patchMember,
        addMember: groups.addMember,
        removeMember: groups.removeMember,
        setActiveAccount: async (input) => {
            try {
                return await groups.setActiveAccount(input);
            } catch (error) {
                // A non-cooldown failure already surfaced through the groups
                // error state; null tells the view the mutation did not apply.
                if (!isConnectedServiceRuntimeCooldownError(error)) return null;
                const confirmed = await Modal.confirm(
                    t('connectedServices.errors.runtimeCooldownOverrideTitle'),
                    resolveConnectedServiceRuntimeCooldownOverrideBody(error),
                    {
                        confirmText:
                            t('connectedServices.errors.runtimeCooldownOverrideConfirm'),
                        cancelText: t('common.cancel'),
                    },
                );
                if (!confirmed) return null;
                return await groups.setActiveAccount({
                    ...input,
                    overrideRuntimeCooldown: true,
                }).catch(() => null);
            }
        },
        delete: async (group) => {
            if (!props.isControllerCurrent()) return false;
            const receipt = await groups.delete(group);
            if (receipt === false) return false;
            if (!props.isControllerCurrent()) return receipt;
            if (receipt.metadataCleanup?.status === 'cleanup-pending') {
                await Modal.alertAsync(t('common.error'), resolveConnectedServiceSettingsErrorMessage({ code: 'connected_metadata_cleanup_pending' }));
                if (!props.isControllerCurrent()) return receipt;
            }
            if (receipt.applied) leaveFocusedScreen();
            return receipt;
        },
    }), [groups, leaveFocusedScreen, locale, props.isControllerCurrent]);

    /**
     * Human identity for an account, through the canonical qualified-target
     * presenter shared with pool, Provider and Voice surfaces.
     */
    const resolveAccountIdentity = (
        account: ConnectedAccountServiceProfile,
    ): QualifiedConnectedAccountTargetPresentation => presentQualifiedConnectedAccountTarget({
        target: {
            kind: 'account',
            account: account.ref,
        },
        accounts,
        groups: groups.groups,
        labelsByKey,
        accountLabelsByAccountId: accountLabels,
        serviceTitle: props.title,
        presentIdentity: present,
    });

    /** Reconnect is unreachable when the peer cannot accept it; a retired sign-in only opens the ways that still work. */
    const canReconnect = (account: ConnectedAccountServiceProfile): boolean => Boolean(
        props.onBeginReconnect
        && (isConnectedAccountSignInRetired(account) || (
            account.revisionSemantics === 'revisioned'
            && (!props.canReconnectAccount || props.canReconnectAccount(account))
        )),
    );

    if (focus?.kind === 'newPool') {
        if (!poolsAvailable) {
            // Pools are a server capability; a draft that could never be created is not offered.
            return (
                <FocusedScreenNotice
                    pageTitle={props.title}
                    testID="connected-services-pool-draft:unavailable"
                    title={groups.status === 'loading' ? t('common.loading') : t('common.unavailable')}
                />
            );
        }
        return (
            <>
            <ConnectedAccountActionApprovalNotice execution={groups.execution} testID="connected-pool-create-approval-pending" />
            <QualifiedPoolDraft
                service={service}
                serviceLabel={props.title}
                accounts={accounts}
                accountLabels={accountLabels}
                sharedCandidates={sharedPoolCandidates}
                creating={creatingPool}
                error={groups.error}
                onCreate={(draft) => { void createPoolFromDraft(draft); }}
                onDiscard={leaveFocusedScreen}
            />
            </>
        );
    }

    if (focus?.kind === 'group') {
        const shareServerId = props.serverId;
        const group = focusedGroup;
        if (!group) {
            return groups.status === 'loading' ? (
                <FocusedScreenNotice
                    pageTitle={props.title}
                    testID="connected-services-pool-detail:loading"
                    title={t('common.loading')}
                />
            ) : (
                <FocusedScreenNotice
                    pageTitle={props.title}
                    testID="connected-services-pool-detail:missing"
                    title={t('connectedServices.detail.groupDetail.missingTitle')}
                    subtitle={t('connectedServices.detail.groupDetail.missingBody', {
                        service: props.title,
                        groupId: focus.groupId,
                    })}
                />
            );
        }
        return (
            <>
            <ConnectedAccountActionApprovalNotice execution={groups.execution} testID="connected-pool-mutation-approval-pending" />
            <QualifiedPoolDetail
                group={group}
                accounts={accounts}
                sharedCandidates={sharedPoolCandidates}
                onOpenSharedAccount={shareServerId ? (source) => router.push(teamCredentialDetailPath({
                    serverId: shareServerId, teamId: source.teamId,
                }, source.resourceId) as never) : undefined}
                accountLabels={accountLabels}
                labelsByKey={labelsByKey}
                serviceLabel={props.title}
                mutations={poolMutations}
                fallbackControlsEnabled={accountFallbackEnabled}
                autoQuotaResetEnabled={autoQuotaResetEnabled && props.quotaResetSupported === true}
                autoDisablePlanInvalidEnabled={autoDisablePlanInvalidEnabled}
                quotaLimitSelectionEnabled={quotaLimitSelectionEnabled}
                fallbackDisabledSubtitle={
                    t('connectedServices.detail.groupActions.accountFallbackDisabled')
                }
                // Mutations here report failure by returning null and setting this;
                // without it a rejected change just reconciles away silently.
                error={groups.error}
                observationError={groups.observationError}
                onRetryObservation={groups.refreshObservedGroup}
                {...(shareServerId && props.teamCredentialResourcesEnabled === true ? {
                    shareSource: {
                        kind: 'connected_pool',
                        serverId: shareServerId,
                        service: group.ref.service,
                        groupId: group.ref.groupId,
                    },
                } : {})}
            />
            </>
        );
    }

    if (focus?.kind === 'account') {
        const shareServerId = props.serverId;
        const account = accounts.find(
            (candidate) => candidate.ref.accountId === focus.accountId,
        ) ?? null;
        if (!account) {
            return (
                <FocusedScreenNotice
                    pageTitle={props.title}
                    testID="qualified-account-detail:missing"
                    title={t('connectedServices.detail.alerts.unknownProfileTitle')}
                    subtitle={t('connectedServices.detail.alerts.unknownProfileBody', {
                        profileId: focus.accountId,
                        service: props.title,
                    })}
                />
            );
        }
        const accountIsRevisioned =
            account.revisionSemantics === 'revisioned';
        const authenticationMode = props.modes.find((mode) => mode.id === account.authenticationModeId) ?? null;
        const reconnectAllowed = canReconnect(account);
        const onReconnect = reconnectAllowed ? () => props.onBeginReconnect?.(account, 'reconnect') : undefined;
        const usesVerifiedReplacement = authenticationMode?.kind === 'manual'
            && !isAccountDirectConnectedAccountModeV1(authenticationMode);
        const signInFlow = props.signInFlow ?? (usesVerifiedReplacement && onReconnect ? undefined : props.signInUnavailable);
        let onReplace: ((ref: string) => void) | undefined;
        if (usesVerifiedReplacement) {
            if (reconnectAllowed && !props.busy && !signInFlow) {
                onReplace = () => props.onBeginReconnect?.(account, 'replaceCredential');
            }
        } else if (authenticationMode) {
            onReplace = ref => router.push(buildCredentialsSecretRoute({ ref }) as never);
        }
        return (
            <QualifiedAccountDetail
                key={JSON.stringify([props.serverId, account.ref.service.pluginId, account.ref.service.localId, account.ref.accountId])}
                serverId={props.serverId}
                testConnectionMachineId={props.testConnectionMachineId}
                offersConnectionTest={props.offersConnectionTest}
                machineId={props.machineId}
                machineSetupSection={props.machineSetupSection}
                machineScopeLine={props.machineScopeLine}
                signInFlow={signInFlow}
                account={account.ref}
                providerUsageProfile={accountIsRevisioned && account.kind && account.configurationReady ? account : undefined}
                serviceLabel={props.title}
                serviceBrand={props.brand}
                legacyServiceId={props.legacyServiceId ?? null}
                presentation={resolveAccountIdentity(account)}
                labelsByKey={labelsByKey}
                identity={present({ email: account.providerIdentity?.email, accountId: account.providerIdentity?.accountId })}
                // RAW status: the view owns the recognized-status gate.
                status={account.status}
                statusReason={account.statusReason}
                authenticationModeId={account.authenticationModeId}
                onOpenAgentRoute={(route) => router.push(route as never)}
                accessMode={resolveConnectedAccountAccessMode(account)}
                includedApiKey={account.includesApiKey ? { keySuffix: null } : null}
                authenticationModeTitle={authenticationMode ? resolveConnectedAccountModeTitle(authenticationMode, props.localize) : null}
                keyCheckedAtFirstUse={isConnectedAccountKeyCheckedAtFirstUse(account.ref.service, account.authenticationModeId)}
                lastUsedAt={account.lastUsedAt ?? null}
                authenticationProvenance={account.authenticationProvenance}
                lastRefreshSuccessAt={account.lastRefreshSuccessAt}
                configurationDisabled={props.busy}
                {...(accountIsRevisioned && authenticationMode?.configuration?.scope === 'account' && props.onConfigureAccount ? {
                    onConfigureAccount: () => props.onConfigureAccount?.(account.ref),
                    accountConfigurationBlocked: isConnectedAccountConfigurationBlocked({
                        account,
                        authenticationMode,
                        serviceConfigurationStatusByModeId: props.serviceConfigurationStatusByModeId,
                    }),
                } : {})}
                serviceConfigurations={props.onConfigureService ? props.modes.filter((mode) => mode.configuration?.scope === 'service').map((mode) => {
                    const observation = props.serviceConfigurationStatusByModeId?.[mode.id];
                    return {
                        modeId: mode.id,
                        title: resolveConnectedAccountModeTitle(mode, props.localize),
                        blocked: isConnectedAccountServiceConfigurationBlocked(props.serviceConfigurationStatusByModeId, mode.id),
                        ...(typeof observation === 'object' ? {
                            failureReason: resolveConnectedServiceSettingsErrorMessage(observation.failure, { phase: 'load', serviceName: props.title }),
                        } : {}),
                        onConfigure: () => props.onConfigureService?.(mode.id),
                    };
                }) : undefined}
                // Pools apply only when this service has a pool source at all;
                // an empty array still renders the section with its empty state.
                {...(poolsAvailable ? {
                    groups: groups.groups,
                    onOpenPool: (groupId: string) => openFocus({ kind: 'group', groupId }),
                } : {})}
                {...(props.onRenameAccount ? {
                    rename: {
                        currentLabel: accountLabels[account.ref.accountId] ?? '',
                        onRename: (label: string) => props.onRenameAccount?.(account.ref, label),
                    },
                } : {})}
                {...(shareServerId && props.teamCredentialResourcesEnabled === true ? {
                    sharedWithTeamsAdministration: <SharedWithTeamsForSource
                        serverId={shareServerId}
                        source={{ v: 1, kind: 'connected_account', target: { kind: 'account', account: account.ref } }}
                    />,
                    shareSource: {
                        kind: 'connected_account',
                        serverId: shareServerId,
                        account: account.ref,
                    },
                } : {})}
                {...(shareServerId && account.savedSecretResourceIds?.length ? {
                    keySection: <ConnectedAccountKeySection
                        testID="qualified-account-detail:key"
                        serverId={shareServerId}
                        account={account.ref}
                        savedSecretResourceIds={account.savedSecretResourceIds}
                        onReplace={onReplace}
                    />,
                } : {})}
                onReconnect={onReconnect}
                {...(accountIsRevisioned && props.onDisconnectAccount ? {
                    onDisconnect: async () => {
                        if (await props.onDisconnectAccount?.(account)) {
                            router.dismissTo(`/(app)${CONNECTED_SERVICES_COLLECTION_ROUTE}`);
                        }
                    },
                } : {})}
            />
        );
    }

    // Service-only ingress is translated to the Collection before this controller mounts.
    return null;
});
