import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react-test-renderer';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import type { Message } from "@happier-dev/session-core/messages";
import type { Metadata } from '@happier-dev/session-core/state';
import { settingsDefaults } from '@/sync/domains/settings/settings';

import { useTranscriptSelectionEligibleMessageIds } from './useTranscriptSelectionEligibleMessageIds';

function message(overrides: Partial<Message> & Pick<Message, 'id' | 'kind'>): Message {
    return {
        createdAt: 1,
        localId: null,
        text: 'text',
        ...overrides,
    } as Message;
}

function writeSessionMessages(
    messages: readonly Message[],
    options?: Readonly<{ ids?: readonly string[] }>,
): void {
    storage.setState((state) => ({
        ...state,
        sessionMessages: {
            ...state.sessionMessages,
            s1: {
                isLoaded: true,
                messageIdsOldestFirst: [...(options?.ids ?? messages.map((entry) => entry.id))],
                messagesById: Object.fromEntries(messages.map((entry) => [entry.id, entry])),
                messagesMap: Object.fromEntries(messages.map((entry) => [entry.id, entry])),
                messagesVersion: Date.now(),
            } as never,
        },
    }));
}

function streamingMeta(state: 'streaming' | 'complete' | 'interrupted' | null | 'unknown') {
    // Stored-message boundary fixture also exercises malformed stream states.
    return {
        happierStreamSegmentV1: {
            v: 1,
            segmentKind: 'assistant',
            segmentState: state,
            segmentLocalId: 'seg-1',
            updatedAtMs: 1,
        },
    } as unknown as Message['meta'];
}

afterEach(() => {
    standardCleanup();
});

describe('useTranscriptSelectionEligibleMessageIds', () => {
    it('returns selectable transcript ids while excluding discarded, tool, and actively streaming messages', async () => {
        const previousState = storage.getState();
        try {
            writeSessionMessages([
                message({ id: 'user', kind: 'user-text', text: 'hello' }),
                message({ id: 'discarded', kind: 'user-text', localId: 'local-discarded', text: 'discarded' }),
                message({ id: 'tool', kind: 'tool-call' } as Partial<Message> & Pick<Message, 'id' | 'kind'>),
                message({ id: 'streaming', kind: 'agent-text', text: 'partial', meta: streamingMeta('streaming') }),
                message({ id: 'complete', kind: 'agent-text', text: 'done' }),
            ]);
            const metadata = { discardedCommittedMessageLocalIds: ['local-discarded'] } as Metadata;

            const hook = await renderHook(
                () => useTranscriptSelectionEligibleMessageIds('s1', { enabled: true, metadata }),
                { flushOptions: { cycles: 1, turns: 4 } },
            );

            expect(hook.getCurrent()).toEqual(['user', 'complete']);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('does not offer selection on a prompt containing only hidden attachment instructions', async () => {
        const previousState = storage.getState();
        try {
            const meta = {
                    happier: {
                        kind: 'attachments.v1',
                        payload: { attachments: [
                            { name: 'file.txt', path: '.happier/uploads/messages/m1/file.txt', mimeType: 'text/plain', sizeBytes: 10, sha256: 'hash' },
                        ] },
                    },
                };
            writeSessionMessages([
                message({ id: 'attachment', kind: 'user-text', text: '[attachments]\n- file.txt\n[/attachments]', meta }),
                message({ id: 'prompt', kind: 'user-text', text: 'Read this\n\n[attachments]\n- file.txt\n[/attachments]', meta }),
            ]);
            const hook = await renderHook(() => useTranscriptSelectionEligibleMessageIds('s1', { enabled: true }));
            expect(hook.getCurrent()).toEqual(['prompt']);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('excludes hidden thinking messages from selectable ids', async () => {
        const previousState = storage.getState();
        try {
            storage.setState((state) => ({
                ...state,
                settings: {
                    ...settingsDefaults,
                    ...state.settings,
                    sessionThinkingDisplayMode: 'hidden',
                },
            }));
            writeSessionMessages([
                message({ id: 'thinking', kind: 'agent-text', text: '*Thinking...*\n\n*private reasoning*', isThinking: true }),
                message({ id: 'answer', kind: 'agent-text', text: 'done' }),
            ]);

            const hook = await renderHook(
                () => useTranscriptSelectionEligibleMessageIds('s1', { enabled: true, metadata: null }),
                { flushOptions: { cycles: 1, turns: 4 } },
            );

            expect(hook.getCurrent()).toEqual(['answer']);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('keeps a rendered unsupported-content placeholder selectable when thinking is hidden and diagnostics are enabled', async () => {
        const previousState = storage.getState();
        try {
            storage.setState((state) => ({
                ...state,
                settings: { ...settingsDefaults, ...state.settings, sessionThinkingDisplayMode: 'hidden' },
            }));
            writeSessionMessages([
                message({
                    id: 'unsupported',
                    kind: 'agent-text',
                    text: '[Unsupported agent output: future-type]',
                    meta: { happierUnsupportedContentV1: 'unsupported-agent-output' } as never,
                }),
                message({ id: 'answer', kind: 'agent-text', text: 'done' }),
            ]);

            const hook = await renderHook(
                () => useTranscriptSelectionEligibleMessageIds('s1', { enabled: true, metadata: null }),
                { flushOptions: { cycles: 1, turns: 4 } },
            );

            expect(hook.getCurrent()).toEqual(['unsupported', 'answer']);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('excludes assistant stream segments with unknown state until they become terminal', async () => {
        const previousState = storage.getState();
        try {
            writeSessionMessages([
                message({ id: 'null-state', kind: 'agent-text', text: 'partial null', meta: streamingMeta(null) }),
                message({ id: 'unknown-state', kind: 'agent-text', text: 'partial unknown', meta: streamingMeta('unknown') }),
                message({ id: 'complete', kind: 'agent-text', text: 'done', meta: streamingMeta('complete') }),
            ]);

            const hook = await renderHook(
                () => useTranscriptSelectionEligibleMessageIds('s1', { enabled: true, metadata: null }),
                { flushOptions: { cycles: 1, turns: 4 } },
            );

            expect(hook.getCurrent()).toEqual(['complete']);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('keeps the eligible id reference stable across active streaming text updates', async () => {
        const previousState = storage.getState();
        try {
            writeSessionMessages([
                message({ id: 'user', kind: 'user-text', text: 'hello' }),
                message({ id: 'streaming', kind: 'agent-text', text: 'partial', meta: streamingMeta('streaming') }),
            ]);

            const hook = await renderHook(
                () => useTranscriptSelectionEligibleMessageIds('s1', { enabled: true, metadata: null }),
                { flushOptions: { cycles: 1, turns: 4 } },
            );
            const before = hook.getCurrent();

            await act(async () => {
                writeSessionMessages([
                    message({ id: 'user', kind: 'user-text', text: 'hello' }),
                    message({ id: 'streaming', kind: 'agent-text', text: 'partial with more tokens', meta: streamingMeta('streaming') }),
                ]);
            });

            expect(hook.getCurrent()).toBe(before);
            expect(hook.getCurrent()).toEqual(['user']);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('falls back to messagesById ordering when transcript ids have not hydrated yet', async () => {
        const previousState = storage.getState();
        try {
            writeSessionMessages([
                message({ id: 'later', kind: 'agent-text', seq: 2, createdAt: 2, text: 'later' }),
                message({ id: 'earlier', kind: 'user-text', seq: 1, createdAt: 1, text: 'earlier' }),
            ], { ids: [] });

            const hook = await renderHook(
                () => useTranscriptSelectionEligibleMessageIds('s1', { enabled: true, metadata: null }),
                { flushOptions: { cycles: 1, turns: 4 } },
            );

            expect(hook.getCurrent()).toEqual(['earlier', 'later']);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('uses transcript block order in the messagesById fallback when transcript ids have not hydrated yet', async () => {
        const previousState = storage.getState();
        try {
            writeSessionMessages([
                message({
                    id: 'z-first',
                    kind: 'agent-text',
                    seq: 10,
                    transcriptBlockIndex: 0,
                    createdAt: 2_000,
                    text: 'First block',
                }),
                message({
                    id: 'a-second',
                    kind: 'agent-text',
                    seq: 10,
                    transcriptBlockIndex: 1,
                    createdAt: 2_000,
                    text: 'Second block',
                }),
            ], { ids: [] });

            const hook = await renderHook(
                () => useTranscriptSelectionEligibleMessageIds('s1', { enabled: true, metadata: null }),
                { flushOptions: { cycles: 1, turns: 4 } },
            );

            expect(hook.getCurrent()).toEqual(['z-first', 'a-second']);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('preserves cached eligible ids while transcript messages are transiently unloaded', async () => {
        const previousState = storage.getState();
        try {
            writeSessionMessages([
                message({ id: 'm1', kind: 'user-text', text: 'hello' }),
            ]);

            const hook = await renderHook(
                () => useTranscriptSelectionEligibleMessageIds('s1', { enabled: true, metadata: null }),
                { flushOptions: { cycles: 1, turns: 4 } },
            );
            const loadedIds = hook.getCurrent();
            expect(loadedIds).toEqual(['m1']);

            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    sessionMessages: {
                        ...state.sessionMessages,
                        s1: {
                            isLoaded: false,
                            messageIdsOldestFirst: [],
                            messagesById: {},
                            messagesMap: {},
                            messagesVersion: Date.now(),
                        } as never,
                    },
                }));
            });

            expect(hook.getCurrent()).toBe(loadedIds);
            expect(hook.getCurrent()).toEqual(['m1']);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('updates when a reused active streaming assistant message object becomes complete', async () => {
        const previousState = storage.getState();
        try {
            const reusedMessage = message({
                id: 'streaming',
                kind: 'agent-text',
                text: 'partial',
                meta: streamingMeta('streaming'),
            });
            writeSessionMessages([reusedMessage]);

            const hook = await renderHook(
                () => useTranscriptSelectionEligibleMessageIds('s1', { enabled: true, metadata: null }),
                { flushOptions: { cycles: 1, turns: 4 } },
            );
            expect(hook.getCurrent()).toEqual([]);

            await act(async () => {
                (reusedMessage as { text?: string }).text = 'complete answer';
                reusedMessage.meta = streamingMeta('complete') as Message['meta'];
                writeSessionMessages([reusedMessage]);
            });

            expect(hook.getCurrent()).toEqual(['streaming']);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    it('updates when an active streaming assistant message becomes complete', async () => {
        const previousState = storage.getState();
        try {
            writeSessionMessages([
                message({ id: 'streaming', kind: 'agent-text', text: 'partial', meta: streamingMeta('streaming') }),
            ]);

            const hook = await renderHook(
                () => useTranscriptSelectionEligibleMessageIds('s1', { enabled: true, metadata: null }),
                { flushOptions: { cycles: 1, turns: 4 } },
            );
            expect(hook.getCurrent()).toEqual([]);

            await act(async () => {
                writeSessionMessages([
                    message({ id: 'streaming', kind: 'agent-text', text: 'complete answer', meta: streamingMeta('complete') }),
                ]);
            });

            expect(hook.getCurrent()).toEqual(['streaming']);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });

    // On a big Account, every other Session's message traffic must not re-scan this transcript.
    it('does not rescan the transcript when another session receives messages', async () => {
        const previousState = storage.getState();
        try {
            let kindReads = 0;
            const counted = (entry: Message): Message => {
                const { kind, ...rest } = entry as Message & { kind: Message['kind'] };
                return Object.defineProperty({ ...rest }, 'kind', {
                    enumerable: true,
                    get: () => { kindReads += 1; return kind; },
                }) as Message;
            };
            writeSessionMessages(Array.from({ length: 50 }, (_, index) =>
                counted(message({ id: `m${index}`, kind: index % 2 === 0 ? 'user-text' : 'agent-text', text: `t${index}` }))));
            const hook = await renderHook(
                () => useTranscriptSelectionEligibleMessageIds('s1', { enabled: true, metadata: null }),
                { flushOptions: { cycles: 1, turns: 4 } },
            );
            expect(hook.getCurrent()).toHaveLength(50);

            kindReads = 0;
            await act(async () => {
                for (let index = 0; index < 5; index += 1) {
                    storage.setState((state) => ({
                        ...state,
                        sessionMessages: {
                            ...state.sessionMessages,
                            s2: { isLoaded: true, messageIdsOldestFirst: [`o${index}`], messagesById: {},
                                messagesMap: {}, messagesVersion: index } as never,
                        },
                    }));
                }
            });
            expect(kindReads).toBe(0);
            expect(hook.getCurrent()).toHaveLength(50);
            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });
});
