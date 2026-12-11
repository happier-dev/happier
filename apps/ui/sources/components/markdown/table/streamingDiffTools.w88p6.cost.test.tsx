import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionOperationCompletionOutputV1Schema } from '@happier-dev/protocol/actions/actionCompletion';
import { FiniteCommandFailureDetailsV1Schema, MachineSetupFailureDetailsV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { DeploymentExecutionFailureDetailsV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';

import { makeToolCall, makeToolViewProps, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';

const diffMock = vi.hoisted(() => ({
    structuredPatchCalls: 0,
    wordDiffCalls: 0,
}));

vi.mock('diff', async (importOriginal) => {
    const actual = await importOriginal<typeof import('diff')>();
    return {
        ...actual,
        structuredPatch: (...args: Parameters<typeof actual.structuredPatch>) => {
            diffMock.structuredPatchCalls += 1;
            return actual.structuredPatch(...args);
        },
        diffWordsWithSpace: (...args: Parameters<typeof actual.diffWordsWithSpace>) => {
            diffMock.wordDiffCalls += 1;
            return actual.diffWordsWithSpace(...args);
        },
    };
});

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: { OS: 'web' },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key) => key }));
vi.mock('@/components/tools/shell/presentation/ToolSectionView', () => ({
    ToolSectionView: ({ children }: any) => React.createElement(React.Fragment, null, children),
}));
vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
}));
vi.mock('@/components/ui/media/CodeView', () => ({
    CodeView: (props: any) => React.createElement('CodeView', props),
}));

import { estimateMarkdownTableLayout } from './estimateMarkdownTableLayout';
import { useMarkdownTableLayout } from './MarkdownTableRows';
import { buildDiffHunkTable } from '@/components/ui/code/diff/hunks/buildDiffHunkTable';
import { readTranscriptOperationsProducedResults } from '@/components/sessions/transcript/references/transcriptOperationsProducedResults';
import { presentActionFailureOutcome, presentActionFailureTechnicalDetails } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { UnknownToolView, projectUnknownDisplayText } from '@/components/tools/renderers/system/UnknownToolView';
import type { Message } from '@happier-dev/session-core/messages';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalStorageState = storage.getState();

afterEach(async () => {
    vi.restoreAllMocks();
    storage.setState(originalStorageState, true);
    await standardCleanup();
});

describe('W4 streaming markdown table layout incremental estimation cost contract', () => {
    it('reuses settled cell estimates across streaming table chunks instead of rescanning all earlier rows O(R^2)', async () => {
        const headers = ['File', 'Status', 'Description', 'Latency'];
        const buildRows = (count: number, lastToken: string): string[][] => {
            const rows: string[][] = [];
            for (let i = 0; i < count; i += 1) {
                rows.push([
                    `src/module-${i}/index.ts`,
                    i % 2 === 0 ? '**PASS**' : '`WARN`',
                    i === count - 1 ? `Streaming cell [link](https://example.com/${i}) ${lastToken}` : `Settled row [doc](https://example.com/${i}) with **bold** text`,
                    `${10 + i}ms`,
                ]);
            }
            return rows;
        };

        let latestLayout: ReturnType<typeof useMarkdownTableLayout> | null = null;
        function TableLayoutProbe(props: Readonly<{ rows: string[][] }>) {
            latestLayout = useMarkdownTableLayout(headers, props.rows);
            return null;
        }

        const initialRows = buildRows(60, 'chunk-0');
        const screen = await renderScreen(React.createElement(TableLayoutProbe, { rows: initialRows }));

        const replaceSpy = vi.spyOn(String.prototype, 'replace');
        try {
            let finalRows = initialRows;
            for (let step = 1; step <= 25; step += 1) {
                finalRows = buildRows(60 + step, `chunk-${step}`);
                await screen.update(React.createElement(TableLayoutProbe, { rows: finalRows }));
            }

            const streamingReplaceCalls = replaceSpy.mock.calls.length;

            // Re-rendering with identical cell strings must incur 0 regex replaces.
            replaceSpy.mockClear();
            await screen.update(React.createElement(TableLayoutProbe, { rows: finalRows.map((row) => [...row]) }));
            expect(replaceSpy.mock.calls.length).toBe(0);

            // Exact parity with full fresh calculation.
            const expected = estimateMarkdownTableLayout({
                headers,
                rows: finalRows,
                fontSize: 16,
                fontScale: 1,
                cellHorizontalChrome: 33,
            });
            expect(latestLayout).toEqual(expected);

            // Cost contract: across 25 appended streaming rows (where only 2 cells per chunk change:
            // the previous last row's finalized description and the new row's 4 cells), settled earlier rows
            // must NOT re-run stripInlineMarkdownSyntax regex replacements (~4,500 calls on HEAD vs <180 after).
            expect(streamingReplaceCalls).toBeLessThan(180);
        } finally {
            replaceSpy.mockRestore();
        }
    });
});

describe('W5 buildDiffHunkTable text-mode diff cost contract', () => {
    it('computes structuredPatch once and skips unused diffWordsWithSpace intra-line word diffs in text mode', () => {
        const oldLines = Array.from({ length: 240 }, (_, i) => `export const value_${i} = computeOriginalExpression(${i}, "alpha-${i}");`);
        const newLines = oldLines.map((line, i) => (
            i % 4 === 0 ? `export const value_${i} = computeUpdatedExpression(${i}, "beta-${i}", true);` : line
        ));
        const oldText = `${oldLines.join('\n')}\n`;
        const newText = `${newLines.join('\n')}\n`;

        diffMock.structuredPatchCalls = 0;
        diffMock.wordDiffCalls = 0;

        const table = buildDiffHunkTable({
            mode: 'text',
            filePath: 'src/demo.ts',
            oldText,
            newText,
            contextLines: 3,
        });

        expect(table.hunks.length).toBeGreaterThan(0);
        expect(table.firstChangeLineByKey.size).toBe(table.hunks.length);
        expect(table.hunksByAfterLineId.size).toBeGreaterThan(0);

        // Cost contract: 1 structuredPatch (not 2) and 0 diffWordsWithSpace calls (not 60+).
        expect(diffMock.structuredPatchCalls).toBe(1);
        expect(diffMock.wordDiffCalls).toBe(0);
    });
});

describe('W6 readTranscriptOperationsProducedResults cost contract', () => {
    it('avoids redundant Zod safeParse calls on non-matching tool results and reuses immutable ToolCall extractions across streaming refreshes', () => {
        const messages: Message[] = [];
        for (let i = 0; i < 150; i += 1) {
            messages.push({
                id: `msg-${i}`,
                kind: 'tool-call',
                localId: null,
                createdAt: 1_000 + i,
                tool: makeToolCall({
                    name: 'mcp__happier__action_execute',
                    state: 'completed',
                    input: { actionId: 'session.title.set', input: { title: `T${i}` } },
                    result: { ok: true, result: { updated: true, index: i } },
                }),
                children: [],
            } as unknown as Message);
        }
        // Include one real approval request result to verify behavioral parity.
        messages.push({
            id: 'msg-approval',
            kind: 'tool-call',
            localId: null,
            createdAt: 2_000,
            tool: makeToolCall({
                name: 'mcp__happier__action_execute',
                state: 'completed',
                input: { actionId: 'session.spawn_new', input: { serverId: 'srv-1' } },
                result: {
                    ok: true,
                    result: {
                        kind: 'approval_request_created',
                        artifactId: 'art-123',
                        actionId: 'session.spawn_new',
                    },
                },
            }),
            children: [],
        } as unknown as Message);

        const approvalParseSpy = vi.spyOn(ActionApprovalRequestCreatedResultSchema, 'safeParse');
        const completionParseSpy = vi.spyOn(ActionOperationCompletionOutputV1Schema, 'safeParse');
        try {
            const first = readTranscriptOperationsProducedResults(messages, 'srv-default');
            expect(first.approvals).toHaveLength(1);
            expect(first.approvals[0]!.request.artifactId).toBe('art-123');

            // Cost contract: discriminant guards skip non-matching tool results (HEAD runs 600+ safeParses).
            expect(approvalParseSpy.mock.calls.length).toBeLessThanOrEqual(2);
            expect(completionParseSpy.mock.calls.length).toBe(0);

            approvalParseSpy.mockClear();
            completionParseSpy.mockClear();

            // Streaming refresh with 1 new non-matching message should incur 0 parses on historical messages.
            const appended: Message[] = [
                ...messages,
                {
                    id: 'msg-new',
                    kind: 'tool-call',
                    localId: null,
                    createdAt: 2_001,
                    tool: makeToolCall({
                        name: 'mcp__happier__action_execute',
                        state: 'completed',
                        input: { actionId: 'session.title.set', input: { title: 'New' } },
                        result: { ok: true, result: { updated: true } },
                    }),
                    children: [],
                } as unknown as Message,
            ];
            const second = readTranscriptOperationsProducedResults(appended, 'srv-default');
            expect(second.approvals).toHaveLength(1);
            expect(approvalParseSpy.mock.calls.length).toBe(0);
            expect(completionParseSpy.mock.calls.length).toBe(0);
        } finally {
            approvalParseSpy.mockRestore();
            completionParseSpy.mockRestore();
        }
    });
});

describe('W7 approvalFailureOutcome Zod safeParse cost contract', () => {
    it('skips schema safeParse calls when failure.details is absent and avoids duplicate parses in presentActionFailureOutcome', () => {
        const finiteSpy = vi.spyOn(FiniteCommandFailureDetailsV1Schema, 'safeParse');
        const setupSpy = vi.spyOn(MachineSetupFailureDetailsV1Schema, 'safeParse');
        const deployExecSpy = vi.spyOn(DeploymentExecutionFailureDetailsV1Schema, 'safeParse');
        try {
            const noDetails = presentActionFailureOutcome({
                error: 'Permission denied',
                errorCode: 'permission_denied',
                details: undefined,
                requestId: 'req-1',
            });
            expect(noDetails.code).toBe('permission_denied');
            expect(finiteSpy.mock.calls.length).toBe(0);
            expect(setupSpy.mock.calls.length).toBe(0);
            expect(deployExecSpy.mock.calls.length).toBe(0);

            const finiteOutcome = presentActionFailureOutcome({
                error: 'Command exited with 1',
                errorCode: 'command_failed',
                details: { kind: 'finiteCommand', phase: 'setup', step: 0, exitCode: 1, signal: 0 },
                requestId: 'req-2',
            });
            expect(finiteOutcome.technicalDetails.some((line) => line.key === 'failure-native-exit-code' && line.value === '1')).toBe(true);
            // Must parse FiniteCommandFailureDetailsV1Schema at most once (HEAD parses twice across technicalDetails + outcome).
            expect(finiteSpy.mock.calls.length).toBe(1);
            // Non-deployment failure details without deployment fields must not invoke deployment schema parsers.
            expect(deployExecSpy.mock.calls.length).toBe(0);

            // Direct technical details still works with parity.
            const directDetails = presentActionFailureTechnicalDetails({
                error: 'Command exited with 2',
                errorCode: 'command_failed',
                details: { kind: 'finiteCommand', phase: 'setup', step: 0, exitCode: 2, signal: 0 },
            });
            expect(directDetails.some((line) => line.key === 'failure-native-exit-code' && line.value === '2')).toBe(true);
        } finally {
            finiteSpy.mockRestore();
            setupSpy.mockRestore();
            deployExecSpy.mockRestore();
        }
    });
});

describe('W8 UnknownToolView memoization & shared projection cost contract', () => {
    it('does not re-run JSON.stringify on large tool payloads across repeated projection and unrelated re-renders', async () => {
        const largeInput = {
            entries: Array.from({ length: 80 }, (_, i) => ({ id: i, path: `src/dir-${i}/file.ts`, status: 'modified' })),
        };
        const largeResult = {
            items: Array.from({ length: 80 }, (_, i) => ({ id: i, summary: `Result item ${i}` })),
        };
        const tool = makeToolCall({
            name: 'FutureBatchTool',
            state: 'completed',
            input: largeInput,
            result: largeResult,
        });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const blocks = projectUnknownDisplayText(tool);
            expect(blocks.find((block) => block.id === 'tool-output')?.text).toContain('Result item 79');
            const callsAfterProject = stringifySpy.mock.calls.length;

            // Mounting UnknownToolView in full mode for the same immutable tool must reuse the cached display.
            const screen = await renderScreen(
                React.createElement(UnknownToolView, makeToolViewProps(tool, { detailLevel: 'full', messageId: 'm-1' })),
            );
            // Re-render with a new messageId prop (unrelated to tool.input/tool.result).
            for (let i = 0; i < 6; i += 1) {
                await screen.update(
                    React.createElement(UnknownToolView, makeToolViewProps(tool, {
                        detailLevel: 'full',
                        messageId: `m-${i + 2}`,
                    })),
                );
            }

            // Cost contract: 0 additional JSON.stringify calls across mount + 6 unrelated re-renders.
            expect(stringifySpy.mock.calls.length).toBe(callsAfterProject);
        } finally {
            stringifySpy.mockRestore();
        }
    });
});
