import { expect, it } from 'vitest';

import { readEagerSourceModules } from '@/testkit/sourceModuleGraph';

it('loads the Memory worker without the daemon-side transcript owners', async () => {
    const root = 'src/daemon/memory/memoryIndexerServiceEntry.ts';
    const modules = await readEagerSourceModules([root], {
        plugins: [{
            name: 'eager-startup-only',
            setup(build) {
                build.onResolve({ filter: /.*/ }, args => args.kind === 'dynamic-import'
                    ? { path: args.path, external: true }
                    : undefined);
            },
        }],
    });
    const daemonOwners = [
        'src/session/external/agentExternalSessionsInvocation.ts',
        'src/daemon/memory/externalTranscriptObservation.ts',
    ];
    expect(modules.get(root)?.filter(path => daemonOwners.includes(path))).toEqual([]);
});
