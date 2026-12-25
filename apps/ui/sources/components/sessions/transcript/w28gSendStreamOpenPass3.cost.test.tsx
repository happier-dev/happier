import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { Message, ToolCall } from '@happier-dev/session-core/messages';
import { renderScreen, makeToolViewProps } from '@/dev/testkit';
import { makeCompletedTool } from '@/components/tools/renderers/core/truncationView.testHelpers';
import { normalizeLooseListContinuations } from '@/components/markdown/rendering/normalizeLooseListContinuations';
import { splitMarkdownRenderSegments } from '@/components/markdown/rendering/splitMarkdownRenderSegments';
import { projectPendingTranscriptItems } from './items/projectPendingTranscriptItems';
import { resolveTranscriptRenderWindowProjection } from './viewport/window/resolveTranscriptRenderWindowProjection';
import type { TranscriptTargetWindowState, TranscriptWindowGapDescriptor, TranscriptWindowGapItem } from './viewport/window/transcriptTargetWindowTypes';
import { projectMessageNicknameReferences, type InlineSessionReferenceTarget } from './references/messageNicknameReferences';
import { resolveMessageStructuredReferences } from './references/messageStructuredReferences';
import { deriveTranscriptNavigationEntries } from './navigation/deriveTranscriptNavigationEntries';
import type { TranscriptNavigationLoadedMessage, TranscriptNavigationPin } from './navigation/transcriptNavigationTypes';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '@happier-dev/protocol/runtime/input/mentionRefV1';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/components/ui/media/CodeView', () => ({
    CodeView: ({ code }: any) => React.createElement('CodeView', { code }),
}));
vi.mock('@/components/tools/shell/presentation/ToolSectionView', () => ({
    ToolSectionView: ({ children }: any) => React.createElement(React.Fragment, null, children),
}));
vi.mock('@/components/tools/shell/presentation/ToolDiffView', () => ({
    ToolDiffView: ({ oldText, newText }: any) => React.createElement('ToolDiffView', { oldText, newText }),
}));

const INACTIVE_WINDOW: TranscriptTargetWindowState = {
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

function makeGapItem(gap: TranscriptWindowGapDescriptor): TranscriptWindowGapItem {
    return { ...gap, kind: 'transcript-window-gap' };
}

describe('W28-G Pass 3 UI Hop cost contracts (send, stream, open)', () => {
    it('normalizeLooseListContinuations skips split("\\n") when no ordered list marker exists', () => {
        const prose = Array.from({ length: 400 }, (_, i) => `Paragraph line ${i} without ordered list markers.`).join('\n');
        const splitSpy = vi.spyOn(String.prototype, 'split');
        try {
            const result = normalizeLooseListContinuations(prose);
            expect(result).toBe(prose);
            expect(splitSpy).toHaveBeenCalledTimes(0);
        } finally {
            splitSpy.mockRestore();
        }
    });

    it('splitMarkdownRenderSegments avoids per-block split("\\n") option scans when prose has no <option> tag', () => {
        const markdown = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} line A\nParagraph ${i} line B`).join('\n\n');
        const splitSpy = vi.spyOn(String.prototype, 'split');
        try {
            const segments = splitMarkdownRenderSegments({
                markdown,
                streamingMode: 'streaming',
                streamingRepair: 'prepared',
            });
            expect(segments.length).toBeGreaterThan(0);
            // Option check must not split every prose block into lines when no <option> tag exists.
            const newlineSplits = splitSpy.mock.calls.filter(([sep]) => String(sep) === '\n').length;
            expect(newlineSplits).toBe(0);
        } finally {
            splitSpy.mockRestore();
        }
    });

    it('projectPendingTranscriptItems performs zero message scans and returns stable items when no pending/discarded/actions exist', () => {
        const count = 400;
        const ids = Array.from({ length: count }, (_, i) => `m-${i}`);
        const backing: Record<string, Message> = {};
        const items = ids.map((id, i) => {
            backing[id] = {
                kind: 'user-text',
                id,
                localId: `loc-${i}`,
                createdAt: i,
                text: `msg ${i}`,
                seq: i + 1,
            } as Message;
            return { kind: 'message' as const, id: `row-${id}`, messageId: id, createdAt: i, seq: i + 1 };
        });

        let reads = 0;
        const messagesById = new Proxy(backing, {
            get(target, prop, receiver) {
                reads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });

        const projected = projectPendingTranscriptItems({
            items,
            messageIdsOldestFirst: ids,
            messagesById,
            pendingMessages: [],
            discardedMessages: [],
            pendingUserActionRequests: [],
        });

        expect(projected).toBe(items);
        expect(reads).toBe(0);
    });

    it('resolveTranscriptRenderWindowProjection avoids O(N) eager id scans/Maps on the live no-gap streaming path', () => {
        const count = 400;
        let idReads = 0;
        const items = Array.from({ length: count }, (_, i) => {
            const rowId = `row-${i}`;
            const item = {
                kind: 'message' as const,
                messageId: `msg-${i}`,
                seq: i + 1,
                get id() {
                    idReads += 1;
                    return rowId;
                },
            };
            return item;
        });

        const projection = resolveTranscriptRenderWindowProjection<(typeof items)[number] | TranscriptWindowGapItem>({
            createWindowGapItem: makeGapItem,
            items,
            listOrientation: 'standard',
            sessionId: 'session-1',
            targetWindowState: INACTIVE_WINDOW,
        });

        expect(projection.listData).toBe(items);
        expect(projection.indexMap.displayIndexToSourceIndex(123)).toBe(123);
        expect(projection.indexMap.renderedToSourceIndex(123)).toBe(123);
        expect(projection.indexMap.sourceIndexToRenderedIndex(123)).toBe(123);
        expect(projection.indexMap.renderedToWindowContentIndex(123)).toBe(123);
        // Zero eager O(N) Map/Set traversals on the live no-gap path before itemId lookup is requested.
        expect(idReads).toBe(0);
        // Lazy lookup still resolves exact target when requested.
        expect(projection.indexMap.resolveRendererTargetForItemId('row-250')).toEqual({
            kind: 'data',
            index: 250,
            itemId: 'row-250',
        });
    });

    it('projectMessageNicknameReferences compiles its RegExp once per targets map across repeated messages', () => {
        const targets = new Map<string, InlineSessionReferenceTarget>([
            ['Alice', { kind: 'session', sessionId: 's-alice' }],
            ['Bob', { kind: 'session', sessionId: 's-bob' }],
            ['Charlie', { kind: 'session', sessionId: 's-charlie' }],
        ]);
        const OriginalRegExp = globalThis.RegExp;
        let nicknameRegexCompiles = 0;
        const SpiedRegExp = new Proxy(OriginalRegExp, {
            construct(target, args, newTarget) {
                if (typeof args[0] === 'string' && args[0].includes('Charlie')) {
                    nicknameRegexCompiles += 1;
                }
                return Reflect.construct(target, args, newTarget);
            },
        });
        globalThis.RegExp = SpiedRegExp;
        try {
            for (let i = 0; i < 40; i += 1) {
                const refs = projectMessageNicknameReferences(`Message ${i} talking to Alice and Bob`, targets);
                expect(refs).toHaveLength(2);
            }
            expect(nicknameRegexCompiles).toBe(1);
        } finally {
            globalThis.RegExp = OriginalRegExp;
        }
    });

    it('resolveMessageStructuredReferences resolves inline mentions in O(T + M) without per-token Array.prototype.find scans', () => {
        const count = 64;
        const rawMentions = Array.from({ length: count }, (_, i) => {
            const path = `src/file-${i}.ts`;
            const ref = buildMentionRefForKindV1(MENTION_KIND_V1.file, path);
            const label = `file-${i}.ts`;
            const token = formatInlineReferenceTokenV1({ label, ref });
            return { kind: MENTION_KIND_V1.file, ref, label, token };
        });
        const text = rawMentions.map((m) => m.token).join(' ');
        const findSpy = vi.spyOn(Array.prototype, 'find');
        try {
            const projection = resolveMessageStructuredReferences({
                meta: {
                    happierStructuredInputV1: {
                        v: 1,
                        mentions: rawMentions,
                    },
                },
                text,
            });

            expect(projection.inline.size).toBe(count);
            expect(findSpy).toHaveBeenCalledTimes(0);
        } finally {
            findSpy.mockRestore();
        }
    });

    it('deriveTranscriptNavigationEntries scales linearly across many turns and pins without O(P*M) or O(T*P) find scans', () => {
        const turnCount = 250;
        const pinCount = 120;
        let messageSeqReads = 0;

        const loadedMessages: TranscriptNavigationLoadedMessage[] = [];
        for (let i = 0; i < turnCount; i += 1) {
            const userSeq = i * 2 + 1;
            const asstSeq = i * 2 + 2;
            const userMsg: TranscriptNavigationLoadedMessage = {
                sessionId: 's1',
                messageId: `u-${i}`,
                routeMessageId: `server:u-${i}`,
                get seq() {
                    messageSeqReads += 1;
                    return userSeq;
                },
                transcriptBlockIndex: 0,
                role: 'user',
                text: `Prompt ${i}`,
                createdAtMs: userSeq * 1000,
                preNormalized: true,
            };
            const asstMsg: TranscriptNavigationLoadedMessage = {
                sessionId: 's1',
                messageId: `a-${i}`,
                routeMessageId: `server:a-${i}`,
                get seq() {
                    messageSeqReads += 1;
                    return asstSeq;
                },
                transcriptBlockIndex: 0,
                role: 'assistant',
                text: `Answer ${i}`,
                createdAtMs: asstSeq * 1000,
                preNormalized: true,
            };
            loadedMessages.push(userMsg, asstMsg);
        }

        const pins: TranscriptNavigationPin[] = Array.from({ length: pinCount }, (_, i) => {
            const isUser = i % 2 === 0;
            const seq = isUser ? i * 2 + 1 : i * 2 + 2;
            const role = isUser ? 'user' : 'assistant';
            return {
                sessionId: 's1',
                seq,
                transcriptBlockIndex: 0,
                routeMessageId: `server:${isUser ? 'u' : 'a'}-${i}`,
                role,
                pinnedAtMs: 1000 + i,
                label: null,
            } as TranscriptNavigationPin;
        });

        const findSpy = vi.spyOn(Array.prototype, 'find');
        try {
            const entries = deriveTranscriptNavigationEntries({
                sessionId: 's1',
                mode: 'all',
                loadedMessages,
                remoteMessages: [],
                pins,
            });

            expect(entries.length).toBe(turnCount + pinCount / 2);
            expect(findSpy).toHaveBeenCalledTimes(0);
            expect(messageSeqReads).toBeLessThan(loadedMessages.length * 14);
        } finally {
            findSpy.mockRestore();
        }
    });

    it('ReadView and WriteView truncate large 5000-line tool payloads without splitting the whole file into lines', async () => {
        const { ReadView } = await import('@/components/tools/renderers/fileOps/ReadView');
        const { WriteView } = await import('@/components/tools/renderers/fileOps/WriteView');
        const largeContent = Array.from({ length: 5000 }, (_, i) => `line-${i}`).join('\n');

        const splitSpy = vi.spyOn(String.prototype, 'split');
        try {
            const readTool: ToolCall = makeCompletedTool('Read', { file_path: '/tmp/big.ts' }, { content: largeContent });
            await renderScreen(React.createElement(ReadView, makeToolViewProps(readTool, { detailLevel: 'summary' })));

            const writeTool: ToolCall = makeCompletedTool('Write', { file_path: '/tmp/big.ts', content: largeContent }, {});
            await renderScreen(React.createElement(WriteView, makeToolViewProps(writeTool, { detailLevel: 'summary' })));

            const newlineSplits = splitSpy.mock.calls.filter(([sep]) => String(sep) === '\n').length;
            expect(newlineSplits).toBe(0);
        } finally {
            splitSpy.mockRestore();
        }
    });
});
