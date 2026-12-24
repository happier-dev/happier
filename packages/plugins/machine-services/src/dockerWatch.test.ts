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
                case 'logs': return output(args.at(-1) === standalone ? 'standalone ready\n' : 'compose ready\n');
                default: throw new Error(`Unexpected Docker verb ${args[0]}`);
            }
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
