import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { isPidAlive, readTestProcessPid, waitForProcessExit } from '@/testkit/process/spawn';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { registerDifftasticHandler } from '@/rpc/handlers/difftastic';
import type { RpcHandler } from '@/api/rpc/types';
import { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { run } from './index';

const { spawnMock } = vi.hoisted(() => ({
    spawnMock: vi.fn(),
}));

vi.mock('child_process', async (importOriginal) => ({
    ...await importOriginal<typeof import('node:child_process')>(),
    spawn: spawnMock,
}));

vi.mock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return {
        ...actual,
        // Only the executable's OS presence is synthetic. Runtime-root and
        // asset resolution, including filesystem reads for unrelated imports, stay real.
        existsSync: (path: Parameters<typeof actual.existsSync>[0]) =>
            /(?:^|[\\/])difft(?:\.exe)?$/.test(String(path)) || actual.existsSync(path),
    };
});

describe('difftastic run', () => {
    it('runs each hosted Session difftastic RPC with its environment and directory', async () => {
        // Only the optional executable is substituted at the OS boundary; RPC,
        // filesystem authorization, workspace source and the spawned process stay real.
        const actual = await vi.importActual<typeof import('node:child_process')>('node:child_process');
        spawnMock.mockImplementation((_command, _args, options) => actual.spawn(process.execPath,
            ['-e', "process.stdout.write(JSON.stringify({value:process.env.HAPPIER_SCOPE_FIXTURE,color:process.env.FORCE_COLOR,cwd:process.cwd()}))"], options));
        const directories = await Promise.all(['first', 'second'].map(name => mkdtemp(join(tmpdir(), 'happier-difftastic-' + name + '-'))));
        try {
            await Promise.all(directories.map((cwd, index) => runAddedHostedSession({
                environment: { ...process.env, HAPPIER_SCOPE_FIXTURE: 'session-' + index },
                workingDirectory: cwd, end() {},
            }, async () => {
                let invoke: ((payload: unknown) => Promise<unknown>) | undefined;
                registerDifftasticHandler({ registerHandler<TRequest, TResponse>(_method: string, handler: RpcHandler<TRequest, TResponse>) {
                    invoke = payload => Promise.resolve(handler(payload as TRequest, { signal: new AbortController().signal }));
                } }, cwd);
                expect(await invoke!({ args: ['first.ts', 'second.ts'] })).toMatchObject({ success: true, exitCode: 0,
                    stdout: JSON.stringify({ value: 'session-' + index, color: '1', cwd: await realpath(cwd) }) });
            })));
        } finally { await Promise.all(directories.map(cwd => rm(cwd, { recursive: true, force: true }))); }
    });

    afterEach(() => {
        spawnMock.mockReset();
    });

    it('reports signal termination as an unsuccessful exit code', async () => {
        const child = Object.assign(new ChildProcess(), {
            stdout: new PassThrough(),
            stderr: new PassThrough(),
        });
        spawnMock.mockReturnValue(child);

        const resultPromise = run(['--version']);
        await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledOnce());
        child.stdout.write('partial stdout');
        child.stderr.write('partial stderr');
        child.emit('close', null, 'SIGTERM');

        await expect(resultPromise).resolves.toEqual({
            exitCode: -1,
            stdout: 'partial stdout',
            stderr: 'partial stderr',
        });
    });

    it('stops both processes when a registered difftastic request is cancelled', async () => {
        const { spawn } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
        const fixture = [
            'const { spawn } = require("node:child_process");',
            'const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });',
            'console.log(String(child.pid));',
            'setInterval(() => {}, 1000);',
        ].join('\n');
        let parent: ChildProcess | undefined;
        let childPid: number | undefined;
        spawnMock.mockImplementation((_command, _args, options) => {
            const renderer = spawn(process.execPath, ['-e', fixture], options);
            parent = renderer;
            void readTestProcessPid(renderer).then(pid => { childPid = pid; }, () => {});
            return renderer;
        });
        const rpc = new RpcHandlerManager({ scopePrefix: 'fixture', encryptionMode: 'plain', logger: vi.fn() });
        registerDifftasticHandler(rpc, process.cwd());
        const controller = new AbortController();
        const result = rpc.invokeLocal(RPC_METHODS.DIFFTASTIC, { args: ['a.ts', 'b.ts'] }, { signal: controller.signal });

        try {
            await vi.waitFor(() => {
                expect(parent?.pid).toBeGreaterThan(0);
                expect(childPid).toBeGreaterThan(0);
            }, { timeout: 2_000 });
            expect(isPidAlive(parent!.pid!)).toBe(true);
            expect(isPidAlive(childPid!)).toBe(true);
            controller.abort();

            const exits = await Promise.all([waitForProcessExit(parent!.pid!), waitForProcessExit(childPid!)]);
            expect(exits, 'renderer and descendant stopped after RPC cancellation').toEqual([true, true]);
            await expect(result).resolves.toMatchObject({ success: false });
        } finally {
            if (childPid !== undefined && isPidAlive(childPid)) process.kill(childPid, 'SIGKILL');
            if (parent?.pid !== undefined && isPidAlive(parent.pid)) parent.kill('SIGKILL');
            await result;
        }
    }, 15_000);

    it('preserves UTF-8 characters split across output chunks in the RPC response', async () => {
        const child = Object.assign(new ChildProcess(), {
            stdout: new PassThrough(),
            stderr: new PassThrough(),
        });
        spawnMock.mockReturnValue(child);
        const rpc = new RpcHandlerManager({ scopePrefix: 'fixture', encryptionMode: 'plain', logger: vi.fn() });
        registerDifftasticHandler(rpc, process.cwd());

        const result = rpc.invokeLocal(RPC_METHODS.DIFFTASTIC, { args: ['a.ts', 'b.ts'] });
        await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledOnce());
        const stdout = Buffer.from('left \u{1f642} right');
        const stderr = Buffer.from('note \u20ac');
        child.stdout.write(stdout.subarray(0, 7));
        child.stderr.write(stderr.subarray(0, 6));
        child.stdout.end(stdout.subarray(7));
        child.stderr.end(stderr.subarray(6));
        child.emit('close', 0);

        await expect(result).resolves.toMatchObject({ success: true, exitCode: 0, stdout: stdout.toString(), stderr: stderr.toString() });
    });
});
