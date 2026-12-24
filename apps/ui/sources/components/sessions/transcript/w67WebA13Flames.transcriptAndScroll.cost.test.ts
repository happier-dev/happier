/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message, ToolCallMessage } from '@happier-dev/session-core/messages';
import type { WebTranscriptScrollMetrics } from './webTranscriptScrollMetrics';

function makeToolCallMessage(id: string, seq: number, name: string, input: unknown = {}): ToolCallMessage {
    return {
        kind: 'tool-call',
        id,
        localId: null,
        createdAt: 1_700_000_000_000 + seq * 1000,
        seq,
        tool: {
            id: `call-${id}`,
            name,
            state: 'completed',
            input,
            createdAt: 1_700_000_000_000 + seq * 1000,
            startedAt: 1_700_000_000_000 + seq * 1000,
            completedAt: 1_700_000_000_500 + seq * 1000,
            description: null,
            result: null,
        },
        children: [],
    };
}

describe('W67-WEB-A13-FLAMES P0-W66-1 transcript grouping & webTranscriptScrollMetrics cost contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.doUnmock('@happier-dev/protocol/actions/actionSpecs');
        vi.doUnmock('@happier-dev/protocol/actions');
        vi.resetModules();
    });

    it('T1: buildTranscriptTurnsCached classifies 400 tool-call & mixed messages with 0 getActionSpec / 0 listActionSpecs materializations while preserving non-groupable reply cards', async () => {
        vi.resetModules();
        let getActionSpecCalls = 0;
        let listActionSpecsCalls = 0;

        vi.doMock('@happier-dev/protocol/actions/actionSpecs', async (importOriginal) => {
            const actual = await importOriginal<typeof import('@happier-dev/protocol/actions/actionSpecs')>();
            return {
                ...actual,
                getActionSpec: (...args: Parameters<typeof actual.getActionSpec>) => {
                    getActionSpecCalls += 1;
                    return actual.getActionSpec(...args);
                },
                listActionSpecs: () => {
                    listActionSpecsCalls += 1;
                    return actual.listActionSpecs();
                },
            };
        });
        vi.doMock('@happier-dev/protocol/actions', async (importOriginal) => {
            const actual = await importOriginal<typeof import('@happier-dev/protocol/actions')>();
            return {
                ...actual,
                getActionSpec: (...args: Parameters<typeof actual.getActionSpec>) => {
                    getActionSpecCalls += 1;
                    return actual.getActionSpec(...args);
                },
                listActionSpecs: () => {
                    listActionSpecsCalls += 1;
                    return actual.listActionSpecs();
                },
            };
        });

        const { buildTranscriptTurnsCached } = await import('./turnGrouping/buildTranscriptTurns');
        const { isToolCallMessageGroupableInTranscript } = await import('./toolCalls/isToolCallMessageGroupableInTranscript');

        const ids: string[] = [];
        const messagesById: Record<string, Message> = {};
        const normalTools = ['Read', 'Bash', 'Edit', 'Glob', 'Grep', 'Write'];

        for (let i = 0; i < 400; i += 1) {
            const id = `m-${i}`;
            ids.push(id);
            if (i % 20 === 0) {
                messagesById[id] = {
                    kind: 'user-text',
                    id,
                    localId: null,
                    createdAt: 1_700_000_000_000 + i * 1000,
                    seq: i + 1,
                    text: `Turn ${i / 20}`,
                };
            } else if (i % 20 === 19) {
                messagesById[id] = {
                    kind: 'agent-text',
                    id,
                    localId: null,
                    createdAt: 1_700_000_000_000 + i * 1000,
                    seq: i + 1,
                    text: `Reply ${i}`,
                };
            } else {
                messagesById[id] = makeToolCallMessage(id, i + 1, normalTools[i % normalTools.length]!);
            }
        }

        const workflowMsg = makeToolCallMessage('m-wf', 401, 'mcp__happier__workflow_run_start', { definitionId: 'wf-1' });
        const sendMsg = makeToolCallMessage('m-send', 402, 'mcp__happier__session_message_send', { sessionId: 's-2', message: 'hi' });
        const skillExecMsg = makeToolCallMessage('m-skill', 403, 'mcp__happier__action_execute', { actionId: 'skills.create', input: {} });
        const browserExecMsg = makeToolCallMessage('m-browser', 404, 'mcp__happier__action_execute', { actionId: 'browser.view.open', input: {} });
        for (const extra of [workflowMsg, sendMsg, skillExecMsg]) {
            ids.push(extra.id);
            messagesById[extra.id] = extra;
        }

        const built = buildTranscriptTurnsCached({
            cache: null,
            messageIdsOldestFirst: ids,
            messagesById,
            groupToolCalls: true,
            toolCallsGroupStrategy: 'consecutive_tools',
        });

        expect(built.turns.length).toBe(20);
        expect(isToolCallMessageGroupableInTranscript(messagesById['m-1']!)).toBe(true);
        expect(isToolCallMessageGroupableInTranscript(workflowMsg)).toBe(false);
        expect(isToolCallMessageGroupableInTranscript(sendMsg)).toBe(false);
        expect(isToolCallMessageGroupableInTranscript(skillExecMsg)).toBe(false);

        // Cost contract: classifying 400+ transcript tool calls MUST NOT materialize any ActionSpecs!
        expect(getActionSpecCalls).toBe(0);
        expect(listActionSpecsCalls).toBe(0);

        // And a browser action_execute call is still recognized without listActionSpecs() full catalog materialization!
        expect(isToolCallMessageGroupableInTranscript(browserExecMsg)).toBe(false);
        expect(listActionSpecsCalls).toBe(0);
    });

    it('T2: webTranscriptScrollMetrics reuses synchronous in-scope reads, invalidates on programmatic scrollTop write, and resolves element without reading layout geometry', async () => {
        const {
            resolveWebTranscriptScrollElement,
            resolveWebTranscriptScrollMetrics,
            withScopedWebTranscriptScrollMetrics,
        } = await import('./webTranscriptScrollMetrics');
        const { writeWebScrollTopAndObserve } = await import('./viewport/driver/webScrollTopWriter');

        const root = document.createElement('div');
        const scroller = document.createElement('div');
        root.appendChild(scroller);
        document.body.appendChild(root);

        let scrollTopVal = 400;
        let scrollHeightVal = 4000;
        let clientHeightVal = 600;
        let geometryReads = 0;

        Object.defineProperties(scroller, {
            scrollTop: {
                configurable: true,
                get: () => { geometryReads += 1; return scrollTopVal; },
                set: (v: number) => { scrollTopVal = v; },
            },
            scrollHeight: {
                configurable: true,
                get: () => { geometryReads += 1; return scrollHeightVal; },
            },
            clientHeight: {
                configurable: true,
                get: () => { geometryReads += 1; return clientHeightVal; },
            },
        });

        try {
            // 1. Element-only resolution must read 0 layout geometry properties.
            const el = resolveWebTranscriptScrollElement({
                root,
                scrollElement: scroller,
                cachedElement: null,
                win: window,
                allowRootFallback: true,
            });
            expect(el).toBe(scroller);
            expect(geometryReads).toBe(0);

            // 2. Scoped synchronous reuse eliminates redundant forced reflows across scroll-callback consumers.
            const initial = resolveWebTranscriptScrollMetrics({ root, scrollElement: scroller, win: window });
            expect(initial).not.toBeNull();
            expect(geometryReads).toBe(3);

            let insideA: WebTranscriptScrollMetrics | null = null;
            let insideB: WebTranscriptScrollMetrics | null = null;
            let afterWrite: WebTranscriptScrollMetrics | null = null;
            const obsTop = { current: null as number | null };
            const obsHeight = { current: null as number | null };

            withScopedWebTranscriptScrollMetrics(initial, () => {
                insideA = resolveWebTranscriptScrollMetrics({ root, scrollElement: scroller, win: window });
                insideB = resolveWebTranscriptScrollMetrics({ root, scrollElement: null, cachedElement: scroller, win: window });
                expect(geometryReads).toBe(3); // 0 extra DOM reads inside scope!

                // Programmatic write must immediately invalidate the scoped snapshot!
                scrollHeightVal = 4500;
                writeWebScrollTopAndObserve({
                    element: scroller,
                    targetScrollTop: 900,
                    observedScrollTopRef: obsTop,
                    observedScrollHeightRef: obsHeight,
                });
                afterWrite = resolveWebTranscriptScrollMetrics({ root, scrollElement: scroller, win: window });
            });

            expect(insideA).toBe(initial);
            expect(insideB).toBe(initial);
            expect(afterWrite!.scrollTop).toBe(900);
            expect(afterWrite!.scrollHeight).toBe(4500);

            // 3. Outside the scope, the next frame reads the live DOM again.
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
            scrollTopVal = 1200;
            const live = resolveWebTranscriptScrollMetrics({ root, scrollElement: scroller, win: window });
            expect(live!.scrollTop).toBe(1200);
        } finally {
            root.remove();
        }
    });
});
