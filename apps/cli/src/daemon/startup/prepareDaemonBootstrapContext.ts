import { ApiClient } from '@/api/api';
import { ensureMachineRegistered } from '@/api/machine/ensureMachineRegistered';
import type { MachineMetadata } from '@/api/types';
import { acquireDaemonLock, readStoredCredentials } from '@/persistence';
import { returnNullOnCliReloginRequired } from '@/auth/returnNullOnCliReloginRequired';
import { renewStoredCredentialsForActiveHome } from '@/auth/refreshStoredCredentials';
import { logger } from '@/ui/logger';
import { authAndPrepareDaemonMachineIfNeeded } from '@/ui/auth';

import { getPreferredHostName } from '../machine/metadata';
import {
    inspectDaemonRunningStateAndCleanupStaleState,
    isDaemonRunningCurrentlyInstalledHappyVersion,
    stopDaemon,
} from '../controlClient';
import type { DaemonStartupSource } from '../ownership/daemonOwnershipMetadata';
import { configuration } from '@/configuration';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import {
    readOrCreateDeviceLocalSecretStorage,
    type DeviceLocalSecretStorage,
} from '../deviceLocalSecretStorage';

export async function prepareDaemonBootstrapContext(
    params: Readonly<{
        daemonLockHandle: Awaited<ReturnType<typeof acquireDaemonLock>>;
        initialMachineMetadata: MachineMetadata;
        startupSource: DaemonStartupSource;
        prepareServerTransport?: (input: Readonly<{
            persistedCredentials: Awaited<ReturnType<typeof readStoredCredentials>>;
        }>) => Promise<void>;
        verifyServerTransport?: (input: Readonly<{
            credentials: Awaited<ReturnType<typeof authAndPrepareDaemonMachineIfNeeded>>['credentials'];
        }>) => Promise<void>;
    }>,
): Promise<Readonly<{
    daemonLockHandle: Awaited<ReturnType<typeof acquireDaemonLock>>;
    credentials: Awaited<ReturnType<typeof authAndPrepareDaemonMachineIfNeeded>>['credentials'];
    api: Awaited<ReturnType<typeof ApiClient.create>>;
    preferredHost: string;
    metadataForRegistration: MachineMetadata;
    preflightMachineRegistration: Awaited<ReturnType<typeof ensureMachineRegistered>> | null;
    machineId: string;
    deviceLocalSecretStorage: DeviceLocalSecretStorage;
    approvalRecovery: Promise<void>;
}>> {
    const persistedCredentials = await readStoredCredentials().catch(returnNullOnCliReloginRequired);
    await params.prepareServerTransport?.({ persistedCredentials });

    const currentCredentials = persistedCredentials
        ? await renewStoredCredentialsForActiveHome().catch(() => persistedCredentials)
        : null;
    const auth = await authAndPrepareDaemonMachineIfNeeded(currentCredentials);
    const credentials = auth.credentials;
    let machineId = auth.machineId;
    logger.debug('[DAEMON RUN] Auth and local machine identity preparation complete');

    await params.verifyServerTransport?.({ credentials });
    const [api, preferredHost] = await Promise.all([
        ApiClient.create(credentials),
        getPreferredHostName(),
    ]);
    const metadataForRegistration: MachineMetadata = { ...params.initialMachineMetadata, host: preferredHost };
    let preflightMachineRegistration: Awaited<ReturnType<typeof ensureMachineRegistered>> | null = null;

    // The startup owner has already resolved any incumbent before acquiring this lock.
    // Inspecting the published state here would only probe this process's own startup record.
    if (!params.daemonLockHandle) {
        const runningDaemonVersionMatches = await isDaemonRunningCurrentlyInstalledHappyVersion({
            expectedMachineId: machineId,
        });
        if (runningDaemonVersionMatches && params.startupSource === 'self-restart') {
            logger.debug('[DAEMON RUN] Self-restart replacement detected matching daemon; skipping synchronous machine preflight and continuing takeover');
        } else if (!runningDaemonVersionMatches) {
            const incumbent = await inspectDaemonRunningStateAndCleanupStaleState();
            if (incumbent.status === 'not-running') {
                logger.debug('[DAEMON RUN] Persisted daemon state has no live process; acquiring startup ownership without a stop attempt');
            } else {
                logger.debug('[DAEMON RUN] Daemon version or machine identity mismatch detected, restarting daemon with current CLI version');
                await stopDaemon();
            }
        } else {
            preflightMachineRegistration = await ensureMachineRegistered({
                api,
                machineId,
                metadata: metadataForRegistration,
                caller: 'startDaemon preflight',
            });
            machineId = preflightMachineRegistration.machineId;
            if (preflightMachineRegistration.didRotateMachineId) {
                logger.debug('[DAEMON RUN] Same-version daemon matched a stale machine id, restarting daemon with recovered machine identity');
                await stopDaemon();
                preflightMachineRegistration = null;
            } else {
                logger.debug('[DAEMON RUN] Daemon version and machine identity match, keeping existing daemon');
                console.log('Daemon already running with matching version');
                process.exit(0);
            }
        }
    }

    let daemonLockHandle = params.daemonLockHandle;
    if (!daemonLockHandle) {
        daemonLockHandle = await acquireDaemonLock(5, 200);
    }
    if (!daemonLockHandle) {
        logger.debug('[DAEMON RUN] Daemon lock file already held, another daemon is running');
        process.exit(0);
    }

    // Session creation uses this daemon-wide client before the child has a
    // Session socket. Publish the final (including recovered) machine identity
    // so getOrCreateSession can establish its AccessKey binding before launch.
    api.setLocalMachineId(machineId);

    const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({
        path: configuration.deviceLocalSecretKeyFile,
    });

    // Only the exclusive daemon owner can retire its previous execution claims.
    // Its caller joins this before opening ingress for new approval work.
    const approvalRecovery = (async () => {
        try {
            const store = createCliApprovalsArtifactStore({ credentials });
            const recovery = await store.approvalsRecoverExecuting({ machineId });
            if (recovery.failed || recovery.coverage !== 'complete') {
                logger.warn('[DAEMON RUN] Action approval startup recovery incomplete', recovery);
            } else if (recovery.settled) {
                logger.debug('[DAEMON RUN] Action approval startup recovery', recovery);
            }
        } catch {
            logger.warn('[DAEMON RUN] Action approval startup recovery unavailable', {
                code: 'approval_recovery_unavailable',
            });
        }
    })();

    return {
        daemonLockHandle,
        credentials,
        api,
        preferredHost,
        metadataForRegistration,
        preflightMachineRegistration,
        machineId,
        deviceLocalSecretStorage,
        approvalRecovery,
    };
}
