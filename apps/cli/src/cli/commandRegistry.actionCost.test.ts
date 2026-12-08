import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as schemaProjection from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import * as actionSpecsAsyncModule from '@happier-dev/protocol/actions/actionSpecsAsync';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import { projectPath } from '@/projectPath';
import * as compileSingleCommandModule from './actions/compileSingleCommand';
import * as compiledCommandsModule from './actions/compiledCommands';
import { runCompiledActionCliCommand } from './actions/executeCommand';
import { resolveAdmittedActionCliCommand, resolveCommandCompletionCandidates } from './commandRegistry';

async function readEagerStaticGraph(entryPoint: string): Promise<readonly string[]> {
  const cliRoot = projectPath();
  const { build } = createRequire(join(cliRoot, 'package.json'))('esbuild') as typeof import('esbuild');
  const { metafile } = await build({
    absWorkingDir: cliRoot,
    entryPoints: [entryPoint],
    outdir: 'unused-eager-graph',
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
    for (const dependency of inputs[current]?.imports ?? []) {
      if (!dependency.external && dependency.kind !== 'dynamic-import') {
        pending.push(dependency.path);
      }
    }
  }
  return [...eager].map((path) => path.replaceAll('\\', '/'));
}

describe('Action command admission cost', () => {
  it('does not project unrelated friendly command schemas for generic invoke and compiles only the single matched command via loadActionSpecAsync', async () => {
    const projections = vi.spyOn(schemaProjection, 'zodSchemaToJsonSchemaObject');
    const compilations = vi.spyOn(compileSingleCommandModule, 'compileActionCliCommands');
    const asyncLoads = vi.spyOn(actionSpecsAsyncModule, 'loadActionSpecAsync');
    try {
      expect(await resolveAdmittedActionCliCommand(['actions', 'invoke', 'inbox.get', '--input-json', '{}'])).toBeNull();
      expect(await resolveAdmittedActionCliCommand(['actions', 'unknown'])).toBeNull();
      expect(await resolveAdmittedActionCliCommand(['unknown'])).toBeNull();
      expect(projections).toHaveBeenCalledTimes(0);
      expect(compilations).toHaveBeenCalledTimes(0);
      expect(asyncLoads).toHaveBeenCalledTimes(0);

      const computeExec = await resolveAdmittedActionCliCommand(['project', 'compute', 'exec', '--on', 'machine_1', '--', 'echo', 'ok']);
      expect(asyncLoads).toHaveBeenCalledTimes(1);
      expect(asyncLoads).toHaveBeenCalledWith('projects.compute.exec');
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
      asyncLoads.mockClear();
      expect(await resolveAdmittedActionCliCommand(['actions', 'search', 'machine']))
        .toMatchObject({ actionId: 'action.spec.search' });
      expect(asyncLoads).toHaveBeenCalledTimes(1);
      expect(asyncLoads).toHaveBeenCalledWith('action.spec.search');
      expect(compilations).toHaveBeenCalledTimes(1);
      expect(compilations.mock.calls[0]?.[0]).toHaveLength(1);
      expect(projections.mock.calls.length).toBeLessThanOrEqual(2);

      // Shell completion for a matched command also compiles only that single command.
      projections.mockClear();
      compilations.mockClear();
      asyncLoads.mockClear();
      const completionCandidates = await resolveCommandCompletionCandidates(['project', 'script', 'run', '--']);
      expect(completionCandidates).toContain('--on');
      expect(asyncLoads).toHaveBeenCalledTimes(1);
      expect(asyncLoads).toHaveBeenCalledWith('projects.script.run');
      expect(compilations).toHaveBeenCalledTimes(1);
      expect(compilations.mock.calls[0]?.[0]).toHaveLength(1);
      expect(projections.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      asyncLoads.mockRestore();
      compilations.mockRestore();
      projections.mockRestore();
    }
  });

  it('fast-fails unknown flags before loading runtime execution or reading credentials', async () => {
    const command = await resolveAdmittedActionCliCommand(['project', 'compute', 'exec', '--badflag']);
    expect(command).not.toBeNull();
    const readCredentialsFn = vi.fn();
    const createExecutorFn = vi.fn();
    const output = captureConsoleText();
    try {
      await runCompiledActionCliCommand({
        command: command!,
        argv: ['project', 'compute', 'exec', '--badflag'],
        deps: { readCredentialsFn, createExecutorFn },
      });
      expect(output.text()).toContain('Unknown option: --badflag');
      expect(process.exitCode).toBe(1);
      expect(readCredentialsFn).not.toHaveBeenCalled();
      expect(createExecutorFn).not.toHaveBeenCalled();
    } finally {
      output.restore();
      process.exitCode = undefined;
    }
  });

  it('loads only the requested Action definition for workflow document commands', async () => {
    const eager = await readEagerStaticGraph('src/cli/actions/workflowDocumentCommands.ts');
    expect(eager.filter(path => path.endsWith('/actions/actionSpecs.ts'))).toEqual([]);
  }, 60_000);

  it('keeps plugin command admission out of the full Action CLI compiler', async () => {
    const eager = await readEagerStaticGraph('src/cli/commands/plugins.ts');
    expect(eager.filter(path => path.endsWith('/actions/compiledCommands.ts'))).toEqual([]);
  }, 60_000);

  it('keeps command-specific execution owners cold until the corresponding branch runs', async () => {
    const cases = [
      ['src/cli/commands/plugins.ts', '/plugins/authoring/packedTest.ts'],
      ['src/cli/commands/plugins.ts', '/cli/commands/pluginsManagementCommands.ts'],
      ['src/cli/commands/pluginsCatalogCommands.ts', 'src/daemon/controlClient.ts'],
      ['src/cli/commands/attach.ts', '/settings/accountSettings/bootstrapAccountSettingsContext.ts'],
      ['src/daemon/statusSnapshot.ts', '/daemon/service/installer.ts'],
      ['src/daemon/statusSnapshot.ts', '/daemon/controlClient.ts'],
    ] as const;
    for (const [command, owner] of cases) {
      const eager = await readEagerStaticGraph(command);
      expect.soft(eager.filter(path => path.endsWith(owner)), command).toEqual([]);
    }
  }, 60_000);

  it('keeps filesystem transfer and the compiled command runner out of generic Action admission', async () => {
    const eager = await readEagerStaticGraph('src/cli/commands/actions.ts');
    expect(eager.filter(path => path.endsWith('/actions/filesystemActionFamily.ts')
      || path.endsWith('/cli/actions/executeCommand.ts'))).toEqual([]);
  }, 60_000);

  it('keeps the bundled startup manifest below the full Action path table size', async () => {
    const manifest = await readFile(join(projectPath(),
      'src/plugins/projection/registry/sources/generatedBundledPluginManifests.ts'));
    expect(manifest.byteLength).toBeLessThan(150 * 1024);
    expect(manifest.toString()).not.toContain('BUNDLED_ACTION_CLI_COMMAND_PATHS');
  });

  it('keeps local Action dependency construction out of the credentialed routing graph', async () => {
    const eager = await readEagerStaticGraph('src/session/actions/createCliActionExecutorFromCredentials.ts');
    expect(eager.filter(path => path.endsWith('/createCliActionDeps.ts'))).toEqual([]);
  }, 60_000);

  it('keeps publishedHelp, compileSingleCommand, commandRegistry, and executeCommand static import graphs decoupled from monolithic protocol actionSpecs and runtime executors', async () => {
    const [publishedHelpEager, compileSingleEager, commandRegistryEager, executeCommandEager] = await Promise.all([
      readEagerStaticGraph('src/cli/actions/publishedHelp.ts'),
      readEagerStaticGraph('src/cli/actions/compileSingleCommand.ts'),
      readEagerStaticGraph('src/cli/commandRegistry.ts'),
      readEagerStaticGraph('src/cli/actions/executeCommand.ts'),
    ]);

    for (const [label, eager] of [
      ['publishedHelp', publishedHelpEager],
      ['compileSingleCommand', compileSingleEager],
      ['commandRegistry', commandRegistryEager],
      ['executeCommand', executeCommandEager],
    ] as const) {
      expect(eager.filter((path) => path.includes('actions/actionSpecs.ts')), `${label} -> actionSpecs`).toEqual([]);
      expect(eager.filter((path) => path.includes('actionSpecFamilies.generated.ts')), `${label} -> sync families`).toEqual([]);
    }

    // executeCommand front door must not statically pull heavy runtime/transport modules before flag validation.
    for (const heavyModule of [
      'workspaces/projectAccountRows',
      'session/transport/rpc/machineRpc',
      'session/actions/createCliActionExecutorFromCredentials',
      'agent/tools/happierTools/actionToolContext',
      'cli/commands/toolsSessionMcp',
      'cli/actions/adapters/savedSecretsInput',
      'cli/actions/executeCommandRuntime',
    ]) {
      expect(
        executeCommandEager.filter((path) => path.includes(heavyModule)),
        `executeCommand eager import of ${heavyModule}`,
      ).toEqual([]);
    }
  }, 60_000);
});
