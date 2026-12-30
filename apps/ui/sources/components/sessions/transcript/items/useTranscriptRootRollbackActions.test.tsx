import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { readRuntimeCapabilitiesForSession } from '@happier-dev/agents';

import { renderHook } from '@/dev/testkit';
import { createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import type { Message } from "@happier-dev/session-core/messages";
import type { Session } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storageStore';
import { useSessionMessagesById, useSessionTranscriptIds } from '@/sync/store/hooks';
import * as turnChanges from '@/sync/domains/session/changes/derivation/deriveTurnChangeSetsFromMessages';
import { resolveRewindScopePlan } from '@/sync/domains/sessionRollback/rewindScopeChoices';
import { resolveCheckpointRollbackEvidence } from '@/sync/domains/sessionRollback/rollbackUiSupport';

import { useTranscriptRootRollbackActions } from './useTranscriptRootRollbackActions';

function createMetadata(mode: 'appServer' | 'acp' = 'appServer') {
    const selection = {
        path: '/workspace',
        host: 'localhost',
        flavor: 'codex',
        codexBackendMode: mode,
    } as const;
    // Use the real typed Agent publisher, not a fabricated capability fragment.
    const capabilities = readRuntimeCapabilitiesForSession({ agentId: 'codex', metadata: selection });
    if (!capabilities) throw new Error('Expected Codex runtime capability publication');
    return { ...selection, agentRuntimeCapabilitiesV1: capabilities };
}

const metadata = createMetadata();

const messagesById: Readonly<Record<string, Message>> = {
    user: {
        kind: 'user-text',
        id: 'user',
        seq: 1,
        localId: 'local-user',
        createdAt: 1,
        text: 'first prompt',
    },
};

function createSession(rollbackEligibleTurnStarts?: readonly number[]): Session {
    return createSessionFixture({
        id: 'session-1',
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1,
        metadata,
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        ...(rollbackEligibleTurnStarts ? { rollbackEligibleTurnStarts } : {}),
    });
}

function orderedCheckpointTranscript(promptCount: number) {
    const prompts = Array.from({ length: promptCount }, (_, index) => 2 * index + 1);
    const messages = prompts.flatMap((seq, index) => {
        const turnId = `turn-${index}`;
        const scopeId = 'session-1:/workspace';
        const provider = 'scm:git';
        return [
            { ...messagesById.user!, id: `prompt-${index}`, seq, createdAt: seq },
            createToolCallMessageFixture({
                id: `diff-${index}`, seq: seq + 1, createdAt: seq + 1,
                tool: { name: 'Diff', state: 'completed', input: {
                    files: [{ file_path: `file-${index}.txt`, change_kind: 'modified' }],
                    _happier: {
                        v: 2, protocol: 'codex', provider, rawToolName: 'Diff', canonicalToolName: 'Diff',
                        sessionChangeScope: 'turn', sessionId: 'session-1', turnId,
                        source: 'scm_checkpoint', confidence: 'exact', turnStatus: 'completed',
                        seqRange: { startSeqInclusive: seq, endSeqInclusive: seq + 1 },
                        repositoryCheckpoint: {
                            version: 1, scopeId, startRef: `refs/start/${turnId}`, finalRef: `refs/final/${turnId}`,
                            baseRefSource: 'turn_start', contentConfidence: 'exact',
                            attributionScope: 'no_happier_checkpoint_overlap_observed',
                            receipts: [{ id: 'checkpoint.diff_computed' }],
                        },
                    },
                } },
            }),
        ];
    });
    return {
        prompts,
        messages,
        props: {
            messageIdsOldestFirst: messages.map(message => message.id),
            messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
            forkMessageMetadataById: null,
            sessionMetadataSignature: 'metadata-v1',
        },
    };
}

describe('useTranscriptRootRollbackActions', () => {
    it.each([2, 20])('does no Git candidate comparisons for %i prompts with native file scopes', async (size) => {
        const { prompts, props } = orderedCheckpointTranscript(size);
        const session = createSessionFixture({
            ...createSession(prompts),
            metadata: {
                path: '/workspace', host: 'localhost', flavor: 'opencode',
                agentRuntimeCapabilitiesV1: { rollbackModes: ['conversation_only', 'conversation_and_workspace'] },
            },
        });
        const derive = turnChanges.deriveTurnChangeSetsFromMessages;
        let comparisons = 0;
        // Observe the first field read in each candidate comparison while using the real derived evidence.
        const observed = vi.spyOn(turnChanges, 'deriveTurnChangeSetsFromMessages').mockImplementation(
            (...args) => derive(...args).map(turn => ({
                ...turn,
                get sessionId() {
                    comparisons++;
                    return turn.sessionId;
                },
            })),
        );
        try {
            const hook = await renderHook(() => useTranscriptRootRollbackActions({ ...props, session }));
            try {
                const actions = Object.values(hook.getCurrent().rollbackActionsByMessageId);
                expect(actions).toHaveLength(size);
                expect(resolveRewindScopePlan(actions[0]!)).toMatchObject({
                    kind: 'choose', choices: [{ id: 'conversation_and_workspace' }, { id: 'conversation_only' }],
                });
                expect(comparisons).toBe(0);
                expect(actions.every(action => !action.checkpointCodeRollback)).toBe(true);
            } finally {
                await hook.unmount();
            }
        } finally {
            observed.mockRestore();
        }
    });

    it('offers combined Git recovery only through the last turn that changed files', async () => {
        const { prompts, messages, props } = orderedCheckpointTranscript(2);
        const session = createSession(prompts);
        const hook = await renderHook(() => useTranscriptRootRollbackActions({ ...props, session }));
        try {
            const actions = hook.getCurrent().rollbackActionsByMessageId;
            expect(resolveRewindScopePlan({
                rollbackModes: actions['prompt-0']!.rollbackModes,
                checkpoint: actions['prompt-0']!.checkpointCodeRollback,
            })).toMatchObject({ kind: 'direct' });
            expect(resolveRewindScopePlan({
                rollbackModes: actions['prompt-1']!.rollbackModes,
                checkpoint: actions['prompt-1']!.checkpointCodeRollback,
            })).toMatchObject({ kind: 'choose', choices: expect.arrayContaining([
                expect.objectContaining({ id: 'conversation_and_code_with_stash', enabled: true }),
            ]) });
            const turnChangeSets = turnChanges.deriveTurnChangeSetsFromMessages(messages);
            expect(resolveCheckpointRollbackEvidence({
                conversationRollbackSupported: false, sessionId: session.id, turnId: 'turn-0', turnChangeSets,
            })).toMatchObject({ turnId: 'turn-0', conversationRollbackSupported: false });
        } finally {
            await hook.unmount();
        }
    });

    it('recomputes point rollback actions when the server publishes eligible turn starts', async () => {
        const initialProps = {
            messageIdsOldestFirst: ['user'],
            forkMessageMetadataById: null,
            messagesById,
            session: createSession(),
            sessionMetadataSignature: 'metadata-v1',
        };
        const hook = await renderHook(
            (props: typeof initialProps) => useTranscriptRootRollbackActions(props),
            { initialProps },
        );

        expect(hook.getCurrent().rollbackActionsByMessageId).toEqual({});

        await hook.rerender({
            ...initialProps,
            session: createSession([1]),
        });

        expect(hook.getCurrent().rollbackActionsByMessageId).toEqual({
            user: {
                target: { type: 'before_user_message', userMessageSeq: 1 },
                restoredDraftText: 'first prompt',
            },
        });

        await hook.rerender({
            ...initialProps,
            session: createSessionFixture({ ...createSession([1]), access: createSessionAccessFixture('view') }),
        });
        expect(hook.getCurrent().rollbackActionsByMessageId).toEqual({});

        const unsupportedMetadata = createMetadata('acp');
        await hook.rerender({
            ...initialProps,
            session: createSessionFixture({ ...createSession([1]), metadata: unsupportedMetadata }),
            sessionMetadataSignature: 'metadata-acp',
        });
        expect(hook.getCurrent().rollbackActionsByMessageId).toEqual({});

        await hook.unmount();
    });

    it('keeps rollback actions stable when only the unused turns projection changes', async () => {
        const eligibleTurnStarts = [1] as const;
        const session = createSessionFixture({
            ...createSession(eligibleTurnStarts),
            sessionTurns: { v: 1, sessionId: 'session-1', updatedAt: 1, turns: [] },
        });
        const initialProps = {
            messageIdsOldestFirst: ['user'],
            forkMessageMetadataById: null,
            messagesById,
            session,
            sessionMetadataSignature: 'metadata-v1',
        };
        const hook = await renderHook(
            (props: typeof initialProps) => useTranscriptRootRollbackActions(props),
            { initialProps },
        );
        const initialActions = hook.getCurrent().rollbackActionsByMessageId;

        await hook.rerender({
            ...initialProps,
            session: createSessionFixture({
                ...session,
                sessionTurns: { v: 1, sessionId: 'session-1', updatedAt: 2, turns: [] },
            }),
        });

        expect(hook.getCurrent().rollbackActionsByMessageId).toBe(initialActions);

        await hook.unmount();
    });

    it('recomputes rollback actions when the transcript store publishes another prompt', async () => {
        const previous = storage.getState();
        const session = createSessionFixture({ ...createSession([1, 4]), id: 'rollback-publication' });
        storage.getState().applySessions([session]);
        storage.getState().applyMessages(session.id, [{
            id: 'user', seq: 1, localId: null, createdAt: 1,
            role: 'user', isSidechain: false, content: { type: 'text', text: 'first prompt' },
        }]);
        const initialTranscript = storage.getState().sessionMessages[session.id]!;
        const firstMessageId = initialTranscript.messageIdsOldestFirst[0]!;
        const hook = await renderHook(() => {
            const { ids } = useSessionTranscriptIds(session.id);
            const committedMessages = useSessionMessagesById(session.id, true, { textUpdates: false });
            return useTranscriptRootRollbackActions({
                messageIdsOldestFirst: ids,
                forkMessageMetadataById: null,
                messagesById: committedMessages,
                session,
                sessionMetadataSignature: 'metadata-v1',
            });
        });
        try {
            expect(hook.getCurrent().rollbackActionsByMessageId).toHaveProperty(firstMessageId);
            await act(async () => {
                storage.getState().applyMessages(session.id, [{
                    id: 'second-user', seq: 4, localId: null, createdAt: 4,
                    role: 'user', isSidechain: false, content: { type: 'text', text: 'second prompt' },
                }]);
            });
            const nextTranscript = storage.getState().sessionMessages[session.id]!;
            expect(nextTranscript.messagesById).not.toBe(initialTranscript.messagesById);
            expect(nextTranscript.messageIdsOldestFirst).not.toBe(initialTranscript.messageIdsOldestFirst);
            expect(hook.getCurrent().rollbackActionsByMessageId).toMatchObject({
                [firstMessageId]: {
                    target: { type: 'before_user_message', userMessageSeq: 1 },
                    restoredDraftText: 'first prompt',
                },
                [nextTranscript.messageIdsOldestFirst[1]!]: {
                    target: { type: 'before_user_message', userMessageSeq: 4 },
                    restoredDraftText: 'second prompt',
                },
            });
        } finally {
            await hook.unmount();
            storage.setState(previous);
        }
    });
});
