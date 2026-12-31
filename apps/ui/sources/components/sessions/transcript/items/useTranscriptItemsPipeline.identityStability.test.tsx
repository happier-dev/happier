/**
 * Identity-stability contract for the M8 transcript items pipeline.
 *
 * ChatList passes fresh deps object literals during normal renders. The pipeline
 * must keep stable callbacks and stable derived arrays when individual fields are
 * unchanged.
 */
import { describe, expect, it, vi } from 'vitest';
import * as React from 'react';
import { act } from 'react-test-renderer';
import type { Message } from '@happier-dev/session-core/messages';
import { SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';

import { createToolCallMessageFixture, makeToolCall, renderHook, renderScreen } from '@/dev/testkit';
import { createCapturingLegendListMock } from '@/dev/testkit/mocks/legendList';
import { buildChatListItems, buildChatListItemsCached } from '@/components/sessions/chatListItems';
import { buildTranscriptTurnsCached } from '../turnGrouping/buildTranscriptTurns';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { TranscriptEventRow } = await import('../events/TranscriptEventRow');
const { useTranscriptItemsPipeline, useTranscriptToolAutoExpandEffect } = await import('./useTranscriptItemsPipeline');
const { AppSessionTranscriptSourceProvider } = await import('../source/appSessionTranscriptSource');

function Source(props: React.PropsWithChildren) {
    return <AppSessionTranscriptSourceProvider sessionId="s1" serverId={null}>{props.children}</AppSessionTranscriptSourceProvider>;
}

type ItemsPipelineDeps = Parameters<typeof useTranscriptItemsPipeline>[0];

const NO_TRANSCRIPT_MARKERS = Object.freeze({ newDividerAfterSeq: null, viewerScope: null, turnEnds: Object.freeze([]) });

function createRef<T>(current: T): { current: T } {
    return { current };
}

const inactiveWindowState: NonNullable<ItemsPipelineDeps['targetWindowState']> = {
    activatedAtMs: null,
    hasMoreNewer: null,
    hasMoreOlder: null,
    isWindowMode: false,
    newerCursor: null,
    olderCursor: null,
    targetSeq: null,
    windowId: null,
    windowMaxSeq: null,
    windowMinSeq: null,
};

function createStableMembers() {
    const items = [
        { id: 'm1', kind: 'message' as const, messageId: 'm1', seq: 1, createdAt: 1 },
        { id: 'm2', kind: 'message' as const, messageId: 'm2', seq: 2, createdAt: 2 },
    ];
    return {
        activeTargetWindowTargetRef: createRef(null),
        canonicalWindowedItemsRef: createRef(items),
        expandedToolCallsAnchorMessageIds: new Set<string>(),
        getMessageById: vi.fn((messageId: string) => ({
            id: messageId,
            kind: 'user-text' as const,
            seq: messageId === 'm2' ? 2 : 1,
            localId: null,
            createdAt: 1,
            text: 'Prompt',
        })),
        getMessageRevisionById: vi.fn(() => 1),
        items,
        itemsRef: createRef(items),
        listDataRef: createRef(items),
        messagesById: {},
        preDecompositionItemsRef: createRef(items),
        renderWindowIndexMapRef: createRef(null),
        resolveThinkingExpanded: vi.fn(() => false),
        resolveSuggestedRepliesAnswered: () => false,
        targetWindowActiveRef: createRef(false),
    };
}

function buildDeps(members: ReturnType<typeof createStableMembers>): ItemsPipelineDeps {
    return {
        ...members,
        activeThinkingMessageId: null,
        committedMessagesCount: 2,
        forkMessageMetadataById: null,
        groupingMode: 'linear',
        isLoaded: true,
        latestCommittedActivityKey: 'm2',
        listOrientation: 'standard',
        rowFontScaleKey: 'default',
        rowWidthBucket: 'w',
        sessionActive: true,
        sessionId: 's1',
        sessionThinking: false,
        sessionWorking: false,
        targetWindowState: inactiveWindowState,
        toolRowsAreRuns: true,
        transcriptToolCallsCollapsedPreviewCountSetting: 3,
        transcriptMarkers: NO_TRANSCRIPT_MARKERS,
    } satisfies ItemsPipelineDeps;
}

describe('useTranscriptItemsPipeline identity stability', () => {
    it('groups the tail by presentation while preserving separately addressed history rows', async () => {
        const first = { kind: 'agent-text', isThinking: true, id: 'm1', seq: 1, createdAt: 1, localId: null, text: 'first thought' } as const;
        const second = { ...first, id: 'm2', seq: 2, createdAt: 2, text: 'second thought' };
        const reply: Message = { kind: 'agent-text', id: 'm3', localId: null, createdAt: 3, seq: 3, text: 'answer' };
        const messagesById: Record<string, Message> = { m1: first, m2: second, m3: reply };
        const members = createStableMembers();
        const getMessageById = (id: string) => messagesById[id] ?? null;
        const deps = { ...buildDeps(members), messagesById, getMessageById, groupThinking: true };
        const hook = await renderHook(useTranscriptItemsPipeline, { initialProps: deps, wrapper: ({ children }) => (
            <AppSessionTranscriptSourceProvider sessionId="s1" serverId={null} readOnly>{children}</AppSessionTranscriptSourceProvider>
        ) });
        const before = hook.getCurrent().decomposedItems;
        expect(before).toHaveLength(1);
        expect(before[0]).toMatchObject({ messageId: 'm1', thinkingGroupMessageIds: ['m1', 'm2'] });

        const next = { ...deps, items: [...deps.items, { kind: 'message' as const, id: 'm3', messageId: 'm3', createdAt: 3, seq: 3 }] };
        await hook.rerender(next);
        expect(hook.getCurrent().decomposedItems[0]).toBe(before[0]);

        await hook.rerender({ ...next, targetWindowState: { ...inactiveWindowState, isWindowMode: true,
            windowId: 'history', targetSeq: 2, windowMinSeq: 2, windowMaxSeq: 3 } });
        expect(hook.getCurrent().decomposedItems).toEqual(expect.arrayContaining([expect.objectContaining({ messageId: 'm2' })]));
        await hook.unmount();
    });

    it.each(['linear', 'turns'] as const)('puts consecutive answers to people outside into one row, and starts a new one after other words (%s)', async (mode) => {
        const answer = (id: string, seq: number): Message => createToolCallMessageFixture({ id, createdAt: seq, seq, tool: makeToolCall({
            name: 'mcp__happier__action_execute', state: 'completed', input: { actionId: SEND_CHANNEL_ANSWER_ACTION_REF, input: { text: id } }, result: null }) });
        const messages: Message[] = [
            { kind: 'user-text', id: 'asks', localId: null, createdAt: 1, seq: 1, text: 'Answer them' },
            answer('lena', 2), answer('paul', 3),
            { kind: 'agent-text', id: 'says', localId: null, createdAt: 4, seq: 4, text: 'One more' },
            answer('mira', 5),
        ];
        const messagesById = Object.fromEntries(messages.map((message) => [message.id, message]));
        const ids = messages.map((message) => message.id);
        const items = mode === 'linear'
            ? buildChatListItems({ messageIdsOldestFirst: ids, messagesById, pendingMessages: [], groupConsecutiveToolCalls: true })
            : buildTranscriptTurnsCached({ cache: null, messageIdsOldestFirst: ids, messagesById, groupToolCalls: true, toolCallsGroupStrategy: 'consecutive_tools' })
                .turns.map((turn) => ({ kind: 'turn' as const, id: turn.id, turn }));
        const hook = await renderHook(useTranscriptItemsPipeline, { wrapper: Source, initialProps: {
            ...buildDeps(createStableMembers()), items, messagesById, groupingMode: mode, getMessageById: (id: string) => messagesById[id] ?? null } });
        expect(hook.getCurrent().decomposedItems.map((item) => 'messageId' in item ? item.thinkingGroupMessageIds ?? [item.messageId] : []))
            .toEqual([['asks'], ['lena', 'paul'], ['says'], ['mira']]);
        await hook.unmount();
    });

    it.each(['full', 'cached-rebuild', 'cached-append', 'turns'] as const)(
        'idleCompaction.F2 keeps one mounted lifecycle row and quiet neighbors through %s projection',
        async (path) => {
            for (const terminalPhase of ['completed', 'failed', 'cancelled'] as const) {
                const lifecycleId = `idle-${terminalPhase}`;
                const beforeMessage: Message = { kind: 'user-text', id: 'before', localId: null, createdAt: 1, seq: 1, text: 'Before' };
                const afterMessage: Message = { kind: 'user-text', id: 'after', localId: null, createdAt: 3, seq: 3, text: 'After' };
                const started: Message = { kind: 'agent-event', id: 'started', localId: null, createdAt: 2, seq: 2,
                    event: { type: 'context-compaction', lifecycleId, trigger: 'idle', phase: 'started' } };
                const terminal: Message = { kind: 'agent-event', id: terminalPhase, localId: null, createdAt: 4, seq: 4,
                    event: { type: 'context-compaction', lifecycleId, trigger: 'idle', phase: terminalPhase } };
                const messagesById = Object.fromEntries([beforeMessage, started, afterMessage, terminal].map((message) => [message.id, message]));
                const initialIds = ['before', 'started', 'after'];
                const finalIds = [...initialIds, terminalPhase];
                const initial = buildChatListItemsCached({ cache: null, messageIdsOldestFirst: initialIds, messagesById, pendingMessages: [] });
                const project = (ids: string[], next: boolean) => {
                    if (path === 'turns') {
                        return buildTranscriptTurnsCached({ cache: null, messageIdsOldestFirst: ids, messagesById,
                            groupToolCalls: true, toolCallsGroupStrategy: 'consecutive_tools' }).turns.map((turn) => ({ kind: 'turn' as const, id: turn.id, turn }));
                    }
                    if (path === 'full') return buildChatListItems({ messageIdsOldestFirst: ids, messagesById, pendingMessages: [] });
                    return buildChatListItemsCached({ cache: next && path === 'cached-append' ? initial.cache : null,
                        messageIdsOldestFirst: ids, messagesById, pendingMessages: [] }).items;
                };
                const members = createStableMembers();
                const counts = new Map<string, { mounts: number; commits: number; unmounts: number }>();
                const Row = React.memo(function Row({ message }: { message: Message }) {
                    const identity = message.kind === 'agent-event' ? lifecycleId : message.id;
                    const count = counts.get(identity) ?? { mounts: 0, commits: 0, unmounts: 0 };
                    counts.set(identity, count);
                    React.useLayoutEffect(() => { count.commits += 1; });
                    React.useEffect(() => { count.mounts += 1; return () => { count.unmounts += 1; }; }, [count]);
                    return message.kind === 'agent-event' ? <TranscriptEventRow event={message.event} /> : null;
                });
                const { module: { LegendList } } = createCapturingLegendListMock({ memoizeItems: true });
                let advance = () => {};
                let visibleIds: string[] = [];
                function List() {
                    const [next, setNext] = React.useState(false);
                    advance = () => setNext(true);
                    const items = React.useMemo(() => project(next ? finalIds : initialIds, next), [next]);
                    const pipeline = useTranscriptItemsPipeline({ ...buildDeps(members), items, messagesById,
                        groupingMode: path === 'turns' ? 'turns' : 'linear', committedMessagesCount: next ? 4 : 3,
                        getMessageById: (id) => messagesById[id] ?? null });
                    const renderItem = React.useCallback(({ item }: { item: (typeof pipeline.listData)[number] }) => item.kind === 'message'
                        ? <Row message={messagesById[item.messageId]!} /> : null, []);
                    visibleIds = pipeline.listData.map(pipeline.keyExtractor);
                    return <LegendList data={pipeline.listData} keyExtractor={pipeline.keyExtractor}
                        renderItem={renderItem} />;
                }
                const screen = await renderScreen(<Source><List /></Source>);
                const originalIds = [...visibleIds];
                expect(new Set(originalIds).size).toBe(3);
                expect(originalIds).toContain('msg:before');
                expect(originalIds).toContain('msg:after');
                const mountedRow = screen.findByType(TranscriptEventRow);
                const beforeCounts = { ...counts.get('before')! };
                const afterCounts = { ...counts.get('after')! };
                await act(async () => { advance(); });
                expect(visibleIds).toHaveLength(3);
                expect(new Set(visibleIds)).toEqual(new Set(originalIds));
                expect(screen.findByType(TranscriptEventRow)).toBe(mountedRow);
                expect(screen.findByType(TranscriptEventRow).props.event.phase).toBe(terminalPhase);
                expect(counts.get(lifecycleId)).toEqual({ mounts: 1, commits: 2, unmounts: 0 });
                expect(counts.get('before')).toEqual(beforeCounts);
                expect(counts.get('after')).toEqual(afterCounts);
                await screen.unmount();
            }
        },
    );
    it.each(['linear', 'turns'])('hides previews in %s without dropping tools and reveals all rows locally', async (groupingMode) => {
        const messages = ['tool-1', 'tool-2'].map((id) => createToolCallMessageFixture({ id }));
        const deps = { ...buildDeps(createStableMembers()), groupingMode, showToolCalls: false,
            items: [{ kind: 'tool-calls-group' as const, id: 'tools', toolMessageIds: messages.map((m) => m.id), createdAt: 1 }],
            getMessageById: (id: string) => messages.find((m) => m.id === id) ?? null };
        const hook = await renderHook((value: typeof deps) => useTranscriptItemsPipeline(value), { initialProps: deps, wrapper: Source });
        expect(hook.getCurrent().decomposedItems.map((item) => item.kind)).toEqual(['tool-group-header', 'tool-group-footer']);
        expect(hook.getCurrent().decomposedItems[1]).toMatchObject({ hasVisibleTools: false });
        expect(hook.getCurrent().decomposedItems[0]).toMatchObject({
            toolMessageIds: ['tool-1', 'tool-2'], hiddenCount: 2,
        });
        await hook.rerender({ ...deps, expandedToolCallsAnchorMessageIds: new Set(['tool-2']) });
        expect(hook.getCurrent().decomposedItems.map((item) => item.kind)).toEqual([
            'tool-group-header', 'tool-group-tool', 'tool-group-tool', 'tool-group-footer',
        ]);
        await hook.unmount();
    });

    it('keeps transcript markers and their rows stable while nothing changes, and patches only the turn that settled', async () => {
        const text = (id: string, seq: number, kind: 'user-text' | 'agent-text'): Message => ({ kind, id, localId: null, createdAt: seq, seq, text: id } as Message);
        const messages = [text('m1', 1, 'user-text'), text('m2', 2, 'agent-text'), text('m3', 3, 'user-text'), text('m4', 4, 'agent-text'),
            text('m5', 5, 'user-text'), text('m6', 6, 'agent-text')];
        const byId = Object.fromEntries(messages.map((message) => [message.id, message]));
        const rowsFor = (count: number) => messages.slice(0, count).map((message) => ({ kind: 'message' as const, id: `msg:${message.id}`,
            messageId: message.id, seq: message.seq ?? null, createdAt: message.createdAt }));
        const turnEnd = (turnId: string, startSeq: number, endSeq: number) => ({ turnId, startSeq, endSeq, promptSeqs: [startSeq], nextTurnStartSeq: endSeq + 1,
            outcome: 'worked' as const, durationMs: 72_000, startedAtMs: 0, endedAtMs: 72_000 });
        const base = { ...buildDeps(createStableMembers()), getMessageById: (id: string) => byId[id] ?? null };
        const depsWith = (count: number, turnEnds: ReturnType<typeof turnEnd>[]) => ({ ...base, items: rowsFor(count),
            transcriptMarkers: { newDividerAfterSeq: 2, viewerScope: null, turnEnds } });
        const initialItems = rowsFor(4);
        const initial = { ...depsWith(4, [turnEnd('a', 1, 2), turnEnd('b', 3, 4)]), items: initialItems };
        const hook = await renderHook((value: typeof initial) => useTranscriptItemsPipeline(value), { initialProps: initial, wrapper: Source });
        const first = hook.getCurrent().decomposedItems;
        expect(first.map((item) => item.id)).toEqual(['msg:m1', 'msg:m2', 'transcript-marker:turn-end:a', 'transcript-marker:new',
            'msg:m3', 'msg:m4', 'transcript-marker:turn-end:b']);

        // Unrelated renders, and a turns refresh that carries equal facts in new objects: nothing is re-published.
        for (let pass = 0; pass < 5; pass += 1) {
            await hook.rerender({ ...initial, transcriptMarkers: { ...initial.transcriptMarkers, turnEnds: [turnEnd('a', 1, 2), turnEnd('b', 3, 4)] } });
            expect(hook.getCurrent().decomposedItems).toBe(first);
        }

        // A third turn settles: its line is the only new marker; every earlier row and marker keeps its identity.
        await hook.rerender({ ...depsWith(6, [turnEnd('a', 1, 2), turnEnd('b', 3, 4), turnEnd('c', 5, 6)]) });
        const next = hook.getCurrent().decomposedItems;
        const previousById = new Map(first.map((item) => [item.id, item]));
        const replaced = next.filter((item) => previousById.get(item.id) !== item).map((item) => item.id);
        expect(replaced).toEqual(['msg:m5', 'msg:m6', 'transcript-marker:turn-end:c']);
        await hook.unmount();
    });

    it('keeps historical hidden-tool turns cached across a streamed arrival while an approval update reaches its turn', async () => {
        const messages = Array.from({ length: 4 }, (_, index) => {
            const sequence = index * 3;
            return [
                { kind: 'user-text' as const, id: `user-${index}`, localId: null, createdAt: sequence + 1, seq: sequence + 1, text: 'Prompt' },
                createToolCallMessageFixture({ id: `tool-${index}`, createdAt: sequence + 2, seq: sequence + 2 }),
                { kind: 'agent-text' as const, id: `agent-${index}`, localId: null, createdAt: sequence + 3, seq: sequence + 3, text: 'Reply' },
            ] satisfies readonly Message[];
        }).flat();
        const messageIds = messages.map((message) => message.id);
        let messagesById: Record<string, Message> = Object.fromEntries(messages.map((message) => [message.id, message]));
        let turnCache = buildTranscriptTurnsCached({ cache: null, messageIdsOldestFirst: messageIds, messagesById,
            groupToolCalls: true, toolCallsGroupStrategy: 'consecutive_tools' });
        const itemsFor = (cache: typeof turnCache) => cache.turns.map((turn) => ({ kind: 'turn' as const, id: turn.id, turn }));
        let resolvedMessages = messagesById;
        const readMessage = vi.fn((messageId: string) => resolvedMessages[messageId] ?? null);
        const hasOpenApprovalForFirstTool = (message: Message) => message.id === 'tool-0';
        const initial = {
            ...buildDeps(createStableMembers()),
            getMessageById: readMessage,
            groupingMode: 'turns',
            hasPendingToolApproval: hasOpenApprovalForFirstTool,
            items: itemsFor(turnCache),
            messagesById,
            showToolCalls: false,
            toolCalls: 'hidden' as const,
        };
        const hook = await renderHook((value: typeof initial) => useTranscriptItemsPipeline(value), { initialProps: initial, wrapper: Source });
        expect(hook.getCurrent().decomposedItems).toContainEqual(expect.objectContaining({ id: 'msg:tool-0', kind: 'message' }));

        const streamed: Message = { kind: 'agent-text', id: 'streamed', localId: null, createdAt: 13, seq: 13, text: 'Streaming reply' };
        messagesById = { ...messagesById, [streamed.id]: streamed };
        resolvedMessages = messagesById;
        turnCache = buildTranscriptTurnsCached({ cache: turnCache, messageIdsOldestFirst: [...messageIds, streamed.id], messagesById,
            groupToolCalls: true, toolCallsGroupStrategy: 'consecutive_tools' });
        readMessage.mockClear();
        await hook.rerender({
            ...initial,
            items: itemsFor(turnCache),
            messagesById,
        });
        const historicalAgentRowReads = readMessage.mock.calls
            .map(([messageId]) => messageId)
            .filter((messageId) => typeof messageId === 'string' && /^agent-[0-2]$/.test(messageId));
        // Every historical turn is inspected once before the cache decision; a cache miss would read its
        // agent row a second time. The tail turn is legitimately rebuilt for the streamed append.
        const mandatoryHistoricalAgentReads = 3;
        expect(historicalAgentRowReads).toHaveLength(mandatoryHistoricalAgentReads);
        expect(historicalAgentRowReads.length - mandatoryHistoricalAgentReads).toBe(0);

        const approvedToolId = 'tool-2';
        await hook.rerender({
            ...initial,
            items: itemsFor(turnCache),
            messagesById,
            hasPendingToolApproval: (message) => message.id === approvedToolId,
        });
        expect(hook.getCurrent().decomposedItems).toContainEqual(expect.objectContaining({ id: `msg:${approvedToolId}`, kind: 'message' }));
        await hook.unmount();
    });

    it('does not auto-expand hidden tools in a short transcript', async () => {
        const expansions: unknown[] = [];
        const hook = await renderHook(() => useTranscriptToolAutoExpandEffect({
            showToolCalls: false,
            applyToolCallsGroupExpanded: (request) => { expansions.push(request); },
            expandedToolCallsAnchorMessageIds: new Set(), hasAutoExpandedToolCallsGroups: () => false,
            isScrollable: () => false, jumpToSeq: null, markAutoExpandedToolCallsGroups: () => {},
            maxTurnEntriesPerListItem: 3, sessionId: 's1', transcriptToolCallsCollapsedPreviewCountSetting: 0,
            preDecompositionItemsRef: { current: [{ kind: 'tool-calls-group', id: 'tools', toolMessageIds: ['tool-1', 'tool-2'], createdAt: 1 }] },
        }));
        expect(expansions).toEqual([]);
        await hook.unmount();
    });
    it('keeps derived arrays and item callbacks stable across fresh deps object identities', async () => {
        const members = createStableMembers();
        const hook = await renderHook(
            (deps: ItemsPipelineDeps) => useTranscriptItemsPipeline(deps),
            { initialProps: buildDeps(members), wrapper: Source },
        );

        const first = hook.getCurrent();

        await hook.rerender(buildDeps(members));
        await hook.rerender(buildDeps(members));

        const second = hook.getCurrent();
        expect(second.decomposedItems).toBe(first.decomposedItems);
        expect(second.listData).toBe(first.listData);
        expect(second.keyExtractor).toBe(first.keyExtractor);
        expect(second.getItemType).toBe(first.getItemType);
        expect(second.resolveNearestSurvivingViewportAnchorIndex).toBe(first.resolveNearestSurvivingViewportAnchorIndex);
        expect(second.isViewportAnchorSeqLoaded).toBe(first.isViewportAnchorSeqLoaded);

        await hook.unmount();
    });
});
