import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { projectPath } from '@/projectPath';

const cliRoot = projectPath();
const { build } = createRequire(join(cliRoot, 'package.json'))('esbuild') as typeof import('esbuild');

async function bundleSessionHostGraph(entryPoint: string) {
  const { metafile } = await build({
    absWorkingDir: cliRoot,
    entryPoints: [entryPoint],
    outdir: 'unused-session-host-boot-graph',
    platform: 'node',
    format: 'esm',
    bundle: true,
    write: false,
    metafile: true,
    conditions: ['happier-source'],
    external: ['onnxruntime-node', '*.node'],
    logLevel: 'silent',
  });
  return metafile!;
}

function readStaticClosure(inputs: Awaited<ReturnType<typeof bundleSessionHostGraph>>['inputs'], entryPoint: string): readonly string[] {
  const eager = new Set<string>();
  const pending = [entryPoint];
  while (pending.length > 0) {
    const path = pending.pop()!;
    if (eager.has(path)) continue;
    eager.add(path);
    for (const dep of inputs[path]?.imports ?? []) {
      if (!dep.external && dep.kind !== 'dynamic-import') pending.push(dep.path);
    }
  }
  return [...eager].map((p) => p.replaceAll('\\', '/'));
}

describe('session-host and configuration cold boot import graph', () => {
  it('loads the Session host readiness modules through a shared chunk and leaves Session work deferred', async () => {
    const command = 'src/cli/commands/sessionHost.ts';
    const { inputs } = await bundleSessionHostGraph(command);
    const deferred = inputs[command]?.imports.filter(dep => !dep.external && dep.kind === 'dynamic-import') ?? [];
    const readinessModules = [
      'src/agent/runtime/lifecycle/sessionHost.ts',
      'src/agent/runtime/lifecycle/sessionHostCredentialHold.ts',
      'src/api/connection/runWithRunnerHomeTransport.ts',
      'src/persistence.ts',
      'src/ui/logger.ts',
    ];
    expect(deferred.filter(dep => readinessModules.includes(dep.path))).toEqual([]);
    const shared = deferred.find(dep => dep.path === 'src/cli/commands/sessionHostReadiness.ts');
    expect(shared).toBeDefined();
    const ready = readStaticClosure(inputs, shared!.path);
    expect(ready).toEqual(expect.arrayContaining(readinessModules));
    expect(ready.filter(path => path.endsWith('src/cli/parseArgs.ts') || path.endsWith('runHostSessionRuntime.ts'))).toEqual([]);
  }, 180_000);

  it('keeps parseArgs and the root @happier-dev/agents barrel out of configuration and sessionHost', async () => {
    const [configEntry, hostEntry] = ['src/configuration.ts', 'src/agent/runtime/lifecycle/sessionHost.ts'] as const;
    const [config, host] = await Promise.all([bundleSessionHostGraph(configEntry), bundleSessionHostGraph(hostEntry)]);
    const configGraph = readStaticClosure(config.inputs, configEntry);
    const sessionHostGraph = readStaticClosure(host.inputs, hostEntry);

    expect(sessionHostGraph.filter(path => path.endsWith('src/api/session/sharedAccountUpdatesSocket.ts')),
      'a cold host does not load the socket implementation before accepting a Session').toEqual([]);

    for (const [name, graph] of [
      ['configuration', configGraph],
      ['sessionHost', sessionHostGraph],
    ] as const) {
      expect(
        graph.filter((p) => p.endsWith('src/cli/parseArgs.ts') || p.endsWith('packages/agents/src/index.ts')),
        `${name} static closure must not pull parseArgs or @happier-dev/agents root barrel`,
      ).toEqual([]);
    }
  }, 180_000);
});
