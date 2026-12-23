import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, it } from 'vitest';

import { projectPath } from '@/projectPath';

const cliRoot = projectPath();
const { build } = createRequire(join(cliRoot, 'package.json'))('esbuild') as typeof import('esbuild');

// Each remote tool server of a Session is its own small process, so what this entry loads is paid
// per server before the Agent sees the first tool. The account sign-in owners belong to the daemon.
it('starts without loading the account sign-in owners', async () => {
  const entryPoint = 'src/mcp/bridges/remoteMcpStdioBridge.ts';
  const { metafile } = await build({
    absWorkingDir: cliRoot, entryPoints: [entryPoint], outdir: 'unused-remote-bridge-graph',
    platform: 'node', format: 'esm', bundle: true, write: false, metafile: true,
    conditions: ['happier-source'], external: ['@happier-dev/*'], logLevel: 'silent',
  });
  const inputs = metafile!.inputs;
  const visited = new Set<string>();
  const workspaceImports = new Set<string>();
  const visit = (path: string) => {
    if (visited.has(path)) return;
    visited.add(path);
    for (const dependency of inputs[path]!.imports) {
      if (dependency.kind === 'dynamic-import') continue;
      if (dependency.external) workspaceImports.add(dependency.path);
      else visit(dependency.path);
    }
  };
  visit(entryPoint);
  expect([...workspaceImports]).toContain('@happier-dev/cli-common/connectedAccounts/materialError');
  expect([...workspaceImports]).not.toContain('@happier-dev/cli-common/connectedAccounts');
});
