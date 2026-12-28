import { describe, expect, it } from 'vitest';
import { composeRuntime } from './compose.js';
import { systemdRuntime } from './systemd.js';

function okExec(stdout: string) {
    return {
        termination: { requestedBy: { kind: 'none' as const }, observed: { kind: 'exit' as const, exitCode: 0 } },
        stdout: new TextEncoder().encode(stdout),
        stderr: new Uint8Array(),
        stdoutTruncated: false,
        stderrTruncated: false,
    };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
}

const ID_A = 'a'.repeat(64);
const ID_B = 'b'.repeat(64);
const ENGINE_ID = 'engine-1';
const composeInspectJson = JSON.stringify([
    {
        Id: ID_A,
        Config: { Labels: { 'com.docker.compose.project': 'proj', 'com.docker.compose.service': 'web' } },
        State: { Status: 'running', Health: { Status: 'healthy' } },
    },
    {
        Id: ID_B,
        Config: { Labels: { 'com.docker.compose.project': 'proj', 'com.docker.compose.service': 'worker' } },
        State: { Status: 'running', Health: { Status: 'healthy' } },
    },
]);

describe('compose & systemd performance (W3-9)', () => {
    it('overlaps docker info and docker ps concurrently in compose discover() and current()', async () => {
        const infoGate = deferred<ReturnType<typeof okExec>>();
        const psGate = deferred<ReturnType<typeof okExec>>();
        const started: string[] = [];

        const context = {
            services: {
                exec: {
                    async run({ args }: { args: readonly string[] }) {
                        const cmd = args[0]!;
                        started.push(cmd);
                        if (cmd === 'info') {
                            if (started.includes('ps')) {
                                infoGate.resolve(okExec(JSON.stringify({ ID: ENGINE_ID })));
                                psGate.resolve(okExec(`${ID_A}\n${ID_B}\n`));
                            }
                            return infoGate.promise;
                        }
                        if (cmd === 'ps') {
                            if (started.includes('info')) {
                                infoGate.resolve(okExec(JSON.stringify({ ID: ENGINE_ID })));
                                psGate.resolve(okExec(`${ID_A}\n${ID_B}\n`));
                            }
                            return psGate.promise;
                        }
                        if (cmd === 'inspect') return okExec(composeInspectJson);
                        throw new Error(`Unexpected docker command: ${args.join(' ')}`);
                    },
                },
            },
        } as any;

        const result = await Promise.race([
            composeRuntime.nativeServiceLifecycle!.discover!({} as any, {}, context),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Deadlock: docker info and docker ps were serialized')), 500)),
        ]);
        expect(result.kind).toBe('ready');
        expect(started.slice(0, 2).sort()).toEqual(['info', 'ps']);
    });

    it('re-inspects known container IDs directly in compose control() without a second docker info or docker ps', async () => {
        const commands: string[][] = [];
        const context = {
            services: {
                exec: {
                    async run({ args }: { args: readonly string[] }) {
                        commands.push([...args]);
                        if (args[0] === 'info') return okExec(JSON.stringify({ ID: ENGINE_ID }));
                        if (args[0] === 'ps') return okExec(`${ID_A}\n${ID_B}\n`);
                        if (args[0] === 'inspect') return okExec(composeInspectJson);
                        if (args[0] === 'restart') return okExec('');
                        throw new Error(`Unexpected docker command: ${args.join(' ')}`);
                    },
                },
            },
        } as any;

        const instance = {
            adapter: { pluginId: 'happier.machine.services', localId: 'compose' },
            nativeResourceId: JSON.stringify([ENGINE_ID, 'proj']),
        } as any;

        const res = await composeRuntime.nativeServiceLifecycle!.restart!(instance, {}, context);
        expect(res).toMatchObject({ phase: 'running', readiness: 'ready' });
        const verbs = commands.map(c => c[0]);
        expect(verbs.filter(v => v === 'info')).toHaveLength(1);
        expect(verbs.filter(v => v === 'ps')).toHaveLength(1);
        expect(verbs.filter(v => v === 'restart')).toHaveLength(1);
        expect(verbs.filter(v => v === 'inspect')).toHaveLength(2);
    });

    it('fetches compose logs across containers concurrently with Promise.all', async () => {
        const logGates = new Map<string, ReturnType<typeof deferred<ReturnType<typeof okExec>>>>([
            [ID_A, deferred()],
            [ID_B, deferred()],
        ]);
        const startedLogs: string[] = [];
        const context = {
            services: {
                exec: {
                    async run({ args }: { args: readonly string[] }) {
                        if (args[0] === 'info') return okExec(JSON.stringify({ ID: ENGINE_ID }));
                        if (args[0] === 'ps') return okExec(`${ID_A}\n${ID_B}\n`);
                        if (args[0] === 'inspect') return okExec(composeInspectJson);
                        throw new Error(`Unexpected docker command: ${args.join(' ')}`);
                    },
                    async spawn({ args }: { args: readonly string[] }) {
                        expect(args[0]).toBe('logs');
                        const id = args.at(-1)!;
                        startedLogs.push(id);
                        if (startedLogs.length === 2) {
                            logGates.get(ID_A)!.resolve(okExec('line-a'));
                            logGates.get(ID_B)!.resolve(okExec('line-b'));
                        }
                        let output: ((chunk: { stream: 'stdout'; data: Uint8Array }) => void) | undefined;
                        return {
                            onOutput(listener: NonNullable<typeof output>) {
                                output = listener;
                                return { dispose() { output = undefined; } };
                            },
                            async wait() {
                                const result = await logGates.get(id)!.promise;
                                output?.({ stream: 'stdout', data: result.stdout });
                                return result;
                            },
                            dispose() {},
                        };
                    },
                },
            },
        } as any;

        const instance = {
            adapter: { pluginId: 'happier.machine.services', localId: 'compose' },
            nativeResourceId: JSON.stringify([ENGINE_ID, 'proj']),
        } as any;

        const res = await Promise.race([
            composeRuntime.nativeServiceLifecycle!.logs!(instance, { kind: 'read', maxBytes: 4096 }, context),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Deadlock: compose logs across containers were serialized')), 500)),
        ]);
        expect(res).toMatchObject({ kind: 'page', page: { text: 'line-a\nline-b' } });
    });

    it('queries user and system scopes concurrently in systemd discover() preserving order', async () => {
        const userGate = deferred<ReturnType<typeof okExec>>();
        const systemGate = deferred<ReturnType<typeof okExec>>();
        const started: string[] = [];

        const context = {
            services: {
                exec: {
                    async run({ args }: { args: readonly string[] }) {
                        const scope = args.includes('--user') ? 'user' : 'system';
                        started.push(scope);
                        if (started.length === 2) {
                            userGate.resolve(okExec('user-app.service loaded active running User App\n'));
                            systemGate.resolve(okExec('sys-app.service loaded active running Sys App\n'));
                        }
                        return scope === 'user' ? userGate.promise : systemGate.promise;
                    },
                },
            },
        } as any;

        const res = await Promise.race([
            systemdRuntime.nativeServiceLifecycle!.discover!({} as any, {}, context),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Deadlock: systemd user and system discovery were serialized')), 500)),
        ]);
        expect(res.kind).toBe('ready');
        if (res.kind === 'ready') {
            expect(res.candidates.map(c => c.instance.nativeResourceId)).toEqual(['user/user-app.service', 'system/sys-app.service']);
        }
    });
});
