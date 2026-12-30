import { randomBytes } from 'node:crypto';
import axios from '@/api/client/credentialAxios';
import type { Socket } from 'socket.io-client';
import { logger } from '@/ui/logger';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { readStoredCredentials } from '@/persistence';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ACTION_OPERATION_REVISION_EPHEMERAL_EVENT_V1, projectActionOperationSnapshotForV1Reader } from '@happier-dev/protocol/actions/operations/v1';
import { readActionOperationInterventionV1 } from '@happier-dev/protocol/actions/operations/taskQuestionV1';
import { isDeploymentTargetLinkActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { readAccountEncryptionModeOnce } from '@/api/client/accountEncryptionMode';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { resolveConnectedServicesServerApiTimeoutMs } from '@/api/client/connectedServicesServerApiTimeout';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { emitSocketWithAck } from '@/session/transport/shared/socketAck';
import type { DaemonToServerEvents, ServerToDaemonEvents } from './socketTypes';

export function emitActionOperationSnapshotV1(params: Readonly<{
    socket: (Pick<Socket<ServerToDaemonEvents, DaemonToServerEvents>, 'emit'>
        & Partial<Pick<Socket<ServerToDaemonEvents, DaemonToServerEvents>, 'emitWithAck' | 'connected'>>) | null;
    machineId: string;
    content: import('@happier-dev/protocol/actions/operations/v1').ActionOperationRevisionEphemeralV1['content'];
    acknowledge?: true;
}>): void | Promise<boolean> {
    const payload: import('@happier-dev/protocol/actions/operations/v1').ActionOperationRevisionEphemeralV1 = {
        type: ACTION_OPERATION_REVISION_EPHEMERAL_EVENT_V1,
        machineId: params.machineId,
        content: params.content,
    };
    if (params.acknowledge) {
        if (!params.socket?.emitWithAck) return Promise.resolve(false);
        return emitSocketWithAck({ socket: params.socket,
            event: ACTION_OPERATION_REVISION_EPHEMERAL_EVENT_V1, payload, timeoutMs: null,
        }).then(answer => answer === true, () => false);
    }
    params.socket?.emit(ACTION_OPERATION_REVISION_EPHEMERAL_EVENT_V1, payload);
}

/** Serialize the consumed machine activity stream through one Account encryption boundary. */
export function createActionOperationSnapshotPublisher(input: Readonly<{
    /** The Account this computer is connected as, known without asking the Home. */
    readAccountId(): string | null;
    serverBaseUrl: string;
    readCredentials: typeof readStoredCredentials;
    publishContent(content: import('@happier-dev/protocol/actions/operations/v1').ActionOperationRevisionEphemeralV1['content']): void;
    publishContentAcknowledged?(content: import('@happier-dev/protocol/actions/operations/v1').ActionOperationRevisionEphemeralV1['content']): Promise<boolean>;
}>) {
    type Snapshot = import('@happier-dev/protocol/actions').ActionOperationSnapshotV1;
    const queued = new Map<string, Snapshot>();
    /** Guests' operations last told as waiting for their person. */
    const waiting = new Set<string>();
    let draining: Promise<void> | null = null;
    const publishBatch = async (snapshots: readonly Snapshot[], acknowledge = false): Promise<boolean> => {
        if (acknowledge && !input.publishContentAcknowledged) return false;
        const accountId = input.readAccountId();
        if (!accountId) return false;
        const admitted = snapshots.filter(snapshot => snapshot.scope.accountId === accountId);
        if (admitted.length !== snapshots.length) {
            // Another Account's request on this shared Machine: its requester reads it; name it for attribution.
            logger.warn('Withheld Action operation snapshot because the operation belongs to another Account than the machine connection',
                { operationIds: snapshots.filter(snapshot => snapshot.scope.accountId !== accountId).map(snapshot => snapshot.operationId) });
        }
        for (const snapshot of snapshots) {
            const { scope, operationId } = snapshot;
            const waits = readActionOperationInterventionV1(snapshot) !== null;
            if (scope.accountId === accountId || waits === waiting.has(operationId)) continue;
            // He is told only that it began or stopped waiting for him, and reads the rest here himself.
            if (waits) waiting.add(operationId); else waiting.delete(operationId);
            input.publishContent({ t: 'waiting_changed', accountId: scope.accountId, operationId });
        }
        if (admitted.length === 0) return false;
        const credentials = await input.readCredentials().catch(() => null);
        if (!credentials) return false;
        if (readAccountIdFromToken(credentials.token) !== accountId) {
            logger.warn('Withheld Action operation snapshot because the credential Account differs from the machine connection Account',
                { operationIds: admitted.map(snapshot => snapshot.operationId) });
            return false;
        }
        const accountMode = await readAccountEncryptionModeOnce({ credentials, usage: 'identity', scope: { token: credentials.token, serverBaseUrl: input.serverBaseUrl }, request: () => axios.get(
            `${input.serverBaseUrl.replace(/\/+$/, '')}/v1/account/encryption`, {
                headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${credentials.token}` },
                timeout: resolveConnectedServicesServerApiTimeoutMs(), validateStatus: () => true,
            },
        ) });
        if (accountMode.kind !== 'resolved') return false;
        // Native creation recovery, reboot facts and successful setup output must
        // reach the outside holder. Closed predecessor readers drop these current
        // domains; other pushes retain their projection.
        const outward = (snapshot: Snapshot) => isDeploymentTargetLinkActionIdV1(snapshot.actionId)
            || snapshot.actionId === 'machines.reboot'
            || (snapshot.actionId === MACHINE_SETUP_APPLY_ACTION_ID_V1
                && snapshot.state === 'succeeded' && snapshot.domainRef?.kind === 'machineSetup')
            ? snapshot : projectActionOperationSnapshotForV1Reader(snapshot);
        const publish = async (content: import('@happier-dev/protocol/actions/operations/v1').ActionOperationRevisionEphemeralV1['content']) => {
            if (acknowledge) return await input.publishContentAcknowledged!(content);
            input.publishContent(content);
            return true;
        };
        if (accountMode.mode === 'plain') {
            for (const snapshot of admitted) {
                if (!await publish({ t: 'plain', v: outward(snapshot) })) return false;
            }
            return true;
        }
        const storage = await resolveCliAccountContentStorageContext({ credentials, serverBaseUrl: input.serverBaseUrl });
        if (storage.mode !== 'e2ee') return false;
        for (const snapshot of admitted) {
            if (!await publish({ t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                writePolicy: storage.admittedWritePolicy,
                kind: 'action_operation_snapshot', material: storage.material, payload: outward(snapshot),
                randomBytes: (length) => new Uint8Array(randomBytes(length)),
            }) })) return false;
        }
        return true;
    };
    const drain = async (): Promise<void> => {
        while (queued.size > 0) {
            const batch = [...queued.values()];
            queued.clear();
            try {
                await publishBatch(batch);
            } catch (error) {
                logger.warn('Failed to publish Action operation snapshot', { error: serializeAxiosErrorForLog(error) });
            }
        }
    };
    const ensureDrain = (): Promise<void> => {
        if (draining) return draining;
        draining = drain().then(async () => {
            draining = null;
            // A revision queued between the drain's final empty check and this
            // continuation belongs to the same publication promise.
            if (queued.size > 0) await ensureDrain();
        });
        return draining;
    };
    const publish = (snapshot: import('@happier-dev/protocol/actions').ActionOperationSnapshotV1): Promise<void> => {
        const queuedSnapshot = queued.get(snapshot.operationId);
        if (!queuedSnapshot || snapshot.revision > queuedSnapshot.revision) queued.set(snapshot.operationId, snapshot);
        return ensureDrain();
    };
    return Object.assign(publish, {
        async acknowledge(snapshot: Snapshot): Promise<boolean> {
            try { return await publishBatch([snapshot], true); }
            catch { return false; }
        },
    });
}

