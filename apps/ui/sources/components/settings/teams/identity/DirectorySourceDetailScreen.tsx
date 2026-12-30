import * as React from 'react';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { type Pressable } from 'react-native';

import { SettingAnchor, SettingSection, useSettingRevealRequested } from '@/components/settings/shell/SettingRow';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PageHeaderMarkSlot } from '@/components/ui/layout/PageHeaderMarkSlot';
import { VirtualizedItemList } from '@/components/ui/lists/VirtualizedItemList';
import type { VirtualizedListRef } from '@/components/ui/lists/virtualized';
import { restoreFocusToBestTarget } from '@/keyboard/focusReturn';
import { useTeamGroups } from '@/hooks/teams/useTeamGroups';
import { useTeamGroupNameProjectionDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import { useTeamObservedPagedList } from '@/hooks/teams/useTeamObservedPagedList';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { isTeamLegacyCredentialRefusalV1, type TeamDirectoryGroupPageV1, type TeamDirectorySourceSyncResultV1 } from '@happier-dev/protocol/teams';
import { identityAdministrationFailure, identityAdministrationFailureMessage } from '@/components/settings/identity/identityAdministrationFailure';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { openExternalUrl } from '@/utils/url/openExternalUrl';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { teamDirectoryGroupObservationKey, teamDirectoryGroupPages } from '@/sync/store/teams/teamsSnapshots';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';

import { TeamSection } from '../TeamSection';
import { teamDirectoryPath, teamMemberDetailPath } from '../teamsRoutes';
import { useTeamReadFailureAction } from '../useTeamReadFailureAction';
import { DirectoryListFailure, useDirectoryPeopleList } from './DirectoryPeopleList';
import { directoryGroupMappingTargetLabel, directorySourcePresentationState, directorySourceStateLabel } from './directoryAdministrationPresentation';
import { runDirectoryGroupMappingChange } from './directoryGroupMapping';
import { runDirectorySourceRemoval } from './directorySourceRemoval';
import {
    createIdentityAdministrationClient,
    executeIdentityAdministrationRead,
    type TeamIdentityActionOutput,
} from './identityAdministrationClient';
import { useDirectorySourceAdministration } from './useDirectoryAdministration';
import { buildVirtualizedSegments } from './directorySourceDetailVirtualization';
import { createWorkosPortalReturnController } from './workosPortalReturn';
import { DIRECTORY_SOURCE_SETTINGS } from './directorySettings';
import { identityProviderKindMark } from './identityAdministrationPresentation';
import { subscribeAppStateChange } from '@/utils/runtime/isRuntimeActive';

type DirectoryDetailVirtualRow = Readonly<{
    key: string;
    element: React.ReactElement;
}>;

const DIRECTORY_DETAIL_SEGMENT_SIZE = 12;

function formatTimestamp(value: string | null): string {
    if (value === null) return t('teams.authentication.directory.never');
    const timestamp = new Date(value);
    if (!Number.isFinite(timestamp.getTime())) return t('teams.authentication.directory.unknown');
    return formatWithCachedDateTimeFormatter(timestamp, undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
    });
}

/** A shared authority refusal can cover adjacent lists. Each expired or temporary page keeps its own recovery. */
function sameDirectoryReadRefusal(failure: HomeActionFailure | null, preceding: HomeActionFailure | null): boolean {
    if (!failure?.code || failure.code !== preceding?.code || failure.code === 'invalid_team_cursor') return false;
    if (failure.retryable && failure.code !== 'team_authentication_unavailable') return false;
    return isTeamLegacyCredentialRefusalV1(failure.code, failure.details)
        === isTeamLegacyCredentialRefusalV1(preceding.code, preceding.details);
}

const DirectoryGroupMappings = React.memo(function DirectoryGroupMappings(props: Readonly<{
    scope: Parameters<typeof createIdentityAdministrationClient>[0];
    address: TeamAddress;
    sourceId: string;
    groupMappingsAvailable: boolean;
    mutationsAvailable: boolean;
    requestApproval: (registration: ActionApprovalRegistration) => void;
    beforeRows: readonly DirectoryDetailVirtualRow[];
    sourceReadFailure?: HomeActionFailure | null;
    peopleReadFailure?: HomeActionFailure | null;
    /** Rows that close the page after the mappings, such as the source's removal button row. */
    afterRows?: readonly DirectoryDetailVirtualRow[];
    header: React.ReactElement;
}>) {
    const [query, setQuery] = React.useState('');
    const [choosingFor, setChoosingFor] = React.useState<string | null>(null);
    const [pendingGroupId, setPendingGroupId] = React.useState<string | null>(null);
    const [failure, setFailure] = React.useState<string | null>(null);
    const listRef = React.useRef<VirtualizedListRef>(null);
    const revealGroupSearch = useSettingRevealRequested([DIRECTORY_SOURCE_SETTINGS.settings.searchGroups]);
    const revealLifecycle = useSettingRevealRequested([
        DIRECTORY_SOURCE_SETTINGS.settings.pause,
        DIRECTORY_SOURCE_SETTINGS.settings.resume,
        DIRECTORY_SOURCE_SETTINGS.settings.workosSetup,
        DIRECTORY_SOURCE_SETTINGS.settings.remove,
    ]);
    const revealedSetting = React.useRef<string | null>(null);
    const triggerRef = React.useRef<React.ComponentRef<typeof Pressable> | null>(null);
    const focusChooser = React.useCallback((target: React.ComponentRef<typeof Pressable> | null) => {
        if (target) restoreFocusToBestTarget({ current: target });
    }, []);
    const closeChooser = React.useCallback(() => {
        restoreFocusToBestTarget(triggerRef);
        setChoosingFor(null);
    }, []);
    const onChooserKeyDown = React.useCallback<NonNullable<React.ComponentProps<typeof Item>['onKeyDown']>>((event) => {
        if ((event.key ?? event.nativeEvent?.key) !== 'Escape') return;
        event.preventDefault?.();
        closeChooser();
    }, [closeChooser]);

    // Announced as well as shown: the outcome renders far below the control.
    const reportMappingFailure = React.useCallback((code: string) => {
        const message = identityAdministrationFailureMessage(code);
        setFailure(message);
        announceAccessibilityMessage(message);
    }, []);
    const client = React.useMemo(
        () => createIdentityAdministrationClient(props.scope, {
            onApprovalPending: props.requestApproval,
        }),
        [props.requestApproval, props.scope.accountId, props.scope.serverId],
    );
    const filter = query.trim();
    const loadPage = React.useCallback(async (cursor: string | null, signal: AbortSignal) => {
        const result = await executeIdentityAdministrationRead<TeamDirectoryGroupPageV1>((options) => client.executeDirectory('teams.directory.groups.list', {
            v: 1,
            teamId: props.address.teamId,
            sourceId: props.sourceId,
            limit: 50,
            cursor,
            ...(filter ? { query: filter } : {}),
        }, options), signal);
        return result.ok
            ? { kind: 'succeeded' as const, value: result.value }
            : { kind: 'failed' as const, failure: result.failure.domainFailure ?? { kind: 'unknown' as const, retryable: result.failure.retryable, code: null } };
    }, [client, props.address.teamId, props.sourceId, filter]);
    const directoryGroups = useTeamObservedPagedList({
        scope: props.scope,
        observations: filter ? null : teamDirectoryGroupPages,
        key: teamDirectoryGroupObservationKey(props.scope, props.address, props.sourceId, filter),
        enabled: props.groupMappingsAvailable,
        loadPage,
        // Directory projection changes are published as the Team change.
        accountChange: { serverId: props.address.serverId, entityId: TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 },
    });
    const selectedGroup = choosingFor === null
        ? null
        : directoryGroups.rows.find((group) => group.id === choosingFor
            && (group.state === 'active' || group.mapping.state === 'bound')) ?? null;
    const canSetSelectedMapping = selectedGroup?.state === 'active';
    const nativeGroups = useTeamGroups({
        scope: props.scope,
        address: props.address,
        archived: 'active',
        enabled: props.groupMappingsAvailable && canSetSelectedMapping,
    });
    const groupLabelInputs = React.useMemo(() => {
        const groups = new Map<string, { id: string; name: (typeof nativeGroups.rows)[number]['name'] }>();
        if (canSetSelectedMapping) {
            for (const group of nativeGroups.rows) groups.set(group.id, { id: group.id, name: group.name });
        }
        for (const group of directoryGroups.rows) {
            if (group.mapping.state === 'bound' && group.mapping.teamGroupName !== null) {
                groups.set(group.mapping.teamGroupId, {
                    id: group.mapping.teamGroupId,
                    name: group.mapping.teamGroupName,
                });
            }
        }
        return [...groups.values()];
    }, [canSetSelectedMapping, directoryGroups.rows, nativeGroups.rows]);
    const openedGroupDisplayNames = useTeamGroupNameProjectionDisplayNames({
        scope: props.scope,
        groups: groupLabelInputs,
    });
    const mappingAvailable = props.mutationsAvailable && directoryGroups.status === 'ready' && !directoryGroups.error;

    const changeMapping = React.useCallback(async (
        group: (typeof directoryGroups.rows)[number],
        target: Parameters<typeof runDirectoryGroupMappingChange>[0]['target'],
    ) => {
        setPendingGroupId(group.id);
        setFailure(null);
        const finishMapping = () => {
            closeChooser();
            fireAndForget(directoryGroups.reload(), { tag: 'DirectorySourceDetailScreen.revalidateMappings' });
        };
        try {
            const result = await runDirectoryGroupMappingChange({
                sourceId: props.sourceId,
                group,
                target,
                execute: async (command) => {
                    const outcome = command.kind === 'set'
                        ? await client.executeExternalGroupBinding('teams.externalGroupBindings.set', {
                            v: 1,
                            teamId: props.address.teamId,
                            owner: { kind: 'directory_source', directorySourceId: props.sourceId },
                            externalGroupId: command.externalGroupId,
                            target: command.target,
                        }, {
                            onApprovalSucceeded: finishMapping,
                            onApprovalFailed: reportMappingFailure,
                        })
                        : await client.executeExternalGroupBinding('teams.externalGroupBindings.remove', {
                            v: 1,
                            teamId: props.address.teamId,
                            bindingId: command.bindingId,
                        }, {
                            onApprovalSucceeded: finishMapping,
                            onApprovalFailed: reportMappingFailure,
                        });
                    if (outcome.ok) return { ok: true };
                    return 'approvalPending' in outcome
                        ? { ok: false, approvalPending: true, code: outcome.failure.code }
                        : { ok: false, code: outcome.failure.code };
                },
            });
            if (!result.ok) {
                if (!result.approvalPending) reportMappingFailure(result.code);
            } else await finishMapping();
        } finally {
            setPendingGroupId(null);
        }
    }, [client, closeChooser, directoryGroups, props.address.teamId, props.sourceId, reportMappingFailure]);

    const rows = React.useMemo(() => {
        const result: DirectoryDetailVirtualRow[] = [...props.beforeRows];
        if (!props.groupMappingsAvailable) return [...result, ...(props.afterRows ?? [])];
        const sourceReadFailure = props.sourceReadFailure ?? null;
        const peopleReadFailure = props.peopleReadFailure ?? null;
        const groupReadFailureCovered = sameDirectoryReadRefusal(directoryGroups.error, sourceReadFailure)
            || sameDirectoryReadRefusal(directoryGroups.error, peopleReadFailure);
        const nativeReadFailureCovered = sameDirectoryReadRefusal(nativeGroups.error, sourceReadFailure)
            || sameDirectoryReadRefusal(nativeGroups.error, peopleReadFailure)
            || sameDirectoryReadRefusal(nativeGroups.error, directoryGroups.error);
        result.push({
            key: 'groups-search',
            element: <SettingSection section={DIRECTORY_SOURCE_SETTINGS.sectionRefs.groups}>
                {/* The section's title leads its search, so the field reads as part of Directory Groups
                    rather than as a trailing control of People above it. */}
                <ItemGroup title={t('identityAdministration.directoryGroups')} surface="none">
                    <SettingAnchor setting={DIRECTORY_SOURCE_SETTINGS.settings.searchGroups}>
                        <CompactSearchField testID="directory-groups-search" placement="page" value={query} onChangeText={setQuery} placeholder={t(DIRECTORY_SOURCE_SETTINGS.settings.searchGroups.titleKey)} />
                    </SettingAnchor>
                </ItemGroup>
            </SettingSection>,
        });
        if (directoryGroups.status === 'loading' && directoryGroups.rows.length === 0) {
            result.push({ key: 'groups-loading', element: <ItemGroup><ItemLoadStateRows state={{ kind: 'loading' }} rows={2} accessibilityLabel={t('common.loading')} /></ItemGroup> });
        } else if (directoryGroups.rows.length === 0 && !directoryGroups.error) {
            result.push({ key: 'groups-empty', element: <ItemGroup><SurfaceStateCard kind="empty" size="line" title={t('teams.authentication.directory.empty')} /></ItemGroup> });
        } else {
            // Give the opened chooser its own adjacent virtual row so the list
            // can reach it directly, even on a long directory page.
            const chooser = selectedGroup === null ? null : (
                <ItemGroup title={t('identityAdministration.chooseGroup')}>
                    {canSetSelectedMapping ? <>
                        <Item testID="directory-group-map-create" pressableRef={focusChooser} onKeyDown={onChooserKeyDown} title={t('identityAdministration.mapCreate')} disabled={pendingGroupId !== null || !mappingAvailable} onPress={() => void changeMapping(selectedGroup, { kind: 'directory_created' })} showChevron={false} />
                        {nativeGroups.status === 'loading' && nativeGroups.rows.length === 0 ? <Item title={t('common.loading')} loading showChevron={false} /> : null}
                        {nativeGroups.isCurrent && nativeGroups.rows.length === 0 ? <Item testID="directory-native-groups-empty" title={t('teams.groups.emptyTitle')} showChevron={false} /> : null}
                        {nativeGroups.rows.map((group) => <Item key={group.id} testID={`directory-group-native-target:${group.id}`} onKeyDown={onChooserKeyDown} title={openedGroupDisplayNames.get(group.id) ?? t('common.unavailable')} subtitle={t('teams.groups.memberCount', { count: group.memberCount })} disabled={pendingGroupId !== null || !mappingAvailable || !nativeGroups.isCurrent} onPress={() => void changeMapping(selectedGroup, { kind: 'native_target', teamGroupId: group.id })} showChevron={false} />)}
                        {nativeGroups.error && !nativeReadFailureCovered ? <DirectoryListFailure testID="directory-native-groups" failure={nativeGroups.error} address={props.address} retry={nativeGroups.reload} /> : null}
                        {nativeGroups.hasMore && nativeGroups.status !== 'loading' && !nativeGroups.error ? <Item onKeyDown={onChooserKeyDown} title={t('identityAdministration.loadMore')} loading={nativeGroups.status === 'loading_more'} disabled={nativeGroups.status === 'loading_more'} onPress={() => void nativeGroups.loadMore()} showChevron={false} /> : null}
                    </> : null}
                    {selectedGroup.mapping.state === 'bound' ? <Item testID="directory-group-remove-mapping" pressableRef={canSetSelectedMapping ? undefined : focusChooser} onKeyDown={onChooserKeyDown} title={t('identityAdministration.removeMapping')} destructive disabled={pendingGroupId !== null || !mappingAvailable} onPress={() => void changeMapping(selectedGroup, null)} showChevron={false} /> : null}
                    <Item testID="directory-group-chooser-cancel" onKeyDown={onChooserKeyDown} title={t('common.cancel')} onPress={closeChooser} showChevron={false} />
                </ItemGroup>
            );
            directoryGroups.rows.forEach((group, index) => {
                const mappingLabel = group.mapping.state === 'bound'
                    ? `${t('identityAdministration.mappedTo')}: ${directoryGroupMappingTargetLabel(
                        group.mapping,
                        group.mapping.teamGroupName === null ? null : openedGroupDisplayNames.get(group.mapping.teamGroupId),
                    )}`
                    : t('identityAdministration.unmapped');
                const groupSubtitle = [
                    mappingLabel,
                    group.boundAccountCount === null ? null : t('teams.authentication.directory.people.boundAccountCount', { count: group.boundAccountCount }),
                    group.unboundPeopleCount === null ? null : t('teams.authentication.directory.people.unboundPeopleCount', { count: group.unboundPeopleCount }),
                ].filter((line): line is string => line !== null).join('\n');
                result.push({
                    key: `groups:${group.id}`,
                    element: (
                    <ItemGroup virtualizedSegment={{ first: index === 0, last: index === directoryGroups.rows.length - 1 }}>
                            <Item
                                key={group.id}
                                testID={`directory-group:${group.id}`}
                                title={group.displayName}
                                subtitle={groupSubtitle}
                                detail={group.memberCount === null ? undefined : t('teams.groups.memberCount', { count: group.memberCount })}
                                loading={pendingGroupId === group.id}
                                pressableRef={choosingFor === group.id ? triggerRef : undefined}
                                accessibilityExpanded={choosingFor === group.id}
                                titleQualifier={group.state === 'deleted' ? t('teams.authentication.directory.people.state.deleted') : null}
                                disabled={pendingGroupId !== null || !mappingAvailable
                                    || (group.state === 'deleted' && group.mapping.state === 'unbound')}
                                onPress={() => setChoosingFor((current) => current === group.id ? null : group.id)}
                                showChevron={false}
                            />
                    </ItemGroup>
                    ),
                });
                if (selectedGroup !== null && chooser !== null && group.id === selectedGroup.id) {
                    result.push({ key: `groups-choice:${selectedGroup.id}`, element: chooser });
                }
            });
        }
        if (directoryGroups.error && !groupReadFailureCovered) result.push({ key: 'groups-error', element: <ItemGroup><DirectoryListFailure testID="directory-groups" failure={directoryGroups.error} address={props.address} retry={directoryGroups.reload} /></ItemGroup> });
        if (directoryGroups.hasMore && directoryGroups.status !== 'loading' && !directoryGroups.error) result.push({ key: 'groups-more', element: <ItemGroup><Item testID="directory-groups-load-more" title={t('identityAdministration.loadMore')} loading={directoryGroups.status === 'loading_more'} disabled={directoryGroups.status === 'loading_more'} onPress={() => void directoryGroups.loadMore()} showChevron={false} /></ItemGroup> });
        if (failure) result.push({ key: 'groups-failure', element: <ItemGroup><SurfaceStateCard testID="directory-group-mapping-failure" kind="error" size="line" title={failure} accessibilitySemantics="alert" /></ItemGroup> });
        return [...result, ...(props.afterRows ?? [])];
    }, [props.afterRows, changeMapping, choosingFor, closeChooser, focusChooser, onChooserKeyDown, directoryGroups.error, directoryGroups.hasMore, directoryGroups.loadMore, directoryGroups.reload, directoryGroups.rows, directoryGroups.status, failure, mappingAvailable, nativeGroups.error, nativeGroups.hasMore, nativeGroups.isCurrent, nativeGroups.loadMore, nativeGroups.reload, nativeGroups.rows, nativeGroups.status, openedGroupDisplayNames, pendingGroupId, props.address, props.beforeRows, props.groupMappingsAvailable, props.peopleReadFailure, props.sourceReadFailure, query, selectedGroup, canSetSelectedMapping]);

    const chooserIndex = rows.findIndex((row) => row.key === `groups-choice:${choosingFor}`);
    React.useEffect(() => {
        if (chooserIndex >= 0) void listRef.current?.scrollToIndex({ index: chooserIndex, animated: false });
    }, [chooserIndex, choosingFor]);

    const requestedSettingRow = revealGroupSearch ? 'groups-search' : revealLifecycle ? 'source-remove' : null;
    const requestedSettingIndex = rows.findIndex((row) => row.key === requestedSettingRow);
    React.useEffect(() => {
        revealedSetting.current = null;
    }, [props.scope.serverId, props.scope.accountId, props.address.teamId, props.sourceId, requestedSettingRow]);
    React.useEffect(() => {
        if (requestedSettingRow === null || requestedSettingIndex < 0 || revealedSetting.current === requestedSettingRow) return;
        // Mount the requested virtual row first; its canonical SettingAnchor
        // then owns marking/revealing it. Later page refreshes must not pull
        // the person back after they have moved elsewhere in the list.
        revealedSetting.current = requestedSettingRow;
        void listRef.current?.scrollToIndex({ index: requestedSettingIndex, animated: false });
    }, [props.scope.serverId, props.scope.accountId, props.address.teamId, props.sourceId, requestedSettingIndex, requestedSettingRow]);

    const renderRow = React.useCallback(({ item }: Readonly<{ item: DirectoryDetailVirtualRow }>) => item.element, []);

    return <VirtualizedItemList
        ref={listRef}
        testID="directory-source-detail-virtualized-list"
        data={rows}
        keyExtractor={directorySourceDetailRowKey}
        renderItem={renderRow}
        ListHeaderComponent={props.header}
        initialNumToRender={8}
        maxToRenderPerBatch={6}
        windowSize={7}
        estimatedItemSize={180}
        maintainVisibleContentPosition
        keyboardShouldPersistTaps="handled"
    />;
});

const AuthorizedDirectorySourceDetail = React.memo(function AuthorizedDirectorySourceDetail(props: Readonly<{
    scope: Parameters<typeof useDirectorySourceAdministration>[0];
    address: NonNullable<Parameters<typeof useTeamGroups>[0]['address']>;
    teamId: string;
    sourceId: string;
    groupMappingsAvailable: boolean;
    mutationsAvailable: boolean;
    requestApproval: (registration: ActionApprovalRegistration) => void;
    shellHeader?: React.ReactNode;
}>) {
    const router = useRouter();
    const revealGroupSearch = useSettingRevealRequested([DIRECTORY_SOURCE_SETTINGS.settings.searchGroups]);
    const { state, refresh, pendingAction, runAction, readRemovalImpact, removeSource } = useDirectorySourceAdministration(
        props.scope,
        props.teamId,
        props.sourceId,
        props.requestApproval,
    );
    const readRecovery = useTeamReadFailureAction(props.address);
    const readFailure = state.kind === 'loading' ? null : state.failure;
    const failedDomain = readFailure?.domainFailure;
    const sourceFailureTitle = readFailure
        ? isTeamLegacyCredentialRefusalV1(failedDomain?.code, failedDomain?.details)
            ? t('teams.errors.signInOutdated')
            : identityAdministrationFailureMessage(readFailure.code)
        : null;
    const sourceFailureAction = failedDomain
        ? readRecovery(failedDomain, { onPress: refresh, testIDPrefix: 'team-directory-source' })
        : readFailure?.retryable && identityAdministrationFailure(readFailure.code).kind !== 'policy_unavailable'
            ? { label: t('common.retry'), onPress: refresh, testID: 'team-directory-source-retry' }
            : undefined;
    const [actionFeedback, setActionFeedback] = React.useState<{
        kind: 'success' | 'error';
        message: string;
    } | null>(null);
    const [workosPortalPending, setWorkosPortalPending] = React.useState(false);
    const portalReturnController = React.useRef(createWorkosPortalReturnController()).current;
    const client = React.useMemo(
        () => createIdentityAdministrationClient(props.scope, {
            onApprovalPending: props.requestApproval,
        }),
        [props.requestApproval, props.scope.accountId, props.scope.serverId],
    );

    // Announced as well as shown: the outcome renders far below the control.
    const reportActionFailure = React.useCallback((code: string) => {
        const message = identityAdministrationFailureMessage(code);
        setActionFeedback({ kind: 'error', message });
        announceAccessibilityMessage(message);
    }, []);

    const reportSyncReceipt = React.useCallback((status: TeamDirectorySourceSyncResultV1['status']) => {
        const message = t(`teams.authentication.directory.syncReceipt.${status}`);
        setActionFeedback({ kind: 'success', message });
        announceAccessibilityMessage(message);
    }, []);

    const source = state.kind === 'ready' ? state.item : null;
    React.useEffect(() => {
        const refreshOnReturn = () => {
            if (portalReturnController.consumeReturn()) refresh();
        };
        const subscription = subscribeAppStateChange((nextState) => {
            if (nextState === 'active') refreshOnReturn();
        });
        const webWindow = typeof globalThis.window === 'undefined' ? null : globalThis.window;
        webWindow?.addEventListener?.('focus', refreshOnReturn);
        return () => {
            subscription();
            webWindow?.removeEventListener?.('focus', refreshOnReturn);
        };
    }, [portalReturnController, refresh]);
    const people = useDirectoryPeopleList({
        scope: props.scope,
        address: props.address,
        sourceId: props.sourceId,
        enabled: source !== null,
        requestApproval: props.requestApproval,
    });
    const can = React.useCallback((actionId: Parameters<typeof runAction>[0]) => (
        source?.allowedActions.includes(actionId) ?? false
    ), [source]);
    const run = React.useCallback(async (actionId: Parameters<typeof runAction>[0]) => {
        setActionFeedback(null);
        const result = await runAction(actionId, {
            onSyncAccepted: reportSyncReceipt,
            onApprovalFailed: reportActionFailure,
        });
        if (!result.ok && !('approvalPending' in result)) reportActionFailure(result.failure.code);
        return result.ok;
    }, [reportActionFailure, reportSyncReceipt, runAction]);
    const pause = React.useCallback(async () => {
        if (!source) return;
        await run('teams.directory.sources.pause');
    }, [run, source]);
    const openWorkosSetup = React.useCallback(async () => {
        const connectionId = source?.workosAdminPortalConnectionId;
        if (!connectionId || source.kind !== 'workos_directory' || !props.mutationsAvailable) return;
        setWorkosPortalPending(true);
        setActionFeedback(null);
        try {
            const continuePortal = async (
                value: TeamIdentityActionOutput<'teams.identity.workos.adminPortalLink.create'>,
            ) => {
                let isHttps = false;
                try {
                    isHttps = new URL(value.url).protocol === 'https:';
                } catch {
                    // Invalid external links fail closed below.
                }
                if (!isHttps || !await openExternalUrl(value.url)) {
                    reportActionFailure('workos_portal_open_failed');
                    return;
                }
                portalReturnController.markOpened();
            };
            const result = await client.executeWorkosAdminPortal(
                {
                    v: 1,
                    teamId: props.teamId,
                    connectionId,
                    directorySourceId: source.id,
                    intent: 'dsync',
                },
                { binding: source.workosBroker, displayName: source.displayName },
                { onApprovalSucceeded: continuePortal, onApprovalFailed: reportActionFailure },
            );
            if (!result.ok) {
                if ('approvalPending' in result) return;
                reportActionFailure(result.failure.code);
                return;
            }
            await continuePortal(result.value);
        } finally {
            setWorkosPortalPending(false);
        }
    }, [client, portalReturnController, props.mutationsAvailable, props.teamId, reportActionFailure, source]);
    const remove = React.useCallback(async () => {
        if (!source) return;
        setActionFeedback(null);
        const leave = () => safeRouterBack({ router, fallbackHref: teamDirectoryPath(props.address) });
        const outcome = await runDirectorySourceRemoval({
            sourceId: source.id,
            readImpact: readRemovalImpact,
            remove: removeSource,
            onApprovalSucceeded: async () => leave(),
            onApprovalFailed: reportActionFailure,
        });
        if (outcome.kind === 'failed' && outcome.code !== 'aborted') {
            reportActionFailure(outcome.code);
        } else if (outcome.kind === 'removed') {
            leave();
        }
    }, [props.address, readRemovalImpact, removeSource, reportActionFailure, router, source]);

    if (state.kind === 'loading') {
        return <DirectoryGroupMappings
            scope={props.scope}
            address={props.address}
            sourceId={props.sourceId}
            groupMappingsAvailable={false}
            mutationsAvailable={false}
            requestApproval={props.requestApproval}
            beforeRows={[{
                key: 'source-loading',
                element: <ItemGroup><SurfaceStateCard testID="team-directory-source-loading" kind="loading" size="line" title={t('common.loading')} accessibilitySemantics="status" /></ItemGroup>,
            }]}
            header={<><PageHeader title={t('teams.authentication.directory.title')} description={t('teams.authentication.directory.sourcePurpose')} />{props.shellHeader}</>}
        />;
    }
    if (state.kind === 'unavailable') {
        return <DirectoryGroupMappings
            scope={props.scope}
            address={props.address}
            sourceId={props.sourceId}
            groupMappingsAvailable={false}
            mutationsAvailable={false}
            requestApproval={props.requestApproval}
            beforeRows={[{
                key: 'source-unavailable',
                element: (
                    <ItemGroup>
                        <SurfaceStateCard
                            testID="team-directory-source-unavailable"
                            kind="error"
                            size="line"
                            title={sourceFailureTitle ?? identityAdministrationFailureMessage(state.failure.code)}
                            diagnosticCode={state.failure.code}
                            action={sourceFailureAction}
                            accessibilitySemantics="alert"
                        />
                    </ItemGroup>
                ),
            }]}
            header={<><PageHeader title={t('teams.authentication.directory.title')} description={t('teams.authentication.directory.sourcePurpose')} />{props.shellHeader}</>}
        />;
    }
    if (!source) {
        return <DirectoryGroupMappings
            scope={props.scope}
            address={props.address}
            sourceId={props.sourceId}
            groupMappingsAvailable={false}
            mutationsAvailable={false}
            requestApproval={props.requestApproval}
            beforeRows={[{
                key: 'source-not-found',
                element: <ItemGroup><SurfaceStateCard testID="team-directory-source-not-found" kind="unavailable" size="line" title={t('teams.errors.notFound')} /></ItemGroup>,
            }]}
            header={<><PageHeader title={t('teams.authentication.directory.title')} description={t('teams.authentication.directory.sourcePurpose')} />{props.shellHeader}</>}
        />;
    }
    const projectionCurrent = !state.refreshing && !state.stale;
    const sourceReadFailure = state.stale ? failedDomain ?? null : null;
    const beforeRows: DirectoryDetailVirtualRow[] = [];
    const peopleSegments = buildVirtualizedSegments(people.rows, DIRECTORY_DETAIL_SEGMENT_SIZE);
    if (people.status === 'loading' && people.rows.length === 0) {
        beforeRows.push({ key: 'people-loading', element: <ItemGroup title={t('teams.authentication.directory.people.section')}><ItemLoadStateRows state={{ kind: 'loading' }} rows={3} accessibilityLabel={t('common.loading')} /></ItemGroup> });
    } else if (people.rows.length === 0 && !people.error) {
        beforeRows.push({ key: 'people-empty', element: <ItemGroup title={t('teams.authentication.directory.people.section')}><SurfaceStateCard kind="empty" size="line" title={t('teams.authentication.directory.people.empty')} /></ItemGroup> });
    } else {
        peopleSegments.forEach((segment, index) => beforeRows.push({
            key: `people:${index}`,
            element: <ItemGroup title={segment.first ? t('teams.authentication.directory.people.section') : undefined} virtualizedSegment={{ first: segment.first, last: segment.last }}>
                {segment.items.map((person) => {
                    const binding = person.accountBinding;
                    const membershipId = binding.state === 'bound' ? binding.teamMembershipId : null;
                    const bindingLabel = binding.state === 'unbound'
                        ? t('teams.authentication.directory.people.provisioned')
                        : membershipId === null
                            ? t('teams.authentication.directory.people.accountLinked')
                            : t('teams.authentication.directory.people.member');
                    const stateLabel = person.state === 'active' ? null : t(`teams.authentication.directory.people.state.${person.state}`);
                    const identityLabel = person.email ?? person.externalLogin;
                    return <Item
                        key={person.id}
                        testID={`directory-person:${person.id}`}
                        title={person.displayName ?? identityLabel ?? t('teams.authentication.directory.people.unknown')}
                        subtitle={[identityLabel, stateLabel].filter((value): value is string => value !== null).join(' · ') || undefined}
                        detail={bindingLabel}
                        onPress={membershipId === null ? undefined : () => router.push(teamMemberDetailPath(props.address, membershipId))}
                        showChevron={membershipId !== null}
                    />;
                })}
            </ItemGroup>,
        }));
    }
    if (people.error && !sameDirectoryReadRefusal(people.error, sourceReadFailure)) beforeRows.push({ key: 'people-error', element: <ItemGroup><DirectoryListFailure testID="directory-people" failure={people.error} address={props.address} retry={people.reload} /></ItemGroup> });
    if (people.hasMore && people.status !== 'loading' && !people.error) beforeRows.push({ key: 'people-more', element: <ItemGroup><Item testID="directory-people-load-more" title={t('teams.authentication.directory.people.loadMore')} loading={people.status === 'loading_more'} disabled={people.status === 'loading_more'} onPress={() => void people.loadMore()} showChevron={false} /></ItemGroup> });
    if (revealGroupSearch && !props.groupMappingsAvailable) beforeRows.push({
        key: 'groups-search',
        element: <SettingSection section={DIRECTORY_SOURCE_SETTINGS.sectionRefs.groups}>
            <ItemGroup title={t('identityAdministration.directoryGroups')}>
                <Item testID="directory-groups-forbidden" title={t('teams.errors.forbidden')} showChevron={false} />
            </ItemGroup>
        </SettingSection>,
    });
    const actionsDisabled = !projectionCurrent || pendingAction !== null || !props.mutationsAvailable;
    const header = (
        <>
            {/* Identity first (lab `tsDirectory-A`): the source by its mark and name, with its state and kind. */}
            <PageHeader
                testID="team-directory-source-header"
                alwaysShowTitle
                leading={<PageHeaderMarkSlot>{identityProviderKindMark(source.kind === 'workos_directory' ? 'workos_sso' : 'github_app_identity')}</PageHeaderMarkSlot>}
                title={source.displayName}
                description={t('teams.authentication.directory.sourcePurpose')}
                meta={[
                    { key: 'state', testID: 'team-directory-source-status', text: directorySourceStateLabel(directorySourcePresentationState(source)) },
                    { key: 'kind', text: source.kind === 'workos_directory' ? t('teams.authentication.directory.kind.workos') : t('teams.authentication.directory.kind.github') },
                ]}
            />
            {props.shellHeader}
            {state.stale && sourceFailureTitle ? (
                <AttentionBanner
                    testID="team-directory-source-stale"
                    title={sourceFailureTitle}
                    description={t('teams.stale.label')}
                    accessibilityLiveRegion="polite"
                    action={sourceFailureAction}
                />
            ) : null}
            {source.error ? (
                // The last sync failed: what happened, that the Team keeps its last-known access, and
                // the one recovery — the same complete-scan sync (child 05 §14.1).
                <AttentionBanner
                    testID="team-directory-source-error"
                    title={identityAdministrationFailureMessage(source.error.code)}
                    description={source.error.retryable
                        ? t('teams.authentication.directory.detail.attentionRetryable')
                        : t('teams.authentication.directory.detail.attentionAdmin')}
                />
            ) : null}
            <ItemGroup title={t('teams.authentication.directory.detail.syncSection')}>
                {actionFeedback ? (
                    <SurfaceStateCard
                        testID={actionFeedback.kind === 'error' ? 'team-directory-source-action-error' : 'team-directory-source-sync-receipt'}
                        kind={actionFeedback.kind}
                        size="line"
                        title={actionFeedback.message}
                        accessibilitySemantics={actionFeedback.kind === 'error' ? 'alert' : 'status'}
                    />
                ) : null}
                <Item
                    testID="team-directory-source-last-sync"
                    title={t('teams.authentication.directory.detail.lastSuccess')}
                    subtitle={[
                        formatTimestamp(source.sync.lastSuccessAt),
                        source.sync.freshness === 'fresh' ? null : t(`teams.authentication.directory.freshness.${source.sync.freshness}`),
                    ].filter((value): value is string => value !== null).join(' · ')}
                    showChevron={false}
                    rightElement={can('teams.directory.sources.sync') ? (
                        <SettingAnchor setting={DIRECTORY_SOURCE_SETTINGS.settings.syncNow}>
                            <RoundButton
                                testID="team-directory-source-sync"
                                size="small"
                                display="secondary"
                                // child 05 §14.1: a failed source offers Retry — the same one
                                // complete-scan Sync Action.
                                title={source.error ? t('common.retry') : t(DIRECTORY_SOURCE_SETTINGS.settings.syncNow.titleKey)}
                                loading={pendingAction === 'teams.directory.sources.sync'}
                                disabled={actionsDisabled}
                                onPress={() => void run('teams.directory.sources.sync')}
                            />
                        </SettingAnchor>
                    ) : undefined}
                />
                {source.sync.nextScheduledAt ? (
                    <Item
                        title={t('teams.authentication.directory.detail.nextScheduled')}
                        detail={formatTimestamp(source.sync.nextScheduledAt)}
                        showChevron={false}
                    />
                ) : null}
                <Item
                    title={t('teams.authentication.directory.detail.mode')}
                    subtitle={source.sync.mode === 'events_and_full'
                        ? t('teams.authentication.directory.mode.eventsAndFull')
                        : t('teams.authentication.directory.mode.fullOnly')}
                    showChevron={false}
                />
            </ItemGroup>
        </>
    );
    // The source's lifecycle closes the page as one quiet button row (lab `tsDirectory-A`): pause or
    // resume and the WorkOS portal on the left, removal last and destructive on the right.
    const lifecycleButtons = [
        source.kind === 'workos_directory' && source.workosAdminPortalConnectionId ? (
            <SettingAnchor key="workos" setting={DIRECTORY_SOURCE_SETTINGS.settings.workosSetup}>
                <RoundButton
                    testID="team-directory-source-open-workos"
                    size="small"
                    display="secondary"
                    title={t(DIRECTORY_SOURCE_SETTINGS.settings.workosSetup.titleKey)}
                    loading={workosPortalPending}
                    disabled={actionsDisabled || workosPortalPending}
                    onPress={() => void openWorkosSetup()}
                />
            </SettingAnchor>
        ) : null,
        can('teams.directory.sources.pause') ? (
            <SettingAnchor key="pause" setting={DIRECTORY_SOURCE_SETTINGS.settings.pause}>
                <RoundButton
                    testID="team-directory-source-pause"
                    size="small"
                    display="secondary"
                    title={t(DIRECTORY_SOURCE_SETTINGS.settings.pause.titleKey)}
                    disabled={actionsDisabled}
                    onPress={() => void pause()}
                />
            </SettingAnchor>
        ) : null,
        can('teams.directory.sources.resume') ? (
            <SettingAnchor key="resume" setting={DIRECTORY_SOURCE_SETTINGS.settings.resume}>
                <RoundButton
                    testID="team-directory-source-resume"
                    size="small"
                    display="secondary"
                    title={t(DIRECTORY_SOURCE_SETTINGS.settings.resume.titleKey)}
                    loading={pendingAction === 'teams.directory.sources.resume'}
                    disabled={actionsDisabled}
                    onPress={() => void run('teams.directory.sources.resume')}
                />
            </SettingAnchor>
        ) : null,
    ].filter((button) => button !== null);
    const removeButton = can('teams.directory.sources.remove') ? (
        <SettingAnchor setting={DIRECTORY_SOURCE_SETTINGS.settings.remove}>
            <RoundButton
                testID="team-directory-source-remove"
                size="small"
                display="destructive"
                title={t(DIRECTORY_SOURCE_SETTINGS.settings.remove.titleKey)}
                loading={pendingAction === 'teams.directory.sources.remove'}
                disabled={actionsDisabled}
                onPress={() => void remove()}
            />
        </SettingAnchor>
    ) : undefined;
    const afterRows: DirectoryDetailVirtualRow[] = lifecycleButtons.length > 0 || removeButton ? [{
        key: 'source-remove',
        element: (
            <SettingSection section={DIRECTORY_SOURCE_SETTINGS.sectionRefs.actions}>
                <ItemGroup surface="none">
                    <SectionButtonRow trailing={removeButton}>{lifecycleButtons}</SectionButtonRow>
                </ItemGroup>
            </SettingSection>
        ),
    }] : [];
    return <DirectoryGroupMappings
        scope={props.scope}
        address={props.address}
        sourceId={source.id}
        groupMappingsAvailable={props.groupMappingsAvailable}
        mutationsAvailable={props.mutationsAvailable && projectionCurrent}
        requestApproval={props.requestApproval}
        beforeRows={beforeRows}
        sourceReadFailure={sourceReadFailure}
        peopleReadFailure={people.error}
        afterRows={afterRows}
        header={header}
    />;
});

export const DirectorySourceDetailScreen = React.memo(function DirectorySourceDetailScreen(props: Readonly<{
    serverId: string;
    teamId: string;
    sourceId: string;
}>) {
    return (
        <TeamSection serverId={props.serverId} teamId={props.teamId} title={t('teams.authentication.directory.title')} description={t('teams.authentication.directory.sourcePurpose')} presentation="virtualized-list" childRendersHeader>
            {({ team, scope, address, canMutate, requestApproval }, shellHeader) => team.capabilities.manageAuthentication ? (
                <AuthorizedDirectorySourceDetail
                    scope={scope}
                    address={address}
                    teamId={team.id}
                    sourceId={props.sourceId}
                    groupMappingsAvailable={team.capabilities.manageGroups}
                    mutationsAvailable={canMutate}
                    requestApproval={requestApproval}
                    shellHeader={shellHeader}
                />
            ) : <>
                <PageHeader title={t('teams.authentication.directory.title')} description={t('teams.authentication.directory.sourcePurpose')} />
                {shellHeader}
                <SettingSection section={DIRECTORY_SOURCE_SETTINGS.sectionRefs.actions} answersFor={[DIRECTORY_SOURCE_SETTINGS.sectionRefs.groups]}>
                    <ItemGroup><SurfaceStateCard testID="team-directory-source-forbidden" kind="denied" size="line" title={t('teams.errors.forbidden')} /></ItemGroup>
                </SettingSection>
            </>}
        </TeamSection>
    );
});

const directorySourceDetailRowKey = (item: Readonly<{ key: string }>) => item.key;
