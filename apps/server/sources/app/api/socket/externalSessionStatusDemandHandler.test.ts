import { describe, expect, it, vi } from 'vitest';
import {
    EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1,
    type ExternalSessionStatusDemandDaemonMessageV1,
} from '@happier-dev/protocol';

import { externalSessionStatusDemandHandler } from './externalSessionStatusDemandHandler';

function createHarness(clientType: 'user-scoped' | 'machine-scoped' = 'user-scoped') {
    const listeners = new Map<string, (payload?: unknown) => void>();
    const emitted: Array<{
        room: string;
        event: string;
        payload: ExternalSessionStatusDemandDaemonMessageV1;
    }> = [];
    const socket = {
        id: 'socket-1',
        data: { clientType },
        on: vi.fn((event: string, listener: (payload?: unknown) => void) => {
            listeners.set(event, listener);
        }),
    };
    const io = {
        to: vi.fn((room: string) => ({
            emit: (event: string, payload: ExternalSessionStatusDemandDaemonMessageV1) => {
                emitted.push({ room, event, payload });
            },
        })),
    };

    externalSessionStatusDemandHandler('user-1', socket, { io });
    return { listeners, emitted, socket, io };
}

describe('externalSessionStatusDemandHandler', () => {
    it('partitions one authenticated user replace-set into one batched message per machine', () => {
        const harness = createHarness();
        harness.listeners.get(EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1)?.({
            v: 1,
            type: 'replace',
            revision: 4,
            entries: [
                {
                    sessionId: 'session-1',
                    machineId: 'machine-1',
                    linkGeneration: 'generation-1',
                    demand: 'visible',
                },
                {
                    sessionId: 'session-2',
                    machineId: 'machine-1',
                    linkGeneration: 'generation-2',
                    demand: 'loaded',
                },
                {
                    sessionId: 'session-3',
                    machineId: 'machine-2',
                    linkGeneration: 'generation-3',
                    demand: 'open',
                },
            ],
        });

        expect(harness.emitted).toEqual([
            {
                room: 'machine:machine-1:user-1',
                event: EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1,
                payload: {
                    v: 1,
                    type: 'replace',
                    clientConnectionId: 'socket-1',
                    revision: 4,
                    entries: [
                        {
                            sessionId: 'session-1',
                            linkGeneration: 'generation-1',
                            demand: 'visible',
                        },
                        {
                            sessionId: 'session-2',
                            linkGeneration: 'generation-2',
                            demand: 'loaded',
                        },
                    ],
                },
            },
            {
                room: 'machine:machine-2:user-1',
                event: EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1,
                payload: {
                    v: 1,
                    type: 'replace',
                    clientConnectionId: 'socket-1',
                    revision: 4,
                    entries: [{
                        sessionId: 'session-3',
                        linkGeneration: 'generation-3',
                        demand: 'open',
                    }],
                },
            },
        ]);
    });

    it('relays disconnect cleanup to every machine touched by the latest valid set', () => {
        const harness = createHarness();
        const listener = harness.listeners.get(EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1);
        listener?.({
            v: 1,
            type: 'replace',
            revision: 1,
            entries: [
                {
                    sessionId: 'session-1',
                    machineId: 'machine-1',
                    linkGeneration: 'generation-1',
                    demand: 'visible',
                },
                {
                    sessionId: 'session-2',
                    machineId: 'machine-2',
                    linkGeneration: 'generation-1',
                    demand: 'visible',
                },
            ],
        });
        harness.listeners.get('disconnect')?.();

        expect(harness.emitted.slice(2)).toEqual([
            {
                room: 'machine:machine-1:user-1',
                event: EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1,
                payload: {
                    v: 1,
                    type: 'disconnect',
                    clientConnectionId: 'socket-1',
                },
            },
            {
                room: 'machine:machine-2:user-1',
                event: EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1,
                payload: {
                    v: 1,
                    type: 'disconnect',
                    clientConnectionId: 'socket-1',
                },
            },
        ]);
    });

    it('sends an empty same-revision replace when a client scroll removes its final link on a machine', () => {
        const harness = createHarness();
        const listener = harness.listeners.get(EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1);
        listener?.({
            v: 1,
            type: 'replace',
            revision: 1,
            entries: [{
                sessionId: 'session-1',
                machineId: 'machine-1',
                linkGeneration: 'generation-1',
                demand: 'visible',
            }],
        });
        listener?.({
            v: 1,
            type: 'replace',
            revision: 2,
            entries: [],
        });

        expect(harness.emitted[1]).toEqual({
            room: 'machine:machine-1:user-1',
            event: EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1,
            payload: {
                v: 1,
                type: 'replace',
                clientConnectionId: 'socket-1',
                revision: 2,
                entries: [],
            },
        });
    });

    it('does not register on machine-scoped sockets and drops malformed or over-bound payloads', () => {
        const machineHarness = createHarness('machine-scoped');
        expect(machineHarness.socket.on).not.toHaveBeenCalled();

        const userHarness = createHarness();
        userHarness.listeners.get(EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1)?.({
            v: 1,
            type: 'replace',
            revision: 1,
            entries: Array.from({ length: 257 }, (_, index) => ({
                sessionId: `session-${index}`,
                machineId: 'machine-1',
                linkGeneration: 'generation-1',
                demand: 'visible',
            })),
        });
        expect(userHarness.emitted).toEqual([]);
    });

    it('skips emitting unchanged per-machine replace sets while keeping disconnect cleanup for all active machines', () => {
        const harness = createHarness();
        const listener = harness.listeners.get(EXTERNAL_SESSION_STATUS_DEMAND_EVENT_V1);
        const makeEntries = (m1Demand: 'visible' | 'open') => [
            { sessionId: 'session-1', machineId: 'machine-1', linkGeneration: 'gen-1', demand: m1Demand },
            { sessionId: 'session-2', machineId: 'machine-2', linkGeneration: 'gen-2', demand: 'visible' as const },
            { sessionId: 'session-3', machineId: 'machine-3', linkGeneration: 'gen-3', demand: 'loaded' as const },
            { sessionId: 'session-4', machineId: 'machine-4', linkGeneration: 'gen-4', demand: 'visible' as const },
            { sessionId: 'session-5', machineId: 'machine-5', linkGeneration: 'gen-5', demand: 'visible' as const },
        ];
        listener?.({ v: 1, type: 'replace', revision: 1, entries: makeEntries('visible') });
        expect(harness.emitted).toHaveLength(5);

        harness.emitted.length = 0;
        // Revision 2 changes only machine-1; machines 2..5 are unchanged.
        listener?.({ v: 1, type: 'replace', revision: 2, entries: makeEntries('open') });
        expect(harness.emitted).toHaveLength(1);
        expect(harness.emitted[0]?.room).toBe('machine:machine-1:user-1');

        harness.emitted.length = 0;
        // Revision 3 is an identical set (different order) -> 0 emits.
        listener?.({ v: 1, type: 'replace', revision: 3, entries: [...makeEntries('open')].reverse() });
        expect(harness.emitted).toHaveLength(0);

        // Disconnect still cleans up all 5 machines.
        harness.listeners.get('disconnect')?.();
        expect(harness.emitted.map(item => item.room)).toEqual([
            'machine:machine-1:user-1',
            'machine:machine-2:user-1',
            'machine:machine-3:user-1',
            'machine:machine-4:user-1',
            'machine:machine-5:user-1',
        ]);
    });
});
