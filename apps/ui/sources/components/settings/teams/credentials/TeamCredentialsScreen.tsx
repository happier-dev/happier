import * as React from 'react';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type {
    TeamCredentialResourceListFilterV1,
    TeamCredentialResourceSummaryV1,
    TeamCredentialResourceCatalogEntryV1,
} from '@happier-dev/protocol/teams';

import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t, usePreferredLanguage } from '@/text';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { useProjectedConnectedServicesRegistry } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { resolveQualifiedConnectedServiceRegistryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { teamSignInReturnPath } from '@/components/teams/entry/teamSignInHome';

import { TeamSection, TeamSectionPageHeader } from '../TeamSection';
import type { TeamSectionContext } from '../teamSectionContext';
import { teamCredentialAggregateUsagePath, teamCredentialCreatePath, teamCredentialDetailPath, teamCredentialsPath } from '../teamsRoutes';
import {
    presentCredentialListReadFailure,
    resourceAdministrationSummaryLines,
    resourceAccessibilityLabel,
    resourceConnectedServiceMarkId,
    teamCredentialListSharedState,
} from './teamCredentialPresentation';
import { TeamCredentialResourceFilterPicker } from './TeamCredentialResourceFilterPicker';
import { useTeamCredentialShareStates } from '@/hooks/teams/useTeamCredentialShares';
import type { TeamCredentialShareState } from '@/sync/domains/teams/teamCredentialShareContract';
import { useTeamCredentialsProjection } from './useTeamCredentialsProjection';

/**
 * One shared credential row.
 *
 * The row is what the plan asks for and nothing more: name, then one subdued
 * line for source and delivery, then audience and actionable state. It carries
 * no source identifier, endpoint, fingerprint or revision — none of which is the
 * administrator's task and all of which would be a disclosure.
 */
export const CredentialRow = React.memo(function CredentialRow(props: Readonly<{
    address: TeamAddress;
    resource: TeamCredentialResourceSummaryV1 | TeamCredentialResourceCatalogEntryV1;
    /** Absent while the name is being opened; `null` when this Account can't open it. */
    displayName: string | null | undefined;
    /** What stands in place of a name this Account can't open. */
    lockedTitle: string | null;
    language: string;
    /** The cause the list states once above its rows, so this row does not repeat it. */
    sharedState: string | null;
    /** How the viewer's own share stands; absent for somebody else's. */
    share?: TeamCredentialShareState | null;
}>) {
    const router = useRouter();
    const { address, resource, sharedState } = props;
    const name = props.displayName ?? props.lockedTitle;
    const registry = useProjectedConnectedServicesRegistry();
    // Whether the Home disclosed this resource's audience and policy to this
    // viewer is the resource's own `capabilities`, which the presentation owner
    // reads: a member is shown empty grant lists and masked policy defaults
    // because they are not theirs to see, and the Team-wide management flag
    // does not answer that question for one resource.
    // Without its name, a row says who shared it and for which service.
    const service = resource.sourcePresentation?.kind === 'connected_service' ? resource.sourcePresentation.service : null;
    const unnamed = props.displayName === null
        ? { serviceName: service && resolveQualifiedConnectedServiceRegistryDisplayName(registry, service, t) } : null;
    const summaryLines = resourceAdministrationSummaryLines(resource, sharedState, props.share, unnamed);
    return (
        <Item
            testID={`team-credentials-row:${resource.id}`}
            title={name ?? t('teams.credentials.title')}
            icon={<ConnectedServiceMark service={service} legacyServiceId={resourceConnectedServiceMarkId(resource, registry)} size="row" />}
            subtitle={summaryLines.join('\n')}
            subtitleLines={0}
            accessibilityLabel={resourceAccessibilityLabel(resource, name, { share: props.share, unnamed })}
            onPress={() => router.push(teamCredentialDetailPath(address, resource.id))}
        />
    );
});

/**
 * Offering your own source is the Home's separate decision from administering the Team's resources:
 * it appears only once the Home has said this viewer may, never present-then-gone.
 */
export function mayOfferCredential(
    viewer: ReturnType<typeof useTeamCredentialsProjection>['projection']['viewer'],
    context: TeamSectionContext,
): boolean {
    return viewer?.offerOwnCredential === true && context.canMutate;
}

/**
 * The unfiltered first-run empty state owns the share action. In a filtered view,
 * the header offers sharing if the selected result allows it, even with no matches.
 */
const ShareCredentialAction = React.memo(function ShareCredentialAction(props: Readonly<{
    context: TeamSectionContext;
    viewer: ReturnType<typeof useTeamCredentialsProjection>['projection']['viewer'];
    showShare: boolean;
}>) {
    const router = useRouter();
    return (
        <>
        {props.viewer?.manageCredentials === true ? <SectionActionButton
            testID="team-credentials-usage"
            icon="chart-bar"
            title={t('teams.credentials.usage.title')}
            onPress={() => router.push(teamCredentialAggregateUsagePath(props.context.address))}
        /> : null}
        {props.showShare && mayOfferCredential(props.viewer, props.context) ? <SectionActionButton
            testID="team-credentials-share"
            icon="plus"
            title={t('teams.credentials.create.action')}
            onPress={() => router.push(teamCredentialCreatePath(props.context.address))}
        /> : null}
        </>
    );
});

const CredentialsPage = React.memo(function CredentialsPage(props: Readonly<{
    context: TeamSectionContext;
    conditions: React.ReactNode;
}>) {
    const { context } = props;
    const router = useRouter();
    const language = usePreferredLanguage();
    const [search, setSearch] = React.useState('');
    const [filter, setFilter] = React.useState<TeamCredentialResourceListFilterV1>('all');
    const { featureEnabled, projection, hasRows, rows, displayNames, lockedName, recipientPending, error, settled, retry } = useTeamCredentialsProjection(context, search.trim() || undefined, filter);
    const showSearch = rows.length >= 10 || projection.hasMore || search.length > 0;
    const shares = useTeamCredentialShareStates(context.scope, rows);
    // What only this person can put right is read together, first; the rest keeps the list's order.
    const againRows = rows.filter(resource => { const share = shares.stateFor(resource); return share?.kind === 'share_again' && !share.usable; });
    const otherRows = againRows.length === 0 ? rows : rows.filter(resource => !againRows.includes(resource));
    const sharedState = teamCredentialListSharedState(otherRows);

    const header = <>
        <TeamSectionPageHeader
            title={t('teams.credentials.title')}
            description={t('teams.pages.credentials')}
            teamName={context.team.name}
            homeName={context.homeName}
            actions={featureEnabled ? (
                <ShareCredentialAction
                    context={context}
                    viewer={projection.viewer}
                    showShare={hasRows || filter !== 'all'}
                />
            ) : undefined}
        />
        {props.conditions}
    </>;
    if (!featureEnabled) {
        return (
            <>
                {header}
                <SurfaceStateCard
                    testID="team-credentials-unavailable"
                    kind="unavailable"
                    size="pane"
                    iconName="key"
                    title={t('teams.credentials.unavailable')}
                    reason={t('teams.credentials.subtitle')}
                />
            </>
        );
    }

    const mayOffer = mayOfferCredential(projection.viewer, context);
    const share = () => router.push(teamCredentialCreatePath(context.address));

    // The Home answered that this viewer neither administers this Team's
    // resources nor may offer one of their own. That is a settled answer, not a
    // transient one, so it replaces the list rather than rendering an empty one
    // that implies there is nothing to see.
    if (projection.viewer !== null
        && !projection.viewer.manageCredentials
        && !projection.viewer.offerOwnCredential
        && rows.length === 0 && settled) {
        return (
            <>
                {header}
                <SurfaceStateCard
                    testID="team-credentials-forbidden"
                    kind="denied"
                    size="pane"
                    title={t('teams.denied.title')}
                    reason={t('teams.credentials.forbidden')}
                />
            </>
        );
    }

    const hasActiveFilter = filter !== 'all' || search.trim().length > 0;
    const refusal = error ? presentCredentialListReadFailure(error, {
        retry: { onPress: () => void retry(), testIDPrefix: 'team-credentials' },
        openActionSettings: () => router.push('/settings/actions'),
        signIn: {
            label: t('teams.entry.signInToTeam'),
            onPress: () => router.push(teamSignInReturnPath({
                teamId: context.address.teamId,
                serverId: context.address.serverId,
                returnTo: teamCredentialsPath(context.address),
            })),
            testID: 'team-credentials-sign-in',
        },
    }) : null;
    const refusalLine = refusal ? (
        // The failure is one line beside any rows already read.
        <SurfaceStateCard
            testID="team-credentials-error"
            kind="error"
            size="line"
            title={refusal.message}
            action={refusal.action}
            accessibilitySemantics="alert"
        />
    ) : null;

    // Nothing shared yet, and no search or filter narrowing it: the page itself becomes the invitation
    // (what sharing does, and the one way to start). Search and the filter would act on an empty set.
    if (rows.length === 0 && settled && !hasActiveFilter) {
        return (
            <>
                {header}
                <SurfaceStateCard
                    testID="team-credentials-empty"
                    kind="empty"
                    size="pane"
                    iconName="key"
                    // The Team's other first-run pages (Groups, Invitations) draw their scene; this one too.
                    scene="connectAccount"
                    title={t('teams.credentials.emptyTitle')}
                    reason={t('teams.credentials.subtitle')}
                    action={mayOffer
                        ? { label: t('teams.credentials.create.action'), onPress: share, testID: 'team-credentials-empty-share' }
                        : undefined}
                />
                {refusalLine ? <ItemGroup>{refusalLine}</ItemGroup> : null}
            </>
        );
    }

    const credentialRow = (resource: (typeof rows)[number], groupState: string | null) => (
        <CredentialRow
            key={resource.id}
            address={context.address}
            resource={resource}
            displayName={displayNames[resource.id]}
            lockedTitle={lockedName(resource)?.title ?? null}
            language={language}
            sharedState={groupState}
            share={shares.stateFor(resource)}
        />
    );
    return (
        <>
            {header}
            {showSearch ? (
                <CompactSearchField
                    testID="team-credentials-search"
                    placement="page"
                    value={search}
                    onChangeText={setSearch}
                    placeholder={t('teams.directory.searchPlaceholder')}
                />
            ) : null}
            {/* Narrowing earns its place only once the list is too long to read at a glance (the same
                threshold as search), or while a narrowing is in force and needs its way back. */}
            {projection.viewer?.manageCredentials === true && (showSearch || filter !== 'all') ? (
                <ItemGroup>
                    <TeamCredentialResourceFilterPicker
                        value={filter}
                        disabled={projection.status === 'loading'}
                        onChange={setFilter}
                    />
                </ItemGroup>
            ) : null}
            {againRows.length > 0 ? (
                <ItemGroup testID="team-credentials-share-again" title={t('teams.credentials.share.againGroup')}
                    description={t(againRows.length === 1 ? 'teams.credentials.share.againCause' : 'teams.credentials.share.againCauseMany')}>
                    {againRows.map(resource => credentialRow(resource, t('teams.credentials.share.againCause')))}
                </ItemGroup>
            ) : null}
            {otherRows.length > 0 || againRows.length === 0 || shares.failed || projection.hasMore || refusalLine ? <ItemGroup description={sharedState ?? undefined}>
                {(projection.status === 'loading' || recipientPending) && rows.length === 0 ? (
                    <ItemLoadStateRows
                        testID="team-credentials-loading"
                        state={{ kind: 'loading' }}
                        rows={3}
                        accessibilityLabel={t('common.loading')}
                    />
                ) : rows.length === 0 && settled ? (
                    // Only a real search or filter reaches here: say so, with the way back.
                    <SurfaceStateCard
                        testID="team-credentials-empty"
                        kind="empty"
                        size="line"
                        title={t('common.noMatches')}
                        action={{
                            label: t('common.reset'),
                            testID: 'team-credentials-clear-filters',
                            onPress: () => {
                                setSearch('');
                                setFilter('all');
                            },
                        }}
                    />
                ) : otherRows.map(resource => credentialRow(resource, sharedState))}
                {shares.failed ? (
                    <SurfaceStateCard
                        testID="team-credentials-shares-unavailable"
                        kind="error"
                        size="line"
                        title={t('teams.credentials.share.checkFailed')}
                        action={{ label: t('teams.unavailable.retry'), onPress: shares.reload, testID: 'team-credentials-shares-retry' }}
                    />
                ) : null}
                {projection.hasMore && !projection.error ? (
                    <Item
                        testID="team-credentials-load-more"
                        title={t('homeGovernance.loadMore')}
                        loading={projection.status === 'refreshing'}
                        onPress={() => void projection.loadMore()}
                        showChevron={false}
                    />
                ) : null}
                {refusalLine}
            </ItemGroup> : null}
        </>
    );
});

export const TeamCredentialsScreen = React.memo(function TeamCredentialsScreen(props: Readonly<{
    serverId: string;
    teamId: string;
}>) {
    return (
        <TeamSection
            serverId={props.serverId}
            teamId={props.teamId}
            title={t('teams.credentials.title')}
            description={t('teams.pages.credentials')}
            childRendersHeader
        >
            {(context, conditions) => <CredentialsPage context={context} conditions={conditions} />}
        </TeamSection>
    );
});
