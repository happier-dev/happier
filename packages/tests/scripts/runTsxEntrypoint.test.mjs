import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveTsxEntrypointLaunchSpec } from './runTsxEntrypoint.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(here, '..');

test('resolveTsxEntrypointLaunchSpec prefers the tsx import hook path over shell-wrapper binaries', () => {
  const spec = resolveTsxEntrypointLaunchSpec({
    cwd: '/repo/packages/tests',
    entrypoint: 'src/testkit/stress/cli/stressComposeCli.ts',
    args: ['up'],
    processExecPath: '/node',
    requireResolve: (request) => {
      if (request === 'tsx/package.json') {
        return '/repo/node_modules/tsx/package.json';
      }
      throw new Error(`Unexpected request: ${request}`);
    },
    existsSync: (path) => path === '/repo/node_modules/tsx/dist/esm/index.mjs',
  });

  assert.deepEqual(spec, {
    command: '/node',
    args: [
      '--import',
      '/repo/node_modules/tsx/dist/esm/index.mjs',
      '/repo/packages/tests/src/testkit/stress/cli/stressComposeCli.ts',
      'up',
    ],
    env: {
      TSX_TSCONFIG_PATH: '/repo/packages/tests/tsconfig.json',
    },
  });
});

test('resolveTsxEntrypointLaunchSpec passes the tsx import hook to Node as a file URL on Windows', () => {
  // Node reads a bare `C:\…` `--import` value as a URL with scheme `c:` and refuses it.
  const spec = resolveTsxEntrypointLaunchSpec({
    cwd: 'C:\\repo\\packages\\tests',
    entrypoint: 'src\\testkit\\qaBed\\seedQaBedMain.ts',
    args: [],
    processExecPath: 'C:\\node\\node.exe',
    platform: 'win32',
    requireResolve: () => 'C:\\repo\\node_modules\\tsx\\package.json',
    existsSync: () => true,
  });

  assert.equal(spec.args[0], '--import');
  assert.match(spec.args[1], /^file:\/\/\/C:\/repo\/node_modules\/tsx\/dist\/esm\/index\.mjs$/);
});

test('packages/tests stress compose scripts use the node-safe tsx entrypoint runner', async () => {
  const packageJson = JSON.parse(await readFile(resolve(packageRoot, 'package.json'), 'utf8'));

  assert.match(
    String(packageJson?.scripts?.['stress:compose:up'] ?? ''),
    /node scripts\/runTsxEntrypoint\.mjs src\/testkit\/stress\/cli\/stressComposeCli\.ts up$/,
  );
  assert.match(
    String(packageJson?.scripts?.['stress:compose:down'] ?? ''),
    /node scripts\/runTsxEntrypoint\.mjs src\/testkit\/stress\/cli\/stressComposeCli\.ts down$/,
  );
  assert.match(
    String(packageJson?.scripts?.['stress:compose:status'] ?? ''),
    /node scripts\/runTsxEntrypoint\.mjs src\/testkit\/stress\/cli\/stressComposeCli\.ts status$/,
  );

  for (const key of ['stress:compose:up', 'stress:compose:down', 'stress:compose:status']) {
    assert.doesNotMatch(String(packageJson?.scripts?.[key] ?? ''), /\btsx\b/);
  }

  const nodeTestCommand = packageJson?.scripts?.['test:scripts:self']
    ?.split(' && ').find((command) => command.startsWith('node --test '));
  assert.ok(nodeTestCommand, 'expected a Node script self-test command');
  const nodeTestTargets = nodeTestCommand.slice('node --test '.length).split(' ')
    .map((target) => target.replaceAll('"', ''));
  assert.ok(
    globSync(nodeTestTargets, { cwd: packageRoot }).includes('scripts/runTsxEntrypoint.test.mjs'),
    'expected the script self-test lane to include runTsxEntrypoint.test.mjs',
  );
  assert.match(
    String(packageJson?.scripts?.test ?? ''),
    /\bhstack-exec\b.*--script=test:local\b/,
    'expected the default package test lane to delegate through the stack-safe local test entrypoint',
  );
  assert.match(
    String(packageJson?.scripts?.['test:local'] ?? ''),
    /\btest:scripts:self\b/,
    'expected the local package test lane to include the script self-test lane',
  );
});
