import { Socket } from "socket.io";
import { inReadSnapshot } from "@/storage/inTx";
import { readSessionMachineBindingStateInTx } from "@/app/accessKeys/sessionMachineAccessKeyMutations";
import { buildMachineAdmissionFactsSelect } from "@/app/machines/machineAccess";
import { classifyMachineAvailabilityState } from "@/app/machines/machineStateGuards";
import { decodeMachineStoredContent, withMachineContentSelect } from "@/storage/sessionMachineStoredContent";
import { log } from "@/utils/logging/log";
import type { ClientConnection } from "@/app/events/eventPayloadTypes";
import { canTargetSessionFromSocket, readSessionScopedSocketBinding } from "./sessionScopedBinding";
import { hasCurrentSocketCredential } from "./socketCredentialCurrentness";

export function accessKeyHandler(userId: string, socket: Socket, connection: ClientConnection) {
    // Get access key via socket
    socket.on('access-key-get', async (data: { sessionId: string; machineId: string }, callback: (response: any) => void) => {
        try {
            const { sessionId, machineId } = data;

            if (!sessionId || !machineId) {
                if (callback) {
                    callback({
                        ok: false,
                        error: 'Invalid parameters: sessionId and machineId are required'
                    });
                }
                return;
            }
            const normalizedMachineId = typeof machineId === "string" ? machineId.trim() : "";
            if (!normalizedMachineId || !canTargetSessionFromSocket({ socket, connection, sessionId })) {
                if (callback) {
                    callback({
                        ok: false,
                        error: 'Forbidden'
                    });
                }
                return;
            }
            const sessionBinding = connection.connectionType === "session-scoped"
                ? readSessionScopedSocketBinding(socket)
                : null;
            const isMachineBoundSessionScoped = sessionBinding?.proof === "machine-access-key";
            if (isMachineBoundSessionScoped && sessionBinding.machineId !== normalizedMachineId) {
                if (callback) {
                    callback({
                        ok: false,
                        error: 'Forbidden'
                    });
                }
                return;
            }
            // The Session belongs to the requester, not necessarily the Machine
            // custodian. Read admission and the exact tuple together in one
            // snapshot through the canonical binding owner; retained ciphertext
            // alone never grants access.
            const binding = {
                accountId: userId,
                machineId: isMachineBoundSessionScoped ? normalizedMachineId : machineId,
                sessionId: isMachineBoundSessionScoped ? sessionBinding.sessionId : sessionId,
            };
            const result = await inReadSnapshot(async tx => {
                const row = await tx.accessKey.findUnique({
                    where: { accountId_machineId_sessionId: binding },
                    select: {
                        data: true,
                        dataVersion: true,
                        createdAt: true,
                        updatedAt: true,
                        machine: { select: withMachineContentSelect(buildMachineAdmissionFactsSelect(userId)) },
                        session: { select: { accountId: true, originKind: true, originRunId: true } },
                    },
                });
                if (row) {
                    const machine = decodeMachineStoredContent(row.machine);
                    if (
                        row.session.accountId !== userId
                        || classifyMachineAvailabilityState(machine) !== "available"
                        || await readSessionMachineBindingStateInTx(tx, binding, { session: row.session, machine }) !== "available"
                    ) {
                        return { admitted: false, forbidden: isMachineBoundSessionScoped } as const;
                    }
                    return {
                        admitted: true,
                        accessKey: {
                            data: row.data,
                            dataVersion: row.dataVersion,
                            createdAt: row.createdAt,
                            updatedAt: row.updatedAt,
                        },
                    } as const;
                }
                if (isMachineBoundSessionScoped) {
                    return { admitted: false, forbidden: true } as const;
                }
                if (await readSessionMachineBindingStateInTx(tx, binding) !== "available") {
                    return { admitted: false, forbidden: false } as const;
                }
                return { admitted: true, accessKey: null } as const;
            });
            if (!result.admitted) {
                if (callback) {
                    callback({
                        ok: false,
                        error: result.forbidden ? 'Forbidden' : 'Session or machine not found'
                    });
                }
                return;
            }

            if (!await hasCurrentSocketCredential(userId, socket)) {
                if (callback) {
                    callback({
                        ok: false,
                        error: 'Forbidden'
                    });
                }
                socket.disconnect(true);
                return;
            }

            const { accessKey } = result;
            if (callback) {
                if (accessKey) {
                    callback({
                        ok: true,
                        accessKey: {
                            data: accessKey.data,
                            dataVersion: accessKey.dataVersion,
                            createdAt: accessKey.createdAt.getTime(),
                            updatedAt: accessKey.updatedAt.getTime()
                        }
                    });
                } else {
                    callback({
                        ok: true,
                        accessKey: null
                    });
                }
            }

            log({ module: 'websocket-access-key' }, `Access key retrieved for session ${sessionId}, machine ${machineId}`);
        } catch (error) {
            log({ module: 'websocket', level: 'error' }, `Error in access-key-get: ${error}`);
            if (callback) {
                callback({
                    ok: false,
                    error: 'Internal error'
                });
            }
        }
    });
}
