import type {
    ExecService,
    PluginProcessHandle,
    PluginProcessOutput,
    PluginProcessResult,
} from '@happier-dev/plugin-sdk/exec';
import { describe, expect, it, vi } from 'vitest';

import { createKiloCloudCli } from './cloudCli.js';

const cloudAgentSessionId = 'agent_b2c0f838-68cf-4e31-b89c-38ad469e8201';
const initialMessageId = 'msg_000000000001abcdefghijklmn';
const nextMessageId = 'msg_000000000002abcdefghijklmn';
const encode = (text: string) => new TextEncoder().encode(text);

function output(value: unknown, exitCode: number): PluginProcessResult {
    return {
        stdout: encode(JSON.stringify(value) + '\n'),
        stderr: new Uint8Array(),
        stdoutTruncated: false,
        stderrTruncated: false,
        termination: { observed: { kind: 'exit', exitCode }, requestedBy: { kind: 'none' } },
    };
}

function fixture() {
    const exited = Promise.withResolvers<PluginProcessResult['termination']>();
    const drained = Promise.withResolvers<PluginProcessResult>();
    const subscribed = Promise.withResolvers<void>();
    let notify: ((chunk: PluginProcessOutput) => void) | undefined;
    let sequence = 0;
    const child = {
        async write() {},
        async closeStdin() {},
        wait: () => drained.promise,
        waitForExit: () => exited.promise,
        onOutput(listener) {
            notify = listener;
            subscribed.resolve();
            return { dispose() { notify = undefined; } };
        },
        async dispose() {},
    } satisfies PluginProcessHandle;
    const exec = {
        spawn: vi.fn<ExecService['spawn']>().mockResolvedValue(child),
        run: vi.fn<ExecService['run']>(),
    };
    const cli = createKiloCloudCli(exec, {
        executable: { kind: 'systemTool', id: 'kilo-cli' },
        cwd: '/private-controller',
    });
    return {
        cli, exec, exited, drained, subscribed,
        emit(value: unknown) {
            for (const byte of encode(JSON.stringify(value) + '\n')) {
                notify?.({ stream: 'stdout', data: Uint8Array.of(byte), sequence: ++sequence });
            }
        },
        emitStderr(text: string) {
            notify?.({ stream: 'stderr', data: encode(text), sequence: ++sequence });
        },
    };
}

describe('Kilo Cloud 7.8.40 Exec boundary', () => {
    it('observes streamed frames before process exit and preserves the exact receipt when observation ends', async () => {
        const { cli, exec, exited, subscribed, emit } = fixture();
        const onReceipt = vi.fn();
        const onFrame = vi.fn();
        const observing = cli.start({
            repo: 'happier-qa/disposable', repoType: 'github', branch: 'cloud-fixture', prompt: 'first prompt',
        }, { onReceipt, onFrame });
        await subscribed.promise;
        expect(exec.spawn.mock.calls[0]?.[0]).toMatchObject({
            cwd: '/private-controller',
            args: ['--pure', 'cloud', 'start', '--repo', 'happier-qa/disposable', '--repo-type', 'github',
                '--branch', 'cloud-fixture', '--prompt-stdin', '--stream'],
            stdin: encode('first prompt'),
        });

        const receipt = { cloudAgentSessionId, messageId: initialMessageId };
        emit({ ...receipt, kiloSessionId: 'local-view-id', delivery: 'queued' });
        const frame = { streamEventType: 'error', data: { message: 'Observation interrupted √' } };
        emit(frame);
        expect(onReceipt).toHaveBeenCalledExactlyOnceWith(receipt, 'local-view-id');
        expect(onFrame).toHaveBeenCalledExactlyOnceWith(frame);

        // An inherited pipe remains open after the root process is interrupted.
        exited.resolve({ observed: { kind: 'signal', signal: 'SIGTERM' }, requestedBy: { kind: 'none' } });
        await expect(observing).resolves.toEqual({ receipt, observation: 'lost' });
        expect(exec.spawn).toHaveBeenCalledTimes(1);
        expect(exec.run).not.toHaveBeenCalled();
    });

    it('sends on the admitted Cloud ID and reads only the resulting exact message, without polling', async () => {
        const { cli, exec } = fixture();
        const receipt = { cloudAgentSessionId, messageId: nextMessageId };
        const running = { ...receipt, status: 'running', createdAt: 1 };
        const completed = {
            ...receipt, status: 'completed', createdAt: 1, terminalAt: 2,
            assistant: { messageId: 'assistant-id', text: 'exact reply' },
        };
        const failed = {
            ...receipt, status: 'failed', createdAt: 1, terminalAt: 2,
            failure: { stage: 'workspace', code: 'workspace_setup_failed', retryable: false },
        };
        exec.run.mockResolvedValueOnce(output({ ...receipt, status: 'started', delivery: 'queued' }, 0))
            .mockResolvedValueOnce(output(running, 0))
            .mockResolvedValueOnce(output(running, 2))
            .mockResolvedValueOnce(output({ ...completed, messageId: initialMessageId }, 0))
            .mockResolvedValueOnce(output(completed, 0))
            .mockResolvedValueOnce(output(failed, 3));

        await expect(cli.send(cloudAgentSessionId, 'follow-up')).resolves.toEqual({ receipt });
        expect(exec.run).toHaveBeenCalledTimes(1);
        await expect(cli.status(receipt)).resolves.toMatchObject(running);
        await expect(cli.result(receipt)).resolves.toMatchObject(running);
        await expect(cli.result(receipt)).resolves.toBeNull();
        await expect(cli.result(receipt)).resolves.toMatchObject(completed);
        await expect(cli.result(receipt)).resolves.toMatchObject(failed);

        const exact = ['--session-id', cloudAgentSessionId, '--message-id', nextMessageId];
        expect(exec.run.mock.calls.map(([request]) => request.args)).toEqual([
            ['--pure', 'cloud', 'send', '--session-id', cloudAgentSessionId, '--prompt-stdin'],
            ['--pure', 'cloud', 'status', ...exact],
            ['--pure', 'cloud', 'result', ...exact],
            ['--pure', 'cloud', 'result', ...exact],
            ['--pure', 'cloud', 'result', ...exact],
            ['--pure', 'cloud', 'result', ...exact],
        ]);
        expect(exec.run.mock.calls[0]?.[0].stdin).toEqual(encode('follow-up'));
    });

    it('preserves the typed CLI refusal when start exits before emitting a receipt', async () => {
        const { cli, exec, exited, subscribed, emitStderr } = fixture();
        const onReceipt = vi.fn();
        const starting = cli.start({
            repo: 'happier-qa/disposable', repoType: 'github', branch: 'cloud-fixture', prompt: 'first prompt',
        }, { onReceipt, onFrame: vi.fn() });
        await subscribed.promise;
        emitStderr('debug: secret-shaped-fixture\n\x1b[91mError: \x1b[0mCloud Agent requires');
        emitStderr(' additional balance\n');
        exited.resolve({ observed: { kind: 'exit', exitCode: 1 }, requestedBy: { kind: 'none' } });

        await expect(starting).resolves.toMatchObject({
            receipt: null,
            observation: 'lost',
            diagnostic: { code: 'insufficient_balance', message: 'Cloud Agent requires additional balance',
                details: { usageLimit: { limitCategory: 'plan_invalid', resetAtMs: null } } },
        });
        expect(onReceipt).not.toHaveBeenCalled();
        expect(exec.spawn).toHaveBeenCalledTimes(1);
    });
});
