import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as schemaProjection from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { projectPath } from '@/projectPath';
import * as compiledCommandsModule from './actions/compiledCommands';
import { resolveAdmittedActionCliCommand, resolveCommandCompletionCandidates } from './commandRegistry';

describe('Action command admission cost', () => {
  it('does not project unrelated friendly command schemas for generic invoke and compiles only the single matched command', async () => {
    const projections = vi.spyOn(schemaProjection, 'zodSchemaToJsonSchemaObject');
    const compilations = vi.spyOn(compiledCommandsModule, 'compileActionCliCommands');
    try {
      expect(await resolveAdmittedActionCliCommand(['actions', 'invoke', 'inbox.get', '--input-json', '{}'])).toBeNull();
      expect(await resolveAdmittedActionCliCommand(['actions', 'unknown'])).toBeNull();
      expect(await resolveAdmittedActionCliCommand(['unknown'])).toBeNull();
      expect(projections).toHaveBeenCalledTimes(0);
      expect(compilations).toHaveBeenCalledTimes(0);

      const computeExec = await resolveAdmittedActionCliCommand(['project', 'compute', 'exec', '--on', 'machine_1', '--', 'echo', 'ok']);
      expect(compilations).toHaveBeenCalledTimes(1);
      expect(compilations.mock.calls[0]?.[0]).toHaveLength(1);
      // 1 projection for ActionSpec input-hint completion + 1 for CLI caller schema (not ~2,000 for the whole catalog).
      expect(projections.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(projections.mock.calls.length).toBeLessThanOrEqual(2);

      const spec = getActionSpec('projects.compute.exec');
      const binding = spec.cli!.commands.find((entry) => entry.path.join(' ') === 'project compute exec')!;
      projections.mockClear();
      compilations.mockClear();
      const [expected] = compiledCommandsModule.compileActionCliCommands([{ spec, binding }]);
      expect(computeExec).toEqual(expected);

      // Resolving a second distinct command compiles only that one command, not the entire catalog.
      projections.mockClear();
      compilations.mockClear();
      expect(await resolveAdmittedActionCliCommand(['actions', 'search', 'machine']))
        .toMatchObject({ actionId: 'action.spec.search' });
      expect(compilations).toHaveBeenCalledTimes(1);
      expect(compilations.mock.calls[0]?.[0]).toHaveLength(1);
      expect(projections.mock.calls.length).toBeLessThanOrEqual(2);

      // Shell completion for a matched command also compiles only that single command.
      projections.mockClear();
      compilations.mockClear();
      const completionCandidates = await resolveCommandCompletionCandidates(['project', 'script', 'run', '--']);
      expect(completionCandidates).toContain('--on');
      expect(compilations).toHaveBeenCalledTimes(1);
      expect(compilations.mock.calls[0]?.[0]).toHaveLength(1);
      expect(projections.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      compilations.mockRestore();
      projections.mockRestore();
    }
  });

  it('keeps publishedHelp static import graph decoupled from protocol actionSpecs', async () => {
    const cliRoot = projectPath();
    const { build } = createRequire(join(cliRoot, 'package.json'))('esbuild') as typeof import('esbuild');
    const { metafile } = await build({
      absWorkingDir: cliRoot,
      entryPoints: ['src/cli/actions/publishedHelp.ts'],
      outdir: 'unused-published-help-graph',
      platform: 'node',
      format: 'esm',
      bundle: true,
      write: false,
      metafile: true,
      conditions: ['happier-source'],
      external: ['onnxruntime-node', '*.node'],
      logLevel: 'silent',
    });
    const inputs = metafile!.inputs;
    const eager = new Set<string>();
    const pending = ['src/cli/actions/publishedHelp.ts'];
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (eager.has(current)) continue;
      eager.add(current);
      for (const dependency of inputs[current]?.imports ?? []) {
        if (!dependency.external && dependency.kind !== 'dynamic-import') {
          pending.push(dependency.path);
        }
      }
    }
    const eagerNormalized = [...eager].map((path) => path.replaceAll('\\', '/'));
    expect(eagerNormalized.filter((path) => path.includes('actions/actionSpecs'))).toEqual([]);
  }, 60_000);
});
