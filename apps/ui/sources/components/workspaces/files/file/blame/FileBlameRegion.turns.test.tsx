import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, createSessionMessagesFixture, createToolCallMessageFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import type { Message } from '@happier-dev/session-core/messages';
import { useFileBlameRegion, type FileBlameRegionInput } from './FileBlameRegion';

// The Machine RPC is the external boundary; the turns' evidence and the note stay real.
vi.mock('@/sync/ops/machineScmBlame', () => ({ machineScmBlameFile: async () => ({ success: false, errorCode: 'untracked', error: 'untracked' }) }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key, params) => params ? `${key} ${JSON.stringify(params)}` : key }));

let previousState: ReturnType<typeof storage.getState>;
beforeEach(() => { previousState = storage.getState(); });
afterEach(async () => { await standardCleanup(); storage.setState(previousState); });

/** A turn that wrote one line of notes.md, as the Agent's own Diff reports it. */
function turnMessages(turn: number, before: string, after: string, hunk: string): Message[] {
    const seq = turn * 10;
    return [
        { kind: 'user-text', id: `u${turn}`, seq, localId: null, createdAt: seq, text: 'Write' },
        createToolCallMessageFixture({ id: `d${turn}`, seq: seq + 2, createdAt: seq + 2, tool: {
            name: 'Diff', state: 'completed', createdAt: seq + 1, startedAt: seq + 1, completedAt: seq + 2, description: null, result: { status: 'completed' },
            input: { files: [{ file_path: '/repo/notes.md', change_kind: before ? 'modified' : 'added', oldText: before, newText: after,
                unified_diff: `diff --git a/notes.md b/notes.md\n${hunk}` }],
                _happier: { v: 2, protocol: 'codex', provider: 'codex', rawToolName: 'CodexDiff', canonicalToolName: 'Diff', sessionChangeScope: 'turn',
                    turnId: `t${turn}`, sessionId: 's', source: 'provider_native', confidence: 'exact', turnStatus: 'completed',
                    seqRange: { startSeqInclusive: seq, endSeqInclusive: seq + 2 } } } } }),
    ];
}

function seed(turnCount: 1 | 2) {
    const messages = [...turnMessages(1, '', 'one\n', '@@ -0,0 +1 @@\n+one\n'),
        ...(turnCount === 2 ? turnMessages(2, 'one\n', 'one\ntwo\n', '@@ -1 +1,2 @@\n one\n+two\n') : [])];
    const session = createSessionFixture({ id: 's', serverId: 'home', sessionTurns: { v: 1, sessionId: 's', updatedAt: 1,
        turns: [1, 2].slice(0, turnCount).map(turn => ({ turnId: `t${turn}`, status: 'completed' as const, startedAt: turn * 10, updatedAt: turn * 10 + 2,
            transcriptAnchors: { startUserMessageSeq: turn * 10 } })) } });
    storage.setState({ sessions: { ...previousState.sessions, s: session }, sessionMessages: { ...previousState.sessionMessages,
        s: createSessionMessagesFixture({ messageIdsOldestFirst: messages.map(message => message.id),
            messagesById: Object.fromEntries(messages.map(message => [message.id, message])), isLoaded: true }) } });
}

const input = (text: string): FileBlameRegionInput => ({
    scope: { machineId: 'machine', rootPath: '/repo', serverId: 'home', accountId: 'alice' }, path: 'notes.md',
    content: { text, hash: 'a'.repeat(64) }, enabled: true, readBlame: true, sessionAddress: { serverId: 'home', sessionId: 's' }, compact: false,
});

describe('the note over a new file blame', () => {
    it('names the turn that wrote it, and counts the turns when several did', async () => {
        seed(1);
        const one = await renderHook(() => useFileBlameRegion(input('one\n')));
        await vi.waitFor(() => expect(one.getCurrent().note?.text).toContain('files.blame.newFileByTurn '));
        await one.unmount();
        seed(2);
        const two = await renderHook(() => useFileBlameRegion(input('one\ntwo\n')));
        await vi.waitFor(() => expect(two.getCurrent().runs.map(run => run.kind)).toEqual(['session', 'session']));
        expect(two.getCurrent().note?.text).toContain('files.blame.newFileByTurns ');
        expect(two.getCurrent().note?.text).toContain('"count":2');
    });
});
