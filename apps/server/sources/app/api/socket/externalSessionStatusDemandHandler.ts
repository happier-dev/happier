import { EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1, ExternalSessionStatusDemandReplaceV1Schema, isExternalSessionStatusDemandRevisionNewerV1, type ExternalSessionStatusDemandDaemonMessageV1, type ExternalSessionStatusDemandReplaceV1 } from '@happier-dev/protocol/sessions/external/statusDemandV1';

import { getMachineSocketRoom } from '../socketRooms';

type DemandSocket = Readonly<{
    id: string;
    data: Readonly<{ clientType?: string }>;
    on(event: string, listener: (payload?: unknown) => void): unknown;
}>;

type DemandIo = Readonly<{
    to(room: string): Readonly<{
        emit(
            event: typeof EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1,
            payload: ExternalSessionStatusDemandDaemonMessageV1,
        ): unknown;
    }>;
}>;

function compareCodeUnits(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

function machineRoom(userId: string, machineId: string): string {
    return getMachineSocketRoom(userId, machineId);
}

type NormalizedDemandEntry = Readonly<{
    sessionId: string;
    linkGeneration: string;
    demand: ExternalSessionStatusDemandReplaceV1['entries'][number]['demand'];
}>;

function areNormalizedEntriesEqual(
    previous: readonly NormalizedDemandEntry[],
    next: readonly NormalizedDemandEntry[],
): boolean {
    if (previous.length !== next.length) return false;
    for (let i = 0; i < previous.length; i += 1) {
        const a = previous[i]!;
        const b = next[i]!;
        if (a.sessionId !== b.sessionId || a.linkGeneration !== b.linkGeneration || a.demand !== b.demand) {
            return false;
        }
    }
    return true;
}

/**
 * Relays one UI connection's bounded replace-set to machine-scoped daemon rooms.
 * Socket.IO supplies the unforgeable connection id and disconnect lifecycle.
 */
export function externalSessionStatusDemandHandler(
    userId: string,
    socket: DemandSocket,
    deps: Readonly<{ io: DemandIo }>,
): void {
    if (socket.data.clientType !== 'user-scoped') return;

    let currentRevision: number | null = null;
    let currentEntriesByMachineId = new Map<string, NormalizedDemandEntry[]>();

    socket.on(EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1, (payload) => {
        const parsed = ExternalSessionStatusDemandReplaceV1Schema.safeParse(payload);
        if (!parsed.success) return;
        const message: ExternalSessionStatusDemandReplaceV1 = parsed.data;
        if (!isExternalSessionStatusDemandRevisionNewerV1(currentRevision, message.revision)) {
            return;
        }

        const nextEntriesByMachineId = new Map<string, NormalizedDemandEntry[]>();
        for (const entry of message.entries) {
            let entries = nextEntriesByMachineId.get(entry.machineId);
            if (!entries) {
                entries = [];
                nextEntriesByMachineId.set(entry.machineId, entries);
            }
            entries.push({
                sessionId: entry.sessionId,
                linkGeneration: entry.linkGeneration,
                demand: entry.demand,
            });
        }

        const changedMachineIds: string[] = [];
        for (const [machineId, entries] of nextEntriesByMachineId) {
            if (entries.length > 1) {
                entries.sort((a, b) => compareCodeUnits(a.sessionId, b.sessionId)
                    || compareCodeUnits(a.linkGeneration, b.linkGeneration)
                    || compareCodeUnits(a.demand, b.demand));
            }
            const previous = currentEntriesByMachineId.get(machineId);
            if (previous === undefined || !areNormalizedEntriesEqual(previous, entries)) {
                changedMachineIds.push(machineId);
            }
        }
        for (const machineId of currentEntriesByMachineId.keys()) {
            if (!nextEntriesByMachineId.has(machineId)) {
                changedMachineIds.push(machineId);
            }
        }

        if (changedMachineIds.length > 1) {
            changedMachineIds.sort();
        }
        for (const machineId of changedMachineIds) {
            deps.io.to(machineRoom(userId, machineId)).emit(
                EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1,
                {
                    v: 1,
                    type: 'replace',
                    clientConnectionId: socket.id,
                    revision: message.revision,
                    entries: nextEntriesByMachineId.get(machineId) ?? [],
                },
            );
        }
        currentRevision = message.revision;
        currentEntriesByMachineId = nextEntriesByMachineId;
    });

    socket.on('disconnect', () => {
        for (const machineId of [...currentEntriesByMachineId.keys()].sort()) {
            deps.io.to(machineRoom(userId, machineId)).emit(
                EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1,
                {
                    v: 1,
                    type: 'disconnect',
                    clientConnectionId: socket.id,
                },
            );
        }
        currentEntriesByMachineId.clear();
    });
}
