import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '@happier-dev/session-core/messages';
import { makeToolCall, makeToolViewProps, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSystemToolRendererCommonModuleMocks } from '@/components/tools/renderers/system/systemToolRendererTestHelpers';
import { resolveTranscriptHostWakeCountByMessageId } from './events/transcriptEventEmphasis';
import {
    filterVisibleTranscriptMessageIds,
    resolveTranscriptRuntimeIssueRepeatCountByMessageId,
} from './events/runtimeIssueRepeatProjection';
import type { TranscriptWorkflowRunStarts } from '@/sync/store/latestWorkerUpdates';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/components/tools/shell/presentation/ToolSectionView', () => ({
    ToolSectionView: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
}));
vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: Record<string, unknown>) => React.createElement('Text', props, props.children as React.ReactNode),
}));
vi.mock('@/components/ui/media/CodeView', () => ({
    CodeView: (props: Record<string, unknown>) => React.createElement('CodeView', props),
}));
installSystemToolRendererCommonModuleMocks();

describe('W60-UI-P4 transcript & tool card cost contracts', () => {
    afterEach(() => {
        standardCleanup();
        vi.restoreAllMocks();
    });

    it('avoids double full-transcript scan when repeat counts and visible IDs share workflowRunStarts', () => {
        const count = 400;
        const messageIdsOldestFirst: string[] = [];
        const rawMessages: Record<string, Message> = {};
        for (let i = 0; i < count; i += 1) {
            const id = `m-${i}`;
            messageIdsOldestFirst.push(id);
            rawMessages[id] = {
                kind: 'agent-text',
                id,
                seq: i + 1,
                localId: null,
                createdAt: i + 1,
                text: `msg ${i}`,
            };
        }
        let propertyReads = 0;
        const messagesById = new Proxy(rawMessages, {
            get(target, prop, receiver) {
                if (typeof prop === 'string' && prop.startsWith('m-')) {
                    propertyReads += 1;
                }
                return Reflect.get(target, prop, receiver);
            },
        });
        const workflowRunStarts: TranscriptWorkflowRunStarts = {
            'run-1': { runId: 'run-1', workflowId: 'wf-1', startedAtMs: 1, triggerKind: 'manual', messageId: 'm-0' },
        } as unknown as TranscriptWorkflowRunStarts;

        // First call computes repeat counts; second call filters visible IDs for the same snapshot + workflowRunStarts.
        resolveTranscriptRuntimeIssueRepeatCountByMessageId({
            messageIdsOldestFirst,
            messagesById,
            workflowRunStarts,
        } as Parameters<typeof resolveTranscriptRuntimeIssueRepeatCountByMessageId>[0] & {
            workflowRunStarts?: TranscriptWorkflowRunStarts;
        });
        const readsAfterCounts = propertyReads;
        filterVisibleTranscriptMessageIds(messageIdsOldestFirst, messagesById, workflowRunStarts);
        const secondPassReads = propertyReads - readsAfterCounts;

        expect(readsAfterCounts).toBe(count);
        expect(secondPassReads).toBe(0);
    });

    it('skips pretty-printing input and result JSON when UnknownToolView renders in summary mode', async () => {
        const { UnknownToolView } = await import('@/components/tools/renderers/system/UnknownToolView');
        const bigInput = { command: 'deploy', target: 'prod', flags: '--fast' };
        const bigResult = {
            items: Array.from({ length: 200 }, (_, i) => ({ id: i, payload: 'x'.repeat(80) })),
        };
        const tool = makeToolCall({
            name: 'mcp__heavy_tool',
            state: 'completed',
            input: bigInput,
            result: bigResult,
        });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        for (let i = 0; i < 20; i += 1) {
            const screen = await renderScreen(
                React.createElement(UnknownToolView, makeToolViewProps(tool, { detailLevel: 'summary' })),
            );
            await screen.unmount();
        }
        // Summary mode with scalar input keys & structured JSON result does not render pretty-printed JSON.
        expect(stringifySpy).toHaveBeenCalledTimes(0);
    });

    it('caches host wake count projection across streaming agent-text deltas without rescanning follow metadata', () => {
        const count = 400;
        const messageIdsOldestFirst = Array.from({ length: count }, (_, i) => `m-${i}`);
        const baseMessages: Record<string, Message> = {};
        for (let i = 0; i < count; i += 1) {
            baseMessages[`m-${i}`] = {
                kind: 'agent-text',
                id: `m-${i}`,
                seq: i + 1,
                localId: null,
                createdAt: i + 1,
                text: `msg ${i}`,
            };
        }
        const first = resolveTranscriptHostWakeCountByMessageId({ messageIdsOldestFirst, messagesById: baseMessages });
        expect(first).toEqual({});
        const streamed: Record<string, Message> = {
            ...baseMessages,
            'm-399': { ...baseMessages['m-399']!, text: 'streamed chunk' } as Message,
        };
        const second = resolveTranscriptHostWakeCountByMessageId({ messageIdsOldestFirst, messagesById: streamed });
        expect(second).toBe(first);
    });
});
