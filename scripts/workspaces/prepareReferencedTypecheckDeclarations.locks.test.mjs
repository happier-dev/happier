import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createTempFixture } from '../../apps/stack/scripts/testkit/core/temp_fixture.mjs';
import { buildRunEnv } from '../../apps/stack/scripts/testkit/core/build_lock_fixture.mjs';
import { withDependencyRefresh } from '../../apps/stack/scripts/utils/proc/dependency_refresh.mjs';
import { prepareWorkspaceTypecheckDeclarations } from './prepareReferencedTypecheckDeclarations.mjs';
import { withWorkspaceBundleLock } from './workspaceBundleLock.mjs';
import { resolveWorkspacePackageBuildLockPath } from './workspacePackageBuildLock.mjs';

const buildScript = `node ${JSON.stringify(fileURLToPath(new URL('./buildTypeScriptPackageDist.mjs', import.meta.url)))} -p tsconfig.json`;

async function createDeclarationFixture(t, packages, build = buildScript) {
  const fixture = await createTempFixture(t, { prefix: 'happier-declaration-locks-' });
  const root = fixture.root;
  mkdirSync(fixture.path('node_modules'), { recursive: true });
  writeFileSync(fixture.path('package.json'), '{"private":true}');
  writeFileSync(fixture.path('pnpm-lock.yaml'), "lockfileVersion: '9.0'\nimporters: {}\n");
  writeFileSync(fixture.path('pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n  - "packages/*"\n');
  for (const name of ['cli', 'server', 'ui']) {
    mkdirSync(fixture.path('apps', name), { recursive: true });
    writeFileSync(fixture.path('apps', name, 'package.json'), JSON.stringify({ name: `@fixture/${name}`,
      ...(name === 'cli' ? { dependencies: Object.fromEntries(
        Object.keys(packages).map(name => [`@happier-dev/${name}`, 'workspace:*']),
      ) } : {}) }));
  }
  for (const [name, dependency] of Object.entries(packages)) {
    const dir = fixture.path('packages', name);
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `@happier-dev/${name}`, types: './dist/index.d.ts',
      scripts: { build },
      ...(dependency ? { dependencies: { [`@happier-dev/${dependency}`]: 'workspace:*' } } : {}) }));
    writeFileSync(join(dir, 'src/index.ts'), `export const ${name} = ${JSON.stringify(name)};\n`);
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { declaration: true, rootDir: 'src',
      outDir: 'dist', module: 'esnext', moduleResolution: 'bundler', types: [] }, include: ['src/**/*.ts'] }));
  }
  const env = { ...buildRunEnv(), CI: '1', HAPPIER_DEV_TARGET_EXECUTION: '',
    HAPPIER_STACK_HOME_DIR: root, HAPPIER_STACK_CANONICAL_HOME_DIR: root, HAPPIER_STACK_ENV_FILE: '',
    HAPPIER_STACK_SKIP_REFRESH_DEPS: '', HAPPIER_STACK_DISABLE_REFRESH_DEPS: '' };
  await withDependencyRefresh({ installDir: root, env }, async () => {});
  const prepare = signal => prepareWorkspaceTypecheckDeclarations(fixture.path('apps', 'cli'), {
    env, signal, workspaceImports: new Set(Object.keys(packages).map(name => `@happier-dev/${name}`)),
  });
  return { fixture, env, prepare };
}

// nl1 2026-11-17: declaration passes took the publication lock of every package in
// the consumer's closure for the whole emission, so the protocol package-dist
// publishers starved for 3.5 h behind passes that never wrote protocol's dist.
test('a declaration pass takes the publication locks of only the packages it emits', async t => {
  const { fixture, env, prepare } = await createDeclarationFixture(t, { base: null, leaf: 'base' });
  assert.deepEqual([...(await prepare(t.signal)).declarations].sort(), ['@happier-dev/base', '@happier-dev/leaf']);

  // A publisher holds the current base package's lock while only leaf changed.
  const baseDir = fixture.path('packages', 'base');
  const baseLock = resolveWorkspacePackageBuildLockPath(baseDir, JSON.parse(readFileSync(join(baseDir, 'package.json'), 'utf8')));
  await withWorkspaceBundleLock(async () => {
    writeFileSync(fixture.path('packages/leaf/src/index.ts'), 'export const leaf = "changed";\n');
    const result = await prepare(AbortSignal.any([t.signal, AbortSignal.timeout(20_000)]));
    assert.deepEqual(result.declarations, ['@happier-dev/leaf'], 'the pass emits leaf without waiting for the base publisher');
  }, { lockPath: baseLock, env, wait: false });
});

test('admitted declaration builds overlap for independent packages', async t => {
  const execution = await createTempFixture(t, { prefix: 'happier-declaration-overlap-' });
  const events = execution.path('events');
  const compiler = execution.path('compiler.mjs');
  writeFileSync(compiler, String.raw`
    import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { setTimeout } from 'node:timers/promises';
    const name = JSON.parse(readFileSync('package.json', 'utf8')).name;
    const events = ${JSON.stringify(events)};
    const dist = process.env.HAPPIER_WORKSPACE_DIST_OUTPUT_DIR;
    appendFileSync(events, name + ' start\n');
    await setTimeout(3000);
    mkdirSync(dist, { recursive: true });
    writeFileSync(join(dist, 'index.d.ts'), 'export declare const ready: true;\n');
    appendFileSync(events, name + ' end\n');
  `);
  const { prepare } = await createDeclarationFixture(t, { left: null, right: null },
    `node ${JSON.stringify(compiler)}`);
  t.mock.method(process, 'constrainedMemory', () => 16 * 1024 ** 3);
  const cores = t.mock.method(os, 'availableParallelism', () => 16);
  syncBuiltinESMExports();
  try {
    assert.deepEqual((await prepare(t.signal)).declarations.sort(), ['@happier-dev/left', '@happier-dev/right']);
  } finally {
    cores.mock.restore();
    syncBuiltinESMExports();
  }
  const transitions = readFileSync(events, 'utf8').trim().split('\n');
  assert.equal(transitions.length, 4);
  assert.ok(transitions.slice(0, 2).every(line => line.endsWith(' start')), transitions.join(', '));
});
