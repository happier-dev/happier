import { expect, it } from 'vitest';
import { removeUnusedNativeComposeNetworks } from './nativeComposeNetworks';

it.each([
    { exitCode: 1, reason: 'network_removal_failed' },
    { exitCode: null, reason: 'network_removal_unproved' },
])('distinguishes a Docker removal refusal from interrupted execution ($exitCode)', async ({ exitCode, reason }) => {
    expect(await removeUnusedNativeComposeNetworks({ projects: ['owned-project'],
        // Docker process outcomes are the boundary; Caddy and holder selection stay real.
        run: async args => {
            if (args[0] === 'network' && args[1] === 'ls') return { exitCode: 0, stdout: 'owned-network' };
            if (args[0] === 'container' && args[1] === 'ls' || args[0] === 'ps') return { exitCode: 0, stdout: '' };
            if (args[0] === 'network' && args[1] === 'rm') return { exitCode, stdout: '' };
            throw new Error(`Unexpected Docker command: ${args.join(' ')}`);
        } })).toBe(reason);
});

it('lists networks across multiple projects concurrently', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
    const result = await removeUnusedNativeComposeNetworks({
        projects: ['project-a', 'project-b'],
        run: async args => {
            if (args[0] === 'network' && args[1] === 'ls') {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                if (inFlight >= 2) releaseFirst();
                if (args.includes('label=com.docker.compose.project=project-a')) {
                    await Promise.race([firstGate, new Promise(resolve => setTimeout(resolve, 25))]);
                }
                inFlight -= 1;
                return { exitCode: 0, stdout: '' };
            }
            throw new Error(`Unexpected Docker command: ${args.join(' ')}`);
        },
    });
    expect(result).toBeNull();
    expect(maxInFlight).toBe(2);
});
