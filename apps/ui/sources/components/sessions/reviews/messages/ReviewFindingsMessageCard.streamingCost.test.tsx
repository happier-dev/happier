import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '@happier-dev/session-core/messages';
import { createReducer } from '@happier-dev/session-core/reducer';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installToolShellCommonModuleMocks } from '@/components/tools/shell/views/ToolView.testHelpers';
import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { getStorage, storage } from '@/sync/domains/state/storage';
import { createMessagesByRefsSelector, type MessagesByRefsSelectorOptions } from '@/sync/store/messageSelection';
import * as resolveEffectiveModule from './resolveEffectiveReviewFindings';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

installToolShellCommonModuleMocks();
vi.mock('expo-image', () => ({ Image: (props: any) => React.createElement('Image', props, null) }));
vi.mock('@/sync/ops/sessionExecutionRuns', () => ({
    sessionExecutionRunAction: vi.fn(async () => ({ ok: true })),
    sessionExecutionRunList: vi.fn(async () => ({ runs: [] })),
    sessionExecutionRunGet: vi.fn(async () => ({ ok: false, error: 'not found' })),
}));

import { ReviewFindingsMessageCard } from './ReviewFindingsMessageCard';

const initialState = storage.getState();

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    storage.setState(initialState, true);
});

describe('W16-C ReviewFindingsMessageCard streaming cost contract', () => {
    it('does not re-scan transcript or re-render ReviewFindingsMessageCard on streamed text deltas', async () => {
        const sessionId = 'sess-stream-cost';
        const streamingMsgId = 'msg-streaming';
        const messagesById: Record<string, Message> = {
            [streamingMsgId]: {
                id: streamingMsgId,
                kind: 'agent-text',
                createdAt: 100,
                text: 'Thinking...',
                isThinking: false,
            } as Message,
        };
        const messageIdsOldestFirst = [streamingMsgId];
        for (let i = 0; i < 40; i += 1) {
            const id = `msg-hist-${i}`;
            messagesById[id] = {
                id,
                kind: 'agent-text',
                createdAt: 10 + i,
                text: `Historical message ${i}`,
                isThinking: false,
            } as Message;
            messageIdsOldestFirst.unshift(id);
        }

        const reducerState = createReducer();
        getStorage().setState((state) => ({
            ...state,
            sessionMessages: {
                ...state.sessionMessages,
                [sessionId]: {
                    messageIdsOldestFirst,
                    messagesById,
                    messageRevisionsById: Object.fromEntries(messageIdsOldestFirst.map((id) => [id, 1])),
                    messagesMap: messagesById,
                    reducerState,
                    latestThinkingMessageId: null,
                    latestThinkingMessageActivityAtMs: null,
                    messagesVersion: 1,
                    isLoaded: true,
                },
            },
        }));

        const payload = {
            runRef: { runId: 'run-stream-1', callId: 'call-1', backendId: 'claude', retentionPolicy: 'resumable' as const },
            summary: 'Found 10 issues.',
            overviewMarkdown: 'Overview.',
            generatedAtMs: 1,
            findings: Array.from({ length: 10 }, (_, i) => ({
                id: `f-${i}`,
                title: `Finding ${i}`,
                severity: 'high' as const,
                category: 'correctness' as const,
                summary: `Summary ${i}`,
                filePath: `src/file-${i}.ts`,
                startLine: i + 1,
            })),
            questions: [],
            assumptions: [],
        };

        const baseSource = createTestSessionTranscriptSource({
            sessionId,
            serverId: 'server-1',
            authorship: { viewerScope: { serverId: 'server-1', accountId: 'acct-1' }, hasOtherNamedCollaborator: false },
        });
        const liveSource = {
            ...baseSource,
            useMessageIdsOldestFirst: () => getStorage()((state) => state.sessionMessages[sessionId]?.messageIdsOldestFirst ?? []),
            useMessagesByIds: (ids: readonly string[], options?: MessagesByRefsSelectorOptions) => {
                const selector = React.useMemo(
                    () => createMessagesByRefsSelector(ids.map((messageId) => ({ sessionId, messageId })), options),
                    [ids, options?.retain],
                );
                return getStorage()(selector).messages;
            },
        };

        await renderWithSessionTranscriptSource(
            <ReviewFindingsMessageCard sessionId={sessionId} payload={payload} canSendMessages />,
            liveSource,
        );

        const resolveSpy = vi.spyOn(resolveEffectiveModule, 'resolveEffectiveReviewFindings');
        resolveSpy.mockClear();

        // Simulate 25 live streaming text chunks arriving on `msg-streaming`.
        for (let chunk = 1; chunk <= 25; chunk += 1) {
            await act(async () => {
                getStorage().setState((state) => {
                    const current = state.sessionMessages[sessionId]!;
                    const nextMessage: Message = {
                        ...current.messagesById[streamingMsgId]!,
                        text: `Streaming token chunk ${chunk}`,
                    } as Message;
                    const nextById = { ...current.messagesById, [streamingMsgId]: nextMessage };
                    return {
                        ...state,
                        sessionMessages: {
                            ...state.sessionMessages,
                            [sessionId]: {
                                ...current,
                                messagesById: nextById,
                                messagesMap: nextById,
                                messageRevisionsById: {
                                    ...current.messageRevisionsById,
                                    [streamingMsgId]: chunk + 1,
                                },
                                messagesVersion: current.messagesVersion + 1,
                            },
                        },
                    };
                });
            });
        }

        // Before: every single streamed text chunk re-rendered the card and ran resolveEffectiveReviewFindings
        // (25 calls across 41 messages = 1,025 message scans for 1 card!).
        // After: retain predicate ignores non-review-follow-up message changes -> 0 calls!
        expect(resolveSpy).toHaveBeenCalledTimes(0);

        // Real-change control: an actual review_follow_up.v1 meta update MUST notify and recompute!
        await act(async () => {
            getStorage().setState((state) => {
                const current = state.sessionMessages[sessionId]!;
                const nextMessage: Message = {
                    ...current.messagesById[streamingMsgId]!,
                    meta: {
                        happier: {
                            kind: 'review_follow_up.v1',
                            payload: {
                                runRef: payload.runRef,
                                findingId: 'f-0',
                                question: 'Should we fix this?',
                                answer: 'Yes.',
                            },
                        },
                    },
                } as Message;
                const nextById = { ...current.messagesById, [streamingMsgId]: nextMessage };
                return {
                    ...state,
                    sessionMessages: {
                        ...state.sessionMessages,
                        [sessionId]: {
                            ...current,
                            messagesById: nextById,
                            messagesMap: nextById,
                            messageRevisionsById: {
                                ...current.messageRevisionsById,
                                [streamingMsgId]: 999,
                            },
                            messagesVersion: current.messagesVersion + 1,
                        },
                    },
                };
            });
        });
        expect(resolveSpy).toHaveBeenCalledTimes(1);
    });
});
