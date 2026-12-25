import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import type { BuildOptions, Metafile } from 'esbuild';

import { projectPath } from '@/projectPath';

const cliRoot = projectPath();

export type SourceModuleInputs = Metafile['inputs'];

/**
 * The modules reachable from `roots`, with their imports, as esbuild resolves them.
 *
 * All roots go into one bundle without chunk splitting: the module list is the same, but splitting the
 * CLI graph needs three times the memory (9 GB instead of 3.5 GB) and took a CI machine down.
 */
export async function readSourceModuleInputs(
  roots: readonly string[],
  options: Pick<BuildOptions, 'absWorkingDir' | 'conditions' | 'external' | 'packages' | 'plugins' | 'target'> = {},
): Promise<SourceModuleInputs> {
  const { build } = createRequire(join(cliRoot, 'package.json'))('esbuild') as typeof import('esbuild');
  const absWorkingDir = options.absWorkingDir ?? cliRoot;
  const sourcefile = 'source-module-graph-roots.js';
  const { metafile } = await build({
    platform: 'node',
    conditions: ['happier-source'],
    external: ['onnxruntime-node', '*.node'],
    ...options,
    absWorkingDir,
    stdin: {
      contents: roots.map((root, index) =>
        `export * as root${index} from ${JSON.stringify(isAbsolute(root) ? root : `./${root}`)};`).join('\n'),
      resolveDir: absWorkingDir,
      sourcefile,
    },
    format: 'esm',
    bundle: true,
    write: false,
    metafile: true,
    logLevel: 'silent',
  });
  const { [sourcefile]: _roots, ...inputs } = metafile.inputs;
  return inputs;
}

/**
 * Everything evaluated when `roots` load: their closure over static imports. A `require` in one of our
 * own modules stands inside a function (an ES module has none at its top level), so it waits for that call.
 */
export function eagerSourceModules(inputs: SourceModuleInputs, roots: readonly string[]): ReadonlySet<string> {
  const eager = new Set<string>();
  const pending = [...roots];
  while (pending.length > 0) {
    const path = pending.pop()!;
    if (eager.has(path)) continue;
    eager.add(path);
    const isOwnModule = /\.m?tsx?$|\/loadWorkflowNormalizer\.cjs$/.test(path) && !path.includes('node_modules/');
    for (const dependency of inputs[path]?.imports ?? []) {
      const isLazy = dependency.kind === 'dynamic-import' || (isOwnModule && dependency.kind === 'require-call');
      if (!dependency.external && !isLazy) pending.push(dependency.path);
    }
  }
  return eager;
}

/** The eager modules of each root on its own. */
export async function readEagerSourceModules(
  roots: readonly string[],
  options?: Parameters<typeof readSourceModuleInputs>[1],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const inputs = await readSourceModuleInputs(roots, options);
  return new Map(roots.map((root) => [root, [...eagerSourceModules(inputs, [root])]]));
}
