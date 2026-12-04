import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { projectPath } from '@/projectPath';

const cliRoot = projectPath();
const { build } = createRequire(join(cliRoot, 'package.json'))('esbuild') as typeof import('esbuild');

async function readStaticClosure(entryPoint: string): Promise<readonly string[]> {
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
  const inputs = metafile!.inputs;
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
  it('keeps parseArgs and the root @happier-dev/agents barrel out of configuration and sessionHost', async () => {
    const [configGraph, sessionHostGraph] = await Promise.all([
      readStaticClosure('src/configuration.ts'),
      readStaticClosure('src/agent/runtime/lifecycle/sessionHost.ts'),
    ]);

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
