import * as React from 'react';

import { MachineVitalsOverview } from '@/components/machines/vitals/MachineVitalsOverview';
import { ManagedEnrolledMachineSectionsView } from '@/components/settings/machines/managed/ManagedMachineSections';
import { describeMachineRuntimePresence, projectMachineManagedPresence } from '@/utils/sessions/machinePresenceLine';
import { resolveManagedInstallationRecovery } from '@/components/settings/machines/managed/managedCreationPresentation';
import { splitHappierBannerPoint } from '@happier-dev/plugin-ui/presentation';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Icon } from '@/components/ui/icons/Icon';
import { ManagedMachineStateRow, type ManagedLifecycleHandlers } from '@/components/settings/machines/managed/ManagedMachineStateRow';
import { readProjectedManagedAsleepWake } from '@/sync/domains/pending/managedWakeProjection';
import { useOpenManagedMachineStartApprovalId } from '@/hooks/inbox/useOpenManagedMachineStartApprovalId';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { CheckoutReachabilityScope } from '@/components/workspaces/reachability/checkoutReachability';
import { canAttemptMachineSpawn } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';
import { KEEP_ENCRYPTION_KEYS_COMMAND, readMachineEnrollmentRecovery } from '@/sync/domains/machines/machineDaemonRpcErrors';
import { machineResourceStore } from '@/sync/domains/machines/resources/machineResourceStore';
import { readMachineMonitoringMode } from '@/sync/domains/machines/resources/useMachineMonitoringMode';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { MachineWhatRunsHereSection } from './MachineWhatRunsHereSection';
import { t } from '@/text';

import { MachineResourcesAskBlock } from '@/components/machines/resources/ask/MachineResourcesAskBlock';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useMachinePageState } from './machinePageContext';
import { MachineSetupTiles } from './MachineSetupTiles';
import { MachineWorkHereSection } from './MachineWorkHereSection';
import { MACHINE_OFFLINE_HELP_COMMANDS } from './MachineOfflineNotice';
import { useMachinesDoor } from './machinesDoor';
import { machinePageHref } from '@/components/settings/machines/collection/machineCollectionModel';
import type { MachinePageTabBodyProps } from './machinePageTabQuery';

/** The offline checks, one point per line of the translated help, with each command in the mono role. */
function offlineHelpPoints() {
    return t('machine.offlineHelp').split('\n')
        .map((line) => line.replace(/^\s*•\s*/, '').trim())
        .filter(Boolean)
        .map((line) => splitHappierBannerPoint(line, MACHINE_OFFLINE_HELP_COMMANDS));
}

/**
 * The machine page's Overview (machine-surfaces-1204 b1, owner-approved 2026-12-04): what blocks use first, then (for a
 * machine Happier created) Managed, then plan 20's vitals body as shipped (CPU, memory, disk, network, Using the most,
 * More from, with Alerts in the vitals sheet's foot), How it's set up, Work here (rows that push the machine's sessions, terminals, and runs and
 * workflows), What runs here and Ask an agent. Project work and This machine live in Settings, Automations in Services,
 * and what is on the machine in Agents & tools.
 */
export function MachineOverview(props: MachinePageTabBodyProps) {
    const { target, managedEnrolled, refreshKey, reload } = useMachinePageState();
    const vitalsPresented = useLayoutPresentationActive();
    const machine = target.machine;
    const { binding } = useServerCredentialAccountScopeBinding(target.serverId);
    const machineAccountScope = binding?.isCurrent() ? binding.scope : null;
    const canSpawn = React.useMemo(
        () => props.online && canAttemptMachineSpawn({ machine: machine ?? undefined, selectedMachineId: props.machineId, scope: machineAccountScope }),
        [machine, props.machineId, machineAccountScope, props.online],
    );
    const runtimePresence = machine ? describeMachineRuntimePresence(machine, undefined,
        projectMachineManagedPresence(machine, managedEnrolled.machine, props.machineName), machineAccountScope) : null;
    const retryVitals = props.online === false && runtimePresence?.unreachableFromHome === true
        && readMachineMonitoringMode(machine?.metadata ?? null) !== 'off';
    const [retrying, setRetrying] = React.useState(false);
    const retry = React.useCallback(async () => {
        setRetrying(true);
        try {
            await Promise.all([
                reload(),
                retryVitals && binding?.isCurrent()
                    ? machineResourceStore.retry({ serverId: props.serverId, expectedAccountId: binding.scope.accountId,
                        machineId: props.machineId, view: 'overview' })
                    : undefined,
            ]);
        } finally {
            setRetrying(false);
        }
    }, [binding, props.machineId, props.serverId, reload, retryVitals]);
    const offlineRetry = React.useMemo(() => ({ onPress: () => void retry(), loading: retrying }), [retry, retrying]);
    const { setParams } = props;
    const openProcesses = React.useCallback(() => setParams({ id: 'processes' }), [setParams]);
    const openIsolation = React.useCallback(() => setParams({ id: 'security', page: 'isolation' }), [setParams]);
    const openSecurity = React.useCallback(() => setParams({ id: 'security' }), [setParams]);
    const openGuard = React.useCallback(() => setParams({ id: 'guard' }), [setParams]);
    const openTools = React.useCallback(() => setParams({ id: 'tools' }), [setParams]);
    const openSettings = React.useCallback(() => setParams({ id: 'settings' }), [setParams]);
    const door = useMachinesDoor();
    const reachabilityScope = React.useMemo(() => ({ serverId: props.serverId, machineId: props.machineId }), [props.serverId, props.machineId]);

    // A Start waiting for you on a created machine whose record this Account can't read: the asleep row names it.
    const startApprovalId = useOpenManagedMachineStartApprovalId(managedEnrolled.machine === undefined
        && machine?.managedInputRuntime?.asleepWake ? machine.managedMachineRef : null);
    const router = useRouter();
    const openComputer = React.useCallback(() => router.push(machinePageHref({ door, target: { machineId: props.machineId, serverId: props.serverId },
        page: 'computer' }) as never), [door, props.machineId, props.serverId, router]);
    const reviewStart = React.useMemo<ManagedLifecycleHandlers>(() => startApprovalId ? { review: () => router.push(buildApprovalHref(startApprovalId, props.serverId)) } : NO_HANDLERS,
    [router, startApprovalId, props.serverId]);

    if (!machine || !runtimePresence) return null;
    const enrollmentRecovery = readMachineEnrollmentRecovery(machine.operationProtocolCapabilities);
    // A created machine whose Happier went quiet says so once, on its recovery row with Restart (TH D6): the vitals
    // body then shows what it last reported without a second offline banner and Try again.
    const managedMachine = managedEnrolled.machine;
    const managedRecoveryExplains = managedMachine !== undefined && props.online === false
        && resolveManagedInstallationRecovery(managedMachine, null, { guestOnline: false }) === 'restartDaemon';
    // Plan 20's vitals body: live while this tab is shown, its history and Alerts line. Offline, it opens with the one
    // banner that says what being offline means, so it leads the page: the cause before the work it blocks (TH D-I).
    const offlineExplained = machine.pairingRequired || runtimePresence.nextAction !== 'retry' || managedRecoveryExplains;
    const vitals = (
        <React.Activity mode={vitalsPresented ? 'visible' : 'hidden'}>
            <MachineVitalsOverview serverId={props.serverId} machine={machine} machineName={props.machineName} online={props.online}
                onOpenProcesses={openProcesses}
                nativePresenceWord={runtimePresence.nativeWord} runtimePresence={runtimePresence}
                offlineRetry={runtimePresence.nextAction === 'retry' && !managedRecoveryExplains ? offlineRetry : undefined}
                offlineExplained={offlineExplained} />
        </React.Activity>
    );
    // A created machine whose managed record this Account can't read (once that read settles) still says what wakes it,
    // with the same line the record's state row uses, from the Home's projected rule; the picker says it the same way.
    const projectedWake = managedMachine === undefined && managedEnrolled.entry !== undefined
        && managedEnrolled.entry.status !== 'loading' ? machine.managedInputRuntime?.asleepWake : undefined;
    return (
        // The vitals banner says once that the machine is offline; the sections below inherit it, never repeat it.
        <CheckoutReachabilityScope scope={reachabilityScope}>
            {/* An offline machine is a fact, not a fault: the vitals body below says it once, in its quiet banner above
                what the machine last reported (lab `rv` OS 3). Only a machine that is online but still cannot start
                sessions gets the checks. */}
            {enrollmentRecovery ? (
                <AttentionBanner
                    testID="machine-detail-enrollment-recovery"
                    tone="warning"
                    title={t('machineDetailPage.recovery.enrollmentRequired')}
                    {...(machine.isShared === false
                        ? { points: [splitHappierBannerPoint(t('machineDetailPage.recovery.enrollmentOwner', { command: KEEP_ENCRYPTION_KEYS_COMMAND }), [KEEP_ENCRYPTION_KEYS_COMMAND])] }
                        : { description: t('machineDetailPage.recovery.enrollmentMember') })}
                />
            ) : props.online && !runtimePresence.showStatus && !canSpawn ? (
                <AttentionBanner
                    testID="machine-detail-unavailable"
                    tone="warning"
                    title={t('machineDetailPage.unavailableTitle')}
                    points={offlineHelpPoints()}
                    action={{ label: t('common.retry'), onPress: () => void retry(), loading: retrying, disabled: retrying }}
                />
            ) : null}
            {projectedWake ? (
                <ItemGroup>
                    <ManagedMachineStateRow name={props.machineName} mark={<Icon name="desktop" />} leadWithLine
                        state={{ kind: 'stoppedStorage', wake: readProjectedManagedAsleepWake(projectedWake), startWaiting: startApprovalId !== null }}
                        handlers={reviewStart} testID="machine-detail-asleep-wake" />
                </ItemGroup>
            ) : null}

            {/* A machine Happier created explains itself first (lab m-detail): Keep it, Managed from and
                what it was made with, beside its receipt, before the sections every machine has. */}
            <ManagedEnrolledMachineSectionsView enrolled={managedEnrolled} />

            {/* Vitals lead (machine-surfaces-1204 b1), as shipped: CPU, memory, disk and network, what uses the most and
                what else the machine reports. Offline, they open with the one banner that says so. */}
            {vitals}

            {/* How it's set up: five facts from their owners, each opening its setting. */}
            <MachineSetupTiles serverId={props.serverId} machine={machine} online={props.online === true} onOpenIsolation={openIsolation} onOpenSandboxes={openSecurity}
                onOpenComputer={openComputer} onOpenGuard={openGuard} onOpenAgents={openTools} onOpenSettings={openSettings} />

            {/* Work here: sessions, terminals, and runs and workflows, each one row pushing its full list. */}
            <MachineWorkHereSection serverId={props.serverId} machineId={props.machineId} accountScope={machineAccountScope}
                online={props.online} isServerSwitching={target.isServerSwitching} refreshKey={refreshKey} accessRole={machine.access?.role} />

            {/* What runs here (pfc-redesign mOv): the Environments this Machine runs, with the one environment row. */}
            <MachineWhatRunsHereSection serverId={props.serverId} machineId={props.machineId} lifetime={binding ?? null} />

            {/* The page answers first; the agent is there when it is not enough: one line and its prompts (lab b1 `ask`). */}
            <MachineResourcesAskBlock serverId={props.serverId} machineId={props.machineId} machineName={props.machineName}
                presentation="compact" runtimePresence={runtimePresence} />
        </CheckoutReachabilityScope>
    );
}

/** Without its managed record this Account holds no power action; the row only says what wakes the machine. */
const NO_HANDLERS: ManagedLifecycleHandlers = {};
