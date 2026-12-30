import { describe, expect, it, vi } from 'vitest';
import type { Message, ToolCall } from '@happier-dev/session-core/messages';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { MachineDisplayRenderable } from '@/sync/domains/machines/machineDisplayRenderable';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { NormalizedSessionOrganizationState } from '@/sync/domains/session/organization/types';

import { buildChatListItems, buildChatListItemsCached, type ChatListItem } from './chatListItems';
import {
    buildTranscriptFoldBodyHeaders,
    buildTranscriptRunRowTrailingGaps,
} from './transcript/rowHost/transcriptRowRhythm';
import {
    applySessionListIndexPresentation,
    resolveSessionListSourceIndex,
} from '@/sync/domains/session/listing/sessionListIndexPresentation';
import {
    buildSessionListViewData,
    type SessionListViewItem,
} from '@/sync/domains/session/listing/sessionListViewData';
import {
    areSessionListGroupOrderMapsEqual,
    sortSessionListViewItemsByOrderingMode,
} from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import { buildSessionOrganizationProjection } from '@/sync/domains/session/organization/projection';
import { buildSessionOrganizationServerKey, buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { parseMarkdownBlock, parseMarkdownTableSources } from '@/components/markdown/parseMarkdownBlock';
import { parseMarkdownSpans, splitPlainTextWithAutoLinks } from '@/components/markdown/parseMarkdownSpans';
import { estimateMarkdownTableLayout } from '@/components/markdown/table/estimateMarkdownTableLayout';

function makeToolCallMessage(id: string, createdAt: number, seq: number): Message {
    const tool: ToolCall = {
        name: 'read',
        state: 'completed',
        input: { path: `src/file-${id}.ts` },
        createdAt,
        startedAt: createdAt,
        completedAt: createdAt + 1,
        description: null,
        result: { ok: true },
    };
    return {
        kind: 'tool-call',
        id,
        localId: null,
        createdAt,
        seq,
        tool,
        children: [],
    };
}

describe('W85 Transcript, Markdown & Session List Pass 3 cost contracts', () => {
    it('buildChatListItemsCached does not re-read structure fields of unchanged cached prefix messages on streaming delta', () => {
        const count = 400;
        const messageIds: string[] = [];
        const messagesById: Record<string, Message> = {};
        let unchangedPrefixSeqReads = 0;

        for (let i = 0; i < count; i += 1) {
            const id = `m-${i}`;
            messageIds.push(id);
            if (i < count - 1) {
                const seqVal = i + 1;
                const msg: Message = {
                    kind: i % 2 === 0 ? 'user-text' : 'agent-text',
                    id,
                    localId: null,
                    createdAt: 1000 + i,
                    text: `message ${i}`,
                };
                Object.defineProperty(msg, 'seq', {
                    enumerable: true,
                    get() {
                        unchangedPrefixSeqReads += 1;
                        return seqVal;
                    },
                });
                messagesById[id] = msg;
            } else {
                messagesById[id] = {
                    kind: 'agent-text',
                    id,
                    localId: null,
                    createdAt: 1000 + i,
                    seq: i + 1,
                    text: 'streaming chunk 0',
                };
            }
        }

        const initial = buildChatListItemsCached({
            cache: null,
            messageIdsOldestFirst: messageIds,
            messagesById,
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
        });

        unchangedPrefixSeqReads = 0;
        const nextMessagesById: Record<string, Message> = {
            ...messagesById,
            [`m-${count - 1}`]: {
                kind: 'agent-text',
                id: `m-${count - 1}`,
                localId: null,
                createdAt: 1000 + (count - 1),
                seq: count,
                text: 'streaming chunk 1 with more tokens',
            },
        };

        const updated = buildChatListItemsCached({
            cache: initial.cache,
            messageIdsOldestFirst: messageIds,
            messagesById: nextMessagesById,
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
        });

        expect(updated.items).toBe(initial.items);
        expect(unchangedPrefixSeqReads).toBe(0);
    });

    it('buildChatListItemsCached preserves cached tool-calls-group immutability on incremental append and handles long runs', () => {
        const ids: string[] = [];
        const byId: Record<string, Message> = {};
        for (let i = 0; i < 120; i += 1) {
            const id = `t-${i}`;
            ids.push(id);
            byId[id] = makeToolCallMessage(id, 2000 + i, i + 1);
        }

        const cold = buildChatListItems({
            messageIdsOldestFirst: ids,
            messagesById: byId,
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
        });
        expect(cold).toHaveLength(1);
        expect(cold[0]?.kind === 'tool-calls-group' && cold[0].toolMessageIds).toEqual(ids);

        const firstHalf = buildChatListItemsCached({
            cache: null,
            messageIdsOldestFirst: ids.slice(0, 60),
            messagesById: byId,
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
        });
        const firstGroupIds = firstHalf.items[0]?.kind === 'tool-calls-group' ? [...firstHalf.items[0].toolMessageIds] : [];
        const appended = buildChatListItemsCached({
            cache: firstHalf.cache,
            messageIdsOldestFirst: ids,
            messagesById: byId,
            pendingMessages: [],
            groupConsecutiveToolCalls: true,
        });
        expect(firstHalf.items[0]?.kind === 'tool-calls-group' && firstHalf.items[0].toolMessageIds).toEqual(firstGroupIds);
        expect(appended.items[0]?.kind === 'tool-calls-group' && appended.items[0].toolMessageIds).toEqual(ids);
    });

    it('transcriptRowRhythm keeps empty Map identities stable and reads each message at most once per pass', () => {
        const messagesById: Record<string, Message> = {};
        const items: Array<Extract<ChatListItem, { kind: 'message' }>> = [];
        for (let i = 0; i < 100; i += 1) {
            const id = `m-${i}`;
            messagesById[id] = i % 3 === 0
                ? makeToolCallMessage(id, 1000 + i, i + 1)
                : { kind: 'agent-text', id, localId: null, createdAt: 1000 + i, text: `reply ${i}`, isThinking: i % 3 === 1 };
            items.push({ id: `row:${id}`, kind: 'message', messageId: id, createdAt: 1000 + i, seq: i + 1 });
        }

        const fold1 = buildTranscriptFoldBodyHeaders(items);
        const fold2 = buildTranscriptFoldBodyHeaders([...items]);
        expect(fold1.size).toBe(0);
        expect(fold1).toBe(fold2);

        const proseOnly = items.filter((_, i) => i % 3 === 2);
        const emptyGaps1 = buildTranscriptRunRowTrailingGaps({
            items: proseOnly,
            orientation: 'standard',
            getMessageById: (id) => messagesById[id] ?? null,
            toolRowsAreRuns: true,
            layout: 'desktop',
            space: { s4: 4, s12: 12, s16: 16 },
        });
        const emptyGaps2 = buildTranscriptRunRowTrailingGaps({
            items: [...proseOnly],
            orientation: 'standard',
            getMessageById: (id) => messagesById[id] ?? null,
            toolRowsAreRuns: true,
            layout: 'desktop',
            space: { s4: 4, s12: 12, s16: 16 },
        });
        expect(emptyGaps1.size).toBe(0);
        expect(emptyGaps1).toBe(emptyGaps2);

        const getMessageById = vi.fn((id: string) => messagesById[id] ?? null);
        const gaps = buildTranscriptRunRowTrailingGaps({
            items,
            orientation: 'standard',
            getMessageById,
            toolRowsAreRuns: true,
            isThinkingFolded: () => true,
            layout: 'desktop',
            space: { s4: 4, s12: 12, s16: 16 },
        });
        expect(gaps.size).toBeGreaterThan(0);
        expect(getMessageById.mock.calls.length).toBeLessThanOrEqual(items.length);
    });

    it('resolveSessionListSourceIndex returns single active source in O(1) without scanning items', () => {
        const raw: SessionListIndexItem[] = Array.from({ length: 300 }, (_, i) => ({
            type: 'session',
            sessionId: `s-${i}`,
            serverId: 'server-a',
            serverName: 'Server A',
        }));
        let elementReads = 0;
        const activeIndex = new Proxy(raw, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) elementReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });

        const resolved = resolveSessionListSourceIndex({
            enabled: true,
            activeServerId: 'server-a',
            activeIndex,
            byServerId: { 'server-a': activeIndex },
            selectedServerIds: ['server-a'],
        });

        expect(resolved).toBe(activeIndex);
        expect(elementReads).toBe(0);
    });

    it('buildSessionListViewData resolves workspaceScopeHint once per project group instead of twice', () => {
        const machines: Record<string, MachineDisplayRenderable> = {
            m1: { id: 'm1', updatedAt: 1, active: true, activeAt: 1, revokedAt: null, metadata: { host: 'box', homeDir: '/home/u' }, metadataVersion: 1 },
        };
        const sessions: Record<string, SessionListRenderableSession> = {};
        for (let i = 0; i < 20; i += 1) {
            const id = `sess-${i}`;
            sessions[id] = {
                id,
                seq: i + 1,
                createdAt: 1000 + i,
                updatedAt: 1000 + i,
                active: true,
                activeAt: 1000 + i,
                metadata: { machineId: 'm1', path: `/home/u/proj-${i}`, homeDir: '/home/u', host: 'box' },
                metadataVersion: 1,
                agentStateVersion: 0,
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            };
        }

        const getProjectForSession = vi.fn(() => null);
        buildSessionListViewData(sessions, machines, {
            layoutV1: 'projects',
            serverScope: { serverId: 's1', serverName: 'Home' },
            sessionTargetState: {
                sessions: {} as never,
                machines: {} as never,
                getProjectForSession,
            },
        });

        // Before: 20 sessions * 1 (groupSessionsByProject) + 20 groups * 2 (resolveFolderWorkspace + workspaceScopeHint)
        // Each call invokes resolveWorkspaceTargetForSessionFromState + resolveSessionTargetDisplayFromState -> ~60+ calls.
        // After deduplicating the duplicate resolveWorkspaceScopeHintForGroup per group: <= 40 calls.
        expect(getProjectForSession.mock.calls.length).toBeLessThanOrEqual(40);
    });

    it('sortSessionListViewItemsByOrderingMode caches already-ordered lists and computes ordering keys once when sorting', () => {
        const makeRow = (id: string, createdAt: number, updatedAt: number): Extract<SessionListViewItem, { type: 'session' }> => ({
            type: 'session',
            groupKey: 'g1',
            serverId: 's1',
            session: {
                id,
                seq: 1,
                createdAt,
                updatedAt,
                meaningfulActivityAt: updatedAt,
                active: true,
                activeAt: updatedAt,
                metadata: null,
                metadataVersion: 1,
                agentStateVersion: 0,
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            },
        });

        const orderedRaw: SessionListViewItem[] = Array.from({ length: 100 }, (_, i) =>
            makeRow(`s-${i}`, 10000 - i * 10, 1000000 - i * 600_000),
        );
        let orderedReads = 0;
        const orderedProxy = new Proxy(orderedRaw, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && /^\d+$/.test(prop)) orderedReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });

        const first = sortSessionListViewItemsByOrderingMode(orderedProxy, 'updated');
        expect(first).toBe(orderedProxy);
        orderedReads = 0;
        const second = sortSessionListViewItemsByOrderingMode(orderedProxy, 'updated');
        expect(second).toBe(orderedProxy);
        expect(orderedReads).toBe(0);

        let activityReads = 0;
        const unsorted: SessionListViewItem[] = Array.from({ length: 100 }, (_, i) => {
            const row = makeRow(`u-${i}`, 1000 + i, 1000000 + i * 600_000);
            const val = row.session.meaningfulActivityAt;
            Object.defineProperty(row.session, 'meaningfulActivityAt', {
                enumerable: true,
                get() {
                    activityReads += 1;
                    return val;
                },
            });
            return row;
        });
        const sorted = sortSessionListViewItemsByOrderingMode(unsorted, 'updated');
        const readsAfterSort = activityReads;
        expect(sorted).not.toBe(unsorted);
        expect(readsAfterSort).toBeLessThanOrEqual(100);
    });

    it('preserves exact behavioral parity for markdown blocks, spans, tables, and organization projection', () => {
        const md = [
            '# Title **bold** and `code`',
            '',
            'Plain prose paragraph with no syntax at all.',
            'See https://example.com/a(b). and [link](https://example.org) plus *italic*!',
            '',
            '- item 1',
            '  - nested item 2',
            '',
            '1. first',
            '2. second',
            '',
            '```ts',
            'const x = 1;',
            '```',
            '',
            '| Col A | Col \\| B |',
            '| :--- | ---: |',
            '| val 1 | val \\| 2 |',
            '| short |',
            '',
            '<option>Choice A</option>',
            '<option>Choice B</option>',
            '---',
        ].join('\n');

        const blocks = parseMarkdownBlock(md);
        expect(blocks.map((b) => b.type)).toEqual([
            'header',
            'text',
            'text',
            'list',
            'numbered-list',
            'code-block',
            'table',
            'options',
            'horizontal-rule',
        ]);
        const tableSources = parseMarkdownTableSources(md);
        expect(tableSources.size).toBe(1);

        expect(parseMarkdownSpans('plain text without markup', false)).toEqual([
            { styles: [], text: 'plain text without markup', url: null },
        ]);
        expect(splitPlainTextWithAutoLinks('no links here')).toEqual([
            { styles: [], text: 'no links here', url: null },
        ]);

        const layout = estimateMarkdownTableLayout({
            headers: ['Name', 'Status', 'Notes'],
            rows: [
                ['`alpha`', '**ready**', 'Plain ASCII text'],
                ['日本語', '🚀', '[docs](https://example.com)'],
            ],
            fontSize: 14,
            fontScale: 1,
            cellHorizontalChrome: 16,
        });
        expect(layout.columns).toHaveLength(3);
        expect(layout.naturalWidth).toBeGreaterThan(0);

        const state: NormalizedSessionOrganizationState = {
            schemaVersionByServerId: { s1: 1, s2: 1 },
            snapshotVersionByServerId: { s1: 1, s2: 1 },
            folderAssignmentsCompleteByServerId: { s1: true, s2: true },
            sessionAppearancesSupportedByServerId: { s1: true, s2: true },
            pinsBySessionKey: {
                [buildSessionOrganizationSessionKey('s1', 'a')]: { sessionId: 'a', listPinned: true, railPinned: false, sortKey: '01', pinnedAt: 1 },
                [buildSessionOrganizationSessionKey('s2', 'b')]: { sessionId: 'b', listPinned: true, railPinned: true, sortKey: '02', pinnedAt: 2 },
            },
            foldersByFolderKey: {
                [buildSessionOrganizationServerKey('s1', 'f1')]: { folderId: 'f1', name: 'F1', parentFolderId: null, sortKey: '01', workspace: null, createdAt: 1, updatedAt: 1 } as never,
            },
            folderAssignmentsBySessionKey: {},
            tagsByTagKey: {},
            tagAssignmentsBySessionKey: {},
            attentionStandingsBySessionKey: {},
            appearancesBySessionKey: {},
            orderEntriesByScopeKey: {},
            labelsByLabelKey: {},
        };
        const proj = buildSessionOrganizationProjection(state, 's1');
        expect(proj.pinnedSessionIds).toEqual(['a']);
        expect(Object.keys(proj.foldersById)).toEqual(['f1']);
        expect(areSessionListGroupOrderMapsEqual({ a: ['1', '2'], b: ['3'] }, { b: ['3'], a: ['1', '2'] })).toBe(true);
        expect(areSessionListGroupOrderMapsEqual({ a: ['1'] }, { a: ['2'] })).toBe(false);

        const multi: SessionListIndexItem[] = [
            { type: 'session', sessionId: '1', serverId: 's1', serverName: 'One' },
            { type: 'session', sessionId: '2', serverId: 's2', serverName: 'Two' },
        ];
        const presented = applySessionListIndexPresentation(multi, {
            enabled: true,
            presentation: 'grouped',
            selectedServerIds: ['s1', 's2'],
        });
        expect(presented.filter((item) => item.type === 'header' && item.headerKind === 'server')).toHaveLength(2);
    });
});
