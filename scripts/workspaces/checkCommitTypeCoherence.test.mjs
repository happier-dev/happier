// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import childProcess from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { checkCommitTypeCoherence } from './checkCommitTypeCoherence.mjs';
import * as coherence from './checkCommitTypeCoherence.mjs';
import * as diagnosticMessages from './commitTypeCoherenceDiagnostics.mjs';
import { resolveTypeScriptCliInvocation } from './resolveTypeScriptCliInvocation.mjs';
import { installUiTypecheckFixtureDependencies } from '../testing/lib/typecheckProjectFixture.mjs';
import { resolveHeavyweightMemoryFloorKiB } from '../../apps/stack/scripts/utils/dev_targets/remote_commands.mjs';
import { createAdmissionBroker, readAdmissionMemorySample } from '../../apps/stack/scripts/utils/proc/admission_broker.mjs';
import { runAdmittedTask } from '../../apps/stack/scripts/utils/proc/admission_client.mjs';
import { COMMIT_TYPE_COHERENCE_ADMISSION_CLASS } from '../../apps/stack/scripts/utils/dev_targets/command_resources.mjs';
import { holdNativeAdmissionFixtureMemory, installNativeAdmissionControllerFixture, installWorkspaceAdmissionProcessFixture } from '../../apps/stack/scripts/testkit/core/native_admission_fixture.mjs';
import { FIXTURE_MACHINE_SCHEMA, generateServerClients, installServerGeneratorFixture, writeServerSchemas } from '../../apps/stack/scripts/testkit/core/server_generator_fixture.mjs';

// A shared dirty checkout: the worktree holds both halves of a change, a commit takes only one.

test('bundled plugin compiler roots follow source registration when the CLI census is stale', async t => {
  const { repo, write, commitOnly } = await checkout(t);
  const { affectsBundledPluginCompile, bundledPluginCompilerRoots } = await import('./commitTreeEntryLoads.mjs');
  for (const [dir, manifest] of [
    ['apps/cli', { name: '@happier-dev/cli', bundledDependencies: ['@happier-dev/plugins-published'] }],
    ['packages/plugins/bundled', { name: '@happier-dev/plugins-bundled', dependencies: { '@fixture/producer': 'workspace:*' } }],
    ['packages/plugins/published', { name: '@happier-dev/plugins-published', happier: { bundled: false } }],
    ['packages/producer', { name: '@fixture/producer' }],
  ]) {
    await mkdir(join(repo, dir, 'src'), { recursive: true });
    await write(`${dir}/package.json`, JSON.stringify(manifest));
  }
  await write('packages/plugins/bundled/src/manifest.ts', 'export const PLUGIN = {};');
  const tree = commitOnly('apps', 'packages');
  assert.deepEqual(bundledPluginCompilerRoots(repo, tree), ['packages/plugins/bundled']);
  const inputs = [
    'apps/ui/sources/unrelated.ts',
    'scripts/unrelated.json',
    'packages/producer/src/shared.ts',
    'packages/plugins/bundled/tsconfig.json',
    'packages/plugins/published/tsconfig.json',
  ];
  assert.deepEqual(inputs.map(path => affectsBundledPluginCompile({ repo, tree, paths: [{ path }] })),
    [false, false, true, true, false]);
});

test('post-commit bundled plugin compilation covers SDK and Protocol changes', async t => {
  const { repo, write, commitOnly, git } = await checkout(t);
  const native = await installWorkspaceAdmissionProcessFixture(t, repo);
  const manifest = 'packages/plugins/machine-fixture/src/manifest.ts';
  const sdk = 'packages/plugin-sdk/src/options.ts';
  const protocol = 'packages/protocol/src/input.ts';
  const install = async (dir, body) => {
    await mkdir(join(repo, dir, 'src'), { recursive: true });
    await write(`${dir}/package.json`, JSON.stringify(body));
    await write(`${dir}/tsconfig.json`, JSON.stringify({ extends: join(...dir.split('/').map(() => '..'), 'tsconfig.json'),
      include: ['src'], compilerOptions: { paths: {
        '@happier-dev/plugin-sdk/machines': [join(repo, sdk)],
        '@happier-dev/protocol/input': [join(repo, protocol)],
      } },
    }));
  };
  await install('apps/cli', { name: '@happier-dev/cli',
    bundledDependencies: ['@happier-dev/plugins-machine-fixture', '@happier-dev/plugins-unrelated-fixture'] });
  await install('packages/plugins/unrelated-fixture', { name: '@happier-dev/plugins-unrelated-fixture' });
  await write('packages/plugins/unrelated-fixture/src/index.ts', 'export const unrelated = 1;');
  await install('packages/plugin-sdk', { name: '@happier-dev/plugin-sdk',
    dependencies: { '@happier-dev/protocol': '0.0.0' },
    exports: { './machines': { 'happier-source': './src/options.ts' } },
  });
  await install('packages/protocol', { name: '@happier-dev/protocol',
    exports: { './input': { 'happier-source': './src/input.ts' } },
  });
  await install('packages/plugins/machine-fixture', { name: '@happier-dev/plugins-machine-fixture',
    dependencies: { '@happier-dev/plugin-sdk': '0.0.0' },
  });
  const healthyProtocol = 'export interface Input { alternate: boolean; finiteRun: true; }';
  const healthySdk = 'import type { Input } from "@happier-dev/protocol/input"; export type Options = Input;';
  const brokenSdk = healthySdk.replace('Options = Input', 'Options = Pick<Input, "alternate">');
  await write(protocol, healthyProtocol);
  await write(sdk, healthySdk);
  await write(manifest, 'import type { Options } from "@happier-dev/plugin-sdk/machines"; export const finite = (options: Options) => options.finiteRun;');
  const good = commitOnly('apps', 'packages');
  const run = (base, tree) => coherence.commitTypeCoherenceFindings({
    repo, base, tree, env: native.env, bundledPluginSources: true,
  });
  for (const [file, content] of [[sdk, brokenSdk], [protocol, healthyProtocol.replace('finiteRun: true;', '')]]) {
    await write(file, content);
    git('add', '--', file);
    try {
      assert.match((await run(good, git('write-tree').trim())).join('\n'), /manifest\.ts.*TS2339/u);
    } finally {
      await write(file, file === sdk ? healthySdk : healthyProtocol);
      git('add', '--', file);
    }
  }
  const docs = 'packages/protocol/README.md';
  const unitTest = 'packages/plugin-sdk/src/options.test.ts';
  await write(docs, '# Protocol fixture\n');
  await write(unitTest, 'export const testFixture = true;\n');
  git('add', '--', docs, unitTest);
  assert.deepEqual(await run(good, git('write-tree').trim()), []);
  await write(sdk, brokenSdk);
  const broken = commitOnly(sdk);
  await write(sdk, healthySdk);
  git('add', '--', sdk);
  assert.deepEqual(await run(broken, git('write-tree').trim()), []);
});

async function checkout(t) {
  const repo = await mkdtemp(join(tmpdir(), 'happier-commit-coherence-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  git('init', '--quiet');
  git('config', 'user.name', 'Coherence Test');
  git('config', 'user.email', 'coherence@example.invalid');
  const write = (path, content) => writeFile(join(repo, path), content);
  await write(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: 'es2022',
        module: 'esnext',
        moduleResolution: 'bundler',
        types: [],
      },
      include: ['*.ts'],
    }),
  );
  await write('producer.ts', 'export const original = 1;\n');
  await write(
    'consumer.ts',
    "import { original } from './producer';\nexport const value: number = original;\n",
  );
  git('add', '-A');
  git('commit', '--quiet', '-m', 'base');
  const commitOnly = (...paths) => {
    git('add', '--', ...paths);
    git('commit', '--quiet', '-m', `commit ${paths.join(' ')}`);
    return git('rev-parse', 'HEAD').trim();
  };
  return { repo, write, commitOnly, git };
}

async function checkFixtureImporters(t, request) {
  // The compiler runs in the fixture repo, outside the test runner's workspace leases.
  const native = await installWorkspaceAdmissionProcessFixture(t, request.repo);
  const previous = process.env;
  try {
    process.env = native.env;
    return checkCommitTypeCoherence(request);
  } finally {
    process.env = previous;
  }
}

test('an explicit directory root refuses before compiler admission', async t => {
  const { repo, write, commitOnly } = await checkout(t);
  await mkdir(join(repo, 'scripts'));
  await write('scripts/value.ts', 'export const value = 1;\n');
  const tree = commitOnly('scripts/value.ts');
  const checker = fileURLToPath(new URL('./checkCommitTypeCoherence.mjs', import.meta.url));
  const rootPaths = ['scripts'];
  const result = spawnSync(process.execPath, [checker, '--base=HEAD^', `--tree=${tree}`,
    `--diagnostic-roots=${JSON.stringify(rootPaths)}`], { cwd: repo, encoding: 'utf8' });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /HAPPIER_COMMIT_TYPE_COHERENCE_EMPTY_ROOTS/u);
  assert.equal(result.stdout, '');
  assert.throws(() => checkCommitTypeCoherence({ repo, base: 'HEAD^', tree, rootPaths }),
    { code: 'HAPPIER_COMMIT_TYPE_COHERENCE_EMPTY_ROOTS' });
});

test('an explicit TypeScript root excluded by its project cannot report a zero-root pass', async t => {
  const { repo, write, commitOnly } = await checkout(t);
  const file = 'excluded/value.ts';
  await mkdir(join(repo, 'excluded'));
  await write(file, 'export const value = 1;\n');
  const tree = commitOnly(file);
  await assert.rejects(checkFixtureImporters(t, { repo, base: 'HEAD^', tree, rootPaths: [file] }),
    { code: 'HAPPIER_COMMIT_TYPE_COHERENCE_EMPTY_ROOTS' });
});

test('importer discovery handles changed target stems beyond the OS argument limit', async t => {
  const { repo, write, git } = await checkout(t);
  // Observe the real Git process boundary: regex compilation must stay constant-size.
  let grepCount = 0;
  const run = childProcess.execFileSync;
  t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
    if (command === 'git' && args[0] === 'grep') {
      grepCount++;
      const patterns = args.includes('-f')
        ? String(options.input).trimEnd().split('\n')
        : args.filter(arg => arg === '-e');
      assert.equal(patterns.length, 1, 'Git must compile one import pattern regardless of changed-module count');
    }
    return run(command, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  // Exceed Linux's 128 KiB single-argument limit without passing the fixture through argv.
  const targets = Array.from({ length: 1500 }, (_, i) => `module${i}_${'x'.repeat(100)}.ts`);
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: repo, encoding: 'utf8', input: 'export const original = 1;\n',
  }).trim();
  execFileSync('git', ['update-index', '--index-info'], {
    cwd: repo, input: targets.map(path => `100644 ${blob}\t${path}\n`).join(''),
  });
  await write('consumer.ts', `import { original } from './${targets.at(-1).slice(0, -3)}';\nexport const value: number = original;\n`);
  git('add', '--', 'consumer.ts');
  git('commit', '--quiet', '-m', 'many modules');
  const base = git('rev-parse', 'HEAD').trim();
  execFileSync('git', ['update-index', '--index-info'], {
    cwd: repo, input: targets.map(path => `0 ${'0'.repeat(40)}\t${path}\n`).join(''),
  });
  git('commit', '--quiet', '-m', 'remove modules');
  const tree = git('rev-parse', 'HEAD').trim();
  const result = await checkFixtureImporters(t, { repo, base, tree });
  assert.deepEqual(result.unowned, []);
  assert.ok(result.fresh.some(row => row.file === 'consumer.ts' && row.code === 2307),
    'the importer of the last removed target must report its missing module');
  assert.ok(grepCount > 0, 'the bounded-pattern contract must exercise Git importer discovery');
});

// P03-ADMISSION-PRIORITY: the compiler admission identity names the owner programs this
// packet compiles (its changed files and their importers), so the broker reserves the
// measured peak of that program set rather than one class-wide floor.
test('compiler admission names the owner programs the packet compiles, importers included', async t => {
  const { repo, write, git } = await checkout(t);
  await mkdir(join(repo, 'pkg'));
  await write('pkg/tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ['*.ts'] }));
  await write('pkg/inner.ts', 'export const inner = 1;\n');
  await write('pkg/alone.ts', 'export const alone = 1;\n');
  await write('alone.ts', 'export const alone = 1;\n');
  await write('neighbor.ts', "export { alone } from './alone.js';\n");
  await write('outer.ts', "import { inner } from './pkg/inner';\nexport const outer: number = inner;\n");
  git('add', '-A');
  git('commit', '--quiet', '-m', 'owners');
  const requested = target => {
    git('commit', '--quiet', '-m', `change ${target}`, '--', target);
    let projects;
    assert.throws(() => checkCommitTypeCoherence({ repo, base: 'HEAD^', tree: 'HEAD', beforeCompiler: value => {
      projects = value;
      throw new Error('admission requested');
    } }), /admission requested/u);
    return projects;
  };
  await write('pkg/alone.ts', 'export const alone = 2;\n');
  assert.deepEqual(requested('pkg/alone.ts'), ['pkg']);
  await write('pkg/inner.ts', 'export const inner = 2;\n');
  assert.deepEqual(requested('pkg/inner.ts'), ['.', 'pkg'], 'a root importer adds the root program');
});

test('application source packets qualify while Protocol retains full admission', async t => {
  const { repo, write, git } = await checkout(t);
  for (const [dir, declaration] of [['apps/server', false], ['packages/protocol', true]]) {
    await mkdir(join(repo, dir), { recursive: true });
    await write(dir + '/package.json', JSON.stringify({ name: '@happier-dev/' + dir.split('/').at(-1) }));
    await write(dir + '/tsconfig.json', JSON.stringify({ compilerOptions: { declaration } }));
    await write(dir + '/one.ts', 'export const one = 1;\n');
  }
  git('add', '-A');
  git('commit', '-qm', 'declaration and application projects');
  for (const [dir, scoped] of [['apps/server', true], ['packages/protocol', false]]) {
    const path = dir + '/one.ts';
    await write(path, 'export const one = 2;\n');
    git('commit', '-qm', 'one-file change', '--', path);
    let request;
    assert.throws(() => checkCommitTypeCoherence({ repo, base: 'HEAD^', tree: 'HEAD', beforeCompiler: (projects, scope) => {
      request = { projects, scope };
      throw new Error('admission requested');
    } }), /admission requested/u);
    assert.deepEqual(request, { projects: [dir], scope: scoped ? 'scoped' : 'full' });
  }
});

test('a Design packet checks only its affected roots across all four consumer projects', async t => {
  const { repo, write, git, commitOnly } = await checkout(t);
  const design = 'packages/plugins/design';
  const protocol = 'packages/protocol';
  const name = '@happier-dev/plugins-design';
  const source = `${design}/src/publishedDesignContentV1.ts`;
  const consumers = ['apps/cli', 'apps/server', 'apps/ui', 'apps/website'];
  for (const dir of [design, protocol]) {
    await mkdir(join(repo, dir, 'src'), { recursive: true });
    const exports = dir === design ? { './published-content': { 'happier-source': './src/publishedDesignContentV1.ts' } } : undefined;
    await write(`${dir}/package.json`, JSON.stringify({ name: dir === design ? name : '@happier-dev/protocol', exports }));
    await write(`${dir}/tsconfig.json`, JSON.stringify({ compilerOptions: { declaration: true, types: [] }, include: ['src'] }));
  }
  await write(source, 'export const content = 1;');
  await write(`${protocol}/src/facts.ts`, 'export const fact = 1;');
  for (const dir of consumers) {
    await mkdir(join(repo, dir), { recursive: true });
    await write(`${dir}/package.json`, JSON.stringify({ name: `@fixture/${dir.split('/').at(-1)}`, dependencies: { [name]: 'workspace:*' } }));
    await write(`${dir}/tsconfig.json`, JSON.stringify({ compilerOptions: { types: [], paths: {
      [`${name}/published-content`]: [`../../${source}`],
    } }, include: ['*.ts'] }));
    await write(`${dir}/consumer.ts`, `import { content } from '${name}/published-content'; export const value: number = content;`);
    await write(`${dir}/unrelated.ts`, 'export const unrelated = 1;');
  }
  const base = commitOnly('apps', 'packages');
  await write(source, 'export const content = "changed";');
  const tree = commitOnly(source);
  await t.test('reports actual diagnostics from the changed Design export', async compiler => {
    let request;
    const result = await checkFixtureImporters(compiler, { repo, base, tree, beforeCompiler: (projects, scope) => {
      request = { projects, scope };
    } });
    assert.deepEqual(request, { projects: [...consumers, design], scope: 'scoped' });
    assert.equal(result.roots, 5);
    assert.deepEqual(result.fresh.map(({ file, code }) => [file, code]).sort(),
      consumers.map(dir => [`${dir}/consumer.ts`, 2322]));
  });
  await write(`${protocol}/src/facts.ts`, 'export const fact = 2;');
  commitOnly(`${protocol}/src/facts.ts`);
  assert.throws(() => checkCommitTypeCoherence({ repo, base: 'HEAD^', tree: 'HEAD', beforeCompiler: (projects, scope) => {
    assert.deepEqual({ projects, scope }, { projects: [protocol], scope: 'full' });
    throw new Error('admission requested');
  } }), /admission requested/u);
});

test('a scripts-only packet uses tooling coherence unless an application imports it', async t => {
  const { repo, write, git } = await checkout(t);
  for (const dir of ['scripts/testing', 'apps/server']) {
    await mkdir(join(repo, dir), { recursive: true });
    await write(dir + '/tsconfig.json', '{"compilerOptions":{"strict":true}}');
  }
  await write('scripts/testing/tool.ts', 'export const value = 1;\n');
  await write('apps/server/consumer.ts', 'export const consumer = 1;\n');
  git('add', '-A');
  git('commit', '-qm', 'tool and application projects');

  const scopes = [];
  for (const [value, consumer] of [[2, false], [3, true]]) {
    if (consumer) {
      await write('apps/server/consumer.ts', "export { value } from '../../scripts/testing/tool';\n");
      git('commit', '-qm', 'add an application importer', '--', 'apps/server/consumer.ts');
    }
    await write('scripts/testing/tool.ts', 'export const value = ' + value + ';\n');
    git('commit', '-qm', 'update tooling only', '--', 'scripts/testing/tool.ts');
    assert.throws(() => checkCommitTypeCoherence({ repo, base: 'HEAD^', tree: 'HEAD', beforeCompiler: (projects, scope) => {
      scopes.push({ projects, scope });
      throw new Error('admission requested');
    } }), /admission requested/u);
  }
  assert.deepEqual(scopes, [
    { projects: ['scripts/testing'], scope: 'tooling' },
    { projects: ['apps/server', 'scripts/testing'], scope: 'full' },
  ]);
});

test('named CLI diagnostics reach the compiler under the project grant without a full coherence lease',
  { skip: process.platform !== 'linux' }, async t => {
    const { repo, write, commitOnly } = await checkout(t);
    const file = 'apps/cli/value.ts';
    await mkdir(join(repo, 'apps/cli'), { recursive: true });
    await write('apps/cli/tsconfig.json', await readFile(join(repo, 'tsconfig.json')));
    await write('apps/cli/package.json', JSON.stringify({ name: '@happier-dev/cli' }));
    await write(file, 'export const value: number = 1;\n');
    const base = commitOnly('apps/cli');
    await write(file, 'export const value: number = "broken";\n');
    const tree = commitOnly(file);
    const native = await installWorkspaceAdmissionProcessFixture(t, repo);
    const entry = fileURLToPath(new URL('./checkCommitTypeCoherence.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [entry, '--base=' + base, '--tree=' + tree,
      '--diagnostic-roots=' + JSON.stringify([file])], { cwd: repo, env: native.env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.deepEqual(JSON.parse(result.stdout).fresh.map(row => [row.file, row.code]), [[file, 2322]]);
  });

test('scoped coherence is admitted below the full floor using only the measured peak of its project set', { skip: process.platform !== 'linux' }, async t => {
  const gib = 1024 * 1024;
  const root = await mkdtemp(join(tmpdir(), 'happier-scoped-coherence-'));
  let compilerPeakKiB = 0;
  const broker = createAdmissionBroker({ root, oldLockPath: join(root, 'old-admission.lock'),
    sampleResources: async ({ slots }) => ({
      ...await readAdmissionMemorySample({ slots, readProcesses: () => new Map(),
        readMemory: () => ({ availableMemoryKiB: 34 * gib, totalMemoryKiB: 128 * gib }) }),
      slotRssKiB: new Map(slots.map(({ pid }) => [pid, compilerPeakKiB])),
    }),
    readCpuCapacity: () => 128, readSlotWorkingSetKiB: () => null,
    admitDisk: () => ({ admitted: true }), checkDisk: () => ({ admitted: true }),
  });
  await broker.start();
  t.after(async () => { await broker.close(); await rm(root, { recursive: true, force: true }); });
  const entry = 'node scripts/workspaces/checkCommitTypeCoherence.mjs';
  const base = { root, className: 'gate-type-coherence', floorKiB: 36 * gib, entry, component: '.',
    machine: 'fixture', repoDir: root, cacheBaseDir: root, env: {}, noWait: true, readJobPeakKiB: () => null };
  await writeFile(join(root, 'identity-kernel-peaks.json'), JSON.stringify({
    [JSON.stringify(['gate-type-coherence', '.', entry, ['apps/server']])]: [12 * gib, 10 * gib],
    [JSON.stringify(['memory.peak', 'gate-type-coherence', '@scoped', ['apps/server']])]: [17 * gib, 14 * gib],
    [JSON.stringify(['memory.peak', 'gate-type-coherence', '@scoped', ['apps/cli']])]: [29 * gib],
    [JSON.stringify(['gate-type-coherence', '.', entry, ['packages/protocol']])]: [5 * gib],
  }));
  assert.equal(await runAdmittedTask({ ...base, projects: ['@scoped', 'apps/server'] }, async () => {
    compilerPeakKiB = 12 * gib;
    await delay(1450);
    return broker.status().reservedMemoryKiB;
  }), 17 * gib);
  await assert.rejects(runAdmittedTask({ ...base, projects: ['packages/protocol'] },
    () => assert.fail('a declaration input must stay on the full floor')), { code: 'HSTACK_MEMORY_BUSY' });
  await assert.rejects(runAdmittedTask({ ...base, projects: ['@scoped', 'apps/other'] },
    () => assert.fail('an unmeasured project set must retain the full floor')), { code: 'HSTACK_MEMORY_BUSY' });
  const row = JSON.parse((await readFile(join(root, 'completed-slot-memory.jsonl'), 'utf8')).trim());
  assert.equal(row.peakRssKiB, 12 * gib);
  assert.deepEqual(row.projects, ['apps/server']);
  assert.equal(row.coherenceScope, 'scoped');
});

test('pooled coherence compares concurrent isolated worktrees with the same verdicts as serial runs',
  { skip: process.platform !== 'linux' }, async t => {
    const { repo, write, commitOnly, git } = await checkout(t);
    const { requestAdmissionSample } = await import('../../apps/stack/scripts/utils/proc/admission_client.mjs');
    const base = git('rev-parse', 'HEAD').trim();
    await write('producer.ts', 'export const original = "broken";\n');
    const broken = commitOnly('producer.ts');
    await write('producer.ts', 'export const original = 2;\n');
    const valid = commitOnly('producer.ts');
    const native = await installNativeAdmissionControllerFixture(t, repo);
    const root = native.admissionRoot;
    const machine = (await readFile('/etc/machine-id', 'utf8')).trim();
    const floor = resolveHeavyweightMemoryFloorKiB(COMMIT_TYPE_COHERENCE_ADMISSION_CLASS);
    const broker = createAdmissionBroker({ root, oldLockPath: join(root, 'old.lock'),
      sampleResources: async () => ({ availableMemoryKiB: floor * 2, totalMemoryKiB: floor * 2 }),
      readCpuCapacity: () => 128, admitDisk: () => ({ admitted: true }), checkDisk: () => ({ admitted: true }) });
    await broker.start();
    t.after(() => broker.close());
    const pool = join(repo, 'pool');
    await mkdir(pool);
    const entry = new URL('./checkCommitTypeCoherence.mjs', import.meta.url).href;
    const compile = (worktree, tree, env) => new Promise((resolve, reject) => {
      const script = `import { checkCommitTypeCoherence } from ${JSON.stringify(entry)};
        const { fresh, unowned } = checkCommitTypeCoherence(${JSON.stringify({ repo: worktree, base, tree })});
        console.log(JSON.stringify({ fresh: fresh.map(({file,line,code}) => ({file,line,code})), unowned }));`;
      const child = spawn(process.execPath, [...process.execArgv, '--input-type=module', '-e', script],
        { cwd: worktree, env, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.once('error', reject);
      child.once('close', status => {
        if (status !== 0) { reject(new Error(`fixture coherence exited ${status}: ${stderr}`)); return; }
        try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
      });
    });
    const options = { root, className: COMMIT_TYPE_COHERENCE_ADMISSION_CLASS, floorKiB: floor, machine,
      repoDir: repo, cacheBaseDir: root, env: { ...native.env, HAPPIER_DEV_TARGET_EXECUTION: '' } };
    const serial = await runAdmittedTask(options, async env =>
      [await compile(repo, broken, env), await compile(repo, valid, env)]);
    assert.equal(serial[0].fresh[0].code, 2322);
    assert.deepEqual(serial[1].fresh, []);
    const ready = Promise.withResolvers();
    const worktrees = new Set();
    const run = tree => runAdmittedTask({ ...options,
      env: { ...options.env, HAPPIER_COMMIT_COHERENCE_SLOT: 'any' } }, async env => {
      const worktree = join(pool, tree);
      execFileSync('git', ['clone', '--quiet', '--shared', repo, worktree]);
      worktrees.add(worktree);
      if (worktrees.size === 2) ready.resolve();
      await ready.promise;
      assert.equal((await requestAdmissionSample(root)).activeCount, 2);
      assert.equal(Number(env.HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB), floor);
      return await compile(worktree, tree, env);
    });
    assert.deepEqual(await Promise.all([run(broken), run(valid)]), serial);
    assert.equal(worktrees.size, 2);
  });

test('full coherence transfers both unpublished trees and rejects a verdict for another candidate', async t => {
  const { repo, write, git } = await checkout(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-worker-coherence-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const base = git('rev-parse', 'HEAD^{tree}').trim();
  await write('producer.ts', 'export const original = 2;\n');
  git('add', '--', 'producer.ts');
  const tree = git('write-tree').trim();
  const calls = [];
  const diagnostic = { file: 'producer.ts', line: 1, column: 1, code: 2322, text: 'fixture diagnostic' };
  const transport = {
    ssh: worker => ({ alias: worker }),
    listRefs: () => '',
    push: (ssh, commit, ref) => {
      assert.match(ref, /coherence/u);
      assert.equal(git('rev-parse', commit + '^{tree}').trim(), tree);
      assert.equal(git('rev-parse', commit + '^^{tree}').trim(), base);
      return { status: 0 };
    },
    dispatch: (worker, args) => {
      calls.push(worker);
      assert.ok(args.includes('--base=' + base));
      assert.ok(args.includes('--tree=' + tree));
      assert.ok(args.includes('--compiler-admission-class=gate-type-coherence'));
      const result = { base, tree: worker === 'nl3' ? base : tree, changed: 1, roots: 1,
        fresh: [diagnostic], resolved: [], unowned: [], ms: 1 };
      return { status: 0, stdout: 'HAPPIER_COMMIT_COHERENCE ' + JSON.stringify(result) + '\n' };
    },
  };
  const { workerCommitTypeCoherence } = await import('./commitPackageTypecheck.mjs');
  const compare = workerCommitTypeCoherence({ repo, state, workers: ['nl3', 'nl1'], transport, log: () => {} });
  const result = await compare({ base, tree, rootPaths: ['producer.ts'] });
  assert.deepEqual(calls, ['nl3', 'nl1']);
  assert.deepEqual(result.fresh, [diagnostic]);
  assert.equal(git('rev-parse', 'HEAD^{tree}').trim(), base);

  calls.length = 0;
  const measure = workerCommitTypeCoherence({ repo, state, transport, log: () => {}, measureFullCoherenceMemory: true });
  await assert.rejects(() => measure({ base, tree, projects: ['apps/cli'] }), /Full coherence unavailable on nl3/u);
  assert.deepEqual(calls, ['nl3'], 'a measurement with no exact verdict does not try a second worker');

  const attempts = [];
  let recoverOnRetry = true;
  let refusal = { code: 'HSTACK_SCOPE_OOM' };
  const recover = workerCommitTypeCoherence({ repo, state, workers: ['nl1'], log: () => {},
    transport: { ...transport, dispatch(worker, args) {
      attempts.push(args.includes('--measure-full-coherence-memory'));
      if (recoverOnRetry && attempts.length === 2) return transport.dispatch(worker, args);
      return { status: 143, refusal };
    } } });
  const request = { base, tree, scope: 'full', projects: ['apps/cli', 'apps/server'] };
  assert.deepEqual((await recover(request)).fresh, [diagnostic]);
  assert.deepEqual(attempts, [false, true]);
  attempts.length = 0;
  recoverOnRetry = false;
  await assert.rejects(() => recover(request), /unavailable on nl1/u);
  assert.deepEqual(attempts, [false, true], 'a second OOM exhausts recovery');
  attempts.length = 0;
  refusal = undefined;
  await assert.rejects(() => recover(request), /unavailable on nl1/u);
  assert.deepEqual(attempts, [false], 'SIGTERM alone is not a proven OOM');
});

test('a gate coherence comparison releases its worker when compiler inputs reach HEAD', { timeout: 10_000 }, async t => {
  const { repo, write, git, commitOnly } = await checkout(t);
  const state = await mkdtemp(join(tmpdir(), 'happier-worker-coherence-stale-'));
  t.after(() => rm(state, { recursive: true, force: true }));
  const base = git('rev-parse', 'HEAD').trim();
  await write('producer.ts', 'export const original = 2;\n');
  git('add', '--', 'producer.ts');
  const tree = git('write-tree').trim();
  const { promise: started, resolve: start } = Promise.withResolvers();
  let stopped = 0;
  const transport = {
    ssh: worker => ({ alias: worker }),
    listRefs: () => '',
    push: () => ({ status: 0 }),
    dispatch: async (_worker, _args, _ssh, _tooling, signal) => {
      start();
      if (!signal) return { status: 0, stdout: 'HAPPIER_COMMIT_COHERENCE ' + JSON.stringify({
        base: git('rev-parse', `${base}^{tree}`).trim(), tree, changed: 1, roots: 1,
        fresh: [], resolved: [], unowned: [], ms: 1,
      }) + '\n' };
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      stopped++;
      return { status: 75 };
    },
  };
  const { workerCommitTypeCoherence } = await import('./commitPackageTypecheck.mjs');
  const compare = workerCommitTypeCoherence({ repo, state, workers: ['nl3'], transport, log: () => {} });
  const result = compare({ base, tree, rootPaths: ['producer.ts'], followHead: true });
  const verified = assert.rejects(result, /superseded by compiler inputs/u);
  await started;
  await mkdir(join(repo, 'packages/example'), { recursive: true });
  await write('packages/example/tsconfig.json', '{}\n');
  commitOnly('packages/example/tsconfig.json');
  await verified;
  assert.equal(stopped, 1);
});

test("the publication gate's own comparison stops when HEAD moves", { skip: process.platform !== 'linux', timeout: 60_000 }, async t => {
  const { repo, write, git, commitOnly } = await checkout(t);
  const fixture = await mkdtemp(join(tmpdir(), 'happier-gate-follow-head-'));
  const started = join(fixture, 'started');
  const release = join(fixture, 'release');
  const launcher = join(repo, 'apps/stack/bin/hstack-exec');
  await mkdir(join(repo, 'apps/stack/bin'), { recursive: true });
  await writeFile(launcher, `#!/bin/sh
case "$1" in
  --execution-workers-with-memory-floor=*) printf '%s\\000' nl3 fixture-worker /dev/null /tmp /usr/bin 0 ;;
  --select-git-worker) printf 'nl3\\n' ;;
  *) exit 64 ;;
esac
`, { mode: 0o755 });
  // Hold the real SSH process boundary open, as a queued worker does.
  await writeFile(join(fixture, 'ssh'), `#!/bin/sh
: > '${started}'
while [ ! -e '${release}' ]; do sleep 0.1; done
exit 1
`, { mode: 0o755 });
  const base = git('rev-parse', 'HEAD').trim();
  await write('producer.ts', 'export const original = 2;\n');
  git('add', '--', 'producer.ts');
  const tree = git('write-tree').trim();
  const env = { ...process.env, PATH: fixture + delimiter + process.env.PATH,
    HAPPIER_COMMIT_TYPECHECK_DIR: join(fixture, 'state') };
  delete env.HAPPIER_DEV_TARGET_EXECUTION;
  delete env.HSTACK_EXEC_PRE_DISPATCH_EXCLUDED_TARGETS;
  const outcome = coherence.commitTypeCoherenceFindings({ repo, base, tree, env })
    .then(() => 'verdict', error => error.exitCode ?? error);
  t.after(async () => {
    await writeFile(release, '');
    await outcome;
    await rm(fixture, { recursive: true, force: true });
  });
  while (!existsSync(started)) {
    assert.equal(await Promise.race([outcome, delay(50, 'waiting')]), 'waiting', 'the comparison reaches its worker');
  }
  await mkdir(join(repo, 'packages/example'), { recursive: true });
  await write('packages/example/tsconfig.json', '{}\n');
  commitOnly('packages/example/tsconfig.json');
  // The worker is still held, so only following HEAD can end the comparison here.
  assert.equal(await Promise.race([outcome, delay(20_000, 'still running')]), 75);
});

test('coherence verdicts skip the dependency snapshot while preserving importer diagnostics', { skip: process.platform !== 'linux' }, async t => {
  const { repo, git, write, commitOnly } = await checkout(t);
  const base = git('rev-parse', 'HEAD').trim();
  await write('producer.ts', 'export const original = "broken";\n');
  const tree = commitOnly('producer.ts');
  const native = await installWorkspaceAdmissionProcessFixture(t, repo);
  const entry = new URL('./checkCommitTypeCoherence.mjs', import.meta.url);
  const preload = join(repo, 'observe-snapshots.mjs');
  const trace = join(repo, 'snapshot-count');
  // The native API installs its bound method on first access. Count calls
  // through that real method while leaving Git and all compiler results intact.
  await writeFile(preload, `
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const { API } = createRequire(${JSON.stringify(entry.href)})('@typescript/native/sync');
const { get } = Object.getOwnPropertyDescriptor(API.prototype, 'createSnapshot');
let count = 0;
Object.defineProperty(API.prototype, 'createSnapshot', { get() {
  const create = get.call(this);
  const observed = params => { count++; return create(params); };
  Object.defineProperty(this, 'createSnapshot', { value: observed });
  return observed;
} });
process.on('exit', () => writeFileSync(${JSON.stringify(trace)}, String(count)));
`);
  const run = async (...args) => {
    const result = spawnSync(process.execPath, ['--import', preload, ...args],
      { cwd: repo, env: native.env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    return { output: result.stdout.trim(), snapshots: Number(await readFile(trace, 'utf8')) };
  };
  const full = await run('--input-type=module', '-e', `
    import { checkCommitTypeCoherence } from ${JSON.stringify(entry.href)};
    const { fresh, groups } = checkCommitTypeCoherence(${JSON.stringify({ repo, base, tree })});
    console.log(JSON.stringify({ fresh, paths: groups.flatMap(group => group.paths) }));
  `);
  const { fresh, paths } = JSON.parse(full.output);
  assert.ok(paths.includes('consumer.ts'));
  assert.deepEqual(fresh.map(row => [row.file, row.code]), [['consumer.ts', 2322]]);
  const args = [fileURLToPath(entry), '--compiler-admitted', `--base=${base}`, `--tree=${tree}`];
  const worker = await run(...args, '--worker-coherence-result');
  const cli = await run(...args, '--diagnostics');
  const { COMMIT_COHERENCE_RESULT } = await import('./commitPackageTypecheck.mjs');
  assert.ok(worker.output.startsWith(COMMIT_COHERENCE_RESULT));
  assert.deepEqual(JSON.parse(worker.output.slice(COMMIT_COHERENCE_RESULT.length)).fresh, fresh);
  assert.deepEqual(JSON.parse(cli.output).fresh, fresh);
  t.diagnostic(`native snapshots: with dependencies=${full.snapshots}, worker=${worker.snapshots}, diagnostics=${cli.snapshots}`);
  assert.deepEqual([worker.snapshots, cli.snapshots], [full.snapshots - 1, full.snapshots - 1]);
});

test('verdict dependencies omit unrelated modules while retaining configured global and module augmentations', async t => {
  const { repo, write, commitOnly } = await checkout(t);
  await write('ambient.d.ts', 'interface Error { ambientValue: number }\n');
  await write('globals.ts', 'export {}; declare global { interface Error { moduleValue: number } }\n');
  await write('augmentation.ts', "import './producer'; declare module './producer' { interface Shape { augmented: number } }\n");
  await write('producer.ts', 'export interface Shape {}\nexport const original = 1;\n');
  await mkdir(join(repo, 'types'));
  await write('types/indirect.d.ts', 'interface Error { importedValue: number }\n');
  await write('unrelated.ts', "import './types/indirect'; export { value } from './unrelatedDependency';\n");
  await write('unrelatedDependency.ts', 'export const value = 1;\n');
  const base = commitOnly('ambient.d.ts', 'globals.ts', 'augmentation.ts', 'producer.ts', 'unrelated.ts', 'unrelatedDependency.ts', 'types');
  await write('producer.ts', 'export interface Shape {}\ndeclare const shape: Shape; declare const error: Error;\nexport const original = shape.augmented + error.ambientValue + error.moduleValue + error.importedValue;\n');
  const tree = commitOnly('producer.ts');
  const result = checkCommitTypeCoherence({ repo, base, tree });
  assert.deepEqual(result.fresh, []);
  assert.deepEqual(result.unowned, []);
  const paths = new Set(result.groups.flatMap(group => group.paths));
  for (const path of ['producer.ts', 'consumer.ts', 'ambient.d.ts', 'globals.ts', 'augmentation.ts', 'types/indirect.d.ts']) {
    assert.ok(paths.has(path), `configured context or checked root missing: ${path}`);
  }
  for (const path of ['unrelated.ts', 'unrelatedDependency.ts']) {
    assert.ok(!paths.has(path), `unrelated module entered the slice program: ${path}`);
  }
});

test('testing scripts have a strict compiler owner that reports new validator errors', async t => {
  const { repo, write, commitOnly } = await checkout(t);
  await mkdir(join(repo, 'scripts/testing'), { recursive: true });
  await rm(join(repo, 'tsconfig.json'));
  const config = await readFile(new URL('../testing/tsconfig.json', import.meta.url), 'utf8').catch(() => null);
  if (config) await write('scripts/testing/tsconfig.json', config);
  await write('scripts/testing/validateUiActionParity.ts', 'export const value: number = 1;\n');
  const base = commitOnly('scripts', 'tsconfig.json');
  await write('scripts/testing/validateUiActionParity.ts', 'export const value: number = "wrong";\n');
  const tree = commitOnly('scripts');
  const result = checkCommitTypeCoherence({ repo, base, tree });
  assert.deepEqual(result.unowned, []);
  assert.deepEqual(result.fresh.map(({ file, code }) => ({ file, code })), [
    { file: 'scripts/testing/validateUiActionParity.ts', code: 2322 },
  ]);
});

test('UI coherence prepares typed routes from each Git tree despite empty live Expo declarations', async t => {
  const { repo, write, commitOnly } = await checkout(t);
  const ui = join(repo, 'apps/ui');
  await mkdir(ui, { recursive: true });
  await installUiTypecheckFixtureDependencies(t, ui);
  const put = async (path, content) => {
    await mkdir(join(ui, path, '..'), { recursive: true });
    await write(`apps/ui/${path}`, content);
  };
  await put('.gitignore', 'node_modules/\n.expo/\n');
  await put('package.json', JSON.stringify({ name: 'coherence-ui-fixture' }));
  await put('app.json', JSON.stringify({ expo: { name: 'Coherence routes', slug: 'coherence-routes',
    experiments: { typedRoutes: true }, extra: { router: { root: './src/routes' } } } }));
  await put('metro.config.js', 'module.exports = { resolver: { blockList: [] } };\n');
  await put('tsconfig.json', JSON.stringify({ compilerOptions: {
    strict: true, noEmit: true, skipLibCheck: true, types: [],
    module: 'esnext', moduleResolution: 'bundler', target: 'es2022',
  }, include: ['src/**/*.ts', '.expo/types/**/*.ts'] }));
  await put('src/routes/index.ts', 'export default function Route() { return null; }\n');
  await put('src/consumer.ts', "import type { Href } from 'expo-router';\nexport const link: Href = '/';\n");
  const require = createRequire(new URL('../../apps/ui/package.json', import.meta.url));
  const { inMemoryContext } = require('expo-router/internal/testing');
  const { getTypedRoutesDeclarationFile } = require('@expo/router-server/build/typed-routes/generate');
  const emptyRoutes = getTypedRoutesDeclarationFile(inMemoryContext({}));
  await put('.expo/types/router.d.ts', emptyRoutes);
  const base = commitOnly('apps/ui');
  await put('src/routes/plugins/index.ts', 'export default function Route() { return null; }\n');
  await put('src/consumer.ts', "import type { Href } from 'expo-router';\nexport const link: Href = '/plugins';\n");
  const tree = commitOnly('apps/ui');
  await rm(join(ui, 'src/routes/plugins'), { recursive: true });
  await put('src/routes/worktree-only.ts', 'export default function Route() { return null; }\n');
  const result = checkCommitTypeCoherence({ repo, base, tree });
  assert.deepEqual(result.fresh, [], 'the committed route is valid even when absent from disk');
  assert.equal(await readFile(join(ui, '.expo/types/router.d.ts'), 'utf8'), emptyRoutes, 'live Expo output stays untouched');
  await put('src/consumer.ts', "import type { Href } from 'expo-router';\nexport const link: Href = '/worktree-only';\n");
  const invalid = commitOnly('apps/ui/src/consumer.ts');
  const rejected = checkCommitTypeCoherence({ repo, base: tree, tree: invalid });
  assert.deepEqual(rejected.fresh.map(({ file, code }) => ({ file, code })), [
    { file: 'apps/ui/src/consumer.ts', code: 2322 },
  ], 'uncommitted routes cannot authorize a committed navigation target');
});

test('a consumer committed without its uncommitted producer is incoherent at the commit', async (t) => {
  const { repo, write, commitOnly } = await checkout(t);
  await write(
    'producer.ts',
    'export const original = 1;\nexport const added = 2;\n',
  );
  await write(
    'consumer.ts',
    "import { added } from './producer';\nexport const value: number = added;\n",
  );
  const commit = commitOnly('consumer.ts');

  const result = checkCommitTypeCoherence({
    repo,
    base: `${commit}^`,
    tree: commit,
  });

  assert.deepEqual(
    result.fresh.map((row) => [row.file, row.code]),
    [['consumer.ts', 2305]],
  );
});

test('a committed producer change breaks an importer whose adaptation stayed uncommitted', async (t) => {
  const { repo, write, commitOnly } = await checkout(t);
  await write('producer.ts', 'export const renamed = 1;\n');
  await write(
    'consumer.ts',
    "import { renamed } from './producer';\nexport const value: number = renamed;\n",
  );
  const commit = commitOnly('producer.ts');

  const result = checkCommitTypeCoherence({
    repo,
    base: `${commit}^`,
    tree: commit,
  });

  assert.deepEqual(
    result.fresh.map((row) => [row.file, row.code]),
    [['consumer.ts', 2305]],
  );
});

test('a slice that carries its producer is coherent although the worktree differs', async (t) => {
  const { repo, write, commitOnly } = await checkout(t);
  await write(
    'producer.ts',
    'export const original = 1;\nexport const added = 2;\n',
  );
  await write(
    'consumer.ts',
    "import { added } from './producer';\nexport const value: number = added;\n",
  );
  const commit = commitOnly('producer.ts', 'consumer.ts');
  await write('producer.ts', 'export const unrelatedLaterWork = 3;\n');

  assert.deepEqual(
    checkCommitTypeCoherence({ repo, base: `${commit}^`, tree: commit }).fresh,
    [],
  );
});

test('importer discovery ignores fixture text and comments while retaining real imports', async (t) => {
  const { repo, write, commitOnly } = await checkout(t);
  await write('fixture.ts', "export const source = `import { original } from './producer';`;\n// import { original } from './producer';\n/* require('./producer') */\n");
  await write('dynamic.ts', "export const load = () => import('./producer');\n");
  await write('reexport.ts', "export { original } from './producer';\n");
  await write('type.ts', "export type Module = typeof import('./producer');\n");
  await write('equals.ts', "import producer = require('./producer');\nexport const value = producer.original;\n");
  await write('require.ts', "declare function require(id: string): unknown;\nexport const value = require('./producer');\n");
  await write('mock.ts', "declare const vi: { mock(id: string): void };\nvi.mock('./producer');\n");
  const base = commitOnly('fixture.ts', 'dynamic.ts', 'reexport.ts', 'require.ts', 'mock.ts', 'type.ts', 'equals.ts');
  await write('producer.ts', 'export const original = 2;\n');
  const tree = commitOnly('producer.ts');
  const result = await checkFixtureImporters(t, { repo, base, tree });
  assert.deepEqual(result.fresh, []);
  assert.equal(result.roots, 8, 'producer plus seven real importers; fixture text has no importer root');
});

test('diagnostics already present at the base are not attributed to the slice', async (t) => {
  const { repo, write, commitOnly } = await checkout(t);
  await write(
    'consumer.ts',
    "import { original } from './producer';\nexport const value: string = original;\n",
  );
  const broken = commitOnly('consumer.ts');
  await write(
    'consumer.ts',
    "import { original } from './producer';\nexport const value: string = original;\nexport const more = 1;\n",
  );
  const commit = commitOnly('consumer.ts');

  assert.equal(
    checkCommitTypeCoherence({ repo, base: broken, tree: commit }).fresh.length,
    0,
  );
  assert.deepEqual(
    checkCommitTypeCoherence({
      repo,
      base: `${broken}^`,
      tree: broken,
    }).fresh.map((row) => row.code),
    [2322],
  );
});

test('inserted lines move inherited diagnostics without hiding a new changed-line error', async (t) => {
  const { repo, write, commitOnly } = await checkout(t);
  const inherited = "export const inherited: string = 1;\n";
  await write('consumer.ts', inherited);
  const base = commitOnly('consumer.ts');
  await write('consumer.ts', '// inserted\n// inserted again\n' + inherited + "export const fresh: boolean = 1;\n");
  const tree = commitOnly('consumer.ts');
  assert.deepEqual(checkCommitTypeCoherence({ repo, base, tree }).fresh.map(({ file, line, code }) => [file, line, code]),
    [['consumer.ts', 4, 2322]]);
});

test('changed-line matching consumes inherited messages once and preserves new messages at the same position', async (t) => {
  const { repo, write, commitOnly } = await checkout(t);
  await write('consumer.ts', 'export const inherited: string = 1;\n');
  const base = commitOnly('consumer.ts');
  await write('consumer.ts', 'export const inherited: boolean = 1;\n');
  const changed = commitOnly('consumer.ts');
  assert.deepEqual(checkCommitTypeCoherence({ repo, base, tree: changed }).fresh.map(({ code }) => code), [2322]);
  // One replaced hunk retains an identical diagnostic; its duplicate is still new.
  await write('consumer.ts', 'export const renamed: string = 1; export const duplicate: string = 1;\n');
  const duplicated = commitOnly('consumer.ts');
  assert.equal(checkCommitTypeCoherence({ repo, base, tree: duplicated }).fresh.length, 1);
});

test('the checker CLI identifies and refuses source files without a compiler owner', async (t) => {
  const { repo, write, commitOnly } = await checkout(t);
  await rm(join(repo, 'tsconfig.json'));
  const base = commitOnly('tsconfig.json');
  await write('consumer.ts', 'export const changed = 1;\n');
  const tree = commitOnly('consumer.ts');
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./checkCommitTypeCoherence.mjs', import.meta.url)),
    `--base=${base}`, `--tree=${tree}`], { cwd: repo, encoding: 'utf8' });
  assert.match(result.stdout, /unowned[^\n]*consumer\.ts/u);
  assert.equal(result.status, 1, result.stderr);
});

test('an exact same-directory rename retains its diagnostic baseline without hiding new importer failures', async (t) => {
  const { repo, write, commitOnly } = await checkout(t);
  await write('producer.ts', 'export const original: string = 1;\n');
  const base = commitOnly('producer.ts');
  execFileSync('git', ['mv', 'producer.ts', 'producer.composed.ts'], { cwd: repo });
  const renamed = commitOnly('producer.composed.ts');
  const result = checkCommitTypeCoherence({ repo, base, tree: renamed });
  assert.deepEqual(result.fresh.map(({ file, code }) => [file, code]), [['consumer.ts', 2307]]);
});

test('excluded unmodified importers do not inject globals into the owner, while included importers are checked', async (t) => {
  const { repo, write, commitOnly } = await checkout(t);
  await write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ['*.ts'], exclude: ['*.composed.ts'] }));
  await write('excluded.composed.ts', "import { original } from './producer';\ndeclare global { interface Error { rendererOnly: true } }\n");
  const base = commitOnly('tsconfig.json', 'excluded.composed.ts');
  await write('producer.ts', "export const original = 'changed';\nexport const error: Error = { name: 'Error', message: 'fixture' };\n");
  const tree = commitOnly('producer.ts');
  assert.deepEqual(checkCommitTypeCoherence({ repo, base, tree }).fresh.map(({ file, code }) => [file, code]), [['consumer.ts', 2322]]);
  await write('excluded.composed.ts', "import { original } from './producer';\ndeclare global { interface Error { rendererOnly: true } }\nexport const invalid: number = 'invalid';\n");
  const changedExcluded = commitOnly('excluded.composed.ts');
  assert.deepEqual(checkCommitTypeCoherence({ repo, base: tree, tree: changedExcluded }).fresh, []);
});

test('an aggregate with a renamed excluded renderer importer uses the package compiler context', async (t) => {
  const { repo, write, commitOnly } = await checkout(t);
  await write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ['*.ts'], exclude: ['*.composed.ts'] }));
  await write('renderer.test.ts', "import { original } from './producer';\ndeclare global { interface Error { rendererOnly: true } }\n");
  const base = commitOnly('tsconfig.json', 'renderer.test.ts');
  execFileSync('git', ['mv', 'renderer.test.ts', 'renderer.composed.ts'], { cwd: repo });
  commitOnly('renderer.composed.ts');
  await write('producer.ts', "export const original = 1;\nexport const error: Error = { name: 'Error', message: 'fixture' };\n");
  const tree = commitOnly('producer.ts');

  const args = ['--showConfig', '-p', join(repo, 'tsconfig.json')];
  // --showConfig only reads configuration; this boundary fixture needs no compiler admission.
  const compiler = resolveTypeScriptCliInvocation({ args, workspaceDir: repo, env: { CI: 'true' } });
  const configured = JSON.parse(execFileSync(compiler.command, [...compiler.argsPrefix, ...args], { cwd: repo, encoding: 'utf8' }));
  assert.deepEqual(configured.files.sort(), ['./consumer.ts', './producer.ts']);
  // Later worktree configuration must not change the committed package's membership.
  await write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, include: ['*.ts'] }));
  assert.deepEqual(checkCommitTypeCoherence({ repo, base, tree }).fresh, []);
});

test('a new diagnostic location is not hidden by an identical message elsewhere in the base', async (t) => {
  const { repo, write, commitOnly } = await checkout(t);
  await write(
    'consumer.ts',
    "import { original } from './producer';\nexport const value: string = original;\n",
  );
  const base = commitOnly('consumer.ts');
  await write(
    'consumer.ts',
    "import { original } from './producer';\nexport const value: string = original;\nexport const another: string = original;\n",
  );
  const tree = commitOnly('consumer.ts');

  assert.deepEqual(
    checkCommitTypeCoherence({ repo, base, tree }).fresh.map(
      ({ file, line, code }) => ({ file, line, code }),
    ),
    [{ file: 'consumer.ts', line: 3, code: 2322 }],
  );
});

test('a pre-existing error in an unchanged file stays attributed to the base when its printed types change', async (t) => {
  const { repo, write, commitOnly } = await checkout(t);
  await write('producer.ts', "export const original = { a: '' };\n");
  const broken = commitOnly('producer.ts');
  // The slice reshapes the producer; the untouched consumer's existing TS2322 now prints `{ b: string; }`.
  await write('producer.ts', "export const original = { b: '' };\n");
  const commit = commitOnly('producer.ts');

  assert.equal(
    checkCommitTypeCoherence({ repo, base: broken, tree: commit }).fresh.length,
    0,
  );
});

test('direct CLI and imported coherence checks queue together before starting compiler APIs',
  { skip: process.platform !== 'linux', timeout: 30000 }, async t => {
    const { repo, write, git } = await checkout(t);
    const base = git('rev-parse', 'HEAD').trim();
    await write('producer.ts', 'export const original = 2;\n');
    git('add', '--', 'producer.ts');
    const tree = git('write-tree').trim();
    const native = await installNativeAdmissionControllerFixture(t, repo);
    const floor = resolveHeavyweightMemoryFloorKiB(COMMIT_TYPE_COHERENCE_ADMISSION_CLASS);
    const holder = await holdNativeAdmissionFixtureMemory(t, native,
      { totalKiB: floor * 3, availableKiB: floor - 1 });
    const entry = new URL('./checkCommitTypeCoherence.mjs', import.meta.url);
    const trace = join(repo, 'queued-work.jsonl');
    const preload = join(repo, 'observe-queued-work.mjs');
    // Observe real module and Git process boundaries before the broker admits the CLI.
    await writeFile(preload, `
import { createRequire, registerHooks, syncBuiltinESMExports } from 'node:module';
import { appendFileSync } from 'node:fs';
const record = kind => appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ pid: process.pid, kind }) + '\\n');
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'typescript' || specifier === '@typescript/native/sync') record('compiler');
  return next(specifier, context);
} });
const cp = createRequire(import.meta.url)('node:child_process');
const net = createRequire(import.meta.url)('node:net');
const write = net.Socket.prototype.write;
net.Socket.prototype.write = function(data, ...args) {
  if (typeof data === 'string' && data.startsWith('{')) {
    try { if (JSON.parse(data).kind === 'acquire') record('admission'); } catch {}
  }
  return write.call(this, data, ...args);
};
const exec = cp.execFileSync;
cp.execFileSync = (command, args, options) => {
  if (command === 'git' && args[0] === 'cat-file') record('blob');
  return exec(command, args, options);
};
syncBuiltinESMExports();
`);
    const commands = [
      [fileURLToPath(entry), `--base=${base}`, `--tree=${tree}`],
      ['--input-type=module', '-e', `import { checkCommitTypeCoherence } from ${JSON.stringify(entry.href)};
        const result = checkCommitTypeCoherence({ repo: process.cwd(), base: ${JSON.stringify(base)}, tree: ${JSON.stringify(tree)} });
        if (result.fresh.length || result.unowned.length) process.exitCode = 1;`],
    ];
    const jobs = commands.map(args => {
      const child = spawn(process.execPath, args, { cwd: repo,
        env: { ...native.env, CI: '', NODE_OPTIONS: `${native.env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}` } });
      const closed = once(child, 'close');
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { output += chunk; });
      return { child, closed, output: () => output };
    });
    t.after(async () => {
      for (const job of jobs) {
        if (job.child.exitCode === null && job.child.signalCode === null) job.child.kill('SIGTERM');
        await job.closed;
      }
    });
    let status;
    while (true) {
      t.signal.throwIfAborted();
      status = await native.brokerStatus();
      if (status.waitingCount === 2) break;
      for (const job of jobs) assert.equal(job.child.exitCode, null,
        `a direct caller completed instead of waiting for compiler admission: ${job.output()}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(status.activeCount, 1, 'only the physical-memory holder is admitted');
    assert.equal(status.queuedMemoryKiB, floor * 2, 'both API invocations reserve the canonical compiler floor');
    const cliPid = jobs[0].child.pid;
    const rss = (await readFile(`/proc/${cliPid}/status`, 'utf8')).match(/^VmRSS:\s+(\d+) kB$/mu)?.[1];
    t.diagnostic(`queued TS CLI pid=${cliPid} RSS=${rss} KiB`);
    const queued = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(queued.filter(event => event.pid === cliPid && event.kind !== 'admission').length, 0,
      'plain TS CLI does zero compiler module loads and zero Git blob reads before admission');
    assert.equal(queued.filter(event => event.kind === 'admission').length, 2, 'one reservation request per caller');
    await holder.release();
    for (const job of jobs) assert.deepEqual(await job.closed, [0, null], job.output());
    assert.match(jobs[0].output(), /^coherent /mu);
    const completed = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(completed.filter(event => event.kind === 'admission').length, 2);
    assert.ok(completed.some(event => event.kind === 'compiler'), 'admitted work loads the compiler');
    assert.ok(completed.some(event => event.kind === 'blob'), 'admitted work reads the Git tree');
  });

test('the source-local CLI refuses compiler capacity before checking a private Git tree', { skip: process.platform !== 'linux' }, async (t) => {
  const { repo, write } = await checkout(t);
  await write('producer.ts', 'export const original = 1;\nexport const added = 2;\n');
  await write('consumer.ts', "import { added } from './producer';\nexport const value: number = added;\n");
  const git = (...args) => execFileSync('git', args, {
    cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: join(repo, 'slice.index') },
  }).trim();
  const base = git('rev-parse', 'HEAD');
  git('read-tree', base);
  git('add', '--', 'consumer.ts');
  const tree = git('write-tree');
  const native = await installWorkspaceAdmissionProcessFixture(t, repo);
  const floor = resolveHeavyweightMemoryFloorKiB(COMMIT_TYPE_COHERENCE_ADMISSION_CLASS, { machine: 'local' });
  const sourceEntry = new URL('./checkCommitTypeCoherence.mjs', import.meta.url);
  const entry = join(repo, 'native-owner/scripts/workspaces/checkCommitTypeCoherence.mjs');
  await mkdir(join(repo, 'native-owner/scripts/workspaces'), { recursive: true });
  // Preserve the isolated worker's repository-relative command identity while
  // loading the actual CLI, as the canonical native fixture's forwarders do.
  await writeFile(entry, `process.argv[1] = ${JSON.stringify(fileURLToPath(sourceEntry))}; await import(${JSON.stringify(sourceEntry.href)});\n`);
  const trace = join(repo, 'api-processes.jsonl');
  const preload = join(repo, 'observe-api-process.mjs');
  // Observe the real OS child launch, admission slot and inherited cgroup;
  // the compiler, Git trees and admission lifecycle remain real.
  await writeFile(preload, `
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { readSlotAddress } from ${JSON.stringify(new URL('../../apps/stack/scripts/utils/proc/admission_socket.mjs', import.meta.url).href)};
const cp = createRequire(import.meta.url)('node:child_process');
const spawn = cp.spawn;
cp.spawn = (command, args, options) => {
  const child = spawn(command, args, options);
  if (args?.[0] === '--api') {
    const root = process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT;
    const slot = root && readdirSync(root).map(name => readSlotAddress(root, name))
      .find(value => value?.pid === Number(process.env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT));
    appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ pid: child.pid, floorKiB: slot?.floorKiB,
      cgroup: readFileSync('/proc/' + child.pid + '/cgroup', 'utf8'),
      parentCgroup: readFileSync('/proc/self/cgroup', 'utf8') }) + '\\n');
  }
  return child;
};
syncBuiltinESMExports();
`);
  native.env.NODE_OPTIONS += ` --import=${pathToFileURL(preload).href}`;
  const run = () => spawnSync(native.launcher, ['--local', '--', process.execPath,
    entry,
    `--base=${base}`, `--tree=${tree}`], {
    cwd: repo, env: { ...native.env, CI: '' }, encoding: 'utf8',
  });

  // Physical capacity, rather than current pressure, settles as a refusal:
  // there is no reason to queue a compiler that can never fit this worker.
  await native.setMemoryObservation({ availableMemoryKiB: floor - 1, totalMemoryKiB: floor - 1 });
  const refused = run();
  assert.equal(refused.status, 75, refused.stderr + refused.stdout);
  assert.match(refused.stderr, /HSTACK_MEMORY_CAPACITY/u);
  await assert.rejects(readFile(trace, 'utf8'), { code: 'ENOENT' }, 'refusal happens before the native API child starts');
  assert.doesNotMatch(refused.stdout, /INCOHERENT|coherent/u, 'a refused compiler must not publish a verdict');

  await native.setMemoryObservation({ availableMemoryKiB: floor * 2, totalMemoryKiB: floor * 2 });
  const checked = run();
  t.diagnostic(`admitted CLI status=${checked.status}; stderr=${JSON.stringify(checked.stderr)}`);
  assert.equal(checked.status, 1, checked.stderr + checked.stdout);
  assert.match(checked.stdout, /INCOHERENT/u, checked.stderr);
  assert.match(checked.stdout, /consumer\.ts.*TS2305/u, 'the admitted compiler reads the private tree, not the adapted worktree');
  const processes = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.ok(processes.length > 0, 'the admitted check starts a real native API child');
  for (const child of processes) {
    assert.equal(child.floorKiB, floor, 'the native compiler inherits the canonical compilation reservation');
    assert.equal(child.cgroup, child.parentCgroup, 'the API child stays in its admitted parent cgroup');
    assert.throws(() => process.kill(child.pid, 0), { code: 'ESRCH' }, 'the API child is gone when the CLI settles');
  }
  const status = await native.brokerStatus();
  assert.equal(status.activeCount, 0, 'the terminal CLI releases its compiler reservation');
  assert.equal(status.waitingCount, 0);
});

test('retains the nested cause in native compiler diagnostic messages', () => {
  const diagnostic = { text: 'Types are incompatible.', messageChain: [
    { text: 'The return value is incompatible.', messageChain: [{ text: 'Property revision is missing.' }] },
  ] };
  assert.equal(diagnosticMessages.diagnosticMessageText(diagnostic),
    'Types are incompatible.\n  The return value is incompatible.\n    Property revision is missing.');
});

test('the checker CLI refuses a script packet that imports an export its tree lacks, before any compiler', async (t) => {
  const { repo, write, commitOnly } = await checkout(t);
  await write('producer.mjs', 'export function shipped() {}\n');
  await write('consumer.mjs', "import { shipped } from './producer.mjs';\nshipped();\n");
  const base = commitOnly('producer.mjs', 'consumer.mjs');
  await write('producer.mjs', 'export function shipped() {}\nexport function unshipped() {}\n');
  await write('consumer.mjs', "import { shipped, unshipped } from './producer.mjs';\nshipped(); unshipped();\n");
  const broken = commitOnly('consumer.mjs');
  const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./checkCommitTypeCoherence.mjs', import.meta.url)), ...args],
    { cwd: repo, encoding: 'utf8' });
  const refused = cli(broken);
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stdout, /INCOHERENT[^\n]*closure=1[\s\S]*consumer\.mjs imports \{ unshipped \}/u);
  const fixed = commitOnly('producer.mjs');
  const accepted = cli(`--base=${base}`, `--tree=${fixed}`);
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
});

test('the checker CLI refuses a plugin packet that adds an extension import-boundary violation in its tree', async (t) => {
  const { repo, write, commitOnly, git } = await checkout(t);
  await mkdir(join(repo, 'packages/plugins/demo/src'), { recursive: true });
  await write('packages/plugins/demo/package.json', JSON.stringify({ name: '@happier-dev/plugins-demo', private: true }));
  // A violation already at the base stays reported by the canonical validator, never by this packet.
  await write('packages/plugins/demo/src/legacy.mjs', "import { old } from '@/legacy';\nexport const legacy = old;\n");
  await write('packages/plugins/demo/src/index.mjs', 'export const value = 1;\n');
  const base = commitOnly('packages/plugins/demo/package.json', 'packages/plugins/demo/src/legacy.mjs', 'packages/plugins/demo/src/index.mjs');
  await write('packages/plugins/demo/src/legacy.mjs', "// touched\nimport { old } from '@/legacy';\nexport const legacy = old;\n");
  await write('packages/plugins/demo/src/index.mjs', "import { host } from '@/host';\nexport const value = host;\n");
  const broken = commitOnly('packages/plugins/demo/src/legacy.mjs', 'packages/plugins/demo/src/index.mjs');
  // The worktree no longer holds the violation: the verdict must come from the packet's tree.
  await write('packages/plugins/demo/src/index.mjs', 'export const value = 1;\n');
  const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./checkCommitTypeCoherence.mjs', import.meta.url)), ...args],
    { cwd: repo, encoding: 'utf8' });
  const refused = cli(`--base=${base}`, `--tree=${broken}`);
  assert.equal(refused.status, 1, refused.stdout + refused.stderr);
  assert.match(refused.stdout, /INCOHERENT[^\n]*boundary=1[\s\S]*packages\/plugins\/demo\/src\/index\.mjs: forbidden import "@\/host"/u);
  assert.doesNotMatch(refused.stdout, /legacy\.mjs: forbidden/u);
  const fixed = commitOnly('packages/plugins/demo/src/index.mjs');
  const accepted = cli(`--base=${broken}`, `--tree=${fixed}`);
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
});

// Generated Prisma clients are git-ignored: the shared checkout's copy can come from
// another schema. Each judged tree must read the clients generated from its own schema.
async function prismaCheckout(t) {
  const fixture = await checkout(t);
  const { repo, write, git } = fixture;
  await write('.gitignore', 'node_modules/\napps/server/generated/\n');
  await mkdir(join(repo, 'apps/server'), { recursive: true });
  await write('apps/server/package.json', JSON.stringify({ name: '@happier-dev/server', type: 'module' }));
  await installServerGeneratorFixture(repo);
  await write('machine.ts', "import type { Machine } from './apps/server/generated/default-client';\nexport const id = (machine: Machine): string => machine.id;\n");
  git('add', '-A');
  git('commit', '--quiet', '-m', 'schema');
  await generateServerClients(repo);
  const withColumn = FIXTURE_MACHINE_SCHEMA.replace('  id String\n', '  id String\n  metadataBytes Bytes\n');
  return { ...fixture, withColumn };
}

const usesColumn = "import type { Machine } from './apps/server/generated/default-client';\nexport const id = (machine: Machine): string => machine.metadataBytes;\n";

test('a packet that adds a Prisma column and uses it is coherent while the checkout clients predate the column', async (t) => {
  const { repo, write, commitOnly, withColumn } = await prismaCheckout(t);
  await writeServerSchemas(repo, withColumn);
  await write('machine.ts', usesColumn);
  const commit = commitOnly('apps/server/prisma', 'machine.ts');
  assert.deepEqual(checkCommitTypeCoherence({ repo, base: `${commit}^`, tree: commit }).fresh, []);
});

test('a packet that uses a column its schema lacks is incoherent although the checkout clients have it', async (t) => {
  const { repo, write, commitOnly, withColumn } = await prismaCheckout(t);
  // Another lane's uncommitted schema edit, generated into the shared checkout.
  await writeServerSchemas(repo, withColumn);
  await generateServerClients(repo);
  await write('machine.ts', usesColumn);
  const commit = commitOnly('machine.ts');
  assert.deepEqual(checkCommitTypeCoherence({ repo, base: `${commit}^`, tree: commit }).fresh
    .map(row => [row.file, row.code]), [['machine.ts', 2339]]);
});
