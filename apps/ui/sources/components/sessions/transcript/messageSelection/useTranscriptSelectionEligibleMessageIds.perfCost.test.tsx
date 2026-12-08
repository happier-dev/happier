import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import type { Message } from '@happier-dev/session-core/messages';

import * as selectableTextModule from './resolveSelectableMessageText';
import { useTranscriptSelectionEligibleMessageIds } from './useTranscriptSelectionEligibleMessageIds';

function makeMessage(overrides: Partial<Message> & Pick<Message, 'id' | 'kind'>): Message {
    return {
        createdAt: 1,
        localId: null,
        text: 'hello world',
        ...overrides,
    } as Message;
}

function makeStreamingMeta(state: 'streaming' | 'complete') {
    return {
        happierStreamSegmentV1: {
            v: 1,
            segmentKind: 'assistant',
            segmentState: state,
            segmentLocalId: 'seg-stream',
            updatedAtMs: 1,
        },
    } as unknown as Message['meta'];
}

function writeSessionMessages(messages: readonly Message[]): void {
    storage.setState((state) => ({
        ...state,
        sessionMessages: {
            ...state.sessionMessages,
            's-perf': {
                isLoaded: true,
                messageIdsOldestFirst: messages.map((entry) => entry.id),
                messagesById: Object.fromEntries(messages.map((entry) => [entry.id, entry])),
                messagesMap: Object.fromEntries(messages.map((entry) => [entry.id, entry])),
                messagesVersion: Date.now(),
            } as never,
        },
    }));
}

afterEach(() => {
    vi.restoreAllMocks();
    standardCleanup();
});

describe('useTranscriptSelectionEligibleMessageIds streaming perf cost', () => {
    it('does not rescan unchanged committed messages on streaming deltas and evaluates only newly committed messages', async () => {
        const previousState = storage.getState();
        const spy = vi.spyOn(selectableTextModule, 'resolveSelectableMessageText');

        try {
            const committed: Message[] = Array.from({ length: 40 }, (_, index) =>
                makeMessage({
                    id: `m-${index}`,
                    kind: index % 2 === 0 ? 'user-text' : 'agent-text',
                    text: `Committed message body #${index}`,
                    createdAt: index + 1,
                }),
            );
            const streamingMsg = makeMessage({
                id: 'm-stream',
                kind: 'agent-text',
                text: 'chunk 0',
                createdAt: 100,
                meta: makeStreamingMeta('streaming'),
            });
            writeSessionMessages([...committed, streamingMsg]);

            const hook = await renderHook(
                () => useTranscriptSelectionEligibleMessageIds('s-perf', { enabled: true, metadata: null }),
                { flushOptions: { cycles: 1, turns: 4 } },
            );

            expect(hook.getCurrent()).toHaveLength(40);
            spy.mockClear();

            // Push 10 streaming deltas onto the tail streaming message while keeping the 40 committed references identical
            for (let delta = 1; delta <= 10; delta += 1) {
                const updatedStreaming = makeMessage({
                    id: 'm-stream',
                    kind: 'agent-text',
                    text: `chunk 0 ${'more text '.repeat(delta)}`,
                    createdAt: 100,
                    meta: makeStreamingMeta('streaming'),
                });
                await act(async () => {
                    writeSessionMessages([...committed, updatedStreaming]);
                });
            }

            // Unchanged committed messages must NOT be re-evaluated on every streaming delta!
            expect(spy).toHaveBeenCalledTimes(0);
            expect(hook.getCurrent()).toHaveLength(40);

            // Completing the streaming message evaluates ONLY that 1 newly completed message (not the 40 committed ones!)
            const completedStreaming = makeMessage({
                id: 'm-stream',
                kind: 'agent-text',
                text: 'final streaming answer',
                createdAt: 100,
                meta: makeStreamingMeta('complete'),
            });
            await act(async () => {
                writeSessionMessages([...committed, completedStreaming]);
            });

            expect(spy).toHaveBeenCalledTimes(1);
            expect(hook.getCurrent()).toHaveLength(41);
            expect(hook.getCurrent()).toContain('m-stream');

            await hook.unmount();
        } finally {
            storage.setState(previousState);
        }
    });
});
