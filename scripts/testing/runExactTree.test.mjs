// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { INSTALL_MARKER, basisTreesRoot, estimateBasisInstallDisk, revisionInstallDir } from '../../apps/stack/scripts/build/source_revision_install_disk.mjs';
import { buildNativeAdmissionFixtureEnv, installNativeAdmissionFixture, processCensusEnv } from '../../apps/stack/scripts/testkit/core/native_admission_fixture.mjs';
import { writeFakeBin } from '../../apps/stack/scripts/testkit/core/fake_bin_harness.mjs';
import { UI_BROWSER_BUNDLE_PATHS } from '../../apps/ui/scripts/sourceUiAssetPaths.mjs';
import { resolveRemoteStackStorageDir } from '../../apps/stack/scripts/utils/dev_targets/stack_paths.mjs';
import { resolveHeavyweightMemoryFloorKiB } from '../../apps/stack/scripts/utils/dev_targets/command_resources.mjs';
import { assertValidationPackagesAvailable } from '../../apps/stack/scripts/utils/dev_targets/remote_validation_dependency_view.mjs';
import { createAdmissionBroker } from '../../apps/stack/scripts/utils/proc/admission_broker.mjs';
import { projectExactAdmission, requestAdmissionSample, runAdmittedTask } from '../../apps/stack/scripts/utils/proc/admission_client.mjs';
import { inspectDependencyInputs } from '../../apps/stack/scripts/utils/proc/dependency_refresh.mjs';
import { runExactTreeValidation, runGitTypecheckWorker, stageExactTreePhase } from '../workspaces/commitPackageTypecheck.mjs';
import { prepareExactTreeInput, prepareExactTreeRequest, retainStaleSubmission, takeStaleArrival } from './lib/exactTreeInput.mjs';
import { exactTestFailureKey } from './lib/exactTreeVerdict.mjs';
import { quickSlotRequest, runTest } from './runExactTree.mjs';

function fixture(t, { component = 'component', setupSource, changeLayout = true } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'happier-exact-input-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  mkdirSync(join(repo, component), { recursive: true });
  writeFileSync(join(repo, 'package.json'), '{"private":true}');
  writeFileSync(join(repo, 'pnpm-workspace.yaml'), `packages:\n  - '${component}'\n`);
  writeFileSync(join(repo, 'pnpm-lock.yaml'),
    `lockfileVersion: '9.0'\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\nimporters:\n  .: {}\n  ${component}: {}\n`);
  const source = join(repo, component, 'value');
  const bytes = Buffer.from([0, 0xff, 0x10, 0x0d, 0x0a]);
  writeFileSync(source, 'old\n');
  const generator = 'packages/protocol/scripts/generate-embedded-feature-policies.mjs';
  mkdirSync(join(repo, 'packages/protocol/scripts'), { recursive: true });
  writeFileSync(join(repo, generator), readFileSync(new URL(`../../${generator}`, import.meta.url)));
  mkdirSync(join(repo, '.github/feature-policy'), { recursive: true });
  const policyFile = '.github/feature-policy/preview.json';
  const setPolicy = name => writeFileSync(join(repo, policyFile), JSON.stringify({ buildPolicy: { allow: [name] } }) + '\n');
  setPolicy('red-policy');
  writeFileSync(join(repo, '.github/feature-policy/production.json'), '{}\n');
  setupSource?.(repo);
  git('add', '--', '.');
  git('-c', 'user.name=Exact Tree Test', '-c', 'user.email=exact-tree@example.invalid', 'commit', '-qm', 'Fixture');
  const base = git('rev-parse', 'HEAD');
  const baseTree = git('rev-parse', 'HEAD^{tree}');

  const patch = join(repo, 'candidate.patch');
  writeFileSync(source, 'red\n');
  writeFileSync(patch, execFileSync('git', ['diff', '--binary', 'HEAD', '--', component], { cwd: repo }));
  git('add', '--', component);
  writeFileSync(source, bytes, { mode: 0o755 });
  chmodSync(source, 0o755);
  if (changeLayout) symlinkSync('value', join(repo, component, 'alias'));
  setPolicy('green-policy');
  git('add', '--', component, policyFile);
  const greenPatch = join(repo, 'green.patch');
  writeFileSync(greenPatch, execFileSync('git', ['diff', '--binary', '--cached', 'HEAD', '--', component, policyFile], { cwd: repo }));
  const expectedGreen = git('write-tree');
  writeFileSync(source, 'unrelated staged change\n');
  git('add', '--', join(component, 'value'));
  writeFileSync(source, 'unrelated dirty change\n');
  return { repo, git, source, bytes, base, baseTree, patch, greenPatch, expectedGreen };
}

const command = ['--', 'node', '-e', 'process.exitCode = 0'];

test('each exact checkout reads its selected tree independently of prior payload output', async t => {
  const { prepareExactGateWorktree } = await import('../workspaces/commitPackageTypecheck.mjs');
  const { repo, git, base, baseTree, expectedGreen, bytes, source } = fixture(t);
  const green = git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit-tree', expectedGreen, '-m', 'Green');
  const first = join(repo, 'first');
  const second = join(repo, 'second');
  await prepareExactGateWorktree({ repo, state: first, ref: base, tree: baseTree });
  const firstManifest = join(first, 'package.json');
  writeFileSync(firstManifest, 'edited by payload');
  execFileSync('git', ['add', 'package.json'], { cwd: first });
  const replaced = join(first, 'pnpm-workspace.yaml');
  rmSync(replaced);
  symlinkSync(source, replaced);
  const generated = join(first, 'pnpm-lock.yaml');
  rmSync(generated);
  mkdirSync(generated);
  writeFileSync(join(generated, 'generated'), 'previous phase');
  rmSync(join(first, 'component/value'));
  writeFileSync(join(first, 'untracked-output'), 'previous phase');

  await prepareExactGateWorktree({ repo, state: second, ref: green, tree: expectedGreen });
  const secondManifest = join(second, 'package.json');
  assert.notEqual(statSync(firstManifest).ino, statSync(secondManifest).ino);
  assert.equal(readFileSync(secondManifest, 'utf8'), '{"private":true}');
  assert.equal(existsSync(join(second, 'untracked-output')), false);
  assert.deepEqual(readFileSync(join(second, 'pnpm-lock.yaml')), readFileSync(join(repo, 'pnpm-lock.yaml')));
  assert.deepEqual(readFileSync(join(second, 'component/value')), bytes);
  assert.deepEqual(readFileSync(join(second, 'pnpm-workspace.yaml')), readFileSync(join(repo, 'pnpm-workspace.yaml')));
  assert.equal(readFileSync(source, 'utf8'), 'unrelated dirty change\n');
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: second, encoding: 'utf8' }).trim(), green);
});

test('an explicit repository selects the named checkout and its patched tree from another checkout', t => {
  const caller = fixture(t);
  const selected = fixture(t, { component: 'selected' });
  const request = prepareExactTreeInput(caller.repo, [
    `--repo=${relative(caller.repo, selected.repo)}`, '--base', selected.base, '--component', 'selected',
    '--patch', relative(caller.repo, selected.greenPatch), ...command,
  ]);
  assert.equal(request.repo, selected.repo);
  assert.equal(request.green, selected.expectedGreen);
});

test('exact admission uses selected Git dependency inputs across paired trees, independent of the dirty checkout', async t => {
  const component = 'packages/fixture';
  const { repo, git, baseTree, patch, greenPatch } = fixture(t, { component, setupSource(root) {
    writeFileSync(join(root, 'pnpm-workspace.yaml'), [
      'packages:', "  - 'packages/[a-z]*'", '  - absent', 'patchedDependencies:',
      '  foo: fixes/foo.patch', '  bar: fixes/missing.patch', '',
    ].join('\n'));
    rmSync(join(root, 'pnpm-lock.yaml'));
    mkdirSync(join(root, 'fixes'));
    writeFileSync(join(root, 'fixes/foo.patch'), 'patch bytes\n');
    writeFileSync(join(root, component, 'test.test.ts'), '');
    writeFileSync(join(root, component, 'package.json'), '{"name":"fixture","dependencies":{"foo":"1"}}');
  } });
  const expected = await inspectDependencyInputs({ installDir: repo, runtimeIdentity: { platform: 'linux' } });
  writeFileSync(join(repo, 'fixes/foo.patch'), 'changed patch\n');
  const changed = await inspectDependencyInputs({ installDir: repo, runtimeIdentity: { platform: 'linux' } });
  const changedPatch = join(repo, 'changed.patch');
  writeFileSync(changedPatch, git('diff', '--binary', 'HEAD', '--', 'fixes/foo.patch') + '\n');
  writeFileSync(join(repo, component, 'package.json'), '{"name":"fixture","dependencies":{"foo":"2"}}');
  const request = await prepareExactTreeRequest(repo, ['--base', baseTree, '--component', component,
    '--red-patch', patch, '--patch', greenPatch, '--test', 'test.test.ts']);
  for (const tree of [request.red, request.green, request.baseline.tree]) {
    assert.equal(request.revisionInstalls[tree].nodeAbi, process.versions.modules);
    assert.equal(request.revisionInstalls?.[tree]?.[process.arch], expected.installIdentity);
  }
  const pair = await prepareExactTreeRequest(repo, ['--base', baseTree, '--component', component,
    '--red', '--patch', changedPatch, '--test', 'test.test.ts']);
  assert.equal(pair.revisionInstalls[pair.green][process.arch], changed.installIdentity);
  assert.equal(pair.revisionInstalls[pair.red][process.arch], expected.installIdentity);
});

test('a different worker Node ABI reuses only its own published exact install across a mixed rollout', async t => {
  const component = 'apps/cli';
  const { repo, baseTree } = fixture(t, { component });
  const env = { HAPPIER_STACK_STORAGE_DIR: repo, HAPPIER_STACK_PM_CACHE_BASE_DIR: repo };
  t.mock.property(process.versions, 'modules', '147');
  const request = await prepareExactTreeRequest(repo, ['--base', baseTree, '--component', component, '--', 'node', '--test', 'test.mjs']);
  const { revisionInstall } = await projectExactAdmission({ repoDir: repo, request, phase: 'GREEN' });
  const { nodeAbi, x64, arm64 } = revisionInstall;
  const legacy = { nodeAbi, x64, arm64 };
  const current = await inspectDependencyInputs({ installDir: repo, runtimeIdentity: { platform: 'linux' } });
  assert.equal(legacy.nodeAbi, '147');
  assert.equal(legacy[process.arch], current.installIdentity);
  t.mock.restoreAll();

  t.mock.property(process.versions, 'modules', '137');
  const { installIdentity } = await inspectDependencyInputs({ installDir: repo, runtimeIdentity: { platform: 'linux' } });
  const dir = revisionInstallDir(basisTreesRoot(env), installIdentity);
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  writeFileSync(join(dir, INSTALL_MARKER), JSON.stringify({ installIdentity, binPaths: [] }));
  assert.ok(await estimateBasisInstallDisk(legacy, env), 'older request has no key for the worker');
  assert.equal(await estimateBasisInstallDisk(revisionInstall, env), undefined);
  t.mock.restoreAll();
  t.mock.property(process.versions, 'modules', '999');
  assert.ok(await estimateBasisInstallDisk(revisionInstall, env), 'unknown ABI must reserve a cold install');
});

test('managed install offers use the publisher root with the worker ABI and architecture', async t => {
  const { repo, baseTree } = fixture(t);
  const { sourceRevisionTreesRoot } = await import('../../apps/stack/scripts/build/source_revision_install.mjs');
  const { resolveRemoteStackStatePaths } = await import('../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs');
  const command = ['--', 'node', '--test', 'test.mjs'];
  const request = await prepareExactTreeRequest(repo, ['--base', baseTree, '--component', 'component', ...command]);
  const { revisionInstall } = await projectExactAdmission({ repoDir: repo, request, phase: 'GREEN' });
  const publish = (root, installIdentity) => {
    const dir = revisionInstallDir(root, installIdentity);
    mkdirSync(join(dir, 'node_modules'), { recursive: true });
    writeFileSync(join(dir, INSTALL_MARKER), JSON.stringify({ installIdentity, binPaths: [] }));
  };
  for (const [name, abi, arch, placement] of [
    ['nl2', '147', 'x64', 'managed'],
    ['windows1-linux', '137', 'x64', 'login'],
    ['mac3-linux', '137', 'arm64', 'other-architecture'],
  ]) {
    const target = { name, platform: 'posix', repoDir: join(repo, 'mirror'), cliHomeDir: join(repo, name) };
    const { stackBaseDir } = resolveRemoteStackStatePaths(target, { stackName: 'release', runtimeMode: 'source-snapshot' });
    const publicationRoot = sourceRevisionTreesRoot(stackBaseDir);
    const env = { HAPPIER_STACK_STORAGE_DIR: resolveRemoteStackStorageDir(target.cliHomeDir), HAPPIER_STACK_PM_CACHE_BASE_DIR: repo };
    const login = { ...env, HAPPIER_STACK_STORAGE_DIR: join(repo, name, 'login-stacks') };
    t.mock.property(process.versions, 'modules', abi);
    t.mock.property(process, 'arch', arch);
    const keys = revisionInstall.nodeAbi === abi ? revisionInstall : revisionInstall.byNodeAbi[abi];
    if (placement === 'managed') publish(publicationRoot, keys[arch]);
    if (placement === 'login') publish(basisTreesRoot(login), keys[arch]);
    if (placement === 'other-architecture') publish(publicationRoot, keys.x64);
    const demand = await estimateBasisInstallDisk(revisionInstall, env);
    if (placement === 'managed') assert.equal(demand, undefined, name);
    else {
      assert.equal(demand.scratchRoot, publicationRoot, name);
      assert.equal(demand.identity, keys[arch], name);
      assert.ok(demand.requiredAdditionalBytes > 0, name);
    }
    t.mock.restoreAll();
  }
});

test('an explicit Windows run keeps the selected CLI tree and refuses paired Linux-only work', t => {
  const component = 'apps/cli';
  const { repo, base, baseTree } = fixture(t, { component });
  const selection = ['--component', component, '--base', base, '--windows-target', 'windows1-host'];
  const request = prepareExactTreeInput(repo, [...selection, ...command]);
  assert.equal(request.windowsTarget, 'windows1-host');
  assert.equal(request.green, baseTree);
  assert.throws(() => prepareExactTreeInput(repo, [...selection, '--red', ...command]),
    { code: 'exact-tree-invalid-windows-request' });
});

function cliSelectionFixture(t) {
  const component = 'apps/cli';
  const candidate = 'src/focused.test.ts';
  const integration = 'src/focused.integration.test.ts';
  const placed = 'src/subprocess/supervision/sessionHolder.target.test.ts';
  const classifier = 'apps/stack/scripts/utils/dev_targets/compiler_test_suites.mjs';
  const sourceIntegrationConfig = 'vitest.source.integration.config.ts';
  const { repo, git, baseTree } = fixture(t, { component, setupSource(root) {
    writeFileSync(join(root, component, 'package.json'), '{"name":"fixture-cli"}');
    mkdirSync(join(root, classifier, '..'), { recursive: true });
    writeFileSync(join(root, classifier), readFileSync(new URL(`../../${classifier}`, import.meta.url)));
    for (const file of [candidate, integration, placed]) {
      mkdirSync(join(root, component, file, '..'), { recursive: true });
      writeFileSync(join(root, component, file), '');
    }
    for (const file of ['vitest.config.ts', sourceIntegrationConfig, 'vitest.integration.config.ts',
      'src/test-setup.unit.ts', 'src/test-setup.ts']) {
      copyFileSync(new URL(`../../${component}/${file}`, import.meta.url), join(root, component, file));
    }
  } });
  const selection = ['--component', component, '--base', baseTree];
  return { repo, git, component, candidate, integration, placed, classifier, sourceIntegrationConfig, selection };
}

test('a stale direct Vitest request keeps its arrival across selection upgrades only for the same command', async t => {
  const { takeStaleArrival } = await import('./lib/exactTreeInput.mjs');
  const { repo, git, component, candidate, selection } = cliSelectionFixture(t);
  const patch = phase => {
    const file = join(repo, phase + '.patch');
    writeFileSync(join(repo, component, candidate), `// ${phase}\n`);
    writeFileSync(file, git('diff', '--binary', 'HEAD', '--', join(component, candidate)) + '\n');
    return file;
  };
  const args = [...selection, '--red-patch', patch('red'), '--patch', patch('green'),
    '--', 'pnpm', 'exec', 'vitest', 'run', candidate];
  const prepare = argv => {
    const { repo: root, ...request } = prepareExactTreeInput(repo, argv);
    assert.equal(root, repo);
    return request;
  };
  const current = prepare(args);
  const { focusedTestTrees, literalTests, cliTestPreparations, baseline, ...previous } = current;
  previous.baseline = { tree: current.base, tests: [], command: current.command };
  assert.deepEqual(baseline.literalTests, [candidate]);
  assert.deepEqual(literalTests, [candidate]);
  const id = randomUUID();
  const frame = join(tmpdir(), `exact-tree-${id}.stale.json`);
  const submittedAt = Date.now() - 1000;
  writeFileSync(frame, JSON.stringify({ repo, request: previous, submittedAt }), { flag: 'wx' });
  t.after(() => rmSync(frame, { force: true }));
  const changed = prepare([...args, '--maxWorkers=2']);
  assert.throws(() => takeStaleArrival(id, repo, changed), /identical/);
  assert.equal(takeStaleArrival(id, repo, current), submittedAt);
  assert.throws(() => takeStaleArrival(id, repo, current), { code: 'ENOENT' });
});

test('direct CLI unit files receive the named offer without promoting integration configs', async t => {
  const { repo, candidate, selection } = cliSelectionFixture(t);
  const admission = request => projectExactAdmission({ repoDir: repo, request, phase: 'GREEN' });
  const direct = prepareExactTreeInput(repo, [...selection, '--', 'pnpm', 'exec', 'vitest', 'run',
    '--config=./vitest.config.ts', candidate, '--maxWorkers=2']);
  const offer = await admission(direct);
  assert.equal(offer.focusedPair, true);
  assert.equal(offer.exactPreparationScope, 'host-native');
  assert.equal(offer.requiredTools, 'go');
  assert.equal(offer.explicitVitestArg, true);
  const integration = prepareExactTreeInput(repo, [...selection, '--', 'pnpm', 'exec', 'vitest', 'run',
    '--config=vitest.integration.config.ts', candidate]);
  assert.equal((await admission(integration)).focusedPair, undefined);
});

function cliSourceOnlyFixture(t) {
  const component = 'apps/cli';
  const parser = 'src/utils/proxy/parseProxyUrl.test.ts';
  const unknown = 'src/unknown.test.ts';
  const { repo, git, baseTree } = fixture(t, { component, setupSource(root) {
    writeFileSync(join(root, component, 'package.json'), '{"name":"fixture-cli"}');
    const inputs = [
      `${component}/vitest.config.ts`, `${component}/vitest.inMemory.config.ts`,
      `${component}/scripts/vitestPreparation.mjs`,
      'apps/stack/scripts/utils/dev_targets/remote_validation_workspace.mjs',
    ];
    for (const file of inputs) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      copyFileSync(new URL(`../../${file}`, import.meta.url), join(root, file));
    }
    mkdirSync(dirname(join(root, component, parser)), { recursive: true });
    const parserSource = readFileSync(new URL(`../../${component}/${parser}`, import.meta.url), 'utf8');
    writeFileSync(join(root, component, parser), parserSource.replace(/^\/\/ @happier-test-preparation source\n/u, ''));
    writeFileSync(join(root, component, unknown), 'export {};\n');
  } });
  const input = (files, { patch, options = [], launcherOptions = [] } = {}) => prepareExactTreeInput(repo,
    ['--base', baseTree, '--component', component, ...launcherOptions, ...(patch ? ['--patch', patch] : []),
      '--', 'pnpm', 'exec', 'vitest', 'run', '--maxWorkers=1', ...options, ...files]);
  const parserPath = join(component, parser);
  writeFileSync(join(repo, parserPath), '// @happier-test-preparation source\n' + readFileSync(join(repo, parserPath), 'utf8'));
  const patch = join(repo, 'source-preparation.patch');
  writeFileSync(patch, git('diff', '--binary', 'HEAD', '--', parserPath) + '\n');
  return { repo, git, parser, parserPath, unknown, input, patch };
}

test('one exact tree with named tests can take a quick slot, and pairs, priority runs and seeds stay in the queue', t => {
  const { repo, baseTree, patch } = fixture(t, { component: 'apps/ui', setupSource(root) {
    writeFileSync(join(root, 'apps/ui/package.json'), '{"name":"fixture-ui"}');
    writeFileSync(join(root, 'apps/ui/case.test.ts'), 'export {};\n');
  } });
  const input = (options, command = ['--', 'pnpm', 'exec', 'vitest', 'run', 'case.test.ts']) => quickSlotRequest(
    prepareExactTreeInput(repo, ['--base', baseTree, '--component', 'apps/ui', ...options, ...command]));
  assert.equal(input(['--patch', patch]).focusedWorktree, true);
  const named = input(['--patch', patch, '--test', 'case.test.ts'], []);
  assert.equal(named.focusedWorktree, true);
  assert.deepEqual(named.literalTests, ['case.test.ts'], 'a --test selection names the same files as a literal command');
  assert.equal(input(['--red', '--patch', patch]).focusedWorktree, undefined);
  assert.equal(input(['--queue-first', '--patch', patch]).focusedWorktree, undefined);
  assert.equal(input(['--patch', patch], ['--', 'pnpm', 'run', 'typecheck']).focusedWorktree, undefined);
  const { parser, input: cli } = cliSourceOnlyFixture(t);
  const seed = cli([parser], { launcherOptions: ['--seed-focused-checkout'] });
  assert.equal(quickSlotRequest(seed), seed);
});

test('named plugin tests can take a quick slot', t => {
  const component = 'packages/plugins/example';
  const { repo, baseTree, patch } = fixture(t, { component, setupSource(root) {
    writeFileSync(join(root, component, 'package.json'), '{"name":"@happier-dev/plugins-example"}');
    writeFileSync(join(root, component, 'case.test.ts'), 'export {};\n');
  } });
  const request = quickSlotRequest(prepareExactTreeInput(repo, ['--base', baseTree, '--component', component, '--patch', patch,
    '--', 'pnpm', 'exec', 'vitest', 'run', 'case.test.ts']));
  assert.equal(request.focusedWorktree, true);
});

test('one checkout seed requests focused custody for the exact CLI tree', t => {
  const { parser, input, patch } = cliSourceOnlyFixture(t);
  const launcherOptions = ['--seed-focused-checkout'];
  const seed = input([parser], { patch, launcherOptions });
  assert.equal(seed.focusedWorktree, true);
  assert.equal(seed.seedFocusedCheckout, true);
});

test('an explicit checkout seed batch carries the number of cold sources to one exact admission', async t => {
  const { parser, input, patch } = cliSourceOnlyFixture(t);
  const seed = input([parser], { patch, launcherOptions: ['--seed-focused-checkouts=3'] });
  assert.equal(seed.focusedWorktree, true);
  assert.equal(seed.seedFocusedCheckout, true);
  assert.equal(seed.seedFocusedCheckoutCount, 3);
  assert.equal((await projectExactAdmission({ repoDir: seed.repo, request: seed, phase: 'GREEN' })).seedFocusedCheckoutCount, 3);
  for (const count of ['0', '-1', '1.5', String(Number.MAX_SAFE_INTEGER)]) {
    assert.throws(() => input([parser], { patch, launcherOptions: [`--seed-focused-checkouts=${count}`] }),
      { code: 'exact-tree-invalid-seed-count' });
  }
});

test('ordinary literal CLI selection omits native tools only with a submitted source declaration', async t => {
  const { repo, git, parser, parserPath, unknown, input, patch } = cliSourceOnlyFixture(t);
  assert.equal(input([parser]).requiredTools, 'go', 'unsubmitted declarations cannot narrow preparation');
  const request = input([parser], { patch });
  assert.equal(request.requiredTools, undefined);
  assert.equal(request.cliTestPreparations[request.green].scope, 'cli-source-only');
  assert.deepEqual(request.focusedTestTrees, [request.green]);
  assert.deepEqual(request.command, ['env', `HAPPIER_EXACT_CLI_SOURCE_TESTS=${JSON.stringify([parser])}`,
    'pnpm', 'exec', 'vitest', 'run', '--maxWorkers=1', parser, '--config', 'vitest.inMemory.config.ts']);
  const offer = await projectExactAdmission({ repoDir: repo, request, phase: 'GREEN' });
  assert.equal(offer.entry, 'vitest');
  assert.equal(offer.requiredTools, undefined);
  assert.equal(offer.exactPreparationScope, undefined, 'this preparation still uses the ordinary Vitest memory key');
  assert.equal(input([parser, unknown], { patch }).requiredTools, 'go', 'mixed selections keep host setup');
  assert.equal(input([parser], { patch, options: ['--config=vitest.inMemory.config.ts'] }).requiredTools,
    'go', 'explicit configs keep their current preparation');
  const conflicting = join(repo, 'conflicting-preparation.patch');
  const authored = readFileSync(join(repo, parserPath), 'utf8');
  writeFileSync(join(repo, parserPath), authored.replace('// @happier-test-preparation source\n',
    '// @happier-test-preparation source\n// @happier-test-required-tools go\n'));
  writeFileSync(conflicting, git('diff', '--binary', 'HEAD', '--', parserPath) + '\n');
  assert.equal(input([parser], { patch: conflicting }).requiredTools, 'go', 'an authored tool keeps ordinary preparation');
});

test('an ordinary exact CLI retry carries its arrival across the source-only launcher transition', t => {
  const { repo, parser, unknown, input, patch } = cliSourceOnlyFixture(t);
  const current = input([parser], { patch });
  // The old planner derived Go and passed the original Vitest arguments on the same judged tree.
  const legacy = input([parser], { patch, launcherOptions: ['--required-tools=go'] });
  assert.equal(legacy.green, current.green);
  assert.equal(legacy.requiredTools, 'go');
  assert.equal(current.requiredTools, undefined);
  const submittedAt = Date.now();
  const arrivedAt = submittedAt - 60_000;
  const retain = request => {
    const id = randomUUID();
    t.after(() => rmSync(join(tmpdir(), `exact-tree-${id}.stale.json`), { force: true }));
    retainStaleSubmission({ id, repo, request, submittedAt, arrivedAt });
    return id;
  };
  const old = retain(legacy);
  const changedFlag = input([parser], { patch, options: ['--maxWorkers=2'] });
  assert.throws(() => takeStaleArrival(old, repo, changedFlag), /identical exact request/);
  assert.throws(() => takeStaleArrival(old, repo, input([unknown], { patch })), /identical exact request/);
  assert.throws(() => takeStaleArrival(old, repo, input([parser])), /identical exact request/);
  assert.equal(takeStaleArrival(old, repo, current), arrivedAt);
  assert.throws(() => takeStaleArrival(old, repo, current), { code: 'ENOENT' });

  const same = retain(current);
  assert.throws(() => takeStaleArrival(same, repo, legacy), /identical exact request/);
  assert.equal(takeStaleArrival(same, repo, current), arrivedAt);
});

test('named CLI exact phases separate proven host preparation from legacy Vitest memory history', async t => {
  const { repo, git, component, candidate, integration, placed, classifier, sourceIntegrationConfig, selection } = cliSelectionFixture(t);
  const placedRequest = prepareExactTreeInput(repo, [...selection, '--test', placed]);
  const opaqueRequest = prepareExactTreeInput(repo, [...selection, '--', 'pnpm', 'exec', 'vitest', 'run',
    '--config=vitest.integration.config.ts', candidate]);
  const aliasPatch = join(repo, 'alias.patch');
  rmSync(join(repo, component, candidate));
  symlinkSync('subprocess/supervision/sessionHolder.target.test.ts', join(repo, component, candidate));
  writeFileSync(aliasPatch, git('diff', '--binary', 'HEAD', '--', join(component, candidate)) + '\n');
  const pair = prepareExactTreeInput(repo, [...selection, '--red-patch', aliasPatch, '--test', candidate]);
  const policyPatch = join(repo, 'policy.patch');
  writeFileSync(join(repo, classifier), 'export function sourceTestNativeScope() {}\n');
  writeFileSync(policyPatch, git('diff', '--binary', 'HEAD', '--', classifier) + '\n');
  const changedPolicy = prepareExactTreeInput(repo, [...selection, '--patch', policyPatch, '--test', candidate]);
  const sourceIntegration = prepareExactTreeInput(repo, [...selection, '--test', integration]);
  const configPath = join(component, sourceIntegrationConfig);
  const setupPatch = join(repo, 'packaged-setup.patch');
  const sourceConfig = readFileSync(join(repo, configPath), 'utf8');
  writeFileSync(join(repo, configPath), sourceConfig.replace("globalSetup: ['./src/test-setup.unit.ts']",
    "globalSetup: ['./src/test-setup.integration.ts']"));
  writeFileSync(setupPatch, git('diff', '--binary', 'HEAD', '--', configPath) + '\n');
  const packagedSetup = prepareExactTreeInput(repo, [...selection, '--patch', setupPatch, '--test', integration]);
  const identity = (request, phase = 'GREEN') => projectExactAdmission({ repoDir: repo, request, phase });
  const [green, red, target, opaque, changed, sourceConfigOffer, packagedSetupOffer] = await Promise.all([
    identity(pair), identity(pair, 'RED'), identity(placedRequest), identity(opaqueRequest), identity(changedPolicy),
    identity(sourceIntegration), identity(packagedSetup)]);

  assert.equal(red.exactPreparationScope, undefined, 'the symlink keeps the mixed history');
  assert.equal(target.exactPreparationScope, undefined, 'placed Session preparation keeps the mixed history');
  assert.equal(changed.exactPreparationScope, undefined, 'a changed preparation policy keeps the mixed history');
  assert.equal(green.entry, opaque.entry, 'a retained broker must keep the original Vitest history key');
  assert.equal(green.requiredTools, 'go', 'the source phase still prepares host-native helpers');
  assert.equal(green.focusedPair, true, 'the regular named CLI unit phase qualifies for focused offer order');
  for (const offer of [red, target, opaque, changed, sourceConfigOffer, packagedSetupOffer]) {
    assert.equal(offer.focusedPair, undefined, 'heavier or unproven phases keep ordinary offer order');
  }

  const root = mkdtempSync(join(tmpdir(), 'hstk-cli-'));
  const gib = 1024 * 1024;
  const floorKiB = resolveHeavyweightMemoryFloorKiB(green.className);
  const key = JSON.stringify([opaque.className, opaque.component, opaque.entry, opaque.projects]);
  // Give the legacy peak a successful completion. An unattributed peak is
  // fallback data and expires on the first successful run of the class.
  writeFileSync(join(root, 'completed-slot-memory.jsonl'), JSON.stringify({
    resourceClass: opaque.className, exitCode: 0, peakWorkingSetKiB: 15 * gib,
  }) + '\n');
  writeFileSync(join(root, 'identity-kernel-peaks.json'), JSON.stringify({ [key]: [15 * gib] }));
  const broker = createAdmissionBroker({
    root, readCpuCapacity: () => 12, readCpuPressure: () => 0,
    sampleResources: () => ({ availableMemoryKiB: 10 * gib, totalMemoryKiB: 10 * gib }),
  });
  t.after(async () => {
    await broker.close();
    rmSync(root, { recursive: true, force: true });
  });
  await broker.start();
  const sample = admission => requestAdmissionSample(root, { kind: 'sample',
    identity: { ...admission, resourceClass: admission.className, floorKiB, autoHostMemoryFloorKiB: 0 } });
  const [hostOffer, sourceIntegrationOffer, packagedOffer, changedSetupOffer] = await Promise.all([
    sample(green), sample(sourceConfigOffer), sample(opaque), sample(packagedSetupOffer),
  ]);
  assert.equal(hostOffer.placementFit, 'ready', 'the proven source phase must not inherit packaged CLI peaks');
  assert.equal(sourceIntegrationOffer.placementFit, 'ready', 'the source integration config uses the host-only history');
  assert.equal(packagedOffer.placementFit, 'waiting');
  assert.equal(packagedOffer.identityFloorKiB, 15 * gib);
  assert.equal(changedSetupOffer.identityFloorKiB, packagedOffer.identityFloorKiB,
    'a source config with a changed global setup inherits the packaged floor');

  const client = fileURLToPath(new URL('../../apps/stack/scripts/utils/proc/admission_client.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [client, `--root=${root}`, `--repo=${repo}`, '--sample',
    `--class=${green.className}`, `--floor-kib=${floorKiB}`, `--identity-cwd=${component}`, '--projects=.', '--identity-arg=vitest'], {
    env: { ...process.env, HAPPIER_ADMISSION_SAMPLE_HOST_RESERVE_KIB: '0',
      HAPPIER_ADMISSION_SAMPLE_EXACT_PREPARATION_SCOPE: pair.cliTestPreparations[pair.green].scope },
  });
  assert.equal(JSON.parse(stdout).identityFloorKiB, hostOffer.identityFloorKiB);

  const result = await runAdmittedTask({ ...green, root, floorKiB, machine: 'fixture', repoDir: repo,
    cacheBaseDir: repo, env: {}, noWait: true, readJobPeakKiB: () => 4.25 * gib }, () => 0);
  assert.equal(result, 0, 'the real acquire uses the same profile as the source offer');
  while ((await requestAdmissionSample(root)).activeCount) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await sample(green)).identityFloorKiB, 4.5 * gib, 'the source acquire trains its own measured peak');
  assert.equal((await sample(opaque)).identityFloorKiB, 15 * gib, 'the source peak leaves the packaged history intact');
  const coldSibling = await sample({ ...opaque, entry: 'vitest sibling' });
  assert.equal(coldSibling.identityFloorKiB, 15 * gib, 'a cold sibling uses the ordinary history without the source peak');
});

test('Playwright setup leaves the redacted shared build failure in exact-tree output after scratch removal', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'happier-exact-playwright-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const logs = join(scratch, 'GREEN');
  const pnpm = join(scratch, 'pnpm.mjs');
  // Only the package-manager process is substituted. Playwright's global setup
  // and its logged subprocess run under the exact runner's inherited streams.
  writeFileSync(pnpm, `
    if (!process.argv.includes('build:shared')) process.exit(90);
    console.log('unrelated stdout');
    console.error('earlier progress' + '.'.repeat(10_000));
    console.error('SERVICE_ACCESS_TOKEN=' + 'x'.repeat(9_000) + 'fixture-credential');
    console.error('WorkspacePackageBuildError: Required workspace @fixture/shared: missing build input');
    process.exitCode = 17;
  `);
  const setup = new URL('../../packages/tests/src/testkit/uiE2e/globalSetup.ts', import.meta.url);
  const loader = new URL('../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url);
  const runner = new URL('./runExactTree.mjs', import.meta.url);
  const setupCommand = [process.execPath, '--conditions=happier-source', '--import', loader.href,
    '--input-type=module', '-e', `import setup from ${JSON.stringify(setup.href)}; await setup();`];
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { runTest } from ${JSON.stringify(runner.href)};
    await runTest({ phase: 'GREEN', expected: 0, cwd: process.cwd(), env: process.env, tests: [],
      command: ${JSON.stringify(setupCommand)} });
  `], { cwd: scratch, encoding: 'utf8', env: { ...process.env, npm_execpath: pnpm,
    HAPPIER_E2E_LOGS_DIR: logs, HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '0' } });
  const stderr = join(logs, 'playwright-global-setup/ui-e2e/server.sharedDeps.stderr.log');
  assert.ok(existsSync(stderr), result.stderr);
  rmSync(logs, { recursive: true });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /pnpm(?:\.cmd)? exited with code 17/);
  assert.match(result.stderr, /WorkspacePackageBuildError: Required workspace @fixture\/shared: missing build input/);
  assert.doesNotMatch(result.stderr, /fixture-credential|earlier progress|unrelated stdout/);
});

test('exact test failures retain payload time and the original outcome', async t => {
  const log = t.mock.method(console, 'log', () => {});
  const { repo } = fixture(t);
  const observations = [];
  const input = { cwd: repo, env: process.env, onCount: count => observations.push(count) };
  await assert.rejects(runTest({ ...input, phase: 'GREEN', expected: 0, tests: [],
    command: [process.execPath, '-e', 'process.exitCode = 4'] }), /expected exit 0, received 4/u);

  const file = 'setup.test.mjs';
  const runner = join(repo, 'vitest.mjs');
  // Substitute the Vitest executable at its process and reporter boundary.
  writeFileSync(runner, `import { writeFileSync } from 'node:fs';
    writeFileSync(process.env.HAPPIER_EXACT_VITEST_REPORT, JSON.stringify({ testResults: [], setupFailure: true }));
    process.exitCode = 1;
  `);
  await assert.rejects(runTest({ ...input, phase: 'RED', expected: 1, tests: [file],
    command: [process.execPath, runner, 'run', file] }), { code: 'exact-tree-test-setup-failed' });

  assert.deepEqual(observations, [null, 0]);
  const lines = log.mock.calls.map(call => call.arguments[0]);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^\[exact-tree\] GREEN exit=4 tests=\d+\.\d+s$/u);
  assert.match(lines[1], /^\[exact-tree\] RED tests=\d+\.\d+s$/u);
});

test('direct Vitest preserves argv and refuses partial execution of literal selections', async t => {
  const component = 'apps/ui';
  const files = ['first.test.ts', 'second.test.ts'];
  const { repo, baseTree } = fixture(t, { component, setupSource(root) {
    const cwd = join(root, component);
    for (const file of [...files, 'vitest.config.ts', 'package.json']) writeFileSync(join(cwd, file), '{}');
    // Substitute the Vitest executable at its process and result boundary.
    writeFileSync(join(cwd, 'vitest.mjs'), `
      import { writeFileSync } from 'node:fs';
      writeFileSync(process.env.HAPPIER_EXACT_VITEST_REPORT, JSON.stringify({
        testResults: [{ name: 'first.test.ts', executed: 1, passed: 1, failed: 0, assertionFailures: 0 }],
      }));
    `);
  } });
  const input = args => prepareExactTreeInput(repo, ['--component', component, '--base', baseTree, '--', ...args]);
  const command = ['env', 'MODE=fast', process.execPath, 'vitest.mjs', 'run', '-c', './vitest.config.ts',
    './first.test.ts', '-t', 'pattern.test.ts', '--maxWorkers=2'];
  const run = request => runTest({ ...request, cwd: join(repo, component), phase: 'GREEN', expected: 0, env: process.env });
  await run(input(command));
  const pair = input([...command, files[1]]);
  assert.deepEqual(pair.command, [...command, files[1]]);
  await assert.rejects(run(pair), { code: 'exact-tree-test-not-run', message: /second\.test\.ts/u });
  assert.deepEqual(pair.focusedTestTrees, [baseTree]);
  assert.equal(input([...command, 'other/**']).focusedTestTrees, undefined);
  assert.equal(input(['vitest', 'related', files[0]]).focusedTestTrees, undefined);
  assert.equal(input(['vitest', 'run', '--root', 'nested', files[0]]).focusedTestTrees, undefined);
});

test('literal Vitest inputs must exist in the submitted tree even when present locally', t => {
  const component = 'apps/cli';
  const { repo, baseTree } = fixture(t, { component });
  const input = args => prepareExactTreeInput(repo, ['--component', component, '--base', baseTree,
    '--', 'pnpm', 'exec', 'vitest', 'run', ...args]);
  for (const file of ['vitest.unit.config.ts', 'absent.test.ts']) writeFileSync(join(repo, component, file), '');
  assert.throws(() => input(['--config=vitest.unit.config.ts']), /vitest\.unit\.config\.ts.*absent/u);
  assert.throws(() => input(['absent.test.ts']), /absent\.test\.ts.*absent/u);
});

test('direct baseline drops only the added positional file while preserving a matching filter value', t => {
  const component = 'apps/ui';
  const { repo, git, baseTree } = fixture(t, { component, setupSource(root) {
    writeFileSync(join(root, component, 'existing.test.ts'), '');
  } });
  const added = 'added.test.ts';
  const patch = join(repo, 'added.patch');
  writeFileSync(join(repo, component, added), '');
  git('add', '--', join(component, added));
  writeFileSync(patch, git('diff', '--cached', 'HEAD', '--', join(component, added)) + '\n');
  const command = ['env', 'MODE=fast', 'pnpm', 'exec', 'vitest', 'run', 'existing.test.ts', '-t', added];
  const input = prepareExactTreeInput(repo, ['--component', component, '--base', baseTree,
    '--red-patch', patch, '--patch', patch, '--', ...command, added]);
  assert.throws(() => prepareExactTreeInput(repo, ['--component', component, '--base', baseTree,
    '--red', '--patch', patch, '--', ...command, added]), /added\.test\.ts.*absent/u);
  assert.deepEqual(input.baseline.command, command);
  assert.deepEqual(input.baseline.literalTests, ['existing.test.ts']);
});

test('named CLI tests collect both unit and source integration files and judge RED across the whole selection', async t => {
  const component = 'apps/cli';
  const files = ['src/unit.test.ts', 'src/attached.integration.test.ts'];
  const { repo, base } = fixture(t, { component, setupSource(root) {
    mkdirSync(join(root, component, 'src'));
    for (const file of files) writeFileSync(join(root, component, file), '');
  } });
  const cwd = join(repo, component);
  const input = prepareExactTreeInput(repo, ['--base', base, '--component', component,
    ...files.flatMap(file => ['--test', file])]);
  // Substitute only the Vitest executable. Its default config excludes integration files.
  const executable = [process.execPath, '-e', `
    const args = process.argv.slice(1);
    const integration = args.includes('vitest.source.integration.config.ts');
    const files = args.filter(file => file.endsWith('.test.ts') && integration === file.endsWith('.integration.test.ts'));
    const fail = files.includes(process.env.FAIL_FILE);
    const testResults = files.map(name => ({ name, passed: Number(!fail), failed: Number(fail), assertionFailures: Number(fail), executed: 1 }));
    require('node:fs').writeFileSync(process.env.HAPPIER_EXACT_VITEST_REPORT,
      JSON.stringify({ testResults, setupFailure: false, otherFailure: false, interrupted: false }));
    process.exitCode = fail || !files.length ? 1 : 0;
  `, '--', ...input.command.slice(4)];
  const check = (phase, failFile) => runTest({ ...input, cwd, phase, expected: phase === 'RED' ? 1 : 0,
    command: executable, env: { ...process.env, FAIL_FILE: failFile } });
  await check('GREEN', '');
  await check('RED', input.tests[1]);
  await check('RED', input.tests[0]);
  await assert.rejects(check('RED', ''), { code: 'exact-tree-test-unexpected-pass', message: /expected exit 1/ });
  await assert.rejects(check('GREEN', input.tests[1]), { code: 'exact-tree-test-assertion-failure', message: /expected exit 0/ });
});

test('CLI global setup build failure is a setup verdict even when RED expects exit 1', async t => {
  const component = 'apps/cli';
  const file = 'setup.test.mjs';
  const { repo } = fixture(t, { component, setupSource(repo) {
    const cwd = join(repo, component);
    writeFileSync(join(cwd, 'vitest.config.mjs'),
      'export default { test: { globals: true, globalSetup: ["./setup.mjs"] } };');
    writeFileSync(join(cwd, 'setup.mjs'), String.raw`
      export default function setup() {
        if (process.env.BUILD_FAILS === '1') {
          throw new Error('CLI test globalSetup prebuild failed (exit 1)\n\nsrc/definePlugin.ts(1831,7): error TS2322: fixture');
        }
      }
    `);
    writeFileSync(join(cwd, file), `
      aroundEach(async runTest => {
        if (process.env.BUILD_FAILS === 'around-setup') expect('around setup').toBe('ready');
        await runTest();
      });
      beforeEach(() => {
        if (process.env.BUILD_FAILS === 'before-each') expect('setup').toBe('ready');
        if (process.env.BUILD_FAILS === 'cleanup') return () => expect('cleanup').toBe('complete');
      });
      afterEach(() => {
        if (process.env.BUILD_FAILS === 'mixed-teardown') throw new Error('an unrelated teardown exception');
      });
      test("assertion RED", ({ onTestFinished }) => {
        if (['before-each', 'around-setup'].includes(process.env.BUILD_FAILS)) throw new Error('the test body should not run');
        if (process.env.BUILD_FAILS === 'unrelated') throw new Error('an unrelated exception');
        if (process.env.BUILD_FAILS === 'test-finished') {
          onTestFinished(() => { throw new Error('case-owned cleanup failed'); });
        }
        expect(1).toBe(['green', 'cleanup'].includes(process.env.BUILD_FAILS) ? 1 : 2);
      });
      const withSetup = test.extend({
        resource: async ({}, use) => {
          await Promise.resolve();
          if (!process.env.BUILD_FAILS?.startsWith('resource-ready')) expect('fixture setup').toBe('ready');
          await use('resource');
        },
      });
      withSetup('fixture setup failure', async ({ resource }) => {
        if (!process.env.BUILD_FAILS?.startsWith('resource-ready')) throw new Error('the test body should not run');
        if (process.env.BUILD_FAILS === 'resource-ready-unawaited') {
          expect(new Promise(resolve => setImmediate(() => resolve(resource)))).resolves.toBe('different value');
          return;
        }
        await expect(Promise.resolve(resource)).resolves.toBe('different value');
      });
      test('body timeout', { timeout: 20 }, () => new Promise(() => {}));
      test.skip("zero executed cases", () => expect(1).toBe(2));
    `);
  } });
  const cwd = join(repo, component);
  const { fileURLToPath } = await import('node:url');
  const vitest = new URL('../../node_modules/vitest/vitest.mjs', import.meta.url);
  const command = [process.execPath, fileURLToPath(vitest), 'run', file];
  const check = ({ named, fails, filter = file, args = ['-t', '^assertion RED$'], bodyCount = 1, deferRedFailures }) => {
    const counts = [];
    return runTest({
      component, cwd, phase: fails === 'green' ? 'GREEN' : 'RED', expected: fails === 'green' ? 0 : 1,
      tests: named ? [filter] : [],
      command: ['env', ...command.slice(0, -1), ...args, filter], env: { ...process.env, BUILD_FAILS: fails ?? '0' },
      onCount: count => counts.push(count), deferRedFailures,
    }).finally(() => assert.deepEqual(counts, [bodyCount]));
  };
  for (const [mode, named] of [['explicit command', false], ['named tests', true]]) {
    await t.test(mode, async () => {
      await assert.rejects(check({ named, fails: '1', bodyCount: 0, deferRedFailures: true }), {
        code: 'exact-tree-test-setup-failed',
      });
    });
    await t.test(`assertion in beforeEach (${mode})`, async () => {
      await assert.rejects(check({ named, fails: 'before-each', bodyCount: 0, deferRedFailures: true }), { code: 'exact-tree-test-setup-failed' });
    });
    await t.test(`assertion before aroundEach enters the test (${mode})`, async () => {
      await assert.rejects(check({ named, fails: 'around-setup', bodyCount: 0, deferRedFailures: true }), { code: 'exact-tree-test-setup-failed' });
    });
    await t.test(`assertion in beforeEach cleanup after a passing test body (${mode})`, async () => {
      await assert.rejects(check({ named, fails: 'cleanup' }), { code: 'exact-tree-test-unrelated-failure' });
    });
    await t.test(`assertion before a test.extend fixture provides its value (${mode})`, async () => {
      await assert.rejects(check({ named, args: ['-t', '^fixture setup failure$'], bodyCount: 0 }), { code: 'exact-tree-test-setup-failed' });
      await check({ named, fails: 'resource-ready', args: ['-t', '^fixture setup failure$'] });
    });
    await t.test(`body assertion and teardown exception (${mode})`, async () => {
      const [failure] = await check({ named, fails: 'mixed-teardown', deferRedFailures: true });
      assert.equal(failure.assertion, false);
    });
  }
  await check({});
  await check({ named: true });
  await check({ fails: 'green' });
  await assert.rejects(check({ fails: 'resource-ready-unawaited', args: ['-t', '^fixture setup failure$'] }),
    { code: 'exact-tree-test-unrelated-failure' });
  await assert.rejects(check({ fails: 'unrelated' }), { code: 'exact-tree-test-unrelated-failure' });
  for (const [fails, title] of [['unrelated', 'assertion RED'], ['test-finished', 'assertion RED'], ['timeout', 'body timeout']]) {
    const failures = await check({ fails, args: ['-t', `^${title}$`], deferRedFailures: true });
    assert.deepEqual(failures, [{ key: exactTestFailureKey(file, '', title), assertion: false }]);
  }
  await assert.rejects(check({ filter: 'missing.test.mjs', bodyCount: 0 }), { code: 'exact-tree-test-not-run' });
  await assert.rejects(check({ args: ['-t', 'zero executed cases'], bodyCount: 0 }), { code: 'exact-tree-test-not-run' });
});

test('a declared exact RED exception requires a matching test-body throw and the same passing GREEN case', async t => {
  const component = 'component';
  const file = 'recipient.test.mjs';
  const caseName = 'accepts the current enrollment';
  const title = `Recipients > ${caseName}`;
  const message = 'recipient_key_unavailable';
  const { repo, base } = fixture(t, { component, setupSource(root) {
    const cwd = join(root, component);
    writeFileSync(join(cwd, 'vitest.config.mjs'), 'export default { test: { globals: true } };');
    writeFileSync(join(cwd, 'collection.mjs'), `
      if (process.env.FIXTURE === 'collection') throw new Error(${JSON.stringify(message)});
    `);
    writeFileSync(join(cwd, file), `
      import './collection.mjs';
      beforeEach(() => {
        if (process.env.FIXTURE === 'setup') throw new Error(${JSON.stringify(message)});
      });
      afterEach(() => {
        if (process.env.FIXTURE === 'teardown') throw new Error(${JSON.stringify(message)});
      });
      describe('Recipients', () => {
        // Run this file but pass a different case, isolating declaration mismatch from a missing file.
        test.runIf(process.env.FIXTURE === 'different-green')('accepts another enrollment', () => {});
        test.skipIf(process.env.FIXTURE === 'different-green')(${JSON.stringify(caseName)}, async () => {
          if (['red', 'mixed'].includes(process.env.FIXTURE)) throw new Error(${JSON.stringify(message)});
          if (process.env.FIXTURE === 'wrong-error') throw new Error(${JSON.stringify(`${message}_other`)});
          if (process.env.FIXTURE === 'failed-green') expect(false).toBe(true);
        });
      });
    `);
    writeFileSync(join(cwd, 'neighbor.test.mjs'), `
      test('another recipient case', () => {
        if (['wrong-test', 'mixed'].includes(process.env.FIXTURE)) throw new Error(${JSON.stringify(message)});
      });
    `);
  } });
  const vitest = fileURLToPath(new URL('../../node_modules/vitest/vitest.mjs', import.meta.url));
  const selection = ['--base', base, '--component', component];
  const declaration = JSON.stringify({ file, name: title, message });
  const vitestArgs = ['--', process.execPath, vitest, 'run', file, 'neighbor.test.mjs'];
  const contract = ['--expect-red-error', declaration];
  const input = prepareExactTreeInput(repo, [...selection, '--red', ...contract, ...vitestArgs]);
  const cwd = join(repo, component);
  const check = (phase, scenario, overrides) => runTest({ ...input, cwd, phase, expected: phase === 'RED' ? 1 : 0,
    env: { ...process.env, FIXTURE: scenario }, ...overrides });

  await check('RED', 'red');
  await check('GREEN', 'green');
  await assert.rejects(check('RED', 'red', { expectedRedErrors: undefined }), { code: 'exact-tree-test-unrelated-failure' });
  for (const scenario of ['wrong-error', 'wrong-test', 'mixed', 'teardown']) {
    await assert.rejects(check('RED', scenario), { code: 'exact-tree-test-unrelated-failure' });
  }
  for (const scenario of ['setup', 'collection']) {
    await assert.rejects(check('RED', scenario), { code: 'exact-tree-test-setup-failed' });
  }
  await assert.rejects(check('GREEN', 'different-green'), { code: 'exact-tree-test-declared-case-mismatch' });
  await assert.rejects(check('GREEN', 'failed-green'), { code: 'exact-tree-test-assertion-failure' });

  for (const invalid of [
    [...contract, ...vitestArgs],
    ['--red', ...contract, ...command],
    ['--red', ...contract, '--test', 'neighbor.test.mjs'],
    ['--red', ...contract, ...contract, ...vitestArgs],
  ]) {
    assert.throws(() => prepareExactTreeInput(repo, [...selection, ...invalid]), { code: 'exact-tree-invalid-red-expectation' });
  }
});

test('reads only the named commit or tree and the supplied RED and GREEN patches', t => {
  const { repo, git, source, bytes, base, baseTree, patch, greenPatch, expectedGreen } = fixture(t);
  const inheritedIndex = git('write-tree');
  for (const input of [base, baseTree]) {
    const result = prepareExactTreeInput(repo, ['--base', input, '--component', 'component',
      '--patch', greenPatch, '--red-patch', patch, '--queue-first', ...command]);
    assert.equal(result.queueFirst, true);
    assert.equal(result.green, expectedGreen);
    assert.equal(git('show', `${result.red}:component/value`), 'red');
    assert.deepEqual(execFileSync('git', ['show', `${result.green}:component/value`], { cwd: repo }), bytes);
    assert.equal(git('show', `${result.green}:component/alias`), 'value');
    assert.match(git('ls-tree', `${result.green}:component`, '--', 'value'), /^100755 /u);
  }
  assert.equal(git('write-tree'), inheritedIndex);
  assert.equal(readFileSync(source, 'utf8'), 'unrelated dirty change\n');
});

test('rejects a patch that cannot apply exactly and a component outside the tree', t => {
  const { repo, git, baseTree, patch } = fixture(t);
  const inheritedIndex = git('write-tree');
  assert.throws(() => prepareExactTreeInput(repo, ['--base', baseTree, '--component', 'component',
    '--patch', patch, '--patch', patch, ...command]), { code: 'exact-tree-patch-rejected' });
  assert.throws(() => prepareExactTreeInput(repo, ['--base', baseTree, '--component', '../component', ...command]),
    { code: 'exact-tree-invalid-component' });
  assert.equal(git('write-tree'), inheritedIndex);
});

test('packet preflight refuses a Server integration spec excluded by the selected unit config', t => {
  const component = 'apps/server';
  const integration = 'sources/pending.integration.spec.ts';
  const unit = 'sources/pending.spec.ts';
  const { repo, base } = fixture(t, { component, setupSource(repo) {
    const cwd = join(repo, component);
    mkdirSync(join(cwd, 'sources'));
    writeFileSync(join(cwd, unit), 'test("loads pending work", () => {});');
    writeFileSync(join(cwd, integration), 'test("delivers pending work", () => {});');
    writeFileSync(join(cwd, 'vitest.unit.excludes.json'), JSON.stringify(['**/*.integration.spec.ts']));
    writeFileSync(join(cwd, 'vitest.config.ts'), `
      import exclude from './vitest.unit.excludes.json';
      export default { test: { include: ['sources/**/*.spec.ts'], exclude } };
    `);
    writeFileSync(join(cwd, 'vitest.integration.config.ts'), `
      export default { test: { include: ['sources/**/*.integration.spec.ts'] } };
    `);
  } });
  writeFileSync(join(repo, component, 'vitest.unit.excludes.json'), '[]');
  const argv = ['--base', base, '--component', component];
  assert.doesNotThrow(() => prepareExactTreeInput(repo, [...argv, '--test', unit]));
  assert.doesNotThrow(() => prepareExactTreeInput(repo, [...argv, '--', 'pnpm', 'exec', 'vitest', 'run',
    '--config', 'vitest.integration.config.ts', integration]));
  assert.throws(() => prepareExactTreeInput(repo, [...argv, '--test', integration]),
    { code: 'exact-tree-test-file-excluded' });
});

function prepareCliWorkerFixture(repo) {
  writeFileSync(join(repo, 'apps/cli/package.json'), '{"name":"cli-fixture"}');
  prepareServerProviderFixture(repo);
}

function prepareServerProviderFixture(repo) {
  // The selected tree supplies the Server provider generator.
  const proc = join(repo, 'apps/stack/scripts/utils/proc');
  mkdirSync(proc, { recursive: true });
  writeFileSync(join(proc, 'pm.mjs'), 'export async function ensureServerGeneratedProviderOutputs() {}');
}

test('exact placement accepts a compiler command before controller dependencies are installed', t => {
  const { repo, baseTree } = fixture(t);
  const command = ['node', 'scripts/workspaces/runTypeScriptCli.mjs', '--noEmit', 'foo.ts'];
  // Keep the controller cold even when the checkout running this test has TypeScript.
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier === 'typescript') throw Object.assign(new Error('TypeScript is not installed'), { code: 'MODULE_NOT_FOUND' });
    return next(specifier, context);
  } });
  t.after(() => hooks.deregister());
  const request = prepareExactTreeInput(repo, ['--base', baseTree, '--component', '.', '--', ...command]);
  assert.deepEqual(request.command, command);
  assert.equal(request.requiredTools, undefined);
  assert.equal(request.resourceClass, 'compilation');
});

test('exact project compilers reserve their project class while CLI tests keep focused admission', t => {
  const component = 'apps/cli';
  const { repo, baseTree } = fixture(t, { component, setupSource: root => writeFileSync(join(root, component, 'foo.test.ts'), '') });
  const input = (...args) => prepareExactTreeInput(repo, ['--base', baseTree, '--component', component, ...args]);
  const compiler = ['node', '../../scripts/workspaces/runTypeScriptCli.mjs', '--noEmit', '-p', 'tsconfig.json'];
  assert.equal(input('--', ...compiler).resourceClass, 'compilation-cli');
  assert.equal(input('--', 'env', 'CI=true', ...compiler.slice(0, -1), '../server/tsconfig.json').resourceClass, 'compilation-server');
  assert.equal(input('--', 'bash', '-c', 'cd ../.. && node scripts/workspaces/runTypeScriptCli.mjs -p apps/ui/tsconfig.json').resourceClass, 'compilation-ui');
  assert.equal(input('--class', 'compilation', '--', ...compiler).resourceClass, 'compilation');
  assert.equal(input('--', 'node', 'other.mjs', ...compiler).resourceClass, 'focused-validation-cli');
  assert.equal(input('--test', 'foo.test.ts').resourceClass, 'focused-validation-cli');
});

test('exact shell chains reserve the heaviest compiler class before dispatch', t => {
  const component = 'packages/protocol';
  const { repo, baseTree } = fixture(t, { component });
  const input = (script, ...flags) => prepareExactTreeInput(repo,
    ['--base', baseTree, '--component', component, ...flags, '--', 'bash', '-c', script]);
  const checks = 'pnpm run typecheck:local && pnpm --dir ../plugin-ui run typecheck:local';
  const request = input(checks);
  assert.equal(request.resourceClass, 'runtime-build');
  assert.equal(request.validationKind, 'typecheck');
  assert.deepEqual(request.command, ['bash', '-c', checks]);
  assert.equal(input(checks, '--class', 'compilation').resourceClass, 'compilation');

  const test = 'pnpm exec vitest run src/example.test.ts';
  assert.equal(input(test + ' && pnpm --dir ../../apps/ui run typecheck:local').resourceClass, 'compilation-ui');
  assert.equal(input(test + ' && pnpm --dir ../../apps/ui run typecheck:local').validationKind, undefined);
  assert.equal(input('pnpm run build && ' + test).resourceClass, 'package-dist');
  assert.equal(prepareExactTreeInput(repo,
    ['--base', baseTree, '--component', component, '--', 'pnpm', 'run', 'build']).resourceClass, 'package-dist');
  assert.equal(input('cd ../protocol && pnpm run build').resourceClass, 'package-dist');
  assert.equal(input(test + ' && ' + test).resourceClass, 'focused-validation');
});

test('exact compiler-only requests omit implicit Go and identify UI preparation from the compiler project', t => {
  const component = 'apps/cli';
  const { repo, baseTree } = fixture(t, { component, setupSource: root => writeFileSync(join(root, component, 'foo.test.ts'), '') });
  const input = (...args) => prepareExactTreeInput(repo,
    ['--base', baseTree, '--component', component, ...args]);
  const compiler = ['node', '../../scripts/workspaces/runTypeScriptCli.mjs', '--noEmit', '-p'];
  const cli = input('--', ...compiler, 'tsconfig.json');
  assert.equal(cli.validationKind, 'typecheck');
  assert.equal(cli.requiredTools, undefined);
  assert.equal(input('--required-tools=go', '--', ...compiler, 'tsconfig.json').requiredTools, 'go');
  const ui = input('--', ...compiler, '../ui/tsconfig.json');
  assert.equal(ui.prepareUiCompilerBundles, true);
  assert.equal(ui.requiredTools, undefined);
  assert.equal(input('--test', 'foo.test.ts').requiredTools, 'go');
});

test('exact placement counts a redirected Protocol build before website tests without interpreting failure handlers', t => {
  const component = 'apps/website';
  const { repo, baseTree } = fixture(t, { component });
  const input = (script, ...flags) => prepareExactTreeInput(repo,
    ['--base', baseTree, '--component', component, ...flags, '--', 'bash', '-c', script]);
  const build = 'pnpm --dir ../../packages/protocol run build';
  const script = build + ' > /tmp/ofpwf-protocol-build.log 2>&1 || { tail -20 /tmp/ofpwf-protocol-build.log; exit 3; }; '
    + 'pnpm exec vitest run --maxWorkers=1 src/r11/pages/html/plans.test.ts';
  assert.equal(input(script).resourceClass, 'package-dist');
  assert.equal(input(script, '--class', 'compilation').resourceClass, 'compilation');
  assert.equal(input('').resourceClass, 'focused-validation');
  assert.equal(input('unknown || ' + script).resourceClass, 'focused-validation');
  assert.equal(input('node report.mjs "pnpm run build" && pnpm exec vitest run').resourceClass, 'focused-validation');
  assert.equal(input('pnpm exec vitest run > log || ' + build).resourceClass, 'focused-validation');
  assert.equal(input('pnpm --dir "$package" run build > log').resourceClass, 'focused-validation');
  assert.equal(input(build + ' 2>"$log" || exit 3').resourceClass, 'package-dist');
  assert.equal(input('node report.mjs ">" || ' + build).resourceClass, 'focused-validation');
  for (const suffix of ['`printf :metadata`', '$(printf :metadata)', '${script}']) {
    assert.equal(input(build + suffix + ' > log').resourceClass, 'focused-validation', suffix);
  }
});

test('exact placement carries the Today PostgreSQL runner through its component shell without changing argv', t => {
  const component = 'apps/server';
  const { repo, baseTree } = fixture(t, { component });
  const command = ['bash', '-c',
    'cd ../.. && node packages/tests/scripts/run-extended-db-docker.mjs --db postgres --mode contract --contract-workspace server --contract-file "$1"',
    'bash', 'today.test.ts'];
  const request = prepareExactTreeInput(repo, ['--base', baseTree, '--component', component, '--', ...command]);
  assert.deepEqual(request.command, command);
  assert.equal(request.requiredTools, 'docker');
  assert.equal(request.resourceClass, 'focused-validation');
});

test('CLI compiler measurement submits only one exact compilation phase', t => {
  const component = 'apps/cli';
  const { repo, baseTree } = fixture(t, { component });
  const input = (resourceClass, ...phaseArgs) => prepareExactTreeInput(repo, ['--base', baseTree,
    '--component', component, '--class', resourceClass, '--measure-cli-compiler-memory', ...phaseArgs, ...command]);
  const request = input('compilation-cli');
  assert.equal(request.measureCliCompilerMemory, true);
  assert.equal(request.green, baseTree);
  assert.throws(() => input('compilation-cli', '--red'), { code: 'exact-tree-invalid-measurement' });
  assert.throws(() => input('focused-validation-cli'), { code: 'exact-tree-invalid-measurement' });
});

test('exact placement combines a direct database runner with CLI Go without treating data as a command', t => {
  const component = 'apps/cli';
  const { repo, baseTree } = fixture(t, { component });
  const input = args => prepareExactTreeInput(repo, ['--base', baseTree, '--component', component, '--', ...args]);
  const runner = '../../packages/tests/scripts/run-extended-db-docker.mjs';
  assert.equal(input(['env', 'MODE=test', 'node', runner, '--db', 'mysql']).requiredTools, 'go,docker');
  assert.equal(input(['sh', '-c', `node ${runner} --db postgres`]).requiredTools, 'go,docker');
  assert.equal(input(['bash', '-c', 'echo "$1"', 'bash', runner]).requiredTools, 'go');
  assert.equal(input(['node', 'other.mjs', runner]).requiredTools, 'go');
});

test('exact placement adds declared tools for opaque commands without replacing inferred tools or changing the payload', t => {
  const { repo, baseTree } = fixture(t, { component: 'apps/server' });
  const input = (...args) => prepareExactTreeInput(repo, ['--base', baseTree, '--component', 'apps/server', ...args]);
  const command = ['bash', '-c', [
    'set -eu',
    "node --input-type=module <<'JS'",
    'console.log("setting up DB contract")',
    'JS',
    'node ../../packages/protocol/scripts/generate-embedded-feature-policies.mjs',
    'pnpm --dir ../.. run test:db-contract:postgres:docker --contract-file sources/app/discussions/discussionReadCosts.postgres.dbcontract.spec.ts',
  ].join('\n')];
  const request = input('--required-tools=docker', '--', ...command);
  assert.equal(request.requiredTools, 'docker');
  assert.deepEqual(request.command, command);
  assert.equal(input('--required-tools=go,go', '--', 'node', '../../packages/tests/scripts/run-extended-db-docker.mjs',
    '--db', 'postgres').requiredTools, 'docker,go');
  assert.throws(() => input('--required-tools=docker,/bin/go', '--', ...command), { code: 'HSTACK_COMMAND_REQUIREMENTS_INVALID' });
});

test('reserves host helpers when the effective core Vitest command launches the CLI from source', t => {
  const component = 'packages/tests';
  const { repo, baseTree } = fixture(t, { component, setupSource(root) {
    for (const config of ['vitest.core.slow.config.ts', 'vitest.core.config.ts', 'vitest.core.fast.config.ts']) {
      writeFileSync(join(root, component, config), '');
    }
  } });
  const input = args => prepareExactTreeInput(repo, ['--base', baseTree, '--component', component, '--', ...args]);
  const runner = ['node', 'scripts/run-vitest-with-heartbeat.mjs'];
  const source = ['env', 'HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT=1'];
  const host = { requiredTools: 'go', preparationScope: 'host-native' };
  assert.deepEqual(pickPreparation(input([...runner, '--config', 'vitest.core.slow.config.ts'])),
    { ...host, preparationScope: 'session-targets' });
  assert.deepEqual(pickPreparation(input([...runner, '--config', 'vitest.core.slow.config.ts', '--config=vitest.core.config.ts'])), {});
  assert.deepEqual(pickPreparation(input([...source, ...runner, '--config=vitest.core.config.ts'])), host);
  assert.deepEqual(pickPreparation(input([...source, 'HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD=1',
    'pnpm', 'exec', 'vitest', 'run', '--config=vitest.core.fast.config.ts'])), host);
  assert.deepEqual(pickPreparation(input(['env', 'HAPPY_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT=0',
    ...runner, '--config=vitest.core.slow.config.ts'])), {});
  assert.equal(input(['node', 'some-other-script.mjs', '--config=vitest.core.slow.config.ts']).requiredTools, undefined);
});

test('exact composed custody demand reads the submitted tree instead of the controller file', t => {
  const component = 'packages/tests';
  const file = 'source-daemon.test.ts';
  const { repo, git, baseTree } = fixture(t, { component, setupSource(root) {
    writeFileSync(join(root, component, 'vitest.core.config.ts'), '');
    writeFileSync(join(root, component, file), 'export {};\n');
  } });
  const input = (...flags) => prepareExactTreeInput(repo, ['--base', baseTree, '--component', component, ...flags,
    '--', 'pnpm', 'exec', 'vitest', 'run', '--config=vitest.core.config.ts', file]);
  writeFileSync(join(repo, component, file), '// @happier-test-preparation host-native\nexport {};\n');
  assert.deepEqual(pickPreparation(input()), {}, 'an unsubmitted declaration has no effect on placement');
  const patch = join(repo, 'host-native.patch');
  writeFileSync(patch, git('diff', '--binary', 'HEAD', '--', join(component, file)) + '\n');
  rmSync(join(repo, component, file));
  assert.deepEqual(pickPreparation(input('--patch', patch)), { requiredTools: 'go', preparationScope: 'host-native' });
  assert.deepEqual(pickPreparation(input('--red-patch', patch)), { requiredTools: 'go', preparationScope: 'host-native' });
});

test('exact heartbeat admission keeps captured prerequisites after the working test header changes', async t => {
  const component = 'packages/tests';
  const file = 'source-docker.test.ts';
  const config = 'vitest.core.slow.config.ts';
  const { repo, baseTree } = fixture(t, { component, setupSource(root) {
    writeFileSync(join(root, component, config), '');
    writeFileSync(join(root, component, file), '// @happier-test-required-tools docker\nexport {};\n');
  } });
  const args = ['--base', baseTree, '--component', component, '--', 'node', 'scripts/run-vitest-with-heartbeat.mjs',
    '--config', config, file];
  const project = ({ green, requiredTools, preparationScope, resourceClass }) => ({ green, requiredTools, preparationScope, resourceClass });
  const expected = { green: baseTree, requiredTools: 'docker,go', preparationScope: 'host-native', resourceClass: 'validation' };
  assert.deepEqual(project(await prepareExactTreeRequest(repo, args)), expected);

  for (const header of ['docker,missing-executable', 'docker invalid']) {
    writeFileSync(join(repo, component, file), `// @happier-test-required-tools ${header}\nexport {};\n`);
    assert.deepEqual(project(await prepareExactTreeRequest(repo, args)), expected);
  }
});

test('prepares host Session helpers for the browser journeys whose daemon launches Sessions', t => {
  const component = 'packages/tests';
  const { repo, baseTree } = fixture(t, { component });
  const input = args => prepareExactTreeInput(repo, ['--base', baseTree, '--component', component, '--', ...args]);
  const spec = 'suites/ui-e2e/auth.oauth.provisioningChoice.optional.plain.github.spec.ts';
  for (const browser of [
    ['env', 'HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT=1', 'node', 'scripts/run-playwright-with-heartbeat.mjs',
      '--config', 'playwright.ui.config.mjs', spec],
    ['pnpm', 'exec', 'playwright', 'test', '--config=playwright.voice.config.mjs', spec],
  ]) {
    assert.deepEqual(pickPreparation(input(browser)), { requiredTools: 'go', preparationScope: 'host-native' });
  }
  assert.deepEqual(pickPreparation(input(['node', 'scripts/other.mjs', '--config', 'playwright.ui.config.mjs'])), {});
});

function pickPreparation({ requiredTools, preparationScope }) {
  return { ...(requiredTools ? { requiredTools } : {}), ...(preparationScope ? { preparationScope } : {}) };
}

async function workerFixture(t, { component = 'component', setupSource, setupInstall, workspaceLinks, tests = [],
  inputCommand = command, workerEnv = {}, changeLayout, scoped = false } = {}) {
  const { repo, git, baseTree, patch, greenPatch } = fixture(t, { component, setupSource, changeLayout });
  const request = await prepareExactTreeRequest(repo, ['--base', baseTree, '--component', component,
    '--red-patch', patch, '--patch', greenPatch, ...inputCommand]);
  const remote = scoped ? join(repo, '.happier-stack/cache/commit-typecheck-worker/controller-state/repo.git') : join(repo, 'worker.git');
  git('init', '--bare', '--quiet', remote);
  const gitIdentity = ['-c', 'user.name=Exact Tree Test', '-c', 'user.email=exact-tree@example.invalid'];
  const red = git(...gitIdentity, 'commit-tree', request.red, '-p', 'HEAD', '-m', 'RED');
  const green = git(...gitIdentity, 'commit-tree', request.green, '-p', red, '-m', 'GREEN');
  const ref = 'rolling-exact-tests-turn/a7ce26a8-88eb-4875-90e8-615b90ba54b5';
  if (!scoped) git('push', '--quiet', remote, `${green}:refs/heads/${ref}`);
  const storage = resolveRemoteStackStorageDir(join(repo, 'cli'));
  const { installIdentity } = await inspectDependencyInputs({ installDir: repo });
  const install = join(storage, 'source-revision-trees', 'installs', installIdentity);
  mkdirSync(join(install, 'node_modules'), { recursive: true });
  setupInstall?.(install);
  writeFileSync(join(install, '.happier-revision-tree.json'), JSON.stringify({ installIdentity, binPaths: [], workspaceLinks }));

  const toolingRoot = new URL('../../', import.meta.url).pathname;
  const toolingTree = process.env.HAPPIER_EXACT_TREE_TEST_TOOLING
    ?? execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: toolingRoot, encoding: 'utf8' }).trim();
  // Use the fixture Git store for judgment objects and the checkout's existing
  // object store for the runner, just as a warm worker has both kinds of objects.
  const localObjects = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-path', 'objects'],
    { cwd: toolingRoot, encoding: 'utf8' }).trim();
  writeFileSync(join(remote, 'objects/info/alternates'), `${localObjects}\n`);
  if (scoped) writeFileSync(join(repo, '.git/objects/info/alternates'), `${localObjects}\n`);
  const env = { ...process.env, HAPPIER_STACK_STORAGE_DIR: storage, ...workerEnv };
  const workerOptions = testCommand => ({
    ssh: { alias: 'linux-fixture', config: '/dev/null', cliHomeDir: join(repo, 'cli'), hostMemoryFloorKiB: 0 },
    remoteRepo: relative(homedir(), remote), controllerTree: toolingTree, entry: 'scripts/testing/runExactTree.mjs',
    args: ['--worker', `--ref=${ref}`], cwd: toolingRoot, env, request: { ...request, command: testCommand, tests },
    streamOutput: true,
  });
  // Substitute the SSH connection. The real worker shell, Git checkout,
  // dependency view, admission launcher, and scratch owner still run.
  const start = (testCommand, signal, onData, overrides) => runGitTypecheckWorker({
    ...workerOptions(testCommand), signal, ...overrides,
    spawnWorker(_command, sshArgs, options) {
      const child = spawn('bash', ['-c', sshArgs.at(-1)], { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
      child.stdout.setEncoding('utf8').on('data', onData);
      child.stderr.setEncoding('utf8').on('data', onData);
      return child;
    },
  });
  return { start, workerOptions, green, ref, repo, remote, git, request, toolingTree, env, baseTree, patch, greenPatch, install, installIdentity };
}

function warmExactToolingTip(git, remote) {
  // Warm workers already advertise the tooling tip. The fixture shares this
  // Git object store, so packing the entire repository is unnecessary.
  const toolingRoot = fileURLToPath(new URL('../../', import.meta.url));
  const toolingTip = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: toolingRoot, encoding: 'utf8' }).trim();
  git('--git-dir', remote, 'update-ref', 'refs/heads/rolling-exact-tooling', toolingTip);
}

const workerTest = process.platform === 'linux' ? test : test.skip;

for (const server of [false, true]) workerTest(server
  ? 'a claimed focused checkout refuses transitive Server generation before any setup'
  : 'a claimed focused checkout never installs after its publication disappears and the writer drains', {
  skip: process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS !== '1',
}, async t => {
  const { focusedSourceDirectory } = await import('../../apps/stack/scripts/utils/dev_targets/focused_worktree_pool.mjs');
  const { prepareExactGateWorktree } = await import('../workspaces/commitPackageTypecheck.mjs');
  const { CLI_SOURCE_ONLY_PREPARATION } = await import('../../apps/cli/scripts/vitestPreparation.mjs');
  const { repo, remote, ref, green, request, env, install, installIdentity } = await workerFixture(t, {
    component: 'apps/cli', changeLayout: false, setupSource(root) {
      writeFileSync(join(root, 'apps/cli/case.test.ts'), '// @happier-test-preparation source\nimport "./fixture.testkit";');
      writeFileSync(join(root, 'apps/cli/fixture.testkit.ts'), server ? 'import "../server/sources/example";' : 'export {};');
      mkdirSync(join(root, 'apps/server/sources'), { recursive: true });
      writeFileSync(join(root, 'apps/server/sources/example.ts'), 'export {};');
    },
  });
  const scratch = mkdtempSync('/var/tmp/hstack-');
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const source = focusedSourceDirectory(scratch);
  await prepareExactGateWorktree({ repo: remote, state: source, ref: green, tree: request.green });
  const workerRequest = join(repo, 'focused-worker.json');
  writeFileSync(workerRequest, JSON.stringify({ ...request, red: undefined, focusedWorktree: true, literalTests: ['case.test.ts'],
    cliTestPreparations: { [request.green]: { scope: CLI_SOURCE_ONLY_PREPARATION } } }));
  const installer = join(scratch, 'installed');
  writeFileSync(join(scratch, 'pnpm'), `#!/bin/sh
case " $* " in *" --lockfile-only "*) exit 0 ;; esac
touch "${installer}"
exit 1
`, { mode: 0o700 });
  if (!server) rmSync(install, { recursive: true });
  const result = spawnSync('systemd-run', ['--user', '--scope', '--quiet', '--slice=happier-jobs.slice',
    '--unit=happier-jobs-' + process.pid + '-' + randomUUID() + '.scope', process.execPath,
    fileURLToPath(new URL('./runExactTree.mjs', import.meta.url)), '--worker', `--ref=${ref}`, '--phase=GREEN'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', ...Array(7).fill('ignore'), 'pipe'],
    env: { ...buildNativeAdmissionFixtureEnv(env), HAPPIER_GIT_WORKER_REPOSITORY: remote,
      HAPPIER_GIT_WORKER_REQUEST: workerRequest, HAPPIER_DEV_TARGET_EXECUTION: '1',
      HAPPIER_EXACT_FOCUSED_SOURCE_CLAIMED: installIdentity, HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch,
      HAPPIER_EXACT_TEST_START_FD: '1', PATH: `${scratch}:${env.PATH}` } });
  const output = result.stdout + result.stderr;
  assert.match(output, /reused=true/u);
  assert.equal(existsSync(installer), false, output);
  assert.match(output, server ? /Server clients require a disk writer/u
    : new RegExp('no published dependency installation matches ' + installIdentity, 'u'));
  assert.equal(result.status, 80, output);
  assert.equal(existsSync(source), false, output);
  assert.equal(result.output[10], server ? 'needs-build\n' : '', output);
});

workerTest('a seed refuses missing custody or a borrowed checkout before materialization', {
  skip: process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS !== '1',
}, async t => {
  const { repo, remote, ref, request, env, installIdentity } = await workerFixture(t, { component: 'apps/cli' });
  const scratch = mkdtempSync('/var/tmp/hstack-');
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const workerRequest = join(repo, 'seed.json');
  writeFileSync(workerRequest, JSON.stringify({ ...request, red: undefined, focusedWorktree: true,
    seedFocusedCheckout: true, literalTests: ['case.test.ts'] }));
  writeFileSync(join(scratch, 'pnpm'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  for (const borrowed of [false, true]) {
    const result = spawnSync('systemd-run', ['--user', '--scope', '--quiet',
      '--slice=' + (borrowed ? 'happier-jobs' : 'happier-critical') + '.slice',
      '--unit=happier-jobs-' + process.pid + '-' + randomUUID() + '.scope', process.execPath,
      fileURLToPath(new URL('./runExactTree.mjs', import.meta.url)), '--worker', `--ref=${ref}`, '--phase=GREEN'],
    { encoding: 'utf8', env: { ...buildNativeAdmissionFixtureEnv(env), HAPPIER_GIT_WORKER_REPOSITORY: remote,
      HAPPIER_GIT_WORKER_REQUEST: workerRequest, HAPPIER_DEV_TARGET_EXECUTION: '1',
      ...(borrowed && { HAPPIER_EXACT_FOCUSED_SOURCE_CLAIMED: installIdentity }),
      HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch, PATH: `${scratch}:${env.PATH}` } });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 80, output);
    assert.match(output, /seed requires exclusive focused custody/u);
    assert.doesNotMatch(output, /checkout=/u);
  }
});

workerTest('one seed scope validates once and publishes every cold checkout for independent reuse', {
  skip: process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS !== '1',
}, async t => {
  const { once } = await import('node:events');
  const { claimFocusedWorktree, focusedIdleDirectories, focusedSourceDirectory } = await import(
    '../../apps/stack/scripts/utils/dev_targets/focused_worktree_pool.mjs');
  const { CLI_IN_MEMORY_VITEST_CONFIG, CLI_SOURCE_ONLY_PREPARATION } = await import('../../apps/cli/scripts/vitestPreparation.mjs');
  const vitest = new URL('../../node_modules/vitest/vitest.mjs', import.meta.url);
  const dependencyOwner = '../../apps/stack/scripts/utils/proc/dependency_refresh.mjs';
  const { request, remote, ref, repo, env, git, install } = await workerFixture(t, {
    component: 'apps/cli', changeLayout: false,
    inputCommand: ['--', 'node', 'vitest.mjs', 'run', 'case.test.mjs', '--config', CLI_IN_MEMORY_VITEST_CONFIG],
    setupSource(root) {
      const owner = 'apps/stack/scripts/utils/dev_targets/remote_validation_workspace.mjs';
      mkdirSync(dirname(join(root, owner)), { recursive: true });
      writeFileSync(join(root, owner), `export * from ${JSON.stringify(new URL('../../' + owner, import.meta.url).href)};`);
      writeFileSync(join(root, 'apps/cli/package.json'), '{"name":"fixture","type":"module"}');
      writeFileSync(join(root, 'apps/cli', CLI_IN_MEMORY_VITEST_CONFIG), 'export default { test: { globals: true } };');
      writeFileSync(join(root, 'apps/cli/vitest.mjs'), `
        process.argv[1] = ${JSON.stringify(fileURLToPath(vitest))};
        await import(${JSON.stringify(vitest.href)});
      `);
      writeFileSync(join(root, 'apps/cli/case.test.mjs'), `
        // @happier-test-preparation source
        import { readFileSync } from 'node:fs';
        test('validates the authored bytes only once', () => {
          expect([...readFileSync('value')]).toEqual([0, 255, 16, 13, 10]);
          console.log('SEED VALIDATED');
        });
      `);
    },
  });
  const sandbox = join(repo, 'scratch');
  mkdirSync(sandbox, { mode: 0o700 });
  const preload = join(repo, 'private-scratch.mjs');
  // Only the OS scratch location changes. The worker, Git, dependency lease,
  // suite and custody census run with their usual owners.
  writeFileSync(preload, `
    import { registerHooks } from 'node:module';
    registerHooks({ load(url, context, next) {
      const result = next(url, context);
      if (url !== ${JSON.stringify(new URL(dependencyOwner, import.meta.url).href)}) return result;
      return { ...result, source: String(result.source).replace("dirname(path) === '/var/tmp'",
        ${JSON.stringify('dirname(path) === ' + JSON.stringify(sandbox))}) };
    } });
  `);
  const fixtureEnv = processCensusEnv(repo, [process.pid], buildNativeAdmissionFixtureEnv(env));
  const installer = join(repo, 'installed');
  writeFakeBin({ root: repo, name: 'pnpm', content: `#!/bin/sh
case " $* " in *" --lockfile-only "*) exit 0 ;; esac
touch "${installer}"
exit 1
` });
  writeFakeBin({ root: repo, name: 'mktemp', content: `#!/bin/bash
if [[ "$*" == '-d /var/tmp/hstack-XXXXXX' ]]; then
  mkdir -m 700 -- "$SEED_SCRATCH" || exit
  printf '%s\\n' "$SEED_SCRATCH"
else
  exec /usr/bin/mktemp "$@"
fi
` });
  const workerRequest = join(repo, 'seed-worker.json');
  writeFileSync(workerRequest, JSON.stringify({ ...request, red: undefined, focusedWorktree: true, seedFocusedCheckout: true,
    seedFocusedCheckoutCount: 3, literalTests: ['case.test.mjs'],
    cliTestPreparations: { [request.green]: { scope: CLI_SOURCE_ONLY_PREPARATION } } }));
  const custody = new URL('../../apps/stack/scripts/utils/dev_targets/remote_execution_custody.sh', import.meta.url).pathname;
  const worker = new URL('./runExactTree.mjs', import.meta.url).pathname;
  const run = async (label, grant) => {
    const scratch = join(sandbox, 'hstack-' + label);
    const child = spawn('systemd-run', ['--user', '--scope', '--quiet', '--slice=happier-critical.slice', 'env',
      'HAPPIER_REMOTE_EXEC_LIFELINE=1', 'HAPPIER_REMOTE_EXEC_OWN_JOB_SCOPE=1', '/bin/bash',
      custody, 'run', join(repo, 'remote-exec', label + '.pid'), label,
      process.execPath, '--import', preload, worker, '--worker', `--ref=${ref}`, '--phase=GREEN'], {
      env: { ...fixtureEnv, TMPDIR: sandbox, SEED_SCRATCH: scratch, HAPPIER_EXACT_FOCUSED_SEED_COUNT: grant,
        HAPPIER_DEV_TARGET_EXECUTION: '1', HAPPIER_GIT_WORKER_REPOSITORY: remote, HAPPIER_GIT_WORKER_REQUEST: workerRequest },
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output += bytes; });
    const exited = once(child, 'close');
    t.after(async () => { child.stdin.end(); await exited; });
    const [exit] = await exited;
    assert.equal(existsSync(scratch), false, output);
    return { exit, output };
  };
  const insufficient = await run('seed01', '2');
  assert.equal(insufficient.exit, 80, insufficient.output);
  assert.match(insufficient.output, /requires a matching disk reservation/u);
  assert.doesNotMatch(insufficient.output, /checkout=/u);
  assert.deepEqual(focusedIdleDirectories(sandbox), []);
  const batch = await run('seed02', '3');
  assert.equal(batch.exit, 0, batch.output);
  assert.equal((batch.output.match(/SEED VALIDATED/gu) ?? []).length, 1, batch.output);
  assert.match(batch.output, /focused checkout seed retained=3\/3/u);
  assert.equal(existsSync(installer), false);
  assert.equal(existsSync(join(install, '.happier-revision-tree.json')), true);
  const claimed = [];
  for (let slot = 0; slot < 3; slot++) {
    const scratch = join(sandbox, `hstack-claim-${slot}`);
    mkdirSync(scratch, { mode: 0o700 });
    assert.equal(claimFocusedWorktree(scratch, remote), true, batch.output);
    const source = focusedSourceDirectory(scratch);
    assert.equal(git('-C', source, 'rev-parse', 'HEAD^{tree}'), request.green);
    assert.deepEqual([...readFileSync(join(source, 'apps/cli/value'))], [0, 255, 16, 13, 10]);
    claimed.push(statSync(source).ino);
  }
  assert.equal(new Set(claimed).size, 3);
  assert.deepEqual(focusedIdleDirectories(sandbox), []);
});

workerTest('a scoped focused worker reports its validated result through the process exit', async t => {
  const vitest = new URL('../../node_modules/vitest/vitest.mjs', import.meta.url);
  const { request, remote, ref, repo, env } = await workerFixture(t, {
    inputCommand: ['--', 'node', 'vitest.mjs', 'run', 'case.test.mjs'],
    setupSource(root) {
      const preparation = 'apps/stack/scripts/utils/dev_targets/remote_validation_workspace.mjs';
      mkdirSync(dirname(join(root, preparation)), { recursive: true });
      writeFileSync(join(root, preparation), `export * from ${JSON.stringify(new URL(`../../${preparation}`, import.meta.url).href)};`);
      writeFileSync(join(root, 'component/package.json'), '{"name":"fixture"}');
      writeFileSync(join(root, 'component/vitest.config.mjs'), `
        if (process.env.CASE === 'config') throw new Error('fixture config failed');
        export default { test: { globals: true } };`);
      writeFileSync(join(root, 'component/case.test.mjs'), `
        import { connect } from 'node:net';
        if (process.env.CASE === 'setup') throw new Error('fixture setup failed');
        test('checks the requested test', async () => {
          console.log('[exact-tree] GREEN verdict=green');
          if (process.env.RELEASE_PORT) await new Promise((resolve, reject) => {
            const socket = connect(Number(process.env.RELEASE_PORT), '127.0.0.1');
            socket.once('error', reject);
            socket.once('end', resolve);
          });
          expect(process.env.CASE).toBe('green');
        });
      `);
      writeFileSync(join(root, 'component/vitest.mjs'), `
        process.argv[1] = ${JSON.stringify(fileURLToPath(vitest))};
        await import(${JSON.stringify(vitest.href)});
      `);
    },
  });
  const scratch = mkdtempSync('/var/tmp/hstack-');
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  // The committed lockfile is checked by the real gate; only the installer executable is substituted.
  writeFileSync(join(scratch, 'pnpm'), `#!/bin/sh
if [ "$1" = exec ] && [ "$2" = vitest ]; then
  if [ "$CASE" = missing-runner ]; then exit 1; fi
  shift 2
  exec ${JSON.stringify(process.execPath)} vitest.mjs "$@"
fi
exit 0
`, { mode: 0o700 });
  const workerRequest = join(repo, 'focused-worker.json');
  const workerArgs = [fileURLToPath(new URL('./runExactTree.mjs', import.meta.url)), '--worker', `--ref=${ref}`, '--phase=GREEN'];
  const workerStdio = ['ignore', 'pipe', 'pipe', ...Array(7).fill('ignore'), 'pipe'];
  const workerEnv = { ...buildNativeAdmissionFixtureEnv(env), HAPPIER_GIT_WORKER_REPOSITORY: remote,
    HAPPIER_GIT_WORKER_REQUEST: workerRequest, HAPPIER_DEV_TARGET_EXECUTION: '1',
    HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch, HAPPIER_EXACT_TEST_START_FD: '1', PATH: `${scratch}:${env.PATH}` };
  for (const [scenario, status, diagnostic, startsVitest, usePackageRunner] of [
    ['worker-setup', 80, /Worker scratch has .* bytes free/u, false],
    ['config', 82, /fixture config failed/u, false],
    ['setup', 80, /fixture setup failed/u, true],
    ['assertion', 81, /expected 'assertion' to be 'green'/iu, true],
    ['green', 0, /GREEN exit=0 .*verdict=green/u, true],
    ['missing-runner', 82, /did not run the expected tests/u, false, true],
  ]) {
    const command = usePackageRunner ? ['pnpm', 'exec', 'vitest', 'run', 'case.test.mjs'] : request.command;
    writeFileSync(workerRequest, JSON.stringify({ ...request, command, red: undefined, focusedWorktree: true }));
    const result = spawnSync(process.execPath, workerArgs, { encoding: 'utf8', stdio: workerStdio,
      env: { ...workerEnv, CASE: scenario,
        ...(scenario === 'worker-setup' ? { HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES: String(Number.MAX_SAFE_INTEGER) } : {}),
      } });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, status, output);
    assert.match(output, diagnostic);
    if (startsVitest) assert.match(result.output[10], /^\d+\n$/u, output);
    else assert.equal(result.output[10], '', output);
  }

  const { once } = await import('node:events');
  const { createServer } = await import('node:net');
  const server = createServer().listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const connected = once(server, 'connection', { signal: t.signal });
  writeFileSync(workerRequest, JSON.stringify({ ...request, command: ['pnpm', 'exec', 'vitest', 'run', 'case.test.mjs'],
    red: undefined, focusedWorktree: true }));
  const child = spawn(process.execPath, workerArgs, { stdio: workerStdio, signal: t.signal,
    env: { ...workerEnv, CASE: 'green', RELEASE_PORT: String(server.address().port) } });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data; });
  const closed = once(child, 'close');
  const prematureExit = closed.then(() => assert.fail(`Vitest exited before live runner evidence: ${output}`));
  const [[held], [line]] = await Promise.race([Promise.all([connected, once(child.stdio[10], 'data')]), prematureExit]);
  t.after(() => held.destroy());
  assert.match(line.toString('utf8'), /^\d+\n$/u);
  held.end();
  assert.deepEqual(await closed, [0, null], output);
});

workerTest('ordinary UI checkout custody carries pre-payload assets into a second exact scope', {
  skip: process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS !== '1',
}, async t => {
  const { once } = await import('node:events');
  const { focusedIdleDirectories } = await import('../../apps/stack/scripts/utils/dev_targets/focused_worktree_pool.mjs');
  const { reapHistoricalTempRoots } = await import('../../apps/stack/scripts/utils/dev_targets/historical_temp_roots.mjs');
  const vitest = new URL('../../node_modules/vitest/vitest.mjs', import.meta.url);
  const dependencyOwner = '../../apps/stack/scripts/utils/proc/dependency_refresh.mjs';
  const { request, remote, ref, repo, env } = await workerFixture(t, {
    component: 'apps/ui',
    inputCommand: ['--', 'node', 'vitest.mjs', 'run', 'case.test.mjs'],
    setupInstall(install) {
      symlinkSync(fileURLToPath(new URL('../../node_modules/shiki', import.meta.url)), join(install, 'node_modules/shiki'), 'dir');
    },
    setupSource(root) {
      const write = (path, contents) => {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), contents);
      };
      for (const owner of [
        'apps/stack/scripts/utils/dev_targets/remote_validation_workspace.mjs',
        'apps/stack/scripts/utils/dev_targets/remote_commands.mjs',
        'apps/stack/scripts/utils/proc/dependency_refresh.mjs',
        'apps/ui/scripts/prepareSourceUiAssets.mjs',
        'apps/ui/scripts/prepareUiBrowserBundles.mjs',
      ]) write(owner, `export * from ${JSON.stringify(new URL('../../' + owner, import.meta.url).href)};`);
      write('packages/plugin-sdk/src/ui/hostedHtmlGuestEntry.ts', 'window.fixtureGuest = true;');
      write('packages/plugin-ui/src/hostedHtml/hostedHtmlKit.ts', 'export function installHappierHtmlKit() {}');
      write('apps/ui/sources/components/stream/renderers/webview/entry.tsx', 'window.fixtureStream = true;');
      write('apps/ui/sources/components/artifacts/fixtures.ts', 'export {};');
      write('apps/ui/sources/components/plugins/hostedWeb/fixtures.ts', 'export {};');
      write('apps/ui/sources/text/_all.ts', "export const SUPPORTED_LANGUAGE_CODES = ['en'];");
      write('apps/ui/package.json', '{"name":"@fixture/ui","type":"module"}');
      for (const config of ['vitest.config.ts', 'vitest.integration.config.ts']) {
        write(`apps/ui/${config}`, 'export default { test: { globals: true } };');
      }
      write('apps/ui/vitest.mjs', `
        process.argv[1] = ${JSON.stringify(fileURLToPath(vitest))};
        await import(${JSON.stringify(vitest.href)});
      `);
      write('apps/ui/case.test.mjs', `
        import { createHash } from 'node:crypto';
        import { readFileSync, statSync, writeFileSync } from 'node:fs';
        test('uses the producer output and may overwrite the worktree file', () => {
          const output = ${JSON.stringify(UI_BROWSER_BUNDLE_PATHS.hostedGuest)};
          const prepared = readFileSync(output, 'utf8');
          expect(prepared).toMatch(/fixtureGuest/);
          const digest = createHash('sha256').update(prepared).digest('hex');
          const scope = readFileSync('/proc/self/cgroup', 'utf8').trim().split('/').at(-1);
          console.log('SCOPE ' + scope + ' INODE ' + statSync('../..').ino + ' ASSET ' + digest);
          if (process.env.PILOT_CASE !== 'first') return;
          writeFileSync(output, 'payload rewrote the generated asset');
          throw new TypeError('the lane has a broken test');
        });
      `);
    },
  });
  const workerRequest = join(repo, 'focused-ui-worker.json');
  const sandbox = join(repo, 'scratch');
  mkdirSync(sandbox, { mode: 0o700 });
  const preload = join(repo, 'private-scratch.mjs');
  // Redirect only the production /var/tmp placement boundary. Both scopes,
  // their cleanup, Git checkout and the selected UI producer remain real.
  writeFileSync(preload, `
    import { registerHooks } from 'node:module';
    registerHooks({ load(url, context, next) {
      const result = next(url, context);
      if (url !== ${JSON.stringify(new URL(dependencyOwner, import.meta.url).href)}) return result;
      return { ...result, source: String(result.source).replace("dirname(path) === '/var/tmp'",
        ${JSON.stringify('dirname(path) === ' + JSON.stringify(sandbox))}) };
    } });
  `);
  const fixtureEnv = processCensusEnv(repo, [process.pid], buildNativeAdmissionFixtureEnv(env));
  // Exact validation still checks the committed lockfile. The fixture has no
  // dependency installation beyond the selected published view.
  writeFakeBin({ root: repo, name: 'pnpm', content: '#!/bin/sh\nexit 0\n' });
  writeFakeBin({ root: repo, name: 'mktemp', content: `#!/bin/bash
if [[ "$*" == '-d /var/tmp/hstack-XXXXXX' ]]; then
  mkdir -m 700 -- "$PILOT_SCRATCH" || exit
  printf '%s\\n' "$PILOT_SCRATCH"
else
  exec /usr/bin/mktemp "$@"
fi
` });
  const run = async (label, scratch, { extraArgs = [], status = 0 } = {}) => {
    writeFileSync(workerRequest, JSON.stringify({ ...request, red: undefined, focusedWorktree: true,
      literalTests: ['case.test.mjs'], command: [...request.command, ...extraArgs] }));
    const custody = new URL('../../apps/stack/scripts/utils/dev_targets/remote_execution_custody.sh', import.meta.url).pathname;
    const worker = new URL('./runExactTree.mjs', import.meta.url).pathname;
    const child = spawn('systemd-run', ['--user', '--scope', '--quiet', '--slice=happier-critical.slice', 'env',
      'HAPPIER_REMOTE_EXEC_LIFELINE=1', 'HAPPIER_REMOTE_EXEC_OWN_JOB_SCOPE=1', '/bin/bash',
      custody, 'run', join(repo, 'remote-exec', label + '.pid'), label,
      process.execPath, '--import', preload, worker, '--worker', `--ref=${ref}`, '--phase=GREEN'], {
      env: { ...fixtureEnv, TMPDIR: sandbox, PILOT_CASE: label, PILOT_SCRATCH: scratch,
        HAPPIER_DEV_TARGET_EXECUTION: '1', HAPPIER_GIT_WORKER_REPOSITORY: remote,
        HAPPIER_GIT_WORKER_REQUEST: workerRequest, HAPPIER_UI_POSTINSTALL_TASKS: '[]' },
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output += bytes; });
    const exited = once(child, 'close');
    t.after(async () => { child.stdin.end(); await exited; });
    assert.deepEqual(await exited, [status, null], output);
    assert.equal(existsSync(scratch), false, output);
    const match = /SCOPE (happier-jobs-[^ ]+\.scope) INODE (\d+) ASSET ([\da-f]{64})/u.exec(output);
    assert.ok(match, output);
    const counts = [...output.matchAll(/phase=source-asset-input-reuse compiled=(\d+)/gu)].map(match => Number(match[1]));
    t.diagnostic(label + ': ' + output.split('\n').filter(line => /checkout=|SCOPE |source-asset-input-reuse|retained focused checkout/u.test(line)).join('\n'));
    return { scope: match[1], inode: match[2], asset: match[3], counts };
  };
  const alternate = await run('alternate', join(sandbox, 'hstack-uip000'), { extraArgs: ['--config', 'vitest.integration.config.ts'] });
  const first = await run('first', join(sandbox, 'hstack-uip001'), { status: 83 });
  const second = await run('second', join(sandbox, 'hstack-uip002'));
  assert.notEqual(first.scope, second.scope);
  assert.equal(alternate.inode, first.inode);
  assert.equal(first.inode, second.inode);
  assert.equal(first.asset, second.asset);
  assert.deepEqual(alternate.counts, [3]);
  assert.deepEqual(first.counts, [4], 'the authored profile must not reuse a capture from an alternate Vitest config');
  assert.deepEqual(second.counts, [0], 'the second scoped exact test should restore the first pre-payload capture');

  const pending = focusedIdleDirectories(sandbox);
  assert.equal(pending.length, 1);
  // Both real scopes are terminal. The test-local empty proc snapshot
  // represents the idle worker state in which pressure can evict the entry.
  const proc = join(repo, 'idle-proc');
  mkdirSync(proc);
  const retired = await reapHistoricalTempRoots(sandbox, proc, {
    registeredDirectories: pending, minimumAgeMs: null, singleDevice: true,
  });
  assert.deepEqual(retired.reclaimedDirectories, pending);
  assert.deepEqual(focusedIdleDirectories(sandbox), []);
});

async function assertExactSourceIsolation(t, separateScopes) {
  const { once } = await import('node:events');
  const { createServer } = await import('node:net');
  const { createInterface } = await import('node:readline');
  const scratch = mkdtempSync('/tmp/ha-cwd-');
  const endpoint = join(scratch, 'observe.sock');
  const sockets = new Set();
  let previous;
  let firstScope;
  let secondScope;
  const parked = Promise.withResolvers();
  let previousResponded = false;
  let overlap = false;
  let observedGreen = false;
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const lines = createInterface({ input: socket });
    lines.once('line', line => {
      const [phase, inode, scope] = line.split(' ');
      if (phase === 'HOLD') {
        parked.resolve(socket);
      } else if (phase === 'RED') {
        firstScope = scope;
        previous = { socket, lines, inode };
        socket.once('close', () => { previous = undefined; });
        socket.write('ready\n');
      } else {
        observedGreen = true;
        secondScope = scope;
        const end = () => socket.end();
        if (!previous) return end();
        const reader = previous;
        reader.socket.once('close', end);
        reader.lines.once('line', response => {
          previousResponded = response === reader.inode;
          overlap = response === inode;
          end();
        });
        reader.socket.write('observe\n');
      }
    });
  });
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
    rmSync(scratch, { recursive: true, force: true });
  });
  server.listen(endpoint);
  await once(server, 'listening');

  const { request, remote, git, repo, env, toolingTree } = await workerFixture(t, {
    scoped: true,
    inputCommand: ['--', process.execPath, 'observe-phase.mjs', endpoint],
    setupSource(root) {
      writeFileSync(join(root, 'component/observe-phase.mjs'), `
        import { spawn } from 'node:child_process';
        import { once } from 'node:events';
        import { readFileSync, statSync } from 'node:fs';
        import { createConnection } from 'node:net';
        import { createInterface } from 'node:readline';
        const endpoint = process.argv[2];
        const scope = readFileSync('/proc/self/cgroup', 'utf8').trim().split('/').at(-1);
        if (process.argv[3] === 'observe') {
          const socket = createConnection(endpoint);
          const lines = createInterface({ input: socket });
          socket.once('connect', () => socket.write('RED ' + statSync('.').ino + ' ' + scope + '\\n'));
          lines.on('line', line => {
            if (line === 'ready') process.send('ready', () => process.disconnect());
            if (line === 'observe') socket.end(String(statSync('.').ino) + '\\n');
          });
        } else if (readFileSync('value', 'utf8') === 'red\\n') {
          const reader = spawn(process.execPath, ['observe-phase.mjs', endpoint, 'observe'],
            { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
          await once(reader, 'message');
          reader.unref();
          process.exitCode = 1;
        } else {
          const socket = createConnection(endpoint);
          socket.once('connect', () => socket.write('GREEN ' + statSync('.').ino + ' ' + scope + '\\n'));
          await once(socket, 'end');
        }
      `);
    },
  });
  warmExactToolingTip(git, remote);
  writeFileSync(join(repo, 'ssh'), '#!/bin/bash\ncd -- "$HOME"\nexec /bin/bash -c "${!#}"\n', { mode: 0o700 });
  const original = { HOME: process.env.HOME, PATH: process.env.PATH };
  t.after(() => { process.env.HOME = original.HOME; process.env.PATH = original.PATH; });
  process.env.HOME = repo;
  process.env.PATH = `${repo}:${original.PATH}`;
  const workerEnv = { ...buildNativeAdmissionFixtureEnv(env), HOME: repo, PATH: process.env.PATH,
    HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'controller-state'), HAPPIER_DEV_TARGET_EXECUTION: '1' };
  const connection = { alias: 'fixture', config: '/dev/null', cliHomeDir: join(repo, 'cli'),
    remotePath: process.env.PATH.split(':'), hostMemoryFloorKiB: 0, hostDiskFloorBytes: 0 };
  const staged = [];
  for (const phase of separateScopes ? ['RED', 'GREEN'] : ['PAIR']) {
    staged.push(await stageExactTreePhase({ repo, request, id: randomUUID(), toolingTree },
      { phase, worker: 'linux1', connection, signal: t.signal, env: workerEnv }));
  }
  let output = '';
  if (separateScopes) {
    const custody = new URL('../../apps/stack/scripts/utils/dev_targets/remote_execution_custody.sh', import.meta.url).pathname;
    const hold = `const socket = require('node:net').createConnection(process.argv[1]);
      socket.once('connect', () => socket.write('HOLD 0 unused\\n'));
      socket.once('end', () => {});`;
    const start = ({ launch }, id, retainScope) => {
      const child = spawn('/bin/bash', [custody, 'run', join(scratch, 'remote-exec', id + '.pid'), id,
        '/bin/bash', '-c', retainScope ? '/bin/bash -c "$1"; result=$?; "$2" -e "$3" "$4"; exit "$result"' : 'exec /bin/bash -c "$1"',
        'fixture', launch, process.execPath, hold, endpoint], {
        signal: t.signal, env: { ...workerEnv, HAPPIER_REMOTE_EXEC_OWN_JOB_SCOPE: '1' },
      });
      for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output += bytes; });
      return once(child, 'close');
    };
    const first = start(staged[0], 'red', true);
    const held = await Promise.race([parked.promise, first.then(() => assert.fail(output))]);
    try {
      const [status] = await start(staged[1], 'green', false);
      await staged[1].cleanup({ status });
      assert.equal(status, 0, output);
    } finally { held.end(); }
    const [redStatus] = await first;
    await staged[0].cleanup({ status: redStatus });
    assert.equal(redStatus, 0, output);
    assert.match(firstScope, /^happier-jobs-.*\.scope$/u, output);
    assert.match(secondScope, /^happier-jobs-.*\.scope$/u, output);
    assert.notEqual(firstScope, secondScope, output);
    t.diagnostic('two distinct real user-systemd attempt scopes observed');
  } else {
    const child = spawn('/bin/bash', ['-c', staged[0].launch], { signal: t.signal, env: workerEnv });
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output += bytes; });
    const [status] = await once(child, 'close');
    await staged[0].cleanup({ status });
    assert.equal(status, 0, output);
  }
  assert.equal(observedGreen, true, output);
  assert.equal(previousResponded, true, 'the previous-phase reader was still alive during the next phase\n' + output);
  assert.equal(overlap, false, 'a previous-phase reader could still access the active next-phase directory\n' + output);
  const installs = [...output.matchAll(/uses the shared install for dependency identity ([a-f0-9]+)/gu)]
    .map(match => match[1]);
  assert.equal(installs.length, 2, output);
  assert.equal(installs[0], installs[1], output);
  for (const line of output.split('\n')) {
    if (line.includes(' checkout=') || line.includes('uses the shared install for dependency identity')) t.diagnostic(line);
  }
}

workerTest('a paired phase does not adopt a directory still held by the previous phase',
  t => assertExactSourceIsolation(t, false));

workerTest('independently scoped exact phases do not share exposed directories', {
  skip: process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS !== '1',
}, t => assertExactSourceIsolation(t, true));

workerTest('a scoped pair runs isolated trees in order and preserves failed phase verdicts', async t => {
  const vitest = new URL('../../node_modules/vitest/vitest.mjs', import.meta.url).href;
  const { request, remote, git, repo, env, toolingTree } = await workerFixture(t, {
    scoped: true,
    inputCommand: ['--', process.execPath, 'vitest.mjs', 'run', 'case.test.mjs'],
    setupSource(root) {
      // The submitted test tree delegates generic preparation to the real owner.
      const preparation = 'apps/stack/scripts/utils/dev_targets/remote_validation_workspace.mjs';
      mkdirSync(dirname(join(root, preparation)), { recursive: true });
      writeFileSync(join(root, preparation), `export * from ${JSON.stringify(new URL(`../../${preparation}`, import.meta.url).href)};`);
      writeFileSync(join(root, 'component/package.json'), '{"name":"fixture"}');
      writeFileSync(join(root, 'component/vitest.config.mjs'), 'export default { test: { globals: true } };');
      writeFileSync(join(root, 'component/case.test.mjs'), `
        import { existsSync, readFileSync, writeFileSync } from 'node:fs';
        test('materializes the fixed source', () => {
          const bytes = readFileSync('value');
          if (bytes.toString() === 'red\\n') writeFileSync('red-only', '');
          else expect(existsSync('red-only')).toBe(false);
          expect([...bytes]).toEqual([0, 0xff, 0x10, 0x0d, 0x0a]);
        });
      `);
      writeFileSync(join(root, 'component/vitest.mjs'), `
        import { existsSync, readFileSync, writeFileSync } from 'node:fs';
        import { fileURLToPath } from 'node:url';
        import assert from 'node:assert/strict';
        if (process.env.CASE === 'valid') {
          process.argv[1] = fileURLToPath(${JSON.stringify(vitest)});
          await import(${JSON.stringify(vitest)});
        } else {
          const red = readFileSync('value', 'utf8') === 'red\\n';
          if (red) writeFileSync('red-only', '');
          else {
            assert.deepEqual(readFileSync('value'), Buffer.from([0, 0xff, 0x10, 0x0d, 0x0a]));
            assert.equal(existsSync('red-only'), false);
          }
          const failed = Number(red && process.env.CASE !== 'invalid-red');
          const unrelated = red && process.env.CASE === 'unrelated-red';
          const setupFailure = !red && process.env.CASE === 'setup-green';
          writeFileSync(process.env.HAPPIER_EXACT_VITEST_REPORT, JSON.stringify({
            setupFailure,
            testResults: setupFailure ? [] : [{ name: 'case.test.mjs', passed: 1 - failed, failed, assertionFailures: unrelated ? 0 : failed,
              ...(unrelated && { namedFailures: [{ name: 'case', assertion: false }] }), executed: 1 }],
          }));
          process.exitCode = setupFailure ? 1 : failed;
        }
      `);
    },
  });
  const scratch = mkdtempSync('/var/tmp/hstack-');
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  // Stand in for the pnpm executable while the real gate extracts the selected Git inputs.
  writeFileSync(join(scratch, 'pnpm'), '#!/bin/sh\necho checked >> "$CHECKS"\n', { mode: 0o700 });
  warmExactToolingTip(git, remote);
  // Pin the working runner in the fixture object store, including before publication.
  const runner = 'scripts/testing/runExactTree.mjs';
  const gitTool = (args, input) => execFileSync('git', args, { cwd: repo, input, encoding: 'utf8',
    env: { ...process.env, GIT_INDEX_FILE: join(repo, 'worker.index') } }).trim();
  gitTool(['read-tree', toolingTree]);
  const blob = gitTool(['hash-object', '-w', '--stdin'], readFileSync(new URL('./runExactTree.mjs', import.meta.url)));
  gitTool(['update-index', '--cacheinfo', '100644', blob, runner]);
  const pinned = gitTool(['write-tree']);
  writeFileSync(join(repo, 'ssh'), '#!/bin/bash\ncd -- "$HOME"\nexec /bin/bash -c "${!#}"\n', { mode: 0o700 });
  const { HOME, PATH } = process.env;
  t.after(() => { process.env.HOME = HOME; process.env.PATH = PATH; });
  process.env.HOME = repo;
  process.env.PATH = `${repo}:${scratch}:${PATH}`;
  const workerEnv = { ...buildNativeAdmissionFixtureEnv(env), HOME: repo, PATH: process.env.PATH, TMPDIR: scratch,
    HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'controller-state'),
    HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch, HAPPIER_DEV_TARGET_EXECUTION: '1' };
  const connection = { alias: 'fixture', config: '/dev/null', cliHomeDir: join(repo, 'cli'),
    remotePath: process.env.PATH.split(':'), hostMemoryFloorKiB: 0, hostDiskFloorBytes: 0 };
  for (const scenario of ['valid', 'invalid-red', 'unrelated-red', 'setup-green']) {
    const checks = join(scratch, 'checks-' + scenario);
    const staged = await stageExactTreePhase({ repo, request, id: randomUUID(), toolingTree: pinned },
      { phase: 'PAIR', worker: 'linux1', connection, signal: t.signal, env: workerEnv });
    const result = spawnSync('/bin/bash', ['-c', staged.launch], { encoding: 'utf8',
      env: { ...workerEnv, CHECKS: checks, CASE: scenario } });
    await staged.cleanup(result);
    assert.equal(result.status, Number(scenario !== 'valid'), result.stdout + result.stderr);
    const refusedRed = scenario.endsWith('-red');
    assert.deepEqual(result.stdout.match(/phase-result [A-Z]+=\d+/gu),
      refusedRed ? ['phase-result RED=1'] : ['phase-result RED=1',
        scenario === 'valid' ? 'phase-result GREEN=1' : 'phase-result GREEN=0'], result.stdout + result.stderr);
    assert.equal(result.stdout.includes('GREEN tree='), !refusedRed);
    if (!refusedRed) {
      assert.match(result.stdout, /RED exit=1 .* verdict=valid-red[\s\S]*GREEN tree=/u);
    }
    const errors = [...result.stdout.matchAll(/phase-error ([^\n]+)/gu)].map(match => match[1]);
    assert.deepEqual(errors, scenario === 'valid' ? [] : [
      {
        'setup-green': 'GREEN=exact-tree-test-setup-failed',
        'invalid-red': 'RED=exact-tree-test-unexpected-pass',
        'unrelated-red': 'RED=exact-tree-test-unrelated-failure',
      }[scenario],
    ]);
    assert.equal(readFileSync(checks, 'utf8'), 'checked\n');
  }
});

workerTest('exact writer turns cover typechecks, installs and snapshot updates but yield for prepared tests and builds', async t => {
  const { once } = await import('node:events');
  const { createServer } = await import('node:net');
  const dockerRunner = 'packages/tests/scripts/run-extended-db-docker.mjs';
  const stage = `
    const { connect } = await import('node:net');
    const { once } = await import('node:events');
    const suspension = connect(Number(process.env.EXACT_WRITER_TEST_PORT), '127.0.0.1');
    await once(suspension, 'end');
  `;
  const { request, green, remote, repo, env } = await workerFixture(t, {
    setupSource(root) {
      mkdirSync(join(root, 'scripts/workspaces'), { recursive: true });
      writeFileSync(join(root, 'scripts/workspaces/runTypeScriptCli.mjs'), `
        import { copyFileSync } from 'node:fs';
        copyFileSync('value', 'output.js');
      `);
      writeFileSync(join(root, 'component', 'case.test.mjs'), '');
      writeFileSync(join(root, 'component', 'run-playwright-with-heartbeat.mjs'), '');
      writeFileSync(join(root, 'scripts/workspaces/buildTypeScriptPackageDist.mjs'), `
        import { mkdirSync, writeFileSync } from 'node:fs';
        mkdirSync('dist', { recursive: true });
        writeFileSync('dist/index.js', '');
      `);
      mkdirSync(join(root, 'packages/plugin-ui/scripts'), { recursive: true });
      writeFileSync(join(root, 'packages/plugin-ui/scripts/validateExternalAuthoringFixture.mjs'), '');
      mkdirSync(dirname(join(root, dockerRunner)), { recursive: true });
      // Substitute the Docker subprocess to hold a physical preparation stage
      // inside the real exact runner and broker.
      writeFileSync(join(root, dockerRunner), `${stage}
        import { writeFileSync } from 'node:fs';
        writeFileSync('prepared-database', Buffer.alloc(8192), { flush: true });
      `);
      writeFileSync(join(root, 'component', 'pnpm'), '#!/bin/sh\nmkdir modules\n', { mode: 0o700 });
      // The process stands in for Vitest and publishes its reporter result.
      writeFileSync(join(root, 'component', 'vitest.mjs'), `
        import { writeFileSync } from 'node:fs';
        if (!process.argv.includes('--update')) { ${stage} }
        writeFileSync(process.env.HAPPIER_EXACT_VITEST_REPORT, JSON.stringify({
          testResults: [{ name: 'case.test.mjs', passed: 1, failed: 0, assertionFailures: 0, executed: 1 }],
        }));
      `);
    },
  });
  const root = mkdtempSync('/tmp/ha-exact-');
  const broker = createAdmissionBroker({ root, readRotationalDisk: () => true,
    readCpuCapacity: () => 4, readCpuPressure: () => 0, readIoFullPressure: () => 0,
    sampleResources: () => ({ availableMemoryKiB: 64 * 1024 ** 2, totalMemoryKiB: 64 * 1024 ** 2 }) });
  t.after(async () => { await broker.close(); rmSync(root, { recursive: true, force: true }); });
  await broker.start();
  const server = createServer().listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const port = String(server.address().port);
  const vitest = [process.execPath, 'vitest.mjs', 'run'];
  const docker = [process.execPath, `../${dockerRunner}`, '--db', 'postgres', '--mode', 'contract'];
  for (const [command, yieldWriter, checkConcurrent] of [
    [[process.execPath, '--test', 'case.test.mjs'], true],
    [[process.execPath, 'run-playwright-with-heartbeat.mjs'], true],
    [['bash', '-c', 'node ../scripts/workspaces/runTypeScriptCli.mjs -p tsconfig.json'], false],
    // nl3 2026-12-23: a build wrote 5-20 MiB/min after setup while holding the only writer turn.
    [[process.execPath, '../scripts/workspaces/buildTypeScriptPackageDist.mjs', '--noCheck'], true],
    [['./pnpm', 'install'], false],
    [[process.execPath, '../packages/plugin-ui/scripts/validateExternalAuthoringFixture.mjs'], false],
    [docker, false, true],
    [['bash', '-c', docker.join(' ')], false, true],
    [['bash', '-lc', `cd .. && ${[docker[0], dockerRunner, ...docker.slice(2)].join(' ')}`], false, true],
    [[...vitest, '--update'], false],
    [vitest, true, true],
  ]) {
    const scratch = mkdtempSync('/var/tmp/hstack-');
    t.after(() => rmSync(scratch, { recursive: true, force: true }));
    const input = join(scratch, 'request');
    const placement = prepareExactTreeInput(repo, ['--base', request.green, '--component', request.component, '--', ...command]);
    writeFileSync(input, JSON.stringify(placement));
    const options = { root, repoDir: repo, cacheBaseDir: repo, machine: 'fixture', floorKiB: 10,
      className: request.resourceClass, noWait: true, env: { ...env, TMPDIR: scratch,
        EXACT_WRITER_TEST_PORT: port,
        HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch, HAPPIER_GIT_WORKER_REPOSITORY: remote,
        HAPPIER_GIT_WORKER_REQUEST: input, HAPPIER_DEV_TARGET_EXECUTION: '1' } };
    await runAdmittedTask(options, async granted => {
      assert.ok(granted.HAPPIER_ADMISSION_DISK_SLOT);
      const connected = checkConcurrent && once(server, 'connection', { signal: t.signal });
      const child = promisify(execFile)(process.execPath, [fileURLToPath(new URL('./runExactTree.mjs', import.meta.url)),
        '--admitted', 'GREEN', request.green, green, '0'], { env: granted });
      if (connected) {
        const [held] = await Promise.race([connected, child.then(() => assert.fail('payload exited before stage'))]);
        try {
          const other = runAdmittedTask({ ...options, className: 'validation' }, () => requestAdmissionSample(root));
          if (yieldWriter) assert.equal((await other).activeCount, 2);
          else await assert.rejects(other, { code: 'HSTACK_DISK_UNAVAILABLE', cause: 'rotational disk already has an active writer' });
        } finally {
          held.end();
          await child;
        }
      } else {
        await child;
      }
      assert.equal(existsSync(join(scratch, `.admission-disk-idle-${process.pid}`)), yieldWriter, command.join(' '));
    });
  }
});

workerTest('generates the Prisma client before a root exact Docker contract on a fresh install', async t => {
  const bin = mkdtempSync(join(tmpdir(), 'happier-exact-contract-tools-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(join(bin, 'docker'), `#!/bin/sh
case "$1" in
  info|ps|rm) ;;
  run) echo '${'a'.repeat(64)}' ;;
  inspect) echo healthy ;;
  port) echo 127.0.0.1:5432 ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 });
  const login = join(bin, 'worker-login');
  writeFileSync(login, 'export PATH="$EXACT_FIXTURE_TOOL_BIN:$PATH"\n');
  const runner = 'packages/tests/scripts/run-extended-db-docker.mjs';
  const server = 'apps/server';
  const { request, start } = await workerFixture(t, {
    component: '.',
    inputCommand: ['--required-tools=docker', '--', process.execPath, runner, '--db', 'postgres', '--mode', 'contract'],
    workerEnv: { BASH_ENV: login, EXACT_FIXTURE_TOOL_BIN: bin },
    setupSource(repo) {
      for (const [file, contents] of [
        ['pnpm-workspace.yaml', "packages:\n  - 'apps/server'\n"],
        ['pnpm-lock.yaml', "lockfileVersion: '9.0'\nimporters:\n  .: {}\n  apps/server: {}\n"],
        [runner, `import { main } from ${JSON.stringify(new URL(`../../${runner}`, import.meta.url).href)};
          process.exitCode = await main();`],
        ['apps/stack/scripts/utils/proc/pm.mjs', `export { ensureServerGeneratedProviderOutputs } from
          ${JSON.stringify(new URL('../../apps/stack/scripts/utils/proc/pm.mjs', import.meta.url).href)};`],
        [`${server}/package.json`, JSON.stringify({
          name: '@happier-dev/server',
          scripts: {
            'generate:providers': 'node prisma-fixture.mjs generate',
            'migrate:full:deploy': 'node prisma-fixture.mjs migrate',
            'test:db-contract': 'node prisma-fixture.mjs contract',
          },
        })],
        [`${server}/scripts/prismaInstallLayout.mjs`,
          readFileSync(new URL(`../../${server}/scripts/prismaInstallLayout.mjs`, import.meta.url))],
        // Stand in for the Prisma generator's subprocess and the DB payload.
        // The real preparer must place a client in each private phase tree.
        [`${server}/prisma-fixture.mjs`, `
          import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
          import { createRequire } from 'node:module';
          import { resolve } from 'node:path';
          import { resolveServerPrismaInstallLayout } from './scripts/prismaInstallLayout.mjs';
          const require = createRequire(import.meta.url);
          const { defaultClientDir, installedDefaultClientDir, ownsInstalledClient } =
            resolveServerPrismaInstallLayout({ serverRoot: process.cwd() });
          if (ownsInstalledClient || existsSync(installedDefaultClientDir)) throw new Error('Expected a cold borrowed installation');
          const client = resolve(defaultClientDir, 'index.js');
          const operation = process.argv[2];
          if (operation === 'generate') {
            mkdirSync(defaultClientDir, { recursive: true });
            writeFileSync(client, 'module.exports = "run-local Prisma";');
          } else if (operation === 'migrate') {
            require(existsSync(client) ? client : '@prisma/client');
            console.log('Migration loaded the run-local Prisma client');
          } else {
            const red = readFileSync('../../value', 'utf8') === 'red\\n';
            console.log('PG contract body ' + (red ? 'RED' : 'GREEN'));
            process.exitCode = Number(red);
          }
        `],
      ]) {
        const path = join(repo, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, contents);
      }
    },
    setupInstall(install) {
      const client = join(install, 'node_modules/@prisma/client');
      mkdirSync(client, { recursive: true });
      writeFileSync(join(client, 'package.json'), '{"name":"@prisma/client","main":"default.js"}');
      writeFileSync(join(client, 'default.js'), "module.exports = require('.prisma/client/default');");
    },
  });
  let output = '';
  const result = await start(request.command, t.signal, data => { output += data; });
  assert.equal(result.status, 0, output);
  assert.equal(output.match(/^Migration loaded the run-local Prisma client$/gmu)?.length, 2, output);
  assert.deepEqual(output.match(/^PG contract body .+$/gmu), ['PG contract body RED', 'PG contract body GREEN'], output);
});

workerTest('exact CLI Docker contract phases give the nested CLI its workspace custody', async t => {
  const component = 'packages/tests';
  const file = 'src/deployments/deploymentComposeJourney.composed.integration.spec.ts';
  const payload = [process.execPath, 'scripts/run-extended-db-docker.mjs', '--db', 'postgres',
    '--mode', 'contract', '--contract-workspace', 'cli', '--contract-file', file];
  const commandPolicy = new URL('../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs', import.meta.url).href;
  const workspaceAdmission = new URL('../../apps/stack/scripts/utils/proc/workspace_build_admission.mjs', import.meta.url).href;
  const bin = mkdtempSync(join(tmpdir(), 'happier-exact-db-tools-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  for (const tool of ['docker', 'go']) writeFileSync(join(bin, tool), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const login = join(bin, 'worker-login');
  writeFileSync(login, 'export PATH="$EXACT_FIXTURE_TOOL_BIN:$PATH"\n');
  const { request, start } = await workerFixture(t, {
    component,
    inputCommand: ['--server-source', '--', ...payload],
    workerEnv: { BASH_ENV: login, EXACT_FIXTURE_TOOL_BIN: bin },
    setupSource(repo) {
      prepareServerProviderFixture(repo);
      mkdirSync(join(repo, 'apps/cli'), { recursive: true });
      const workspace = join(repo, 'pnpm-workspace.yaml');
      writeFileSync(workspace, readFileSync(workspace, 'utf8') + "  - 'apps/cli'\n");
      writeFileSync(join(repo, 'apps/cli/package.json'), JSON.stringify({
        name: '@happier-dev/cli', scripts: {
          'test:integration': '../stack/bin/hstack-exec --script=test:integration:local',
          'test:integration:local': 'node scripts/runVitestShards.mjs --config vitest.integration.config.ts',
        },
      }));
      mkdirSync(join(repo, component, 'scripts'), { recursive: true });
      // Substitute the Docker and Vitest process boundary. The nested command
      // still has to authenticate the exact phase's real workspace custody.
      writeFileSync(join(repo, component, 'scripts/run-extended-db-docker.mjs'), `
        import { readFileSync } from 'node:fs';
        import { resolve } from 'node:path';
        import { resolveRemoteCommandPolicy, resolveCommandWorkspaceLocks } from ${JSON.stringify(commandPolicy)};
        import { assertInheritedWorkspaceBuildResources } from ${JSON.stringify(workspaceAdmission)};
        const repoRoot = resolve('../..');
        const cwd = resolve(repoRoot, 'apps/cli');
        const child = resolveRemoteCommandPolicy(['--script=test:integration:local', ${JSON.stringify(file)}], { repoRoot, cwd });
        assertInheritedWorkspaceBuildResources({ locks: resolveCommandWorkspaceLocks(child, repoRoot) });
        const red = readFileSync('value', 'utf8') === 'red\\n';
        console.log('CLI contract body ' + (red ? 'RED' : 'GREEN'));
        process.exitCode = Number(red);
      `);
    },
  });
  let output = '';
  const result = await start(request.command, t.signal, data => { output += data; });
  assert.equal(result.status, 0, output);
  assert.deepEqual(output.match(/^CLI contract body .+$/gmu), ['CLI contract body RED', 'CLI contract body GREEN'], output);
  assert.equal(request.resourceClass, 'compilation');
  assert.equal(request.requiredTools.split(',').includes('docker'), true);
});

workerTest('exact runner help prints usage without submitting a systemd unit', t => {
  const directory = mkdtempSync(join(tmpdir(), 'happier-exact-help-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const marker = join(directory, 'submitted');
  writeFileSync(join(directory, 'systemd-run'), '#!/bin/sh\n: > "$EXACT_HELP_TEST_MARKER"\n', { mode: 0o700 });
  const env = { ...process.env, CODEX_TOOL_CALL_ID: 'exact-help-test', EXACT_HELP_TEST_MARKER: marker,
    PATH: `${directory}:${process.env.PATH}` };
  delete env.HAPPIER_EXACT_TREE_SERVICE;
  delete env.HAPPIER_DEV_TARGET_EXECUTION;
  const entry = new URL('./runExactTree.mjs', import.meta.url).pathname;
  const result = spawnSync(process.execPath, [entry, '--help'], { cwd: directory, env, encoding: 'utf8' });
  assert.equal(existsSync(marker), false, result.stdout);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Usage:.*runExactTree[.]mjs/u);
});

workerTest('exact worker reports executed counts and fails an invalid Vitest pair', async t => {
  for (const [redFailure, verdict, redCount, greenCount, baselineRan] of [
    ['assertion', 'valid', 5, 5, false],
    ['execution', 'invalid', 5, 0, false],
    ['matched baseline and new assertion', 'valid', 5, 5, true],
    ['mismatched baseline body failure', 'invalid', 5, 5, true],
    ['baseline assertions supply no new RED', 'invalid', 5, 5, true],
    ['baseline setup failure', 'invalid', 5, 5, true],
    ['GREEN still fails', 'invalid', 5, 5, false],
    ['body and teardown failures', 'invalid', 5, 0, false],
    ['execution with unwritable count', 'invalid', 'unknown', 0, false],
  ]) {
    await t.test(redFailure, async t => {
      const payload = [process.execPath, 'vitest.mjs', 'run', 'pending.test.mjs'];
      const { start } = await workerFixture(t, {
        inputCommand: ['--', ...payload],
        setupSource(repo) {
          writeFileSync(join(repo, 'component', 'pending.test.mjs'), '');
          writeFileSync(join(repo, 'component', 'vitest.mjs'), `
            import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
            const value = readFileSync('value', 'utf8');
            const red = value === 'red\\n';
            const base = value === 'old\\n';
            const scenario = ${JSON.stringify(redFailure)};
            const existing = { name: 'existing provider case', assertion: false };
            const assertion = { name: 'candidate case', assertion: true };
            const ambiguous = !['assertion', 'execution', 'execution with unwritable count'].includes(scenario);
            let failed = 0;
            let assertionFailures = 0;
            let namedFailures;
            if (red) {
              failed = 2;
              assertionFailures = scenario === 'assertion' ? 2 : Number(ambiguous);
              if (ambiguous) namedFailures = scenario === 'body and teardown failures' ? [assertion] : [assertion, existing];
              if (scenario === 'execution with unwritable count') mkdirSync(process.env.HAPPIER_GIT_WORKER_REQUEST + '.RED-count');
            } else if (base || scenario === 'GREEN still fails') {
              console.log(base ? 'BASE_FIXTURE_RAN' : 'GREEN_FIXTURE_FAILED');
              namedFailures = [scenario === 'mismatched baseline body failure' ? { ...existing, name: 'other provider case' } : existing];
              if (scenario === 'baseline assertions supply no new RED') namedFailures.push(assertion);
              failed = namedFailures.length;
              assertionFailures = failed - 1;
            }
            writeFileSync(process.env.HAPPIER_EXACT_VITEST_REPORT, JSON.stringify({
              testResults: [{ name: 'pending.test.mjs', passed: 5 - failed, failed, executed: 5,
                assertionFailures, namedFailures }],
              setupFailure: base && scenario === 'baseline setup failure', otherFailure: false, interrupted: false,
            }));
            process.exitCode = Number(failed > 0);
          `);
        },
      });
      let output = '';
      const result = await start(payload, t.signal, data => { output += data; });
      assert.equal(result.status, verdict === 'valid' ? 0 : 1, output);
      assert.equal(output.includes('BASE_FIXTURE_RAN'), baselineRan, output);
      if (redFailure === 'baseline setup failure') assert.match(output, /BASELINE verdict=setup-failure/u);
      if (redFailure === 'execution with unwritable count') {
        assert.match(output, /RED verdict=unrelated-failure: Vitest exited 1 with a failure outside the expected assertions/u);
        assert.match(output, /RED could not publish the executed test count: EISDIR/u);
      }
      const summary = output.split('\n').filter(line => line.startsWith('[exact-tree] pair '));
      assert.deepEqual(summary, [`[exact-tree] pair verdict=${verdict} RED=${redCount} GREEN=${greenCount}`], output);
    });
  }
});

workerTest('exact custody exposes declared Cargo from the worker Cargo home', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'happier-exact-cargo-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const cargoHome = join(directory, 'worker cargo home');
  const cargo = join(cargoHome, 'bin/cargo');
  mkdirSync(dirname(cargo), { recursive: true });
  writeFileSync(cargo, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const login = join(directory, 'worker-login');
  // The worker needs its package manager for the frozen check, but no
  // developer Cargo directory may leak into the simulated login PATH.
  symlinkSync(execFileSync('/bin/sh', ['-c', 'command -v pnpm'], { encoding: 'utf8' }).trim(), join(directory, 'pnpm'));
  writeFileSync(login, 'if [ -z "${EXACT_FIXTURE_LOGIN_READY-}" ]; then export EXACT_FIXTURE_LOGIN_READY=1 PATH="$EXACT_FIXTURE_LOGIN_PATH"; fi\n');
  const payload = ['/bin/bash', '-c', 'resolved=$(command -v cargo) || exit 98; printf "cargo=%s\\n" "$resolved"; ! grep -qx red value'];
  const { start } = await workerFixture(t, {
    inputCommand: ['--required-tools=cargo', '--', ...payload],
    workerEnv: { CARGO_HOME: cargoHome, BASH_ENV: login,
      EXACT_FIXTURE_LOGIN_PATH: [directory, dirname(process.execPath), '/usr/bin', '/bin'].join(':') },
  });
  let output = '';
  const result = await start(payload, t.signal, data => { output += data; });
  assert.equal(result.status, 0, output);
  assert.deepEqual(output.split('\n').filter(line => line.startsWith('cargo=')), [`cargo=${cargo}`, `cargo=${cargo}`]);
});

workerTest('exact worker refuses a missing declared executable before admitting a phase', t => {
  const { repo, baseTree, git } = fixture(t);
  const request = prepareExactTreeInput(repo, ['--base', baseTree, '--component', 'component',
    '--required-tools=happier-fixture-missing-tool', '--', 'node', '-e', 'process.exit(99)']);
  const scratch = mkdtempSync('/var/tmp/hstack-');
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const requestFile = join(scratch, 'request.json');
  writeFileSync(requestFile, JSON.stringify(request));
  const ref = git('branch', '--show-current');
  const result = spawnSync(process.execPath, [new URL('./runExactTree.mjs', import.meta.url).pathname, '--worker', `--ref=${ref}`], {
    encoding: 'utf8', env: { ...process.env, HAPPIER_DEV_TARGET_EXECUTION: '1', HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch,
      HAPPIER_GIT_WORKER_REQUEST: requestFile, HAPPIER_GIT_WORKER_REPOSITORY: repo },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /HSTACK_COMMAND_REQUIREMENTS_MISSING.*happier-fixture-missing-tool/);
});

function privateAdmissionToolingTree({ repo, remote, toolingTree, admissionRoot }) {
  const env = { ...process.env, GIT_INDEX_FILE: join(repo, 'private-worker-tooling.index') };
  const git = (args, input) => execFileSync('git', ['--git-dir', remote, ...args],
    { env, input, encoding: 'utf8' }).trim();
  const statePath = 'apps/stack/scripts/utils/proc/native_host_admission_state.sh';
  const state = git(['show', `${toolingTree}:${statePath}`]);
  // Remap the physical worker's host state only. The launcher, broker and
  // worker use their real admission and custody protocol.
  const rootAssignment = /^native_host_admission_root=.*$/mu;
  assert.match(state, rootAssignment);
  const blob = git(['hash-object', '-w', '--stdin'],
    state.replace(rootAssignment, `native_host_admission_root='${admissionRoot}'`) + '\n');
  git(['read-tree', toolingTree]);
  git(['update-index', '--cacheinfo', '100644', blob, statePath]);
  return git(['write-tree']);
}

workerTest('an admitted exact continuation returns its payload status with custody input still open', { timeout: 10_000 }, async t => {
  const { once } = await import('node:events');
  const { createInterface } = await import('node:readline');
  const scratch = mkdtempSync(join(tmpdir(), 'happier-exact-continuation-'));
  const entry = new URL('../../apps/stack/scripts/utils/dev_targets/exact_admission_scope.mjs', import.meta.url);
  const child = spawn(process.execPath, [entry.pathname, '--admitted', 'held-input'], {
    env: { ...process.env, HAPPIER_REMOTE_EXEC_COMMAND_TEMP: scratch },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  const stop = () => child.kill();
  t.signal.addEventListener('abort', stop, { once: true });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  try {
    assert.equal((await lines.next()).value, 'HSTACK_EXACT_REQUEST_TURN:held-input', stderr);
    child.stdin.write(JSON.stringify("printf 'PHASE_RETURNED\\n'; exit 23") + '\n');
    assert.equal((await lines.next()).value, 'PHASE_RETURNED', stderr);
    assert.deepEqual(await closed, [23, null], stderr);
  } finally {
    t.signal.removeEventListener('abort', stop);
    if (child.exitCode === null && child.signalCode === null) stop();
    await closed;
    rmSync(scratch, { recursive: true, force: true });
  }
});

workerTest('two granted GREEN phases share a worker without sharing scratch or needing the RED tree', { timeout: 60_000 }, async t => {
  const { openDevTargetExactAdmission, defaultSpawnProcess } = await import('../../apps/stack/scripts/utils/dev_targets/executor.mjs');
  const { readExecutionProvenanceSince } = await import('../../apps/stack/scripts/utils/dev_targets/execution_provenance.mjs');
  const { projectExactAdmission, requestAdmissionSample } = await import('../../apps/stack/scripts/utils/proc/admission_client.mjs');
  const flags = ['--enable-source-maps', '--max-old-space-size=256'];
  const { repo, remote, git, request, toolingTree } = await workerFixture(t, { scoped: true, setupInstall(install) {
    writeFileSync(join(install, 'node_modules', 'managed-publication'), 'shared revision install');
  }, setupSource(source) {
    writeFileSync(join(source, 'component/hold.cjs'), `
      const assert = require('node:assert/strict');
      const { execFileSync } = require('node:child_process');
      const { existsSync, readFileSync, watch } = require('node:fs');
      const [release, expectedCargo] = process.argv.slice(2);
      assert.deepEqual(process.execArgv, ${JSON.stringify(flags)});
      const cargo = execFileSync('/bin/sh', ['-c', 'command -v cargo'], { encoding: 'utf8' }).trim();
      assert.equal(cargo, expectedCargo);
      assert.deepEqual(readFileSync('value'), Buffer.from([0, 0xff, 0x10, 0x0d, 0x0a]));
      assert.equal(readFileSync('../node_modules/managed-publication', 'utf8'), 'shared revision install');
      const check = () => { if (existsSync(release)) watcher.close(); };
      const watcher = watch(require('node:path').dirname(release), check);
      check();
      console.log('ACTIVE=' + JSON.stringify({ scratch: process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP,
        pid: process.pid, slotPid: Number(process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT), cwd: process.cwd(),
        scope: readFileSync('/proc/self/cgroup', 'utf8').trim().split('/').at(-1) }));
    `);
  } });
  warmExactToolingTip(git, remote);
  const admissionRoot = mkdtempSync('/tmp/ha-phase-');
  t.after(() => rmSync(admissionRoot, { recursive: true, force: true }));
  const admissionBrokerSourcePath = join(repo, 'disk-observed-broker.mjs');
  writeFileSync(admissionBrokerSourcePath, `
    export * from ${JSON.stringify(new URL('../../apps/stack/scripts/utils/proc/admission_broker.mjs', import.meta.url).href)};
    import { createAdmissionBroker as create } from ${JSON.stringify(new URL('../../apps/stack/scripts/utils/proc/admission_broker.mjs', import.meta.url).href)};
    import { inspectWorkerDiskBudget } from ${JSON.stringify(new URL('../../apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs', import.meta.url).href)};
    // Both checkout reservations fit; a checkout plus a cold revision install cannot fit.
    const disk = request => inspectWorkerDiskBudget({ ...request, commandClass: request.className,
      observeFilesystem: () => ({ device: 'fixture', totalBytes: 6_000_000_000, availableBytes: 6_000_000_000 }),
    });
    export const createAdmissionBroker = options => create({ ...options, admitDisk: disk, checkDisk: disk });
  `);
  const native = await installNativeAdmissionFixture({ root: repo, admissionRoot, admissionBrokerSourcePath, totalCpuCores: 8, hostLoad: 0 });
  await native.setMemoryObservation({ totalMemoryKiB: 64 * 1024 * 1024, availableMemoryKiB: 64 * 1024 * 1024 });
  const executorRepoDir = dirname(native.memoryOverridePath);
  const driver = new URL('../../apps/stack/scripts/utils/dev_targets/exact_admission_scope.mjs', import.meta.url);
  copyFileSync(driver, join(executorRepoDir, 'apps/stack/scripts/utils/dev_targets/exact_admission_scope.mjs'));
  const resolverPath = 'packages/iroh-native/scripts/ensure-rust-toolchain.mjs';
  const nativeResolver = join(executorRepoDir, resolverPath);
  mkdirSync(dirname(nativeResolver), { recursive: true });
  copyFileSync(new URL(`../../${resolverPath}`, import.meta.url), nativeResolver);
  const cargoHome = join(repo, 'worker cargo home');
  const cargo = join(cargoHome, 'bin/cargo');
  mkdirSync(dirname(cargo), { recursive: true });
  writeFileSync(cargo, '#!/bin/sh\nexit 0\n', { mode: 0o700 });

  // Only the SSH executable is substituted. Git sends its pack through the
  // fixture endpoint, and the scoped carrier runs the real custody shell.
  writeFileSync(join(repo, 'ssh'), '#!/bin/bash\ncd -- "$HOME"\nexec /bin/bash -c "${!#}"\n', { mode: 0o700 });
  const originalHome = process.env.HOME;
  const originalPath = process.env.PATH;
  process.env.HOME = repo;
  process.env.PATH = `${repo}:${originalPath}`;
  const connection = { alias: 'fixture', config: '/dev/null', cliHomeDir: join(repo, 'cli'), executorRepoDir,
    remotePath: process.env.PATH.split(':'), hostMemoryFloorKiB: 0, hostDiskFloorBytes: 0 };
  const fixtureEnv = { ...buildNativeAdmissionFixtureEnv(), HOME: repo, PATH: process.env.PATH, CARGO_HOME: cargoHome,
    HAPPIER_STACK_HOME_DIR: repo, HAPPIER_STACK_RETAINED_QA_CUTS: '[]',
    HAPPIER_STACK_STORAGE_DIR: join(repo, 'empty-login-storage'), HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'controller-state') };
  if (fixtureEnv.TMPDIR === fixtureEnv.HAPPIER_REMOTE_EXEC_COMMAND_TEMP) delete fixtureEnv.TMPDIR;
  delete fixtureEnv.HAPPIER_REMOTE_EXEC_COMMAND_TEMP;
  const stop = new AbortController();
  const hasAdmittedAncestor = async ({ pid, slotPid }) => (await requestAdmissionSample(admissionRoot,
    { kind: 'admitted-ancestor', pid, slotPid })).admitted;
  let scope;
  let diagnostics = '';
  const attempts = [];
  try {
    const loginCargo = spawnSync('/bin/sh', ['-c', 'command -v cargo'], { env: fixtureEnv, encoding: 'utf8' });
    assert.notEqual(loginCargo.stdout.trim(), cargo);
    scope = await openDevTargetExactAdmission({ worker: { name: 'linux1', connection }, env: fixtureEnv,
      signal: AbortSignal.any([t.signal, stop.signal]) }, {
      spawnProcess: input => {
        const child = defaultSpawnProcess({ ...input, command: '/bin/bash',
          args: ['-c', input.args.at(-1).replace(/^exec bash -lc /u, 'exec bash -c ')], env: fixtureEnv });
        child.stderr.on('data', data => { diagnostics += data; });
        return child;
      },
    });
    let output = '';
    let refusedGrant = false;
    let refusedTransfer = false;
    const missingTool = await projectExactAdmission({ repoDir: repo, phase: 'GREEN',
      request: { ...request, requiredTools: 'happier-fixture-missing-tool' } });
    const refusal = await scope.attempt({ attemptId: randomUUID(), admission: missingTool, arrivedAt: Date.now(), signal: t.signal,
      onGrant: () => { refusedGrant = true; },
      async preparePayload() {
        refusedTransfer = true;
        throw new Error('The missing-tool offer reached Git staging');
      },
    });
    assert.equal(refusal.status, 64, `${JSON.stringify(refusal)}: ${diagnostics}`);
    assert.equal(refusal.code, 'HSTACK_COMMAND_REQUIREMENTS_MISSING');
    assert.equal(refusal.ineligible, true);
    assert.equal(refusal.preGrant, undefined);
    assert.equal(refusedGrant, false);
    assert.equal(refusedTransfer, false);
    assert.notEqual(spawnSync('git', ['--git-dir', remote, 'cat-file', '-e', request.green]).status, 0);

    async function startGreen(name) {
      const id = randomUUID();
      const release = join(repo, name);
      const command = [process.execPath, ...flags, 'hold.cjs', release, cargo];
      const authored = { ...request, command, requiredTools: 'cargo' };
      const admission = await projectExactAdmission({ repoDir: repo, request: authored, phase: 'GREEN' });
      const local = new AbortController();
      const entered = Promise.withResolvers();
      let phaseOutput = '';
      let cleanup;
      let grant;
      const settled = scope.attempt({ attemptId: id, admission, arrivedAt: Date.now(), signal: local.signal,
        onGrant: value => { grant = value; },
        async preparePayload({ signal }) {
          assert.ok(grant, 'staging follows the final broker grant');
          const staged = await stageExactTreePhase({ repo, toolingTree, request: authored, id },
            { phase: 'GREEN', worker: 'linux1', connection, signal, env: fixtureEnv });
          cleanup = staged.cleanup;
          return staged.launch;
        },
        onOutput({ stream, data }) {
          const text = Buffer.from(data, 'base64').toString('utf8');
          output += text;
          if (stream !== 'stdout') return;
          phaseOutput += text;
          const active = /^ACTIVE=(.+)\n/mu.exec(phaseOutput)?.[1];
          if (active) entered.resolve(JSON.parse(active));
        },
      }).then(async result => { await cleanup?.(result); return result; });
      attempts.push(settled);
      const active = await Promise.race([entered.promise, settled.then(result => {
        assert.fail(`GREEN ${name} settled before checkout (${JSON.stringify(result)}): ${diagnostics}${output}`);
      })]);
      assert.equal(await hasAdmittedAncestor(active), true);
      assert.equal(active.cwd, join(active.scratch, 'GREEN', request.component));
      return { active, grant, settled, local, release };
    }

    const first = await startGreen('release-first');
    const second = await startGreen('release-second');
    assert.notEqual(first.active.slotPid, second.active.slotPid);
    assert.notEqual(first.grant.slotId, second.grant.slotId);
    assert.notEqual(first.active.scratch, second.active.scratch);
    if (process.env.HAPPIER_STACK_RUN_REAL_INTEGRATION_TESTS === '1') {
      for (const { active } of [first, second]) assert.match(active.scope, /^happier-jobs-\d+-\d+\.scope$/u);
      assert.notEqual(first.active.scope, second.active.scope, 'each attempt must own its scope even on the same worker');
    }
    assert.notEqual(spawnSync('git', ['--git-dir', remote, 'cat-file', '-e', request.red]).status, 0);
    first.local.abort();
    assert.equal((await first.settled).status, 130, output);
    assert.equal(existsSync(first.active.scratch), false);
    assert.equal(await hasAdmittedAncestor(first.active), false);
    assert.equal(await hasAdmittedAncestor(second.active), true);
    assert.deepEqual(readFileSync(join(second.active.cwd, 'value')), Buffer.from([0, 0xff, 0x10, 0x0d, 0x0a]));
    writeFileSync(second.release, '');
    assert.equal((await second.settled).status, 0, output);
    assert.equal(existsSync(second.active.scratch), false);
    assert.equal(execFileSync('git', ['--git-dir', remote, 'for-each-ref', 'refs/heads/rolling-exact-tests-turn'],
      { encoding: 'utf8' }), '');
    const provenance = join(admissionRoot, 'dev-target-command-load-native');
    const admitted = (await readExecutionProvenanceSince(provenance, 0)).filter(row => row.phase === 'admitted');
    assert.equal(admitted.length, 2);
    for (const { slotId, admittedAt } of [first.grant, second.grant]) {
      assert.ok(admitted.some(row => row.executionId === slotId && row.admittedAt === admittedAt));
    }
  } finally {
    stop.abort();
    await Promise.allSettled([...attempts, scope?.completion]);
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }
});

workerTest('reconnects a waiting exact phase and never replays running or cancelled work', async t => {
  const { createServer } = await import('node:net');
  const { createInterface } = await import('node:readline');
  const { readdirSync } = await import('node:fs');
  for (const [mode, expectedStatus, expectedPhases, queuedDisconnects] of [
    ['waiting GREEN', 0, 'RED\nGREEN\n', 1],
    ['waiting BASELINE', 0, 'RED\nGREEN\nBASELINE\n', 1],
    ['waiting GREEN loses both connections', 1, 'RED\n', 2],
    ['running RED', 1, 'RED\n', 0],
    ['cancelled waiting RED', 130, '', 0],
  ]) await t.test(mode, { timeout: 60_000 }, async t => {
    const keepLifeline = queuedDisconnects > 0;
    const waitingBaseline = mode === 'waiting BASELINE';
    const counted = mode === 'waiting GREEN' || waitingBaseline;
    // Exercise both the SSH pipe and Linux's per-environment-entry limit.
    const baselineCases = 2_200;
    const redExecuted = waitingBaseline ? baselineCases + 4 : 4;
    const vitest = [process.execPath, 'vitest.mjs', 'run'];
    const losses = queuedDisconnects || 1;
    const { workerOptions, green, ref, repo, remote, git } = await workerFixture(t, {
      ...(counted ? { inputCommand: ['--', ...vitest] } : {}),
      setupSource(repo) {
        writeFileSync(join(repo, 'component', 'vitest.mjs'), `
          import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
          const value = readFileSync('value', 'utf8');
          const red = value === 'red\\n';
          const base = value === 'old\\n';
          appendFileSync(${JSON.stringify(join(repo, 'phases'))}, red ? 'RED\\n' : base ? 'BASELINE\\n' : 'GREEN\\n');
          const blocking = ${waitingBaseline} ? !red && !base : red;
          if (blocking && !existsSync(${JSON.stringify(join(repo, 'dropped'))})) {
            writeFileSync(${JSON.stringify(join(repo, 'held'))}, '');
          }
          const matched = ${waitingBaseline} && (red || base)
            ? Array.from({ length: ${baselineCases} }, (_, caseIndex) => ({
              name: 'Settings discovery admits a cold external Action projection when Machine is reachable - ' + caseIndex,
              assertion: false,
            })) : [];
          const assertion = { name: 'current assertion', assertion: true };
          const namedFailures = red ? [...matched, assertion] : matched;
          const executed = red ? ${redExecuted} : base ? ${baselineCases} : 6;
          writeFileSync(process.env.HAPPIER_EXACT_VITEST_REPORT, JSON.stringify({
            testResults: [{ name: 'pending.test.mjs', passed: executed - namedFailures.length, failed: namedFailures.length,
              assertionFailures: Number(red), executed, namedFailures }],
          }));
          process.exitCode = Number(namedFailures.length > 0);
        `);
      },
    });
    // Keep the private Linux socket names within sun_path even if TMPDIR is long.
    const admissionRoot = mkdtempSync('/tmp/ha-exact-');
    const held = join(repo, 'held');
    const phases = join(repo, 'phases');
    const dropped = join(repo, 'dropped');
    const transfers = [];
    const workers = [];
    const disconnected = [];
    let output = '';
    let interruptions = 0;
    writeFileSync(phases, '');
    if (mode === 'cancelled waiting RED') writeFileSync(held, '');
    const memoryKiB = 64 * 1024 * 1024;
    const broker = createAdmissionBroker({
      root: admissionRoot,
      readCpuCapacity: () => 4,
      readCpuPressure: () => 0,
      sampleResources: () => ({ totalMemoryKiB: memoryKiB, availableMemoryKiB: existsSync(held) ? 0 : memoryKiB }),
      admitDisk: () => ({ admitted: true }),
      checkDisk: () => ({ admitted: true }),
    });
    // Keep the fake server's worker pipe independent of the fake SSH client's
    // socket. For queued disconnects we return 255 and leave the old worker's
    // input open so only routed custody cancellation can release it.
    const address = join(admissionRoot, 'ssh.sock');
    const server = createServer({ allowHalfOpen: true }, socket => {
      const send = (kind, value) => socket.write(JSON.stringify({ kind, value }) + '\n');
      const finish = status => socket.end(JSON.stringify({ kind: 'status', value: status }) + '\n');
      const input = createInterface({ input: socket });
      input.once('line', command => {
        let worker;
        let interrupted = 0;
        let workerOutput = '';
        const start = frame => {
          if (frame && frame !== 'recover') transfers.push(frame);
          worker = spawn('bash', ['-c', JSON.parse(command)], { stdio: ['pipe', 'pipe', 'pipe'], env: workerEnv });
          worker.stdin.on('error', () => {});
          const execution = { worker, closed: new Promise(resolve => worker.once('close', resolve)) };
          workers.push(execution);
          if (frame) worker.stdin.write(frame + '\n');
          else worker.stdin.end();
          const observe = chunk => {
            workerOutput += chunk;
            const event = mode === 'running RED' ? 'PAYLOAD_RUNNING' : 'waiting for admission';
            if (interrupted || interruptions === losses || !workerOutput.includes(event)) return;
            writeFileSync(dropped, '');
            interrupted = ++interruptions;
            if (mode === 'cancelled waiting RED') send('cancel');
            else if (keepLifeline) {
              disconnected.push(execution);
              finish(255);
            } else worker.stdin.end();
          };
          worker.stdout.on('data', chunk => {
            if (!socket.writableEnded) send('stdout', chunk.toString());
            observe(chunk);
          });
          worker.stderr.on('data', chunk => {
            output += chunk;
            observe(chunk);
          });
          worker.on('close', status => {
            if (interrupted === losses) rmSync(held, { force: true });
            if (!socket.writableEnded) finish(interrupted && mode === 'running RED' ? 255 : status ?? 1);
          });
        };
        input.once('line', start);
        input.once('close', () => {
          if (!worker) start();
          else if (!(interrupted && keepLifeline)) worker.stdin.end();
        });
      });
    });
    t.after(async () => {
      for (const { worker } of workers) worker.stdin.end();
      await Promise.all(workers.map(({ closed }) => closed));
      await new Promise(resolve => server.close(resolve));
      await broker.close();
      rmSync(admissionRoot, { recursive: true, force: true });
    });
    await broker.start();
    await new Promise((resolve, reject) => server.once('error', reject).listen(address, resolve));
    writeFileSync(join(repo, 'ssh'), `#!${process.execPath}
const socket = require('node:net').createConnection(${JSON.stringify(address)});
socket.write(JSON.stringify(process.argv.at(-1)) + '\\n');
process.stdin.pipe(socket);
require('node:readline').createInterface({ input: socket }).on('line', line => {
  const { kind, value } = JSON.parse(line);
  if (kind === 'stdout') process.stdout.write(value);
  if (kind === 'cancel') process.kill(process.ppid, 'SIGTERM');
  if (kind === 'status') {
    process.exitCode = value;
    process.stdin.destroy();
  }
});
`, { mode: 0o700 });
    writeFileSync(join(repo, 'sleep'), '#!/bin/bash\nexit 0\n', { mode: 0o700 });
    const options = workerOptions(counted ? vitest : [process.execPath, '-e', `
      const { appendFileSync, existsSync, readFileSync, writeFileSync } = require('node:fs');
      const red = readFileSync('value', 'utf8') === 'red\\n';
      appendFileSync(${JSON.stringify(phases)}, red ? 'RED\\n' : 'GREEN\\n');
      for (const name of ['HAPPIER_EXACT_WAIT', 'HAPPIER_EXACT_RESUME']) {
        if (Object.hasOwn(process.env, name)) appendFileSync(${JSON.stringify(phases)}, 'Inherited ' + name + '\\n');
      }
      if (red && ${keepLifeline} && !existsSync(${JSON.stringify(dropped)})) {
        writeFileSync(${JSON.stringify(held)}, '');
      }
      if (${mode === 'running RED'} && !existsSync(${JSON.stringify(dropped)})) {
        console.log('PAYLOAD_RUNNING');
        setInterval(() => {}, 1000);
      }
      process.exitCode = red ? 1 : 0;
    `]);
    const workerEnv = buildNativeAdmissionFixtureEnv(options.env);
    delete workerEnv.HAPPIER_EXACT_WAIT;
    delete workerEnv.HAPPIER_EXACT_RESUME;
    const controllerTree = privateAdmissionToolingTree({ repo, remote, toolingTree: options.controllerTree, admissionRoot });
    const worker = new URL('../workspaces/commitPackageTypecheck.mjs', import.meta.url).href;
    const client = spawn(process.execPath, ['--input-type=module', '-e', `
      import { runGitTypecheckWorker } from ${JSON.stringify(worker)};
      const result = await runGitTypecheckWorker({
        ...${JSON.stringify({ ...options, env: undefined, controllerTree })},
        env: process.env, exactWait: { expected: ${JSON.stringify(green)} },
      });
      process.exitCode = result.status;
    `], { cwd: options.cwd,
      env: { ...workerEnv, PATH: repo + ':' + workerEnv.PATH } });
    client.stdout.on('data', chunk => { output += chunk; });
    client.stderr.on('data', chunk => { output += chunk; });
    const closed = new Promise((resolve, reject) => client.once('error', reject).once('close', resolve));
    t.after(async () => {
      if (client.exitCode === null && client.signalCode === null) client.kill('SIGTERM');
      await closed;
    });
    assert.equal(await closed, expectedStatus, output);
    assert.equal(interruptions, losses, output);
    assert.equal(transfers.length, keepLifeline ? 2 : 1, output);
    if (keepLifeline) {
      if (waitingBaseline) {
        const [marker] = transfers[1].split(' ', 1);
        assert.deepEqual(marker.split(':', 3), ['BASELINE', '6', String(redExecuted)]);
        assert.ok(Buffer.byteLength(marker) > 128 * 1024, 'recovery must carry more than one Linux environment entry');
        assert.equal(transfers[1].slice(marker.length + 1), transfers[0], output);
      } else {
        assert.equal(transfers[1], `${counted ? 'GREEN:4' : 'GREEN'} ${transfers[0]}`, output);
      }
      if (counted) assert.ok(output.includes(`[exact-tree] pair verdict=valid RED=${redExecuted} GREEN=6`), output);
      if (waitingBaseline) assert.ok(output.includes(`baselineFailures=${baselineCases} newAssertions=1`), output);
      assert.equal(disconnected.length, losses, output);
      for (const { worker, closed } of disconnected) {
        assert.equal(await closed, 130, output);
        assert.equal(worker.stdin.writableEnded, false, output);
      }
    }
    if (expectedStatus === 1) assert.match(output, /Lost the SSH connection to linux-fixture/u);
    await Promise.all(workers.map(({ closed }) => closed));
    assert.equal(readFileSync(phases, 'utf8'), expectedPhases, output);
    const { waitingCount, activeCount } = broker.status();
    assert.deepEqual({ waitingCount, activeCount }, { waitingCount: 0, activeCount: 0 }, output);
    assert.equal(git('--git-dir', remote, 'for-each-ref', `refs/heads/${ref}`), '', output);
    assert.deepEqual(readdirSync(remote).filter(path => path.endsWith('.waiting')), [], output);
  });
});

workerTest('exact CLI wait releases Node, streams one large request, and retains cancellation and lost-worker cleanup', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'exact-client-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const worker = new URL('../workspaces/commitPackageTypecheck.mjs', import.meta.url).href;
  writeFileSync(join(dir, 'ssh'), `#!/bin/bash
if ! IFS= read -r frame || [[ $frame == recover ]]; then
  if [[ $frame == recover ]]; then
    if [[ $CASE == waiting ]]; then echo GREEN; exit 0; fi
    if [[ $CASE == proof_lost ]]; then echo GREEN; exit 255; fi
    if [[ $CASE == during_retire ]]; then exit 255; fi
  fi
  echo retired >> "$TMPDIR/$CASE"
  if [[ $CASE == during_retire ]]; then kill -TERM "$PPID"; fi
  if [[ $CASE == TERM || $CASE == INT ]]; then exit 0; fi
  echo 'private cleanup detail' >&2
  exit 1
fi
if [[ $CASE == waiting && $frame == "GREEN "* ]]; then
  [[ \${frame#GREEN } == "$(cat "$TMPDIR/first")" ]] || exit 92
  echo resumed
  exit 0
fi
echo "parent=$(readlink /proc/$PPID/exe) bytes=\${#frame}"
awk '/^Pss:/ {print $2}' "/proc/$PPID/smaps_rollup" >&2
case "$CASE" in
  TERM|INT|cancel_lost)
    if [[ $CASE == INT ]]; then kill -INT "$PPID"; else kill -TERM "$PPID"; fi
    if IFS= read -r extra; then exit 92; fi
    echo released
    if [[ $CASE == cancel_lost ]]; then exit 255; fi
    exit 130 ;;
  lost|during_retire|proof_lost) exit 255 ;;
  waiting) echo "$frame" > "$TMPDIR/first"; exit 255 ;;
  failed) exit 1 ;;
esac
exit 0
`, { mode: 0o700 });
  const code = `
    import { runGitTypecheckWorker } from ${JSON.stringify(worker)};
    const result = await runGitTypecheckWorker({
      ssh: { alias: 'fixture', config: '/dev/null', cliHomeDir: '/fixture', hostMemoryFloorKiB: 0 },
      remoteRepo: 'repo.git', controllerTree: 'HEAD', entry: 'scripts/testing/runExactTree.mjs',
      args: ['--worker', '--ref=rolling-exact-tests-turn/a7ce26a8-88eb-4875-90e8-615b90ba54b5'], cwd: process.cwd(), env: process.env, streamOutput: true,
      request: { tests: ['x'.repeat(160000)] }, exactWait: { expected: 'a'.repeat(40) },
    });
    process.exitCode = result.status;
  `;
  writeFileSync(join(dir, 'sleep'), '#!/bin/bash\nexit 0\n', { mode: 0o700 });
  for (const [mode, status] of [['waiting', 0], ['success', 0], ['during_retire', 130], ['TERM', 130], ['INT', 130], ['cancel_lost', 130], ['lost', 1], ['proof_lost', 1], ['failed', 1]]) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], {
      cwd: dir, env: { ...process.env, TMPDIR: dir, PATH: dir + ':' + process.env.PATH, CASE: mode },
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const exit = await new Promise((resolve, reject) => child.once('error', reject).once('close', resolve));
    assert.equal(exit, status, mode + ' ' + stderr);
    assert.match(stdout, /^parent=\S+\/bash bytes=160014\n/u);
    assert.equal(stdout.match(/parent=/gu)?.length, 1);
    assert.equal(stdout.includes('resumed'), mode === 'waiting');
    assert.equal(stdout.includes('released'), status === 130 && mode !== 'during_retire');
    if (mode === 'lost' || mode === 'proof_lost' || status === 130) {
      assert.equal(readFileSync(join(dir, mode), 'utf8'), 'retired\n');
      assert.equal(stderr.includes('could not retire'), mode !== 'TERM' && mode !== 'INT');
    } else assert.equal(existsSync(join(dir, mode)), false);
    assert.doesNotMatch(stdout + stderr, /private cleanup detail/u);
    t.diagnostic(mode + ' controller PSS (KiB) ' + stderr.match(/^\d+$/mu)?.[0]);
    if (mode === 'lost') assert.match(stderr, /Lost the SSH connection to fixture/u);
  }
});

workerTest('runs the exact worker trees in RED/GREEN order and retires the execution scratch', async t => {
  const { start, git, remote, ref, request, repo, env } = await workerFixture(t, {
    component: 'apps/cli/src',
    setupInstall(install) {
      writeFileSync(join(install, 'node_modules', 'managed-publication'), 'shared revision install');
    },
    setupSource(repo) {
      prepareCliWorkerFixture(repo);
      const directory = join(repo, 'apps/stack/scripts/utils/dev_targets');
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'remote_validation_workspace.mjs'), `
        import assert from 'node:assert/strict';
        import { existsSync, writeFileSync } from 'node:fs';
        import { join } from 'node:path';
        export async function prepareRemoteValidationWorkspace(options) {
          const { repoDir, componentRelativeDir, validationKind, preparationScope, requiredTools } = options;
          assert.equal(componentRelativeDir, 'apps/cli');
          assert.equal(validationKind, 'source-test');
          assert.equal(requiredTools, 'go');
          assert.equal(preparationScope, undefined, 'an opaque CLI command does not prove that it omits placed Sessions');
          assert.ok(existsSync(join(repoDir, 'node_modules')));
          assert.ok(existsSync(join(repoDir, 'packages/protocol/src/features/embeddedFeaturePolicies.generated.ts')));
          writeFileSync(join(repoDir, 'apps/cli/natives-prepared'), 'fixture native owner ran');
        }
      `);
    },
  });
  let output = '';
  const result = await start([process.execPath, '-e', `
    const fs = require('node:fs');
    const path = require('node:path');
    const assert = require('node:assert/strict');
    const bytes = fs.readFileSync('value');
    assert.equal(fs.readFileSync('../../../node_modules/managed-publication', 'utf8'), 'shared revision install');
    const otherPhase = bytes.toString() === 'red\\n' ? 'GREEN' : 'RED';
    if (fs.existsSync(path.join(process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP, otherPhase))) {
      throw Object.assign(new Error('Other phase was materialized'), { code: 'OTHER_PHASE_EXISTS' });
    }
    const loader = path.join(path.dirname(process.env.HAPPIER_GIT_WORKER_REQUEST),
      'apps/stack/scripts/utils/cli/cliDistBuildManifestLoader.mjs');
    import(loader).then(() => console.log('COLD_INSTALL_TOOLING_READY'), error => { console.error(error); process.exitCode = 2; });
    const policy = fs.readFileSync('../../../packages/protocol/src/features/embeddedFeaturePolicies.generated.ts', 'utf8');
    console.log('PREP=' + fs.readFileSync('../natives-prepared', 'utf8'));
    console.log('POLICY=' + policy.match(/(?:red|green)-policy/)[0]);
    console.log('BYTES=' + bytes.toString('hex'));
    console.log('SCRATCH=' + process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP);
    process.exitCode = bytes.toString() === 'red\\n' ? 1 : 0;
  `], undefined, data => { output += data; }, {
    env: { ...env, HAPPIER_STACK_STORAGE_DIR: join(repo, 'empty-login-storage') },
  });
  assert.equal(result.status, 0, output);
  assert.match(output, /PREP=fixture native owner ran\nPOLICY=red-policy\nBYTES=7265640a[\s\S]*PREP=fixture native owner ran\nPOLICY=green-policy\nBYTES=00ff100d0a/u);
  assert.equal(output.match(/^COLD_INSTALL_TOOLING_READY$/gmu)?.length, 2, output);
  for (const [phase, tree] of [['RED', request.red], ['GREEN', request.green]]) {
    assert.match(output, new RegExp(`\\[exact-tree\\] ${phase} wait=[^\\n]*\\n[\\s\\S]*?\\[exact-tree\\] ${phase} tree=${tree} checkout=`, 'u'));
    const records = output.split('\n').filter(line => line.startsWith(`[exact-tree] ${phase} `));
    const checkout = records.find(line => line.includes(' checkout='));
    for (const stage of ['clone', 'materialize', 'policies']) {
      assert.match(checkout, new RegExp(` ${stage}=[0-9.]+s`, 'u'));
    }
    assert.match(checkout, / reused=false$/u);
    assert.ok(records.some(line => / cleanup=[0-9.]+s$/u.test(line)), phase);
  }
  const scratch = output.match(/^SCRATCH=(.+)$/mu)?.[1];
  assert.ok(scratch, output);
  assert.equal(existsSync(scratch), false);
  assert.equal(git('--git-dir', remote, 'for-each-ref', `refs/heads/${ref}`), '');
});

workerTest('exact CLI compiler preparation leaves source-test helpers untouched', async t => {
  const { start } = await workerFixture(t, {
    component: 'apps/cli',
    inputCommand: ['--', 'node', '../../scripts/workspaces/runTypeScriptCli.mjs', '--noEmit', '-p', 'tsconfig.json'],
    setupSource(repo) {
      prepareCliWorkerFixture(repo);
      const directory = join(repo, 'apps/stack/scripts/utils/dev_targets');
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'remote_validation_workspace.mjs'),
        'throw new Error("Source-test preparation loaded for a compiler command");\n');
    },
  });
  let output = '';
  const result = await start([process.execPath, '-e', `
    const fs = require('node:fs');
    const assert = require('node:assert/strict');
    const red = fs.readFileSync('value', 'utf8') === 'red\\n';
    const policies = fs.readFileSync('../../packages/protocol/src/features/embeddedFeaturePolicies.generated.ts', 'utf8');
    assert.match(policies, red ? /red-policy/ : /green-policy/);
    console.log(red ? 'COMPILER_FIXTURE_RED' : 'COMPILER_FIXTURE_GREEN');
    process.exitCode = red ? 1 : 0;
  `], undefined, data => { output += data; });
  assert.equal(result.status, 0, output);
  assert.match(output, /COMPILER_FIXTURE_RED[\s\S]*COMPILER_FIXTURE_GREEN/u);
});

workerTest('named CLI tests prepare host helpers and include target helpers only for possible placed Sessions', async t => {
  const workspace = new URL('../../apps/stack/scripts/utils/dev_targets/remote_validation_workspace.mjs', import.meta.url);
  for (const [component, tests, expected, legacy] of [
    ['apps/cli', ['src/unit.test.ts', 'src/attached.integration.test.ts'], 'host-native'],
    ['apps/cli/src', ['unit.test.ts', 'subprocess/supervision/sessionHolder.target.test.ts'], 'all'],
    ['apps/cli/src', ['unit.test.ts'], 'host-native'],
    ['apps/cli', ['src/unit.test.ts'], 'host-native'],
    ['apps/cli', ['src/unit.test.ts', 'src/database.test.ts'], 'host-native'],
    ['apps/cli', ['src/alias.test.ts'], 'all'],
    ['apps/cli', ['src/legacy.test.ts'], 'all', true],
    ['apps/cli', ['src/unknown'], 'all'],
  ]) await t.test(`${component} ${tests.join(' ')}`, async t => {
    const { start } = await workerFixture(t, {
      component, tests,
      setupSource(repo) {
        prepareCliWorkerFixture(repo);
        writeFileSync(join(repo, 'apps/stack/scripts/utils/proc/pm.mjs'), `
          import { writeFileSync } from 'node:fs';
          export async function ensureServerGeneratedProviderOutputs(_dir, root) {
            writeFileSync(root + '/fixture-client', 'generated');
          }
        `);
        for (const file of tests) {
          mkdirSync(join(repo, component, file, '..'), { recursive: true });
          if (file === 'src/alias.test.ts') {
            const target = 'subprocess/supervision/sessionHolder.target.test.ts';
            mkdirSync(join(repo, component, 'src', target, '..'), { recursive: true });
            writeFileSync(join(repo, component, 'src', target), '');
            symlinkSync(target, join(repo, component, file));
          } else writeFileSync(join(repo, component, file), file === 'src/database.test.ts'
            ? "import { createLightSqliteHarness } from '../../server/sources/testkit/sqlite';" : '');
        }
        // The worker loads the preparation entry point shipped by the selected tree.
        const directory = join(repo, 'apps/stack/scripts/utils/dev_targets');
        mkdirSync(directory, { recursive: true });
        writeFileSync(join(directory, 'remote_validation_workspace.mjs'), `
          ${legacy ? '' : `import * as workspace from '${workspace.href}';
            export const sourceTestNativeScope = workspace.sourceTestNativeScope;`}
          export async function prepareRemoteValidationWorkspace({ preparationScope, requiredTools }) {
            console.log('NATIVE_TOOLS=' + requiredTools + ':' + (preparationScope ?? 'all'));
          }
        `);
      },
    });
    let output = '';
    const result = await start([process.execPath, '-e', `
      const fs = require('node:fs');
      const args = process.argv.slice(1);
      console.log('CLIENT=' + fs.existsSync('${relative(component, '.').replaceAll('\\', '/')}/fixture-client'));
      process.exitCode = fs.readFileSync('value', 'utf8') === 'red\\n' ? 1 : 0;
      fs.writeFileSync(process.env.HAPPIER_EXACT_VITEST_REPORT, JSON.stringify({
        testResults: args.filter(arg => ${JSON.stringify(tests)}.includes(arg)).map(name => ({
          name, passed: 1 - process.exitCode, failed: process.exitCode, assertionFailures: process.exitCode, executed: 1,
        })),
      }));
    `, '--', ...tests], undefined, data => { output += data; });
    assert.equal(result.status, 0, output);
    const independent = component === 'apps/cli' && tests.length === 1 && ['src/unit.test.ts', 'src/legacy.test.ts'].includes(tests[0]);
    assert.deepEqual([...new Set(output.match(/^CLIENT=.+$/gmu))], ['CLIENT=' + !independent]);
    assert.deepEqual(output.match(/^NATIVE_TOOLS=.+$/gmu), Array(2).fill('NATIVE_TOOLS=go:' + expected));
  });
});

async function assertPackagesTestsPreparation(t, mode) {
  const named = mode === 'named raw core-slow';
  const raw = mode === 'raw core-slow' || named;
  const requiredTools = raw && !named ? 'go' : 'docker,go';
  const scope = raw && !named ? 'session-targets' : 'host-native';
  const spec = 'probe.test.ts';
  const runner = raw ? 'scripts/run-vitest-with-heartbeat.mjs' : 'scripts/run-extended-db-docker.mjs';
  const selectedMode = mode === 'Docker e2e'
    ? ['e2e', '--e2e-file', 'suites/core-e2e/machines.scopedStartDeviceSignOut.slow.e2e.test.ts'] : ['ui'];
  const inputCommand = raw ? ['--', process.execPath, runner, '--config=./vitest.core.slow.config.ts', ...(named ? [spec] : [])]
    : ['--required-tools=docker', '--', 'env', 'HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT=1',
      process.execPath, runner, '--db', 'postgres', '--mode', ...selectedMode];
  const bin = mkdtempSync(join(tmpdir(), 'happier-exact-db-preparation-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  for (const tool of ['docker', 'go']) writeFileSync(join(bin, tool), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const login = join(bin, 'worker-login');
  writeFileSync(login, 'export PATH="$EXACT_FIXTURE_TOOL_BIN:$PATH"\n');
  const { request, start } = await workerFixture(t, {
    component: 'packages/tests',
    inputCommand,
    workerEnv: { BASH_ENV: login, EXACT_FIXTURE_TOOL_BIN: bin },
    setupSource(repo) {
      if (raw) writeFileSync(join(repo, 'packages/tests/vitest.core.slow.config.ts'), '');
      if (named) writeFileSync(join(repo, 'packages/tests', spec), '// @happier-test-required-tools docker\nexport {};\n');
      prepareServerProviderFixture(repo);
      mkdirSync(join(repo, 'apps/cli'), { recursive: true });
      writeFileSync(join(repo, 'apps/cli/package.json'), JSON.stringify({ happierSourceTestTools: ['go'] }));
      mkdirSync(join(repo, 'packages/tests/scripts'));
      writeFileSync(join(repo, 'packages/tests', runner), `
        import { execFileSync } from 'node:child_process';
        import assert from 'node:assert/strict';
        import { readFileSync, writeFileSync } from 'node:fs';
        import { renderBackdrop } from '../../../apps/ui/renderBackdrop.mjs';
        if (${named}) assert.ok(process.argv.includes(${JSON.stringify(spec)}));
        console.log(renderBackdrop());
        console.log(execFileSync('../../apps/cli/session-exit-helper', { encoding: 'utf8' }).trim());
        process.exitCode = readFileSync('value', 'utf8') === 'red\\n' ? 1 : 0;
        if (process.env.HAPPIER_EXACT_VITEST_REPORT) writeFileSync(process.env.HAPPIER_EXACT_VITEST_REPORT, JSON.stringify({
          testResults: [{ name: ${JSON.stringify(spec)}, passed: 1 - process.exitCode,
            failed: process.exitCode, assertionFailures: process.exitCode, executed: 1 }],
        }));
      `);
      mkdirSync(join(repo, 'apps/ui'), { recursive: true });
      writeFileSync(join(repo, 'apps/ui/renderBackdrop.mjs'), "export { renderBackdrop } from './backdropWorkletCore.generated.mjs';");
      const directory = join(repo, 'apps/stack/scripts/utils/dev_targets');
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'remote_validation_workspace.mjs'), `
        import assert from 'node:assert/strict';
        import { mkdirSync, writeFileSync } from 'node:fs';
        import { join } from 'node:path';
        export async function prepareRemoteValidationWorkspace({ repoDir, componentRelativeDir, validationKind, preparationScope, requiredTools, vitestConfig }) {
          assert.deepEqual([componentRelativeDir, validationKind, preparationScope, requiredTools, vitestConfig],
            ['packages/tests', 'source-test', ${JSON.stringify(scope)}, ${JSON.stringify(requiredTools)},
              ${raw ? "'vitest.core.slow.config.ts'" : 'undefined'}]);
          writeFileSync(join(repoDir, 'apps/ui/backdropWorkletCore.generated.mjs'),
            "export const renderBackdrop = () => 'BACKDROP_IMPORTED';");
          mkdirSync(join(repoDir, 'apps/cli'), { recursive: true });
          writeFileSync(join(repoDir, 'apps/cli/session-exit-helper'),
            '#!/bin/sh\\nprintf "%s\\\\n" SESSION_EXIT_HELPER_RAN\\n', { mode: 0o755 });
        }
      `);
    },
  });
  let output = '';
  const result = await start(request.command, undefined, data => { output += data; });
  assert.equal(result.status, 0, output);
  assert.deepEqual(new Set(request.requiredTools.split(',')), new Set(requiredTools.split(',')));
  assert.equal(output.match(/^BACKDROP_IMPORTED$/gmu)?.length, 2, output);
  assert.equal(output.match(/^SESSION_EXIT_HELPER_RAN$/gmu)?.length, 2, output);
}

for (const mode of ['raw core-slow', 'named raw core-slow', 'Docker e2e', 'Docker ui']) {
  workerTest(`prepares packages/tests before running an exact ${mode} command`, t => assertPackagesTestsPreparation(t, mode));
}

workerTest('core-fast setup preserves both redacted buildShared diagnostics without a core-slow directory', async t => {
  const { start } = await workerFixture(t, { component: 'packages/tests', setupSource: prepareServerProviderFixture });
  let output = '';
  const result = await start(['env', 'HAPPIER_API_TOKEN=private-fast-token', process.execPath, '-e', `
    const fs = require('node:fs');
    const dir = '../../.project/tmp/vitest-global-setup/core-fast';
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(dir + '/cli.buildShared.stdout.log', 'TS2353 unknown field ' + process.env.HAPPIER_API_TOKEN);
    fs.writeFileSync(dir + '/cli.buildShared.stderr.log', 'build failed API_TOKEN=private-fast-token');
    fs.writeFileSync(dir + '/other.stderr.log', 'unrelated setup');
    process.exitCode = 1;
  `], undefined, data => { output += data; });
  assert.notEqual(result.status, 0, output);
  assert.match(output, /GREEN[\s\S]*cli\.buildShared\.stdout\.log[\s\S]*TS2353 unknown field/u);
  assert.match(output, /cli\.buildShared\.stderr\.log[\s\S]*build failed/u);
  assert.doesNotMatch(output, /private-fast-token|unrelated setup/u);
});

workerTest('keeps redacted preparation stderr when exact phase scratch is reclaimed', async t => {
  const { start } = await workerFixture(t, { component: 'packages/tests', setupSource: prepareServerProviderFixture });
  let output = '';
  const result = await start(['env', 'HAPPIER_E2E_LOGS_DIR=phase-logs', 'HAPPIER_API_TOKEN=opaque-fixture-secret', process.execPath, '-e', `
    const { mkdirSync, writeFileSync, readFileSync } = require('node:fs');
    const { resolve } = require('node:path');
    if (readFileSync('value', 'utf8') !== 'red\\n') {
      const setup = resolve(process.env.HAPPIER_E2E_LOGS_DIR, 'vitest-global-setup/core-slow');
      mkdirSync(setup, { recursive: true });
      writeFileSync(resolve(setup, 'server.sharedDeps.stderr.log'),
        'EARLIER\\n' + 'x'.repeat(20000) + '\\nERR_PNPM_RECURSIVE_RUN_FIRST_FAIL protocol build\\nAPI_TOKEN=exact-fixture-secret\\nreceived ' + process.env.HAPPIER_API_TOKEN + '\\n');
      writeFileSync(resolve(setup, 'server.sharedDeps.stdout.log'), 'unrelated stdout');
      mkdirSync(resolve('../../.project/tmp/unrelated'), { recursive: true });
      writeFileSync(resolve('../../.project/tmp/unrelated/other.stderr.log'), 'unrelated stderr');
      console.log('SCRATCH=' + process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP);
    }
    process.exitCode = 1;
  `], undefined, data => { output += data; });
  assert.notEqual(result.status, 0, output);
  const scratch = output.match(/^SCRATCH=(.+)$/mu)?.[1];
  assert.ok(scratch, output);
  assert.equal(existsSync(scratch), false);
  assert.match(output, /GREEN[\s\S]*server\.sharedDeps\.stderr\.log[\s\S]*ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL protocol build/u);
  assert.match(output, /API_TOKEN=<redacted>/u);
  assert.doesNotMatch(output, /exact-fixture-secret|opaque-fixture-secret|EARLIER|unrelated (?:std(?:out|err))/u);
});

workerTest('removes a RED tree with read-only directories and still runs GREEN', async t => {
  const { start } = await workerFixture(t);
  let output = '';
  const result = await start([process.execPath, '-e', `
    const fs = require('node:fs');
    const red = fs.readFileSync('value').toString() === 'red\\n';
    if (red) {
      // A daemon journey leaves a read-only skills cache in its phase tree.
      fs.mkdirSync('home/skills/cache/hash', { recursive: true });
      fs.writeFileSync('home/skills/cache/hash/SKILL.md', 'skill', { mode: 0o444 });
      fs.chmodSync('home/skills/cache/hash', 0o555);
      fs.chmodSync('home/skills/cache', 0o555);
    }
    console.log('SCRATCH=' + process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP);
    console.log(red ? 'RED_RAN' : 'GREEN_RAN');
    process.exitCode = red ? 1 : 0;
  `], undefined, data => { output += data; });
  assert.equal(result.status, 0, output);
  assert.match(output, /^RED_RAN$[\s\S]*^GREEN_RAN$/mu);
  const scratch = output.match(/^SCRATCH=(.+)$/mu)?.[1];
  assert.ok(scratch, output);
  assert.equal(existsSync(scratch), false);
});

workerTest('generates Server provider outputs from each mounted judgment tree and retains copies only for a shared pair', async t => {
  const { start, git, remote, ref, green } = await workerFixture(t, {
    component: 'apps/server',
    workspaceLinks: { 'node_modules/@happier-dev/protocol': 'packages/protocol' },
    setupSource(repo) {
      writeFileSync(join(repo, 'packages/protocol/package.json'), JSON.stringify({
        name: '@happier-dev/protocol',
        type: 'module',
        exports: { './env/parseBooleanEnv': { 'happier-source': './src/parseBooleanEnv.ts', default: './dist/parseBooleanEnv.js' } },
      }));
      mkdirSync(join(repo, 'packages/protocol/src'));
      writeFileSync(join(repo, 'packages/protocol/src/parseBooleanEnv.ts'),
        'export const parseBooleanEnv = (value: string): boolean => value === "true";');
      const directory = join(repo, 'apps/stack/scripts/utils/proc');
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'pm.mjs'), `
        import assert from 'node:assert/strict';
        import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
        import { join } from 'node:path';
        import { parseBooleanEnv } from '@happier-dev/protocol/env/parseBooleanEnv';
        export async function ensureServerGeneratedProviderOutputs(componentDir, repoDir, { runLocalOnly }) {
          assert.equal(componentDir, join(repoDir, 'apps/server'));
          assert.equal(runLocalOnly, true);
          assert.ok(existsSync(join(repoDir, 'node_modules')));
          assert.ok(parseBooleanEnv('true'));
          mkdirSync(join(componentDir, 'generated'), { recursive: true });
          writeFileSync(join(componentDir, 'generated/prisma-ready'), readFileSync(join(componentDir, 'value')));
          console.log('SERVER_PROVIDER_READY');
        }
      `);
    },
  });
  const payload = [process.execPath, '-e', `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const { join } = require('node:path');
    const bytes = fs.readFileSync('value');
    assert.deepEqual(fs.readFileSync('generated/prisma-ready'), bytes);
    console.log('SERVER_PRIVATE_COPY=' + fs.existsSync(join(process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP, 'generated')));
    process.exitCode = bytes.toString() === 'red\\n' ? 1 : 0;
  `];
  let output = '';
  const result = await start(payload, t.signal, data => { output += data; });
  assert.equal(result.status, 0, output);
  assert.match(output, /^\[exact-tree\] RED wait=[\s\S]*^SERVER_PROVIDER_READY$[\s\S]*^\[exact-tree\] GREEN wait=[\s\S]*^SERVER_PROVIDER_READY$/mu);
  assert.match(output, /^SERVER_PRIVATE_COPY=true$/mu, output);

  for (const [phase, commit] of [['RED', `${green}^`], ['GREEN', green]]) {
    git('push', '--quiet', remote, `${commit}:refs/heads/${ref}`);
    let phaseOutput = '';
    const phaseResult = await start(payload, t.signal, data => { phaseOutput += data; }, {
      args: ['--worker', `--ref=${ref}`, `--phase=${phase}`],
    });
    assert.equal(phaseResult.status, 0, phaseOutput);
    assert.match(phaseOutput, /^SERVER_PRIVATE_COPY=false$/mu, phaseOutput);
  }
});

workerTest('prepares the Server run-local Prisma clients for every tree whose tests run Server sources', async t => {
  // 2026-12-14: CLI composed tests (Kilo Send, the CLI link run) and source-mode end-to-end
  // runs import Server sources and stopped on '.prisma/client/default' from the borrowed install.
  const { start } = await workerFixture(t, {
    component: 'packages/tests',
    setupSource(repo) {
      const directory = join(repo, 'apps/stack/scripts/utils/proc');
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'pm.mjs'), `
        import assert from 'node:assert/strict';
        import { mkdirSync, writeFileSync } from 'node:fs';
        import { join } from 'node:path';
        export async function ensureServerGeneratedProviderOutputs(componentDir, repoDir, { runLocalOnly }) {
          assert.equal(componentDir, join(repoDir, 'apps/server'));
          assert.equal(runLocalOnly, true);
          mkdirSync(componentDir, { recursive: true });
          writeFileSync(join(componentDir, 'prisma-ready'), 'ready');
        }
      `);
    },
  });
  let output = '';
  const result = await start([process.execPath, '-e', `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    assert.ok(fs.existsSync('../../apps/server/prisma-ready'), 'Server Prisma clients were not prepared');
    process.exitCode = fs.readFileSync('value').toString() === 'red\\n' ? 1 : 0;
  `], undefined, data => { output += data; });
  assert.equal(result.status, 0, output);
});

workerTest('the public exact runner completes a portable UI pair through scoped worker admission', async t => {
  const component = 'apps/ui';
  const payload = [process.execPath, 'check.mjs'];
  const { repo, remote, git, baseTree, patch, greenPatch, env: workerEnv } = await workerFixture(t, {
    component, scoped: true, changeLayout: false, inputCommand: ['--', ...payload],
    setupSource(repo) {
      // The submitted tree supplies UI preparation. There are no UI packages
      // to build in this fixture.
      const preparation = join(repo, 'apps/stack/scripts/utils/dev_targets/remote_validation_workspace.mjs');
      mkdirSync(dirname(preparation), { recursive: true });
      writeFileSync(preparation, 'export async function prepareRemoteValidationWorkspace() {}\n');
      writeFileSync(join(repo, component, 'check.mjs'), `
        import { readFileSync } from 'node:fs';
        const value = readFileSync('value');
        if (value.toString() === 'red\\n') {
          console.log('UI payload RED');
          process.exitCode = 1;
        } else {
          if (!value.equals(Buffer.from([0, 0xff, 0x10, 0x0d, 0x0a]))) throw new Error('GREEN tree bytes are missing');
          console.log('UI payload GREEN');
        }
      `);
    },
  });
  warmExactToolingTip(git, remote);
  const admissionRoot = mkdtempSync('/tmp/ha-pair-');
  t.after(() => rmSync(admissionRoot, { recursive: true, force: true }));
  const native = await installNativeAdmissionFixture({ root: repo, admissionRoot, totalCpuCores: 8, hostLoad: 0 });
  await native.setMemoryObservation({ totalMemoryKiB: 64 * 1024 * 1024, availableMemoryKiB: 64 * 1024 * 1024 });
  const executor = dirname(native.memoryOverridePath);
  const carrier = 'apps/stack/scripts/utils/dev_targets/exact_admission_scope.mjs';
  copyFileSync(new URL(`../../${carrier}`, import.meta.url), join(executor, carrier));
  // The fake SSH endpoint runs the real worker shell with the fixture HOME
  // and PATH. Skip login startup because it belongs to the physical host.
  writeFileSync(join(repo, 'ssh'), `#!/bin/bash
cd -- "$HOME"
command=\${!#}
exec /bin/bash -c "\${command/#exec bash -lc /exec bash -c }"
`, { mode: 0o700 });
  const fixtureEnv = { ...buildNativeAdmissionFixtureEnv(), HOME: repo, PATH: `${repo}:${process.env.PATH}`,
    HAPPIER_STACK_HOME_DIR: repo, HAPPIER_STACK_STORAGE_DIR: workerEnv.HAPPIER_STACK_STORAGE_DIR,
    HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'controller-state'), HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl1' };
  if (fixtureEnv.TMPDIR === fixtureEnv.HAPPIER_REMOTE_EXEC_COMMAND_TEMP) delete fixtureEnv.TMPDIR;
  delete fixtureEnv.HAPPIER_REMOTE_EXEC_COMMAND_TEMP;
  const launcher = join(repo, 'apps/stack/bin/hstack-exec');
  mkdirSync(dirname(launcher), { recursive: true });
  writeFileSync(launcher, `#!/bin/sh
[ "$1" = --execution-worker-endpoints=focused-validation-ui ] || exit 64
printf '%s\\000' nl1 fixture /dev/null "$HOME/cli" "$PATH" 0 0 "${executor}"
`, { mode: 0o700 });

  const { stdout } = await promisify(execFile)(process.execPath, [
    fileURLToPath(new URL('./runExactTree.mjs', import.meta.url)), '--foreground',
    '--base', baseTree, '--component', component, '--red-patch', patch, '--patch', greenPatch, '--', ...payload,
  ], { cwd: repo, env: fixtureEnv, signal: t.signal, encoding: 'utf8' });
  assert.deepEqual(stdout.match(/^UI payload .*$/gmu), ['UI payload RED', 'UI payload GREEN'], stdout);
  assert.deepEqual([...stdout.matchAll(/phase=(RED|GREEN) worker=nl1 /gu)].map(match => match[1]), ['RED', 'GREEN'], stdout);
  assert.match(stdout, /class=focused-validation-ui result=0 /u);
});

workerTest('the public exact runner preserves scoped endpoint refusals and legacy Server-source placement', t => {
  function uiFixture(changeLayout) {
    const input = fixture(t, {
      component: 'apps/ui', changeLayout,
      setupSource(repo) {
        writeFileSync(join(repo, 'apps/ui/check.mjs'), 'process.exitCode = 0;\n');
        writeFileSync(join(repo, 'apps/ui/check with private-argument.mjs'), 'process.exitCode = 0;\n');
      },
    });
    const launcher = join(input.repo, 'apps/stack/bin/hstack-exec');
    mkdirSync(dirname(launcher), { recursive: true });
    // The launcher boundary records the endpoint choice and supplies no runnable worker.
    writeFileSync(launcher, `#!/bin/sh
printf '%s\\n' "$1" >> placement.log
case "$1" in
  --execution-worker-endpoints=*)
    if [ "$EXACT_FIXTURE_ENDPOINT_ERROR" = 1 ]; then
      printf '%s\\n' 'fixture endpoint configuration is invalid' >&2
      exit 64
    fi
    ;;
  --execution-workers-with-resource-floors=*)
    printf '%s\\0' nl1 linux-fixture /dev/null /tmp/fixture-cli /bin 0 0
    ;;
  --select-git-worker)
    for argument do
      case "$argument" in
        --identity-arg=*) printf '%s\\n' "$argument" ;;
      esac
    done > placement-identity.log
    ;;
esac
`, { mode: 0o700 });
    return input;
  }
  const stable = uiFixture(false);
  const addedPath = uiFixture(true);
  const sourceLoader = new URL('../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url);
  const bridge = new URL('../../packages/cli-common/workspaceBundleLock.mjs', import.meta.url);
  const placementModule = new URL('../workspaces/commitPackageTypecheck.mjs', import.meta.url);
  const preloadModule = source => `--import=data:text/javascript,${encodeURIComponent(source)}`;
  // Model an already-linked prepublication lock module. The live loader
  // resumes serving current source after the initial link.
  const cachedPriorBridge = preloadModule(`
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    import { registerHooks } from 'node:module';
    const bridge = ${JSON.stringify(bridge.href)};
    const source = readFileSync(new URL(bridge), 'utf8').replace(
      'export function readWorkspaceBundleLockPriorityState(', 'function readWorkspaceBundleLockPriorityState(');
    const hooks = registerHooks({ load(url, context, next) {
      if (url !== bridge) return next(url, context);
      return { format: 'module', source, shortCircuit: true };
    } });
    try { assert.equal('readWorkspaceBundleLockPriorityState' in await import(bridge), false); }
    finally { hooks.deregister(); }
  `);
  // Only the import operand changed. Link the original placement caller's
  // broker edge against the currently reconciled broker module.
  const legacyProjection = preloadModule(`
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (context.parentURL === ${JSON.stringify(placementModule.href)}
        && specifier === '../../apps/stack/scripts/utils/dev_targets/execution_provenance.mjs') {
        console.log('fixture: legacy broker projection');
        return next('../../apps/stack/scripts/utils/proc/admission_broker.mjs', context);
      }
      return next(specifier, context);
    } });
  `);
  const runner = new URL('./runExactTree.mjs', import.meta.url);
  function placement({ input = stable, worker = 'nl1', paired = false, preload, script = 'check.mjs',
    server = false, endpointError = false } = {}) {
    const { repo, baseTree, patch, greenPatch } = input;
    writeFileSync(join(repo, 'placement.log'), '');
    const result = spawnSync(process.execPath, ['--conditions=happier-source', `--import=${sourceLoader.href}`,
      ...(preload ? [preload] : []), runner.pathname,
      '--foreground', '--base', baseTree, '--component', 'apps/ui', '--class=focused-validation-ui',
      ...(paired ? ['--red-patch', patch] : []), '--patch', greenPatch, ...(server ? ['--server-source'] : []),
      '--', process.execPath, script], {
      cwd: repo, encoding: 'utf8', env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_WORKERS: worker,
        HAPPIER_COMMIT_TYPECHECK_DIR: join(repo, 'state'), EXACT_FIXTURE_ENDPOINT_ERROR: endpointError ? '1' : '0' },
    });
    if (preload === legacyProjection) assert.match(result.stdout, /^fixture: legacy broker projection$/mu);
    assert.equal(result.status, 1, result.stderr);
    if (endpointError) {
      assert.match(result.stderr, /fixture endpoint configuration is invalid/u);
      assert.doesNotMatch(result.stderr, /worker-unavailable/u);
    } else {
      assert.match(result.stderr, /worker-unavailable/u);
    }
    assert.doesNotMatch(result.stdout, /phaseRequestedAt=/u);
    return readFileSync(join(repo, 'placement.log'), 'utf8').trim().split('\n');
  }
  const ordinary = ['--execution-workers-with-resource-floors=focused-validation-ui', '--select-git-worker'];
  const scoped = ['--execution-worker-endpoints=focused-validation-ui'];
  const placementIdentity = ({ repo }) => readFileSync(join(repo, 'placement-identity.log'), 'utf8').trim().split('\n');
  assert.deepEqual(placement({ paired: true }), scoped);
  assert.deepEqual(placement({ input: addedPath, paired: true, server: true }), ordinary);
  assert.deepEqual(placementIdentity(addedPath), ['--identity-arg=node', '--identity-arg=check.mjs']);
  assert.deepEqual(placement(), scoped);
  assert.deepEqual(placement({ worker: 'nl3' }), scoped);
  for (const preload of [cachedPriorBridge, legacyProjection]) {
    assert.deepEqual(placement({ input: addedPath, paired: true, server: true, preload, script: 'check with private-argument.mjs' }), ordinary);
    assert.deepEqual(placementIdentity(addedPath), ['--identity-arg=node']);
  }
  // An empty or invalid scoped inventory never enters the legacy selector.
  assert.deepEqual(placement({ input: addedPath, paired: true }), scoped);
  assert.deepEqual(placement({ input: addedPath, paired: true, endpointError: true }), scoped);
});

workerTest('exact UI pairs share preparation custody and only prepare Server when requested', async t => {
  for (const { server, changeLayout, label } of [
    { server: true, changeLayout: false, label: 'real Server' },
    { server: false, changeLayout: false, label: 'UI alone' },
    { server: false, changeLayout: true, label: 'added tracked path' },
  ]) await t.test(label, async t => {
    const { request, start, git, remote, ref, green } = await workerFixture(t, {
      component: 'apps/ui',
      changeLayout,
      inputCommand: [...(server ? ['--server-source'] : []), '--', process.execPath, 'check.mjs'],
      setupSource(repo) {
        // The selected checkout supplies its own UI preparation and Server generator.
        const utils = join(repo, 'apps/stack/scripts/utils');
        mkdirSync(join(utils, 'dev_targets'), { recursive: true });
        mkdirSync(join(utils, 'proc'));
        mkdirSync(join(repo, 'apps/server/prisma'), { recursive: true });
        writeFileSync(join(repo, 'apps/server/prisma/schema.prisma'), 'fixture');
        writeFileSync(join(utils, 'dev_targets/remote_validation_workspace.mjs'), `
          import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
          import { join } from 'node:path';
          export async function prepareRemoteValidationWorkspace({ repoDir, componentRelativeDir, pairedUiAssets }) {
            if (!pairedUiAssets) {
              const ui = join(repoDir, componentRelativeDir);
              writeFileSync(join(ui, 'ui-ready'), existsSync(join(ui, 'alias')) ? 'cold alias' : 'cold regular');
              return;
            }
            const { directory, installIdentity, retain } = pairedUiAssets;
            const record = join(directory, 'fixture-ui-assets');
            if (!installIdentity || directory !== join(process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP, 'paired-ui-assets')) {
              throw new Error('UI preparation is outside the borrowed install and command scratch custody');
            }
            if (retain) {
              mkdirSync(directory);
              writeFileSync(record, installIdentity);
            } else if (readFileSync(record, 'utf8') !== installIdentity) {
              throw new Error('UI preparation used a different borrowed installation');
            }
            writeFileSync(join(repoDir, componentRelativeDir, 'ui-ready'), retain ? 'built' : 'reused');
          }
        `);
        writeFileSync(join(utils, 'proc/pm.mjs'), `
          import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
          import { join } from 'node:path';
          export async function ensureServerGeneratedProviderOutputs(dir) {
            const client = join(dir, 'generated/client');
            mkdirSync(join(dir, 'generated'), { recursive: true });
            writeFileSync(client, existsSync(client) ? 'reused ' + readFileSync(client, 'utf8') : readFileSync(join(dir, 'prisma/schema.prisma')));
          }
        `);
        writeFileSync(join(repo, 'apps/ui/check.mjs'), `
          import { existsSync, readFileSync, writeFileSync } from 'node:fs';
          const client = '../server/generated/client';
          console.log('UI=' + readFileSync('ui-ready', 'utf8') + ' SERVER=' + (existsSync(client) ? readFileSync(client, 'utf8') : 'absent'));
          console.log('SCRATCH=' + process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP);
          if (existsSync(client)) writeFileSync(client, 'changed by test');
          process.exitCode = readFileSync('value', 'utf8') === 'red\\n' ? 1 : 0;
        `);
      },
    });
    let output = '';
    const result = await start(request.command, t.signal, data => { output += data; });
    assert.equal(result.status, 0, output);
    assert.deepEqual(output.match(/^UI=.+$/gmu), server
      ? ['UI=built SERVER=fixture', 'UI=reused SERVER=reused fixture']
      : changeLayout ? ['UI=cold regular SERVER=absent', 'UI=cold alias SERVER=absent']
        : ['UI=built SERVER=absent', 'UI=reused SERVER=absent'], output);
    if (!changeLayout) return;

    const scratchRoots = [];
    for (const [phase, commit, ui] of [['RED', `${green}^`, 'regular'], ['GREEN', green, 'alias']]) {
      git('push', '--quiet', remote, `${commit}:refs/heads/${ref}`);
      let phaseOutput = '';
      const separated = await start(request.command, t.signal, data => { phaseOutput += data; }, {
        args: ['--worker', `--ref=${ref}`, `--phase=${phase}`],
      });
      assert.equal(separated.status, 0, phaseOutput);
      assert.deepEqual(phaseOutput.match(/^UI=.+$/gmu), [`UI=cold ${ui} SERVER=absent`], phaseOutput);
      const scratch = /^SCRATCH=(.+)$/mu.exec(phaseOutput)?.[1];
      assert.ok(scratch, phaseOutput);
      assert.equal(existsSync(scratch), false);
      assert.equal(git('--git-dir', remote, 'for-each-ref', `refs/heads/${ref}`), '');
      scratchRoots.push(scratch);
    }
    assert.notEqual(scratchRoots[0], scratchRoots[1]);
  });
});

workerTest('losing the controller lifetime stream stops the worker and retires its scratch', async t => {
  const { start, git, remote, ref } = await workerFixture(t);
  const controller = new AbortController();
  let output = '';
  let scratch;
  const result = start([process.execPath, '-e', `
    console.log('SCRATCH=' + process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP);
    setInterval(() => {}, 1000);
  `], controller.signal, data => {
    output += data;
    scratch ??= output.match(/^SCRATCH=(.+)\n/mu)?.[1];
    if (scratch) controller.abort();
  });
  await assert.rejects(result, { name: 'AbortError' });
  assert.ok(scratch, output);
  assert.equal(existsSync(scratch), false);
  assert.equal(git('--git-dir', remote, 'for-each-ref', `refs/heads/${ref}`), '');
});

workerTest('rejects a missing named test before queuing either checkout', async t => {
  const { start } = await workerFixture(t, { tests: ['missing.test.ts'] });
  let output = '';
  const result = await start([process.execPath, '-e', 'throw new Error("the payload must not run")'],
    undefined, data => { output += data; });
  assert.equal(result.status, 1, output);
  assert.match(output, /Test file component\/missing.test.ts is absent/u);
  assert.doesNotMatch(output, /wait=|checkout=|the payload must not run/u);
});

workerTest('rejects manifest and lockfile drift already present in the named base before admission', async t => {
  const { start } = await workerFixture(t, {
    setupSource(repo) {
      writeFileSync(join(repo, 'component/package.json'), JSON.stringify({
        name: 'exact-component', dependencies: { 'missing-exact-package': '1.0.0' },
      }));
    },
  });
  let output = '';
  const result = await start([process.execPath, '-e', 'throw new Error("the payload must not run")'],
    undefined, data => { output += data; });
  assert.equal(result.status, 1, output);
  assert.match(output, /dependency inputs failed:.*ERR_PNPM_OUTDATED_LOCKFILE/u);
  assert.doesNotMatch(output, /wait=|checkout=|the payload must not run/u);
});

workerTest('rejects a selected tree without its pnpm lockfile before admission', async t => {
  const { start } = await workerFixture(t, {
    setupSource(repo) {
      rmSync(join(repo, 'pnpm-lock.yaml'));
    },
  });
  let output = '';
  const result = await start([process.execPath, '-e', 'throw new Error("the payload must not run")'],
    undefined, data => { output += data; });
  assert.equal(result.status, 1, output);
  assert.match(output, /dependency inputs failed:.*missing pnpm-lock.yaml/u);
  assert.doesNotMatch(output, /wait=|checkout=|the payload must not run/u);
});

workerTest('a refused install after checkout reports an unrun phase without a test count', async t => {
  const { start } = await workerFixture(t, {
    tests: ['probe.test.ts'],
    setupSource(repo) {
      writeFileSync(join(repo, 'component/probe.test.ts'), '// never reached\n');
      const target = join(repo, 'apps/stack/scripts/utils/dev_targets');
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, 'remote_validation_workspace.mjs'), `
        export async function prepareRemoteValidationWorkspace() {
          throw Object.assign(new Error('worker disk headroom reserved by live grants'), { code: 'HSTACK_DISK_UNAVAILABLE' });
        }
      `);
    },
  });
  let output = '';
  const result = await start([process.execPath, '-e', 'throw new Error("payload started")', '--'],
    undefined, data => { output += data; });
  assert.equal(result.status, 1, output);
  assert.match(output, /RED verdict=not-run.*worker disk headroom reserved by live grants/u);
  assert.match(output, /pair verdict=invalid RED=unknown GREEN=0/u);
  assert.doesNotMatch(output, /payload started|RED tests=|GREEN wait=/u);
});

workerTest('does not count a test collection failure as RED', async t => {
  const { start } = await workerFixture(t, {
    tests: ['probe.test.ts'],
    setupSource(repo) {
      writeFileSync(join(repo, 'component/probe.test.ts'), '// synthetic collection result\n');
      const target = join(repo, 'apps/stack/scripts/utils/dev_targets');
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, 'remote_validation_workspace.mjs'), 'export async function prepareRemoteValidationWorkspace() {}');
    },
  });
  let output = '';
  const result = await start([process.execPath, '-e', `
    require('node:fs').writeFileSync(process.env.HAPPIER_EXACT_VITEST_REPORT, JSON.stringify({ testResults: [] }));
    process.exitCode = 1;
  `, '--'], undefined, data => { output += data; });
  assert.equal(result.status, 1, output);
  assert.match(output, /RED verdict=not-run: did not run the expected tests/u);
  assert.doesNotMatch(output, /GREEN checkout=|GREEN wait=/u);
});

workerTest('an exact transfer retries a refused handshake once on the same turn before dispatch', async t => {
  const { repo: scratch } = fixture(t);
  const repo = new URL('../../', import.meta.url).pathname;
  const toolingTree = process.env.HAPPIER_EXACT_TREE_TEST_TOOLING
    ?? execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  const reset = 'kex_exchange_identification: read: Connection reset by peer\r\n';
  const run = async (...failures) => {
    const pushes = [];
    const dispatched = [];
    const result = await runExactTreeValidation({
      repo, toolingTree, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(scratch, 'state') },
      workers: ['mac3-linux'], request: { green: toolingTree, resourceClass: 'focused-validation' },
      transport: {
        ssh: alias => ({ alias }), listRefs: () => '',
        push: ({ alias }, commit, ref) => {
          pushes.push({ alias, commit, ref });
          return failures.shift() ?? { status: 0 };
        },
        dispatch: worker => { dispatched.push(worker); return { status: 255, stderr: reset }; },
      },
    });
    assert.ok(pushes.length > 0);
    for (const push of pushes) assert.deepEqual(push, pushes[0]);
    return [pushes.length, dispatched, result.code ?? result.status];
  };
  const refusal = { status: 128, stderr: reset + 'fatal: Could not read from remote repository.' };
  assert.deepEqual(await run(refusal), [2, ['mac3-linux'], 255]);
  assert.deepEqual(await run({ status: 255, stderr: reset }, refusal), [2, [], 'worker-git-push-failed']);
  assert.deepEqual(await run({ status: 255, stderr: 'Permission denied (publickey).' }), [1, [], 'worker-git-push-failed']);
});

workerTest('reports a lost worker and retires only that isolated turn', async t => {
  const { repo: scratch } = fixture(t);
  const repo = new URL('../../', import.meta.url).pathname;
  const toolingTree = process.env.HAPPIER_EXACT_TREE_TEST_TOOLING
    ?? execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: repo, encoding: 'utf8' }).trim();
  const env = { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: join(scratch, 'state') };
  let published;
  const result = await runExactTreeValidation({
    repo, toolingTree, env, workers: ['mac-host', 'windows2-linux'],
    request: { green: toolingTree, resourceClass: 'focused-validation' },
    transport: {
      selectWorker(eligible) {
        assert.deepEqual(eligible, ['windows2-linux']);
        return eligible[0];
      },
      ssh: alias => ({ alias }),
      listRefs: () => '',
      push: (_ssh, commit, ref) => {
        published = { commit, ref };
        return { status: 0 };
      },
      dispatch: async () => ({ status: 255 }),
      retire: async ({ alias }, ref, commit) => {
        assert.equal(alias, 'windows2-linux');
        assert.match(ref, /^refs\/heads\/rolling-exact-tests-turn\/[a-f0-9-]+$/u);
        assert.deepEqual({ commit, ref }, published);
        published = undefined;
      },
    },
  });
  assert.equal(result.status, 255);
  assert.equal(result.worker, 'windows2-linux');
  assert.equal(published, undefined);
});

test('checks dependencies declared by the package that owns a nested component', async t => {
  const { repo } = fixture(t);
  const root = join(repo, 'component');
  const manifest = { name: '@happier/fixture', dependencies: { 'missing-exact-package': '1.0.0' } };
  writeFileSync(join(root, 'package.json'), JSON.stringify(manifest));
  mkdirSync(join(root, 'sources'));
  const check = () => assertValidationPackagesAvailable({
    repoDir: repo, componentRelativeDir: 'component/sources',
    packages: new Map([[manifest.name, { root, manifest }]]),
  });
  await assert.rejects(check, { code: 'HAPPIER_VALIDATION_PACKAGES_UNAVAILABLE' });
  const installed = join(root, 'node_modules', 'missing-exact-package');
  mkdirSync(installed, { recursive: true });
  writeFileSync(join(installed, 'package.json'), '{"name":"missing-exact-package"}');
  await check();
});
