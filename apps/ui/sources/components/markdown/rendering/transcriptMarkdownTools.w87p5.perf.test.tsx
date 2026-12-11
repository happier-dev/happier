import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolCall } from '@happier-dev/session-core/messages';
import {
    renderScreen,
    createTestSessionTranscriptSource,
    wrapWithSessionTranscriptSource,
    standardCleanup,
} from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// ---- W2: TurnView mocks (boundary + memoized child spy) ----
const messageViewRendersById = vi.hoisted(() => new Map<string, number>());
const trailingGapCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock('@/components/sessions/transcript/rowHost/transcriptRowRhythm', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/sessions/transcript/rowHost/transcriptRowRhythm')>();
    return {
        ...actual,
        buildTranscriptRunRowTrailingGaps: (...args: Parameters<typeof actual.buildTranscriptRunRowTrailingGaps>) => {
            trailingGapCalls.count += 1;
            return actual.buildTranscriptRunRowTrailingGaps(...args);
        },
    };
});

vi.mock('@/components/sessions/transcript/MessageView', async () => {
    const ReactMod = await import('react');
    const Tracked = ReactMod.memo(function TrackedMessageView(props: any) {
        const id = props.message.id as string;
        messageViewRendersById.set(id, (messageViewRendersById.get(id) ?? 0) + 1);
        return ReactMod.createElement('MessageView', { testID: `mv-${id}`, expanded: props.thinkingExpanded });
    });
    return {
        MessageView: Tracked,
        MessageViewWithSessionCommon: Tracked,
    };
});

vi.mock('@/components/sessions/transcript/motion/TranscriptEnterWrapper', async () => {
    const ReactMod = await import('react');
    return {
        TranscriptEnterWrapper: (props: any) => ReactMod.createElement(ReactMod.Fragment, null, props.children),
    };
});

vi.mock('@/components/sessions/transcript/toolCalls/ToolCallsGroupRow', async () => {
    const ReactMod = await import('react');
    const Stub = ReactMod.memo((props: any) => ReactMod.createElement('ToolCallsGroupRow', props));
    return { ToolCallsGroupRow: Stub, ToolCallsGroupRowWithSessionCommon: Stub };
});

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
});

describe('W87-P5 Corridor 1: Markdown, Transcript TurnView, and Tool Details cost contracts', () => {
    describe('W1: normalizeLooseListContinuations linear scaling and streaming checkpoints', () => {
        it('avoids O(L^2) full-document rescans on non-matching ordered markers and preserves exact output', async () => {
            const { normalizeLooseListContinuations } = await import('./normalizeLooseListContinuations');

            // 200 non-consecutive ordered markers separated by blank line + prose (none can normalize because
            // markers skip numbers: 1., 3., 5., ... so nextMarker never matches number + 1 or 1).
            const parts: string[] = [];
            for (let i = 0; i < 200; i += 1) {
                parts.push(`${i * 2 + 1}. Heading ${i}\n\nExplanation paragraph line A for item ${i}.\nExplanation line B for item ${i}.`);
            }
            const doc = parts.join('\n\n');

            const matchSpy = vi.spyOn(String.prototype, 'match');
            const testSpy = vi.spyOn(RegExp.prototype, 'test');

            const output = normalizeLooseListContinuations(doc);
            const totalRegexOps = matchSpy.mock.calls.length + testSpy.mock.calls.length;

            // Output must be unchanged (none of the markers have a matching next marker or block boundary).
            expect(output).toBe(doc);
            // Linear O(L): 200 items * ~5 lines = 1,000 lines. Base HEAD scans O(L^2) (~500,000+ regex ops!).
            expect(totalRegexOps).toBeLessThan(8_000);
        });

        it('preserves exact normalization semantics across outline lists, code fences, and block boundaries', async () => {
            const { normalizeLooseListContinuations } = await import('./normalizeLooseListContinuations');

            const input = [
                '1. **First step**',
                '',
                'First explanation line.',
                '```ts',
                '2. Not a real marker inside fence',
                '```',
                '',
                '2. **Second step**',
                '',
                'Second explanation.',
                '',
                '## Summary',
                '',
                'Trailing paragraph.',
            ].join('\n');

            const out = normalizeLooseListContinuations(input);
            expect(out).toBe([
                '1. **First step**',
                '',
                '   First explanation line.',
                '   ```ts',
                '   2. Not a real marker inside fence',
                '   ```',
                '',
                '2. **Second step**',
                '',
                '   Second explanation.',
                '',
                '## Summary',
                '',
                'Trailing paragraph.',
            ].join('\n'));
        });

        it('reuses settled prefix checkpoints across streaming chunks so total work stays O(total lines)', async () => {
            const { normalizeLooseListContinuations } = await import('./normalizeLooseListContinuations');

            // Build a 30-section streaming document (~240 lines) with ordered lists and section headings.
            const sections: string[] = [];
            for (let s = 0; s < 30; s += 1) {
                sections.push([
                    `## Section ${s}`,
                    '',
                    `1. **Item ${s}.1**`,
                    '',
                    `Body for item ${s}.1.`,
                    '',
                    `2. **Item ${s}.2**`,
                    '',
                    `Body for item ${s}.2.`,
                    '',
                ].join('\n'));
            }

            const splitSpy = vi.spyOn(String.prototype, 'split');
            let streamed = '';
            let lastOut = '';
            let totalSplitChars = 0;

            for (let s = 0; s < sections.length; s += 1) {
                streamed += sections[s]!;
                const callsBefore = splitSpy.mock.calls.length;
                lastOut = normalizeLooseListContinuations(streamed);
                for (let c = callsBefore; c < splitSpy.mock.calls.length; c += 1) {
                    const receiver = splitSpy.mock.contexts[c];
                    if (typeof receiver === 'string') totalSplitChars += receiver.length;
                }
            }

            // Fresh non-streaming call on a distinct prefix (bypass checkpoint) must produce identical output.
            splitSpy.mockRestore();
            const expectedFull = normalizeLooseListContinuations(streamed + ' ').slice(0, -1);
            expect(lastOut).toBe(expectedFull);
            // Without checkpointing, 30 chunks split 1+2+...+30 = 465 sections (~465/30 = 15.5x full length).
            // With settled-prefix checkpointing, total split chars stays <= 3x full document length.
            expect(totalSplitChars).toBeLessThan(streamed.length * 3);
        });
    });

    describe('W2: TurnView thinking callback stability & trailing gap memoization', () => {
        beforeEach(() => {
            messageViewRendersById.clear();
            trailingGapCalls.count = 0;
        });

        it('does not re-render unchanged thinking rows or recompute trailing gaps on unrelated prop updates', async () => {
            const { TurnViewWithSessionCommon } = await import('@/components/sessions/transcript/turns/TurnView');

            const messages: Record<string, any> = {
                u1: { kind: 'user-text', id: 'u1', localId: null, createdAt: 1, text: 'hello' },
                t1: { kind: 'agent-text', id: 't1', localId: null, createdAt: 2, text: 'thinking 1', isThinking: true },
                t2: { kind: 'agent-text', id: 't2', localId: null, createdAt: 3, text: 'thinking 2', isThinking: true },
                t3: { kind: 'agent-text', id: 't3', localId: null, createdAt: 4, text: 'thinking 3', isThinking: true },
                a1: { kind: 'agent-text', id: 'a1', localId: null, createdAt: 5, text: 'answer' },
            };
            const turn = {
                id: 'turn-1',
                userMessageId: 'u1',
                content: [
                    { kind: 'message' as const, messageId: 't1' },
                    { kind: 'message' as const, messageId: 't2' },
                    { kind: 'message' as const, messageId: 't3' },
                    { kind: 'message' as const, messageId: 'a1' },
                ],
            };
            const getMessageById = (id: string) => messages[id] ?? null;
            const resolveThinkingExpanded = () => false;
            const setThinkingExpanded = vi.fn();
            const setToolCallsGroupExpanded = vi.fn();
            const interaction = { canSendMessages: true, canApprovePermissions: true };
            const forkCommon = { effectiveReadOnly: false, isReadOnlyContext: false } as any;
            const messageDisplayCommon = { sessionThinkingDisplayMode: 'inline' } as any;
            const toolChromeCommon = { toolViewTimelineChromeMode: 'activity_feed', serverId: 's1' } as any;
            const toolRouteCommon = {} as any;
            const source = createTestSessionTranscriptSource({ messages: Object.values(messages) });

            const renderTurn = (expandedSet: ReadonlySet<string>, activeThinkingMessageId: string | null) =>
                wrapWithSessionTranscriptSource(
                    <TurnViewWithSessionCommon
                        turn={turn}
                        metadata={null}
                        sessionId="sess-1"
                        activeThinkingMessageId={activeThinkingMessageId}
                        getMessageById={getMessageById}
                        expandedToolCallsAnchorMessageIds={expandedSet}
                        setToolCallsGroupExpanded={setToolCallsGroupExpanded}
                        resolveThinkingExpanded={resolveThinkingExpanded}
                        setThinkingExpanded={setThinkingExpanded}
                        interaction={interaction}
                        forkCommon={forkCommon}
                        messageDisplayCommon={messageDisplayCommon}
                        toolChromeCommon={toolChromeCommon}
                        toolRouteCommon={toolRouteCommon}
                    />,
                    source,
                );

            const screen = await renderScreen(renderTurn(new Set(), null));
            expect(trailingGapCalls.count).toBe(1);
            expect(messageViewRendersById.get('t1')).toBe(1);
            expect(messageViewRendersById.get('t2')).toBe(1);
            expect(messageViewRendersById.get('t3')).toBe(1);

            // 5 unrelated TurnView prop updates (expandedToolCallsAnchorMessageIds changes, activeThinkingMessageId stays null / targets t1 only).
            for (let i = 0; i < 5; i += 1) {
                await screen.update(renderTurn(new Set([`unrelated-${i}`]), i % 2 === 0 ? 'a1' : null));
            }

            // Unchanged thinking rows (t1, t2, t3) must NOT re-render (0 extra renders!).
            expect(messageViewRendersById.get('t1')).toBe(1);
            expect(messageViewRendersById.get('t2')).toBe(1);
            expect(messageViewRendersById.get('t3')).toBe(1);
            // Trailing gaps must NOT recompute when turn.content & rhythm inputs are unchanged!
            expect(trailingGapCalls.count).toBe(1);
            await screen.unmount();
        });
    });

    describe('W3: ToolCallDetailsSections & ToolFullView JSON.stringify memoization', () => {
        it('does not re-run JSON.stringify on unchanged structured tool input/error across unrelated re-renders', async () => {
            const { ToolCallDetailsSections } = await import('@/components/tools/shell/views/ToolCallDetailsSections');

            const largeNested = {
                entries: Array.from({ length: 50 }, (_, i) => ({ id: i, path: `/src/file-${i}.ts`, delta: i * 3 })),
            };
            const tool: ToolCall = {
                name: 'unrecognized-tool',
                state: 'error',
                input: { payload: largeNested, label: 'run-check' },
                description: null,
                createdAt: 1,
                startedAt: 1,
                completedAt: 2,
                result: { status: 'failed', reason: 'boom', details: largeNested },
            };

            const stringifySpy = vi.spyOn(JSON, 'stringify');
            const screen = await renderScreen(<ToolCallDetailsSections tool={tool} serverId="srv-1" />);
            const afterMount = stringifySpy.mock.calls.length;
            expect(afterMount).toBeGreaterThan(0);

            // Re-render 5 times with unrelated prop changes (serverId flips, same tool object).
            for (let i = 0; i < 5; i += 1) {
                await screen.update(<ToolCallDetailsSections tool={tool} serverId={`srv-${i + 2}`} />);
            }

            // Zero additional JSON.stringify calls for unchanged tool.input / tool.result!
            expect(stringifySpy.mock.calls.length).toBe(afterMount);
            await screen.unmount();
        });
    });
});
