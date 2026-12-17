import { expect, it } from 'vitest';
import { removeUnusedNativeComposeNetworks } from './nativeComposeNetworks';

it.each([
    { exitCode: 1, reason: 'network_removal_failed' },
    { exitCode: null, reason: 'network_removal_unproved' },
])('distinguishes a Docker removal refusal from interrupted execution ($exitCode)', async ({ exitCode, reason }) => {
    expect(await removeUnusedNativeComposeNetworks({ projects: ['owned-project'],
        // Docker process outcomes are the boundary; Caddy and holder selection stay real.
        run: async args => {
            if (args[0] === 'network' && args[1] === 'ls') return { exitCode: 0, stdout: 'owned-network\towned-project' };
            if (args[0] === 'container' && args[1] === 'ls' || args[0] === 'ps') return { exitCode: 0, stdout: '' };
            if (args[0] === 'network' && args[1] === 'rm') return { exitCode, stdout: '' };
            throw new Error(`Unexpected Docker command: ${args.join(' ')}`);
        } })).toMatchObject({ warning: reason });
});

it('lists networks across multiple projects in one label-filtered query and isolates exact project labels', async () => {
    let networkLsCalls = 0;
    const removed: string[] = [];
    const result = await removeUnusedNativeComposeNetworks({
        projects: ['project-a', 'project-b'],
        run: async args => {
            if (args[0] === 'network' && args[1] === 'ls') {
                networkLsCalls += 1;
                return {
                    exitCode: 0,
                    stdout: ['net-a\tproject-a', 'net-b\tproject-b', 'net-foreign\tproject-other'].join('\n'),
                };
            }
            if (args[0] === 'container' && args[1] === 'ls' || args[0] === 'ps') return { exitCode: 0, stdout: '' };
            if (args[0] === 'network' && args[1] === 'rm') {
                removed.push(args[2]!);
                return { exitCode: 0, stdout: '' };
            }
            throw new Error(`Unexpected Docker command: ${args.join(' ')}`);
        },
    });
    expect(result).toEqual({ warning: null, heldProjects: new Set() });
    expect(networkLsCalls).toBe(1);
    expect(removed.sort()).toEqual(['net-a', 'net-b']);
});

it('is idempotent when the project network is already absent', async () => {
    const commands: string[][] = [];
    const result = await removeUnusedNativeComposeNetworks({
        projects: ['already-gone-project'],
        run: async args => {
            commands.push([...args]);
            if (args[0] === 'network' && args[1] === 'ls') {
                return { exitCode: 0, stdout: 'net-foreign\tproject-other\n' };
            }
            throw new Error(`Unexpected Docker command: ${args.join(' ')}`);
        },
    });
    expect(result).toEqual({ warning: null, heldProjects: new Set() });
    expect(commands).toHaveLength(1);
    expect(commands[0]?.slice(0, 2)).toEqual(['network', 'ls']);
});
