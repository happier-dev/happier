import { describe, expect, it, vi } from 'vitest';

import type { AgentSessionRuntimeContext, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { createClaudeNativeSessionRuntimeFromOperations } from '../../nativeRuntime.js';
import { createEventsFixture, createPluginContextFixture, createSdkExecFixture, createTerminalHostFixture } from '../../engine.testkit.js';
import { createClaudeAgentSdkTurnOperations } from './session.js';

describe('Claude results after reopening', () => {
    it.each(['background', 'user'] as const)('settles an empty zero-turn result according to its %s origin', async (origin) => {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
        const providerSessionId = '20cfb13d-b6d8-4502-a28a-d54a94962b8c';
        const sessionId = 'claude-reopened';
        const turnId = 'new-turn';
        const directory = '/tmp/claude-project';
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory, launchEnv: {}, permissionMode: 'default', happierSessionId: sessionId,
            initialProviderSessionId: providerSessionId, publishTranscriptMessages: true,
        });
        const runtime = createClaudeNativeSessionRuntimeFromOperations(
            operations, { kind: 'resume', sessionId, providerSessionId, cwd: directory },
            { services: { exec: exec.service, logger: ctx.logger }, session: { services: {
                activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
                models: { bind: () => ({ dispose() {} }) },
            } } } as unknown as AgentSessionRuntimeContext,
        );
        const events: AgentSessionRuntimeEvent[] = [];
        const subscription = runtime.watch(event => events.push(event));
        const turnEnds = () => events.filter(event => event.kind === 'turn-complete' || event.kind === 'turn-failed');
        try {
            await expect(runtime.send({ inputIds: ['new-input'], input: { text: 'continue' },
                delivery: { kind: 'newTurn', turnId } })).resolves.toEqual({ status: 'admitted' });
            await exec.emit({ type: 'system', subtype: 'task_notification', task_id: 'old-background-task',
                status: 'stopped', session_id: providerSessionId, uuid: 'old-notification' });
            await exec.emit({ type: 'system', subtype: 'init', session_id: providerSessionId });
            await exec.emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: '',
                session_id: providerSessionId, queued_turn_count: 0,
                ...(origin === 'background' ? { origin: { kind: 'task-notification' } } : {}) });

            if (origin === 'background') {
                await exec.emit({ type: 'assistant', uuid: 'the-real-answer', session_id: providerSessionId,
                    message: { role: 'assistant', content: [{ type: 'text', text: 'The new answer.' }] } });
                await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
                    kind: 'transcript-message-committed', role: 'assistant', text: 'The new answer.',
                })));
                expect(turnEnds()).toEqual([]);
                await exec.emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 1,
                    result: 'The new answer.', session_id: providerSessionId, queued_turn_count: 0 });
            }
            await vi.waitFor(() => expect(turnEnds()).toEqual([expect.objectContaining({ kind: 'turn-complete', turnId })]));
        } finally { subscription.dispose(); await runtime.dispose(); }
    });
});

/** One open Session, fed with the rows Claude Code 2.1.353 writes on stdout. */
function openClaude(options: Readonly<{ enableSessionWorkState?: boolean }> = {}) {
    const exec = createSdkExecFixture({ providerExitOwnership: 'direct', acknowledgePrompts: false });
    const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service });
    const sessionId = 'claude-background';
    const operations = createClaudeAgentSdkTurnOperations({
        ctx, directory: '/tmp/claude-project', launchEnv: {}, permissionMode: 'default', happierSessionId: sessionId, publishTranscriptMessages: true, ...options,
    });
    const runtime = createClaudeNativeSessionRuntimeFromOperations(operations, { kind: 'create', sessionId, cwd: '/tmp/claude-project' },
        { services: { exec: exec.service, logger: ctx.logger }, session: { services: {
            activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
            models: { bind: () => ({ dispose() {} }) },
        } } } as unknown as AgentSessionRuntimeContext);
    const events: AgentSessionRuntimeEvent[] = [];
    const subscription = runtime.watch(event => events.push(event));
    const emit = (row: Record<string, unknown>) => exec.emit({ session_id: '20cfb13d-b6d8-4502-a28a-d54a94962b8c', ...row });
    const message = (content: Record<string, unknown>) => emit({ type: 'assistant', message: { role: 'assistant', content: [content] } });
    const claude = {
        exec, emit, operations, events,
        send: (turnId: string) => runtime.send({ inputIds: [`${turnId}-input`], input: { text: turnId }, delivery: { kind: 'newTurn', turnId } }),
        steer: (turnId: string) => runtime.send({ inputIds: [`${turnId}-steer`], input: { text: `${turnId} steer` }, delivery: { kind: 'steer', turnId } }),
        says: (text: string) => message({ type: 'text', text }),
        ends: () => emit({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: '', queued_turn_count: 0 }),
        startsCommand: async (taskId: string) => {
            await message({ type: 'tool_use', id: `toolu_${taskId}`, name: 'Bash', input: { command: 'sleep 20', run_in_background: true } });
            await emit({ type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: `toolu_${taskId}`, task_type: 'local_bash' });
            await emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${taskId}`, content: 'Running in background.' }] } });
        },
        commandEnds: (taskId: string, status = 'completed') => emit({ type: 'system', subtype: 'task_notification', task_id: taskId, tool_use_id: `toolu_${taskId}`, status }),
        /** Claude reaches the newest message it was sent. */
        reachesMessage: async (state: 'started' | 'cancelled' = 'started') => {
            const sent = exec.written.filter(value => (value as { type?: string }).type === 'user').at(-1) as { uuid: string };
            await emit({ type: 'command_lifecycle', state, command_uuid: sent.uuid });
        },
        hasSent: (messages: number) => vi.waitFor(() => expect(exec.written.filter(value => (value as { type?: string }).type === 'user')).toHaveLength(messages)),
        turnStarts: () => events.filter(event => event.kind === 'turn-start'),
        /** What each turn says and how it ends, in the order the host receives it. */
        story: () => events.flatMap(event => event.kind === 'transcript-message-committed' && event.role === 'assistant' ? [`${event.turnId}: ${event.text}`]
            : event.kind === 'turn-complete' || event.kind === 'turn-cancelled' || event.kind === 'turn-failed' ? [`${event.turnId}: ${event.kind}`] : []),
        dispose: async () => { subscription.dispose(); await runtime.dispose(); },
    };
    return claude;
}

/** A turn that leaves this command running. */
async function runTurnWithCommand(claude: ReturnType<typeof openClaude>, turnId: string, taskId: string): Promise<void> {
    const prompts = claude.exec.written.filter(value => (value as { type?: string }).type === 'user').length;
    const sent = claude.send(turnId);
    await claude.emit({ type: 'system', subtype: 'init' });
    await claude.hasSent(prompts + 1);
    await claude.reachesMessage();
    await sent;
    await claude.startsCommand(taskId);
    await claude.ends();
    await vi.waitFor(() => expect(claude.story()).toContain(`${turnId}: turn-complete`));
}

describe('Claude answers the end of its own background work', () => {
    it('keeps the person’s turn open across results Claude attributes to other work', async () => {
        const claude = openClaude();
        // The recorded Claude Code background wake and peer turns finish without
        // a user message UUID, even when the reported queue count is zero.
        const otherResult = (kind: 'task-notification' | 'peer') => claude.emit({
            type: 'result', subtype: 'success', is_error: false, num_turns: 1,
            result: 'Other work finished.', queued_turn_count: 0, origin: { kind },
        });
        try {
            const sent = claude.send('person-turn');
            await claude.emit({ type: 'system', subtype: 'init' });
            await claude.hasSent(1);
            await otherResult('task-notification');
            await claude.reachesMessage();
            await expect(sent).resolves.toEqual({ status: 'admitted' });
            await otherResult('peer');
            await claude.says('The person’s answer.');
            await claude.ends();
            await vi.waitFor(() => expect(claude.story().slice(-2)).toEqual([
                'person-turn: The person’s answer.', 'person-turn: turn-complete',
            ]));

            await otherResult('task-notification');
            const next = claude.send('next-turn');
            await claude.hasSent(2);
            await claude.reachesMessage();
            await expect(next).resolves.toEqual({ status: 'admitted' });
            await claude.says('The next answer.');
            await claude.ends();
            await vi.waitFor(() => expect(claude.story().slice(-2)).toEqual([
                'next-turn: The next answer.', 'next-turn: turn-complete',
            ]));
            expect(claude.story().filter(line => line.endsWith(': turn-complete'))).toEqual([
                'person-turn: turn-complete', 'next-turn: turn-complete',
            ]);
        } finally { await claude.dispose(); }
    });

    it('finishes its own turn before the turn of a message that came in meanwhile', async () => {
        const claude = openClaude();
        try {
            await runTurnWithCommand(claude, 'turn-a', 'command-a');
            await claude.commandEnds('command-a');
            const sent = claude.send('turn-b');
            await claude.hasSent(2);
            await claude.says('The command finished.');
            await claude.ends();
            await claude.reachesMessage();
            await expect(sent).resolves.toEqual({ status: 'admitted' });
            await claude.says('The answer.');
            await claude.ends();
            await vi.waitFor(() => expect(claude.story()).toContain('turn-b: turn-complete'));

            expect(claude.turnStarts()).toEqual([
                expect.objectContaining({ turnId: 'turn-a', startedBy: 'host' }),
                expect.objectContaining({ startedBy: 'provider', causedByTurnId: 'turn-a' }),
                expect.objectContaining({ turnId: 'turn-b', startedBy: 'host' }),
            ]);
            const own = claude.turnStarts()[1] as { turnId: string };
            expect(claude.story()).toEqual(['turn-a: turn-complete', `${own.turnId}: The command finished.`, `${own.turnId}: turn-complete`,
                'turn-b: The answer.', 'turn-b: turn-complete']);
            expect(claude.exec.spawnClient).toHaveBeenCalledTimes(1);
        } finally { await claude.dispose(); }
    });

    it.each([
        { how: 'told to the running turn', status: 'completed', during: true },
        { how: 'stopped by somebody', status: 'stopped', during: false },
    ])('opens no turn of its own for a command $how', async ({ status, during }) => {
        const claude = openClaude();
        try {
            await runTurnWithCommand(claude, 'turn-a', 'command-a');
            if (!during) await claude.commandEnds('command-a', status);
            const sent = claude.send('turn-b');
            await claude.hasSent(2);
            await claude.reachesMessage();
            await expect(sent).resolves.toEqual({ status: 'admitted' });
            if (during) {
                await claude.commandEnds('command-a', status);
                await claude.emit({ type: 'user', isReplay: true, origin: { kind: 'task-notification' }, message: { role: 'user',
                    content: '<task-notification><task-id>command-a</task-id><status>completed</status></task-notification>' } });
            }
            await claude.says('The answer.');
            await claude.ends();
            await vi.waitFor(() => expect(claude.story()).toEqual(['turn-a: turn-complete', 'turn-b: The answer.', 'turn-b: turn-complete']));
            expect(claude.turnStarts()).toHaveLength(2);
            expect(claude.exec.spawnClient).toHaveBeenCalledTimes(1);
        } finally { await claude.dispose(); }
    });

    it('names no turn when it answers commands of two turns at once', async () => {
        const claude = openClaude();
        try {
            await runTurnWithCommand(claude, 'turn-a', 'command-a');
            await runTurnWithCommand(claude, 'turn-b', 'command-b');
            await claude.commandEnds('command-a');
            await claude.commandEnds('command-b');
            await claude.says('Both commands finished.');
            await vi.waitFor(() => expect(claude.turnStarts()).toHaveLength(3));
            expect(claude.turnStarts()[2]).toMatchObject({ startedBy: 'provider' });
            expect(claude.turnStarts()[2]).not.toHaveProperty('causedByTurnId');
        } finally { await claude.dispose(); }
    });

    it('stops its own turn and takes the next message in the same process', async () => {
        const claude = openClaude();
        try {
            await runTurnWithCommand(claude, 'turn-a', 'command-a');
            await claude.commandEnds('command-a');
            await claude.says('The command finished.');
            await vi.waitFor(() => expect(claude.turnStarts()).toHaveLength(2));
            const own = claude.turnStarts()[1] as { turnId: string };
            await claude.operations.cancelProviderTurn(own.turnId);
            await vi.waitFor(() => expect(claude.story()).toContain(`${own.turnId}: turn-cancelled`));
            await claude.emit({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Interrupted'] });
            const sent = claude.send('turn-b');
            await claude.hasSent(2);
            await claude.reachesMessage();
            await expect(sent).resolves.toEqual({ status: 'admitted' });
            await claude.says('The answer.');
            await claude.ends();
            await vi.waitFor(() => expect(claude.story().slice(-2)).toEqual(['turn-b: The answer.', 'turn-b: turn-complete']));
            expect(claude.exec.spawnClient).toHaveBeenCalledTimes(1);
        } finally { await claude.dispose(); }
    });

    it('stops a message that Claude has not reached yet', async () => {
        const claude = openClaude();
        try {
            await runTurnWithCommand(claude, 'turn-a', 'command-a');
            const sent = claude.send('turn-b');
            await claude.hasSent(2);
            await claude.operations.cancelProviderTurn('turn-b');
            await claude.reachesMessage();
            await expect(sent).resolves.toEqual({ status: 'admitted' });
            await vi.waitFor(() => expect(claude.story()).toContain('turn-b: turn-cancelled'));
            expect(claude.exec.written).toContainEqual(expect.objectContaining({ request: expect.objectContaining({ subtype: 'interrupt' }) }));
        } finally { await claude.dispose(); }
    });

    /** The Agent a turn stays open for, as Claude writes it. */
    const launchesAgent = async (claude: ReturnType<typeof openClaude>, taskId: string) => {
        await claude.emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `toolu_${taskId}`, name: 'Agent', input: { description: 'Look', prompt: 'Look', run_in_background: true } }] } });
        await claude.emit({ type: 'system', subtype: 'task_started', task_id: taskId, tool_use_id: `toolu_${taskId}`, task_type: 'local_agent' });
        await claude.emit({ type: 'user', tool_use_result: { isAsync: true, status: 'async_launched', agentId: taskId },
            message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `toolu_${taskId}`, content: `Async agent launched successfully.\nagentId: ${taskId}` }] } });
    };

    it.each([
        { ends: 'agent-b', who: 'its own Agent' },
        { ends: 'command-a', who: 'a command of another turn' },
        { ends: null, who: 'something it can\'t name' },
    ])('answers $who during a turn kept open for an Agent in the turn it belongs to', async ({ ends }) => {
        const claude = openClaude({ enableSessionWorkState: true });
        try {
            await runTurnWithCommand(claude, 'turn-a', 'command-a');
            const sent = claude.send('turn-b');
            await claude.hasSent(2);
            await claude.reachesMessage();
            await expect(sent).resolves.toEqual({ status: 'admitted' });
            await claude.emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_skill', name: 'Skill', input: { skill: 'happier:review' } }] } });
            await launchesAgent(claude, 'agent-b');
            await claude.says('The Agent works.');
            await claude.ends();
            if (ends) await claude.commandEnds(ends);
            await claude.emit({ type: 'system', subtype: 'init' });
            await claude.says('It finished.');
            await vi.waitFor(() => expect(claude.story().some(line => line.endsWith(': It finished.'))).toBe(true));
            if (ends === 'agent-b') {
                expect(claude.story()).toContain('turn-b: It finished.');
                expect(claude.turnStarts()).toHaveLength(2);
                return;
            }
            expect(claude.turnStarts()[2]).toMatchObject({ startedBy: 'provider' });
            expect((claude.turnStarts()[2] as { causedByTurnId?: string }).causedByTurnId).toBe(ends ? 'turn-a' : undefined);
            const own = claude.turnStarts()[2] as { turnId: string };
            expect(claude.story().slice(-3)).toEqual(['turn-b: The Agent works.', 'turn-b: turn-complete', `${own.turnId}: It finished.`]);
            expect(claude.events).toContainEqual(expect.objectContaining({ kind: 'skill-usage', turnId: 'turn-b', skills: [{ name: 'happier:review' }] }));
        } finally { await claude.dispose(); }
    });

    it('keeps an answer it can\'t name out of a turn that still waits for one of two Agents', async () => {
        const claude = openClaude({ enableSessionWorkState: true });
        try {
            await runTurnWithCommand(claude, 'turn-a', 'command-a');
            const sent = claude.send('turn-b');
            await claude.hasSent(2);
            await claude.reachesMessage();
            await sent;
            await launchesAgent(claude, 'agent-b');
            await launchesAgent(claude, 'agent-c');
            await claude.says('The Agents work.');
            await claude.ends();
            await claude.commandEnds('agent-b', 'stopped');
            await claude.emit({ type: 'system', subtype: 'init' });
            await claude.says('Something else.');
            await vi.waitFor(() => expect(claude.story().some(line => line.endsWith(': Something else.'))).toBe(true));
            expect(claude.story()).not.toContain('turn-b: Something else.');
        } finally { await claude.dispose(); }
    });

    it.each(['in its first answer', 'while it answers its command'] as const)('ends the turn whose Agent finishes while Claude works %s', async (when) => {
        const claude = openClaude({ enableSessionWorkState: true });
        try {
            const sent = claude.send('turn-b');
            await claude.emit({ type: 'system', subtype: 'init' });
            await claude.hasSent(1);
            await claude.reachesMessage();
            await sent;
            await launchesAgent(claude, 'agent-b');
            if (when === 'while it answers its command') {
                await claude.startsCommand('command-b');
                await claude.says('Both work.');
                await claude.ends();
                await claude.commandEnds('command-b');
                await claude.emit({ type: 'system', subtype: 'init' });
                await claude.says('The command finished.');
            }
            await claude.commandEnds('agent-b');
            await claude.emit({ type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user',
                content: '<task-notification>\n<task-id>agent-b</task-id>\n<status>completed</status>\n</task-notification>' } });
            await claude.says('All done.');
            expect(claude.story()).not.toContain('turn-b: turn-complete');
            await claude.ends();
            await vi.waitFor(() => expect(claude.story().slice(-2)).toEqual(['turn-b: All done.', 'turn-b: turn-complete']));
            expect(claude.turnStarts()).toHaveLength(1);
        } finally { await claude.dispose(); }
    });

    it.each(['reads', 'never reads because of Stop'] as const)('ends a turn kept open for an Agent before the turn of other work, also while a message goes into it that Claude %s', async (what) => {
        const claude = openClaude({ enableSessionWorkState: true });
        try {
            await runTurnWithCommand(claude, 'turn-a', 'command-a');
            const sent = claude.send('turn-b');
            await claude.hasSent(2);
            await claude.reachesMessage();
            await sent;
            await launchesAgent(claude, 'agent-b');
            await claude.says('The Agent works.');
            await claude.ends();
            await claude.commandEnds('command-a');
            const steered = claude.steer('turn-b');
            await claude.hasSent(3);
            await claude.emit({ type: 'system', subtype: 'init' });
            await claude.says('The command finished.');
            // The host knows whose turn runs before Claude reaches the message.
            await vi.waitFor(() => expect(claude.turnStarts()).toHaveLength(3));
            const own = claude.turnStarts()[2] as { turnId: string };
            if (what === 'never reads because of Stop') {
                await claude.operations.cancelProviderTurn(own.turnId);
                await claude.reachesMessage('cancelled');
                await expect(steered).resolves.toMatchObject({ status: 'rejected', retryable: false, diagnostic: { code: 'input_stopped_before_read' } });
                expect(claude.events.filter(event => event.kind === 'input-accepted' && event.inputIds[0] === 'turn-b-steer')).toEqual([]);
                return;
            }
            await claude.reachesMessage();
            await expect(steered).resolves.toEqual({ status: 'admitted' });
            const kinds = claude.events.filter(event => 'turnId' in event && (event.kind === 'turn-start' || event.kind === 'turn-complete')).map(event => event.kind);
            expect(kinds).toEqual(['turn-start', 'turn-complete', 'turn-start', 'turn-complete', 'turn-start']);
            await claude.says('The answer to both.');
            await vi.waitFor(() => expect(claude.story().slice(-2)).toEqual([`${own.turnId}: The command finished.`, `${own.turnId}: The answer to both.`]));
        } finally { await claude.dispose(); }
    });

    it.each(['a setting that changed before its own turn', 'a changed setting', 'a failure of its own turn', 'a failure Claude says twice'] as const)('still reaches the waiting message after %s', async (what) => {
        const claude = openClaude();
        try {
            await runTurnWithCommand(claude, 'turn-a', 'command-a');
            await claude.commandEnds('command-a');
            const sent = claude.send('turn-b');
            await claude.hasSent(2);
            if (what === 'a setting that changed before its own turn') await claude.operations.updateProviderConfiguration({ fallbackModel: 'claude-sonnet-4-6' });
            await claude.says('The command finished.');
            await vi.waitFor(() => expect(claude.turnStarts()).toHaveLength(2));
            if (what === 'a changed setting') await claude.operations.updateProviderConfiguration({ fallbackModel: 'claude-sonnet-4-6' });
            if (what === 'a failure Claude says twice') await claude.emit({ type: 'assistant', error: 'server_error', message: { role: 'assistant', content: [{ type: 'text', text: 'API Error: 500' }] } });
            if (!what.startsWith('a failure')) await claude.ends();
            else await claude.emit({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Overloaded'] });
            await claude.reachesMessage();
            await expect(sent).resolves.toEqual({ status: 'admitted' });
            await claude.says('The answer.');
            await claude.ends();
            await vi.waitFor(() => expect(claude.story().slice(-2)).toEqual(['turn-b: The answer.', 'turn-b: turn-complete']));
            expect(claude.turnStarts()).toHaveLength(3);
        } finally { await claude.dispose(); }
    });

    it('keeps the process of a command that still runs when another one was stopped and a setting changes', async () => {
        const claude = openClaude();
        try {
            await runTurnWithCommand(claude, 'turn-a', 'command-a');
            await runTurnWithCommand(claude, 'turn-b', 'command-b');
            const disposed = vi.spyOn(await claude.exec.spawnClient.mock.results[0]!.value, 'dispose');
            const stopping = claude.operations.cancelProviderTurn();
            const stop = await vi.waitFor(() => {
                const request = claude.exec.written.find(value => (value as { request?: { subtype?: string } }).request?.subtype === 'stop_task');
                expect(request).toBeDefined();
                return request as { request_id: string; request: { task_id: string } };
            });
            await claude.emit({ type: 'control_response', response: { subtype: 'success', request_id: stop.request_id, response: {} } });
            await stopping;
            await claude.commandEnds(stop.request.task_id, 'stopped');
            await expect(claude.operations.updateProviderConfiguration({ workspaceWrites: 'deny' })).resolves.toMatchObject({ status: 'requires_restart' });
            await claude.operations.updateProviderConfiguration({ fallbackModel: 'claude-sonnet-4-6' });
            expect(disposed).not.toHaveBeenCalled();
            await expect(claude.operations.updateProviderConfiguration({ workspaceWrites: 'deny' })).resolves.toMatchObject({ status: 'requires_restart' });
            await claude.commandEnds(stop.request.task_id === 'command-a' ? 'command-b' : 'command-a');
            await vi.waitFor(() => expect(disposed).toHaveBeenCalled());
        } finally { await claude.dispose(); }
    });

    it('keeps the registration of a command its own turn starts when the waiting message is refused', async () => {
        const claude = openClaude();
        try {
            await runTurnWithCommand(claude, 'turn-a', 'command-a');
            await claude.commandEnds('command-a');
            const sent = claude.send('turn-b');
            await claude.hasSent(2);
            await claude.says('The command finished.');
            await vi.waitFor(() => expect(claude.turnStarts()).toHaveLength(2));
            const own = claude.turnStarts()[1] as { turnId: string };
            await claude.startsCommand('command-own');
            await vi.waitFor(() => expect(claude.events).toContainEqual(expect.objectContaining({
                kind: 'provider-continuation-registered', continuationId: 'command-own', parentTurnId: own.turnId })));
            expect(claude.events.some(event => event.kind === 'input-accepted' && event.delivery.turnId === 'turn-b')).toBe(false);
            await claude.dispose();
            await sent;
        } finally { await claude.dispose(); }
    });
});
