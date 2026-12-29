import { expect, it } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';

import { plugin } from './manifest.js';

const standalone = 'a'.repeat(64);
const composeMember = 'b'.repeat(64);
const engine = 'fixture-engine';

function output(text: string) {
    return {
        termination: { requestedBy: { kind: 'none' as const }, observed: { kind: 'exit' as const, exitCode: 0 } },
        stdout: new TextEncoder().encode(text), stderr: new Uint8Array(), stdoutTruncated: false, stderrTruncated: false,
    };
}

it('discovers and reads a standalone container without duplicating an existing Compose watch candidate', async () => {
    const testkit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    const commands: string[][] = [];
    let state = 'running';
    let currentEngine = engine;
    const context = {
        services: { exec: { async run({ args }: { args: readonly string[] }) {
            commands.push([...args]);
            switch (args[0]) {
                case 'info': return output(JSON.stringify({ ID: currentEngine }));
                case 'ps': return output(args.includes('--filter') ? `${composeMember}\n` : `${standalone}\t\n${composeMember}\tweb\n`);
                case 'inspect': return output(JSON.stringify(args.slice(3).map(id => ({
                    Id: id,
                    Name: id === standalone ? '/standalone-web' : '/web-http-1',
                    Config: { Labels: id === standalone ? { 'happier.qa.lane': 'SERVERS-B' }
                        : { 'com.docker.compose.project': 'web', 'com.docker.compose.service': 'http' } },
                    State: { Status: id === standalone ? state : 'running', Health: { Status: 'healthy' } },
                }))));
                case 'stop':
                case 'start':
                case 'restart':
                    expect(args.slice(1)).toEqual([standalone]);
                    state = args[0] === 'stop' ? 'exited' : 'running';
                    return output(standalone);
                default: throw new Error(`Unexpected Docker verb ${args[0]}`);
            }
        }, async spawn({ args }: { args: readonly string[] }) {
            return {
                onOutput(emit: (chunk: { stream: 'stdout'; data: Uint8Array }) => void) {
                    emit({ stream: 'stdout', data: output(args.at(-1) === standalone ? 'standalone ready\n' : 'compose ready\n').stdout });
                    return { dispose() {} };
                },
                async wait() { return output(''); },
                dispose() {},
            };
        } } },
    } as PluginInvocationContext;
    const machine = { serverId: 'home', machineId: 'machine' };
    try {
        const compose = testkit.registration('projectNativeAdapters', 'compose')?.nativeServiceLifecycle;
        expect(await compose?.discover?.(machine, undefined, context)).toMatchObject({
            kind: 'ready', candidates: [{ name: 'web', instance: { nativeResourceId: JSON.stringify([engine, 'web']) } }],
        });
        commands.length = 0;
        const docker = testkit.registration('projectNativeAdapters', 'docker-container')?.nativeServiceLifecycle;
        const discovered = await docker?.discover?.(machine, undefined, context);
        expect(discovered).toMatchObject({ kind: 'ready', candidates: [{
            name: 'standalone-web', observation: { phase: 'running', readiness: 'ready' },
        }] });
        expect(commands.filter(args => args[0] === 'ps')).toHaveLength(1);
        expect(commands.filter(args => args[0] === 'inspect').map(args => args.slice(3))).toEqual([[standalone]]);
        if (discovered?.kind !== 'ready') throw new Error('Standalone Discovery did not settle');
        const instance = discovered.candidates[0]!.instance;
        expect(await docker?.inspect(instance, undefined, context)).toMatchObject({ phase: 'running', displayName: 'standalone-web' });
        expect(await docker?.logs?.(instance, { kind: 'read', maxBytes: 4096 }, context)).toMatchObject({
            kind: 'page', page: { text: 'standalone ready\n' },
        });
        expect(await docker?.stop?.(instance, undefined, context)).toEqual({ status: 'stopped' });
        expect(await docker?.start?.(instance, undefined, context)).toMatchObject({ phase: 'running' });
        expect(await docker?.restart?.(instance, undefined, context)).toMatchObject({ phase: 'running' });
        currentEngine = 'replacement-engine';
        expect(await docker?.stop?.(instance, undefined, context)).toMatchObject({ kind: 'unavailable' });
        expect(commands.filter(args => args[0] === 'stop')).toHaveLength(1);
    } finally { await testkit.dispose(); }
});

it.each(['docker-container', 'compose'])('returns the newest bounded Docker history for %s', async id => {
    const testkit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    const twoMembers = id === 'compose';
    const maxBytes = 8192;
    const stdout = new TextEncoder().encode('🌍 latest stdout\n');
    const earlierStderr = new TextEncoder().encode('old history\n' + '🌍'.repeat(maxBytes) + '\n');
    const latestStderr = new TextEncoder().encode('latest failure from stderr\n');
    const stderr = Buffer.concat([earlierStderr, latestStderr]);
    const context = { services: { exec: {
        async run({ args, maxStdoutBytes }: { args: readonly string[]; maxStdoutBytes?: number }) {
            switch (args[0]) {
                case 'info': return output(JSON.stringify({ ID: engine }));
                case 'ps': return output(`${standalone}\n${composeMember}\n`);
                case 'inspect': return output(JSON.stringify(args.slice(3).map(container => ({
                    Id: container, Config: { Labels: twoMembers ? {
                        'com.docker.compose.project': 'web', 'com.docker.compose.service': container === standalone ? 'app' : 'sidecar',
                    } : {} },
                    State: { Status: 'running' },
                }))));
                case 'logs': return args.at(-1) === standalone
                    ? { ...output(''), stdout: stdout.subarray(0, maxStdoutBytes), stderr, stdoutTruncated: true }
                    : output('sidecar ready\n');
                default: throw new Error(`Unexpected Docker verb ${args[0]}`);
            }
        },
        async spawn({ args }: { args: readonly string[] }) {
            return {
                onOutput(emit: (chunk: { stream: 'stdout' | 'stderr'; data: Uint8Array }) => void) {
                    if (args.at(-1) === standalone) {
                        emit({ stream: 'stderr', data: earlierStderr });
                        emit({ stream: 'stdout', data: stdout.subarray(0, 2) });
                        emit({ stream: 'stderr', data: latestStderr });
                        emit({ stream: 'stdout', data: stdout.subarray(2) });
                    } else emit({ stream: 'stdout', data: output('sidecar ready\n').stdout });
                    return { dispose() {} };
                },
                async wait() { return output(''); },
                dispose() {},
            };
        },
    } } } as unknown as PluginInvocationContext;
    try {
        const logs = testkit.registration('projectNativeAdapters', id)?.nativeServiceLifecycle?.logs;
        const instance = { adapter: { pluginId: 'happier.machine.services', localId: id },
            nativeResourceId: JSON.stringify([engine, twoMembers ? 'web' : standalone]) };
        const result = await logs?.(instance, { kind: 'read', maxBytes }, context);
        expect(result).toMatchObject({ kind: 'page', page: { truncated: true, nextCursor: null } });
        if (result?.kind !== 'page') throw new Error('Expected native history');
        expect(result.page.text).toContain('latest failure from stderr\n🌍 latest stdout\n');
        if (twoMembers) expect(result.page.text).toContain('sidecar ready');
        expect(result.page.text).not.toMatch(/old history|�/u);
        expect(Buffer.byteLength(result.page.text)).toBeLessThanOrEqual(maxBytes);
    } finally { await testkit.dispose(); }
});

it('says that Docker refused access instead of that its engine is unknown', async () => {
    const testkit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    const context = { services: { exec: { async run() {
        return { ...output(''), termination: { requestedBy: { kind: 'none' as const }, observed: { kind: 'exit' as const, exitCode: 1 } },
            stderr: new TextEncoder().encode('permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock') };
    } } } } as unknown as PluginInvocationContext;
    try {
        for (const id of ['compose', 'docker-container']) {
            expect(await testkit.registration('projectNativeAdapters', id)?.nativeServiceLifecycle?.discover?.(
                { serverId: 'home', machineId: 'machine' }, undefined, context))
                .toEqual({ kind: 'unavailable', code: 'deployment_docker_socket_access_denied' });
        }
    } finally { await testkit.dispose(); }
});

it('keeps following Compose until the last current member exits', async () => {
    const testkit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    const children = new Map<string, {
        emit(text: string): void;
        finish(): void;
    }>();
    const context = { services: { exec: {
        async run({ args }: { args: readonly string[] }) {
            if (args[0] === 'info') return output(JSON.stringify({ ID: engine }));
            if (args[0] === 'ps') return output(`${standalone}\n${composeMember}\n`);
            return output(JSON.stringify(args.slice(3).map(id => ({
                Id: id,
                Config: { Labels: { 'com.docker.compose.project': 'web',
                    'com.docker.compose.service': id === standalone ? 'migration' : 'http' } },
                State: { Status: id === standalone ? 'exited' : 'running' },
            }))));
        },
        async spawn({ args }: { args: readonly string[] }, { signal }: { signal: AbortSignal }) {
            const done = Promise.withResolvers<ReturnType<typeof output>>();
            let listener: ((chunk: { stream: 'stdout'; data: Uint8Array }) => void) | undefined;
            const finish = () => done.resolve(output(''));
            signal.addEventListener('abort', finish, { once: true });
            children.set(args.at(-1)!, {
                emit: text => listener?.({ stream: 'stdout', data: new TextEncoder().encode(text) }),
                finish,
            });
            return { wait: () => done.promise, dispose: finish, onOutput(next: typeof listener) {
                listener = next;
                return { dispose() { listener = undefined; } };
            } };
        },
    } } } as unknown as PluginInvocationContext;
    try {
        const logs = testkit.registration('projectNativeAdapters', 'compose')?.nativeServiceLifecycle?.logs;
        expect(logs).toBeDefined();
        const instance = { adapter: { pluginId: 'happier.machine.services', localId: 'compose' },
            nativeResourceId: JSON.stringify([engine, 'web']) };
        for (const cancelled of [false, true]) {
            const events: unknown[] = [];
            const watch = await logs!(instance, { kind: 'watch', maxBytes: 8192, emit: event => events.push(event) }, context);
            try {
                children.get(standalone)!.finish();
                await new Promise<void>(resolve => setImmediate(resolve));
                children.get(composeMember)!.emit('web ready');
                expect(events).toEqual([expect.objectContaining({ kind: 'page', page: expect.objectContaining({ text: 'web ready' }) })]);
                if (!cancelled) {
                    children.get(composeMember)!.finish();
                    await new Promise<void>(resolve => setImmediate(resolve));
                }
            } finally { await watch.dispose(); }
            expect(events.slice(1)).toEqual(cancelled ? [] : [{ kind: 'unavailable', reason: 'unavailable' }]);
        }
    } finally { await testkit.dispose(); }
});

it.each(['docker-container', 'compose'])('keeps the late error in watched %s history', async localId => {
    const testkit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    const chunks = ['x'.repeat(8192) + '\n', 'latest error\n'];
    const isCompose = localId === 'compose';
    const container = 'c'.repeat(64);
    const context = { services: { exec: {
        async run({ args, maxStdoutBytes }: { args: readonly string[]; maxStdoutBytes?: number }) {
            switch (args[0]) {
                case 'info': return output(JSON.stringify({ ID: engine }));
                case 'ps': return output(`${container}\n`);
                case 'inspect': return output(JSON.stringify([{ Id: container,
                    Config: { Labels: isCompose ? { 'com.docker.compose.project': 'web', 'com.docker.compose.service': 'http' } : {} },
                    State: { Status: 'running' },
                }]));
                case 'logs': return { ...output(chunks.join('').slice(0, maxStdoutBytes)), stdoutTruncated: true };
                default: throw new Error(`Unexpected Docker verb ${args[0]}`);
            }
        },
        async spawn() {
            let listener: ((chunk: { stream: 'stdout'; data: Uint8Array }) => void) | undefined;
            return { async wait() {
                for (const text of chunks) listener?.({ stream: 'stdout', data: new TextEncoder().encode(text) });
                return output('');
            }, dispose() {}, onOutput(next: typeof listener) {
                listener = next;
                return { dispose() { listener = undefined; } };
            } };
        },
    } } } as unknown as PluginInvocationContext;
    try {
        const logs = testkit.registration('projectNativeAdapters', localId)?.nativeServiceLifecycle?.logs;
        expect(logs).toBeDefined();
        expect(await logs!({ adapter: { pluginId: 'happier.machine.services', localId },
            nativeResourceId: JSON.stringify([engine, isCompose ? 'web' : container]) }, { kind: 'read', maxBytes: 8192 }, context))
            .toMatchObject({ kind: 'page', page: { text: expect.stringMatching(/latest error\n$/u), truncated: true } });
    } finally { await testkit.dispose(); }
});
