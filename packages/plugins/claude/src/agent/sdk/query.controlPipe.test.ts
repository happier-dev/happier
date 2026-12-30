import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';

import { describe, expect, it } from 'vitest';

import { createJsonStreamProcessClient } from '../../../../../../apps/cli/src/plugins/runtime/exec/jsonStream.js';
import { createPluginExecClientExitError } from '../../../../../../apps/cli/src/plugins/runtime/exec/errors.js';
import { queryWithContext, type ClaudeSdkExecClientHandle } from './query.js';
import type { SDKMessage } from './types.js';

const nativeAgent = String.raw`
const send = record => process.stdout.write(JSON.stringify(record) + '\n');
const input = require('node:readline').createInterface({ input: process.stdin });
input.on('line', line => {
    const record = JSON.parse(line);
    if (record.type === 'user') send({ ...record, isReplay: true });
    if (record.type === 'control_request') {
        send({ type: 'control_response', response: {
            subtype: 'success', request_id: record.request_id, response: {},
        } });
    }
    if (record.type === 'control_response') process.send(record);
});
process.on('message', command => {
    if (command === 'exit') process.exit(0);
    if (command === 'close-input') {
        input.close();
        require('node:fs').closeSync(0);
        process.send('input-closed');
        return;
    }
    if (command === 'close-output') {
        require('node:fs').closeSync(1);
        return;
    }
    if (command === 'missing') {
        process.stderr.write('No conversation found with session ID: fixture\n', () => process.exit(1));
    } else {
        send(command);
    }
});
`;

async function* prompt(): AsyncGenerator<SDKMessage> {
    yield { type: 'user', uuid: 'prompt', message: { role: 'user', content: 'hello' } };
}

async function useChild(
    config: Omit<Parameters<typeof queryWithContext>[1], 'prompt'>,
    run: (fixture: {
        child: ReturnType<typeof spawn>;
        query: ReturnType<typeof queryWithContext>;
        outputClosed: Promise<void>;
        answerAttempted: Promise<void>;
        answers: unknown[];
        unhandled: unknown[];
        firstUnhandled: Promise<unknown>;
        closeInput(): Promise<void>;
    }) => Promise<void>,
): Promise<void> {
    const child = spawn(process.execPath, ['-e', nativeAgent], { stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    const exit = new Promise<Awaited<ClaudeSdkExecClientHandle['process']['exit']>>(resolve => {
        child.once('close', (exitCode, signal) => resolve({ exitCode, signal, stdout: '', stderr }));
    });
    child.stdin.on('error', () => undefined);
    const processHandle = {
        pid: child.pid ?? null,
        exit,
        writeStdin(input: string | Uint8Array) {
            return new Promise<void>((resolve, reject) => {
                child.stdin.write(input, error => error ? reject(error) : resolve());
            });
        },
        kill() { child.kill(); },
        async dispose() { child.kill(); await exit; },
    };
    const transport = createJsonStreamProcessClient({
        process: processHandle,
        stdout: child.stdout,
        write: input => processHandle.writeStdin(input),
    });
    // The host observes child exit and settles the stream before the query reads the full result.
    child.once('exit', (exitCode, signal) => transport.settleExit(createPluginExecClientExitError({ exitCode, signal })));
    const answers: unknown[] = [];
    const answerAttempted = Promise.withResolvers<void>();
    const sdkQuery = queryWithContext({
        async spawnClient() {
            return {
                process: processHandle,
                client: {
                    ...transport.client,
                    writeRecord(record, options) {
                        if (record && typeof record === 'object' && 'type' in record && record.type === 'control_response') {
                            answers.push(record);
                            answerAttempted.resolve();
                        }
                        return transport.client.writeRecord(record, options);
                    },
                },
                get status() { return child.exitCode !== null || child.signalCode !== null ? 'exited' : 'running'; },
                onExit(listener) { void exit.then(listener); return () => undefined; },
                async dispose() { transport.dispose(); await processHandle.dispose(); },
            };
        },
    }, { ...config, prompt: prompt() });
    const unhandled: unknown[] = [];
    const firstUnhandled = Promise.withResolvers<unknown>();
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); firstUnhandled.resolve(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
        await expect(sdkQuery.promptTransportOutcome).resolves.toEqual({ kind: 'accepted' });
        await sdkQuery.next();
        await run({
            child, query: sdkQuery, outputClosed: transport.client.closed, answerAttempted: answerAttempted.promise,
            answers, unhandled, firstUnhandled: firstUnhandled.promise,
            closeInput: () => new Promise(resolve => child.stdin.end(resolve)),
        });
    } finally {
        await sdkQuery.dispose();
        process.off('unhandledRejection', onUnhandled);
    }
}

const allow = { behavior: 'allow', updatedInput: {} } as const;
const permission = { type: 'control_request', request_id: 'permission', request: {
    subtype: 'can_use_tool', tool_name: 'Read', input: {},
} };
const submitHook = { type: 'control_request', request_id: 'hook', request: {
    subtype: 'hook_callback', callback_id: 'happier-session-hook',
    input: { hook_event_name: 'UserPromptSubmit', session_id: 'fixture' },
} };

describe('Claude SDK control replies over a child process pipe', () => {
    it('sends one permission answer to the child with open input', async () => {
        await useChild({ options: { canCallTool: async () => allow } }, async ({ child, answers }) => {
            const received = once(child, 'message').then(([record]) => record);
            child.send(permission);
            await expect(received).resolves.toEqual({ type: 'control_response', response: {
                request_id: 'permission', subtype: 'success', response: allow,
            } });
            expect(answers).toHaveLength(1);
        });
    });

    it.each(['permission', 'hook', 'generation refusal', 'child-closed input'] as const)('ends the query after one %s answer fails to write', async kind => {
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const wait = async () => { entered.resolve(); await release.promise; };
        const asksPermission = kind === 'permission' || kind === 'child-closed input';
        await useChild({ options: asksPermission ? {
            canCallTool: async () => { await wait(); return allow; },
        } : {
            onSessionHook: kind === 'hook' ? wait : async () => {},
            ...(kind === 'generation refusal' ? {
                beforePromptGeneration: async () => { await wait(); throw new Error('publication failed'); },
            } : {}),
        } }, async ({ child, query, answers, unhandled, firstUnhandled, closeInput }) => {
            child.send(asksPermission ? permission : submitHook);
            await entered.promise;
            if (kind === 'child-closed input') {
                const closed = once(child, 'message').then(([record]) => record);
                child.send('close-input');
                await expect(closed).resolves.toBe('input-closed');
            } else {
                await closeInput();
            }
            const settled = Promise.race([
                query.next().then(result => ({ result }), error => ({ error })),
                firstUnhandled.then(error => ({ unhandled: error })),
            ]);
            release.resolve();
            const outcome = await settled;
            await setImmediate();
            expect(answers).toHaveLength(1);
            expect(unhandled).toEqual([]);
            expect(outcome).toMatchObject({ error: { code: kind === 'child-closed input' ? 'EPIPE' : 'ERR_STREAM_WRITE_AFTER_END' } });
            expect(child.exitCode).toBeNull();
            if (kind === 'generation refusal') expect(answers[0]).toMatchObject({
                response: { subtype: 'success', response: { continue: false } },
            });
        });
    });

    it('delivers native cancellation while permission is still pending', async () => {
        const approval = Promise.withResolvers<AbortSignal>();
        const cancelled = Promise.withResolvers<void>();
        await useChild({ options: { canCallTool: async (_tool, _input, { signal }) => {
            approval.resolve(signal);
            await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
            cancelled.resolve();
            return { behavior: 'deny', message: 'Cancelled' };
        } } }, async ({ child }) => {
            child.send(permission);
            const signal = await approval.promise;
            expect(signal.aborted).toBe(false);
            child.send({ type: 'control_cancel_request', request_id: 'permission' });
            await cancelled.promise;
            expect(signal.aborted).toBe(true);
        });
    });

    it.each(['exit', 'missing'] as const)('keeps the native %s outcome when a pending reply loses its output channel', async command => {
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        await useChild({ options: {
            ...(command === 'missing' ? { resume: 'fixture' } : {}),
            canCallTool: async () => { entered.resolve(); await release.promise; return allow; },
        } }, async ({ child, query, outputClosed, answerAttempted, answers, unhandled }) => {
            child.send(permission);
            await entered.promise;
            child.send('close-output');
            await outputClosed;
            const next = query.next();
            release.resolve();
            await answerAttempted;
            expect(child.exitCode).toBeNull();
            child.send(command);
            if (command === 'missing') await expect(next).rejects.toMatchObject({ code: 'AGENT_RESUME_PROVIDER_STATE_MISSING' });
            else await expect(next).resolves.toEqual({ done: true, value: undefined });
            await setImmediate();
            expect(answers).toHaveLength(1);
            expect(unhandled).toEqual([]);
        });
    });

    it('ends only the query when a record observer throws', async () => {
        const failure = new Error('observation failed');
        await useChild({ onMessageReceived(message) {
            if (message.type === 'system') throw failure;
        } }, async ({ child, query, unhandled, firstUnhandled }) => {
            const settled = Promise.race([
                query.next().then(result => ({ result }), error => ({ error })),
                firstUnhandled.then(error => ({ unhandled: error })),
            ]);
            child.send({ type: 'system', subtype: 'init', session_id: 'fixture' });
            expect(await settled).toEqual({ error: failure });
            expect(unhandled).toEqual([]);
        });
    });
});
