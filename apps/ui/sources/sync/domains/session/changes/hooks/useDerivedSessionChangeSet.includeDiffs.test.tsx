import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    createSessionFixture,
    createSessionMessagesFixture,
    createToolCallMessageFixture,
    renderHook,
} from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import * as deriveFileChangeDiffModule from '../derivation/deriveFileChangeDiff';
import { useDerivedSessionChangeSet } from './useDerivedSessionChangeSet';

const SERVER_ID = 'srv_x5_test';
const SESSION_ID = 'sess_x5_test';

describe('useDerivedSessionChangeSet includeDiffs option (X5)', () => {
    afterEach(() => {
        storage.setState((state) => {
            const sessions = { ...state.sessions };
            const sessionMessages = { ...state.sessionMessages };
            delete sessions[SESSION_ID];
            delete sessionMessages[SESSION_ID];
            return { ...state, sessions, sessionMessages };
        });
        vi.restoreAllMocks();
    });

    it('skips all deriveFileChangeDiff computations when includeDiffs is false while preserving turns and turnRequestersById', async () => {
        const diffMessage = createToolCallMessageFixture({
            id: 'tool-diff-1',
            createdAt: 10,
            tool: {
                name: 'Diff',
                state: 'completed',
                input: {
                    files: [
                        { file_path: 'src/a.ts', oldText: 'a1\n', newText: 'a2\n', unified_diff: 'diff --git a/src/a.ts b/src/a.ts\n' },
                        { file_path: 'src/b.ts', oldText: 'b1\n', newText: 'b2\n', unified_diff: 'diff --git a/src/b.ts b/src/b.ts\n' },
                        { file_path: 'src/c.ts', oldText: 'c1\n', newText: 'c2\n', unified_diff: 'diff --git a/src/c.ts b/src/c.ts\n' },
                    ],
                    _happier: {
                        v: 2,
                        protocol: 'codex',
                        provider: 'codex',
                        rawToolName: 'CodexDiff',
                        canonicalToolName: 'Diff',
                        sessionChangeScope: 'turn',
                        turnId: 'turn_1',
                        sessionId: SESSION_ID,
                        source: 'provider_native',
                        confidence: 'exact',
                        turnStatus: 'completed',
                        seqRange: { startSeqInclusive: 1, endSeqInclusive: 4 },
                    },
                },
                createdAt: 10,
                startedAt: 10,
                completedAt: 11,
                description: null,
                result: { status: 'completed' },
            },
        });

        const session = createSessionFixture({
            id: SESSION_ID,
            serverId: SERVER_ID,
            latestTurnId: 'turn_1',
            metadata: { path: '/repo', host: 'devbox' },
        });

        storage.setState((state) => ({
            ...state,
            sessions: { ...state.sessions, [SESSION_ID]: session },
            sessionMessages: {
                ...state.sessionMessages,
                [SESSION_ID]: createSessionMessagesFixture({
                    messageIdsOldestFirst: [diffMessage.id],
                    messagesById: { [diffMessage.id]: diffMessage },
                    isLoaded: true,
                }),
            },
        }));

        const diffSpy = vi.spyOn(deriveFileChangeDiffModule, 'deriveFileChangeDiff');

        // With includeDiffs: false (used by useFileBlame): 0 deriveFileChangeDiff calls!
        const noDiffHook = await renderHook(() =>
            useDerivedSessionChangeSet({ serverId: SERVER_ID, sessionId: SESSION_ID }, '/repo', { includeDiffs: false }),
        );
        expect(diffSpy).toHaveBeenCalledTimes(0);
        expect(noDiffHook.getCurrent().sessionChangeSet?.turns.length).toBe(1);
        expect(noDiffHook.getCurrent().turnRequestersById).toBeInstanceOf(Map);
        expect(noDiffHook.getCurrent().providerDiffByPath).toBeNull();
        expect(noDiffHook.getCurrent().latestTurnDiffByPath).toBeNull();
        await noDiffHook.unmount();

        // Default (includeDiffs omitted / true): still computes diff maps.
        diffSpy.mockClear();
        const defaultHook = await renderHook(() =>
            useDerivedSessionChangeSet({ serverId: SERVER_ID, sessionId: SESSION_ID }, '/repo'),
        );
        expect(diffSpy.mock.calls.length).toBeGreaterThan(0);
        expect(defaultHook.getCurrent().providerDiffByPath?.size).toBe(3);
        await defaultHook.unmount();
    });
});
