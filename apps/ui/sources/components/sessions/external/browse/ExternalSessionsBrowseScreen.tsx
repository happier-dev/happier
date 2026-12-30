import * as React from 'react';
import { EXTERNAL_SESSION_CANDIDATE_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { openChatWithFindSeed } from '@/components/appShell/panes/fileFindSeedHandoff';
import { View } from 'react-native';
import { readExternalSessionsSettingsV1 } from '@happier-dev/protocol/sessions/external/followLifecycleV1';
import type { AccountProfile } from '@happier-dev/protocol/account/profile';
import { ExternalSessionCandidateDeleteResponseSchema, type ExternalSessionsAgentId, type ExternalSessionsSource } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useOptionalAppPaneContext } from '@/components/appShell/panes/AppPaneProvider';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { StyleSheet } from 'react-native-unistyles';

import {
    resolveAgentCatalogProjection,
    type ResolvedAgentCatalogEntry,
} from '@/agents/backendCatalog/agentCatalogProjection';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { AgentCatalogIdentityIcon } from '@/agents/presentation/AgentCatalogIdentityIcon';
import { useMachineAdministrationTargetFilter } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { resolveHomeDisplayNameForServerIdentity } from '@/components/settings/server/homeDisplayName';
import { AppHeaderCloseButton } from '@/components/navigation/AppHeaderCloseButton';
import type { SelectionListFilter } from '@/components/ui/selectionList';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { PopoverScope } from '@/components/ui/popover';
import { Modal } from '@/modal';
import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import { storage, useSetting } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import {
    useMachinePresenceSummary,
    type MachinePresenceSummary,
} from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import {
    machineAdministrationTargetsEqual,
    readMachineAdministrationCandidateName,
} from '@/sync/domains/machines/administration/targetSelection';
import { useMachineAdministrationTargetSelection } from '@/sync/domains/machines/administration/useTargetSelection';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileForPortableIdentity } from '@/sync/domains/server/serverProfiles';
import { useProfile, useActiveServerAccountScope, useMachineListForServerSelection, useServerScopedMachine } from '@/sync/store/hooks';
import { useSettingActionWriter } from '@/components/settings/catalog/useSettingActionWriter';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { selectConnectedMetadataLabels, useConnectedMetadataCatalog } from '@/hooks/server/connectedServices/useConnectedMetadataCatalog';
import type { Theme } from '@/theme';
import { t } from '@/text';

import { getPreferredExternalSessionBrowseProviderId } from './getPreferredExternalSessionBrowseProviderId';
import { EXTERNAL_SESSION_BROWSE_PROJECTION_SECTIONS, useExternalSessionBrowseSettings } from './useExternalSessionBrowseSettings';
import {
    listExternalSessionBrowseProviderIds,
    resolveExternalSessionBrowseSourceOption,
    resolveExternalSessionBrowseSourceOptions,
    resolveExternalSessionBrowseContentSearchCapability,
} from './resolveExternalSessionBrowseSourceOptions';
import {
    ExternalSessionBrowseCandidatesList,
    type ExternalSessionBrowseScope,
} from './ExternalSessionBrowseCandidatesList';
import { cancelExternalSessionCandidateOpen, openExternalSessionCandidate, type ExternalSessionCandidateOpenState } from './openExternalSessionCandidate';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import {
    readExternalSessionBrowseCandidateKey,
    readExternalSessionBrowseCandidatePath,
    useExternalSessionBrowseCandidates,
    type ExternalSessionBrowseCandidate,
} from './useExternalSessionBrowseCandidates';
import {
    resolveExternalSessionBrowseRpcErrorMessage,
    resolveExternalSessionBrowseThrownErrorMessage,
} from './externalSessionBrowseErrorPresentation';
import { readDisplayedMachineName } from '@/utils/sessions/machineDisplayNames';
import { useDeviceType } from '@/utils/platform/responsive';
import { usePhoneDestinationBack } from '@/components/ui/layout/usePageBackControl';
import { NavigationBackChromeProvider } from '@/components/ui/layout/NavigationBackChrome';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { PageColumnProvider } from '@/components/ui/lists/listPresentation';
import { FloatingChromeClearedFrame } from '@/components/ui/layout/FloatingChromeClearedFrame';
import { useDestinationInstanceKey } from '@/components/appShell/workspace/destinationInstanceContext';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { useConversationSearch } from '@/sync/domains/search/useConversationSearch';
import { hasConversationSearchScanFallback, isConversationSearchOnDemandOff } from '@/sync/domains/search/searchConversations';
import { useMemorySearchProvider } from '@/sync/domains/memory/useMemorySearchProvider';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { parseExternalSessionsSourceForDeclaration, resolveExternalSessionsSourceKeyForDeclaration } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { describeConversationSearchCoverage } from '@/components/appShell/search/conversationSearchCoverage';
import { projectConversationSearchCandidates } from './projectConversationSearchCandidates';

type ExternalSessionBrowseProviderId = ExternalSessionsAgentId;
type AppTheme = Theme;

const EXTERNAL_SESSION_BROWSE_SEARCH_DEBOUNCE_MS = 250;
const executeCandidateDelete = createFrontDoorActionExecute();
const EMPTY_BROWSE_CANDIDATES: readonly ExternalSessionBrowseCandidate[] = [];

export type ExternalSessionsBrowseScopeLock = Readonly<{
    machineId: string;
    serverId?: string | null;
    providerId: ExternalSessionsAgentId;
    source: ExternalSessionsSource;
}>;

export type ExternalSessionsBrowseInteraction = 'openSession' | 'pickRemoteSessionId';

const browseSourceProfileKeys = ['connectedServicesV2', 'connectedAccountsV4'] as const;
const selectBrowseSourceProfile = (profile: AccountProfile) => ({
    connectedServicesV2: profile.connectedServicesV2,
    connectedAccountsV4: profile.connectedAccountsV4,
});

const stylesheet = StyleSheet.create((theme: AppTheme) => ({
    root: {
        flex: 1,
        minHeight: 0,
    },
    // The ⋯ menu and close trail the search band, as in Search / ⌘K: the band is the top of the card.
    bandTrailing: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
}));

const EMPTY_MACHINE_FIELD_DEMAND = Object.freeze({
    machineIds: Object.freeze([] as readonly string[]),
    fields: Object.freeze([] as const),
});

function areSelectedMachinePresenceFactsEqual(
    left: MachinePresenceSummary,
    right: MachinePresenceSummary,
): boolean {
    return (left.reachability === 'unreachable') === (right.reachability === 'unreachable')
        && left.homeDir === right.homeDir;
}

export const ExternalSessionsBrowseScreen = React.memo((props: Readonly<{
    interaction?: ExternalSessionsBrowseInteraction;
    lockScope?: ExternalSessionsBrowseScopeLock | null;
    /** Ephemeral intent handed from Search; query text is never placed in the route. */
    initialSearchTarget?: 'metadata' | 'content';
    initialSearchQuery?: string;
    /** Explicit Search authority for the locked Show flow; otherwise use the active Account. */
    accountLifetime?: ServerAccountScopeLifetime;
    onPickRemoteSessionId?: (remoteSessionId: string) => void;
    onRequestClose?: () => void;
    /** The route supplies a page heading. Modal and picker hosts name themselves. */
    page?: boolean;
    /**
     * Put a close button in the search band, for a host with no chrome of its own (the web modal
     * route). Without it the host owns close (native header, card modal, Escape).
     */
    closeButton?: boolean;
}>) => {
    const interaction: ExternalSessionsBrowseInteraction = props.interaction ?? 'openSession';
    const lockScope = props.lockScope ?? null;
    const locked = Boolean(lockScope);
    const router = useRouter();
    const phone = useDeviceType() === 'phone';
    // Hosted as a workspace destination (a phone's More), the page has no tab bar and no navigator header: its
    // Back is the way out. A navigator screen (the native modal, the new-session picker) has a header whose × or
    // Back already does it, and the web modal and wide hosts own close.
    const hostedDestination = useDestinationInstanceKey() !== null;
    const destinationBack = usePhoneDestinationBack('external-sessions-browse:back');
    const phoneBack = hostedDestination && !props.closeButton ? destinationBack : null;
    const paneContext = useOptionalAppPaneContext(value => ({
        fileFindSeedHandoff: value.fileFindSeedHandoff,
        fileFindSeedAccountBindings: value.fileFindSeedAccountBindings,
    }));
    const styles = stylesheet;
    const profile = useProfile(selectBrowseSourceProfile, browseSourceProfileKeys);
    const profileScope = useActiveServerAccountScope();
    const expectedSettingsScope = useAccountSettingsScope();
    const writeSetting = useSettingActionWriter();
    const backendEnabledByTargetKey = useSetting('backendEnabledByTargetKey');
    const labelsByKey = useConnectedMetadataCatalog(props.accountLifetime
        ? props.accountLifetime.isCurrent() ? props.accountLifetime.scope : null : undefined, selectConnectedMetadataLabels);
    const activeServerId = useActiveServerSnapshot().serverId;
    const rawExternalSessionsSettings = useSetting('externalSessionsSettingsV1');
    const externalSessionsSettings = React.useMemo(
        () => readExternalSessionsSettingsV1(rawExternalSessionsSettings),
        [rawExternalSessionsSettings],
    );
    const autoLinkMutationPendingRef = React.useRef(false);
    const candidateOpenStateRef = React.useRef<ExternalSessionCandidateOpenState>({ requestToken: 0, linkingCandidateKey: null });
    const presentationActive = useLayoutPresentationActive();
    const deleteControllerRef = React.useRef<AbortController | null>(null);
    const [autoLinkMutationPending, setAutoLinkMutationPending] = React.useState(false);
    const [daemonProjectionRefreshKey, setDaemonProjectionRefreshKey] = React.useState(0);
    const administrationTargetSelection = useMachineAdministrationTargetSelection(
        MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.externalSessions,
        { allowSoleCandidate: !lockScope },
    );
    // The portable selection keeps the retained listing's identity while its Machine is away.
    // Execution admission is resolved separately when an operation actually needs the Machine.
    const targetState = administrationTargetSelection.state;
    const selectedAdministrationTarget = !lockScope && (targetState.kind === 'online' || targetState.kind === 'offline')
        ? administrationTargetSelection.selectedTarget
        : null;
    const selectedAdministrationHome = selectedAdministrationTarget
        ? resolveServerProfileForPortableIdentity(selectedAdministrationTarget.serverIdentityId)
        : null;
    const effectiveSelectedMachineId = lockScope?.machineId
        ?? (selectedAdministrationHome?.kind === 'resolved' ? selectedAdministrationTarget?.machineId ?? null : null);
    const effectiveSelectedServerId = lockScope?.serverId
        ?? (selectedAdministrationHome?.kind === 'resolved' ? selectedAdministrationHome.profile.id : null);
    const lockedSettingsScopeMatches = props.accountLifetime
        ? areServerAccountScopesEqual(expectedSettingsScope, props.accountLifetime.scope)
        : !lockScope?.serverId || areServerProfileIdentifiersEquivalent(lockScope.serverId, expectedSettingsScope?.serverId);
    const lockedProfileScopeMatches = props.accountLifetime
        ? areServerAccountScopesEqual(profileScope, props.accountLifetime.scope)
        : !lockScope?.serverId || areServerProfileIdentifiersEquivalent(lockScope.serverId, activeServerId);
    const accountSettingsTargetAvailable = lockScope
        ? lockedSettingsScopeMatches
        : administrationTargetSelection.selectedTargetServerMatchesActiveAccount;
    const resolveCurrentOperationTarget = React.useCallback((): Readonly<{
        machineId: string;
        serverId: string | null;
    }> | null => {
        if (props.accountLifetime?.isCurrent() === false) return null;
        if (lockScope) {
            return { machineId: lockScope.machineId, serverId: lockScope.serverId ?? null };
        }
        const resolved = administrationTargetSelection.resolveExecutionTarget();
        if (!selectedAdministrationTarget || !resolved
            || !machineAdministrationTargetsEqual(selectedAdministrationTarget, resolved.target)) return null;
        return { machineId: resolved.machine.id, serverId: resolved.serverId };
    }, [administrationTargetSelection, lockScope, props.accountLifetime, selectedAdministrationTarget]);
    const daemonMergedProjection = useDaemonMergedProjectionInputs({
        machineId: effectiveSelectedMachineId,
        serverId: effectiveSelectedServerId,
        enabled: presentationActive && effectiveSelectedMachineId !== null,
        refreshKey: daemonProjectionRefreshKey,
        sections: EXTERNAL_SESSION_BROWSE_PROJECTION_SECTIONS,
        retainInputsAcrossScopeChange: true,
    });
    const daemonMergedProjectionInputs = daemonMergedProjection.inputs;
    const daemonMergedProjectionReady = daemonMergedProjection.phase === 'ready';
    const browseProviderIds = React.useMemo(
        () => listExternalSessionBrowseProviderIds({
            projection: daemonMergedProjectionInputs?.pluginProjectionV2,
            machineId: effectiveSelectedMachineId,
            interaction,
        }),
        [daemonMergedProjectionInputs?.pluginProjectionV2, effectiveSelectedMachineId, interaction],
    );
    const providers = React.useMemo<ReadonlyArray<Readonly<{
        id: ExternalSessionBrowseProviderId;
        label: string;
        entry: ResolvedAgentCatalogEntry;
    }>>>(
        () => browseProviderIds.map((providerId) => {
            const projection = resolveAgentCatalogProjection(providerId, {
                enabledAgentIds: browseProviderIds,
                backendEnabledByTargetKey,
                mergedProviderProjectionById: daemonMergedProjectionInputs?.mergedProviderProjectionById ?? null,
                mergedBackendProjectionById: daemonMergedProjectionInputs?.mergedBackendProjectionById ?? null,
            });
            return {
                id: providerId,
                label: projection.title,
                entry: projection,
            };
        }),
        [
            browseProviderIds,
            daemonMergedProjectionInputs?.mergedBackendProjectionById,
            daemonMergedProjectionInputs?.mergedProviderProjectionById,
            backendEnabledByTargetKey,
        ],
    );
    const providerIds = React.useMemo<readonly ExternalSessionBrowseProviderId[]>(() => providers.map((provider) => provider.id), [providers]);
    const [preferredProviderId, setPreferredProviderId] = React.useState<ExternalSessionBrowseProviderId | null>(null);
    const selectedProviderId = lockScope?.providerId ?? getPreferredExternalSessionBrowseProviderId(providerIds, preferredProviderId);
    const { settings, settingsPending } = useExternalSessionBrowseSettings({
        agentId: lockScope ? null : selectedProviderId,
        machineId: effectiveSelectedMachineId,
        serverId: effectiveSelectedServerId,
        projectionInputs: daemonMergedProjectionInputs,
    });
    const agentSettings = React.useMemo(() => ({ ...settings, backendEnabledByTargetKey }), [settings, backendEnabledByTargetKey]);
    const sourceOptions = React.useMemo(() => {
        if (lockScope) {
            const resolvedOption = resolveExternalSessionBrowseSourceOption({
                accountScope: props.accountLifetime?.scope,
                providerId: lockScope.providerId,
                machineId: effectiveSelectedMachineId,
                profile: lockedProfileScopeMatches ? profile : null,
                labelsByKey,
                agentSettings,
                projection: daemonMergedProjectionInputs?.pluginProjectionV2,
                source: lockScope.source,
                activeServerId: effectiveSelectedServerId ?? activeServerId,
                interaction,
            });
            return [{
                key: 'locked',
                label: resolvedOption?.label ?? t('externalSessions.browseSources'),
                ...(resolvedOption?.detail ? { detail: resolvedOption.detail } : {}),
                source: lockScope.source,
            }];
        }
        if (!selectedProviderId || settingsPending) return [];
        return resolveExternalSessionBrowseSourceOptions({
            providerId: selectedProviderId,
            machineId: effectiveSelectedMachineId,
            profile: accountSettingsTargetAvailable ? profile : { connectedServicesV2: profile.connectedServicesV2 },
            labelsByKey,
            agentSettings,
            projection: daemonMergedProjectionInputs?.pluginProjectionV2,
            activeServerId: effectiveSelectedServerId ?? activeServerId,
            interaction,
        });
    }, [activeServerId, daemonMergedProjectionInputs?.pluginProjectionV2, effectiveSelectedMachineId, effectiveSelectedServerId, interaction, lockScope, lockedProfileScopeMatches, accountSettingsTargetAvailable, profile, props.accountLifetime, selectedProviderId, settingsPending, agentSettings, labelsByKey]);
    const [preferredSourceKey, setPreferredSourceKey] = React.useState<string | null>(null);
    const selectedSourceOption = sourceOptions.find((option) => option.key === preferredSourceKey) ?? sourceOptions[0];
    const selectedSourceKey = selectedSourceOption?.key ?? null;
    const selectedSource = selectedSourceOption?.source ?? null;
    const [linkingSessionId, setLinkingSessionId] = React.useState<string | null>(null);
    const [deletingCandidateKey, setDeletingCandidateKey] = React.useState<string | null>(null);
    const [machinePickerOpen, setMachinePickerOpen] = React.useState(false);
    const [searchQuery, setSearchQuery] = React.useState(props.initialSearchQuery ?? '');
    const [candidateSearchTerm, setCandidateSearchTerm] = React.useState(
        props.initialSearchTarget === 'content' ? props.initialSearchQuery ?? '' : '',
    );
    const [searchTarget, setSearchTarget] = React.useState<'metadata' | 'content'>(props.initialSearchTarget ?? 'metadata');
    /** Internal threads (approval reviewers, spawned sub-agents) stay out of the listing unless asked for. */
    const [includeThreads, setIncludeThreads] = React.useState(false);
    const popoverBoundaryRef = React.useRef<View>(null);
    const selectedAgentProjection = React.useMemo(() => (
        selectedProviderId
            ? resolveAgentCatalogProjection(selectedProviderId, {
                enabledAgentIds: browseProviderIds,
                backendEnabledByTargetKey,
                mergedProviderProjectionById: daemonMergedProjectionInputs?.mergedProviderProjectionById ?? null,
                mergedBackendProjectionById: daemonMergedProjectionInputs?.mergedBackendProjectionById ?? null,
            })
            : null
    ), [
        browseProviderIds,
        daemonMergedProjectionInputs?.mergedBackendProjectionById,
        daemonMergedProjectionInputs?.mergedProviderProjectionById,
        selectedProviderId,
        backendEnabledByTargetKey,
    ]);
    const identityServerId = effectiveSelectedServerId ?? activeServerId;
    const selectedAgentIdentity = React.useMemo(() => selectedAgentProjection ? ({
        entry: selectedAgentProjection,
        machineId: effectiveSelectedMachineId,
        serverId: identityServerId,
        current: daemonMergedProjection.phase === 'ready',
    } as const) : null, [
        daemonMergedProjection.phase,
        effectiveSelectedMachineId,
        identityServerId,
        selectedAgentProjection,
    ]);

    const selectedSourceLabel = selectedSourceOption
        ? [selectedSourceOption.label, selectedSourceOption.detail].filter(Boolean).join(' · ')
        : null;
    const providerSelectItems = React.useMemo(() => providers.map((provider) => ({
        id: provider.id,
        title: provider.label,
        icon: (
            <AgentCatalogIdentityIcon
                entry={provider.entry}
                machineId={effectiveSelectedMachineId}
                serverId={identityServerId}
                current={daemonMergedProjection.phase === 'ready'}
                size={16}
            />
        ),
    })), [
        daemonMergedProjection.phase,
        effectiveSelectedMachineId,
        identityServerId,
        providers,
    ]);
    const sourceSelectItems = React.useMemo(() => sourceOptions.map((sourceOption) => ({
        id: sourceOption.key,
        title: sourceOption.label,
    })), [sourceOptions]);

    React.useEffect(() => {
        const term = searchTarget === 'content' ? searchQuery : searchQuery.trim();
        if (!term.trim()) {
            setCandidateSearchTerm('');
            return;
        }

        const timeoutId = setTimeout(() => {
            setCandidateSearchTerm(term);
        }, EXTERNAL_SESSION_BROWSE_SEARCH_DEBOUNCE_MS);
        return () => clearTimeout(timeoutId);
    }, [searchQuery, searchTarget]);

    const candidateActionAuthorityKey = React.useMemo(() => stableJsonStringify({
        machineId: effectiveSelectedMachineId,
        serverId: effectiveSelectedServerId,
        providerId: selectedProviderId,
        source: selectedSource,
        interaction,
        searchTarget,
        ...(props.accountLifetime ? { accountScope: props.accountLifetime.scope } : {}),
    }), [effectiveSelectedMachineId, effectiveSelectedServerId, interaction, props.accountLifetime, selectedProviderId, selectedSource, searchTarget]);
    const [submittedContentSearch, setSubmittedContentSearch] = React.useState<Readonly<{ scopeKey: string; term: string }> | null>(() => (
        props.initialSearchTarget === 'content' && props.initialSearchQuery?.trim() && lockScope
            ? { scopeKey: candidateActionAuthorityKey, term: props.initialSearchQuery }
            : null
    ));
    const contentSearchCapability = resolveExternalSessionBrowseContentSearchCapability({
        providerId: selectedProviderId,
        source: selectedSource,
        projection: daemonMergedProjectionInputs?.pluginProjectionV2,
    });
    const contentSearchSupported = contentSearchCapability === true;
    const explicitContentSearchSubmitted = searchTarget === 'content'
        && candidateSearchTerm.length > 0
        && candidateSearchTerm === searchQuery
        && submittedContentSearch?.scopeKey === candidateActionAuthorityKey
        && submittedContentSearch.term === searchQuery;

    const metadataResults = useExternalSessionBrowseCandidates({
        machineId: effectiveSelectedMachineId,
        serverId: effectiveSelectedServerId,
        providerId: selectedProviderId,
        source: selectedSource,
        searchTerm: candidateSearchTerm,
        accountLifetime: props.accountLifetime,
        includeThreads,
        agentName: selectedAgentProjection?.title ?? null,
        enabled: daemonMergedProjectionReady && effectiveSelectedMachineId !== null && searchTarget === 'metadata',
    });
    const credentialServerId = resolveServerProfileScopeIdForIdentifier(effectiveSelectedServerId ?? activeServerId);
    const credentialScopes = useServerCredentialAccountScopeBindings(props.accountLifetime || searchTarget !== 'content' ? [] : [credentialServerId]);
    const contentLifetime = props.accountLifetime ?? credentialScopes.get(credentialServerId) ?? null;
    const memoryProvider = useMemorySearchProvider(credentialServerId && effectiveSelectedMachineId
        ? { kind: 'exact', serverId: credentialServerId, machineId: effectiveSelectedMachineId } : { kind: 'none' },
    { enabled: presentationActive && searchTarget === 'content', conversationSearch: true, corpora: ['external_transcripts'] });
    const sourceDeclaration = React.useMemo(
        () => (selectedProviderId
            ? daemonMergedProjectionInputs?.pluginProjectionV2
                ?.agentsById[selectedProviderId]?.externalSessions?.sources.find(declaration => declaration.sourceKind === selectedSource?.kind) ?? null
            : null),
        [daemonMergedProjectionInputs?.pluginProjectionV2, selectedProviderId, selectedSource?.kind],
    );
    const parsedContentSource = React.useMemo(
        () => (searchTarget === 'content' && selectedSource && sourceDeclaration
            ? parseExternalSessionsSourceForDeclaration(sourceDeclaration, selectedSource)
            : null),
        [searchTarget, selectedSource, sourceDeclaration],
    );
    const contentSource = React.useMemo(() => (
        selectedProviderId && parsedContentSource && sourceDeclaration
            ? {
                agentId: selectedProviderId,
                source: parsedContentSource,
                sourceKey: resolveExternalSessionsSourceKeyForDeclaration(sourceDeclaration, parsedContentSource),
                contentSearch: contentSearchSupported,
            }
            : undefined
    ), [contentSearchSupported, parsedContentSource, selectedProviderId, sourceDeclaration]);
    const contentSearchTerm = searchQuery.trim() ? candidateSearchTerm : '';
    const contentResults = useConversationSearch({
        accountLifetime: contentLifetime, machineIds: effectiveSelectedMachineId ? [effectiveSelectedMachineId] : [],
        source: contentSource, includeThreads,
        query: { v: 1, query: contentSearchTerm, scope: { type: 'global' }, mode: 'auto', corpora: ['external_transcripts'],
            ...(contentSource ? { externalSource: { agentId: contentSource.agentId, sourceKey: contentSource.sourceKey } } : {}) },
        mode: explicitContentSearchSubmitted ? 'auto' : 'indexed',
        providers: memoryProvider.conversation ?? { homeSessions: false, daemonEnabled: false },
        // Refreshing the catalog is not new search intent. Its retained source
        // keeps this scan and its hits; opening still checks current authority.
        enabled: searchTarget === 'content' && contentSource !== undefined
            && contentSearchTerm === (searchQuery.trim() ? searchQuery : ''),
    });
    const contentCandidates = React.useMemo(
        () => (contentSource && effectiveSelectedMachineId
            ? projectConversationSearchCandidates(
                contentResults.result?.hits ?? [],
                { ...contentSource, machineId: effectiveSelectedMachineId },
                contentSearchTerm,
            )
            : EMPTY_BROWSE_CANDIDATES),
        [contentResults.result?.hits, contentSearchTerm, contentSource, effectiveSelectedMachineId],
    );
    const contentFailure = contentResults.result?.failures?.find(failure => failure.machineId === effectiveSelectedMachineId
        && failure.agentId === contentSource?.agentId && failure.sourceKey === contentSource.sourceKey);
    const contentContinuation = contentResults.result?.continuations?.[0];
    const contentLoadMore = React.useCallback(
        () => (contentContinuation ? contentResults.loadMore(contentContinuation) : Promise.resolve()),
        [contentContinuation, contentResults],
    );
    const contentIndexReady = contentResults.result?.sources?.[0]?.indexReady === true;
    const contentScanAvailable = contentSearchSupported && hasConversationSearchScanFallback(contentResults.result);
    // Return runs a scan; with Search on demand off on this machine (and no ready index) it cannot, so say why.
    const contentOnDemandOff = contentSearchSupported && !contentIndexReady
        && isConversationSearchOnDemandOff(contentResults.result, effectiveSelectedMachineId);
    const contentSearchSubmitted = searchTarget === 'content' && searchQuery.trim().length > 0
        && (explicitContentSearchSubmitted || contentIndexReady || contentCandidates.length > 0);
    const {
        candidates,
        candidatesAuthoritative,
        publishedSearchTerm,
        nextCursor,
        paginationRequestKey,
        loading,
        loadingMore,
        searchAugmenting,
        searchIncomplete,
        annotationsIncomplete,
        cancelled,
        autoLinkPolicyScope,
        error,
        candidateDeleteSupported,
        loadMore,
        stopContentSearch,
        reload,
        removeCandidate,
    } = searchTarget === 'metadata' ? { ...metadataResults, cancelled: false, stopContentSearch: undefined } : {
        candidates: contentCandidates, candidatesAuthoritative: contentResults.result !== null && contentLifetime?.isCurrent() === true,
        publishedSearchTerm: contentResults.result ? contentSearchTerm : null,
        nextCursor: contentContinuation?.cursor ?? null,
        paginationRequestKey: contentContinuation ? JSON.stringify([candidateActionAuthorityKey, contentSearchTerm, contentContinuation]) : null,
        loading: contentResults.loading && contentCandidates.length === 0, loadingMore: contentResults.loading && contentCandidates.length > 0,
        searchAugmenting: false, searchIncomplete: false, annotationsIncomplete: false,
        cancelled: contentResults.cancelled === true, autoLinkPolicyScope: null, candidateDeleteSupported: false,
        error: contentFailure ? resolveExternalSessionBrowseRpcErrorMessage(contentFailure.errorCode, 'list', { retryable: contentFailure.retryable })
            : contentResults.error ? resolveExternalSessionBrowseThrownErrorMessage(contentResults.error, 'list') : null,
        loadMore: contentLoadMore,
        stopContentSearch: contentResults.cancel, reload: contentResults.reload, removeCandidate: metadataResults.removeCandidate,
    };
    const contentCoverage = contentResults.result?.machines[0]?.status === 'ok' ? 'complete' as const : 'partial' as const;
    /**
     * Whether a candidate on screen may be acted on. This is a capability fact about
     * the listing's authority, not a liveness fact about how much of it has arrived:
     * linking needs a machine, an Agent, a source and the candidate's own identity,
     * and every row the current scope's listing has served carries all four.
     *
     * `loading` must never gate this: it is also true while a further page or a
     * full search is still on its way, and the rows already served stay live
     * throughout. Rows retained from a superseded request
     * keep their inert treatment through `candidatesAuthoritative`, which is false
     * until the request owning the current scope has published.
     *
     * The search field is debounced, so between a keystroke and the request there is
     * an interval in which the visible query has already moved on while the rows still
     * answer the previous one. `candidatesAuthoritative` cannot see that: no new
     * request has started yet. Comparing the visible query with the one the hook
     * actually published closes the interval.
     *
     * A reported error is deliberately not a second gate here. A root refresh that
     * failed never published, so it already leaves the retained rows unauthoritative;
     * the errors that survive a publication — a stopped content search, a full search
     * whose continuation failed — describe how complete the listing is, not whether
     * the rows in it are real. Reading the error again would strand the user with a
     * visible, correct, inert list.
     */
    const candidateActionsAllowed = daemonMergedProjectionReady
        && candidatesAuthoritative
        && publishedSearchTerm === (searchTarget === 'content' ? searchQuery : searchQuery.trim());
    const handleSearchQueryChange = React.useCallback((query: string) => {
        setSubmittedContentSearch(null);
        setSearchQuery(query);
    }, []);
    const handleContentSearchSubmit = React.useCallback((query: string) => {
        const term = query;
        // A typed-query indexed read is background work, not a submitted scan.
        // Record the person's intent now; the search owner reads current settings
        // before admitting any native scan, even if that read is still pending.
        if (searchTarget !== 'content' || !contentSearchSupported || contentOnDemandOff || !term.trim()
            || (explicitContentSearchSubmitted && (loading || loadingMore))) return;
        setSubmittedContentSearch({ scopeKey: candidateActionAuthorityKey, term });
        if (candidateSearchTerm === term && explicitContentSearchSubmitted) void reload();
        else setCandidateSearchTerm(term);
    }, [candidateActionAuthorityKey, candidateSearchTerm, explicitContentSearchSubmitted, contentSearchSupported, contentOnDemandOff, loading, loadingMore, reload, searchTarget]);
    const candidateActionAuthorityRef = React.useRef({
        key: candidateActionAuthorityKey,
        generation: 0,
    });
    if (candidateActionAuthorityRef.current.key !== candidateActionAuthorityKey) {
        candidateActionAuthorityRef.current = {
            key: candidateActionAuthorityKey,
            generation: candidateActionAuthorityRef.current.generation + 1,
        };
    }
    const candidateActionAuthorityGeneration = candidateActionAuthorityRef.current.generation;
    const previousAdministrationTargetKey = React.useRef<string | null>(null);
    const storedTarget = lockScope ? null : administrationTargetSelection.selectedTarget;
    const administrationTargetKey = storedTarget ? JSON.stringify([storedTarget.serverIdentityId, storedTarget.machineId]) : null;
    const deleteRequestTokenRef = React.useRef(0);
    const deletingCandidateKeyRef = React.useRef<string | null>(null);
    const autoLinkPolicyEnabled = React.useMemo(() => {
        if (!effectiveSelectedMachineId || !autoLinkPolicyScope) return false;
        return externalSessionsSettings?.autoLinkSourcePolicies.some((policy) => (
            policy.machineId === effectiveSelectedMachineId
            && policy.sourcePolicyId === autoLinkPolicyScope.sourcePolicyId
            && policy.qualifiedIdentity.agent.pluginId
                === autoLinkPolicyScope.qualifiedIdentity.agent.pluginId
            && policy.qualifiedIdentity.agent.localId
                === autoLinkPolicyScope.qualifiedIdentity.agent.localId
            && policy.qualifiedIdentity.source.kind
                === autoLinkPolicyScope.qualifiedIdentity.source.kind
            && policy.qualifiedIdentity.source.contractVersion
                === autoLinkPolicyScope.qualifiedIdentity.source.contractVersion
        )) === true;
    }, [autoLinkPolicyScope, effectiveSelectedMachineId, externalSessionsSettings]);
    const setAutoLinkPolicyEnabled = React.useCallback(async (enabled: boolean) => {
        const currentTarget = resolveCurrentOperationTarget();
        if (
            !currentTarget
            || !accountSettingsTargetAvailable
            || !autoLinkPolicyScope
            || autoLinkMutationPendingRef.current
        ) return;
        autoLinkMutationPendingRef.current = true;
        setAutoLinkMutationPending(true);
        try {
            const settingsVersion = storage.getState().settingsVersion;
            if (settingsVersion === null) throw new Error('Account settings version is unavailable');
            requireActionSuccess(await writeSetting({ anchor: 'externalSessions.autoLinkSources' }, {
                machineId: currentTarget.machineId,
                qualifiedIdentity: autoLinkPolicyScope.qualifiedIdentity,
                sourcePolicyId: autoLinkPolicyScope.sourcePolicyId,
                ...(enabled ? { enabledAtMs: Date.now() } : {}),
            }, { expectedSettingsVersion: settingsVersion }));
        } catch {
            await Modal.alert(
                t('common.error'),
                t('externalSessions.settingsAutoLinkUpdateFailed'),
            );
        } finally {
            autoLinkMutationPendingRef.current = false;
            setAutoLinkMutationPending(false);
        }
    }, [accountSettingsTargetAvailable, autoLinkPolicyScope, resolveCurrentOperationTarget, writeSetting]);
    const selectedMachinePresence = useMachinePresenceSummary(
        effectiveSelectedServerId,
        effectiveSelectedMachineId,
        undefined,
        areSelectedMachinePresenceFactsEqual,
    );
    const selectedMachineIsOffline = selectedMachinePresence.reachability === 'unreachable';
    const selectLockedMachineLabel = React.useCallback((machines: readonly Machine[]) => {
        if (!lockScope || !effectiveSelectedMachineId) return null;
        const machine = machines.find((candidate) => candidate.id === effectiveSelectedMachineId);
        // Same rule as the administration branch below: no name reads "this machine" in the copy.
        return readDisplayedMachineName(machine);
    }, [effectiveSelectedMachineId, lockScope]);
    const lockedMachineLabel = useMachineListForServerSelection(
        effectiveSelectedServerId ?? activeServerId,
        selectLockedMachineLabel,
        lockScope ? undefined : EMPTY_MACHINE_FIELD_DEMAND,
    );
    const selectedMachineShared = useServerScopedMachine(effectiveSelectedServerId ?? activeServerId, effectiveSelectedMachineId,
        machine => machine?.isShared === true);
    const selectedMachineLabel = React.useMemo(() => {
        if (lockScope) {
            return lockedMachineLabel;
        }
        const selectedTarget = administrationTargetSelection.selectedTarget;
        const candidate = selectedTarget
            ? administrationTargetSelection.candidates.find((entry) => (
                machineAdministrationTargetsEqual(entry.target, selectedTarget)
            ))
            : undefined;
        // A machine with no name is "this machine" in the copy, never its id.
        return candidate ? readMachineAdministrationCandidateName(candidate) : null;
    }, [administrationTargetSelection, lockScope, lockedMachineLabel]);
    const contentCoverageLabel = contentResults.result && !contentFailure ? describeConversationSearchCoverage({
        machines: contentResults.result.machines, machineName: () => selectedMachineLabel,
    }) : '';
    const selectedMachineHomeDir = selectedMachinePresence.homeDir;

    /**
     * Pending candidate work belongs to the scope that started it. When the
     * browse scope moves, both outstanding requests are disowned in one place:
     * their tokens are retired so a late completion can neither act nor clear
     * anything, and the listing that just arrived starts with no inherited
     * pending row.
     */
    React.useEffect(() => {
        const previousTargetKey = previousAdministrationTargetKey.current;
        previousAdministrationTargetKey.current = administrationTargetKey;
        // An inventory update can leave the same selected Machine unavailable. A change of
        // selection can temporarily have no executable target while its Home loads.
        const interrupted = presentationActive && effectiveSelectedMachineId === null
            && administrationTargetKey !== null && previousTargetKey === administrationTargetKey;
        cancelExternalSessionCandidateOpen(candidateOpenStateRef.current, interrupted ? 'interrupted' : undefined);
        setLinkingSessionId(null);
        deleteRequestTokenRef.current += 1;
        deletingCandidateKeyRef.current = null;
        setDeletingCandidateKey(null);
        return () => {
            deleteRequestTokenRef.current += 1;
            deleteControllerRef.current?.abort();
        };
    }, [candidateActionAuthorityGeneration, presentationActive, effectiveSelectedMachineId, administrationTargetKey]);
    React.useEffect(() => () => cancelExternalSessionCandidateOpen(candidateOpenStateRef.current), []);

    const accountLifetime = props.accountLifetime;
    const onPickRemoteSessionId = props.onPickRemoteSessionId;
    const candidateAccountCurrentness = accountLifetime ?? captureActiveServerAccountScopeCurrentness();
    const handleOpenCandidate = React.useCallback(async (
        candidate: ExternalSessionBrowseCandidate,
        selectionAuthorityGeneration: number,
    ) => {
        await openExternalSessionCandidate({
            candidate, agentId: selectedProviderId, source: selectedSource, interaction,
            actionsAllowed: presentationActive && candidateActionsAllowed && effectiveSelectedMachineId !== null
                && (searchTarget !== 'content' || candidate.match !== undefined),
            offline: selectedMachineIsOffline,
            isSelectionCurrent: () => candidateActionAuthorityRef.current.generation === selectionAuthorityGeneration,
            accountCurrentness: candidateAccountCurrentness,
            resolveCurrentTarget: () => {
                if (candidate.linkedSessionId && interaction === 'openSession') {
                    // An existing Happier session needs only its retained navigation scope.
                    return effectiveSelectedMachineId
                        ? { machineId: effectiveSelectedMachineId, serverId: effectiveSelectedServerId }
                        : null;
                }
                return resolveCurrentOperationTarget();
            },
            state: candidateOpenStateRef.current,
            onLinkingChange: setLinkingSessionId,
            onPickRemoteSessionId,
            ...(searchTarget === 'content' && candidate.match ? {
                find: { query: searchQuery, sourceItemId: candidate.match.sourceItemId },
            } : {}),
            openSession: (sessionId, target, find) => {
                const authority = accountLifetime ?? (target.serverId
                    ? paneContext?.fileFindSeedAccountBindings.get(resolveServerProfileScopeIdForIdentifier(target.serverId)) : null);
                return openChatWithFindSeed({
                    handoff: paneContext?.fileFindSeedHandoff,
                    destination: { sessionId, serverId: target.serverId ?? '' }, seed: find, authority,
                    open: () => router.push(buildScopedSessionRouteHref({ sessionId, serverId: target.serverId }) as never),
                });
            },
        });
    }, [accountLifetime, candidateAccountCurrentness, presentationActive, candidateActionsAllowed, searchQuery, effectiveSelectedMachineId, effectiveSelectedServerId, interaction, onPickRemoteSessionId, paneContext, resolveCurrentOperationTarget, router, searchTarget, selectedMachineIsOffline, selectedProviderId, selectedSource]);

    /**
     * Delete one Agent-owned session behind the canonical destructive
     * confirmation. Nothing is removed optimistically: the row keeps its place
     * and its pending treatment until the Agent confirms the deletion, and a
     * failure leaves it exactly where it was so the user can retry.
     */
    const handleDeleteCandidate = React.useCallback(async (
        candidate: ExternalSessionBrowseCandidate,
        selectionAuthorityGeneration: number,
    ) => {
        /**
         * Admission is decided before the first await. Two presses dispatched
         * from one commit both observe the pre-press rendered state, so only a
         * ref written here can stop the second from opening its own
         * confirmation and sending its own irreversible deletion.
         */
        if (!presentationActive || deletingCandidateKeyRef.current !== null) return;
        /**
         * The press carries the generation of the listing that rendered the
         * row. A confirmation opened on the previous scope's row must not be
         * answered against the machine, Agent and source the user moved to.
         */
        if (candidateActionAuthorityRef.current.generation !== selectionAuthorityGeneration) return;
        if (!selectedProviderId || !selectedSource) return;
        const currentTarget = resolveCurrentOperationTarget();
        if (!currentTarget) return;
        const candidateKey = readExternalSessionBrowseCandidateKey(candidate);
        const requestToken = deleteRequestTokenRef.current + 1;
        deleteRequestTokenRef.current = requestToken;
        deletingCandidateKeyRef.current = candidateKey;
        // Deletion is Account-scoped exactly like linking: a response that
        // resolves after an Account switch may neither alert nor mutate rows in
        // the Account the user moved to.
        const accountCurrentness = captureActiveServerAccountScopeCurrentness();
        const controller = new AbortController();
        deleteControllerRef.current = controller;
        const retirement = accountCurrentness.onRetire(() => controller.abort());
        const requestIsCurrent = () => (
            deleteRequestTokenRef.current === requestToken
            && !controller.signal.aborted
            && candidateActionAuthorityRef.current.generation === selectionAuthorityGeneration
            && accountCurrentness.isCurrent()
        );
        try {
            const candidateTitle = candidate.title?.trim()
                || readExternalSessionBrowseCandidatePath(candidate)
                || candidate.remoteSessionId;
            const confirmed = await Modal.confirm(
                t('externalSessions.browseDeleteCandidateConfirmTitle'),
                t('externalSessions.browseDeleteCandidateConfirmMessage', {
                    title: candidateTitle,
                    agent: selectedAgentProjection?.title ?? selectedProviderId,
                }),
                {
                    cancelText: t('common.cancel'),
                    confirmText: t('common.delete'),
                    destructive: true,
                },
            );
            if (!confirmed) return;
            // The scope can move while the confirmation is on screen, and the
            // answer only authorizes the scope the user was looking at.
            if (!requestIsCurrent()) return;
            setDeletingCandidateKey(candidateKey);
            const request = {
                machineId: currentTarget.machineId,
                agentId: selectedProviderId,
                source: selectedSource,
                // The listing handed out the Agent's opaque bytes; deletion
                // addresses the same record without reinterpreting them.
                remoteSessionId: candidate.remoteSessionId,
            };
            const action = await executeCandidateDelete.confirmed(EXTERNAL_SESSION_CANDIDATE_DELETE_ACTION_ID_V1, request, {
                surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                ...(currentTarget.serverId ? { serverId: currentTarget.serverId } : {}),
                signal: controller.signal,
            });
            requireActionSuccess(action);
            const result = ExternalSessionCandidateDeleteResponseSchema.parse(action.result);
            if (!requestIsCurrent()) return;
            if (!result.ok) {
                Modal.alert(
                    t('common.error'),
                    resolveExternalSessionBrowseRpcErrorMessage(result.errorCode, 'delete', { agentError: result.error }),
                );
                return;
            }
            // The Agent's key is unique only inside the scope that served it, so
            // this removal is reachable only while that scope still owns the
            // listing; a same-keyed row in a newer one is a different session.
            removeCandidate(candidateKey);
        } catch (deleteError) {
            if (!requestIsCurrent()) return;
            Modal.alert(
                t('common.error'),
                resolveExternalSessionBrowseThrownErrorMessage(deleteError, 'delete'),
            );
        } finally {
            retirement.dispose();
            if (deleteControllerRef.current === controller) deleteControllerRef.current = null;
            if (deleteRequestTokenRef.current === requestToken) {
                deletingCandidateKeyRef.current = null;
                setDeletingCandidateKey(null);
            }
        }
    }, [
        presentationActive,
        removeCandidate,
        resolveCurrentOperationTarget,
        selectedAgentProjection?.title,
        selectedProviderId,
        selectedSource,
    ]);

    const openMachinePicker = React.useCallback(() => setMachinePickerOpen(true), []);
    /**
     * Which machine problem the list states first. The target owner already knows the saved machine
     * is gone, away or locked; the list must say that rather than what its (unreachable) agents
     * would report.
     */
    const browseScope = React.useMemo((): ExternalSessionBrowseScope => {
        if (lockScope) return { kind: 'ready' };
        switch (targetState.kind) {
            case 'unselected':
                return { kind: 'unselected', onChooseMachine: openMachinePicker };
            case 'missing':
                if (targetState.inventoryKnown === false) {
                    return {
                        kind: 'inventory',
                        status: targetState.inventoryStatus ?? 'loading',
                        onChooseMachine: openMachinePicker,
                    };
                }
                return {
                    kind: 'gone',
                    homeName: resolveHomeDisplayNameForServerIdentity(targetState.target.serverIdentityId),
                    onChooseMachine: openMachinePicker,
                };
            case 'replaced':
            case 'revoked':
                return {
                    kind: 'gone',
                    homeName: resolveHomeDisplayNameForServerIdentity(targetState.target.serverIdentityId),
                    onChooseMachine: openMachinePicker,
                };
            case 'offline':
                return { kind: 'offline', onChooseMachine: openMachinePicker };
            case 'locked':
                return { kind: 'locked', onChooseMachine: openMachinePicker };
            case 'online':
                return { kind: 'ready' };
        }
    }, [lockScope, openMachinePicker, targetState]);
    const alternativeAgent = React.useMemo(() => {
        if (locked) return null;
        const other = providers.find((provider) => provider.id !== selectedProviderId);
        return other ? { label: other.label, onSelect: () => setPreferredProviderId(other.id) } : null;
    }, [locked, providers, selectedProviderId]);
    const menuActions = React.useMemo((): PageHeaderMenuAction[] => [
        ...(accountSettingsTargetAvailable && autoLinkPolicyScope ? [{
            id: 'auto-link',
            testID: 'external-sessions-browse-auto-link',
            title: t('externalSessions.browseAutoLinkTitle'),
            checked: autoLinkPolicyEnabled,
            loading: autoLinkMutationPending,
            onSelect: () => setAutoLinkPolicyEnabled(!autoLinkPolicyEnabled),
        }] : []),
        // Auto-link is a policy: its page holds every source's switch. The picker variant stays put.
        ...(interaction === 'openSession' ? [{
            id: 'settings',
            testID: 'external-sessions-browse-settings',
            title: t('externalSessions.browseSettingsLink'),
            onSelect: () => { router.push(SETTINGS_ROUTES.externalSessions as never); },
        }] : []),
    ], [
        accountSettingsTargetAvailable,
        autoLinkMutationPending,
        autoLinkPolicyEnabled,
        autoLinkPolicyScope,
        interaction,
        router,
        setAutoLinkPolicyEnabled,
    ]);
    const menu = React.useMemo(() => (
        menuActions.length > 0 ? (
            <PageHeaderMenu testID="external-sessions-browse-menu" actions={menuActions} />
        ) : null
    ), [menuActions]);
    const machineFilter = useMachineAdministrationTargetFilter({
        selection: administrationTargetSelection,
        testIDPrefix: 'external-sessions.browse.administration.target',
        groupTitle: t('machine.machineGroup'),
        chipOpen: machinePickerOpen,
        onChipOpenChange: setMachinePickerOpen,
    });
    /**
     * The browser's scope as SelectionList filters: machine (its canonical owner's chooser), Agent,
     * and source only when the Agent has more than one. A locked scope (resume by id) shows the same
     * chips as fixed values.
     */
    const filters = React.useMemo<ReadonlyArray<SelectionListFilter>>(() => {
        if (locked) {
            return [
                {
                    id: 'machine',
                    label: t('machine.machineGroup'),
                    valueLabel: selectedMachineLabel ?? t('externalSessions.browseThisMachine'),
                    testID: 'external-sessions.browse.locked.machine',
                    pairsWithSearch: true,
                },
                {
                    id: 'agent',
                    label: t('externalSessions.browseAgents'),
                    valueLabel: [
                        selectedAgentProjection?.title ?? lockScope?.providerId,
                        selectedSourceLabel,
                    ].filter(Boolean).join(' · '),
                    testID: 'external-sessions.browse.locked.agent',
                },
            ];
        }
        // The machine is where the search looks: its chip stays on the field's row.
        const next: SelectionListFilter[] = [{ ...machineFilter, pairsWithSearch: true }];
        if (effectiveSelectedMachineId && providerSelectItems.length > 0) {
            next.push({
                id: 'agent',
                label: t('externalSessions.browseAgents'),
                options: providerSelectItems.map((item) => ({ id: item.id, label: item.title, icon: item.icon })),
                selectedId: selectedProviderId,
                onChange: (itemId) => setPreferredProviderId(itemId as ExternalSessionBrowseProviderId),
                testID: 'direct-session-provider-picker',
            });
        }
        if (effectiveSelectedMachineId && sourceSelectItems.length > 1) {
            next.push({
                id: 'source',
                label: t('externalSessions.browseSources'),
                options: sourceSelectItems.map((item) => ({ id: item.id, label: item.title })),
                selectedId: selectedSourceKey,
                onChange: setPreferredSourceKey,
                testID: 'direct-session-source-picker',
            });
        }
        if (effectiveSelectedMachineId) {
            next.push({
                id: 'threads',
                label: t('externalSessions.browseThreadsFilter'),
                options: [
                    { id: 'hidden', label: t('externalSessions.browseThreadsHidden') },
                    { id: 'shown', label: t('externalSessions.browseThreadsShown') },
                ],
                selectedId: includeThreads ? 'shown' : 'hidden',
                onChange: (optionId) => setIncludeThreads(optionId === 'shown'),
                testID: 'external-sessions.browse.threads',
            });
        }
        return next;
    }, [
        effectiveSelectedMachineId,
        includeThreads,
        lockScope?.providerId,
        locked,
        machineFilter,
        providerSelectItems,
        selectedAgentProjection?.title,
        selectedMachineLabel,
        selectedProviderId,
        selectedSourceKey,
        selectedSourceLabel,
        sourceSelectItems,
    ]);
    const handleDefaultRequestClose = React.useCallback(() => router.back(), [router]);
    const onRequestClose = props.onRequestClose ?? handleDefaultRequestClose;
    const handleSelectSearchTarget = React.useCallback((target: 'metadata' | 'content') => {
        if (target === searchTarget) return;
        setCandidateSearchTerm('');
        setSubmittedContentSearch(null);
        setSearchTarget(target);
    }, [searchTarget]);
    // Titles | Conversations is part of asking (Find lab H2): beside the field on wide layouts, its own row
    // on a phone where the field needs the width, a row beneath the field like a search scope bar.
    const searchTargetControl = React.useMemo(() => (
        <SegmentedTabBar
            role="radiogroup"
            testIDPrefix="external-sessions-search-target"
            accessibilityLabel={t('externalSessions.browseSearchTarget')}
            tabs={[
                { id: 'metadata', label: t('externalSessions.browseTitles') },
                { id: 'content', label: t('externalSessions.browseConversations') },
            ]}
            activeTabId={searchTarget}
            onSelectTab={handleSelectSearchTarget}
            compact
            // In the band each choice hugs its word (an even split clipped "Conversations"); on a phone the bar
            // spans its row, where an even split has room for both.
            segmentSizing={phone ? 'equal' : 'content'}
        />
    ), [handleSelectSearchTarget, phone, searchTarget]);
    const bandTrailing = React.useMemo(() => (
        menu || props.closeButton || !phone ? (
            <View style={styles.bandTrailing}>
                {phone ? null : searchTargetControl}
                {menu}
                {props.closeButton ? (
                    <AppHeaderCloseButton
                        testID="external-sessions-browse-close"
                        accessibilityLabel={t('common.close')}
                        onPress={onRequestClose}
                    />
                ) : null}
            </View>
        ) : null
    ), [menu, onRequestClose, phone, props.closeButton, searchTargetControl, styles.bandTrailing]);
    const handleOpenContentSearchSettings = React.useCallback(() => {
        if (props.closeButton) onRequestClose();
        router.push(SETTINGS_ROUTES.search as never);
    }, [onRequestClose, props.closeButton, router]);
    const handleSelectCandidateProp = React.useCallback((
        candidate: ExternalSessionBrowseCandidate,
        selectionAuthorityGeneration: number,
    ) => {
        void handleOpenCandidate(candidate, selectionAuthorityGeneration);
    }, [handleOpenCandidate]);
    const handleDeleteCandidateProp = React.useCallback((
        candidate: ExternalSessionBrowseCandidate,
        selectionAuthorityGeneration: number,
    ) => {
        void handleDeleteCandidate(candidate, selectionAuthorityGeneration);
    }, [handleDeleteCandidate]);
    const handleLoadMoreProp = React.useCallback(() => {
        void loadMore();
    }, [loadMore]);
    const handleRetryProp = React.useCallback(() => {
        if (daemonMergedProjection.phase !== 'ready' && effectiveSelectedMachineId) {
            setDaemonProjectionRefreshKey((current) => current + 1);
            return;
        }
        void (searchTarget === 'content' && contentFailure ? contentResults.loadMore(contentFailure)
            : nextCursor ? loadMore() : reload());
    }, [
        contentFailure,
        contentResults,
        daemonMergedProjection.phase,
        effectiveSelectedMachineId,
        loadMore,
        nextCursor,
        reload,
        searchTarget,
    ]);
    const agentName = selectedAgentProjection?.title ?? null;
    const searchPlaceholder = searchTarget === 'content'
        ? t('externalSessions.browseContentPlaceholder')
        : agentName
        ? t('externalSessions.browseSearchAgentPlaceholder', { agent: agentName })
        : t('externalSessions.browseSearchPlaceholder');

    const browseList = (
        <FloatingChromeClearedFrame style={styles.root}>
            <ExternalSessionBrowseCandidatesList
                candidates={candidates}
                loading={loading}
                error={error}
                offline={selectedMachineIsOffline}
                nextCursor={nextCursor}
                paginationRequestKey={paginationRequestKey}
                loadingMore={loadingMore}
                searchAugmenting={searchAugmenting}
                searchIncomplete={searchIncomplete}
                annotationsIncomplete={annotationsIncomplete}
                cancelled={cancelled}
                linkingSessionId={linkingSessionId}
                deletingCandidateKey={deletingCandidateKey}
                candidateDeleteSupported={candidateDeleteSupported}
                candidateActionsDisabled={!candidateActionsAllowed}
                interaction={interaction}
                agentIdentity={selectedAgentIdentity}
                agentLabel={selectedAgentProjection?.title ?? null}
                machineLabel={selectedMachineLabel}
                machineShared={selectedMachineShared}
                machineHomeDir={selectedMachineHomeDir}
                sourceLabel={selectedSourceLabel}
                projectionPhase={daemonMergedProjection.phase === 'idle'
                    ? 'ready'
                    : daemonMergedProjection.phase}
                projectionFailureReason={daemonMergedProjection.failureReason}
                projectionDiagnostic={daemonMergedProjection}
                browseCapabilityAvailable={browseProviderIds.length > 0}
                scope={browseScope}
                filters={filters}
                bandTrailing={bandTrailing}
                searchTargetRow={phone ? searchTargetControl : undefined}
                searchPlaceholder={searchPlaceholder}
                alternativeAgent={alternativeAgent}
                searchQuery={searchQuery}
                searchTarget={searchTarget}
                contentSearchSupported={contentSearchSupported || contentIndexReady || contentCandidates.length > 0}
                contentSearchExplicitlyUnsupported={contentSearchCapability === false && !contentIndexReady}
                contentSearchSubmitted={contentSearchSubmitted}
                contentSearchIntentKey={contentResults.intentKey}
                contentScanAvailable={contentScanAvailable}
                {...(contentOnDemandOff ? { onOpenContentSearchSettings: handleOpenContentSearchSettings } : {})}
                contentCoverageLabel={contentCoverageLabel}
                contentCoverage={contentCoverage}
                onSearchSubmit={handleContentSearchSubmit}
                onSearchQueryChange={handleSearchQueryChange}
                selectionAuthorityGeneration={candidateActionAuthorityGeneration}
                onSelectCandidate={handleSelectCandidateProp}
                {...(candidateDeleteSupported ? { onDeleteCandidate: handleDeleteCandidateProp } : {})}
                onLoadMore={handleLoadMoreProp}
                onStopContentSearch={stopContentSearch}
                onRetry={searchTarget === 'content' && contentFailure?.retryable === false ? undefined : handleRetryProp}
                onRequestClose={onRequestClose}
            />
        </FloatingChromeClearedFrame>
    );

    const surface = (
        <PopoverScope boundaryRef={popoverBoundaryRef}>
            <View
                ref={popoverBoundaryRef}
                style={styles.root}
                testID="direct-sessions-browse-modal"
                // The band has no title; the dialog keeps its name.
                accessibilityLabel={t('externalSessions.browseHeaderTitle')}
            >
                {props.page ? (
                    <NavigationBackChromeProvider control={phoneBack}>
                        <PageHeader testID="external-sessions-browse:title"
                            title={t('externalSessions.browseHeaderTitle')}
                            description={t('externalSessions.browseHeaderDescription')}
                            alwaysShowTitle alwaysShowBack={phoneBack !== null} />
                    </NavigationBackChromeProvider>
                ) : null}
                {/* The list owns scrolling and stops above the floating tab bar. As a page, it shares the
                    title's column edge (DESIGN.md: one set of measures); in a dialog it fills the card. */}
                {props.page ? <PageContentColumn style={styles.root}>{browseList}</PageContentColumn> : browseList}
            </View>
        </PopoverScope>
    );
    // As a page it declares the wide column, the one every library page (Sessions, Workflows, Machines) puts its
    // title and table on; its list owns the scrolling, so no `ItemList` declares it.
    return props.page ? <PageColumnProvider value="wide">{surface}</PageColumnProvider> : surface;
});
