import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: { OS: 'web' },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key) => key }));

import {
    MarkdownTableBodyRows,
    MarkdownTableHeaderRow,
    useMarkdownTableLayout,
    type MarkdownTableCell,
} from './MarkdownTableRows';
import type { MarkdownTableLayout } from './estimateMarkdownTableLayout';
import type { MarkdownTableAlignment } from '../parseMarkdown';
import {
    WalkthroughStopExchangeList,
    WalkthroughStopExchangesProvider,
    type WalkthroughStopExchangesSource,
} from '@/components/sessions/files/walkthrough/WalkthroughStopExchanges';
import * as walkthroughModel from '@/components/sessions/files/walkthrough/walkthroughStopExchangesModel';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalStorageState = storage.getState();

afterEach(async () => {
    vi.restoreAllMocks();
    storage.setState(originalStorageState, true);
    await standardCleanup();
});

describe('W30-G streaming MarkdownTableRows cost contract', () => {
    it('re-renders only the changing cell (O(1)) instead of all N×M cells during table streaming', async () => {
        const headers = ['Col A', 'Col B', 'Col C', 'Col D', 'Col E'];
        const alignments: MarkdownTableAlignment[] = ['default', 'left', 'center', 'right', 'default'];
        const buildRows = (lastCell: string, count = 40): string[][] => {
            const out: string[][] = [];
            for (let i = 0; i < count; i += 1) {
                if (i === count - 1) {
                    out.push([`row-${i}`, 'alpha-value', 'beta-value', 'gamma-value', lastCell]);
                } else {
                    out.push([`row-${i}`, 'alpha-value', 'beta-value', 'gamma-value', `fixed-cell-wide-${i}`]);
                }
            }
            return out;
        };

        let renderCellCalls = 0;
        let headerRenderCalls = 0;
        const observedLayouts: MarkdownTableLayout[] = [];

        const renderCell = (cell: MarkdownTableCell) => {
            renderCellCalls += 1;
            if (cell.header) headerRenderCalls += 1;
            return React.createElement('Text', { style: cell.textStyle }, cell.markdown);
        };

        function TableHost(props: Readonly<{ rows: string[][] }>) {
            const layout = useMarkdownTableLayout(headers, props.rows);
            observedLayouts.push(layout);
            return React.createElement(
                React.Fragment,
                null,
                React.createElement(MarkdownTableHeaderRow, {
                    headers,
                    rows: props.rows,
                    alignments,
                    layout,
                    renderCell,
                }),
                React.createElement(MarkdownTableBodyRows, {
                    headers,
                    rows: props.rows,
                    alignments,
                    layout,
                    renderCell,
                }),
            );
        }

        const initialRows = buildRows('s');
        const screen = await renderScreen(React.createElement(TableHost, { rows: initialRows }));
        expect(renderCellCalls).toBe(40 * 5 + 5);

        renderCellCalls = 0;
        headerRenderCalls = 0;
        const baselineLayout = observedLayouts.at(-1)!;

        // Stream 20 incremental token chunks into the last cell without exceeding earlier column widths,
        // cloning every row array on each chunk just like a full table re-parse during streaming.
        let latestRows = initialRows;
        for (let step = 1; step <= 20; step += 1) {
            latestRows = buildRows(`stream-${step}`);
            await screen.update(React.createElement(TableHost, { rows: latestRows }));
        }

        // Only the 1 changing cell per chunk should invoke renderCell (<= 20 instead of 20 * 205 = 4,100).
        expect(renderCellCalls).toBeLessThanOrEqual(20);
        // Header row should never re-render when column widths are unchanged.
        expect(headerRenderCalls).toBe(0);
        // Layout object identity stays stable when column measurements are equal.
        expect(observedLayouts.at(-1)).toBe(baselineLayout);

        // Real control 1: appending a new row renders only the new row's 5 cells (0 prior-row cell renders).
        renderCellCalls = 0;
        const rowsWithAppend = [...latestRows, ['row-40', 'a', 'b', 'c', 'd']];
        await screen.update(React.createElement(TableHost, { rows: rowsWithAppend }));
        expect(renderCellCalls).toBe(5);

        // Real control 2: widening column 1 updates column 1 while untouched columns avoid re-rendering.
        renderCellCalls = 0;
        const widenedRows = rowsWithAppend.slice();
        widenedRows[40] = ['row-40', 'extremely-wide-column-one-value-that-grows-the-column-natural-width', 'b', 'c', 'd'];
        await screen.update(React.createElement(TableHost, { rows: widenedRows }));
        // Column 1 has 41 body cells + 1 header cell = 42 cells; untouched columns (4 * 42 = 168) stay memoized.
        expect(renderCellCalls).toBeLessThanOrEqual(45);
        expect(observedLayouts.at(-1)).not.toBe(baselineLayout);
    });
});

describe('W30-G WalkthroughStopExchanges streaming text-delta isolation', () => {
    it('does not re-project exchanges on streamed agent text deltas in the main session, but updates on new user questions', async () => {
        const sessionId = 'session-walkthrough-cost';
        const runId = 'run-wt-1';
        const resultId = 'result-wt-1';
        const projectSpy = vi.spyOn(walkthroughModel, 'projectWalkthroughStopExchanges');

        const baseMessagesById = {
            'msg-agent-1': {
                id: 'msg-agent-1',
                kind: 'agent-text' as const,
                localId: null,
                createdAt: 1000,
                text: 'initial',
                isThinking: false,
            },
        };
        const baseReducerState = {
            sidechains: new Map(),
            sidechainsVersion: 0,
        };
        const baseIds = ['msg-agent-1'];

        storage.setState((state) => ({
            ...state,
            sessionMessages: {
                ...state.sessionMessages,
                [sessionId]: {
                    messages: [baseMessagesById['msg-agent-1']],
                    messagesById: baseMessagesById,
                    messageIdsOldestFirst: baseIds,
                    messagesMap: baseMessagesById,
                    reducerState: baseReducerState as never,
                    isLoaded: true,
                    messagesVersion: 1,
                    transcriptStructureVersion: 1,
                } as never,
            },
        }));

        const source: WalkthroughStopExchangesSource = {
            sessionId,
            runId,
            sidechainId: null,
            resultId,
            stopIds: ['stop-1'],
        };

        const screen = await renderScreen(
            <WalkthroughStopExchangesProvider source={source} modelLabel="TestModel" onOpenConversation={null}>
                <WalkthroughStopExchangeList stopId="stop-1" />
            </WalkthroughStopExchangesProvider>,
        );

        const initialProjections = projectSpy.mock.calls.length;
        expect(initialProjections).toBeGreaterThanOrEqual(1);
        projectSpy.mockClear();

        // Stream 25 incremental agent text deltas (messagesVersion & messagesById bump; transcriptStructureVersion stays 1).
        for (let tick = 1; tick <= 25; tick += 1) {
            await act(async () => {
                storage.setState((state) => {
                    const prev = state.sessionMessages[sessionId]!;
                    const updatedMsg = {
                        ...baseMessagesById['msg-agent-1'],
                        text: `streamed chunk ${tick}`,
                    };
                    const nextById = { 'msg-agent-1': updatedMsg };
                    return {
                        ...state,
                        sessionMessages: {
                            ...state.sessionMessages,
                            [sessionId]: {
                                ...prev,
                                messages: [updatedMsg],
                                messagesById: nextById,
                                messagesMap: nextById,
                                messagesVersion: prev.messagesVersion + 1,
                                // Structure version unchanged for in-place text delta!
                                transcriptStructureVersion: 1,
                            } as never,
                        },
                    };
                });
            });
        }

        // WalkthroughStopExchanges only reads user-text questions from main session messages -> 0 wakes on streamed agent text!
        expect(projectSpy).toHaveBeenCalledTimes(0);

        // Real control: adding a new committed user-text message bumps transcriptStructureVersion and re-projects.
        await act(async () => {
            storage.setState((state) => {
                const prev = state.sessionMessages[sessionId]!;
                const userMsg = {
                    id: 'msg-user-2',
                    kind: 'user-text' as const,
                    localId: 'q-1',
                    createdAt: 2000,
                    text: 'Why this refactor?',
                    meta: {
                        scmWalkthroughQuestionV1: {
                            resultId,
                            revision: 1,
                            stopIds: ['stop-1'],
                        },
                    },
                };
                const nextById = { ...prev.messagesById, 'msg-user-2': userMsg };
                return {
                    ...state,
                    sessionMessages: {
                        ...state.sessionMessages,
                        [sessionId]: {
                            ...prev,
                            messages: [...Object.values(prev.messagesById), userMsg],
                            messagesById: nextById,
                            messagesMap: nextById,
                            messageIdsOldestFirst: [...prev.messageIdsOldestFirst, 'msg-user-2'],
                            messagesVersion: prev.messagesVersion + 1,
                            transcriptStructureVersion: 2,
                        } as never,
                    },
                };
            });
        });

        expect(projectSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
        expect(screen.getTextContent()).toContain('Why this refactor?');
    });
});
