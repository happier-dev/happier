import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { projectPath } from '@/projectPath';

it('keeps effect handlers out of the compiled worker startup graph', async () => {
  const cliRoot = projectPath();
  const { build } = createRequire(join(cliRoot, 'package.json'))('esbuild') as typeof import('esbuild');
  const entry = 'src/workspaces/activation/workspaceEffectWorker.ts';
  const { metafile } = await build({
    absWorkingDir: cliRoot, entryPoints: [entry], outdir: 'unused-workspace-effect-graph',
    bundle: true, splitting: true, platform: 'node', format: 'esm', write: false, metafile: true,
    conditions: ['happier-source'], packages: 'external', external: ['*.node'], logLevel: 'silent',
  });
  const eager = new Set<string>();
  const pending = [entry];
  while (pending.length > 0) {
    const path = pending.pop()!;
    if (eager.has(path)) continue;
    eager.add(path);
    for (const dependency of metafile!.inputs[path]?.imports ?? []) {
      if (!dependency.external && dependency.kind !== 'dynamic-import') pending.push(dependency.path);
    }
  }
  const arms = (metafile!.inputs[entry]?.imports ?? []).filter(dependency =>
    /\/(?:workspaceEffect|privateProjectCheckout|accountScope|privateProjectSyncEffect|workspaceSyncTargetBootstrap|memberScmRead|memberScmComparison|memberImportEffect|memberExportEffect|memberSessionDirectoryRemoval|memberProjectInspection)\.ts$/u.test(dependency.path));
  expect(arms).toHaveLength(11);
  expect(arms.filter(dependency => eager.has(dependency.path)).map(dependency => dependency.path)).toEqual([]);
});
