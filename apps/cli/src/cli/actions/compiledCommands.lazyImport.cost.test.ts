import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as schemaProjection from '@happier-dev/protocol/actions/actionInputJsonSchema';
import * as actionSpecsAsyncModule from '@happier-dev/protocol/actions/actionSpecsAsync';
import { projectPath } from '@/projectPath';

const cliRoot = projectPath();
const { build } = createRequire(join(cliRoot, 'package.json'))('esbuild') as typeof import('esbuild');

async function readEagerStaticGraph(entryPoint: string): Promise<readonly string[]> {
  const { metafile } = await build({
    absWorkingDir: cliRoot,
    entryPoints: [entryPoint],
    outdir: 'unused-compiled-commands-lazy-cost',
    platform: 'node',
    format: 'esm',
    bundle: true,
    write: false,
    metafile: true,
    conditions: ['happier-source'],
    packages: 'external',
    external: ['onnxruntime-node', '*.node'],
    logLevel: 'silent',
    plugins: [{
      name: 'bundle-happier-protocol-actions',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^@happier-dev\/protocol\/actions\// }, (args) => {
          const subpath = args.path.slice('@happier-dev/protocol/'.length);
          return { path: join(cliRoot, '../../packages/protocol/src', `${subpath}.ts`) };
        });
      },
    }],
  });
  const inputs = metafile!.inputs;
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
  return [...eager].map((path) => path.replaceAll('\\', '/'));
}

describe('W50-C compiledCommands & direct caller lazy-import cost contracts', () => {
  it('keeps monolithic protocol actionSpecs out of compiledCommands and direct CLI helper static graphs', async () => {
    const entries = [
      'src/cli/actions/compiledCommands.ts',
      'src/cli/pluginCommandFields.ts',
      'src/cli/pluginCommandContributions.ts',
      'src/cli/actions/commandCompletion.ts',
      'src/cli/actions/commandHelp.ts',
      'src/cli/actions/fieldHelp.ts',
    ] as const;
    const graphs = await Promise.all(entries.map(async (entry) => [entry, await readEagerStaticGraph(entry)] as const));
    for (const [entry, eager] of graphs) {
      expect(
        eager.filter((path) => path.endsWith('/actions/actionSpecs.ts') || path.endsWith('/actionSpecFamilies.generated.ts')),
        `${entry} must not statically import monolithic actionSpecs`,
      ).toEqual([]);
    }
  }, 120_000);

  it('routes async single-command and root lookups through actionSpecsAsync with exact parity', async () => {
    const mod = await import('./compiledCommands');
    const projSpy = vi.spyOn(schemaProjection, 'zodSchemaToJsonSchemaObject');
    const asyncSpy = vi.spyOn(actionSpecsAsyncModule, 'loadActionSpecAsync');
    try {
      expect(mod.findCompiledActionCliCommand(['definitely-not-a-command', 'sub'])).toBeNull();
      expect(await mod.findCompiledActionCliCommandAsync(['definitely-not-a-command', 'sub'])).toBeNull();
      expect(projSpy).toHaveBeenCalledTimes(0);
      expect(asyncSpy).toHaveBeenCalledTimes(0);

      const asyncMatched = await mod.findCompiledActionCliCommandAsync(['machines', 'list']);
      expect(asyncMatched?.actionId).toBe('machines.list');
      expect(asyncSpy).toHaveBeenCalledTimes(1);
      expect(asyncSpy).toHaveBeenCalledWith('machines.list');

      const syncMatched = mod.findCompiledActionCliCommand(['machines', 'list']);
      expect(syncMatched?.actionId).toBe(asyncMatched?.actionId);
      expect(syncMatched?.path).toEqual(asyncMatched?.path);
      expect(syncMatched?.fields).toEqual(asyncMatched?.fields);

      const asyncSkills = await mod.listCompiledActionCliCommandsForRootAsync(['skills']);
      const syncSkills = mod.listCompiledActionCliCommandsForRoot(['skills']);
      expect(asyncSkills.map((c) => `${c.actionId}:${c.path.join(' ')}`)).toEqual(
        syncSkills.map((c) => `${c.actionId}:${c.path.join(' ')}`),
      );
    } finally {
      asyncSpy.mockRestore();
      projSpy.mockRestore();
    }
  }, 60_000);
});
