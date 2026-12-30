import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

import {
    readWorkspacePackages,
    resolveWorkspaceSource,
} from '../../../../../packages/cli-common/sourceRuntimeEntries.mjs';
import { readEagerSourceModules } from '@/testkit/sourceModuleGraph';

it('loads the Memory worker without daemon-only owners or unrelated catalogs', async () => {
    const root = 'src/daemon/memory/memoryIndexerServiceEntry.ts';
    const workspacePackages = await readWorkspacePackages(fileURLToPath(new URL('../../../../../', import.meta.url)));
    const modules = await readEagerSourceModules([root], {
        plugins: [{
            name: 'eager-startup-only',
            setup(build) {
                build.onResolve({ filter: /.*/ }, args => args.kind === 'dynamic-import'
                    ? { path: args.path, external: true }
                    : undefined);
                // Inspect the SDK source export even when the CLI's tsconfig can resolve a built copy.
                build.onResolve({ filter: /^@happier-dev\/plugin-sdk\/sessions\/external$/ }, ({ path }) => ({
                    path: resolveWorkspaceSource(workspacePackages, path),
                }));
            },
        }],
    });
    const daemonOwners = [
        'src/session/external/agentExternalSessionsInvocation.ts',
        'src/daemon/memory/externalTranscriptObservation.ts',
    ];
    const eagerModules = modules.get(root) ?? [];
    expect(eagerModules).toContain(root);
    expect.soft(eagerModules.filter(path => daemonOwners.includes(path))).toEqual([]);
    expect.soft(eagerModules.filter(path => /\/protocol\/(?:src|dist)\/actions\/actionSpecs\.[jt]s$/.test(path))).toEqual([]);
    expect.soft(eagerModules.filter(path => /\/agents\/(?:src|dist)\/index\.[jt]s$/.test(path))).toEqual([]);
});
