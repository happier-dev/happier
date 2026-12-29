import { expect, it } from 'vitest';

import { eagerSourceModules, readSourceModuleInputs } from '@/testkit/sourceModuleGraph';

it('reads bundled Account enablement without loading the plugin artifact installer', async () => {
    const root = 'src/plugins/projection/registry/builtIn/snapshot.ts';
    const inputs = await readSourceModuleInputs([root]);
    // The snapshot's direct dynamic imports are Account enablement dependencies.
    // Include the failure projection as well as the successful read.
    const readRoots = inputs[root]!.imports
        .filter(dependency => dependency.kind === 'dynamic-import' && !dependency.external)
        .map(dependency => dependency.path);
    const closure = eagerSourceModules(inputs, [root, ...readRoots]);
    const bytes = [...closure].reduce((sum, path) => sum + inputs[path]!.bytes, 0);
    console.info(`Account enablement source inputs: ${closure.size} files, ${bytes} bytes`);
    expect(closure.has('src/plugins/runtime/publishAccountPluginArtifactFiles.ts')).toBe(false);
}, 240_000);
