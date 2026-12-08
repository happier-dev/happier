import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { PersistedSessionMessagePinV1 } from '@happier-dev/session-core/pins';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import {
    readPersistedSessionMessagePins,
    savePersistedSessionMessagePins,
} from '@/sync/domains/state/sessionMessagePinsPersistence';

const mmkvStore = vi.hoisted(() => new Map<string, string>());
const mmkvGetStringCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) {
            mmkvGetStringCalls.count += 1;
            return mmkvStore.get(key);
        }

        set(key: string, value: string) {
            mmkvStore.set(key, value);
        }

        delete(key: string) {
            mmkvStore.delete(key);
        }
    }

    return { MMKV };
});

const scopeA: ServerAccountScope = { serverId: 'server-a', accountId: 'account-a' };

function buildCompletedRequests(count: number): Record<string, any> {
    const completed: Record<string, any> = {};
    for (let i = 0; i < count; i += 1) {
        completed[`perm-${i}`] = {
            tool: 'Bash',
            arguments: { command: `echo ${i}` },
            createdAt: 100 + i,
            completedAt: 150 + i,
            status: 'approved',
            decision: 'approved',
            mode: 'default',
            allowedTools: ['Bash'],
        };
    }
    return completed;
}

function createHarness(createMessagesDomain: typeof import('./messages').createMessagesDomain, initial: any) {
    let state: any = {
        sessions: {},
        sessionListRowsByServerId: {},
        ordinarySessionListMembershipByServerId: {},
        archivedSessionListMembershipByServerId: {},
        sessionListViewData: null,
        sessionListViewDataByServerId: {},
        machines: {},
        machineDisplayById: {},
        settings: {},
        sessionPending: {},
        sessionMessages: {},
        sessionLocalStateScope: scopeA,
        ...initial,
    };

    const get = () => state;
    const set = (updater: any) => {
        const next = typeof updater === 'function' ? updater(state) : updater;
        state = { ...state, ...next };
    };

    const domain = createMessagesDomain({ get, set } as any);
    return { get, set, domain };
}

function streamChunk(text: string, updatedAtMs: number): NormalizedMessage {
    return {
        id: 'stream-segment',
        seq: 0,
        localId: 'stream-segment',
        createdAt: 5_000,
        isSidechain: false,
        role: 'agent',
        content: [{ type: 'text', text, uuid: 'stream-segment', parentUUID: null }],
        meta: {
            happierStreamSegmentV1: {
                v: 1,
                segmentKind: 'assistant',
                segmentLocalId: 'stream-segment',
                segmentState: 'streaming',
                startedAtMs: 5_000,
                updatedAtMs,
            },
        },
    } as unknown as NormalizedMessage;
}

describe('messages domain: streaming hot-path waste', () => {
    beforeEach(() => {
        mmkvStore.clear();
        mmkvGetStringCalls.count = 0;
    });

    it('skips redundant agentState permission scans, pin storage reads, and localStorage debug reads on ephemeral streaming chunks', async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { syncPerformanceTelemetry } = await import('@/sync/runtime/syncPerformanceTelemetry');
        const pin: PersistedSessionMessagePinV1 = {
            version: 1,
            sessionId: 's1',
            seq: 42,
            transcriptBlockIndex: 0,
            routeMessageId: 'local:local-a1',
            role: 'assistant',
            pinnedAtMs: 1_000,
            label: null,
        };
        savePersistedSessionMessagePins('s1', [pin], scopeA);

        const localStorageGetCalls: string[] = [];
        const fakeLocalStorage = {
            getItem: (key: string) => {
                localStorageGetCalls.push(key);
                return null;
            },
            setItem: () => {},
            removeItem: () => {},
            clear: () => {},
            key: () => null,
            length: 0,
        } as Storage;
        vi.stubGlobal('localStorage', fakeLocalStorage);

        const completedRequests = buildCompletedRequests(40);
        storage.setState(storage.getInitialState(), true);
        storage.setState({
            sessionLocalStateScope: scopeA,
            sessions: {
                s1: {
                    id: 's1',
                    seq: 10,
                    createdAt: 1,
                    updatedAt: 1,
                    active: true,
                    activeAt: 1,
                    lastViewedSessionSeq: 10,
                    metadataVersion: 1,
                    agentStateVersion: 7,
                    metadata: null,
                    agentState: {
                        requests: {},
                        completedRequests,
                    },
                    thinking: true,
                    thinkingAt: 5_000,
                    presence: 'online',
                    permissionMode: null,
                    permissionModeUpdatedAt: 0,
                } as any,
            },
        });
        const domain = storage.getState();
        const set = storage.setState;

        // Initial baseline message establishes lastAppliedAgentStateVersion = 7 and history start.
        domain.applyMessages('s1', [{
            id: 'u1',
            seq: 1,
            localId: null,
            createdAt: 1_000,
            isSidechain: false,
            role: 'user',
            content: { type: 'text', text: 'hello' },
        } as unknown as NormalizedMessage]);

        // Reset counters after initial baseline.
        mmkvGetStringCalls.count = 0;
        localStorageGetCalls.length = 0;

        let agentStateAppliedCount = 0;
        const origMeasure = syncPerformanceTelemetry.measure.bind(syncPerformanceTelemetry);
        const measureSpy = vi.spyOn(syncPerformanceTelemetry, 'measure').mockImplementation((name: any, fields: any, fn: any) => {
            if (name === 'sync.store.messages.reducer' && fields?.agentStateApplied === 1) {
                agentStateAppliedCount += 1;
            }
            return origMeasure(name, fields, fn);
        });

        try {
            let text = 'Start';
            const startedAt = performance.now();
            for (let i = 0; i < 100; i += 1) {
                text += ` token${i}`;
                domain.applyMessages('s1', [streamChunk(text, 5_001 + i)]);
            }
            const elapsedMs = performance.now() - startedAt;
            if (process.env.HAPPIER_STREAM_HOTPATH_REPORT === '1') {
                console.log('STREAM_HOTPATH_METRICS', JSON.stringify({
                    elapsedMs: Number(elapsedMs.toFixed(2)),
                    agentStateAppliedCount,
                    mmkvGetStringCalls: mmkvGetStringCalls.count,
                    localStorageGetCalls: localStorageGetCalls.length,
                }));
            }

            // Ephemeral streaming text chunks with unchanged agentStateVersion must not re-run agentState permissions,
            // must not read pin persistence, and must not re-read localStorage debug flags per chunk.
            expect(agentStateAppliedCount).toBe(0);
            expect(mmkvGetStringCalls.count).toBe(0);
            expect(localStorageGetCalls.length).toBe(0);

            // Control 1: a committed tool-call with unchanged agentStateVersion still applies agentState.
            domain.applyMessages('s1', [{
                id: 't1',
                seq: 11,
                localId: null,
                createdAt: 6_000,
                isSidechain: false,
                role: 'agent',
                content: [{ type: 'tool-call', id: 'perm-0', name: 'Bash', input: { command: 'echo 0' }, description: null }],
            } as unknown as NormalizedMessage]);
            expect(agentStateAppliedCount).toBe(1);

            // Control 2: an agentStateVersion bump still applies agentState even on text.
            set((prev: any) => ({
                sessions: {
                    ...prev.sessions,
                    s1: { ...prev.sessions.s1, agentStateVersion: 8 },
                },
            }));
            domain.applyMessages('s1', [streamChunk(text + ' afterBump', 6_100)]);
            expect(agentStateAppliedCount).toBe(2);

            // Control 3: committed message with server route id still reconciles persisted pins.
            domain.applyMessages('s1', [{
                id: 'server-a1',
                seq: 42,
                localId: 'local-a1',
                createdAt: 6_200,
                isSidechain: false,
                role: 'agent',
                content: [{ type: 'text', text: 'hydrated answer' }],
            } as unknown as NormalizedMessage]);
            expect(readPersistedSessionMessagePins('s1', scopeA)).toEqual([{
                ...pin,
                routeMessageId: 'server:server-a1',
            }]);
        } finally {
            measureSpy.mockRestore();
            vi.unstubAllGlobals();
        }
    });
});
