import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { expect, it, onTestFinished } from 'vitest';

import { load } from './loadWorkflowNormalizer.cjs';

it('loads the Workflow normalizer without a built Protocol package', () => {
  expect(typeof load()).toBe('function');
});

it('loads the normalizer from the installed Protocol package in a packed CLI, and only when it is needed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-workflow-normalizer-pack-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const write = async (path: string, content: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  };
  // Like the shipped package: an ES module with named exports only.
  await write('node_modules/@happier-dev/protocol/package.json', JSON.stringify({ name: '@happier-dev/protocol', type: 'module',
    exports: { './workflows/workflowPluginSourceV1': './workflow.js' } }));
  await write('node_modules/@happier-dev/protocol/workflow.js', "console.log('protocol'); export const normalizePluginWorkflowContributionV1 = () => 'normalized';");
  await write('package.json', JSON.stringify({ name: 'packed', type: 'module', exports: './dist/index.mjs',
    dependencies: { '@happier-dev/protocol': '*' } }));
  await write('src/index.ts', "import * as normalizer from './loadWorkflowNormalizer.cjs'; console.log('started'); console.log(normalizer.load()());");
  await copyFile(new URL('./loadWorkflowNormalizer.cjs', import.meta.url), join(root, 'src/loadWorkflowNormalizer.cjs'));
  const pkgroll = createRequire(import.meta.url).resolve('pkgroll/package.json');
  execFileSync(process.execPath, [join(dirname(pkgroll), 'dist/cli.mjs')], { cwd: root, stdio: 'pipe' });
  expect(execFileSync(process.execPath, [join(root, 'dist/index.mjs')], { cwd: root, encoding: 'utf8' }).trim().split('\n'))
    .toEqual(['started', 'protocol', 'normalized']);
});
