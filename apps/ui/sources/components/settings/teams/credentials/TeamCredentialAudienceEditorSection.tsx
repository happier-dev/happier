import * as React from 'react';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import type { TeamCredentialAutomationScopeV1, TeamCredentialRouteV1, TeamCredentialResourceSummaryV1 } from '@happier-dev/protocol/teams';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { Switch } from '@/components/ui/forms/Switch';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { getTeamCredentialResource, setTeamCredentialAudience } from '@/sync/ops/teams/teamCredentialOperations';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useTeamGroups } from '@/hooks/teams/useTeamGroups';
import { useTeamGroupDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import { useTeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';
import { formatSharePrincipalDisplayLine, presentSharePrincipal } from '@/components/sharing/sharePrincipalPresentation';
import { t } from '@/text';

import { useLockedTeamGroup } from '../groups/useLockedTeamGroup';
import type { TeamSectionContext } from '../teamSectionContext';
import { credentialApprovalFailureMessage, credentialDirectExportFailureMessage, credentialFailureMessage, deliveryModeLabel } from './teamCredentialPresentation';
import { TeamCredentialAudiencePicker } from './TeamCredentialAudiencePicker';
import {
    offeredDeliveryModes,
    TeamCredentialDeliveryModeChooser,
    withAudienceEntry,
    type TeamCredentialResourceDraft,
} from './teamCredentialEditorDraft';


export const TeamCredentialAudienceEditorSection = React.memo(function TeamCredentialAudienceEditorSection(props: Readonly<{
    context: TeamSectionContext;
    resource: TeamCredentialResourceSummaryV1;
    draft: TeamCredentialResourceDraft;
    busy: boolean;
    automationScopesDisabled: boolean;
    nameOfRef: React.Ref<(key: string) => string | undefined>;
    onRequestDraftChange: (nextDraft: TeamCredentialResourceDraft) => void;
}>) {
    const { context, resource, draft, busy, onRequestDraftChange } = props;
    const [scopes, setScopes] = React.useState<TeamCredentialResourceSummaryV1['automationScopes']>();
    const [scopeSaving, setScopeSaving] = React.useState(false);
    const [scopeFailure, setScopeFailure] = React.useState<string | null>(null);
    const scopeSavingRef = React.useRef(false);
    const scopeLifetime = React.useRef<AbortController | null>(null);
    const { serverId, accountId } = context.scope;
    const { id: resourceId, revision, teamId } = resource;
    React.useEffect(() => {
        const abort = new AbortController();
        scopeLifetime.current = abort;
        setScopes(undefined);
        setScopeFailure(null);
        void getTeamCredentialResource({ scope: { serverId, accountId }, resourceId,
            includeAutomationScopes: true, signal: abort.signal }).then(outcome => {
            if (!abort.signal.aborted && outcome.kind === 'succeeded' && outcome.value.revision === revision
                && outcome.value.id === resourceId && outcome.value.teamId === teamId) setScopes(outcome.value.automationScopes);
        }, () => {
            // The optional projection can be unavailable on older Homes.
        });
        return () => abort.abort();
    }, [accountId, resourceId, revision, serverId, teamId]);
    const [expanded, setExpanded] = React.useState<string | null>(null);
    const [pickedNames, setPickedNames] = React.useState<ReadonlyMap<string, string>>(() => new Map());
    const targetKey = `${context.scope.serverId}:${context.scope.accountId}:${context.address.teamId}:${resource.id}`;

    React.useEffect(() => {
        setExpanded(null);
        setPickedNames(new Map());
    }, [targetKey]);

    const groups = useTeamGroups({
        scope: context.scope,
        address: context.address,
        archived: 'active',
        enabled: true,
    });
    const members = useTeamMembersRoster({
        scope: context.scope,
        address: context.address,
        filter: 'all',
        enabled: true,
    });
    const groupDisplayNames = useTeamGroupDisplayNames({ scope: context.scope, groups: groups.rows });
    const lockedGroup = useLockedTeamGroup(context.scope, groups.rows);
    const nameOf = React.useCallback((key: string) => {
        if (key.startsWith('group:')) {
            const groupId = key.slice('group:'.length);
            const group = groups.rows.find(row => row.id === groupId);
            return groupDisplayNames.get(groupId) ?? (group && lockedGroup(group)?.title) ?? pickedNames.get(key);
        }
        const membership = members.rows.find(row => `member:${row.id}` === key);
        if (!membership) return pickedNames.get(key);
        return formatSharePrincipalDisplayLine(presentSharePrincipal({
            ref: { kind: 'account', accountId: membership.accountId },
            profile: membership.account,
            viewerAccountId: accountId,
        }));
    }, [accountId, groupDisplayNames, groups.rows, lockedGroup, members.rows, pickedNames]);
    React.useImperativeHandle(props.nameOfRef, () => nameOf, [nameOf]);
    const modes = offeredDeliveryModes({
        deliveryPolicy: draft.deliveryPolicy,
        directExportSupport: resource.directExportSupport,
        directExportFailure: resource.directExportFailure,
    });
    const savedGroupIds = React.useMemo(
        () => resource.groupGrants.map((grant) => grant.teamGroupId),
        [resource.groupGrants],
    );
    const savedMemberIds = React.useMemo(
        () => resource.memberGrants.map((grant) => grant.teamMembershipId),
        [resource.memberGrants],
    );
    const selectedGroupIds = React.useMemo(
        () => [...new Set([...savedGroupIds, ...draft.audience.groups.keys()])],
        [draft.audience.groups, savedGroupIds],
    );
    const selectedMemberIds = React.useMemo(
        () => [...new Set([...savedMemberIds, ...draft.audience.members.keys()])],
        [draft.audience.members, savedMemberIds],
    );

    // A saved grant can point past the roster's first page. Continue the same
    // canonical paged directory until every selected subject has a display row,
    // preserving the grant while the next page is loading.
    const missingGroups = selectedGroupIds.some((groupId) => !groups.rows.some((row) => row.id === groupId));
    const missingMembers = selectedMemberIds.some((membershipId) => !members.rows.some((row) => row.id === membershipId));
    React.useEffect(() => {
        if (missingGroups && groups.status === 'ready' && groups.hasMore) void groups.loadMore();
    }, [missingGroups, groups.status, groups.hasMore, groups.loadMore, groups.rows]);
    React.useEffect(() => {
        if (missingMembers && members.status === 'ready' && members.hasMore) void members.loadMore();
    }, [missingMembers, members.status, members.hasMore, members.loadMore, members.rows]);

    const requestAudienceChange = (audience: TeamCredentialResourceDraft['audience']) => {
        onRequestDraftChange({ ...draft, audience });
    };
    const renderChooser = (
        principalKey: string,
        principalName: string,
        currentMode: readonly TeamCredentialRouteV1[] | null,
        apply: (mode: readonly TeamCredentialRouteV1[] | null) => void,
    ) => expanded !== principalKey ? null : (
        <TeamCredentialDeliveryModeChooser
            principalKey={principalKey}
            principalName={principalName}
            modes={modes}
            current={currentMode}
            disabled={busy}
            onChoose={(mode) => {
                setExpanded(null);
                if (mode !== currentMode) apply(mode);
            }}
        />
    );

    const automationScopeKey = (grant: TeamCredentialAutomationScopeV1['grant']) => grant.kind === 'team'
        ? 'everyone' : grant.kind === 'team_group' ? `group:${grant.teamGroupId}` : `member:${grant.teamMembershipId}`;
    const updateAutomationScope = async (automationScope: TeamCredentialAutomationScopeV1) => {
        const lifetime = scopeLifetime.current;
        if (!lifetime || lifetime.signal.aborted || scopeSavingRef.current || busy || props.automationScopesDisabled) return;
        scopeSavingRef.current = true;
        setScopeSaving(true);
        setScopeFailure(null);
        const finish = () => {
            if (lifetime.signal.aborted) return;
            const key = automationScopeKey(automationScope.grant);
            setScopes(current => current?.map(scope => automationScopeKey(scope.grant) === key ? automationScope : scope));
        };
        try {
            const result = await setTeamCredentialAudience({
                scope: context.scope, address: context.address, resourceId, expectedRevision: revision,
                allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], automationScope,
                handlers: {
                    onApprovalSucceeded: finish,
                    onApprovalFailed: code => { if (!lifetime.signal.aborted) setScopeFailure(credentialApprovalFailureMessage(code)); },
                },
            });
            if (lifetime.signal.aborted) return;
            if (result.kind === 'succeeded') finish();
            else setScopeFailure(credentialFailureMessage(result.failure));
        } catch (cause) {
            if (lifetime.signal.aborted) return;
            if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration);
            else setScopeFailure(t('teams.errors.generic'));
        } finally {
            scopeSavingRef.current = false;
            if (!lifetime.signal.aborted) setScopeSaving(false);
        }
    };
    return (
        <>
            {scopes && scopes.length > 0 ? (
                <ItemGroup title={t('secrets.catalog.allowTeamAutomations')}>
                    {scopes.map(({ grant, allowed }) => {
                        const key = automationScopeKey(grant);
                        const name = grant.kind === 'team' ? t('teams.credentials.audience.everyone')
                            : nameOf(key) ?? t('teams.credentials.limits.unknownSubject');
                        return <Item key={key} title={name} rightElement={
                            <Switch value={allowed} testID={`team-credential-automation-scope-${key}`}
                                disabled={busy || scopeSaving || props.automationScopesDisabled}
                                onValueChange={next => { void updateAutomationScope({ grant, allowed: next }); }} />
                        } />;
                    })}
                    {scopeFailure ? <SurfaceStateCard size="line" kind="error" title={scopeFailure} accessibilitySemantics="alert" /> : null}
                </ItemGroup>
            ) : null}
            {resource.capabilities.manageAudience ? <>
            <ItemGroup
                title={t('teams.credentials.audience.title')}
                description={credentialDirectExportFailureMessage(resource.directExportFailure, resource.directExportSupport) ?? (draft.deliveryPolicy.preferredAllowedModes.length === 1 && draft.deliveryPolicy.preferredAllowedModes[0] === 'brokered'
                    ? t('teams.credentials.audience.ceilingBlocked')
                    : t('teams.credentials.audience.limitsNote'))}
            >
                <Item
                    testID="team-credential-audience-everyone"
                    title={t('teams.credentials.audience.everyone')}
                    detail={draft.audience.allMembers === null
                        ? t('teams.credentials.audience.everyoneOff')
                        : deliveryModeLabel(draft.audience.allMembers)}
                    disabled={busy}
                    onPress={() => setExpanded((current) => current === 'everyone' ? null : 'everyone')}
                    showChevron={false}
                />
                {renderChooser(
                    'everyone',
                    t('teams.credentials.audience.everyone'),
                    draft.audience.allMembers,
                    (allMembers) => requestAudienceChange({ ...draft.audience, allMembers }),
                )}
            </ItemGroup>

            {selectedGroupIds.length > 0 ? (
                <ItemGroup title={t('teams.credentials.audience.groupsSection')}>
                    {selectedGroupIds.map((groupId) => {
                        const mode = draft.audience.groups.get(groupId) ?? null;
                        const group = groups.rows.find((row) => row.id === groupId);
                        const key = `group:${groupId}`;
                        const name = nameOf(key) ?? t('teams.credentials.limits.unknownSubject');
                        return (
                            <React.Fragment key={groupId}>
                                <Item
                                    testID={`team-credential-audience-group:${groupId}`}
                                    title={name}
                                    subtitle={group ? t('teams.groups.memberCount', { count: group.memberCount }) : undefined}
                                    detail={mode === null ? t('teams.credentials.audience.none') : deliveryModeLabel(mode)}
                                    accessibilityLabel={[name, mode === null ? t('teams.credentials.audience.none') : deliveryModeLabel(mode)].join(', ')}
                                    disabled={busy}
                                    onPress={() => setExpanded((current) => current === key ? null : key)}
                                    showChevron={false}
                                />
                                {renderChooser(key, name, mode, (next) => requestAudienceChange({
                                    ...draft.audience,
                                    groups: withAudienceEntry(draft.audience.groups, groupId, next),
                                }))}
                            </React.Fragment>
                        );
                    })}
                    {missingGroups && groups.error ? <Item testID="team-credential-audience-groups-retry"
                        title={t('common.retry')} onPress={() => { void groups.reload(); }} showChevron={false} /> : null}
                </ItemGroup>
            ) : null}

            {selectedMemberIds.length > 0 ? (
                <ItemGroup title={t('teams.credentials.audience.membersSection')}>
                    {selectedMemberIds.map((membershipId) => {
                        const mode = draft.audience.members.get(membershipId) ?? null;
                        const membership = members.rows.find((row) => row.id === membershipId);
                        const key = `member:${membershipId}`;
                        const name = nameOf(key) ?? t('teams.credentials.limits.unknownSubject');
                        return (
                            <React.Fragment key={membershipId}>
                                <Item
                                    testID={`team-credential-audience-member:${membershipId}`}
                                    title={name}
                                    leftElement={membership ? (
                                        <Avatar id={membership.accountId} size={PAGE_LIST_METRICS.rowIdentityMarkPx} imageUrl={membership.account.avatarUrl} />
                                    ) : undefined}
                                    detail={mode === null ? t('teams.credentials.audience.none') : deliveryModeLabel(mode)}
                                    accessibilityLabel={[name, mode === null ? t('teams.credentials.audience.none') : deliveryModeLabel(mode)].join(', ')}
                                    disabled={busy}
                                    onPress={() => setExpanded((current) => current === key ? null : key)}
                                    showChevron={false}
                                />
                                {renderChooser(key, name, mode, (next) => requestAudienceChange({
                                    ...draft.audience,
                                    members: withAudienceEntry(draft.audience.members, membershipId, next),
                                }))}
                            </React.Fragment>
                        );
                    })}
                    {missingMembers && members.error ? <Item testID="team-credential-audience-members-retry"
                        title={t('common.retry')} onPress={() => { void members.reload(); }} showChevron={false} /> : null}
                </ItemGroup>
            ) : null}

            <ItemGroup>
                <TeamCredentialAudiencePicker
                    testID="team-credential-audience-add"
                    scope={context.scope}
                    address={context.address}
                    excludedGroupIds={selectedGroupIds}
                    excludedMemberIds={selectedMemberIds}
                    disabled={busy || modes.length === 0 || draft.deliveryPolicy.preferredAllowedModes.includes('vendor-native')}
                    onChoose={(principal) => {
                        setPickedNames((names) => new Map(names).set(`${principal.kind}:${principal.id}`, principal.name));
                        requestAudienceChange(principal.kind === 'group'
                            ? { ...draft.audience, groups: withAudienceEntry(draft.audience.groups, principal.id, [...draft.deliveryPolicy.preferredAllowedModes]) }
                            : { ...draft.audience, members: withAudienceEntry(draft.audience.members, principal.id, [...draft.deliveryPolicy.preferredAllowedModes]) });
                        setExpanded(`${principal.kind}:${principal.id}`);
                    }}
                />
            </ItemGroup>
            </> : null}
        </>
    );
});
