import { classifyTransportErrorToProbeResult } from '@/api/connection/classifyTransportErrorToProbeResult';
import { DaemonHomeReadinessError } from '../peer/iroh/failureClassification';
import type { DaemonLocalSessionCustody } from './prepareDaemonLocalSessionCustody';
import { ApiClient } from '@/api/api';
import { fetchAccountEncryptionCurrentnessFromServer } from '@/api/client/accountEncryptionCurrentness';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { MachineMetadata } from '@/api/types';
import {
    readStoredCredentials, readStoredCredentialsForServerId, sameStartedSignIn, type acquireDaemonLock, type StoredCredentials,
} from '@/persistence';
import { returnNullOnCliReloginRequired } from '@/auth/returnNullOnCliReloginRequired';
import { renewStoredCredentialsForActiveHome, StoredSignInRenewalRefused } from '@/auth/refreshStoredCredentials';
import { logger } from '@/ui/logger';
import { authAndPrepareDaemonMachineIfNeeded } from '@/ui/auth';

import { getPreferredHostName } from '../machine/metadata';
import { configuration } from '@/configuration';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import {
    readOrCreateDeviceLocalSecretStorage,
    type DeviceLocalSecretStorage,
} from '../deviceLocalSecretStorage';

export async function prepareDaemonBootstrapContext(
    params: Readonly<{
        daemonLockHandle: NonNullable<Awaited<ReturnType<typeof acquireDaemonLock>>>;
        initialMachineMetadata: MachineMetadata;
        persistedCredentials?: StoredCredentials | undefined;
        local?: DaemonLocalSessionCustody;
        signal?: AbortSignal;
        prepareServerTransport?: (input: Readonly<{
            persistedCredentials: Awaited<ReturnType<typeof readStoredCredentials>>;
        }>) => Promise<void>;
        verifyServerTransport?: (input: Readonly<{
            credentials: Awaited<ReturnType<typeof authAndPrepareDaemonMachineIfNeeded>>['credentials'];
        }>) => Promise<void>;
    }>,
): Promise<Readonly<{
    daemonLockHandle: NonNullable<Awaited<ReturnType<typeof acquireDaemonLock>>>;
    credentials: Awaited<ReturnType<typeof authAndPrepareDaemonMachineIfNeeded>>['credentials'];
    api: Awaited<ReturnType<typeof ApiClient.create>>;
    preferredHost: string;
    metadataForRegistration: MachineMetadata;
    machineId: string;
    deviceLocalSecretStorage: DeviceLocalSecretStorage;
    approvalRecovery: Promise<void>;
}>> {
    const persistedCredentials = params.local?.credentials ?? params.persistedCredentials
        ?? await readStoredCredentials().catch(returnNullOnCliReloginRequired);
    await params.prepareServerTransport?.({ persistedCredentials });

    const currentCredentials = persistedCredentials
        ? await renewStoredCredentialsForActiveHome({
            selectedCredentials: persistedCredentials, throwOnSignInRefusal: true,
            // Renewed later, the sign-in would differ from the one this daemon started with: it would refuse
            // Agent starts and replace itself under the first answers.
            registerMachine: async ({ credentials, machineId }) => {
                const api = await ApiClient.create(credentials);
                await api.getOrCreateMachine({ machineId, publishInstallationKeySelfBinding: true,
                    metadata: { ...params.initialMachineMetadata, host: await getPreferredHostName() } });
            },
        }).catch((error: unknown) => {
            if (error instanceof StoredSignInRenewalRefused) throw error;
            return persistedCredentials;
        })
        : null;
    params.signal?.throwIfAborted();
    const admitted = params.local && currentCredentials
        ? { credentials: currentCredentials, machineId: params.local.machineId } : undefined;
    const auth = admitted ? await authAndPrepareDaemonMachineIfNeeded(currentCredentials, admitted)
        : await authAndPrepareDaemonMachineIfNeeded(currentCredentials);
    const machineId = auth.machineId;
    logger.debug('[DAEMON RUN] Auth and local machine identity preparation complete');

    await params.verifyServerTransport?.({ credentials: auth.credentials });
    let credentials = auth.credentials;
    if (credentials.encryption && readAccountIdFromToken(credentials.token)) {
        // Settle a switch made while this daemon was stopped before binding its clients.
        // On an unreachable or older Home the connection-owned observer still owns recovery.
        await fetchAccountEncryptionCurrentnessFromServer({ token: credentials.token, credentials }).catch(() => undefined);
        const saved = await readStoredCredentialsForServerId(configuration.activeServerId).catch(returnNullOnCliReloginRequired);
        if (saved && sameStartedSignIn(credentials, saved)) credentials = saved;
    }
    const [api, preferredHost] = await Promise.all([
        ApiClient.create(credentials),
        getPreferredHostName(),
    ]);
    const metadataForRegistration: MachineMetadata = { ...params.initialMachineMetadata, host: preferredHost };

    // Session creation uses this daemon-wide client before the child has a
    // Session socket. Publish the final (including recovered) machine identity
    // so getOrCreateSession can establish its AccessKey binding before launch.
    api.setLocalMachineId(machineId);

    const deviceLocalSecretStorage = params.local?.deviceLocalSecretStorage ?? await readOrCreateDeviceLocalSecretStorage({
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
        daemonLockHandle: params.daemonLockHandle,
        credentials,
        api,
        preferredHost,
        metadataForRegistration,
        machineId,
        deviceLocalSecretStorage,
        approvalRecovery,
    };
}

export async function openDaemonHomeConnection(params: Parameters<typeof prepareDaemonBootstrapContext>[0]) {
    try {
        return { kind: 'ready', context: await prepareDaemonBootstrapContext(params) } as const;
    } catch (error) {
        params.signal?.throwIfAborted();
        const readiness = error instanceof DaemonHomeReadinessError ? error.probe : classifyTransportErrorToProbeResult(error);
        if (!readiness) throw error;
        return { kind: 'refused', readiness, error } as const;
    }
}
