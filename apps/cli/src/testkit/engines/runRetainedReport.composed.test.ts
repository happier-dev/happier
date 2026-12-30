import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentExecutionRunConversationRuntimeV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { createFixtureConversationOpener } from '@/testkit/backends/createFixtureConversationOpener';
import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { openSession, startRun } from './host';

it.each([
    { failed: false, immediate: false }, { failed: true, immediate: false },
    { failed: false, immediate: true }, { failed: true, immediate: true },
])('keeps an autonomous report after the answer ($failed failed, $immediate immediate)', async ({ failed, immediate }) => {
    await withCodexEngine(async engine => {
        const { vendor } = engine;
        const run = await startRun(engine, 'Tell me when the tests are done');
        try {
            await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 15_000 });
            const report = 'The tests finished with one failure.';
            const error = { message: 'You have hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' };
            const reportTurn = 'autonomous-report';
            await vendor.say('I will report back.');
            await vendor.finishTurn();
            if (!immediate) expect(await run.outcome()).toMatchObject({ status: 'completed' });
            await vendor.replay([
                { method: 'turn/started', params: { threadId: '$conversation', turn: { id: reportTurn, status: 'inProgress' } } },
                { method: 'item/agentMessage/delta', params: { threadId: '$conversation', turnId: reportTurn, itemId: 'report', delta: report } },
                { method: 'turn/completed', params: { threadId: '$conversation', turn: { id: reportTurn,
                    status: failed ? 'failed' : 'completed', ...(failed ? { error } : {}) } } },
            ]);
            await vi.waitFor(() => expect(run.readRun()).toMatchObject({
                status: 'running', turnInFlight: false,
                ...(failed ? { error: { code: 'usage_limit' } } : {}),
            }));
            const { runId } = run.readRun()!;
            await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state.latestToolResult).toBe(report), { timeout: 15_000 });
            expectReportInTranscript(run.shown(), report);
            await run.send('Please investigate the failure');
            await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 15_000 });
            expect(vendor.prompts[1]!.conversation).toBe(vendor.prompts[0]!.conversation);
            await vendor.say('The failure is in the build step.');
            await vendor.finishTurn();
            expect(await run.outcome()).toMatchObject({ status: 'completed' });
        } finally { await run.dispose(); }
    });
}, 60_000);

it.each([false, true])('shows an immediate Claude background report as its own turn (failed: %s)', async (failed) => {
    await withClaudeEngine(async engine => {
        const { vendor } = engine;
        const run = await startRun(engine, 'Tell me when the tests are done');
        const report = 'The tests finished with one failure.';
        try {
            await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 15_000 });
            const emit = (...rows: ReadonlyArray<Record<string, unknown>>) =>
                vendor.replay(rows.map(row => ({ session_id: '$conversation', ...row })));
            await emit(
                { type: 'assistant', message: { role: 'assistant', content: [
                    { type: 'tool_use', id: 'toolu_tests', name: 'Bash', input: { command: 'run-tests', run_in_background: true } },
                ] } },
                { type: 'system', subtype: 'task_started', task_id: 'tests', tool_use_id: 'toolu_tests', task_type: 'local_bash' },
                { type: 'user', message: { role: 'user', content: [
                    { type: 'tool_result', tool_use_id: 'toolu_tests', content: 'Running in background.' },
                ] } },
            );
            await vendor.say('I will report back.');
            await vendor.finishTurn();
            await emit({ type: 'system', subtype: 'task_notification', task_id: 'tests', tool_use_id: 'toolu_tests', status: 'completed' });
            await vendor.say(report);
            if (failed) await emit({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Overloaded'] });
            else await vendor.finishTurn();

            const { runId } = run.readRun()!;
            await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({
                status: 'running', latestToolResult: report,
                ...(failed ? { error: { code: 'claude_error_during_execution' } } : {}),
            }));
            expectReportInTranscript(run.shown(), report);
        } finally { await run.dispose(); }
    });
}, 60_000);

it.each(['Session', 'detached kept Run'] as const)('shows a rejected background report after the %s is idle', async surface => {
    await withClaudeEngine(async engine => {
        const { vendor } = engine;
        const run = surface === 'Session' ? null : await startRun(engine, 'Tell me when the tests are done');
        const conversation = run ?? await openSession(engine, 'Tell me when the tests are done');
        const reason = 'The provider could not process the background report.';
        const emit = (...rows: ReadonlyArray<Record<string, unknown>>) =>
            vendor.replay(rows.map(row => ({ session_id: '$conversation', ...row })));
        try {
            await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 15_000 });
            await emit(
                { type: 'assistant', message: { role: 'assistant', content: [
                    { type: 'tool_use', id: 'toolu_tests', name: 'Bash', input: { command: 'run-tests', run_in_background: true } },
                ] } },
                { type: 'system', subtype: 'task_started', task_id: 'tests', tool_use_id: 'toolu_tests', task_type: 'local_bash' },
                { type: 'user', message: { role: 'user', content: [
                    { type: 'tool_result', tool_use_id: 'toolu_tests', content: 'Running in background.' },
                ] } },
            );
            await vendor.say('I will report back.');
            await vendor.finishTurn();
            expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
            await vi.waitFor(() => expect(conversation.working).toBe(false));

            const refusal = { api_error_status: 400, api_error_type: 'invalid_request_error' };
            await emit(
                { type: 'system', subtype: 'task_notification', task_id: 'tests', tool_use_id: 'toolu_tests', status: 'completed' },
                { ...refusal, type: 'assistant', error: 'invalid_request', is_api_error_message: true, parent_tool_use_id: null,
                    message: { role: 'assistant', content: [{ type: 'text', text: `API Error: 400 ${reason}` }] } },
                { ...refusal, type: 'result', subtype: 'success', is_error: true, result: `API Error: 400 ${reason}` },
            );
            if (run) {
                await vi.waitFor(async () => expect(await run.readRunResponse()).toMatchObject({
                    run: { status: 'running', turnInFlight: false, inputTurns: { last: {
                        state: 'failed', error: { message: expect.stringContaining(reason) },
                    } } },
                }));
            } else {
                expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining(reason) });
                expect(conversation.readAppTranscriptSources().rows).toContainEqual(expect.objectContaining({
                    content: expect.arrayContaining([expect.objectContaining({ type: 'text', text: expect.stringContaining(reason) })]),
                }));
            }

            await conversation.send('Please investigate the failure');
            await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 15_000 });
            expect(vendor.prompts[1]?.conversation).toBe(vendor.prompts[0]?.conversation);
            await vendor.say('I have the results now.');
            await vendor.finishTurn();
            expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
            if (run) expect(run.readRun()?.inputTurns?.last?.result).toEqual({ kind: 'text', value: 'I have the results now.' });
            else expect(conversation.shown()).toContain('I have the results now.');
        } finally { await conversation.dispose(); }
    });
}, 60_000);

function expectReportInTranscript(shown: string, report: string): void {
    const [transcript] = JSON.parse(shown) as [Array<[string, { type: string; message?: string }, { meta?: { runtimeTurnId?: string } }?]>];
    const answerIndex = transcript.findIndex(([, event]) => event.type === 'message' && event.message === 'I will report back.');
    const reportIndex = transcript.findIndex(([, event]) => event.type === 'message' && event.message === report);
    expect(answerIndex).toBeGreaterThanOrEqual(0);
    expect(reportIndex).toBeGreaterThan(answerIndex);
    expect(transcript[answerIndex]?.[2]?.meta?.runtimeTurnId).toBeTruthy();
    expect(transcript[reportIndex]?.[2]?.meta?.runtimeTurnId).toBeTruthy();
    expect(transcript[reportIndex]?.[2]?.meta?.runtimeTurnId).not.toBe(transcript[answerIndex]?.[2]?.meta?.runtimeTurnId);
}

it('keeps an autonomous report of a detached Run before taking another message', async () => {
    const home = mkdtempSync(join(tmpdir(), 'happier-run-report-'));
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    reloadConfiguration();
    try {
        await withCodexEngine(async engine => {
            type Listener = Parameters<AgentExecutionRunConversationRuntimeV1['watch']>[0];
            let observer: Listener | undefined;
            const emit: Listener = event => {
                if (!observer) throw new Error('The host has not opened the provider conversation');
                observer(event);
            };
            const inputReceived = Promise.withResolvers<string>();
            const open = createFixtureConversationOpener(() => ({
                watch(listener) {
                    observer = listener;
                    return { dispose() { observer = undefined; } };
                },
                async send(request) {
                    const { turnId } = request.delivery;
                    emit({ kind: 'input-accepted', delivery: { kind: 'newTurn', turnId }, inputIds: request.inputIds });
                    emit({ kind: 'provider-session-id', providerSessionId: 'native-report-thread' });
                    emit({ kind: 'turn-start', turnId, startedBy: 'host' });
                    inputReceived.resolve(turnId);
                    if (request.inputIds[0] !== 'input-1') {
                        emit({ kind: 'message-delta', turnId, channel: 'assistant', text: 'I can investigate the failure.' });
                        emit({ kind: 'turn-complete', turnId });
                    }
                    return { status: 'admitted' };
                },
                dispose() {},
            }));
            const run = await startRun({ ...engine, runtime: { ...engine.runtime, sessions: { open } } }, 'Tell me when the tests are done');
            try {
                const firstTurn = await inputReceived.promise;
                emit({ kind: 'message-delta', turnId: firstTurn, channel: 'assistant', text: 'I will report back.' });
                emit({ kind: 'turn-complete', turnId: firstTurn });
                expect(await run.outcome()).toMatchObject({ status: 'completed' });

                const turnId = 'background-report';
                emit({ kind: 'turn-start', turnId, startedBy: 'provider' });
                emit({ kind: 'tool-call', turnId, toolCallId: 'read-tests', toolName: 'Read', input: { path: 'test-results.txt' } });
                emit({ kind: 'tool-result', turnId, toolCallId: 'read-tests', output: { failed: 1 } });
                const report = 'The tests finished with one failure.';
                emit({ kind: 'message-delta', turnId, channel: 'assistant', text: report });
                emit({ kind: 'turn-complete', turnId });

                const { runId } = run.readRun()!;
                await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({
                    status: 'running', latestToolResult: report,
                }));
                await run.send('Please investigate the failure');
                expect(await run.outcome()).toMatchObject({ status: 'completed' });
                await vi.waitFor(async () => expect((await readRetainedExecutionRunRecord(runId))?.state.latestToolResult)
                    .toBe('I can investigate the failure.'));
            } finally {
                await run.dispose();
            }
        });
    } finally {
        vi.unstubAllEnvs();
        reloadConfiguration();
        rmSync(home, { recursive: true, force: true });
    }
});

it.each([
    { action: 'let the report finish', cancel: false },
    { action: 'stop and send during the report', cancel: true },
])('can $action before the Agent takes an already dispatched input', async ({ cancel }) => {
    const home = mkdtempSync(join(tmpdir(), 'happier-run-report-'));
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    reloadConfiguration();
    try {
        await withCodexEngine(async engine => {
            type Listener = Parameters<AgentExecutionRunConversationRuntimeV1['watch']>[0];
            type Request = Parameters<AgentExecutionRunConversationRuntimeV1['send']>[0];
            let observer: Listener | undefined;
            const emit: Listener = event => {
                if (!observer) throw new Error('The host has not opened the provider conversation');
                observer(event);
            };
            const prompts: Request[] = [];
            const cancelled: string[] = [];
            const reportTurnId = 'provider-report';
            const answer = (request: Request, text: string) => {
                const { turnId } = request.delivery;
                emit({ kind: 'input-accepted', delivery: { kind: 'newTurn', turnId }, inputIds: request.inputIds });
                emit({ kind: 'turn-start', turnId, startedBy: 'host' });
                emit({ kind: 'message-delta', turnId, channel: 'assistant', text });
                emit({ kind: 'turn-complete', turnId });
            };
            const open = createFixtureConversationOpener(() => ({
                watch(listener) {
                    observer = listener;
                    return { dispose() { observer = undefined; } };
                },
                async send(request) {
                    prompts.push(request);
                    if (prompts.length === 1) emit({ kind: 'provider-session-id', providerSessionId: 'native-report-thread' });
                    return { status: 'admitted' };
                },
                async cancel({ turnId }) {
                    cancelled.push(turnId);
                    emit({ kind: 'turn-cancelled', turnId, cause: 'user' });
                    return { status: 'requested', turnId };
                },
                dispose() {},
            }));
            const run = await startRun({ ...engine, runtime: { ...engine.runtime, sessions: { open } } }, 'Tell me when the tests are done');
            try {
                await vi.waitFor(() => expect(prompts).toHaveLength(1), { timeout: 15_000 });
                answer(prompts[0]!, 'I will report back.');
                expect(await run.outcome()).toMatchObject({ status: 'completed' });

                await run.send('Please investigate the failure');
                expect(prompts).toHaveLength(2);
                const pending = prompts[1]!;
                expect(pending.inputIds).toEqual(['input-2']);
                expect(run.working).toBe(true);

                const report = 'The tests finished with one failure.';
                emit({ kind: 'turn-start', turnId: reportTurnId, startedBy: 'provider' });
                emit({ kind: 'message-delta', turnId: reportTurnId, channel: 'assistant', text: report });

                if (cancel) {
                    const replacement = run.sendWhileBusy('Check the build instead', 'stop and send');
                    await Promise.all([
                        replacement,
                        vi.waitFor(() => expect(prompts).toHaveLength(3), { timeout: 15_000 }),
                    ]);
                    expect(cancelled).toEqual([reportTurnId]);
                } else {
                    emit({ kind: 'turn-complete', turnId: reportTurnId });
                }

                const { runId } = run.readRun()!;
                const expectStoredAnswer = (text: string) => vi.waitFor(async () =>
                    expect((await readRetainedExecutionRunRecord(runId))?.state.latestToolResult).toBe(text), { timeout: 15_000 });
                if (!cancel) {
                    await expectStoredAnswer(report);
                    expectReportInTranscript(run.shown(), report);
                }

                const text = cancel ? 'The build is healthy.' : 'The failure is in the build step.';
                const next = cancel ? prompts[2]! : pending;
                answer(next, text);
                await expectStoredAnswer(text);
                expect(run.readRun()?.inputTurns?.last).toMatchObject({
                    inputIds: next.inputIds,
                    state: 'completed',
                    result: { kind: 'text', value: text },
                });
            } finally {
                await run.dispose();
            }
        });
    } finally {
        vi.unstubAllEnvs();
        reloadConfiguration();
        rmSync(home, { recursive: true, force: true });
    }
}, 60_000);
