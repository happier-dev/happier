import { expect, it } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';

import { dockerLogDial, dockerLogFrame } from './dockerLogStream.testkit.js';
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
        }, async spawn() {
            return dockerLogDial((id, send, end) => {
                if (id !== standalone) throw new Error('Expected the watched standalone container');
                const frames = Buffer.concat([
                    dockerLogFrame('stdout', '01-out\n'),
                    dockerLogFrame('stderr', '01-err\n'),
                    dockerLogFrame('stdout', '02-out\n'),
                    dockerLogFrame('stderr', '02-err\n'),
                ]);
                send(frames.subarray(0, 3));
                send(frames.subarray(3));
                end();
            });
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
            kind: 'page', page: { text: '01-out\n01-err\n02-out\n02-err\n' },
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
    const context = { services: { exec: {
        async run({ args }: { args: readonly string[] }) {
            switch (args[0]) {
                case 'info': return output(JSON.stringify({ ID: engine }));
                case 'ps': return output(`${standalone}\n${composeMember}\n`);
                case 'inspect': return output(JSON.stringify(args.slice(3).map(container => ({
                    Id: container, Config: { Labels: twoMembers ? {
                        'com.docker.compose.project': 'web', 'com.docker.compose.service': container === standalone ? 'app' : 'sidecar',
                    } : {} },
                    State: { Status: 'running' },
                }))));
                default: throw new Error(`Unexpected Docker verb ${args[0]}`);
            }
        },
        async spawn() {
            return dockerLogDial((container, send, end) => {
                if (container === standalone) {
                    const oldFrame = dockerLogFrame('stderr', earlierStderr);
                    send(oldFrame.subarray(0, 13));
                    send(oldFrame.subarray(13));
                    send(dockerLogFrame('stdout', stdout.subarray(0, 2)));
                    send(dockerLogFrame('stderr', latestStderr));
                    send(dockerLogFrame('stdout', stdout.subarray(2)));
                } else send(dockerLogFrame('stdout', 'sidecar ready\n'));
                end();
            });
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
        emit(stream: 'stdout' | 'stderr', text: string): void;
        finish(): void;
    }>();
    let opened = Promise.withResolvers<void>();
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
        async spawn(_spec: unknown, { signal }: { signal: AbortSignal }) {
            return dockerLogDial((id, send, end) => {
                children.set(id, { emit: (stream, text) => send(dockerLogFrame(stream, text)), finish: end });
                if (children.size === 2) opened.resolve();
            }, signal);
        },
    } } } as unknown as PluginInvocationContext;
    try {
        const logs = testkit.registration('projectNativeAdapters', 'compose')?.nativeServiceLifecycle?.logs;
        expect(logs).toBeDefined();
        const instance = { adapter: { pluginId: 'happier.machine.services', localId: 'compose' },
            nativeResourceId: JSON.stringify([engine, 'web']) };
        for (const cancelled of [false, true]) {
            children.clear();
            opened = Promise.withResolvers<void>();
            const events: unknown[] = [];
            const pages = Promise.withResolvers<void>();
            const ended = Promise.withResolvers<void>();
            const watch = await logs!(instance, { kind: 'watch', maxBytes: 8192, emit(event) {
                events.push(event);
                if (events.length === 3) pages.resolve();
                if (event.kind === 'unavailable') ended.resolve();
            } }, context);
            try {
                await opened.promise;
                children.get(standalone)!.finish();
                children.get(composeMember)!.emit('stdout', 'web starting\n');
                children.get(composeMember)!.emit('stderr', 'web warning\n');
                children.get(composeMember)!.emit('stdout', 'web ready\n');
                await pages.promise;
                expect(events).toMatchObject(['web starting\n', 'web warning\n', 'web ready\n']
                    .map(text => ({ kind: 'page', page: { text } })));
                if (!cancelled) {
                    children.get(composeMember)!.finish();
                    await ended.promise;
                }
            } finally { await watch.dispose(); }
            expect(events.slice(3)).toEqual(cancelled ? [] : [{ kind: 'unavailable', reason: 'unavailable' }]);
        }
    } finally { await testkit.dispose(); }
});

it.each(['docker-container', 'compose'])('keeps the late error in watched %s history', async localId => {
    const testkit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
    const chunks = ['x'.repeat(8192) + '\n', 'latest error\n'];
    const isCompose = localId === 'compose';
    const container = 'c'.repeat(64);
    const context = { services: { exec: {
        async run({ args }: { args: readonly string[] }) {
            switch (args[0]) {
                case 'info': return output(JSON.stringify({ ID: engine }));
                case 'ps': return output(`${container}\n`);
                case 'inspect': return output(JSON.stringify([{ Id: container,
                    Config: { Tty: !isCompose, Labels: isCompose ? { 'com.docker.compose.project': 'web', 'com.docker.compose.service': 'http' } : {} },
                    State: { Status: 'running' },
                }]));
                default: throw new Error(`Unexpected Docker verb ${args[0]}`);
            }
        },
        async spawn() {
            return dockerLogDial((_id, send, end) => {
                for (const text of chunks) send(isCompose ? dockerLogFrame('stderr', text) : Buffer.from(text));
                end();
            });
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
