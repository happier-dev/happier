import * as React from 'react';
import { useNewSessionEntryRouter as useRouter } from '@/components/sessions/new/navigation/newSessionEntry';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { useOpenUnscopedExternalSessionsBrowse } from '@/components/appShell/destinations/useCompactAppDestinations';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SessionGettingStartedSummary } from '@/components/sessions/guidance/SessionGettingStartedSummary';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useActiveMachineFacts, useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { buildMachineAddHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { resolveMachineActionCandidates } from '@/utils/sessions/resolveMachineActionCandidates';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';

import type { SessionGettingStartedDecisionKind } from '@/components/sessions/guidance/gettingStartedModel';
import { Icon } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useTabBarNewSessionPress } from '@/components/ui/navigation/TabBarNewSessionButton';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import { buildNewSessionLaunchRouteParams } from '@/components/sessions/new/navigation/newSessionRouteParams';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';

type SessionsListEmptyStateKind = Extract<
    SessionGettingStartedDecisionKind,
    'create_session' | 'connect_machine' | 'start_daemon' | 'select_session'
>;

type SessionsListEmptyStateProps = Readonly<{
    kind: SessionsListEmptyStateKind;
    targetLabel: string;
    surface?: 'default' | 'sidebar';
}>;

export function SessionsListEmptyState(props: SessionsListEmptyStateProps) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const startNewSession = useTabBarNewSessionPress();
    const activeServer = useActiveServerSnapshot();
    const allMachines = useActiveMachineFacts();
    const accountScope = useActiveServerAccountScope(activeServer.serverId);
    useMachineReachabilityRevision(accountScope !== null, accountScope ?? undefined);
    const machines = resolveMachineActionCandidates(accountScope, allMachines);
    const machineNames = resolveMachineDisplayNames(allMachines);

    const handleStartSession = React.useCallback((machineId: string) => {
        const serverId = String(activeServer.serverId ?? '').trim();
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!serverId || !lifetime) return;
        openSessionAuthoringSeed({
            seed: { placement: { kind: 'exactTarget', serverId, machineId } },
            scope: lifetime.scope,
            isCurrent: lifetime.isCurrent,
            navigateToNewSession: ({ draftId }) => router.push({
                pathname: '/new', params: buildNewSessionLaunchRouteParams({ draftId }),
            }),
        });
    }, [activeServer.serverId, router]);

    const handleOpenSetup = React.useCallback(() => {
        router.push(buildMachineAddHref({ path: 'thisComputer' }) as never);
    }, [router]);
    const handleBrowse = useOpenUnscopedExternalSessionsBrowse();
    if (props.kind === 'connect_machine') {
        return (
            <View testID="sessions-empty-state-list" style={{ paddingTop: theme.space.s12 }}>
                <View testID={`session-getting-started-kind-${props.kind}`} style={{ width: 0, height: 0, overflow: 'hidden' }} />
                <SurfaceStateCard
                    testID="sessions-empty-state-first-run"
                    kind="empty"
                    size="pane"
                    scene="firstRun"
                    title={t('sessionsList.emptyState.title')}
                    reason={t('sessionsList.emptyState.firstRunLine')}
                    action={{
                        testID: 'sessions-empty-state-first-run-action',
                        label: t('commandPalette.commands.newSessionTitle'),
                        onPress: startNewSession,
                    }}
                    secondaryAction={handleBrowse ? {
                        testID: 'sessions-empty-state-earlier-sessions',
                        label: t('externalSessions.browseOpenExisting'),
                        onPress: handleBrowse,
                    } : undefined}
                />
            </View>
        );
    }

    return (
        <View testID="sessions-empty-state-list" style={{ paddingTop: theme.space.s12 }}>
            <View testID={`session-getting-started-kind-${props.kind}`} style={{ width: 0, height: 0, overflow: 'hidden' }} />
            {props.surface === 'sidebar' ? (
                <SessionGettingStartedSummary
                    testID="sessions-empty-state-summary"
                    titleTestID="sessions-empty-state-title"
                    descriptionTestID="sessions-empty-state-description"
                    kind={props.kind}
                    targetLabel={props.targetLabel}
                    surface="sidebar"
                />
            ) : (
                <SessionGettingStartedSummary
                    testID="sessions-empty-state-summary"
                    titleTestID="sessions-empty-state-title"
                    descriptionTestID="sessions-empty-state-description"
                    kind={props.kind}
                    targetLabel={props.targetLabel}
                />
            )}

            <View style={{ alignItems: 'center', gap: theme.space.s8 }}>
                <RoundButton testID="sessions-empty-state-new-session" size="small" display="ghost" title={t('commandPalette.commands.newSessionTitle')} onPress={startNewSession} />
                {handleBrowse ? (
                    <RoundButton testID="sessions-empty-state-earlier-sessions" size="small" display="inverted"
                        title={t('externalSessions.browseOpenExisting')} onPress={handleBrowse} />
                ) : null}
            </View>
            {props.kind === 'create_session' && machines.length > 0 ? (
                <ItemGroup title={t('sessionsList.emptyState.actionsTitle')}>
                    {machines.map((machine) => {
                        const machineLabel = machineNames.get(machine.id)!;
                        return (
                            <Item
                                key={machine.id}
                                testID={`sessions-empty-state-machine:${machine.id}`}
                                title={t('sessionsList.emptyState.startSessionOnMachine', { machine: machineLabel })}
                                subtitle={t('sessionsList.emptyState.startSessionOnMachineSubtitle')}
                                icon={<Icon name="desktop" size={20} color={theme.colors.text.secondary} />}
                                onPress={() => handleStartSession(machine.id)}
                            />
                        );
                    })}
                </ItemGroup>
            ) : null}

            {props.kind === 'start_daemon' ? (
                <ItemGroup>
                    <Item
                        testID="sessions-empty-state-open-setup"
                        title={t('setupOnboarding.openSetupAction')}
                        subtitle={t('sessionsList.emptyState.reconnectMachineActionSubtitle')}
                        icon={<Icon name="desktop" size={20} color={theme.colors.text.secondary} />}
                        onPress={handleOpenSetup}
                    />
                </ItemGroup>
            ) : null}
        </View>
    );
}
