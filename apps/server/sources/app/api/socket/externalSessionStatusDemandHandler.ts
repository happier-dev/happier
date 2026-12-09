import { EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1, ExternalSessionStatusDemandReplaceV1Schema, isExternalSessionStatusDemandRevisionNewerV1, type ExternalSessionStatusDemandDaemonMessageV1, type ExternalSessionStatusDemandReplaceV1 } from '@happier-dev/protocol/sessions/external/statusDemandV1';

import { getSocketRooms } from '../socketRooms';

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
    const room = getSocketRooms({
        userId,
        clientType: 'machine-scoped',
        machineId,
    }).find((candidate) => candidate.startsWith('machine:'));
    if (!room) throw new Error('Machine-scoped socket room unavailable');
    return room;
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
    let currentEntriesByMachineId = new Map<string, string>();

    socket.on(EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1, (payload) => {
        const parsed = ExternalSessionStatusDemandReplaceV1Schema.safeParse(payload);
        if (!parsed.success) return;
        const message: ExternalSessionStatusDemandReplaceV1 = parsed.data;
        if (!isExternalSessionStatusDemandRevisionNewerV1(currentRevision, message.revision)) {
            return;
        }

        const entriesByMachineId = new Map<
            string,
            ExternalSessionStatusDemandReplaceV1['entries']
        >();
        for (const entry of message.entries) {
            const entries = entriesByMachineId.get(entry.machineId) ?? [];
            entries.push(entry);
            entriesByMachineId.set(entry.machineId, entries);
        }

        const nextEntriesByMachineId = new Map<string, string>();
        const normalizedEntriesByMachineId = new Map<
            string,
            Array<{
                sessionId: string;
                linkGeneration: string;
                demand: ExternalSessionStatusDemandReplaceV1['entries'][number]['demand'];
            }>
        >();
        for (const [machineId, entries] of entriesByMachineId) {
            const normalized = entries
                .map((entry) => ({
                    sessionId: entry.sessionId,
                    linkGeneration: entry.linkGeneration,
                    demand: entry.demand,
                }))
                .sort((a, b) => compareCodeUnits(a.sessionId, b.sessionId)
                    || compareCodeUnits(a.linkGeneration, b.linkGeneration)
                    || compareCodeUnits(a.demand, b.demand));
            normalizedEntriesByMachineId.set(machineId, normalized);
            nextEntriesByMachineId.set(machineId, JSON.stringify(normalized));
        }

        const affectedMachineIds = [...new Set([
            ...currentEntriesByMachineId.keys(),
            ...nextEntriesByMachineId.keys(),
        ])].sort();
        for (const machineId of affectedMachineIds) {
            const previousKey = currentEntriesByMachineId.get(machineId);
            const nextKey = nextEntriesByMachineId.get(machineId);
            if (previousKey !== undefined && previousKey === nextKey) {
                continue;
            }
            deps.io.to(machineRoom(userId, machineId)).emit(
                EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1,
                {
                    v: 1,
                    type: 'replace',
                    clientConnectionId: socket.id,
                    revision: message.revision,
                    entries: normalizedEntriesByMachineId.get(machineId) ?? [],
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
