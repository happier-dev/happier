import { describe, expect, it, vi } from 'vitest';
import type { Message, ToolCallMessage, UserTextMessage } from '@happier-dev/session-core/messages';
import { createReducer } from '@happier-dev/session-core/reducer';
import type { StorageState } from '@/sync/store/types';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionMessages } from '@/sync/store/domains/messages';
import { getForkedTranscriptSnapshotCached } from './forkedTranscriptSnapshot';
import { buildTranscriptTurns, buildTranscriptTurnsCached } from '@/components/sessions/transcript/turnGrouping/buildTranscriptTurns';
import { parseMarkdownSyntax } from '@/components/markdown/markdownSyntax';
import {
    readMarkdownCodeBlock,
    readMarkdownContainerBlock,
    type MarkdownContainerBlock,
} from '@/components/markdown/streaming/readMarkdownContainerBlock';
import {
    attributeUncommittedLines,
    type FileLineAttributionTurn,
} from '@/sync/domains/session/changes/derivation/attributeFileLines';

function userMessage(id: string, seq: number, text: string): UserTextMessage {
    return { kind: 'user-text', id, seq, localId: null, createdAt: seq * 10, text };
}

function toolMessage(id: string, seq: number): ToolCallMessage {
    return {
        kind: 'tool-call',
        id,
        seq,
        localId: null,
        createdAt: seq * 10,
        children: [],
        tool: {
            id: `call-${id}`,
            name: 'read_file',
            state: 'completed',
            input: { path: `src/file-${seq}.ts` },
            createdAt: seq * 10,
            startedAt: seq * 10,
            completedAt: seq * 10 + 1,
            description: null,
            result: { ok: true },
        },
    };
}

function sessionRow(id: string, metadata: Session['metadata'], serverId = 'home-1'): Session {
    return {
        id,
        serverId,
        seq: 0,
        createdAt: 0,
        updatedAt: 0,
        active: false,
        activeAt: 0,
        metadata,
        metadataVersion: 0,
        agentState: null,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 0,
    };
}

function sessionMessagesRow(idsOldestFirst: string[], messagesById: Record<string, Message>, messagesVersion: number): SessionMessages {
    return {
        messageIdsOldestFirst: idsOldestFirst,
        messagesById,
        messagesMap: messagesById,
        reducerState: createReducer(),
        latestThinkingMessageId: null,
        latestThinkingMessageActivityAtMs: null,
        messagesVersion,
        isLoaded: true,
    };
}

describe('forkedTranscriptSnapshot cost & WeakMap origin cache contracts', () => {
    it('avoids JSON.stringify churn and repeated Zod parses inside sort on streaming version bumps', () => {
        const N = 200;
        let originGetterReads = 0;
        const childIds: string[] = [];
        const childById: Record<string, Message> = {};

        // Inherited messages inserted in reverse sourceSeq order so sort actually reorders them.
        for (let i = N - 1; i >= 0; i -= 1) {
            const id = `inh-${i}`;
            const rawOrigin = {
                v: 1 as const,
                serverId: 'home-1',
                sessionId: 'parent',
                sourceMessageId: `p-${i}`,
                sourceSeq: i + 1,
            };
            const meta: Record<string, unknown> = {};
            Object.defineProperty(meta, 'forkVisualOriginV1', {
                enumerable: true,
                get() {
                    originGetterReads += 1;
                    return rawOrigin;
                },
            });
            childIds.push(id);
            childById[id] = { ...userMessage(id, 1000 + i, `inherited ${i}`), meta };
        }
        // Cross-home inherited message should retain relative order with home-1 items when seq differs
        for (let i = 0; i < N; i += 1) {
            const id = `own-${i}`;
            childIds.push(id);
            childById[id] = userMessage(id, 2000 + i, `own ${i}`);
        }

        const state: Pick<StorageState, 'sessions' | 'sessionMessages' | 'sessionMessagesHistoryStartLoaded'> = {
            sessions: {
                parent: sessionRow('parent', { path: '/repo', host: 'h' }),
                child: sessionRow('child', {
                    path: '/repo',
                    host: 'h',
                    forkV1: { v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: 500, createdAtMs: 1, strategy: 'replay' },
                }),
            },
            sessionMessagesHistoryStartLoaded: { child: true },
            sessionMessages: {
                parent: sessionMessagesRow([], {}, 1),
                child: sessionMessagesRow(childIds, childById, 1),
            },
        };

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const snap1 = getForkedTranscriptSnapshotCached(state, 'child')!;
            expect(snap1.combinedMessageIdsOldestFirst.slice(0, 5)).toEqual(['inh-0', 'inh-1', 'inh-2', 'inh-3', 'inh-4']);
            expect(snap1.combinedMessageIdsOldestFirst.slice(N, N + 3)).toEqual(['own-0', 'own-1', 'own-2']);
            expect(snap1.messageOriginById['inh-0']?.isReadOnlyContext).toBe(true);
            expect(snap1.messageOriginById['own-0']?.isReadOnlyContext).toBe(false);

            // Simulate a streaming version bump (+1 own message)
            stringifySpy.mockClear();
            originGetterReads = 0;
            const nextIds = [...childIds, 'own-stream'];
            const nextById = { ...childById, 'own-stream': userMessage('own-stream', 5000, 'streamed') };
            state.sessionMessages.child = {
                ...state.sessionMessages.child!,
                messageIdsOldestFirst: nextIds,
                messagesById: nextById,
                messagesMap: nextById,
                messagesVersion: 2,
            };

            const snap2 = getForkedTranscriptSnapshotCached(state, 'child')!;
            expect(snap2.combinedMessageIdsOldestFirst).toHaveLength(2 * N + 1);
            expect(snap2.combinedMessageIdsOldestFirst[0]).toBe('inh-0');
            expect(snap2.combinedMessageIdsOldestFirst.at(-1)).toBe('own-stream');

            // No per-message JSON.stringify keys (old code did ~801 calls for N=200)
            expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(1);
            // No O(N log N) origin reads inside .sort() (old code read >3,000 times for N=200)
            expect(originGetterReads).toBeLessThanOrEqual(4 * N);
        } finally {
            stringifySpy.mockRestore();
        }
    });
});

describe('buildTranscriptTurns cost & immutability contracts', () => {
    it('rebuilds large tool turns without O(K^2) copies and keeps streaming prefix untouched', () => {
        const K = 250;
        const ids = ['u0'];
        const byId: Record<string, Message> = { u0: userMessage('u0', 1, 'go') };
        let toolGetterReads = 0;
        for (let i = 0; i < K; i += 1) {
            const id = `t-${i}`;
            const base = toolMessage(id, i + 2);
            const tool = base.tool;
            const tracked = Object.defineProperty({ ...base }, 'tool', {
                enumerable: true,
                get() {
                    toolGetterReads += 1;
                    return tool;
                },
            }) as ToolCallMessage;
            ids.push(id);
            byId[id] = tracked;
        }

        const sliceSpy = vi.spyOn(Array.prototype, 'slice');
        const first = buildTranscriptTurnsCached({
            cache: null,
            messageIdsOldestFirst: ids,
            messagesById: byId,
            groupToolCalls: true,
            toolCallsGroupStrategy: 'consecutive_tools',
        });
        const rebuildSlices = sliceSpy.mock.calls.length;
        sliceSpy.mockRestore();
        // Full rebuild mutates fresh turn arrays in place instead of O(K^2) turn.content.slice() per message
        expect(rebuildSlices).toBeLessThan(10);
        expect(first.turns).toHaveLength(1);
        expect(first.turns[0]!.content).toHaveLength(1);
        expect(first.turns[0]!.content[0]?.kind).toBe('tool_calls');
        const initialToolIds =
            first.turns[0]!.content[0]?.kind === 'tool_calls'
                ? first.turns[0]!.content[0].toolMessageIds
                : [];
        expect(initialToolIds).toHaveLength(K);

        // Stream 20 arrivals; verify prefix tool getters are never touched and prior cache is immutable
        toolGetterReads = 0;
        let cache = first;
        let curIds = [...ids];
        let curById = { ...byId };
        for (let step = 0; step < 20; step += 1) {
            const newId = `t-stream-${step}`;
            curIds = [...curIds, newId];
            curById = { ...curById, [newId]: toolMessage(newId, 1000 + step) };
            cache = buildTranscriptTurnsCached({
                cache,
                messageIdsOldestFirst: curIds,
                messagesById: curById,
                groupToolCalls: true,
                toolCallsGroupStrategy: 'consecutive_tools',
            });
        }

        expect(toolGetterReads).toBe(0);
        // Prior cache snapshot must remain unmutated
        expect(initialToolIds).toHaveLength(K);
        expect(cache.turns[0]!.content[0]?.kind === 'tool_calls' && cache.turns[0]!.content[0].toolMessageIds.length).toBe(K + 20);

        // Also check batch append of 5 tools + all_tools_in_turn full rebuild parity
        const allTools = buildTranscriptTurns({
            messageIdsOldestFirst: curIds,
            messagesById: curById,
            groupToolCalls: true,
            toolCallsGroupStrategy: 'all_tools_in_turn',
        });
        expect(allTools).toHaveLength(1);
        expect(allTools[0]!.content[0]?.kind === 'tool_calls' && allTools[0]!.content[0].toolMessageIds.length).toBe(K + 20);
    });
});

describe('readMarkdownContainerBlock lazy sourceOffsets & exact coordinate parity', () => {
    it('defers per-character sourceOffsets allocation until read and preserves exact UTF-16 offsets across quotes, tabs, tasks, code, and defs', () => {
        const markdown = [
            '> Intro paragraph line one',
            '>   indented continuation line',
            '>',
            '> - [x] Task with *emphasis* and [ref][r1]',
            '>   \tTabbed continuation line',
            '>',
            '>   ```ts',
            '>   const x = 1;',
            '>   const y = 2;',
            '>   ```',
            '>',
            '>     indentedCodeLine()',
            '',
            '[r1]: https://example.com',
        ].join('\n');

        const tree = parseMarkdownSyntax(markdown);
        const quoteNode = tree.topNode.firstChild!;
        expect(quoteNode.name).toBe('Blockquote');

        const container = readMarkdownContainerBlock(markdown, quoteNode, '[r1]: https://example.com');
        expect(container.type).toBe('quote');

        // Verify sourceOffsets on prose/code leaves is defined as a lazy getter before first read
        const leaves: Array<Extract<MarkdownContainerBlock, { type: 'prose' | 'code' }>> = [];
        const collectLeaves = (block: MarkdownContainerBlock) => {
            if (block.type === 'prose' || block.type === 'code') {
                leaves.push(block);
            } else if (block.type === 'quote') {
                for (const child of block.children) collectLeaves(child);
            } else if (block.type === 'list') {
                for (const item of block.items) {
                    for (const child of item.children) collectLeaves(child);
                }
            }
        };
        collectLeaves(container);
        expect(leaves.length).toBeGreaterThanOrEqual(3);

        for (const leaf of leaves) {
            const desc = Object.getOwnPropertyDescriptor(leaf, 'sourceOffsets');
            expect(typeof desc?.get).toBe('function');
        }

        // Now materialize and verify EVERY character offset maps back to the exact original character!
        for (const leaf of leaves) {
            const offsets = leaf.sourceOffsets;
            // Second read must return the exact same cached array reference
            expect(leaf.sourceOffsets).toBe(offsets);
            if (leaf.type === 'prose') {
                const defPrefix = '[r1]: https://example.com\n\n';
                expect(leaf.markdown.startsWith(defPrefix)).toBe(true);
                expect(offsets).toHaveLength(leaf.markdown.length);
                for (let i = 0; i < defPrefix.length; i += 1) {
                    expect(offsets[i]).toBe(leaf.sourceStart);
                }
                for (let i = defPrefix.length; i < leaf.markdown.length; i += 1) {
                    const ch = leaf.markdown[i]!;
                    const orig = markdown[offsets[i]!]!;
                    // Tab-expanded padding spaces map to their originating '\t'
                    expect(ch === orig || (ch === ' ' && orig === '\t')).toBe(true);
                }
            } else {
                if (!('content' in leaf.block)) throw new Error('Expected a Markdown block with content');
                expect(offsets).toHaveLength(leaf.block.content.length);
                for (let i = 0; i < leaf.block.content.length; i += 1) {
                    expect(markdown[offsets[i]!]).toBe(leaf.block.content[i]);
                }
            }
        }

        // Verify readMarkdownCodeBlock still parses fenced & indented code cleanly
        const fencedTree = parseMarkdownSyntax('```js\nconsole.log(42);\n```');
        const codeBlock = readMarkdownCodeBlock('```js\nconsole.log(42);\n```', fencedTree.topNode.firstChild!);
        expect(codeBlock).toEqual({ type: 'code-block', language: 'js', content: 'console.log(42);' });
    });
});

describe('attributeFileLines sorted-merge attribution parity at scale', () => {
    it('attributes 100 turns across 500 lines with insertions, deletions, rewrites, and zero-width inserts identically', () => {
        const lines: string[] = Array.from({ length: 500 }, (_, i) => `base-${i + 1}`);
        const expectedOwner: (string | null)[] = Array.from({ length: 500 }, () => null);
        const turns: FileLineAttributionTurn[] = [];

        for (let t = 0; t < 100; t += 1) {
            const turnId = `turn-${t}`;
            const idx = (t * 7) % (lines.length - 4);
            let unifiedDiff: string;

            if (t % 3 === 0) {
                // Replace 1 line
                const oldText = lines[idx]!;
                const newText = `rewritten-${t}`;
                lines[idx] = newText;
                expectedOwner[idx] = turnId;
                unifiedDiff = `@@ -${idx + 1},1 +${idx + 1},1 @@\n-${oldText}\n+${newText}\n`;
            } else if (t % 3 === 1) {
                // Zero-width insertion after line idx
                const newText = `inserted-${t}`;
                lines.splice(idx, 0, newText);
                expectedOwner.splice(idx, 0, turnId);
                unifiedDiff = `@@ -${idx},0 +${idx + 1},1 @@\n+${newText}\n`;
            } else {
                // Delete 1 line and insert 2 lines
                const oldText = lines[idx]!;
                const a = `split-a-${t}`;
                const b = `split-b-${t}`;
                lines.splice(idx, 1, a, b);
                expectedOwner.splice(idx, 1, turnId, turnId);
                unifiedDiff = `@@ -${idx + 1},1 +${idx + 1},2 @@\n-${oldText}\n+${a}\n+${b}\n`;
            }

            turns.push({
                turnId,
                label: `Turn ${t}`,
                order: t,
                evidence: {
                    filePath: 'src/large.ts',
                    changeKind: 'modified',
                    source: 'provider_native',
                    confidence: 'exact',
                    provider: 'agent',
                    unifiedDiff,
                },
            });
        }

        // Pass turns shuffled to verify order sorting still holds
        const shuffled = [...turns].reverse();
        const uncommittedLines = lines.map((_, i) => i + 1);
        const sortSpy = vi.spyOn(Array.prototype, 'sort');
        let attributed: Map<number, { turnId: string } | null>;
        try {
            attributed = attributeUncommittedLines({
                uncommittedLines,
                currentLines: lines,
                turns: shuffled,
            });
            // Must NOT re-sort written lines per turn (old code called .sort() 201 times for 100 turns)
            expect(sortSpy.mock.calls.length).toBeLessThanOrEqual(2);
        } finally {
            sortSpy.mockRestore();
        }

        for (let i = 0; i < lines.length; i += 1) {
            const want = expectedOwner[i];
            expect(attributed.get(i + 1)).toEqual(want ? { turnId: want } : null);
        }
    });
});
