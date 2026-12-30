import { afterEach, describe, expect, it, vi } from 'vitest';

import { createEventsFixture, createPluginContextFixture, createSdkExecFixture, createTerminalHostFixture } from '../../engine.testkit.js';
import { createClaudeAgentSdkTurnOperations } from './session.js';

const PROVIDER_SESSION_ID = '20cfb13d-b6d8-4502-a28a-d54a94962b8c';
const IDLE_MS = 40;

describe('releasing an idle Claude process', () => {
    let close: (() => Promise<void>) | null = null;
    afterEach(async () => { await close?.(); close = null; });

    function openClaude(readIdleReleaseMs?: () => Promise<number | null>, enableSessionResumability = false) {
        const exec = createSdkExecFixture();
        const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, {
            exec: exec.service,
            toolExecution: {
                before: async ({ input }: { input: unknown }) => ({ status: 'continue', input }),
            },
        });
        const operations = createClaudeAgentSdkTurnOperations({
            ctx, directory: '/tmp/claude-project', launchEnv: {}, permissionMode: 'default', happierSessionId: 'claude-idle',
            publishTranscriptMessages: true, enableFileCheckpointing: true, readIdleReleaseMs, enableSessionResumability,
        });
        close = () => operations.disposeProviderSession();
        const emit = (row: Record<string, unknown>) => exec.processes.at(-1)!.emit({ session_id: PROVIDER_SESSION_ID, ...row });
        return {
            exec, operations, emit,
            async turn(rows: ReadonlyArray<Record<string, unknown>> = [], prompt = 'work', publishTurnTerminal = true) {
                await expect(operations.sendProviderTurnPrompt(prompt, undefined, publishTurnTerminal)).resolves.toEqual({ kind: 'accepted' });
                await emit({ type: 'system', subtype: 'init' });
                for (const row of rows) {
                    await emit(row);
                    if (row.type === 'control_request') {
                        await vi.waitFor(() => expect(exec.written).toContainEqual(expect.objectContaining({
                            type: 'control_response',
                            response: expect.objectContaining({
                                request_id: row.request_id, response: expect.objectContaining({ behavior: 'allow' }),
                            }),
                        })));
                    }
                }
                await emit({ type: 'result', subtype: 'success', is_error: false, result: 'Done', queued_turn_count: 0 });
                await operations.waitForProviderTurnCompletion();
                return vi.spyOn(await exec.spawnClient.mock.results.at(-1)!.value, 'dispose');
            },
        };
    }
    const quietPeriod = () => new Promise(resolve => setTimeout(resolve, IDLE_MS * 4));

    it('ends the process after the quiet period and resumes the same conversation with the next message', async () => {
        const claude = openClaude(async () => IDLE_MS);
        const ended = await claude.turn();
        expect(ended).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(ended).toHaveBeenCalled());

        await claude.turn();
        expect(claude.exec.spawnClient).toHaveBeenCalledTimes(2);
        expect(claude.exec.spawnClient.mock.calls[1]![0].launch.args).toEqual(expect.arrayContaining(['--resume', PROVIDER_SESSION_ID]));
    });

    it('keeps a successful Skill with a process-local hook alive between prompts', async () => {
        const claude = openClaude(async () => IDLE_MS);
        const toolUseId = 'toolu_skill_guard';
        const ended = await claude.turn([
            { type: 'assistant', message: { role: 'assistant', content: [
                { type: 'tool_use', id: toolUseId, name: 'Skill', input: { skill: 'local-guard' } },
            ] } },
            { type: 'control_request', request_id: 'skill-permission', request: {
                subtype: 'can_use_tool', tool_name: 'Skill', tool_use_id: toolUseId, input: { skill: 'local-guard' },
                decision_reason: 'This skill has hooks that can run commands for the rest of the session.',
                decision_reason_type: 'other', suppress_always_allow_rule: true,
            } },
            { type: 'user', message: { role: 'user', content: [
                { type: 'tool_result', tool_use_id: toolUseId, content: 'Launching skill: local-guard' },
            ] }, tool_use_result: { success: true, commandName: 'local-guard' } },
        ]);

        await quietPeriod();
        expect(ended).not.toHaveBeenCalled();
        await claude.turn([], 'Run a guarded command');
        expect(claude.exec.spawnClient).toHaveBeenCalledTimes(1);
    });

    it('keeps the conversation available after a first Goal without a resumable transcript', async () => {
        const claude = openClaude(async () => IDLE_MS, true);
        await claude.turn([{ type: 'assistant', message: { role: 'assistant', content: [
            { type: 'text', text: 'Goal set. Keep the tests passing.' },
        ] } }], '/goal Keep the tests passing.', false);

        await quietPeriod();
        await claude.turn([], 'What is the goal?');
        expect(claude.exec.spawnClient).toHaveBeenCalledTimes(1);
    });

    it('publishes a native Goal answer once', async () => {
        const claude = openClaude();
        const text = 'Goal set. Keep the tests passing.';
        const answers: unknown[] = [];
        const unsubscribe = claude.operations.subscribeProviderEvents(event => {
            if (event.kind === 'message-delta' || event.kind === 'transcript-agent-message-committed') {
                answers.push(event);
            }
        });
        try {
            await claude.turn([
                { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } },
                { type: 'assistant', uuid: 'goal-reply', message: { role: 'assistant', content: [{ type: 'text', text }] } },
            ], '/goal Keep the tests passing.', false);
            expect(answers).toEqual([expect.objectContaining({
                kind: 'transcript-agent-message-committed',
                body: expect.objectContaining({ message: text }),
            })]);
        } finally {
            unsubscribe();
        }
    });

    it.each([
        ['nobody chose it', undefined],
        ['it is switched off', async () => null],
    ] as const)('keeps the process when %s', async (_name, readIdleReleaseMs) => {
        const claude = openClaude(readIdleReleaseMs);
        const ended = await claude.turn();
        await quietPeriod();
        expect(ended).not.toHaveBeenCalled();
    });

    it('keeps the process when the person switches it off during the quiet period', async () => {
        const readIdleReleaseMs = vi.fn(async (): Promise<number | null> => null).mockResolvedValueOnce(IDLE_MS);
        const claude = openClaude(readIdleReleaseMs);
        const ended = await claude.turn();
        await quietPeriod();
        expect(readIdleReleaseMs).toHaveBeenCalledTimes(2);
        expect(ended).not.toHaveBeenCalled();
    });

    it('measures the quiet period from the last turn', async () => {
        const claude = openClaude(async () => IDLE_MS * 5);
        await claude.turn();
        await quietPeriod();
        const ended = await claude.turn();
        await new Promise(resolve => setTimeout(resolve, IDLE_MS * 2));
        expect(claude.exec.spawnClient).toHaveBeenCalledTimes(1);
        expect(ended).not.toHaveBeenCalled();
    });

    it('keeps the process while a background task runs and ends it once that has settled', async () => {
        const claude = openClaude(async () => IDLE_MS);
        const ended = await claude.turn([{ type: 'system', subtype: 'task_started', task_id: 'worker', task_type: 'local_agent', is_backgrounded: true }]);
        await quietPeriod();
        expect(ended).not.toHaveBeenCalled();
        await claude.emit({ type: 'system', subtype: 'task_notification', task_id: 'worker', status: 'completed', output_file: '/tmp/out', summary: 'Done' });
        await claude.emit({ type: 'result', subtype: 'success', is_error: false, result: 'Read it', queued_turn_count: 0 });
        await vi.waitFor(() => expect(ended).toHaveBeenCalled());
    });

    it('keeps the process after Claude created a team', async () => {
        const claude = openClaude(async () => IDLE_MS);
        const ended = await claude.turn([{ type: 'assistant', message: { role: 'assistant', content: [
            { type: 'tool_use', id: 'team-1', name: 'TeamCreate', input: { team_name: 'crew' } },
        ] } }]);
        await quietPeriod();
        expect(ended).not.toHaveBeenCalled();
    });

    it('keeps the process while Claude has scheduled its own next step', async () => {
        const claude = openClaude(async () => IDLE_MS);
        await expect(claude.operations.sendProviderTurnPrompt('look again later')).resolves.toEqual({ kind: 'accepted' });
        await claude.emit({ type: 'system', subtype: 'init' });
        const ended = vi.spyOn(await claude.exec.spawnClient.mock.results.at(-1)!.value, 'dispose');
        await claude.exec.emitSessionHook(PROVIDER_SESSION_ID, { hook_event_name: 'Stop',
            session_crons: [{ id: 'cron-1', recurring: true }] });
        await claude.emit({ type: 'result', subtype: 'success', is_error: false, result: 'Later', queued_turn_count: 0 });
        await claude.operations.waitForProviderTurnCompletion();
        await quietPeriod();
        expect(ended).not.toHaveBeenCalled();
    });
});
