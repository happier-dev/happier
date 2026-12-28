import { describe, expect, it, vi } from 'vitest';

import type { AgentMessage } from '@/agent/core';
import grokRefusedTool from '@/testkit/engines/recordings/grok-refused-tool.json';
import { LegacyAcpToolRuntime } from './runtime';
import { CURSOR_CAPTURED_REPLAY_V1 } from '../testing/cursorCapturedReplayFixture';
import { SHARED_RAW_ACP_TOOL_TRANSITIONS } from '../testing/rawTransitionFixture';

function createFixture(
    onPublishedTerminalResult = vi.fn(),
    determineToolName = (_base: string, _id: string, input: Record<string, unknown>): string => input.command ? 'execute' : 'other',
) {
    const messages: AgentMessage[] = [];
    let turnId = 'turn-1';
    const runtime = new LegacyAcpToolRuntime({
        sessionId: () => 'session-1',
        turnId: () => turnId,
        sidechainId: null,
        emit: (message) => messages.push(message),
        transport: {
            agentName: 'test',
            getInitTimeout: () => 1_000,
            getToolPatterns: () => [],
            determineToolName,
        },
        onBecameActive: vi.fn(),
        onBecameIdle: vi.fn(),
        onPublishedTerminalResult,
    });
    return { runtime, messages, onPublishedTerminalResult, setTurnId: (value: string) => { turnId = value; } };
}

describe('LegacyAcpToolRuntime', () => {
    it('keeps the recorded Grok pending description on the call after approval', () => {
        const { runtime, messages } = createFixture();
        const [start, pending] = grokRefusedTool.Session;
        const update = pending!.params.update;
        const description = update.content![0]!.content.text;
        try {
            runtime.handleRawUpdate(start!.params.update);
            runtime.handleRawUpdate(update);
            runtime.markWaitingForPermission(update.toolCallId);
            runtime.markRunningAfterPermission(update.toolCallId);
            expect.soft(messages.filter(message => message.type === 'tool-progress')).toEqual([]);

            // Keep the recorded pending content and exercise the approval branch with a raw-only result.
            runtime.handleRawUpdate({
                sessionUpdate: 'tool_call_update', toolCallId: update.toolCallId,
                status: 'completed', rawOutput: 'abc123 Commit subject',
            });
            expect.soft(messages.filter(message => message.type === 'tool-call').at(-1)).toMatchObject({
                args: { _acp: { content: update.content } },
            });
            const results = messages.filter(message => message.type === 'tool-result');
            expect(results).toHaveLength(1);
            expect.soft(JSON.stringify(results[0]!.result)).not.toContain(description);
            expect(JSON.stringify(results[0]!.result)).toContain('abc123 Commit subject');
        } finally {
            runtime.dispose();
        }
    });

    it.each([
        { status: 'completed', finish: 'without content', content: undefined },
        { status: 'completed', finish: 'with empty content', content: [] },
        { status: 'cancelled', finish: 'during approval', content: undefined },
    ] as const)(
        'keeps the recorded Grok pending description on the call when $status $finish',
        ({ status, content }) => {
            const { runtime, messages } = createFixture();
            const [start, pending] = grokRefusedTool.Session;
            const update = pending!.params.update;
            try {
                runtime.handleRawUpdate(start!.params.update);
                runtime.handleRawUpdate(update);
                runtime.markWaitingForPermission(update.toolCallId);
                if (status === 'completed') {
                    runtime.markRunningAfterPermission(update.toolCallId);
                    runtime.handleRawUpdate({
                        sessionUpdate: 'tool_call_update', toolCallId: update.toolCallId, status,
                        ...(content ? { content } : {}),
                    });
                } else {
                    runtime.terminalizeCall(update.toolCallId, status);
                }

                expect.soft(messages.filter(message => message.type === 'tool-call').at(-1)).toMatchObject({
                    args: { _acp: { content: update.content } },
                });
                const results = messages.filter(message => message.type === 'tool-result');
                expect(results).toHaveLength(1);
                expect(results[0]!.isError).toBe(status === 'cancelled');
                expect.soft(JSON.stringify(results[0]!.result)).not.toContain(update.content![0]!.content.text);
                if (status === 'completed') expect(results[0]!.result).not.toHaveProperty('output');
            } finally {
                runtime.dispose();
            }
        },
    );

    it('keeps a long-running tool Running until its real result arrives', () => {
        vi.useFakeTimers();
        const { runtime, messages } = createFixture();
        try {
            runtime.handleRawUpdate({
                sessionUpdate: 'tool_call', toolCallId: 'long-build', kind: 'execute', title: 'Build',
                status: 'in_progress', rawInput: { command: 'build' },
            });
            vi.advanceTimersByTime(180_000);
            expect(runtime.readCall('long-build')?.status).toBe('running');
            expect(messages.filter(message => message.type === 'tool-result')).toEqual([]);
            expect(vi.getTimerCount()).toBe(0);

            runtime.handleRawUpdate({
                sessionUpdate: 'tool_call_update', toolCallId: 'long-build',
                status: 'completed', rawOutput: { exitCode: 0, stdout: 'built' },
            });
            expect(runtime.readCall('long-build')?.status).toBe('completed');
            expect(messages.filter(message => message.type === 'tool-result')).toEqual([
                expect.objectContaining({ callId: 'long-build', result: expect.objectContaining({ exitCode: 0, stdout: 'built' }) }),
            ]);
            expect(runtime.activeCalls()).toEqual([]);
        } finally {
            runtime.dispose();
            vi.useRealTimers();
        }
    });

    it('publishes running command text live, keeps approval content, and revises terminal content under the same result ID', () => {
        const { runtime, messages } = createFixture();
        const rawOutput = { stdout: 'raw command output' };
        const content = (text: string) => [{ type: 'content', content: { type: 'text', text } }];
        const diff = { type: 'diff', path: 'example.txt', oldText: 'before', newText: 'after' };
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call', toolCallId: 'mixed', kind: 'execute', title: 'Mixed update',
            status: 'pending', rawInput: { command: 'transform example.txt' }, content: [diff],
        });
        expect(messages.at(-1)).toMatchObject({ type: 'tool-call', args: { _acp: { content: [diff] } } });
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call_update', toolCallId: 'mixed', status: 'in_progress',
            content: content('live command output'),
        });
        expect.soft(messages).toContainEqual(expect.objectContaining({
            type: 'tool-progress', callId: 'mixed', progress: expect.objectContaining({
                content: [{ type: 'text', text: 'live command output' }],
            }),
        }));
        const complete = {
            sessionUpdate: 'tool_call_update', toolCallId: 'mixed', status: 'completed', rawOutput,
            content: content('first terminal text'),
        };
        runtime.handleRawUpdate(complete);
        const first = messages.find(message => message.type === 'tool-result');
        runtime.handleRawUpdate({ ...complete, content: content('updated terminal text') });
        runtime.handleRawUpdate({ ...complete, content: content('updated terminal text') });
        const results = messages.filter(message => message.type === 'tool-result');
        expect.soft(results).toHaveLength(2);
        expect.soft(results.at(-1)?.localId).toBe(first?.localId);
        expect.soft(JSON.stringify(results.at(-1))).toContain('updated terminal text');
        for (const call of messages.filter(message => message.type === 'tool-call').slice(1)) {
            expect.soft(JSON.stringify(call.args)).not.toContain('command output');
            expect.soft(JSON.stringify(call.args)).not.toContain('terminal text');
        }
    });

    it('publishes normalized MCP identity and provenance alongside the original standard name', () => {
        const { runtime, messages } = createFixture();
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call', toolCallId: 'opaque-mcp-call', name: 'echo', title: 'Echo', kind: 'other',
            toolMetadata: { mcp: { server: 'probe', tool: 'echo' }, internal: true },
        });
        runtime.handleRawUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'opaque-mcp-call', status: 'completed' });
        expect(messages.filter((message) => message.type === 'tool-call').at(-1)).toMatchObject({
            toolName: 'mcp__probe__echo',
            args: { _acp: { name: 'echo', mcp: { server: 'probe', tool: 'echo' }, internal: true } },
        });
        expect(messages.filter((message) => message.type === 'tool-result').at(-1)).toMatchObject({
            toolName: 'mcp__probe__echo',
        });
    });

    it('keeps a projected auto-review verdict on the tool call across later updates', () => {
        const { runtime, messages } = createFixture();
        runtime.handleRawUpdate({ sessionUpdate: 'tool_call', toolCallId: 'reviewed-call', title: 'echo', kind: 'execute' });
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call_update', toolCallId: 'reviewed-call', status: 'pending',
            toolMetadata: { autoReview: { decision: 'escalated', mode: 'accept-edits', trigger: 'default_fallback' } },
        });
        runtime.handleRawUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'reviewed-call', status: 'in_progress' });
        expect(messages.filter((message) => message.type === 'tool-call').at(-1)).toMatchObject({
            args: { _acp: { autoReview: { decision: 'escalated', mode: 'accept-edits', trigger: 'default_fallback' } } },
        });
    });

    it('notifies the terminal-result observer only when the accumulator owns result publication', () => {
        const { runtime, onPublishedTerminalResult } = createFixture();
        const completed = {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'generated-image-1',
            kind: 'image',
            status: 'completed',
            rawOutput: { type: 'ImageGen', path: '/tmp/session/image.png' },
        };

        runtime.handleRawUpdate(completed);
        runtime.handleRawUpdate(completed);
        runtime.handleRawUpdate({
            ...completed,
            rawOutput: { type: 'ImageGen', path: '/tmp/session/image-2.png' },
        });

        expect(onPublishedTerminalResult).toHaveBeenCalledTimes(1);
        expect(onPublishedTerminalResult).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                toolCallId: 'generated-image-1',
                status: 'completed',
                rawOutput: completed.rawOutput,
            }),
        );
    });

    it('replays the sanitized Cursor capture without duplicate or orphan durable identities', () => {
        const { runtime, messages } = createFixture();

        for (const update of CURSOR_CAPTURED_REPLAY_V1.updates) runtime.handleRawUpdate(update);
        runtime.terminalizeTurn('completed');
        for (const update of CURSOR_CAPTURED_REPLAY_V1.lateEnrichment) runtime.handleRawUpdate(update);

        const calls = messages.filter((message) => message.type === 'tool-call');
        const results = messages.filter((message) => message.type === 'tool-result');
        const finalCalls = new Map(calls.map((message) => [message.localId, message]));
        const finalResults = new Map(results.map((message) => [message.localId, message]));
        expect(new Set(calls.map((message) => message.callId)).size).toBe(271);
        expect(finalCalls.size).toBe(271);
        expect(new Set(results.map((message) => message.callId)).size).toBe(271);
        expect(finalResults.size).toBe(271);
        expect([...finalCalls.values()].filter((message) => message.toolName === 'edit')).toHaveLength(30);
        expect([...finalCalls.values()].filter((message) => message.callId.startsWith('captured-task-'))).toHaveLength(6);
        expect([...finalResults.values()].some((message) => message.callId === 'captured-create-plan-001')).toBe(true);
        expect([...finalCalls.values()].some((message) => message.callId === 'captured-create-plan-001')).toBe(true);
        expect([...finalCalls.values()].map((message) => message.callId)).toEqual(expect.arrayContaining([
            'captured-edit-001', 'captured-task-006', 'captured-create-plan-001',
        ]));
        expect(runtime.readCall('captured-edit-001')?.title)
            .toBe('Edit sanitized-001.txt (final)');

        const resumed = createFixture();
        for (const update of CURSOR_CAPTURED_REPLAY_V1.updates) resumed.runtime.handleRawUpdate(update);
        resumed.runtime.terminalizeTurn('completed');
        expect(new Set(resumed.messages.filter((message) => message.type === 'tool-call').map((message) => message.callId)).size)
            .toBe(271);
        expect(new Set(resumed.messages.filter((message) => message.type === 'tool-result').map((message) => message.callId)).size)
            .toBe(271);
    });

    it.each(SHARED_RAW_ACP_TOOL_TRANSITIONS)('matches shared raw transition: $name', ({
        toolCallId,
        updates,
        closeTurnBeforeLateUpdates,
        beginNewTurnBeforeLateUpdates,
        lateUpdates = [],
        expected,
    }) => {
        const { runtime, messages, setTurnId } = createFixture();
        for (const update of updates) runtime.handleRawUpdate(update);
        if (closeTurnBeforeLateUpdates) runtime.terminalizeTurn('completed');
        if (beginNewTurnBeforeLateUpdates) setTurnId('turn-2');
        for (const update of lateUpdates) runtime.handleRawUpdate(update);

        const call = runtime.readCall(toolCallId);
        expect(call && {
            toolCallId: call.toolCallId,
            toolName: call.toolName,
            title: call.title,
            kind: call.kind,
            status: call.status,
            rawInput: call.rawInput,
        }).toEqual({
            toolCallId,
            toolName: expected.toolName,
            title: expected.title,
            kind: expected.kind,
            status: expected.status,
            rawInput: expected.rawInput,
        });
        const results = messages.filter((message) => message.type === 'tool-result');
        expect(results).toHaveLength(expected.resultCount);
        if (expected.resultCount > 0) {
            if (expected.rawOutput === undefined) {
                expect(results.at(-1)?.result).toMatchObject({
                    output: undefined,
                    _acp: { kind: expected.kind },
                });
            } else if (Array.isArray(expected.rawOutput)) {
                expect(results.at(-1)?.result).toMatchObject({ output: expected.rawOutput });
            } else {
                expect(results.at(-1)?.result).toMatchObject(expected.rawOutput as object);
            }
        }
        expect(call?.localId.length).toBeLessThan(128);
        if (expected.distinctCallLocalIds !== undefined) {
            expect(new Set(messages.filter((message) => message.type === 'tool-call').map((message) => message.localId)).size)
                .toBe(expected.distinctCallLocalIds);
        }
    });

    it('projects richer revisions and one stable result through one accumulator identity', () => {
        const { runtime, messages } = createFixture();
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call',
            toolCallId: ' call\n\0id ',
            title: 'Run',
            kind: 'other',
            status: 'pending',
        });
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call_update',
            toolCallId: ' call\n\0id ',
            status: 'in_progress',
            rawInput: { command: 'pwd' },
        });
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call_update',
            toolCallId: ' call\n\0id ',
            status: 'completed',
            rawOutput: { stdout: '/tmp' },
        });

        const calls = messages.filter((message) => message.type === 'tool-call');
        const results = messages.filter((message) => message.type === 'tool-result');
        expect(calls).toHaveLength(3);
        expect(new Set(calls.map((call) => call.localId)).size).toBe(1);
        expect(calls.at(-1)).toMatchObject({
            callId: ' call\n\0id ',
            toolName: 'execute',
            args: { command: 'pwd' },
        });
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({
            callId: ' call\n\0id ',
            result: { stdout: '/tmp' },
        });
        expect(results[0]?.localId).not.toBe(calls[0]?.localId);
        expect(runtime.activeCalls()).toEqual([]);
    });

    it.each([
        ['', 'execute'],
        ['other', 'execute'],
        ['unknown', 'execute'],
        ['unknown_tool', 'execute'],
        [' Other ', 'execute'],
        [' UNKNOWN ', 'execute'],
        [' UNKNOWN_TOOL ', 'execute'],
        ['read', 'read'],
    ])('keeps only semantic cached name %j ahead of a later explicit kind', (initialKind, expectedToolName) => {
        const { runtime, messages } = createFixture(
            vi.fn(),
            (baseName) => baseName,
        );
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call',
            toolCallId: 'cached-name',
            title: 'Initial',
            kind: initialKind,
            status: 'pending',
        });
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call_update',
            toolCallId: 'cached-name',
            kind: 'execute',
            status: 'completed',
            rawOutput: { exitCode: 0 },
        });

        expect(runtime.readCall('cached-name')).toMatchObject({
            kind: 'execute',
            toolName: expectedToolName,
        });
        expect(messages.filter((message) => message.type === 'tool-call').at(-1)).toMatchObject({
            toolName: expectedToolName,
        });
        expect(messages.filter((message) => message.type === 'tool-result')).toEqual([
            expect.objectContaining({ toolName: expectedToolName }),
        ]);
    });

    it('preserves pending permission and settles only from provider evidence or turn cancellation before reset', () => {
        vi.useFakeTimers();
        try {
            const { runtime, messages } = createFixture();
            runtime.observePermission({
                toolCallId: 'permission-first',
                toolName: 'execute',
                input: { command: 'sleep 1' },
            });
            expect(runtime.readCall('permission-first')).toMatchObject({
                toolName: 'execute',
                status: 'pending',
                rawInput: { command: 'sleep 1' },
            });
            vi.advanceTimersByTime(180_000);
            expect(messages.filter((message) => message.type === 'tool-result')).toHaveLength(0);

            runtime.markRunningAfterPermission('permission-first');
            vi.advanceTimersByTime(180_000);
            expect(messages.filter((message) => message.type === 'tool-result')).toHaveLength(0);
            expect(runtime.readCall('permission-first')).toMatchObject({ status: 'running' });
            expect(runtime.diagnostics().permissionWaiters).toBe(0);

            runtime.handleRawUpdate({
                sessionUpdate: 'tool_call_update',
                toolCallId: 'permission-first',
                status: 'failed',
                rawOutput: { error: 'provider failure detail' },
            });
            const results = messages.filter((message) => message.type === 'tool-result');
            expect(results).toHaveLength(1);
            expect(results[0]).toMatchObject({
                callId: 'permission-first',
                result: { error: 'provider failure detail' },
            });
            expect(runtime.readCall('permission-first')).toMatchObject({ status: 'failed' });
            expect(runtime.activeCalls()).toEqual([]);

            runtime.handleRawUpdate({
                sessionUpdate: 'tool_call',
                toolCallId: 'unresolved',
                title: 'Plan',
                status: 'pending',
            });
            runtime.terminalizeTurn('cancelled');
            expect(messages.filter((message) => message.type === 'tool-call').at(-1)).toMatchObject({
                callId: 'unresolved',
            });
            expect(runtime.activeCalls()).toEqual([]);
            runtime.reset();
            expect(runtime.diagnostics()).toEqual({
                active: 0,
                tombstones: 0,
                closedTurns: 0,
                permissionWaiters: 0,
                mediaFingerprints: 0,
            });
        } finally {
            vi.useRealTimers();
        }
    });

    it('isolates a reused exact raw id in a later turn', () => {
        const { runtime, messages, setTurnId } = createFixture();
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call', toolCallId: 'same', title: 'First', status: 'completed', rawOutput: 'one',
        });
        const firstLocalId = messages.find((message) => message.type === 'tool-call')?.localId;
        setTurnId('turn-2');
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call', toolCallId: 'same', title: 'Second', status: 'completed', rawOutput: 'two',
        });
        const calls = messages.filter((message) => message.type === 'tool-call');
        expect(calls.at(-1)?.localId).not.toBe(firstLocalId);
    });

    it('revises an older retained call after intervening legacy turns without colliding with the current turn', () => {
        const { runtime, messages, setTurnId } = createFixture();
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call', toolCallId: 'older-turn-call', title: 'Older', kind: 'read', status: 'completed', rawOutput: 'first',
        });
        const olderTurnCall = messages.find(
            (message) => message.type === 'tool-call' && message.callId === 'older-turn-call',
        );
        const olderTurnLocalId = olderTurnCall?.type === 'tool-call' ? olderTurnCall.localId : undefined;
        runtime.terminalizeTurn('completed');

        setTurnId('turn-2');
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call', toolCallId: 'intervening-turn-call', title: 'Intervening', status: 'completed', rawOutput: 'second',
        });
        runtime.terminalizeTurn('completed');

        setTurnId('turn-3');
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call', toolCallId: 'current-turn-call', title: 'Current', status: 'pending',
        });
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call_update',
            toolCallId: 'older-turn-call',
            status: 'completed',
            title: 'Older enriched after intervening turns',
            rawOutput: 'richer',
        });

        const olderCalls = messages.filter(
            (message) => message.type === 'tool-call' && message.callId === 'older-turn-call',
        );
        expect(olderCalls).toHaveLength(2);
        expect(olderCalls[1]).toMatchObject({
            localId: olderTurnLocalId,
            args: { _acp: { title: 'Older enriched after intervening turns' } },
        });
        expect(messages.filter((message) => message.type === 'tool-result').at(-1)).toMatchObject({
            callId: 'older-turn-call',
            result: { output: 'richer', _acp: { kind: 'read' } },
        });
        expect(runtime.readCall('current-turn-call')).toMatchObject({ status: 'pending' });
    });

    it('normalizes legacy output aliases before canonical observation', () => {
        const { runtime, messages } = createFixture();
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call', toolCallId: 'alias', title: 'Fetch', kind: 'read', status: 'pending',
        });
        runtime.observePermission({ toolCallId: 'alias', toolName: 'web_fetch', input: { url: 'https://example.com' } });
        runtime.markRunningAfterPermission('alias');
        runtime.handleRawUpdate({
            sessionUpdate: 'tool_call_update',
            toolCallId: 'alias',
            status: 'completed',
            title: 'web_fetch',
            output: { title: 'Example' },
        });

        expect(messages.filter((message) => message.type === 'tool-result')).toHaveLength(1);
    });
});
