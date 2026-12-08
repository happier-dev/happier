import * as React from 'react';
import renderer, { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';

import { createAgentTransitionDividerMessageFixture, createMixedAgentTranscriptFixture } from "../../../../../../../packages/session-core/src/testkit/sessionAgentTransitionFixtures.js";
import { patchMessageRecord } from "../../../../../../../packages/session-core/src/transcript/messageRecord.js";
import type { Message } from "@happier-dev/session-core/messages";

import {
    SessionTranscriptAgentAttributionProvider,
    useHistoricalTranscriptAgentId,
    useSessionTranscriptAgentAttributionIndexForMessages,
} from './SessionTranscriptAgentAttributionContext';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function messagesById(messages: readonly Message[]): Readonly<Record<string, Message>> {
    return Object.fromEntries(messages.map((message) => [message.id, message]));
}

describe('SessionTranscriptAgentAttributionContext locality', () => {
    it('uses one point read per row on structural arrival without enumerating the message HAMT', async () => {
        const fixture = createMixedAgentTranscriptFixture();
        const lastMessage = fixture.messages.find((message) => message.id === 'msg-41')!;
        const longWindow = [...fixture.messages, ...Array.from({ length: 3_000 - fixture.messages.length }, (_, offset) => ({
            ...lastMessage,
            id: `history-${offset}`,
            seq: 42 + offset,
        }))];
        const original = patchMessageRecord({}, longWindow);
        const appended = { ...lastMessage, id: 'arrival', seq: 4_000 };
        const next = patchMessageRecord(original, [appended]);
        const reads = { enumerations: 0, descriptors: 0, points: 0 };

        function observe(messages: Record<string, Message>) {
            return new Proxy(messages, {
                ownKeys(target) {
                    reads.enumerations += 1;
                    return Reflect.ownKeys(target);
                },
                getOwnPropertyDescriptor(target, key) {
                    reads.descriptors += 1;
                    return Reflect.getOwnPropertyDescriptor(target, key);
                },
                get(target, key, receiver) {
                    reads.points += 1;
                    return Reflect.get(target, key, receiver);
                },
            });
        }
        function Harness(props: Readonly<{ messagesById: Record<string, Message>; ids: readonly string[] }>) {
            const index = useSessionTranscriptAgentAttributionIndexForMessages(props.messagesById, props.ids);
            return <SessionTranscriptAgentAttributionProvider value={index}><HistoricalConsumer /></SessionTranscriptAgentAttributionProvider>;
        }
        let attributedAgent: string | null = null;
        function HistoricalConsumer() {
            attributedAgent = useHistoricalTranscriptAgentId(30);
            return null;
        }

        const ids = longWindow.map((message) => message.id);
        let tree!: renderer.ReactTestRenderer;
        await act(async () => {
            tree = renderer.create(<Harness messagesById={observe(original)} ids={ids} />);
        });
        await act(async () => {
            tree.update(<Harness messagesById={observe(next)} ids={[...ids, appended.id]} />);
        });
        expect(attributedAgent).toBe('codex');
        expect(reads).toEqual({ enumerations: 0, descriptors: 0, points: 6_001 });
        await act(async () => tree.unmount());
    });

    it('does not republish historical attribution for streamed non-divider updates, but does for changed divider boundaries', async () => {
        const fixture = createMixedAgentTranscriptFixture();
        const initialMessagesById = messagesById(fixture.messages);
        const observedHistoricalAgentIds: Array<string | null> = [];
        let historicalConsumerRenderCount = 0;

        const HistoricalConsumer = React.memo(() => {
            historicalConsumerRenderCount += 1;
            observedHistoricalAgentIds.push(useHistoricalTranscriptAgentId(30));
            return null;
        });

        function Harness(props: Readonly<{ messagesById: Readonly<Record<string, Message>> }>) {
            const index = useSessionTranscriptAgentAttributionIndexForMessages(props.messagesById, Object.keys(props.messagesById));
            return (
                <SessionTranscriptAgentAttributionProvider value={index}>
                    <HistoricalConsumer />
                </SessionTranscriptAgentAttributionProvider>
            );
        }

        let tree!: renderer.ReactTestRenderer;
        await act(async () => {
            tree = renderer.create(<Harness messagesById={initialMessagesById} />);
        });
        expect(historicalConsumerRenderCount).toBe(1);
        expect(observedHistoricalAgentIds).toEqual(['codex']);

        const streamedMessagesById = {
            ...initialMessagesById,
            'msg-30': { ...initialMessagesById['msg-30']!, text: 'streamed follow-up' },
        } as Readonly<Record<string, Message>>;
        await act(async () => {
            tree.update(<Harness messagesById={streamedMessagesById} />);
        });
        expect(historicalConsumerRenderCount).toBe(1);

        const changedDivider = createAgentTransitionDividerMessageFixture({
            fromAgentId: 'claude',
            toAgentId: 'gemini',
            id: 'msg-15',
            seq: 15,
            createdAt: 1_500,
        });
        const changedBoundaryMessagesById = {
            ...streamedMessagesById,
            [changedDivider.id]: changedDivider,
        } as Readonly<Record<string, Message>>;
        await act(async () => {
            tree.update(<Harness messagesById={changedBoundaryMessagesById} />);
        });
        expect(historicalConsumerRenderCount).toBe(2);
        expect(observedHistoricalAgentIds).toEqual(['codex', 'gemini']);

        const { 'msg-15': _removedDivider, ...withoutDividerMessagesById } = changedBoundaryMessagesById;
        await act(async () => {
            tree.update(<Harness messagesById={withoutDividerMessagesById} />);
        });
        expect(historicalConsumerRenderCount).toBe(3);
        expect(observedHistoricalAgentIds).toEqual(['codex', 'gemini', null]);

        await act(async () => {
            tree.update(<Harness messagesById={changedBoundaryMessagesById} />);
        });
        expect(historicalConsumerRenderCount).toBe(4);
        expect(observedHistoricalAgentIds).toEqual(['codex', 'gemini', null, 'gemini']);

        await act(async () => {
            tree.unmount();
        });
    });
});
