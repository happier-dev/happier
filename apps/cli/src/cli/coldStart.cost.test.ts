import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { projectPath } from '@/projectPath';

const cliRoot = projectPath();
const { build } = createRequire(join(cliRoot, 'package.json'))('esbuild') as typeof import('esbuild');

async function readEagerStaticGraphs(
  entryPoints: readonly string[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const { metafile } = await build({
    absWorkingDir: cliRoot,
    entryPoints: [...entryPoints],
    outdir: 'unused-cold-start-cost',
    platform: 'node',
    format: 'esm',
    bundle: true,
    splitting: true,
    write: false,
    metafile: true,
    conditions: ['happier-source'],
    external: ['onnxruntime-node', '*.node'],
    logLevel: 'silent',
  });
  const inputs = metafile!.inputs;
  const result = new Map<string, readonly string[]>();
  for (const entryPoint of entryPoints) {
    const eager = new Set<string>();
    const pending = [entryPoint];
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (eager.has(current)) continue;
      eager.add(current);
      for (const dep of inputs[current]?.imports ?? []) {
        if (!dep.external && dep.kind !== 'dynamic-import') {
          pending.push(dep.path);
        }
      }
    }
    result.set(entryPoint, [...eager].map((path) => path.replaceAll('\\', '/')));
  }
  return result;
}

describe('CLI cold-start eager import graph cost contracts', () => {
  it('keeps heavy runtime, plugin, marketplace, and monolithic barrels out of hot CLI command static graphs', async () => {
    const entries = [
      'src/cli/bootstrap.ts',
      'src/cli/commandRegistry.ts',
      'src/daemon/service/runtimeTarget.ts',
      'src/utils/spawnHappyCLI.ts',
      'src/cli/commands/server/commandUtilities.ts',
      'src/cli/commands/backgroundServiceFollowUp.ts',
      'src/cli/commands/service/repair/handleServiceRepairCliCommand.ts',
      'src/plugins/daemon/controlClient.ts',
      'src/cli/commands/pluginsCatalogCommands.ts',
      'src/cli/commands/setup.ts',
      'src/cli/commands/agents.ts',
      'src/cli/actions/adapters/agentsArgv.ts',
    ] as const;
    const graphs = await readEagerStaticGraphs(entries);

    const forbiddenByEntry: ReadonlyArray<readonly [typeof entries[number], readonly string[]]> = [
      ['src/cli/bootstrap.ts', [
        'src/agent/runtime/lifecycle/hostedSessionScope.ts',
      ]],
      ['src/cli/commandRegistry.ts', [
        'packages/protocol/src/plugins/contributionIdentity.ts',
        'src/plugins/projection/registry/sources/generatedBundledPlugins.ts',
      ]],
      ['src/daemon/service/runtimeTarget.ts', [
        'src/daemon/agentIsolation/memberCliRuntime.ts',
        'packages/plugin-sdk/',
      ]],
      ['src/utils/spawnHappyCLI.ts', [
        'src/plugins/projection/registry/builtIn/locators.ts',
        'src/daemon/agentIsolation/memberCliRuntime.ts',
      ]],
      ['src/cli/commands/server/commandUtilities.ts', [
        'src/utils/spawnHappyCLI.ts',
      ]],
      ['src/cli/commands/backgroundServiceFollowUp.ts', [
        'src/daemon/service/cli.ts',
        'src/api/client/credentialAxios.ts',
        'src/persistence.ts',
        'packages/cli-common/src/systemTasks/index.ts',
      ]],
      ['src/cli/commands/service/repair/handleServiceRepairCliCommand.ts', [
        'src/diagnostics/backgroundServiceRepair/applyBackgroundServiceRepairPlan.ts',
        'src/cli/commands/service/repair/runGuidedRepair.ts',
        'src/cli/commands/service/repair/renderDoctorRepairReport.ts',
        'src/utils/spawnHappyCLI.ts',
        'src/daemon/agentIsolation/memberCliRuntime.ts',
      ]],
      ['src/plugins/daemon/controlClient.ts', [
        'packages/protocol/src/marketplace/internal.ts',
        'src/plugins/daemon/controlRoutes.ts',
      ]],
      ['src/cli/commands/pluginsCatalogCommands.ts', [
        'src/plugins/projection/introspection/catalogSnapshot.ts',
        'packages/protocol/src/marketplace/internal.ts',
      ]],
      ['src/cli/commands/setup.ts', [
        'packages/agents/src/index.ts',
      ]],
      ['src/cli/commands/agents.ts', [
        'packages/agents/src/index.ts',
      ]],
      ['src/cli/actions/adapters/agentsArgv.ts', [
        'packages/agents/src/index.ts',
        'packages/protocol/src/actions/actionSpecs.ts',
        'src/cli/actions/compiledCommands.ts',
        'src/agent/catalog/registry.ts',
      ]],
    ];

    for (const [entry, forbidden] of forbiddenByEntry) {
      const eager = graphs.get(entry)!;
      for (const fragment of forbidden) {
        expect(
          eager.filter((path) => path.includes(fragment)),
          `${entry} must not eagerly import ${fragment}`,
        ).toEqual([]);
      }
    }

    // Structural module-count budgets proving the graph stays bounded.
    expect(graphs.get('src/cli/bootstrap.ts')!.length).toBeLessThanOrEqual(70);
    expect(graphs.get('src/cli/commandRegistry.ts')!.length).toBeLessThanOrEqual(30);
    expect(graphs.get('src/daemon/service/runtimeTarget.ts')!.length).toBeLessThanOrEqual(420);
    expect(graphs.get('src/cli/commands/backgroundServiceFollowUp.ts')!.length).toBeLessThanOrEqual(35);
    expect(graphs.get('src/plugins/daemon/controlClient.ts')!.length).toBeLessThanOrEqual(450);
    expect(graphs.get('src/cli/commands/pluginsCatalogCommands.ts')!.length).toBeLessThanOrEqual(460);
  }, 180_000);
});
