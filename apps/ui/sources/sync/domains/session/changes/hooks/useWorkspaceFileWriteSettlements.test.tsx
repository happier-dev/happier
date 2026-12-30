import { afterEach, expect, it } from 'vitest';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';

import { act, createMachineFixture, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';

import { useWorkspaceFileWriteSettlements } from './useWorkspaceFileWriteSettlements';

const original = storage.getState();
afterEach(async () => { await standardCleanup(); storage.setState(original); });

it('reads no historical rows when only the current reply text changes', async () => {
    const { serverId } = getActiveServerSnapshot();
    const scope = { serverId, machineId: 'machine', rootPath: '/repo' };
    const sessionId = 'session';
    const apply = (messages: NormalizedMessage[]) => storage.getState().applyMessages(sessionId, messages);
    const stream = (tick: number): NormalizedMessage => ({
        id: 'reply', localId: 'reply', createdAt: 6_000, sourceUpdatedAt: tick, isSidechain: false, role: 'agent',
        content: [{ type: 'text', text: `reply ${tick}`, uuid: 'reply', parentUUID: null }],
        meta: { happierStreamSegmentV1: {
            v: 1, segmentKind: 'assistant', segmentLocalId: 'reply', segmentState: 'streaming', startedAtMs: 6_000, updatedAtMs: tick,
        } },
    });
    storage.setState({ sessions: { [sessionId]: createSessionFixture({
        id: sessionId, serverId, active: true, metadata: { path: '/repo', host: 'local', machineId: 'machine' },
    }) }, machines: { machine: createMachineFixture({ id: 'machine', active: true }) }, sessionMessages: {} });
    apply(Array.from({ length: 5_000 }, (_, i): NormalizedMessage => ({
        id: `past-${i}`, localId: null, createdAt: i + 1, isSidechain: false, role: 'agent',
        content: [{ type: 'text', text: 'Previous reply', uuid: `past-${i}`, parentUUID: null }],
    })));
    apply([stream(6_000), {
        id: 'write-call', localId: null, createdAt: 6_001, isSidechain: false, role: 'agent',
        content: [{ type: 'tool-call', id: 'write', name: 'Write', input: { file_path: '/repo/note.txt', content: 'hello' },
            description: null, uuid: 'write-call', parentUUID: null }],
    }]);
    storage.getState().applyMessagesLoaded(sessionId);
    const settled: (readonly string[])[] = [];
    await renderHook(() => useWorkspaceFileWriteSettlements(scope, paths => settled.push(paths)));
    for (let i = 0; i < 10; i += 1) await act(async () => { apply([stream(6_010 + i)]); });

    const pieces = 80;
    for (let i = 0; i < pieces; i += 1) await act(async () => { apply([stream(6_020 + i)]); });

    let historicalReads = 0;
    await act(async () => {
        apply([stream(6_200)]);
        const all = storage.getState().sessionMessages;
        const transcript = all[sessionId]!;
        const history = new Set(transcript.messageIdsOldestFirst.slice(0, 5_000));
        const byId = new Proxy(transcript.messagesById, {
            get(target, key, receiver) {
                if (typeof key === 'string' && history.has(key)) historicalReads += 1;
                return Reflect.get(target, key, receiver);
            },
        });
        storage.setState({ sessionMessages: { ...all, [sessionId]: { ...transcript, messagesById: byId } } });
    });
    const textReads = historicalReads;
    await act(async () => { apply([{
        id: 'write-result', localId: null, createdAt: 6_201, isSidechain: false, role: 'agent',
        content: [{ type: 'tool-result', tool_use_id: 'write', content: 'written', is_error: false, uuid: 'result', parentUUID: null }],
    }]); });
    expect(settled).toEqual([['note.txt']]);
    expect(textReads).toBe(0);
});
