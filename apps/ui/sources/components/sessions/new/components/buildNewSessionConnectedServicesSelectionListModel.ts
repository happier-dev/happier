import { readTeamCredentialDeliveryReadinessV1 } from '@happier-dev/protocol/teams/credentials/readinessV1';
import { isSharedPoolMemberAvailable } from '@/agents/machineAgents/machineAgentModel';
import { readAccountAgentBrokeredUse, type ProviderDeclarationContext } from '@/providers/catalog/accountProviderDeclarations';
import type { TeamCredentialResourceStatusByKey } from '@/sync/domains/teams/teamCredentialResourceStatus';
import type * as React from 'react';
import type { PopoverAnchor } from '@/components/ui/popover';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { buildQualifiedPluginContributionKey, parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ConnectedServiceBindingSelectionV2, TeamResourceConnectedServiceSelectionV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { TeamCredentialResourceCatalogEntryV1, TeamCredentialRouteV1 } from '@happier-dev/protocol/teams';
import type { ProviderAccountUsagePaceReading } from '@happier-dev/protocol/connect/deriveProviderAccountUsagePace';
import { projectUsageAccountUnusedAllowance } from '@happier-dev/protocol/usage/coach/usageCoachUnusedAllowance';
import { formatUsageSharePercent } from '@happier-dev/protocol/usage/usageFormatting';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import {
    type SelectionListOption,
    type SelectionListSectionDescriptor,
    type SelectionListStep,
} from '@/components/ui/selectionList';
import { connectedServiceProfileKey } from '@/sync/domains/connectedServices/connectedServiceProfilePreferences';
import {
    areTeamResourceConnectedServiceSelectionsEqual,
    type ConnectedServicesServiceBinding,
} from '@/sync/domains/connectedServices/connectedServicesAgentOptionStateBindings';
import { resourceSharerLabel, teamCredentialRecoveryPresentation } from '@/components/settings/teams/credentials/teamCredentialPresentation';
import { recoveryShortLabel, resourceShortUnavailableLabel } from '@/components/settings/teams/credentials/readinessPresentation';
import { presentConnectedAccountSignedOut } from '@/components/settings/connectedServices/account/connectedAccountCredentialStatusLabel';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { foldUnavailableRows } from '@/components/sessions/pickers/foldUnavailableRows';
import type { DirectDeliveryDisclosure } from '@/components/sessions/teamCredentials/directDeliveryDisclosure';
import { describeTeamCredentialSelectionConsequence, projectTeamCredentialSelectionConsequence, type TeamCredentialSelectionConsequenceTranslationKey } from '@/components/sessions/teamCredentials/teamCredentialSelection';
import type { TranslationParams } from '@/text';
import { derivePoolUsage, projectPoolUsage, type PoolMemberUsageInput, type PoolQuotaSnapshot, type PoolUsage, type PoolUsageFreshness } from '@/components/settings/connectedServices/pools/derivePoolUsage';
import { ACCOUNT_BLOCK_GAUGE_LABEL_FORMATTER } from '@/components/settings/connectedServices/account/accountBlockFormatters';
import { formatResetCountdown } from '@/sync/domains/connectedServices/formatResetCountdown';
import { presentConnectedServiceQuotaFreshness } from '@/sync/domains/connectedServices/presentConnectedServiceQuotaFreshness';
import { formatConnectedAccountNameInline, presentConnectedAccountName } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';

import type {
    ConnectedServicesAccountGroupOptionsByServiceId,
    ConnectedServicesProfileOption,
    ConnectedServicesProfileOptionsByServiceId,
} from '@/components/sessions/new/modules/connectedServicesNewSessionBindings';
import { isConnectedServiceProfileOptionSelectable } from '@/components/sessions/new/modules/connectedServicesNewSessionBindings';
import { resolveConnectedServiceSessionSelection, type ConnectedServicesAccountGroupOption } from '@happier-dev/agents';

export type ConnectedServicesSelectionOptionAvailability = Readonly<{
    disabled?: boolean;
    /** A session switch restriction does not make the underlying account unavailable. */
    availability?: 'available' | 'unavailable';
    subtitle?: string;
}>;

export type ConnectedServicesSelectionIconVariant = 'default' | 'warning';

/** What a row is, which its leading mark names whether or not it is the current choice. */
export type ConnectedServicesSelectionRowKind = 'native' | 'group' | 'account' | 'team';

export type ConnectedServicesSelectionListTranslationKey =
    | TeamCredentialSelectionConsequenceTranslationKey
    | 'connectedServices.authModal.nativeAuthTitle'
    | 'connectedServices.authModal.nativeAuthSubtitle'
    | 'connectedServices.authModal.automaticTitle'
    | 'connectedServices.authModal.requesterAccountTitle'
    | 'connectedServices.authModal.requesterAccountSubtitle'
    | 'connectedServices.diagnostics.status.provider_session_state_unavailable_for_resume'
    | 'connectedServices.authModal.groupSubtitle'
    | 'connectedServices.detail.groups.activeMember'
    | 'connectedServices.authModal.notConnectedTitle'
    | 'connectedServices.authModal.notConnectedSubtitle'
    | 'connectedServices.title'
    | 'teams.credentials.sharedWithYou'
    | 'teams.credentials.delivery.brokered'
    | 'teams.credentials.delivery.direct'
    | 'connectedServices.defaultAuth.warning.connected_service_unsupported'
    | 'connectedServices.detail.connectSetupTokenSubtitle'
    | 'usage.board.coach.pickerUnusedAllowance'
    | 'settingsOverview.asOf'
    | 'common.unavailable';

/**
 * The exact slice of the canonical `t` contract this builder consumes: the keys
 * above, each with the params the canonical catalog declares for it. Deriving
 * the params from {@link TranslationParams} keeps one authority for "does this
 * key take arguments", so the app translator is assignable as-is and a
 * parameterised key such as `connectedServices.detail.groups.activeMember`
 * cannot be reached through a cast that hides its arguments.
 */
export type ConnectedServicesSelectionListTranslate = <K extends ConnectedServicesSelectionListTranslationKey>(
    key: K,
    ...params: TranslationParams<K> extends never ? [] : [params: TranslationParams<K>]
) => string;

export type NewSessionConnectedServicesSelectionListModel = Readonly<{
    rootStep: SelectionListStep;
    selectedOptionId: string | null;
    /** Each row's availability and, when it can't be used as it is (signed out, an unusable Team resource), why. */
    optionAvailabilityById: ReadonlyMap<string, ConnectedServicesSelectionOptionAvailabilityFact>;
}>;

export type ConnectedServicesSelectionOptionAvailabilityFact = Readonly<{
    availability: 'available' | 'unavailable';
    unavailableReason: string | null;
}>;

export type BuildNewSessionConnectedServicesSelectionListModelParams = Readonly<{
    supportedServiceIds: ReadonlyArray<string>;
    profileOptionsByServiceId: ConnectedServicesProfileOptionsByServiceId;
    groupOptionsByServiceId: ConnectedServicesAccountGroupOptionsByServiceId;
    bindingsByServiceId: Readonly<Record<string, ConnectedServicesServiceBinding | undefined>>;
    /** Unread inherited defaults are indeterminate, not an implicit Native selection. */
    bindingsKnown?: boolean;
    teamCredentialResources?: readonly TeamCredentialResourceCatalogEntryV1[];
    teamCredentialDisplayNames?: Readonly<Record<string, string | null>>;
    declarationContext?: ProviderDeclarationContext;
    /** Exact currentness projection from the Home catalog; stale rows stay visible but cannot be selected. */
    teamCredentialResourceStatusByKey?: TeamCredentialResourceStatusByKey;
    teamNameById?: Readonly<Record<string, string>>;
    /** Where agents run on the selected target now; unknown keeps both warnings. */
    directDelivery?: DirectDeliveryDisclosure;
    onRecoverTeamCredentialResource?: (resource: TeamCredentialResourceCatalogEntryV1) => void;
    defaultProfileIdByServiceId?: Readonly<Record<string, string | undefined>>;
    /** Connected-account-only consumers can suppress the implicit local CLI auth fallback. */
    includeNativeAuthOption?: boolean;
    /** `guest_session`: on another person's computer no choice means an account lent to this Session, never that computer's own sign-in. */
    accountChoice?: 'session_setup' | 'guest_session';
    unavailableNativeSignInServiceIds?: readonly string[];
    /** Runs through browses one native model source for the exact selected Agent. */
    nativeRoute?: Readonly<{ agentTargetKey: string; active: boolean; onBrowse?: () => void; onSelect?: () => void }>;
    /** The Team source the Session's applied route runs through; it follows the model selection, so the Session may carry no binding for it. */
    appliedTeamRoute?: Readonly<{ teamId: string | null; resourceId: string; deliveryMode: TeamCredentialRouteV1 }>;
    /** Exact-binding consumers can prevent stale selections from visually adopting a different default profile. */
    allowDefaultProfileFallback?: boolean;
    quotaSnapshotsByKey?: Readonly<Record<string, PoolQuotaSnapshot | null | undefined>>;
    quotaPaceReadingsByKey?: Readonly<Record<string, ProviderAccountUsagePaceReading | undefined>>;
    quotaErrorsByKey?: Readonly<Record<string, string | null | undefined>>;
    renderPoolFreshness?: (freshness: PoolUsageFreshness, subtitle: string, serviceTitle: string) => React.ReactNode;
    setBindingForService: (serviceId: string, binding: ConnectedServiceBindingSelectionV2) => void;
    onOpenSettings: (serviceId: string, anchor?: PopoverAnchor) => void;
    translate: ConnectedServicesSelectionListTranslate;
    resolveServiceTitle: (serviceId: string) => string;
    renderRowIcon: (params: Readonly<{ kind: ConnectedServicesSelectionRowKind; variant?: ConnectedServicesSelectionIconVariant }>) => React.ReactNode;
    /** Trailing mark of a row that opens a source to browse instead of committing a choice. */
    renderBrowseMark: () => React.ReactNode;
    renderSettingsIcon: () => React.ReactNode;
    onReconnectProfile?: (serviceId: string, profileId: string, anchor?: PopoverAnchor) => void;
    resolveOptionAvailability?: (params: Readonly<{
        serviceId: string;
        optionId: string;
        binding: ConnectedServicesServiceBinding;
    }>) => ConnectedServicesSelectionOptionAvailability;
}>;

export function createConnectedServiceOptionId(serviceId: string, profileId: string): string {
    return `connected-service:${encodeURIComponent(serviceId)}:profile:${encodeURIComponent(profileId)}`;
}

export function createConnectedServiceGroupOptionId(serviceId: string, groupId: string): string {
    return `connected-service:${encodeURIComponent(serviceId)}:group:${encodeURIComponent(groupId)}`;
}

export function createNativeServiceOptionId(serviceId: string): string {
    return `connected-service:${encodeURIComponent(serviceId)}:native`;
}

export function createConnectServiceOptionId(serviceId: string): string {
    return `connected-service:${encodeURIComponent(serviceId)}:connect`;
}

export function createReauthServiceOptionId(serviceId: string, profileId: string): string {
    return `connected-service:${encodeURIComponent(serviceId)}:reauth:${encodeURIComponent(profileId)}`;
}

export function createTeamResourceServiceOptionId(
    selection: TeamResourceConnectedServiceSelectionV2,
): string {
    const disclosedMember = selection.deliveryMode === 'direct' ? selection.disclosedMember : null;
    return `connected-service:team-resource:${encodeURIComponent(selection.resourceId)}:${selection.deliveryMode}:${disclosedMember
        ? `${encodeURIComponent(buildQualifiedPluginContributionKey(disclosedMember.service))}:${encodeURIComponent(disclosedMember.accountId)}`
        : 'brokered'}`;
}

function presentProfile(option: ConnectedServicesProfileOption, serviceTitle: string) {
    return presentConnectedAccountName({ serviceTitle, userLabel: option.label, email: option.providerEmail });
}

function resolveGroupSubtitle(params: Readonly<{
    serviceTitle: string;
    activeProfile: ConnectedServicesProfileOption | null;
    translate: ConnectedServicesSelectionListTranslate;
}>): string {
    if (!params.activeProfile) return params.translate('connectedServices.authModal.groupSubtitle');

    const { primaryLabel, identityLabel } = presentProfile(params.activeProfile, params.serviceTitle);
    return joinHappierFacts(
        params.translate('connectedServices.detail.groups.activeMember', { profileId: primaryLabel }),
        identityLabel,
    );
}

function resolveServiceOptionAccessibilityLabel(params: Readonly<{
    serviceTitle: string;
    optionLabel: string;
}>): string | undefined {
    const serviceTitle = params.serviceTitle.trim();
    const optionLabel = params.optionLabel.trim();
    if (!serviceTitle || !optionLabel) return undefined;
    return `${serviceTitle} · ${optionLabel}`;
}

function readPoolBinding(
    serviceId: string,
    group: ConnectedServicesAccountGroupOption,
    profileOptions: readonly ConnectedServicesProfileOption[],
) {
    const binding = { source: 'connected', selection: 'group', groupId: group.groupId.trim() } as const;
    return resolveConnectedServiceSessionSelection({
        serviceId, binding,
        availability: { kind: 'known', accountGroupsEnabled: true, profileOptions, groupOptions: [group] },
    }).status === 'valid_selection' ? binding : null;
}

function supportsBrokeredAccounts(agentTargetKey: string | undefined, declarationContext: ProviderDeclarationContext | undefined) {
    // Native-only Agents have no broker application; Direct and personal material stay native.
    return !agentTargetKey || readAccountAgentBrokeredUse(agentTargetKey, declarationContext ?? { kind: 'account' }).kind === 'supported';
}

function readTeamAccountOptions(
    resource: TeamCredentialResourceCatalogEntryV1,
    serviceId: string,
    brokeredSupported: boolean,
    statuses: TeamCredentialResourceStatusByKey | undefined,
) {
    const resourceStatus = statuses?.get(`${resource.teamId}:${resource.id}`);
    const resourceCurrent = statuses === undefined || resourceStatus?.kind === 'current';
    const options = new Map<string, {
        selection: TeamResourceConnectedServiceSelectionV2;
        readiness: ReturnType<typeof readTeamCredentialDeliveryReadinessV1>;
        selectable: boolean;
    }>();
    for (const selection of resource.connectedServiceSelections) {
        if (selection.deliveryMode === 'brokered' ? !brokeredSupported
            : buildQualifiedPluginContributionKey(selection.disclosedMember.service) !== serviceId) continue;
        const id = createTeamResourceServiceOptionId(selection);
        if (options.has(id)) continue;
        const readiness = readTeamCredentialDeliveryReadinessV1(resource.readiness, selection.deliveryMode);
        options.set(id, { selection, readiness, selectable: resourceCurrent && readiness.kind === 'available' });
    }
    return { options, resourceStatus, resourceCurrent };
}

type ConnectedServiceShortcut = Readonly<{ serviceId: string; binding: ConnectedServiceBindingSelectionV2; label: string }>;

/** Gives the status line the first usable picker option, or hands off to the picker as soon as there are two. */
export function readConnectedServiceSignInShortcut(
    params: Pick<BuildNewSessionConnectedServicesSelectionListModelParams,
        'supportedServiceIds' | 'profileOptionsByServiceId' | 'groupOptionsByServiceId' | 'resolveServiceTitle'
        | 'teamCredentialResources' | 'teamCredentialDisplayNames' | 'teamCredentialResourceStatusByKey'
        | 'declarationContext' | 'translate'>
    & Readonly<{ agentTargetKey?: string }>,
): ConnectedServiceShortcut | 'choose' | null {
    let first: ConnectedServiceShortcut | null = null;
    const brokeredSupported = supportsBrokeredAccounts(params.agentTargetKey, params.declarationContext);
    for (const serviceId of params.supportedServiceIds) {
        const profiles = params.profileOptionsByServiceId[serviceId] ?? [];
        for (const profile of profiles) {
            const profileId = profile.profileId.trim();
            if (!profileId || !isConnectedServiceProfileOptionSelectable(profile)) continue;
            if (first) return 'choose';
            first = {
                serviceId, binding: { source: 'connected', selection: 'profile', profileId },
                label: formatConnectedAccountNameInline(presentProfile(profile, params.resolveServiceTitle(serviceId))),
            };
        }
        for (const group of params.groupOptionsByServiceId[serviceId] ?? []) {
            const binding = readPoolBinding(serviceId, group, profiles);
            if (!binding || (group.activeSharedSource && !isSharedPoolMemberAvailable(group.activeSharedSource, params.teamCredentialResources))) continue;
            if (first) return 'choose';
            first = { serviceId, binding, label: group.label.trim() || binding.groupId };
        }
        for (const resource of params.teamCredentialResources ?? []) {
            const presentation = resource.sourcePresentation;
            if (presentation?.kind !== 'connected_service' || buildQualifiedPluginContributionKey(presentation.service) !== serviceId) continue;
            const { options } = readTeamAccountOptions(resource, serviceId, brokeredSupported, params.teamCredentialResourceStatusByKey);
            for (const { selection, selectable } of options.values()) {
                if (!selectable) continue;
                if (first) return 'choose';
                first = {
                    serviceId, binding: selection,
                    label: params.teamCredentialDisplayNames?.[resource.id] ?? params.translate('common.unavailable'),
                };
            }
        }
    }
    return first;
}

export function buildNewSessionConnectedServicesSelectionListModel(
    params: BuildNewSessionConnectedServicesSelectionListModelParams,
): NewSessionConnectedServicesSelectionListModel {
    const brokeredSupported = supportsBrokeredAccounts(params.nativeRoute?.agentTargetKey, params.declarationContext);
    let firstSelectedOptionId: string | null = null;
    const optionAvailabilityById = new Map<string, ConnectedServicesSelectionOptionAvailabilityFact>();
    const markUnavailable = (optionId: string, unavailableReason: string) => {
        optionAvailabilityById.set(optionId, { availability: 'unavailable', unavailableReason });
    };
    const setupAccounts = params.accountChoice === 'session_setup';
    const guestSession = params.accountChoice === 'guest_session';
    const noChoiceLabel = params.translate(setupAccounts ? 'connectedServices.authModal.requesterAccountTitle'
        : guestSession ? 'connectedServices.authModal.automaticTitle' : 'connectedServices.authModal.nativeAuthTitle');
    const noChoiceSubtitle = guestSession ? undefined : params.translate(setupAccounts
        ? 'connectedServices.authModal.requesterAccountSubtitle' : 'connectedServices.authModal.nativeAuthSubtitle');
    const unavailableNativeSignInServiceIdSet = !setupAccounts && params.unavailableNativeSignInServiceIds?.length
        ? new Set(params.unavailableNativeSignInServiceIds)
        : null;
    const teamResourcesByServiceId = new Map<string, TeamCredentialResourceCatalogEntryV1[]>();
    const teamResourceByServiceAndId = new Map<string, TeamCredentialResourceCatalogEntryV1>();
    for (const resource of params.teamCredentialResources ?? []) {
        const presentation = resource.sourcePresentation;
        if (presentation?.kind !== 'connected_service') continue;
        const resourceServiceId = buildQualifiedPluginContributionKey(presentation.service);
        const bucket = teamResourcesByServiceId.get(resourceServiceId);
        if (bucket) bucket.push(resource);
        else teamResourcesByServiceId.set(resourceServiceId, [resource]);
        const compositeKey = `${resourceServiceId}\0${resource.id}`;
        if (!teamResourceByServiceAndId.has(compositeKey)) {
            teamResourceByServiceAndId.set(compositeKey, resource);
        }
    }
    const readAvailability = (
        input: Parameters<NonNullable<BuildNewSessionConnectedServicesSelectionListModelParams['resolveOptionAvailability']>>[0],
    ): ConnectedServicesSelectionOptionAvailability => {
        if (setupAccounts && input.binding.source === 'native') return {};
        if (input.binding.source === 'native' && unavailableNativeSignInServiceIdSet?.has(input.serviceId)) {
            return {
                disabled: true,
                availability: 'unavailable',
                subtitle: params.translate('connectedServices.diagnostics.status.provider_session_state_unavailable_for_resume'),
            };
        }
        return params.resolveOptionAvailability?.(input) ?? {};
    };
    const resolveAvailability = (input: Parameters<typeof readAvailability>[0]) => {
        const result = readAvailability(input);
        if (result.availability) {
            optionAvailabilityById.set(input.optionId, {
                availability: result.availability,
                unavailableReason: result.availability === 'unavailable'
                    ? result.subtitle ?? params.translate('common.unavailable') : null,
            });
        }
        return result;
    };
    // The route the Session actually runs through decides what reads selected. An applied Team route outranks
    // any retained binding (and the native row), whether or not the Agent supplied a native descriptor.
    const teamRouteApplied = params.appliedTeamRoute !== undefined;
    const bindingsActive = (setupAccounts || params.nativeRoute?.active !== false) && !teamRouteApplied;
    const sections: SelectionListSectionDescriptor[] = params.supportedServiceIds.map((serviceId) => {
        const serviceTitle = params.resolveServiceTitle(serviceId);
        const serviceOptions = setupAccounts ? [] : params.profileOptionsByServiceId[serviceId] ?? [];
        const groupOptions = setupAccounts ? [] : params.groupOptionsByServiceId[serviceId] ?? [];
        const connectedProfiles = serviceOptions.filter(isConnectedServiceProfileOptionSelectable);
        const profileById = new Map(serviceOptions.map(option => [option.profileId.trim(), option]));
        const usageMember = (profileId: string): PoolMemberUsageInput => ({
            accountId: profileId,
            enabled: true,
            credentialStatus: profileById.get(profileId)?.status,
            meters: params.quotaSnapshotsByKey?.[connectedServiceProfileKey({ serviceId, profileId })]?.meters ?? null,
        });
        const now = Date.now();
        const formatUsageSubtitle = (usage: PoolUsage): string | undefined => {
            return usage.windows.map(window => {
                const reset = formatResetCountdown(now, window.resetsAt, ACCOUNT_BLOCK_GAUGE_LABEL_FORMATTER);
                const percent = `${window.remainingPct}%`;
                return `${window.label} · ${reset
                    ? ACCOUNT_BLOCK_GAUGE_LABEL_FORMATTER.remainingWithReset({ percent, reset })
                    : ACCOUNT_BLOCK_GAUGE_LABEL_FORMATTER.remaining({ percent })}`;
            }).join(' · ') || undefined;
        };
        const usageSubtitle = (profileIds: readonly string[]) => formatUsageSubtitle(derivePoolUsage({ members: profileIds.map(usageMember), now }));
        const needsReauthProfiles = serviceOptions.filter((option) => !isConnectedServiceProfileOptionSelectable(option));
        const connectedProfileById = new Map<string, ConnectedServicesProfileOption>();
        for (const option of connectedProfiles) {
            const trimmedId = option.profileId.trim();
            if (!connectedProfileById.has(trimmedId)) connectedProfileById.set(trimmedId, option);
        }
        const binding = params.bindingsByServiceId[serviceId];
        const profileResolution = binding?.source === 'connected' && binding.selection !== 'group'
            && (params.allowDefaultProfileFallback !== false || binding.profileId?.trim())
            ? resolveConnectedServiceSessionSelection({
                serviceId,
                binding,
                availability: { kind: 'known', accountGroupsEnabled: true, profileOptions: connectedProfiles, groupOptions },
                defaultProfileByServiceId: params.defaultProfileIdByServiceId,
            })
            : null;
        const selectedProfileId = profileResolution && profileResolution.status !== 'no_selection'
            && profileResolution.selection.selection === 'profile'
            ? profileResolution.selection.profileId
            : null;
        const options: SelectionListOption[] = [];
        let usesConnectedGroup = false;
        let usesTeamResource = binding?.source === 'team_resource';
        let renderedSelectedTeamResource = false;

        for (const group of groupOptions) {
            const optionBinding = readPoolBinding(serviceId, group, connectedProfiles);
            if (!optionBinding) continue;
            const groupId = optionBinding.groupId;
            const activeProfileId = group.activeProfileId?.trim() ?? '';
            const selected = bindingsActive && binding?.source === 'connected'
                && binding.selection === 'group'
                && binding.groupId === groupId;
            const optionId = createConnectedServiceGroupOptionId(serviceId, groupId);
            const availability = resolveAvailability({
                serviceId,
                optionId,
                binding: optionBinding,
            });
            if (selected && firstSelectedOptionId === null) firstSelectedOptionId = optionId;
            if (selected) usesConnectedGroup = true;
            const label = group.label.trim() || groupId;
            const activeProfile = connectedProfileById.get(activeProfileId) ?? null;
            const summary = projectPoolUsage({ now, quotaLimitSelection: group.quotaLimitSelection,
                members: (group.memberProfileIds ?? []).map(profileId => {
                    const key = connectedServiceProfileKey({ serviceId, profileId });
                    return { accountId: profileId, enabled: true, credentialStatus: profileById.get(profileId)?.status,
                        snapshot: params.quotaSnapshotsByKey?.[key] ?? null, failed: Boolean(params.quotaErrorsByKey?.[key]) };
                }) });
            const sharedSource = group.activeSharedSource;
            const sharedResource = sharedSource && teamResourceByServiceAndId.get(`${serviceId}\0${sharedSource.resourceId}`);
            const memberSubtitle = sharedSource
                ? joinHappierFacts(
                    params.translate('connectedServices.detail.groups.activeMember', {
                        profileId: params.teamCredentialDisplayNames?.[sharedSource.resourceId] || params.translate('teams.credentials.sharedWithYou'),
                    }),
                    sharedResource?.teamId === sharedSource.teamId ? resourceSharerLabel(sharedResource) : null,
                )
                : resolveGroupSubtitle({ serviceTitle, activeProfile, translate: params.translate });
            const subtitle = [memberSubtitle, availability.subtitle, formatUsageSubtitle(summary.usage)].filter(Boolean).join(' · ');
            options.push({
                id: optionId,
                label,
                subtitle,
                subtitleContent: params.renderPoolFreshness && summary.freshness.asOf !== null
                    ? () => params.renderPoolFreshness!(summary.freshness, subtitle, serviceTitle) : undefined,
                accessibilityLabel: resolveServiceOptionAccessibilityLabel({ serviceTitle, optionLabel: joinHappierFacts(label, memberSubtitle, availability.subtitle) }),
                icon: params.renderRowIcon({
                    kind: 'group',
                    variant: availability.disabled || (!group.activeSharedSource && activeProfile?.status !== 'connected') ? 'warning' : 'default',
                }),
                selected,
                disabled: availability.disabled === true,
                onSelect: () => params.setBindingForService(serviceId, optionBinding),
            });
        }

        for (const resource of teamResourcesByServiceId.get(serviceId) ?? []) {
            // An unavailable resource keeps its row: hiding it would also hide
            // a current selection and leave the person without the Home's
            // recovery instruction. Only the Home's recovery is presented here;
            // repair authority is decided again by the destination it names.
            const { options: teamOptions, resourceCurrent, resourceStatus } = readTeamAccountOptions(
                resource, serviceId, brokeredSupported, params.teamCredentialResourceStatusByKey,
            );
            const appliedRoute = params.appliedTeamRoute;
            const appliedMode = appliedRoute?.teamId === resource.teamId && appliedRoute.resourceId === resource.id
                ? appliedRoute.deliveryMode
                : undefined;
            let appliedOptionId: string | undefined;
            if (appliedMode) {
                if (binding?.source === 'team_resource' && binding.resourceId === resource.id && binding.deliveryMode === appliedMode) {
                    appliedOptionId = createTeamResourceServiceOptionId(binding);
                } else {
                    const routeOptionIds = [...teamOptions].filter(([, option]) => option.selection.deliveryMode === appliedMode);
                    if (routeOptionIds.length === 1) appliedOptionId = routeOptionIds[0]?.[0];
                }
            }

            for (const [optionId, { selection, readiness, selectable }] of teamOptions) {
                const recovery = selectable
                    ? null
                    : resourceCurrent
                        ? teamCredentialRecoveryPresentation(resource.recoveryAction, { isSourceCustodian: false })
                        : { destination: 'retry' as const, labelKey: 'teams.unavailable.retry' as const };
                const matchesBinding = binding?.source === 'team_resource'
                    && areTeamResourceConnectedServiceSelectionsEqual(binding, selection);
                const selected = optionId === appliedOptionId || (bindingsActive && matchesBinding);
                if (selected && firstSelectedOptionId === null) firstSelectedOptionId = optionId;
                if (selected) usesTeamResource = true;
                if (matchesBinding) renderedSelectedTeamResource = true;
                // Recovery navigates to the Home's repair; it does not switch this Session.
                const availability: ConnectedServicesSelectionOptionAvailability = selectable ? resolveAvailability({
                    serviceId,
                    optionId,
                    binding: selection,
                }) : {};
                const teamName = resource.teamId === null ? null : params.teamNameById?.[resource.teamId]?.trim();
                const sharer = resourceSharerLabel(resource);
                if (!selectable) markUnavailable(optionId, resourceShortUnavailableLabel(readiness, resourceStatus));
                // What choosing this row means, said here because nothing asks again afterwards.
                const consequence = selectable ? describeTeamCredentialSelectionConsequence(
                    projectTeamCredentialSelectionConsequence(resource, selection.deliveryMode, params.directDelivery),
                    params.translate,
                ) : null;
                // Unusable: a few words and the step this viewer can take; the row press opens that recovery.
                const subtitle = [(selectable
                    ? joinHappierFacts(teamName, sharer, params.translate(selection.deliveryMode === 'brokered'
                        ? 'teams.credentials.delivery.brokered'
                        : 'teams.credentials.delivery.direct'))
                    : joinHappierFacts(teamName, sharer, resourceShortUnavailableLabel(readiness, resourceStatus),
                        recovery === null ? null : recoveryShortLabel(recovery))), availability.subtitle, consequence,
                ].filter(Boolean).join('\n\n');
                options.push({
                    id: optionId,
                    label: params.teamCredentialDisplayNames?.[resource.id] ?? params.translate('common.unavailable'),
                    subtitle,
                    subtitleLines: consequence ? 0 : undefined,
                    accessibilityLabel: [params.teamCredentialDisplayNames?.[resource.id] ?? params.translate('common.unavailable'), subtitle].join(', '),
                    icon: params.renderRowIcon({ kind: 'team', variant: selectable && !availability.disabled ? 'default' : 'warning' }),
                    selected,
                    disabled: availability.disabled === true || (!selectable && !params.onRecoverTeamCredentialResource),
                    onSelect: selectable
                        ? () => params.setBindingForService(serviceId, selection)
                        : () => params.onRecoverTeamCredentialResource?.(resource),
                });
            }
        }

        if (binding?.source === 'team_resource' && !renderedSelectedTeamResource) {
            const optionId = createTeamResourceServiceOptionId(binding);
            if (bindingsActive && firstSelectedOptionId === null) firstSelectedOptionId = optionId;
            const retainedResource = teamResourceByServiceAndId.get(`${serviceId}\0${binding.resourceId}`);
            const retainedReadiness = retainedResource
                ? readTeamCredentialDeliveryReadinessV1(retainedResource.readiness, binding.deliveryMode) : null;
            const retainedRecovery = retainedResource && retainedReadiness?.kind === 'available'
                ? (params.teamCredentialResourceStatusByKey === undefined
                    || (params.teamCredentialResourceStatusByKey.get(`${retainedResource.teamId}:${retainedResource.id}`)?.kind === 'current')
                    ? null
                    : { destination: 'retry' as const, labelKey: 'teams.unavailable.retry' as const })
                : teamCredentialRecoveryPresentation(retainedResource?.recoveryAction, { isSourceCustodian: false });
            const retainedStatus = retainedResource
                ? params.teamCredentialResourceStatusByKey?.get(`${retainedResource.teamId}:${retainedResource.id}`)
                : undefined;
            markUnavailable(optionId, retainedReadiness
                ? resourceShortUnavailableLabel(retainedReadiness, retainedStatus)
                : params.translate('common.unavailable'));
            const retainedTeamName = retainedResource?.teamId != null
                ? params.teamNameById?.[retainedResource.teamId]?.trim()
                : undefined;
            options.push({
                id: optionId,
                label: params.teamCredentialDisplayNames?.[binding.resourceId] ?? params.translate('common.unavailable'),
                subtitle: retainedReadiness
                    ? joinHappierFacts(
                        retainedTeamName,
                        retainedResource ? resourceSharerLabel(retainedResource) : null,
                        resourceShortUnavailableLabel(retainedReadiness, retainedStatus),
                        retainedRecovery === null ? null : recoveryShortLabel(retainedRecovery),
                    )
                    : params.translate('common.unavailable'),
                icon: params.renderRowIcon({ kind: 'team', variant: 'warning' }),
                selected: bindingsActive,
                disabled: retainedResource === undefined
                    || retainedRecovery === null
                    || !params.onRecoverTeamCredentialResource,
                onSelect: retainedResource && retainedRecovery
                    ? () => params.onRecoverTeamCredentialResource?.(retainedResource)
                    : () => undefined,
            });
        }

        for (const option of connectedProfiles) {
            const profileId = option.profileId.trim();
            if (!profileId) continue;
            const optionId = createConnectedServiceOptionId(serviceId, profileId);
            const selected = bindingsActive && selectedProfileId === profileId;
            const optionBinding = { source: 'connected', selection: 'profile', profileId } satisfies ConnectedServiceBindingSelectionV2;
            const availability = resolveAvailability({
                serviceId,
                optionId,
                binding: optionBinding,
            });
            if (selected && firstSelectedOptionId === null) firstSelectedOptionId = optionId;
            const name = presentProfile(option, serviceTitle);
            const label = name.primaryLabel;
            const profileKey = connectedServiceProfileKey({ serviceId, profileId });
            const usage = usageSubtitle([profileId]);
            const staleSince = usage
                ? presentConnectedServiceQuotaFreshness(params.quotaSnapshotsByKey?.[profileKey], now).staleSince
                : null;
            const usageAsOf = staleSince === null ? null : params.translate('settingsOverview.asOf', { time: formatAsOfTime(staleSince) });
            const pace = params.quotaPaceReadingsByKey?.[profileKey];
            const unused = pace ? projectUsageAccountUnusedAllowance(pace, now) : undefined;
            const allowance = unused && unused.unusedFraction > 0
                ? params.translate('usage.board.coach.pickerUnusedAllowance', {
                    share: formatUsageSharePercent(unused.unusedFraction),
                    day: formatWithCachedDateTimeFormatter(unused.resetAtMs, undefined, { weekday: 'short' }),
                })
                : undefined;

            options.push({
                id: optionId,
                label,
                subtitle: [name.identityLabel, availability.subtitle, joinHappierFacts(usage, usageAsOf), allowance].filter(Boolean).join(' · ') || undefined,
                accessibilityLabel: resolveServiceOptionAccessibilityLabel({ serviceTitle, optionLabel: joinHappierFacts(label, name.identityLabel, availability.subtitle, allowance) }),
                icon: params.renderRowIcon({ kind: 'account', variant: availability.disabled ? 'warning' : 'default' }),
                selected,
                disabled: availability.disabled === true,
                onSelect: () => params.setBindingForService(serviceId, optionBinding),
            });
        }

        for (const option of needsReauthProfiles) {
            const profileId = option.profileId.trim();
            if (!profileId) continue;
            const service = parseQualifiedPluginContributionKey(serviceId);
            const signedOut = presentConnectedAccountSignedOut({ authenticationModeId: option.authenticationModeId, ...(service ? { ref: { service } } : {}) });
            // A kept sign-in that no longer exists says so whatever kinds the Agent takes, and opens its account.
            const unsupportedKind = option.status === 'unsupported_kind' && !signedOut.retired;
            const name = presentProfile(option, serviceTitle);
            const label = name.primaryLabel;
            const optionId = createReauthServiceOptionId(serviceId, profileId);
            const selected = bindingsActive && selectedProfileId === profileId;
            if (selected && firstSelectedOptionId === null) firstSelectedOptionId = optionId;
            markUnavailable(optionId, unsupportedKind
                ? params.translate(option.unsupportedSubtitleKey ?? 'connectedServices.defaultAuth.warning.connected_service_unsupported')
                : signedOut.state);
            options.push({
                id: optionId,
                label,
                subtitle: unsupportedKind
                    ? params.translate(option.unsupportedSubtitleKey ?? 'connectedServices.defaultAuth.warning.connected_service_unsupported')
                    : joinHappierFacts(name.identityLabel, signedOut.phrase),
                accessibilityLabel: resolveServiceOptionAccessibilityLabel({ serviceTitle, optionLabel: joinHappierFacts(label, name.identityLabel) }),
                icon: params.renderRowIcon({ kind: 'account', variant: 'warning' }),
                selected,
                onSelect: unsupportedKind
                    ? (event) => params.onOpenSettings(serviceId, resolvePressTriggerAnchor(event))
                    : params.onReconnectProfile
                    ? (event) => params.onReconnectProfile?.(serviceId, profileId, resolvePressTriggerAnchor(event))
                    : (event) => params.onOpenSettings(serviceId, resolvePressTriggerAnchor(event)),
            });
        }

        if (params.includeNativeAuthOption !== false && (setupAccounts || !params.nativeRoute)) {
            const nativeOptionId = createNativeServiceOptionId(serviceId);
            const nativeSelected = params.bindingsKnown !== false && !teamRouteApplied && !selectedProfileId && !usesConnectedGroup && !usesTeamResource;
            const nativeBinding = { source: 'native' } satisfies ConnectedServiceBindingSelectionV2;
            const nativeAvailability = resolveAvailability({
                serviceId,
                optionId: nativeOptionId,
                binding: nativeBinding,
            });
            if (nativeSelected && firstSelectedOptionId === null) firstSelectedOptionId = nativeOptionId;
            options.push({
                id: nativeOptionId,
                label: noChoiceLabel,
                subtitle: nativeAvailability.subtitle ?? noChoiceSubtitle,
                accessibilityLabel: resolveServiceOptionAccessibilityLabel({ serviceTitle, optionLabel: joinHappierFacts(noChoiceLabel, nativeAvailability.subtitle) }),
                icon: params.renderRowIcon({ kind: 'native', variant: nativeAvailability.disabled ? 'warning' : 'default' }),
                selected: nativeSelected,
                disabled: nativeAvailability.disabled === true,
                onSelect: () => params.setBindingForService(serviceId, nativeBinding),
            });
        }

        if (!setupAccounts && serviceOptions.length === 0) {
            const connectLabel = params.translate('connectedServices.authModal.notConnectedTitle');
            options.push({
                id: createConnectServiceOptionId(serviceId),
                label: connectLabel,
                subtitle: params.translate('connectedServices.authModal.notConnectedSubtitle'),
                accessibilityLabel: resolveServiceOptionAccessibilityLabel({ serviceTitle, optionLabel: connectLabel }),
                icon: params.renderSettingsIcon(),
                onSelect: (event) => params.onOpenSettings(serviceId, resolvePressTriggerAnchor(event)),
            });
        }

        // Usable rows first, each group in its built order (Array#sort is stable).
        const unusable = (option: SelectionListOption) => isOptionUnavailable(option, optionAvailabilityById);
        return {
            kind: 'static',
            id: `connected-service:${serviceId}`,
            title: serviceTitle,
            options: [...options].sort((left, right) => Number(unusable(left)) - Number(unusable(right))),
        };
    });

    if (!setupAccounts && params.nativeRoute && params.includeNativeAuthOption !== false) {
        const route = params.nativeRoute;
        const activateNative = route.onBrowse ?? route.onSelect;
        // A member leaving a shared credential needs their own connection before browsing its models.
        // Keep ordinary Machine-native browsing unchanged; it does not require a Connected Account.
        const connectServiceId = params.supportedServiceIds.find(serviceId => (
            (params.appliedTeamRoute !== undefined || params.bindingsByServiceId[serviceId]?.source === 'team_resource')
            && !(params.profileOptionsByServiceId[serviceId] ?? []).some(isConnectedServiceProfileOptionSelectable)
        ));
        const unavailable = params.supportedServiceIds.map(serviceId => readAvailability({
            serviceId, optionId: createNativeServiceOptionId(serviceId), binding: { source: 'native' },
        })).find(availability => availability.disabled);
        const selected = route.active && params.bindingsKnown !== false && params.supportedServiceIds.every(serviceId => (
            !params.bindingsByServiceId[serviceId] || params.bindingsByServiceId[serviceId]?.source === 'native'
        ));
        const id = `route-source:native:${encodeURIComponent(route.agentTargetKey)}`;
        if (unavailable?.availability) optionAvailabilityById.set(id, {
            availability: unavailable.availability,
            unavailableReason: unavailable.availability === 'unavailable'
                ? unavailable.subtitle ?? params.translate('common.unavailable') : null,
        });
        if (selected) firstSelectedOptionId = id;
        sections.unshift({
            kind: 'static',
            id: `route-sources:native:${encodeURIComponent(route.agentTargetKey)}`,
            options: [{
                id,
                label: noChoiceLabel,
                accessibilityLabel: joinHappierFacts(noChoiceLabel, unavailable?.subtitle),
                subtitle: unavailable?.subtitle ?? noChoiceSubtitle,
                icon: params.renderRowIcon({ kind: 'native' }),
                selected,
                ...(route.onBrowse ? { rightAccessory: params.renderBrowseMark() } : {}),
                disabled: (!connectServiceId && !activateNative) || unavailable?.disabled === true,
                onSelect: connectServiceId
                    ? event => params.onOpenSettings(connectServiceId, resolvePressTriggerAnchor(event))
                    : activateNative,
            }],
        });
    }

    return {
        rootStep: {
            id: 'new-session-connected-services-root',
            title: params.translate('connectedServices.title'),
            sections,
        },
        selectedOptionId: firstSelectedOptionId,
        optionAvailabilityById: new Map(sections.flatMap(section => section.kind === 'static' ? section.options : [])
            .map(option => [option.id, optionAvailabilityById.get(option.id)
                ?? (option.disabled
                    ? { availability: 'unavailable', unavailableReason: option.subtitle ?? params.translate('common.unavailable') }
                    : { availability: 'available', unavailableReason: null })] as const)),
    };
}

function isOptionUnavailable(
    option: SelectionListOption,
    availabilityById: ReadonlyMap<string, ConnectedServicesSelectionOptionAvailabilityFact>,
): boolean {
    const fact = availabilityById.get(option.id);
    return fact ? fact.availability === 'unavailable' : option.disabled === true;
}

/** Runs through's unavailable sources in one group last; session switch restrictions stay with healthy sources. */
export function foldUnavailableSelectionRows(
    sections: readonly SelectionListSectionDescriptor[],
    optionAvailabilityById: ReadonlyMap<string, ConnectedServicesSelectionOptionAvailabilityFact>,
    title: string,
): SelectionListSectionDescriptor[] {
    type StaticSection = Extract<SelectionListSectionDescriptor, { kind: 'static' }>;
    const dynamic = sections.filter((section) => section.kind !== 'static');
    return [...dynamic, ...foldUnavailableRows<SelectionListOption, StaticSection>({
        sections: sections.filter((section): section is StaticSection => section.kind === 'static'),
        isUnavailable: (option) => isOptionUnavailable(option, optionAvailabilityById),
        group: (options, groupTitle) => ({ kind: 'static', id: 'unavailable', title: groupTitle, options, collapsible: true }),
        title,
    })];
}
