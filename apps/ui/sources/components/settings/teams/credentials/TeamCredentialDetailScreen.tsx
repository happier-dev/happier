import * as React from 'react';
import type { TeamCredentialResourceSummaryV1, TeamCredentialTestActionOutputV1 } from '@happier-dev/protocol/teams';
import { providerConnectionDetailRoute } from '@/components/settings/providers/collection/providerCollectionModel';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import {
    deleteTeamCredentialResource,
    getTeamCredentialPreparation,
    testTeamCredentialResource,
    updateTeamCredentialResource,
} from '@/sync/ops/teams/teamCredentialOperations';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { TeamSection } from '../TeamSection';
import type { TeamSectionContext } from '../teamSectionContext';
import {
    teamCredentialAccessPath,
    teamCredentialActivityPath,
    teamCredentialEditPath,
    teamCredentialExternalApiPath,
    teamCredentialLimitsPath,
    teamCredentialRequestPolicyPath,
    teamCredentialUsagePath,
    teamCredentialsPath,
} from '../teamsRoutes';
import {
    audienceSummary,
    brokerPlacementLabel,
    credentialApprovalFailureMessage,
    credentialDeleteFailureMessage,
    credentialFailureMessage,
    deliveryModeLabel,
    recipientDeliveryMode,
    requestPolicySummary,
    resourceDeliverySummary,
    resourceSharerLabel,
    resourceStateLabel,
    sessionUsePolicyLabel,
    resourceSourceLabel,
} from './teamCredentialPresentation';
import { UPDATES_ROUTE } from '@/components/updates/updatesRoute';
import {
    teamCredentialRecoveryLabel,
    teamCredentialStatusPresentation,
    type TeamCredentialRecoveryPresentation,
} from './credentialStatusPresentation';
import { isTeamCredentialShareAgainReason } from './sourceHealthPresentation';
import { useTeamCredentialShareStates } from '@/hooks/teams/useTeamCredentialShares';
import { ACCOUNT_ENCRYPTION_SETTINGS_PATH } from './TeamCredentialShareReview';
import { useTeamCredentialShareAgain } from './useTeamCredentialShareAgain';
import { useTeamCredentialResourceView } from './useTeamCredentialResourceView';
import { TeamCredentialRecipientQuotaRows } from './TeamCredentialRecipientQuotaRows';
import { useTeamCredentialExternalApiAvailability } from './useTeamCredentialExternalApiAvailability';
import { Icon } from '@/components/ui/icons/Icon';
import { useProjectedConnectedServicesRegistry } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { resourceConnectedServiceMarkId } from './teamCredentialPresentation';
import { useMachineAdministrationTargetRows } from '@/sync/domains/machines/administration/useTargetSelection';
import { useOpenedTeamCredentialBrokerPoolNames } from './teamCredentialPrivateLabels';

type BrokerLocationRowProps = Readonly<{
    context: TeamSectionContext;
    resource: TeamCredentialResourceSummaryV1;
    busy: boolean;
}>;

function BrokerLocationRow(props: BrokerLocationRowProps & Readonly<{
    machinePresentation?: Readonly<{
        serverId: string;
        pickerRows: ReturnType<typeof useMachineAdministrationTargetRows>['pickerRows'];
    }>;
}>) {
    const router = useRouter();
    const { resource } = props;
    const poolDisplayNames = useOpenedTeamCredentialBrokerPoolNames({
        scope: props.context.scope,
        brokerPresentation: resource.brokerPresentation,
        enabled: resource.brokerPlacement?.kind === 'machine_pool',
    });
    const label = brokerPlacementLabel(resource, {
        ...props.machinePresentation,
        poolDisplayNames,
    });
    const semantics = resource.brokerPlacement?.kind === 'machine_pool' ? t('machinePools.connectionSemantics') : undefined;
    const canChange = resource.capabilities.updateBrokerPlacement;
    return <Item
        testID="team-credential-broker"
        title={t('teams.credentials.detail.brokerLabel')}
        detail={canChange ? undefined : label}
        subtitle={canChange ? [label, semantics].filter(Boolean).join('\n') : semantics}
        subtitleLines={0}
        accessibilityLabel={[t('teams.credentials.detail.brokerLabel'), label, semantics].filter(Boolean).join('. ')}
        showChevron={false}
        rightElement={canChange ? <RoundButton
            testID="team-credential-choose-broker"
            size="small"
            display="secondary"
            title={resource.brokerPlacement === null ? t('common.choose') : t('common.change')}
            accessibilityLabel={t('teams.credentials.recovery.selectBroker')}
            disabled={props.busy}
            onPress={() => router.push(teamCredentialEditPath(props.context.address, resource.id))}
        /> : undefined}
    />;
}

/** Only the custodian's Machine row needs the editor's inventory-qualified name. */
function CustodianBrokerLocationRow(props: BrokerLocationRowProps) {
    const { resource, context } = props;
    const { pickerRows } = useMachineAdministrationTargetRows({
        accountScope: context.scope,
        selectedMachineId: resource.brokerPlacement?.kind === 'machine' ? resource.brokerPlacement.machineId : undefined,
        managedInventoryDemand: false,
    });
    return <BrokerLocationRow {...props} machinePresentation={{ serverId: context.scope.serverId, pickerRows }} />;
}

function directMaterialStateLabel(state: NonNullable<ReturnType<typeof useTeamCredentialResourceView>['catalogResource']>['directMaterialState']): string {
    switch (state) {
        case 'current': return t('teams.credentials.directReadiness.state.ready');
        case 'preparing': return t('teams.credentials.directReadiness.state.preparing');
        case 'never_delivered': return t('teams.credentials.directReadiness.state.notDelivered');
        case 'stale': return t('teams.credentials.directReadiness.state.sourceChanged');
        case 'revoked': return t('teams.credentials.detail.notFound');
    }
}

type CredentialTestResult = Readonly<{ message: string | null; code?: string; detail?: string }>;

function presentTestResult(result: TeamCredentialTestActionOutputV1): CredentialTestResult {
    return {
        message: result.recovery ?? resourceStateLabel(result.readiness),
        code: result.failureDetail?.code ?? result.code ?? (result.result === 'needs_attention'
            ? ('reason' in result.readiness ? result.readiness.reason : undefined) ?? result.readiness.kind
            : undefined),
        detail: result.failureDetail ? JSON.stringify({
            stage: result.failureDetail.stage,
            httpStatus: result.failureDetail.httpStatus,
            requestId: result.requestId,
        }, null, 2) : result.requestId,
    };
}

/** Opens the one destination a state row's recovery names; a handoff is never navigable and never reaches here. */
function openCredentialRecovery(
    recovery: TeamCredentialRecoveryPresentation,
    target: Readonly<{
        router: ReturnType<typeof useRouter>;
        address: TeamSectionContext['address'];
        resourceId: string;
        connectionId?: string;
        reload: () => unknown;
    }>,
): void {
    if (recovery.destination === 'retry') void target.reload();
    else if (recovery.destination === 'app_update') target.router.push(UPDATES_ROUTE);
    else if (recovery.destination === 'choose_another_resource') target.router.push(teamCredentialsPath(target.address));
    else if (recovery.destination === 'provider_connection' && target.connectionId !== undefined) {
        target.router.push(providerConnectionDetailRoute(target.connectionId, { serverId: target.address.serverId }));
    } else target.router.push(teamCredentialEditPath(target.address, target.resourceId));
}

/**
 * One shared credential.
 *
 * The overview is Settings-native: a header that says what the resource is and
 * whether it is usable, then grouped rows that open the focused destinations.
 * There is no second navigation system inside it, and opening it loads neither
 * activity nor anything else a person did not ask for.
 */
const CredentialDetail = React.memo(function CredentialDetail(props: Readonly<{
    context: TeamSectionContext;
    resourceId: string;
    conditionBanners?: React.ReactNode;
}>) {
    const router = useRouter();
    const { context, resourceId } = props;
    const view = useTeamCredentialResourceView({ context, resourceId, includeRecipient: true, failureTestIDPrefix: 'team-credential' });
    const externalApiAvailability = useTeamCredentialExternalApiAvailability(context.scope.serverId);
    const [mutating, setMutating] = React.useState(false);
    // An unresolved approval already carries this screen's last write, so every
    // control it owns stays visible and disabled rather than disappearing.
    const busy = mutating || view.writesSuspended;
    const [notice, setNotice] = React.useState<string | null>(null);
    const [preparationPending, setPreparationPending] = React.useState<number | null>(null);
    const [preparationBusy, setPreparationBusy] = React.useState(false);
    const [testBusy, setTestBusy] = React.useState(false);
    const [testResult, setTestResult] = React.useState<CredentialTestResult | null>(null);
    const targetKey = `${context.scope.serverId}:${context.scope.accountId}:${context.address.teamId}:${resourceId}`;
    const currentTargetKey = React.useRef(targetKey);
    currentTargetKey.current = targetKey;
    const actionLifetime = React.useRef<AbortController | null>(null);

    React.useEffect(() => {
        const controller = new AbortController();
        actionLifetime.current = controller;
        setMutating(false);
        setNotice(null);
        setPreparationPending(null);
        setPreparationBusy(false);
        setTestBusy(false);
        setTestResult(null);
        return () => controller.abort();
    }, [targetKey]);

    const ownResources = React.useMemo(() => view.resource ? [view.resource] : [], [view.resource]);
    const shares = useTeamCredentialShareStates(context.scope, ownResources);
    const share = view.resource ? shares.stateFor(view.resource) : null;
    const shareAgain = useTeamCredentialShareAgain({
        context, resource: view.resource, share, name: view.displayName,
        onShared: () => { shares.reload(); void view.reload(); },
        onChanged: () => { shares.reload(); void view.reload(); },
    });

    // Identity first: the page opens with the credential itself — its name, and who shared it —
    // rather than a generic title over a section repeating the name.
    const named = view.resource ?? view.catalogResource;
    const registry = useProjectedConnectedServicesRegistry();
    const sharedBy = view.resource?.custodianAccountId === context.scope.accountId
        ? t('teams.credentials.sharedByYou')
        : named ? resourceSharerLabel(named) : null;
    const frame = (body: React.ReactNode) => (
        <>
            <PageHeader
                testID="team-credential-header"
                alwaysShowTitle
                title={view.displayName ?? view.lockedName?.title ?? t('teams.credentials.title')}
                leading={named ? <ConnectedServiceMark service={named.sourcePresentation?.kind === 'connected_service' ? named.sourcePresentation.service : null} legacyServiceId={resourceConnectedServiceMarkId(named, registry)} size="page" /> : undefined}
                description={[sharedBy, view.lockedName?.hint].filter(Boolean).join(' · ') || t('teams.pages.credentialDetail')}
            />
            {props.conditionBanners}
            {body}
        </>
    );

    if (!view.featureEnabled) {
        return frame(
            <SurfaceStateCard
                testID="team-credential-unavailable"
                kind="unavailable"
                size="pane"
                iconName="key"
                title={t('teams.credentials.unavailable')}
            />,
        );
    }

    const refusalLine = view.refusal ? (
        <ItemGroup>
            <SurfaceStateCard
                testID="team-credential-error"
                kind="error"
                size="line"
                title={view.refusal.message}
                action={view.refusal.action}
                accessibilitySemantics="alert"
            />
        </ItemGroup>
    ) : null;

    if (view.resource === null && view.catalogResource !== null) {
        const resource = view.catalogResource;
        // A least-privilege catalog row carries no repair authority, so a
        // recipient is never the person who can repair the source: the state row
        // says the cause and whom to ask, or carries a repair anyone can make.
        const status = teamCredentialStatusPresentation(resource);
        const checking = view.catalogChecking;
        const recovery = checking ? null : status.recovery;
        return frame(
            <>
                <ItemGroup>
                    <Item
                        testID="team-credential-recipient-source"
                        title={t('teams.credentials.detail.sourceLabel')}
                        detail={resourceSourceLabel(resource)}
                        showChevron={false}
                    />
                    <Item
                        testID="team-credential-recipient-state"
                        // A short label; the state and whom to ask are its description.
                        title={t('teams.authentication.detail.status')}
                        subtitle={checking ? t('teams.credentials.state.checking') : [status.cause, status.handoff].filter(Boolean).join('\n')}
                        subtitleLines={0}
                        detail={(() => {
                            const mode = recipientDeliveryMode(resource);
                            return resource.readiness.kind === 'available' && mode ? deliveryModeLabel(mode) : undefined;
                        })()}
                        showChevron={false}
                        rightElement={recovery ? (
                            <RoundButton
                                testID={recovery.destination === 'retry' ? 'team-credential-recipient-retry' : 'team-credential-recovery'}
                                size="small"
                                display="secondary"
                                title={teamCredentialRecoveryLabel(recovery)}
                                onPress={() => openCredentialRecovery(recovery, {
                                    router, address: context.address, resourceId, reload: view.reload,
                                })}
                            />
                        ) : undefined}
                    />
                    {resource.sessionUsePolicy ? (
                        <Item
                            testID="team-credential-recipient-use-policy"
                            title={t('teams.credentials.usePolicy.label')}
                            detail={sessionUsePolicyLabel(resource.sessionUsePolicy)}
                            showChevron={false}
                        />
                    ) : null}
                    {resource.mayReceiveDirect ? (
                        <Item
                            testID="team-credential-recipient-direct-readiness"
                            title={t('teams.credentials.directReadiness.title')}
                            detail={directMaterialStateLabel(resource.directMaterialState)}
                            showChevron={false}
                        />
                    ) : null}
                </ItemGroup>
                <ItemGroup>
                    <Item
                        testID="team-credential-recipient-open-usage"
                        icon={<Icon name="chart-bar" />}
                        title={t('teams.credentials.detail.usage')}
                        onPress={() => router.push(teamCredentialUsagePath(context.address, resourceId))}
                    />
                    {resource.mayBroker && externalApiAvailability.available ? (
                        <Item
                            testID="team-credential-open-external-api"
                            icon={<Icon name="globe" />}
                            title={t('teams.credentials.externalApi.title')}
                            onPress={() => router.push(teamCredentialExternalApiPath(context.address, resourceId))}
                        />
                    ) : null}
                </ItemGroup>
                {resource.mayBroker && resource.sourcePresentation?.kind === 'connected_service'
                    ? <TeamCredentialRecipientQuotaRows scope={context.scope} resourceId={resourceId} />
                    : null}
                {refusalLine}
            </>,
        );
    }

    if (view.resource === null) {
        return frame(refusalLine ?? (view.resolved ? (
            <SurfaceStateCard
                testID="team-credential-not-found"
                kind="unavailable"
                size="pane"
                title={t('teams.errors.notFound')}
                reason={t('teams.credentials.detail.notFound')}
                action={{ label: t('teams.credentials.title'), onPress: () => router.push(teamCredentialsPath(context.address)) }}
            />
        ) : (
            <ItemGroup>
                <ItemLoadStateRows
                    testID="team-credential-loading"
                    state={{ kind: 'loading' }}
                    rows={4}
                    accessibilityLabel={t('common.loading')}
                />
            </ItemGroup>
        )));
    }

    const { resource } = view;
    // The Home discloses the audience, and admits the administrative history,
    // only to the viewer who administers resources. A member's empty grant lists
    // therefore mean "not shown" and must not be read as state, and the two
    // destinations that would be refused are not offered.
    const { capabilities } = resource;
    // While a share waits for its owner, what to do comes first; Access and delivery holds the routes.
    const delivery = share?.kind !== 'share_again' && capabilities.manageAudience && resource.readiness.kind === 'available' ? resourceDeliverySummary(resource) : null;
    // One status voice: the state row says the cause and, for someone who cannot repair it, whom to ask.
    // Test is the retry, and the broker's owner changes it on its own row, so neither repeats as a banner.
    const status = teamCredentialStatusPresentation(resource, share);
    const ownerHandoff = status.handoff ?? undefined;
    // Any other repair this viewer can make is the state row's action; Test waits until it is made.
    const rowRecovery = status.recovery !== null && status.recovery.destination !== 'retry'
        && status.recovery.destination !== 'broker_selection'
        ? status.recovery : null;
    // Only its sharer can make this usable again, so a test by anybody else has nothing to find.
    const waitsForSharer = share === null && resource.readiness.kind === 'source_unavailable'
        && isTeamCredentialShareAgainReason(resource.readiness.reason);

    return frame(
        <>
            {view.catalogResource?.mayBroker && view.catalogResource.sourcePresentation?.kind === 'connected_service'
                ? <TeamCredentialRecipientQuotaRows scope={context.scope} resourceId={resourceId} />
                : null}
            <ItemGroup>
                {notice ?? shareAgain.notice ? (
                    <SurfaceStateCard
                        testID="team-credential-notice"
                        kind="error"
                        size="line"
                        title={notice ?? shareAgain.notice ?? ''}
                        accessibilitySemantics="alert"
                    />
                ) : null}
                <Item
                    testID="team-credential-source"
                    title={t('teams.credentials.detail.sourceLabel')}
                    detail={resourceSourceLabel(resource)}
                    showChevron={false}
                />
                <Item
                    testID="team-credential-state"
                    // A short label, the state as its description: the cause, then the last test's answer while
                    // there is one, else whom to ask or how it is delivered.
                    title={t('teams.authentication.detail.status')}
                    subtitle={[status.cause, shareAgain.what, shareAgain.newAccounts, testResult?.code ? ownerHandoff ?? delivery : testResult?.message ?? ownerHandoff ?? delivery]
                        .filter(Boolean).join('\n')}
                    subtitleLines={0}
                    showChevron={false}
                    // Test or the repair is an operation: beside the label while it fits, beneath it on a phone.
                    accessoryLayout="adaptive"
                    rightElement={rowRecovery?.destination === 'share_again' ? (
                        // The page's one thing to do while nobody can use the share.
                        <RoundButton
                            testID="team-credential-share-again"
                            size="small"
                            title={teamCredentialRecoveryLabel(rowRecovery)}
                            loading={shareAgain.busy}
                            disabled={busy || !shareAgain.ready}
                            onPress={shareAgain.press}
                        />
                    ) : rowRecovery ? (
                        <RoundButton
                            testID="team-credential-recovery"
                            size="small"
                            display="secondary"
                            title={teamCredentialRecoveryLabel(rowRecovery)}
                            disabled={busy}
                            onPress={() => openCredentialRecovery(rowRecovery, {
                                router, address: context.address, resourceId, reload: view.reload,
                                ...(resource.source?.kind === 'provider_connection' ? { connectionId: resource.source.connectionId } : {}),
                            })}
                        />
                    ) : waitsForSharer ? undefined : (
                        <RoundButton
                            testID="team-credential-test"
                            size="small"
                            display="secondary"
                            title={t('settingsProviders.detail.testConnection')}
                            loading={testBusy}
                            // Test registers its own approval, so it shares this
                            // screen's approval custody: starting a second unresolved
                            // Action would orphan the decision already waiting.
                            disabled={testBusy || busy}
                            onPress={async () => {
                                if (testBusy || busy) return;
                                const requestedTargetKey = targetKey;
                                setTestBusy(true);
                                setTestResult(null);
                                try {
                                    const outcome = await testTeamCredentialResource({
                                        scope: context.scope,
                                        teamId: context.address.teamId,
                                        resourceId,
                                        handlers: {
                                            // Test is the one intent whose whole value
                                            // is its answer. A deferred approval must
                                            // still deliver that readiness, not a bare
                                            // "it ran".
                                            onApprovalSucceeded: (result) => {
                                                if (currentTargetKey.current !== requestedTargetKey) return;
                                                setTestResult(presentTestResult(result));
                                            },
                                            onApprovalFailed: (code) => {
                                                if (currentTargetKey.current !== requestedTargetKey) return;
                                                setTestResult({ message: credentialApprovalFailureMessage(code), code });
                                            },
                                        },
                                    });
                                    if (currentTargetKey.current !== requestedTargetKey) return;
                                    if (outcome.kind === 'succeeded') {
                                        setTestResult(presentTestResult(outcome.value));
                                    } else {
                                        setTestResult({ message: credentialFailureMessage(outcome.failure), code: outcome.failure.code ?? undefined });
                                    }
                                } catch (cause) {
                                    if (currentTargetKey.current !== requestedTargetKey) return;
                                    if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration);
                                    else setTestResult({ message: t('teams.errors.generic') });
                                } finally {
                                    if (currentTargetKey.current === requestedTargetKey) setTestBusy(false);
                                }
                            }}
                        />
                    )}
                />
                {testResult?.code && testResult.message !== null ? (
                    <SurfaceStateCard
                        key={`${testResult.code}:${testResult.detail ?? ''}`}
                        testID="team-credential-test-result"
                        kind="error"
                        size="line"
                        title={testResult.message}
                        diagnosticCode={testResult.code}
                        diagnosticDetail={testResult.detail}
                        accessibilitySemantics="alert"
                    />
                ) : null}
                {share?.kind === 'unavailable' ? (
                    <SurfaceStateCard
                        testID="team-credential-share-unavailable"
                        kind="error"
                        size="line"
                        title={t('teams.credentials.share.checkFailed')}
                        action={{ label: t('teams.unavailable.retry'), onPress: shares.reload, testID: 'team-credential-share-retry' }}
                    />
                ) : null}
                {share?.kind === 'needs_key' ? (
                    <SurfaceStateCard
                        testID="team-credential-share-needs-key"
                        kind="unavailable"
                        size="line"
                        title={t('teams.credentials.share.keyEditBody')}
                        action={{ label: t('teams.credentials.share.keyAction'),
                            onPress: () => router.push(ACCOUNT_ENCRYPTION_SETTINGS_PATH), testID: 'team-credential-share-open-encryption' }}
                    />
                ) : null}
                {capabilities.managePolicy ? <Item
                    testID="team-credential-use-policy"
                    title={t('teams.credentials.usePolicy.label')}
                    detail={sessionUsePolicyLabel(resource.sessionUsePolicy)}
                    subtitle={resource.sessionUsePolicy === 'team_visibility_required'
                        ? t('teams.credentials.usePolicy.visibilityNote')
                        : undefined}
                    showChevron={false}
                /> : null}
                {resource.source !== null ? capabilities.updateBrokerPlacement && resource.brokerPlacement?.kind === 'machine'
                    ? <CustodianBrokerLocationRow context={context} resource={resource} busy={busy} />
                    : <BrokerLocationRow context={context} resource={resource} busy={busy} />
                    : null}
            </ItemGroup>

            {capabilities.refreshDirectMaterial ? (
                <ItemGroup>
                    <Item
                        testID="team-credential-preparation"
                        title={t('teams.credentials.directReadiness.title')}
                        subtitle={[(preparationPending === null
                            ? undefined
                            : preparationPending === 0
                                ? t('teams.credentials.directReadiness.allReady')
                                : t('session.access.preparationPending', { count: preparationPending })) ?? t('teams.credentials.directReadiness.automatic'),
                        shareAgain.withoutCopy].filter(Boolean).join('\n')}
                        subtitleLines={0}
                        showChevron={false}
                        rightElement={(
                            <RoundButton
                                testID="team-credential-preparation-refresh"
                                size="small"
                                display="secondary"
                                title={t('teams.credentials.directReadiness.check')}
                                loading={preparationBusy}
                                // All user intents share the Action admission owner.
                                disabled={preparationBusy || busy}
                                onPress={async () => {
                            if (preparationBusy || busy) return;
                            const requestedTargetKey = targetKey;
                            setPreparationBusy(true);
                            setNotice(null);
                            try {
                                const outcome = await getTeamCredentialPreparation({
                                    scope: context.scope,
                                    teamId: context.address.teamId,
                                    resourceId,
                                    signal: actionLifetime.current?.signal,
                                });
                                if (currentTargetKey.current !== requestedTargetKey) return;
                                if (outcome.kind === 'failed') {
                                    setNotice(credentialFailureMessage(outcome.failure));
                                    return;
                                }
                                setPreparationPending(outcome.value.counts.pending);
                            } catch (cause) {
                                if (currentTargetKey.current !== requestedTargetKey) return;
                                if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration);
                                else setNotice(t('teams.errors.generic'));
                            } finally {
                                if (currentTargetKey.current === requestedTargetKey) setPreparationBusy(false);
                            }
                        }}
                            />
                        )}
                    />
                </ItemGroup>
            ) : null}

            <ItemGroup>
                {capabilities.manageAudience ? (
                    <Item
                        testID="team-credential-open-access"
                        icon={<Icon name="users" />}
                        title={t('teams.credentials.detail.access')}
                        detail={audienceSummary(resource)}
                        onPress={() => router.push(teamCredentialAccessPath(context.address, resourceId))}
                    />
                ) : null}
                {capabilities.managePolicy ? (
                    <Item
                        testID="team-credential-open-request-policy"
                        icon={<Icon name="shield-check" />}
                        title={t('teams.credentials.requestPolicy.title')}
                        detail={requestPolicySummary(resource)}
                        onPress={() => router.push(teamCredentialRequestPolicyPath(context.address, resourceId))}
                    />
                ) : null}
                {capabilities.manageAudience || capabilities.managePolicy || capabilities.manageLimits ? (
                    <Item
                        testID="team-credential-open-activity"
                        icon={<Icon name="clock-counter-clockwise" />}
                        title={t('teams.credentials.detail.activity')}
                        onPress={() => router.push(teamCredentialActivityPath(context.address, resourceId))}
                    />
                ) : null}
                {capabilities.manageLimits ? (
                    <Item
                        testID="team-credential-open-limits"
                        icon={<Icon name="speedometer" />}
                        title={t('teams.credentials.detail.limits')}
                        onPress={() => router.push(teamCredentialLimitsPath(context.address, resourceId))}
                    />
                ) : null}
                <Item
                    testID="team-credential-open-usage"
                    icon={<Icon name="chart-bar" />}
                    title={t('teams.credentials.detail.usage')}
                    onPress={() => router.push(teamCredentialUsagePath(context.address, resourceId))}
                />
                {(externalApiAvailability.available
                    ? capabilities.managePolicy || capabilities.readOwnExternalApiKeys === true
                    : capabilities.managePolicy && externalApiAvailability.reason === 'home_not_public_https'
                ) ? (
                    <Item
                        testID="team-credential-open-external-api"
                        icon={<Icon name="globe" />}
                        title={t('teams.credentials.externalApi.title')}
                        // "Available" is a short value; a reason is a sentence and reads as the description.
                        detail={externalApiAvailability.available ? t('teams.credentials.state.available') : undefined}
                        subtitle={externalApiAvailability.available
                            ? undefined
                            : externalApiAvailability.reason === 'home_not_public_https'
                                ? t('teams.credentials.externalApi.publicHttpsRequired')
                                : t('teams.credentials.externalApi.unavailable')}
                        subtitleLines={0}
                        onPress={() => router.push(teamCredentialExternalApiPath(context.address, resourceId))}
                    />
                ) : null}
                {context.canMutate && (capabilities.updateBrokerPlacement || capabilities.narrowDisclosure || capabilities.managePolicy) ? (
                    <Item
                        testID="team-credential-open-edit"
                        icon={<Icon name="pencil-simple" />}
                        title={t('teams.credentials.detail.edit')}
                        onPress={() => router.push(teamCredentialEditPath(context.address, resourceId))}
                    />
                ) : null}
            </ItemGroup>

            {(capabilities.delete || (resource.enabled && capabilities.disable) || (!resource.enabled && capabilities.enable)) ? (
                // The lifecycle closes the page as one quiet row: turning it off or on, then deleting it,
                // destructive and last (one button row, not rows in a sheet).
                <ItemGroup surface="none">
                    <SectionButtonRow trailing={capabilities.delete ? (
                        <RoundButton
                            testID="team-credential-delete"
                            size="small"
                            display="destructive"
                            title={t('teams.credentials.delete.action')}
                            loading={busy}
                            disabled={busy}
                                onPress={async () => {
                                    const requestedTargetKey = targetKey;
                                    const signal = actionLifetime.current?.signal;
                                    if (!signal || signal.aborted) return;
                                    if (currentTargetKey.current !== requestedTargetKey) return;
                                    setMutating(true);
                                    setNotice(null);
                                    try {
                                        const outcome = await deleteTeamCredentialResource({
                                            scope: context.scope,
                                            address: context.address,
                                            resourceId,
                                            expectedRevision: resource.revision,
                                            signal,
                                            handlers: {
                                                // The resource this screen is about no
                                                // longer exists once the approval runs,
                                                // so staying here would render a
                                                // not-found page over a completed
                                                // action. Leave exactly as an immediate
                                                // delete leaves.
                                                onApprovalSucceeded: () => {
                                                    if (currentTargetKey.current !== requestedTargetKey) return;
                                                    router.replace(teamCredentialsPath(context.address));
                                                },
                                                onApprovalFailed: (code) => {
                                                    if (currentTargetKey.current !== requestedTargetKey) return;
                                                    setNotice(credentialDeleteFailureMessage({ code }));
                                                },
                                            },
                                        });
                                        if (currentTargetKey.current !== requestedTargetKey) return;
                                        if (outcome.kind === 'succeeded') {
                                            router.replace(teamCredentialsPath(context.address));
                                            return;
                                        }
                                        // The Home named this refusal; the screen shows
                                        // the recovery that refusal actually implies.
                                        setNotice(credentialDeleteFailureMessage(outcome.failure));
                                    } catch (cause) {
                                        if (currentTargetKey.current !== requestedTargetKey) return;
                                        if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration);
                                        else setNotice(t('teams.errors.generic'));
                                    } finally {
                                        if (currentTargetKey.current === requestedTargetKey) setMutating(false);
                                    }
                                }}
                            />
                    ) : undefined}>
                        {((resource.enabled && capabilities.disable) || (!resource.enabled && capabilities.enable)) ? (
                            <RoundButton
                                testID="team-credential-toggle-enabled"
                                size="small"
                                display="secondary"
                                title={resource.enabled ? t('common.disable') : t('common.enable')}
                                disabled={busy}
                                onPress={async () => {
                            const requestedTargetKey = targetKey;
                            const signal = actionLifetime.current?.signal;
                            if (!signal || signal.aborted) return;
                            if (currentTargetKey.current !== requestedTargetKey) return;
                            setMutating(true);
                            setNotice(null);
                            try {
                                const outcome = await updateTeamCredentialResource({
                                    scope: context.scope,
                                    address: context.address,
                                    resourceId,
                                    expectedRevision: resource.revision,
                                    enabled: !resource.enabled,
                                    signal,
                                    handlers: {
                                        // The projection was already invalidated
                                        // for this exact Team when the approval
                                        // executed; clearing the notice is what
                                        // tells the person their change landed.
                                        onApprovalSucceeded: () => {
                                            if (currentTargetKey.current !== requestedTargetKey) return;
                                            setNotice(null);
                                            void view.reload();
                                        },
                                        onApprovalFailed: (code) => {
                                            if (currentTargetKey.current !== requestedTargetKey) return;
                                            setNotice(credentialApprovalFailureMessage(code));
                                        },
                                    },
                                });
                                if (currentTargetKey.current !== requestedTargetKey) return;
                                if (outcome.kind === 'succeeded') {
                                    fireAndForget(view.reload(), { tag: 'TeamCredentialDetailScreen.revalidate' });
                                } else {
                                    setNotice(credentialFailureMessage(outcome.failure));
                                }
                            } catch (cause) {
                                if (currentTargetKey.current !== requestedTargetKey) return;
                                if (isTeamActionApprovalPendingError(cause)) context.requestApproval(cause.registration);
                                else setNotice(t('teams.errors.generic'));
                            } finally {
                                if (currentTargetKey.current === requestedTargetKey) setMutating(false);
                            }
                        }}
                            />
                        ) : null}
                    </SectionButtonRow>
                </ItemGroup>
            ) : null}
            {refusalLine}
        </>,
    );
});

export const TeamCredentialDetailScreen = React.memo(function TeamCredentialDetailScreen(props: Readonly<{
    serverId: string;
    teamId: string;
    resourceId: string;
}>) {
    return (
        <TeamSection serverId={props.serverId} teamId={props.teamId} title={t('teams.credentials.title')} description={t('teams.pages.credentialDetail')} childRendersHeader>
            {(context, conditionBanners) => <CredentialDetail context={context} resourceId={props.resourceId} conditionBanners={conditionBanners} />}
        </TeamSection>
    );
});
