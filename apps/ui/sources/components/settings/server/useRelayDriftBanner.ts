import * as React from 'react';

import { getDefaultSystemTaskRunner } from '@/components/systemTasks';
import { useCachedMachineDoctorSnapshot, type CachedMachineDoctorSnapshot } from '@/components/machines/doctorSnapshot/machineDoctorSnapshotCache';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { machineAdministrationTargetsEqual } from '@/sync/domains/machines/administration/targetSelection';
import { useMachineAdministrationTargetSelection } from '@/sync/domains/machines/administration/useTargetSelection';
import { t } from '@/text';
import { createRelayOriginComparableKey, createRelayUrlComparableKeySafe, resolveKnownRelayEquivalentUrl } from '@/sync/domains/server/relayDrift/relayDriftModel';
import { resolveThisComputerConnection, type ThisComputerDaemonFacts } from '@/sync/domains/server/relayDrift/thisComputerConnection';
import { resolveWebappUrlFromServerUrl } from '@/sync/domains/server/url/resolveWebappUrlFromServerUrl';
import type { RelayDriftBanner } from './relayDriftTypes';
import { useLocalDaemonControl } from '@/components/settings/machines/localControl/useLocalDaemonControl';
import { useAppAccountIdentity } from '@/components/settings/machines/localControl/useThisComputerConnection';
import type { SystemTaskRunner } from '@/components/systemTasks/types';
import { presentThisComputerConnection } from '@/components/settings/machines/localControl/thisComputerConnectionPresentation';

/**
 * Facts from the desktop's own live read of THIS computer's daemon.
 *
 * R10: a banner may only speak about a daemon the app knows something about. The cached doctor
 * snapshot is written only when someone opens Diagnosis (`machineDoctorSnapshotCache`), while
 * `useLocalDaemonControl` refreshes the local status on mount, so on a desktop the live local read
 * is both the fresher fact and usually the only one. It describes this computer whether or not
 * this computer is one of the signed-in account's machines: a daemon signed in to another account
 * (or another Home) is exactly the case no machine list can name (S11).
 *
 * `null` when this computer has no daemon at all: nothing installed and nothing running means
 * nothing that could have drifted, and the relay recorded in a config file is a default, not
 * knowledge of a daemon. Acquiring the first daemon belongs to the setup path.
 */
function daemonFactsFromLocalStatus(
    status: ReturnType<typeof useLocalDaemonControl>['status'],
): ThisComputerDaemonFacts | null {
    if (!status || !status.machineId) {
        return null;
    }
    if (!status.serviceInstalled && !status.daemonRunning) {
        return null;
    }
    return status;
}

function daemonFactsFromDoctorSnapshot(
    cachedDoctorSnapshot: CachedMachineDoctorSnapshot | null,
): ThisComputerDaemonFacts | null {
    if (!cachedDoctorSnapshot) {
        return null;
    }
    const daemonSnapshot = cachedDoctorSnapshot.snapshot.daemonStatus;
    const doctorBackgroundService = cachedDoctorSnapshot.snapshot.serviceHealth?.backgroundService;
    return {
        daemonServerUrl: daemonSnapshot?.server?.serverUrl ?? cachedDoctorSnapshot.snapshot.server.serverUrl ?? null,
        daemonAlternateRelayUrls: [
            daemonSnapshot?.server?.publicServerUrl ?? cachedDoctorSnapshot.snapshot.server.publicServerUrl ?? null,
        ],
        daemonAccountId: daemonSnapshot?.auth?.accountId ?? cachedDoctorSnapshot.snapshot.accountId ?? null,
        needsAuth: daemonSnapshot?.auth?.needsAuth,
        serviceInstalled: daemonSnapshot?.service?.installed ?? doctorBackgroundService?.installed,
        daemonRunning: daemonSnapshot?.service?.running ?? doctorBackgroundService?.running,
    };
}

function readAppSameOriginRelayUrl(): string | null {
    const currentOrigin = typeof window !== 'undefined'
        ? window.location?.origin
        : (globalThis as typeof globalThis & { location?: { origin?: string } }).location?.origin;
    const normalizedOrigin = typeof currentOrigin === 'string' ? currentOrigin.trim() : '';
    return normalizedOrigin || null;
}

function resolveDoctorLocalRelayCandidate(params: Readonly<{
    activeRelayUrl: string;
    doctorSnapshot: CachedMachineDoctorSnapshot | null;
}>): string | null {
    const doctorServer = params.doctorSnapshot?.snapshot.server;
    if (!doctorServer) {
        return null;
    }

    const activeRelayKey = createRelayUrlComparableKeySafe(params.activeRelayUrl);
    if (!activeRelayKey) {
        return null;
    }
    const doctorPublicRelayKey = createRelayUrlComparableKeySafe(doctorServer.publicServerUrl);
    const doctorServerUrl = typeof doctorServer.serverUrl === 'string' ? doctorServer.serverUrl.trim() : '';
    const knownPair = doctorPublicRelayKey
        ? resolveKnownRelayEquivalentUrl({
            activeRelayUrl: params.activeRelayUrl,
            daemonRelayUrl: doctorServerUrl,
            daemonAlternateRelayUrls: [doctorServer.publicServerUrl],
        })
        : null;
    if (knownPair) {
        return knownPair;
    }

    const appOriginKey = createRelayOriginComparableKey(readAppSameOriginRelayUrl());
    const activeOriginKey = createRelayOriginComparableKey(params.activeRelayUrl);
    if (!appOriginKey || appOriginKey === activeOriginKey || doctorPublicRelayKey) {
        return null;
    }
    const candidates = [doctorServer.serverUrl, doctorServer.webappUrl];
    for (const candidate of candidates) {
        const normalizedCandidate = typeof candidate === 'string' ? candidate.trim() : '';
        if (!normalizedCandidate) continue;
        if (createRelayOriginComparableKey(normalizedCandidate) === appOriginKey) {
            return normalizedCandidate;
        }
    }

    return null;
}

export function useRelayDriftBanner(): RelayDriftBanner | null {
    const runner = React.useMemo(() => getDefaultSystemTaskRunner(), []);
    const localDaemonControl = useLocalDaemonControl({ runner });
    return useRelayDriftBannerFromLocalControl(localDaemonControl, runner);
}

/** A surface that already owns local status consumes it here without starting another read. */
export function useRelayDriftBannerFromLocalControl(
    localDaemonControl: ReturnType<typeof useLocalDaemonControl>,
    runner: SystemTaskRunner,
): RelayDriftBanner | null {
    const activeServerSnapshot = getActiveServerSnapshot();
    const { selectedTarget, resolveExecutionTarget } = useMachineAdministrationTargetSelection(
        MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.relayDrift, { rows: 'selected' },
    );
    const resolveRelayExecutionTarget = React.useCallback(() => {
        const expectedTarget = selectedTarget;
        const resolved = resolveExecutionTarget();
        if (
            expectedTarget === null
            || resolved === null
            || !machineAdministrationTargetsEqual(expectedTarget, resolved.target)
            || !areServerProfileIdentifiersEquivalent(resolved.serverId, activeServerSnapshot.serverId)
        ) {
            return null;
        }
        return resolved;
    }, [activeServerSnapshot.serverId, resolveExecutionTarget, selectedTarget]);
    const executionTarget = resolveRelayExecutionTarget();
    const doctorServerId = executionTarget?.serverId;
    const doctorMachineId = executionTarget?.machine.id;
    const [isRepairStarting, setIsRepairStarting] = React.useState(false);
    const appAccount = useAppAccountIdentity();
    const localDaemonStatus = localDaemonControl.status;
    // The desktop's own read describes this computer and wins; the doctor cache answers only for an
    // administered machine the desktop cannot read itself. The repair always runs on this computer,
    // so it needs the local bridge, and — on the doctor path — that target to be this computer.
    const localDaemonFacts = React.useMemo(() => daemonFactsFromLocalStatus(localDaemonStatus), [localDaemonStatus]);
    const isRepairUnavailable = runner.mode === 'unavailable'
        || localDaemonControl.isUnavailable
        || (localDaemonFacts === null
            && (executionTarget === null || localDaemonStatus?.machineId !== doctorMachineId));

    const cachedDoctorSnapshot = useCachedMachineDoctorSnapshot(doctorServerId, doctorMachineId);

    const activeWebappUrl = resolveWebappUrlFromServerUrl(activeServerSnapshot.serverUrl);
    const activeLocalRelayUrl = React.useMemo(() => {
        if (typeof activeServerSnapshot.activeLocalRelayUrl === 'string' && activeServerSnapshot.activeLocalRelayUrl.trim().length > 0) {
            return activeServerSnapshot.activeLocalRelayUrl.trim();
        }

        const doctorLocalRelayUrl = resolveDoctorLocalRelayCandidate({
            activeRelayUrl: activeServerSnapshot.serverUrl,
            doctorSnapshot: cachedDoctorSnapshot,
        });
        if (doctorLocalRelayUrl) {
            return doctorLocalRelayUrl;
        }

        const appSameOriginRelayUrl = readAppSameOriginRelayUrl();
        if (!appSameOriginRelayUrl) {
            return null;
        }

        if (createRelayOriginComparableKey(appSameOriginRelayUrl) === createRelayOriginComparableKey(activeServerSnapshot.serverUrl)) {
            return null;
        }

        return appSameOriginRelayUrl;
    }, [activeServerSnapshot.activeLocalRelayUrl, activeServerSnapshot.serverUrl, cachedDoctorSnapshot]);
    // R10: no facts from either source, no banner. Only this computer's own read is comparable with
    // the signed-in account; the doctor cache describes another machine and never names one.
    const connection = React.useMemo(() => {
        const daemonFacts = localDaemonFacts ?? daemonFactsFromDoctorSnapshot(cachedDoctorSnapshot);
        return resolveThisComputerConnection({
            daemon: daemonFacts,
            activeRelayUrl: activeServerSnapshot.serverUrl,
            activeLocalRelayUrl,
            appAccountId: localDaemonFacts ? appAccount.accountId : null,
            appAccountLabel: appAccount.accountLabel,
        });
    }, [
        activeLocalRelayUrl,
        activeServerSnapshot.serverUrl,
        appAccount.accountId,
        appAccount.accountLabel,
        cachedDoctorSnapshot,
        localDaemonFacts,
    ]);

    const startRepair = connection?.status === 'daemon_not_running'
        ? localDaemonControl.restartDaemonService
        : localDaemonControl.repairBackgroundService;
    const visibleRepairTaskSnapshot = localDaemonControl.activeTaskSnapshot
        ?? (connection?.status === 'daemon_not_running' ? localDaemonControl.failedRestartSnapshot : null);
    const handleStartRepair = React.useCallback(async () => {
        if (isRepairUnavailable || isRepairStarting || localDaemonControl.isBusy) return;
        if (!localDaemonFacts) {
            const currentTarget = resolveRelayExecutionTarget();
            if (!currentTarget || localDaemonControl.status?.machineId !== currentTarget.machine.id) return;
        }
        setIsRepairStarting(true);
        try {
            await startRepair();
        } finally {
            setIsRepairStarting(false);
        }
    }, [
        isRepairUnavailable,
        isRepairStarting,
        localDaemonControl.isBusy,
        localDaemonControl.status?.machineId,
        localDaemonFacts,
        resolveRelayExecutionTarget,
        startRepair,
    ]);

    return React.useMemo(() => {
        if (!connection) return null;
        const presentation = presentThisComputerConnection(connection);
        if (!presentation) return null;

        return {
            kind: 'warning',
            title: presentation.title,
            description: presentation.description,
            actionLabel: presentation.actionLabel,
            ...(isRepairUnavailable
                ? {
                    actionDisabled: true,
                    actionHint: t('settings.systemTaskBridgeUnavailable'),
                }
                : localDaemonControl.lastErrorMessage && !isRepairStarting && !visibleRepairTaskSnapshot
                    ? { actionHint: localDaemonControl.lastErrorMessage }
                : {}),
            onPress: handleStartRepair,
            isRepairStarting: isRepairStarting && !visibleRepairTaskSnapshot,
            repairTaskSnapshot: visibleRepairTaskSnapshot,
            onCancelRepair: localDaemonControl.cancel,
        } satisfies RelayDriftBanner;
    }, [
        connection,
        localDaemonControl.cancel,
        handleStartRepair,
        isRepairUnavailable,
        isRepairStarting,
        localDaemonControl.lastErrorMessage,
        visibleRepairTaskSnapshot,
    ]);
}
