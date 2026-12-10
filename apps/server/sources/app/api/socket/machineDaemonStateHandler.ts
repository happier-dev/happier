import { isDeepStrictEqual } from 'node:util';
import { decodeMachineStoredContent, encodeMachineStoredContent, withMachineContentSelect } from '@/storage/sessionMachineStoredContent';
import type { Socket } from 'socket.io';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { MachineUpdateStateRequestSchema, type MachineUpdateStateResponse } from '@happier-dev/protocol/machines/metadataUpdate';
import { decodePlainMachineStoredContent, machineUpdateMatchesStoredMode } from '@happier-dev/protocol/machines/machineStoredContent';
import { readDaemonStatePublicationMachineInTx, resolveMachineAccessForActorsInTx } from '@/app/machines/machineAccess';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import { recordMachineAliveInTx } from '@/app/presence/presenceRecorder';
import { resolvePresenceTimeoutConfig } from '@/app/presence/timeout';
import { readMachineDevcontainerChildInTx } from '@/app/machines/managed/managedRows';
import { readManagedWakeControllerPublicationAccountIdsInTx } from '@/app/machines/managed/managedWakeAvailability';
import { markAccountsChanged } from '@/app/changes/markAccountChanged';
import { buildUpdateMachineUpdate, eventRouter, type ClientConnection } from '@/app/events/eventRouter';
import { serializeMachineKeyBasis } from '@/app/machines/machineSerialization';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';
import { log } from '@/utils/logging/log';
import { readDatabaseErrorCode } from '@/storage/transactionErrors';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { acquireMachinePublicationLocksInTx, resolveMachineScopedPayloadMachineId, readSocketMachineIdentity, hasCurrentMachineSocketInstallation, encodedMachineEnvelope, readMarkedMachineSocketUpgradeRequired, isSafePlainMachinePublication, publishMachineAliveObservation } from './machinePublication';

export function registerMachineDaemonStateHandler(userId: string, socket: Socket): void {
    // Machine daemon state update with optimistic concurrency control
    socket.on('machine-update-state', async (data: unknown, callback: (response: MachineUpdateStateResponse) => void) => {
        try {
            const parsed = MachineUpdateStateRequestSchema.safeParse(data);
            const machineId = parsed.success ? resolveMachineScopedPayloadMachineId(socket, parsed.data.machineId) : null;

            // Validate input
            if (!parsed.success || !machineId) {
                if (callback) {
                    callback({ result: 'error', message: 'Invalid parameters' });
                }
                return;
            }
            const { daemonState, expectedVersion, expectedDataEncryptionKey } = parsed.data;

            if (!socket.connected) {
                callback?.({ result: 'error', message: 'Forbidden' });
                socket.disconnect(true);
                return;
            }
            const response = (value: MachineUpdateStateResponse) => ({ kind: 'response' as const, value });
            const readContent = async (tx: Tx) => {
                const publication = await readDaemonStatePublicationMachineInTx(tx, { actorAccountId: userId, machineId });
                if (!publication || !hasCurrentMachineSocketInstallation(socket, publication.machine.installationId)) {
                    return response({ result: 'error', message: 'Forbidden' });
                }
                const { machine, encryptionMode } = publication;
                if (encodedMachineEnvelope(machine.dataEncryptionKey) !== expectedDataEncryptionKey) {
                    return response({ result: 'key-mismatch' });
                }
                const upgradeRequired =
                    readMarkedMachineSocketUpgradeRequired(
                        socket,
                        machine.dataEncryptionKey,
                    );
                if (upgradeRequired) {
                    return response(upgradeRequired);
                }
                if (!machineUpdateMatchesStoredMode({ dataEncryptionKey: machine.dataEncryptionKey, daemonState })
                    || (encryptionMode === 'plain' && !isSafePlainMachinePublication({ daemonState }))) {
                    return response({ result: 'error', message: 'Invalid parameters' });
                }

                if (machine.daemonStateVersion !== expectedVersion) {
                    return response({ result: 'version-mismatch', version: machine.daemonStateVersion, daemonState: machine.daemonState });
                }
                const unchanged = machine.daemonState === daemonState
                    || (encryptionMode === 'plain' && machine.daemonState !== null && isDeepStrictEqual(
                        decodePlainMachineStoredContent(machine.daemonState), decodePlainMachineStoredContent(daemonState)));
                return { kind: unchanged ? 'unchanged' as const : 'change_required' as const, machine };
            };
            const acknowledgeRead = (tx: Tx, current: Awaited<ReturnType<typeof readContent>>) => {
                afterTx(tx, () => callback?.(current.kind === 'response' ? current.value
                    : { result: 'success', version: current.machine.daemonStateVersion }));
            };
            type AdmittedMachine = Extract<Awaited<ReturnType<typeof readContent>>, { machine: object }>['machine'];
            const publishContent = async (tx: Tx, recipientAccountIds: string[], machine: AdmittedMachine, timestamp: number) => {
                // Under the held Machine lock, fold monotonic liveness into the same content UPDATE
                // instead of issuing a second UPDATE "Machine" inside recordMachineAliveInTx.
                const presencePersisted = Number.isFinite(timestamp)
                    && timestamp >= machine.lastActiveAt.getTime()
                    && timestamp + resolvePresenceTimeoutConfig().machineTimeoutMs > Date.now();
                const { count } = await tx.machine.updateMany({
                    where: {
                        accountId: userId, id: machineId, daemonStateVersion: expectedVersion,
                        dataEncryptionKey: machine.dataEncryptionKey, installationId: machine.installationId,
                        revokedAt: null, replacedByMachineId: null,
                    },
                    data: {
                        ...encodeMachineStoredContent({
                            daemonState,
                            daemonStateVersion: expectedVersion + 1,
                        }),
                        ...(presencePersisted ? { active: true, lastActiveAt: new Date(timestamp) } : {}),
                    },
                });

                if (count === 0) {
                    const fresh = await tx.machine.findFirst({
                        where: { accountId: userId, id: machineId },
                        select: withMachineContentSelect({ daemonStateVersion: true, daemonState: true, dataEncryptionKey: true, installationId: true, revokedAt: true, replacedByMachineId: true }),
                    }).then(decodeMachineStoredContent);
                    const freshState = classifyMachineAvailabilityState(fresh);
                    if (freshState === "revoked") {
                        afterTx(tx, () => callback?.({ result: 'error', message: 'Machine revoked' }));
                        return null;
                    }
                    if (freshState === "replaced") {
                        afterTx(tx, () => callback?.({ result: 'error', message: 'Machine replaced' }));
                        return null;
                    }
                    if (!fresh) {
                        afterTx(tx, () => callback?.({ result: 'error', message: 'Machine not found' }));
                        return null;
                    }
                    if (!hasCurrentMachineSocketInstallation(socket, fresh.installationId)) {
                        afterTx(tx, () => callback?.({ result: 'error', message: 'Machine installation changed' }));
                        return null;
                    }
                    if (encodedMachineEnvelope(fresh.dataEncryptionKey) !== expectedDataEncryptionKey) {
                        afterTx(tx, () => callback?.({ result: 'key-mismatch' }));
                        return null;
                    }
                    afterTx(tx, () => callback?.({ result: 'version-mismatch', version: fresh.daemonStateVersion, daemonState: fresh.daemonState }));
                    return null;
                }

                const daemonStateUpdate = { value: daemonState, version: expectedVersion + 1 };
                const child = await readMachineDevcontainerChildInTx(tx, machineId);
                const recipientAccess = child
                    ? await resolveMachineAccessForActorsInTx(tx, { machineId, actorAccountIds: recipientAccountIds })
                    : null;
                const resolveSenderConnection = (): ClientConnection => {
                    for (const existing of eventRouter.getConnections?.(userId) ?? []) {
                        if (existing.socket === socket) return existing;
                    }
                    const identity = readSocketMachineIdentity(socket);
                    return identity.clientType === 'machine-scoped' && identity.machineId
                        ? { connectionType: 'machine-scoped', socket, userId, machineId: identity.machineId }
                        : { connectionType: 'user-scoped', socket, userId };
                };
                // This Machine's own socket sent this write (settled by ACK) and needs no duplicate wake or echo.
                const publications = await markAccountsChanged(tx, { accountIds: recipientAccountIds, kind: 'machine', entityId: machineId,
                    machineSocketReceivesUpdate: true });
                for (const cursor of publications) {
                    const accountId = cursor.accountId;
                    const access = recipientAccess?.get(accountId);
                    const devcontainerChild = access?.accessState === 'ready' ? child : null;
                    afterTx(tx, () => {
                        const updatePayload = buildUpdateMachineUpdate(
                            machineId, cursor.resolveCursor(), randomKeyNaked(12), undefined, daemonStateUpdate,
                            { keyBasis: serializeMachineKeyBasis({ ...machine, daemonStateVersion: expectedVersion + 1 }), devcontainerChild },
                        );
                        eventRouter.emitUpdate({
                            userId: accountId,
                            payload: updatePayload,
                            recipientFilter: { type: 'machine-scoped-only', machineId },
                            ...(accountId === userId ? { skipSenderConnection: resolveSenderConnection() } : {}),
                        });
                    });
                }
                afterTx(tx, () => callback?.({ result: 'success', version: expectedVersion + 1 }));
                return { recipientAccountIds, wasOffline: !machine.active, lastActiveAt: machine.lastActiveAt,
                    accountChanges: publications, ...(presencePersisted ? { presencePersisted: true } : {}) };
            };
            const presence = await inTx(async tx => {
                // Rejected/stale CAS requests and unchanged content
                // need no publication fence, content write or liveness update.
                const observed = await readContent(tx);
                if (observed.kind !== 'change_required') {
                    acknowledgeRead(tx, observed);
                    return null;
                }
                const guestAccountIds = observed.machine.active ? [] :
                    await readManagedWakeControllerPublicationAccountIdsInTx(tx, [machineId]);
                const recipientAccountIds = await acquireMachinePublicationLocksInTx(tx, machineId, guestAccountIds);
                // SQLite already serializes writers inside `inTx`, so `observed` cannot go stale across lock acquisition.
                // PostgreSQL/MySQL ReadCommitted re-reads after taking the publication fence.
                const current = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite'
                    ? observed
                    : await readContent(tx);
                if (current.kind !== 'change_required') {
                    acknowledgeRead(tx, current);
                    return null;
                }
                const timestamp = Date.now();
                const admission = await recordMachineAliveInTx(tx, { accountId: userId, machineId, timestamp },
                    (_, machine) => publishContent(tx, recipientAccountIds, { ...current.machine,
                        active: machine.active, lastActiveAt: machine.lastActiveAt }, timestamp), current.machine);
                return admission ? { admission, timestamp } : null;
            }, {
                isolationLevel: "ReadCommitted",
                transactionClass: "machine-daemon-state",
            });
            if (presence?.admission.wasOffline) await publishMachineAliveObservation(userId, machineId, presence.timestamp, presence.admission);
        } catch (error) {
            const errorCode = readDatabaseErrorCode(error) ?? 'internal_error';
            log(
                {
                    module: 'websocket',
                    level: 'error',
                    event: 'machine-update-state',
                    errorCode,
                },
                'Machine state update failed.',
            );
            if (callback) {
                callback({ result: 'error', message: errorCode === 'internal_error' ? 'Internal error' : errorCode });
            }
        }
    });
}
