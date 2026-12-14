import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';

import { useSessionSidechainMessages } from '@/sync/domains/state/storage';
import { storage } from '@/sync/domains/state/storageStore';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';

afterEach(() => {
    standardCleanup();
});

function row(id: string, seq: number, sidechainId?: string, text: string = id): NormalizedMessage {
    return {
        id, seq, localId: null, createdAt: seq, role: 'agent', isSidechain: sidechainId !== undefined, sidechainId,
        content: [{ type: 'text', text, uuid: id, parentUUID: null }],
    };
}

describe('useSessionSidechainMessages', () => {
    it('projects the committed rows of one sidechain without walking them for main transcript updates', async () => {
        const previousState = storage.getState();
        const sessionId = 'sidechain-locality';
        const sidechainId = 'sidechain-a';
        const first = row('row-agent', 1, sidechainId);
        storage.getState().applyMessages(sessionId, [first, row('other-row', 2, 'sidechain-b')]);
        const transcript = storage.getState().sessionMessages[sessionId];
        const sidechainReads = vi.spyOn(transcript.reducerState.sidechains, 'get');
        const hook = await renderHook(() => useSessionSidechainMessages(sessionId, sidechainId), {
            flushOptions: { cycles: 1, turns: 4 },
        });
        try {
            const initial = hook.getCurrent();
            expect(initial).toMatchObject([{ realID: first.id, kind: 'agent-text', text: first.id }]);
            sidechainReads.mockClear();
            for (let seq = 3; seq <= 7; seq += 1) {
                await act(async () => {
                    storage.getState().applyMessages(sessionId, [row(`main-${seq}`, seq)]);
                });
            }
            expect(sidechainReads.mock.calls.filter(([id]) => id === sidechainId)).toHaveLength(0);
            expect(hook.getCurrent()).toBe(initial);

            await act(async () => {
                storage.getState().applyMessages(sessionId, [row('sidechain-answer', 9, sidechainId)]);
            });
            expect(hook.getCurrent()).toMatchObject([{ realID: first.id }, { realID: 'sidechain-answer', text: 'sidechain-answer' }]);
            expect(hook.getCurrent()[0]).toBe(initial[0]);
            await act(async () => {
                storage.getState().applyMessages(sessionId, [], {
                    metadataUpdates: [{ id: first.id, localId: null, sourceUpdatedAt: 10 }],
                });
            });
            expect(hook.getCurrent()[0]).toMatchObject({ sourceUpdatedAt: 10 });
            await act(async () => {
                storage.getState().resetSessionMessages(sessionId);
                await flushHookEffects({ cycles: 1, turns: 4 });
            });
            expect(hook.getCurrent()).toEqual([]);
        } finally {
            await hook.unmount();
            sidechainReads.mockRestore();
            storage.setState(previousState);
        }
    });

    it('returns nothing for an unknown sidechain or an absent id', async () => {
        const previousState = storage.getState();
        try {
            storage.getState().applyMessages('s-1', [row('row-agent', 1, 'sidechain-a')]);

            const unknown = await renderHook(() => useSessionSidechainMessages('s-1', 'sidechain-missing'), {
                flushOptions: { cycles: 1, turns: 4 },
            });
            expect(unknown.getCurrent()).toEqual([]);
            await unknown.unmount();

            const absent = await renderHook(() => useSessionSidechainMessages('s-1', null), {
                flushOptions: { cycles: 1, turns: 4 },
            });
            expect(absent.getCurrent()).toEqual([]);
            await absent.unmount();
        } finally {
            storage.setState(previousState);
        }
    });
});
