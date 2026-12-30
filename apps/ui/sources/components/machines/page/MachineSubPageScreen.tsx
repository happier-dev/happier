import * as React from 'react';
import { RefreshControl } from 'react-native';
import { useHappierCollectionLayout } from '@happier-dev/plugin-ui/presentation';

import { Redirect, Stack, useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { AgentSignInPaneHost } from '@/components/machines/agents/AgentSignInPaneHost';
import { MachineProjectTerminalsSection } from '@/components/machines/MachineProjectTerminalsSection';
import { MachineOwnWorkflowRunsSection } from '@/components/machines/runs/MachineOwnWorkflowRunsSection';
import { MachineRunsSection } from '@/components/machines/runs/MachineRunsSection';
import { MachineSharedWorkflowRunsSection } from '@/components/machines/runs/MachineSharedWorkflowRunsSection';
import { MachineRecentSessionsSection } from '@/components/machines/sessions/MachineRecentSessionsSection';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { MachineAgentsSection } from '@/components/machines/agents/MachineAgentsSection';
import { MachineDetailsSection } from '@/components/machines/details/MachineDetailsSection';
import { MachineDoctorPageBody } from '@/components/machines/doctorSnapshot/MachineDoctorPageBody';
import { MachineTerminalPageBody } from '@/components/machines/terminal/MachineTerminalPageBody';
import { MachineComputerUseSection } from '@/components/machines/computer/MachineComputerUseSection';
import { BrowserTabGroupsBody } from '@/components/browser/tabGroups/BrowserTabGroupsPage';
import { MachineComputerScreen } from '@/components/computer/MachineComputerScreen';
import { MachineAlertsPage } from '@/components/machines/vitals/MachineAlertsPage';
import { MachineDirectConnectionSection } from '@/components/settings/connections/DirectConnectionSettings';
import { machinePageHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { isMachineDisplayHydrating } from '@/utils/sessions/machineDisplayNames';
import { runRefreshDiagnosticAction } from '@/utils/system/userInteractionDiagnostics';
import { sync } from '@/sync/sync';

import { MachineNotFoundPage } from './MachineNotFoundPage';
import { MachineTabSubHead } from './MachineTabSubHead';
import { useNavigationTitleChromeShowsTitle } from '@/components/ui/layout/navigationTitleChrome';
import { useMachinesDoor } from './machinesDoor';
import { isMachineSubPageId, MACHINE_SUB_PAGE_TITLE_KEYS, machineSubPageMovedToTab, type MachineSubPageId } from './machineSubPages';
import { useMachinePageTarget, type MachinePageTarget } from './useMachinePageTarget';
import { useMachinePagePresenceTarget } from './machinePagePresence';

/**
 * A page "This machine" pushes in the detail pane (lab `DD`), in both doors, with the one head every page a machine
 * pushes uses (`MachineTabSubHead`, FA1 #9): the way back named for the machine, the page's name, in the machine
 * page's own wide column. Then the section that owns it, moved here from
 * the machine page, not rewritten. Each keeps the reload it had in the page's refresh.
 */
export function MachineSubPageScreen() {
    const language = usePreferredLanguage();
    const params = useLocalSearchParams<{ page?: string }>();
    const page = params.page;
    const target = useMachinePageTarget('full', { captureLastSeenOnOpen: page === 'details' });
    const door = useMachinesDoor();
    const router = useRouter();
    const hostedInCollection = useHappierCollectionLayout() !== null;
    // Title chrome changes the top inset; the shared page header owns the named route Up.
    const underChrome = useNavigationTitleChromeShowsTitle();
    const [refreshKey, bumpRefreshKey] = React.useReducer((value: number) => value + 1, 0);
    const [isRefreshing, setIsRefreshing] = React.useState(false);
    const { serverId, machineId } = target;
    const handleRefresh = React.useCallback(async () => {
        if (!machineId) return;
        setIsRefreshing(true);
        try {
            await runRefreshDiagnosticAction({ action: 'pull_to_refresh', screen: 'machine_detail' }, async () => {
                bumpRefreshKey();
                await sync.refreshMachines({ serverId, machineId });
            });
        } finally {
            setIsRefreshing(false);
        }
    }, [machineId, serverId]);
    // The way back names the machine once its name is read; while its details are still being read it says Back,
    // never the loading placeholder as if it were the name.
    const backLabel = target.machine && !isMachineDisplayHydrating(target.machine) ? target.machineName : t('machine.back');
    const screenOptions = React.useMemo(() => ({
        headerShown: !hostedInCollection,
        headerTitle: '',
        headerBackVisible: false,
    } as const), [language, hostedInCollection]);

    const pageHref = target.machineId ? machinePageHref({ door, target: { machineId: target.machineId, serverId: target.serverId || undefined } }) : null;
    const goBack = React.useCallback(() => {
        if (!pageHref) return;
        const result = runGuardedNavigation(() => router.dismissTo(pageHref as never));
        if (result !== true) fireAndForget(result, { tag: 'MachineSubPage.back' });
    }, [pageHref, router]);
    const refreshControl = React.useMemo(
        () => <RefreshControl refreshing={isRefreshing} onRefresh={handleRefresh} />,
        [handleRefresh, isRefreshing],
    );
    if (!isMachineSubPageId(page)) {
        // A page that moved into a tab (Security, Network, Sharing, Isolation, Tools) opens its place there; anything else opens the machine.
        const movedTo = machineSubPageMovedToTab(page);
        const href = movedTo && target.machineId
            ? machinePageHref({ door, target: { machineId: target.machineId, serverId: target.serverId || undefined }, tab: movedTo })
            : pageHref;
        return href ? <Redirect href={href as never} /> : null;
    }

    if (!target.machine && !target.isHydratingMachine) return <MachineNotFoundPage />;

    const content = (
        <ItemList pageColumn="wide" refreshControl={refreshControl} keyboardShouldPersistTaps="handled">
            <MachineTabSubHead
                testID={`machine-sub-page-header-${page}`}
                placement="page"
                underNativeChrome={underChrome}
                title={t(MACHINE_SUB_PAGE_TITLE_KEYS[page])}
                back={!pageHref ? null : { label: backLabel, onPress: goBack, testID: `machine-sub-page-back-${page}` }}
                description={page === 'agents' ? t('machineAgents.sectionDescription')
                    : target.machine && page === 'computer' ? t('computerUse.providers.pageDescription', { machine: target.machineSentenceName })
                    : target.machine && page === 'browser' ? t('browserPresence.tabGroups.pageDescription', { machine: target.machineSentenceName }) : null}
            />
            {target.machine ? (
                <MachineSubPageBody page={page} target={target} machine={target.machine} refreshKey={refreshKey} />
            ) : (
                <ItemGroup surface="none">
                    <SurfaceStateCard testID="machine-detail-loading" kind="loading" title={t('common.loading')} />
                </ItemGroup>
            )}
        </ItemList>
    );

    return (
        <>
            <Stack.Screen options={screenOptions} />
            {page === 'agents' ? (
                // An agent's own sign-in opens in this page's bottom pane (lab agent-setup T1).
                <AgentSignInPaneHost scopeId={`machine:${target.machineId}`} main={content} />
            ) : content}
        </>
    );
}

function MachineSubPageBody(props: Readonly<{
    page: MachineSubPageId;
    target: MachinePageTarget;
    machine: Machine;
    refreshKey: number;
}>) {
    const { voiceSummon, agentId } = useLocalSearchParams<{ voiceSummon?: string; agentId?: string }>();
    const { machine } = props;
    const target = useMachinePagePresenceTarget(props.target);
    const serverId = target.serverId;
    switch (props.page) {
        case 'agents':
            // The page's header is already "Agents": the section does not repeat it.
            return <MachineAgentsSection serverId={serverId} machineId={machine.id} machineName={target.machineSentenceName} titled={false}
                {...(agentId ? { openAgentId: agentId } : {})} />;
        case 'terminal':
            return <MachineTerminalPageBody machine={machine} serverId={serverId} isServerSwitching={target.isServerSwitching} refreshKey={props.refreshKey} />;
        case 'computer':
            return <>
                <MachineComputerScreen serverId={serverId} machineId={machine.id}
                    voiceTargetKind={voiceSummon === 'window' || voiceSummon === 'display' ? voiceSummon : undefined} />
                <MachineComputerUseSection serverId={serverId} machineId={machine.id} machineName={target.machineSentenceName} online={target.online === true} />
            </>;
        case 'browser':
            return <BrowserTabGroupsBody underPageHead serverId={serverId} machineId={machine.id} machineName={target.machineSentenceName} />;
        case 'connection':
            return <MachineDirectConnectionSection serverId={serverId} machineId={machine.id} machineName={target.machineSentenceName} />;
        case 'doctor':
            return <MachineDoctorPageBody machine={machine} serverId={serverId} switchReady={target.switchReady} refreshKey={props.refreshKey} />;
        case 'details':
            return <MachineDetailsSection machine={machine} serverId={serverId} lastSeenAtOnOpen={target.lastSeenAtOnOpen} />;
        case 'alerts':
            return <MachineAlertsPage serverId={serverId} machine={machine} machineName={target.machineSentenceName} />;
        case 'sessions':
            return <MachineRecentSessionsSection machineId={machine.id} serverId={serverId} />;
        case 'terminals':
            return <MachineProjectTerminalsSection machineId={machine.id} serverId={serverId} />;
        case 'runs':
            return <MachineWorkRunsBody machine={machine} serverId={serverId} online={target.online} isServerSwitching={target.isServerSwitching}
                refreshKey={props.refreshKey} />;
    }
}

/** Runs and workflows: the viewer's workflows here, this machine's runs, then other people's workflows (owner/manager only). */
function MachineWorkRunsBody(props: Readonly<{ machine: Machine; serverId: string; online: boolean | null; isServerSwitching: boolean; refreshKey: number }>) {
    const canManage = canManageMachine(props.machine);
    const lifetime = useServerCredentialAccountScopeBinding(props.serverId).binding ?? null;
    return (
        <>
            <MachineOwnWorkflowRunsSection machineId={props.machine.id} serverId={props.serverId} lifetime={lifetime} />
            <MachineRunsSection machine={props.machine} serverId={props.serverId} online={props.online}
                isServerSwitching={props.isServerSwitching} refreshKey={props.refreshKey} />
            {canManage && lifetime ? (
                <MachineSharedWorkflowRunsSection key={JSON.stringify([serverAccountScopeKeySuffix(lifetime.scope), props.machine.id])}
                    machineId={props.machine.id} lifetime={lifetime} refreshKey={props.refreshKey} />
            ) : null}
        </>
    );
}

