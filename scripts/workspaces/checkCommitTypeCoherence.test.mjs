// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import childProcess from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

// The commit lock is flock(1); hosts without it (native Windows, stock macOS) run no commit wrapper and take a plain CAS.
const hasFlock = process.platform !== 'win32' && spawnSync('flock', ['--version']).error?.code !== 'ENOENT';

test('publication priority proves a compile repair on current HEAD when the historical install is unavailable',
  { skip: !hasFlock }, async t => {
    const { repo, write, commitOnly, git } = await checkout(t);
    const native = await installWorkspaceAdmissionProcessFixture(t, repo);
    const valid = 'export const value = 1;\n';
    const broken = 'export const value = attachments;\n';
    await write('consumer.ts', valid);
    commitOnly('consumer.ts');
    await write('consumer.ts', broken);
    await write('pnpm-lock.yaml', '# historical lockfile with outdated importers\n');
    const breaking = commitOnly('consumer.ts', 'pnpm-lock.yaml');
    const shifted = '// a later independent edit\n' + broken;
    await write('consumer.ts', shifted);
    await write('pnpm-lock.yaml', '# current frozen inputs\n');
    const head = commitOnly('consumer.ts', 'pnpm-lock.yaml');
    const unrelated = git('commit-tree', git('rev-parse', 'HEAD^{tree}').trim(), '-m', 'unrelated root').trim();
    const installBoundary = join(repo, 'historical-install-boundary.mjs');
    await write('historical-install-boundary.mjs', `
      import childProcess from 'node:child_process';
      import { writeFileSync } from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const fork = childProcess.fork;
      function firstWorkerAttempt() {
        try {
          writeFileSync(${JSON.stringify(join(repo, 'coherence-refusal-marker'))}, '', { flag: 'wx' });
          return true;
        } catch (error) {
          if (error.code !== 'EEXIST') throw error;
          return false;
        }
      }
      childProcess.fork = function(module, args, options) {
        if (args?.[0] === '--happier-foreground-custody') {
          const invocation = JSON.parse(args[1]);
          if (process.env.FIXTURE_COHERENCE_UNAVAILABLE_ONCE === '1'
            && invocation.args.some(arg => arg.startsWith('--diagnostic-roots=')) && firstWorkerAttempt()) {
            invocation.args = ['-e', 'console.error("both coherence workers unavailable"); process.exit(75);'];
            return fork(module, [args[0], JSON.stringify(invocation)], options);
          }
          if (invocation.args.includes(${JSON.stringify('--tree=' + breaking)})) {
            invocation.args = ['-e', 'console.error("ERR_PNPM_OUTDATED_LOCKFILE"); process.exit(2);'];
            return fork(module, [args[0], JSON.stringify(invocation)], options);
          }
        }
        return fork(module, args, options);
      };
      syncBuiltinESMExports();
    `);
    const ref = 'refs/heads/repair';
    const gate = fileURLToPath(new URL('./commitGate.mjs', import.meta.url));
    const packet = join(repo, 'packet.patch');
    const message = join(repo, 'message.txt');
    const run = async (claimed, content, unavailableOnce = false) => {
      git('update-ref', ref, head);
      await write('consumer.ts', content);
      git('add', '--', 'consumer.ts');
      const tree = git('write-tree').trim();
      const claim = `fix: repair compile error\n\nRestores-HEAD: ${claimed}\n`;
      const candidate = git('commit-tree', tree, '-p', head, '-m', claim).trim();
      await write('message.txt', claim);
      await write('packet.patch', git('diff', '--binary', head, tree));
      const env = { ...native.env, NODE_OPTIONS: `${native.env.NODE_OPTIONS || ''} --import=${pathToFileURL(installBoundary).href}`,
        FIXTURE_COHERENCE_UNAVAILABLE_ONCE: unavailableOnce ? '1' : '0' };
      const result = spawnSync(process.execPath, [gate, `--ref=${ref}`, `--candidate=${candidate}`,
        `--packet=${packet}`, `--message=${message}`], { cwd: repo, env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return result.stderr;
    };
    assert.match(await run(breaking, '// a later independent edit\n' + valid),
      /verified compile repair.*TS2304/u);
    const afterRefusal = await run(breaking, '// a later independent edit\n' + valid, true);
    assert.match(afterRefusal, /both coherence workers unavailable/u);
    assert.match(afterRefusal, /verified compile repair.*TS2304/u);
    assert.doesNotMatch(afterRefusal, /uses ordinary publication|did not match/u);
    assert.doesNotMatch(await run(unrelated, '// a later independent edit\n' + valid), /verified compile repair/u);
    assert.doesNotMatch(await run('not-a-sha', '// a later independent edit\n' + valid), /verified compile repair/u);
    assert.doesNotMatch(await run(breaking, shifted + '// candidate leaves the error in place\n'), /verified compile repair/u);
    assert.doesNotMatch(await run(breaking, 'export const value: number = "invalid";\n'), /verified compile repair/u);
  });

test('publication priority proves CLI caller diagnostics fixed by a backend change with a regression test',
  { skip: !hasFlock }, async t => {
    const { repo, write, commitOnly, git } = await checkout(t);
    const native = await installWorkspaceAdmissionProcessFixture(t, repo);
    const dir = 'apps/cli/src';
    await mkdir(join(repo, dir), { recursive: true });
    const backend = `${dir}/createBackend.ts`;
    const caller = `${dir}/createPublicSession.ts`;
    const regression = `${dir}/createBackend.test.ts`;
    const unrelated = `${dir}/unrelated.ts`;
    await write('apps/cli/tsconfig.json', '{"extends":"../../tsconfig.json","include":["src/*.ts"]}');
    await write(backend, 'export function createBackend(options: { agent: string }) { return options; }\n');
    await write(caller, "import { createBackend } from './createBackend';\nexport const session = createBackend({ agent: 'test' });\n");
    await write(unrelated, 'export const unrelated = 1;\n');
    commitOnly('apps/cli/tsconfig.json', backend, caller, unrelated);
    await write(caller, "import { createBackend } from './createBackend';\nexport const session = createBackend({ agent: 'test', holderKeys: undefined });\n");
    const breaking = commitOnly(caller);
    await write('consumer.ts', 'export const unrelatedHeadChange = 1;\n');
    const head = commitOnly('consumer.ts');
    const ref = 'refs/heads/repair';
    const gate = fileURLToPath(new URL('./commitGate.mjs', import.meta.url));
    const packet = join(repo, 'packet.patch');
    const message = join(repo, 'message.txt');
    await write(backend, 'export function createBackend(options: { agent: string; holderKeys?: string[] }) { return options; }\n');
    const run = async (testSource, extra = []) => {
      git('update-ref', ref, head);
      await write(regression, testSource);
      git('add', '--', backend, regression, ...extra);
      const tree = git('write-tree').trim();
      const claim = `fix: repair compile error\n\nRestores-HEAD: ${breaking}\n`;
      const candidate = git('commit-tree', tree, '-p', head, '-m', claim).trim();
      await write('message.txt', claim);
      await write('packet.patch', git('diff', '--binary', head, tree));
      const result = spawnSync(process.execPath, [gate, `--ref=${ref}`, `--candidate=${candidate}`,
        `--packet=${packet}`, `--message=${message}`], { cwd: repo, env: native.env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return result.stderr;
    };
    const testSource = "import { createBackend } from './createBackend';\ncreateBackend({ agent: 'test', holderKeys: ['token'] });\n";
    assert.match(await run(testSource), /verified compile repair: .*createPublicSession\.ts:2 TS2353/u);
    assert.doesNotMatch(await run(testSource + 'const invalid: number = "bad";\n'), /verified compile repair/u);
    await write(unrelated, 'export const unrelated = 2;\n');
    assert.doesNotMatch(await run(testSource, [unrelated]), /verified compile repair/u);
  });

test('a valid repair keeps its arrival and priority while proving a moved HEAD',
  { skip: !hasFlock }, async t => {
    const { repo, write, commitOnly, git } = await checkout(t);
    const native = await installWorkspaceAdmissionProcessFixture(t, repo);
    await write('consumer.ts', 'export const value = missing;\n');
    const breaking = commitOnly('consumer.ts');
    await write('unrelated.md', 'Independent first change.\n');
    const advanced = commitOnly('unrelated.md');
    await write('unrelated.md', 'Independent second change.\n');
    const advancedAgain = commitOnly('unrelated.md');
    const ref = 'refs/heads/repair';
    const arrival = 18_123;
    await write('consumer.ts', 'export const value = 1;\n');
    // Freeze the repair against the failing commit, with neither unrelated change.
    const scratchIndex = join(repo, 'repair-index');
    const indexGit = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8',
      env: { ...process.env, GIT_INDEX_FILE: scratchIndex } }).trim();
    indexGit('read-tree', breaking);
    indexGit('add', '--', 'consumer.ts');
    const candidateTree = indexGit('write-tree');
    const claim = `fix: repair compile error\n\nRestores-HEAD: ${breaking}\n`;
    const candidate = git('commit-tree', candidateTree, '-p', breaking, '-m', claim).trim();
    await write('message.txt', claim);
    await write('packet.patch', git('diff', '--binary', breaking, candidateTree));
    const gate = fileURLToPath(new URL('./commitGate.mjs', import.meta.url));
    const lockOwner = new URL('./commitWriterLock.mjs', import.meta.url).href;
    const boundary = join(repo, 'advance-proof-head.mjs');
    await write('advance-proof-head.mjs', `
      import childProcess from 'node:child_process';
      import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      import { commitGateLockPath } from ${JSON.stringify(lockOwner)};
      const { fork, execFileSync, spawnSync } = childProcess;
      const repo = ${JSON.stringify(repo)};
      const ref = ${JSON.stringify(ref)};
      const lock = commitGateLockPath(repo);
      const bases = ${JSON.stringify([breaking, advanced, advancedAgain])};
      childProcess.fork = function(module, args, options) {
        if (args?.[0] === '--happier-foreground-custody') {
          const invocation = JSON.parse(args[1]);
          const base = invocation.args.find(arg => arg.startsWith('--base='))?.slice(7);
          const log = repo + '/proof-state.jsonl';
          if (bases.includes(base) && invocation.args.some(arg => arg.startsWith('--diagnostic-roots='))
            && !readFileSync(log, 'utf8').includes(base)) {
            const queue = lock + '.writers';
            const tickets = existsSync(queue) ? readdirSync(queue).filter(name => /^0{16}-/.test(name)) : [];
            const locked = spawnSync('flock', ['-xn', lock, 'true']).status === 1;
            appendFileSync(log, JSON.stringify({ base, tickets, locked }) + '\\n');
            const next = bases[bases.indexOf(base) + 1];
            if (next && (base === bases[0] || process.env.FIXTURE_MOVE_AGAIN === '1') && !locked) {
              execFileSync('git', ['update-ref', ref, next, base], { cwd: repo });
            }
          }
        }
        return fork(module, args, options);
      };
      syncBuiltinESMExports();
    `);
    const run = async moveAgain => {
      git('update-ref', ref, breaking);
      await write('proof-state.jsonl', '');
      const result = spawnSync(process.execPath, [gate, `--ref=${ref}`, `--candidate=${candidate}`,
        `--packet=${join(repo, 'packet.patch')}`, `--message=${join(repo, 'message.txt')}`], {
        cwd: repo, encoding: 'utf8',
        env: { ...native.env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(arrival),
          NODE_OPTIONS: `${native.env.NODE_OPTIONS || ''} --import=${pathToFileURL(boundary).href}`,
          FIXTURE_MOVE_AGAIN: moveAgain ? '1' : '0' },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(git('rev-parse', `${ref}^`).trim(), moveAgain ? advancedAgain : advanced);
      assert.equal(git('show', `${ref}:consumer.ts`), 'export const value = 1;\n');
      const proofs = (await readFile(join(repo, 'proof-state.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
      assert.equal(proofs[1].base, advanced);
      assert.match(proofs[1].tickets[0] ?? '', new RegExp(`^0{16}-${String(arrival).padStart(16, '0')}`),
        'proving the advanced HEAD retains the repair priority at the original arrival');
      assert.deepEqual(proofs.map(({ locked }) => locked), moveAgain ? [false, false, true] : [false, false]);
      if (moveAgain) assert.equal(proofs[2].tickets[0], proofs[1].tickets[0]);
    };
    await run(false);
    await run(true);
  });

test('compile repair proof includes errors from a project declaration emit', async t => {
  const { repo, write, commitOnly, git } = await checkout(t);
  const native = await installWorkspaceAdmissionProcessFixture(t, repo);
  const config = JSON.parse(await readFile(join(repo, 'tsconfig.json'), 'utf8'));
  config.compilerOptions.declaration = true;
  await write('tsconfig.json', JSON.stringify(config));
  await write('consumer.ts', 'export const token = class { value = 1; };\n');
  commitOnly('tsconfig.json', 'consumer.ts');
  await write('consumer.ts', 'export const token = class { private value = 1; };\n');
  const breaking = commitOnly('consumer.ts');
  await write('consumer.ts', 'export class token { private value = 1; }\n');
  git('add', '--', 'consumer.ts');
  // Use the fixture worker's execution environment for both native comparisons.
  const checker = new URL('./checkCommitTypeCoherence.mjs', import.meta.url).href;
  const testScript = `import { verifyCommitTypeRestoration } from ${JSON.stringify(checker)};\n`
    + `console.log(JSON.stringify(await verifyCommitTypeRestoration(${JSON.stringify({ repo, breaking, head: breaking, tree: git('write-tree').trim() })})));`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', testScript], { cwd: repo, encoding: 'utf8', env: native.env });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /"code":4094/u);
});

test('Restores-HEAD sees a dependency declaration failure hidden by source-condition resolution', async t => {
  const { repo, write, commitOnly, git } = await checkout(t);
  const native = await installWorkspaceAdmissionProcessFixture(t, repo);
  await write('.gitignore', 'node_modules/\n');
  commitOnly('.gitignore');
  const dependency = 'packages/publisher';
  const source = `${dependency}/src/published.ts`;
  const sdk = `${dependency}/node_modules/sdk`;
  await mkdir(join(repo, sdk, 'node_modules/hidden'), { recursive: true });
  await mkdir(join(repo, dependency, 'src'), { recursive: true });
  await mkdir(join(repo, 'apps/server'), { recursive: true });
  await write(`${dependency}/tsconfig.json`, JSON.stringify({
    compilerOptions: { module: 'esnext', moduleResolution: 'bundler', target: 'es2022',
      strict: true, declaration: true, rootDir: 'src', outDir: 'dist', types: [] },
    include: ['src'],
  }));
  await write(`${dependency}/package.json`, JSON.stringify({ name: 'publisher', exports: {
    './published': { 'happier-source': './src/published.ts', types: './dist/published.d.ts' },
  } }));
  await write(`${sdk}/package.json`, JSON.stringify({
    name: 'sdk', exports: { '.': { 'happier-source': './source.ts', types: './index.d.ts' } },
  }));
  await write(`${sdk}/source.ts`, 'export type Value = { ok: boolean }; export const make = (): Value => ({ ok: true });');
  await write(`${sdk}/index.d.ts`, 'export type Value = { ok: boolean }; export declare const make: () => import("hidden").Hidden;');
  await write(`${sdk}/node_modules/hidden/package.json`, JSON.stringify({ name: 'hidden', types: 'index.d.ts' }));
  await write(`${sdk}/node_modules/hidden/index.d.ts`, 'export interface Hidden { ok: boolean }');
  await write('apps/server/tsconfig.json', JSON.stringify({
    extends: '../../tsconfig.json',
    compilerOptions: { paths: { 'publisher/*': ['../../packages/publisher/src/*'] } },
    include: ['*.ts'],
  }));
  await write('apps/server/server.ts', 'import { value } from "publisher/published"; export const ok: boolean = value.ok;');
  const fixed = 'import { make, type Value } from "sdk";\nexport const value: Value = make();\n';
  await write(source, fixed);
  commitOnly('packages/publisher/src', 'packages/publisher/package.json', 'packages/publisher/tsconfig.json', 'apps/server');
  await write(source, 'import { make } from "sdk";\nexport const value = make();\n');
  const head = commitOnly(source);
  const checker = new URL('./checkCommitTypeCoherence.mjs', import.meta.url).href;
  const verify = async content => {
    await write(source, content);
    git('add', '--', source);
    const tree = git('write-tree').trim();
    const testScript = `import { verifyCommitTypeRestoration } from ${JSON.stringify(checker)};\n`
      + `console.log(JSON.stringify(await verifyCommitTypeRestoration(${JSON.stringify({ repo, head, tree })}) ?? null));`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', testScript], {
      cwd: repo, encoding: 'utf8', env: native.env,
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.ok((await verify(fixed))?.some(row => row.file === source && row.code === 2883),
    'the same TS2883 that prevents a published declaration must earn restoration priority');
  assert.equal(await verify(fixed + 'export const incompatible: number = value.ok;\n'), null,
    'repair priority requires zero new diagnostics');
});

test('bundled plugin compiler invalidation follows installed workspace inputs', async t => {
  const { repo, write, commitOnly } = await checkout(t);
  const { affectsBundledPluginCompile } = await import('./commitTreeEntryLoads.mjs');
  for (const [dir, manifest] of [
    ['apps/cli', { name: '@happier-dev/cli', bundledDependencies: ['@fixture/bundled'] }],
    ['packages/plugins/bundled', { name: '@fixture/bundled', dependencies: { '@fixture/producer': 'workspace:*' } }],
    ['packages/producer', { name: '@fixture/producer' }],
  ]) {
    await mkdir(join(repo, dir), { recursive: true });
    await write(`${dir}/package.json`, JSON.stringify(manifest));
  }
  const tree = commitOnly('apps', 'packages');
  const inputs = [
    'apps/ui/sources/unrelated.ts',
    'scripts/unrelated.json',
    'packages/producer/src/shared.ts',
    'packages/plugins/bundled/tsconfig.json',
  ];
  assert.deepEqual(inputs.map(path => affectsBundledPluginCompile({ repo, tree, paths: [{ path }] })),
    [false, false, true, true]);
});

test('bundled plugin source compile gates SDK and Protocol packets and proves an SDK restoration', async t => {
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
  // The fixture packages have no generated projections. Give the gate their
  // empty producer entry points so the real compiler remains the deciding gate.
  for (const [file, contents] of Object.entries({
    'apps/stack/scripts/build/source_revision.mjs': 'export async function deriveRevisionGeneratedInputs() {}',
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': 'export {};',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export async function writeEmbeddedFeaturePolicies() {}',
    'packages/plugin-sdk/scripts/apiSurfaceCli.mjs': 'export {};',
    'packages/plugin-sdk/scripts/generateActionTypeMap.mjs': 'export {};',
  })) {
    await mkdir(join(repo, file, '..'), { recursive: true });
    await write(file, contents);
  }
  const healthyProtocol = 'export interface Input { alternate: boolean; finiteRun: true; }';
  const healthySdk = 'import type { Input } from "@happier-dev/protocol/input"; export type Options = Input;';
  const brokenSdk = healthySdk.replace('Options = Input', 'Options = Pick<Input, "alternate">');
  await write(protocol, healthyProtocol);
  await write(sdk, healthySdk);
  await write(manifest, 'import type { Options } from "@happier-dev/plugin-sdk/machines"; export const finite = (options: Options) => options.finiteRun;');
  const good = commitOnly('apps', 'packages');
  const cli = new URL('./commitGate.mjs', import.meta.url).href;
  const checker = new URL('./checkCommitTypeCoherence.mjs', import.meta.url).href;
  const run = (base, tree, proof = false) => {
    const script = proof
      ? `import { verifyCommitTypeRestoration } from ${JSON.stringify(checker)};
         console.log(JSON.stringify(await verifyCommitTypeRestoration(${JSON.stringify({ repo, head: base, tree })}) ?? null));`
      : `import { runCommitGate } from ${JSON.stringify(cli)};
         console.log(JSON.stringify(await runCommitGate(${JSON.stringify({ repo, base, tree })})));`;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: repo, encoding: 'utf8', env: native.env,
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  for (const [file, content] of [[sdk, brokenSdk], [protocol, healthyProtocol.replace('finiteRun: true;', '')]]) {
    await write(file, content);
    git('add', '--', file);
    try {
      const result = run(good, git('write-tree').trim());
      assert.equal(result.verdict, 'refused', `${file} must check bundled plugin sources before publication`);
      assert.match(result.findings.join(' '), /manifest\.ts.*TS2339/u);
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
  const docsAndTests = run(good, git('write-tree').trim());
  await write(sdk, brokenSdk);
  const broken = commitOnly(sdk);
  const compiler = spawnSync(process.execPath, [fileURLToPath(checker), `--base=${good}`, '--bundled-plugin-sources',
    `--tree=${broken}`], { cwd: repo, encoding: 'utf8', env: native.env });
  assert.equal(compiler.status, 0, compiler.stderr);
  assert.equal(docsAndTests.verdict, 'pass');
  assert.deepEqual([
    docsAndTests.notes.filter(note => note.startsWith('bundled plugin source compile:')).length,
    JSON.parse(compiler.stdout).roots,
  ], [0, 1]);
  await write(sdk, healthySdk);
  git('add', '--', sdk);
  assert.ok(run(broken, git('write-tree').trim(), true)?.some(row => row.file === manifest && row.code === 2339));
  assert.equal(run(broken, git('write-tree').trim()).verdict, 'pass');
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
  const result = checkCommitTypeCoherence({ repo, base, tree });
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

test('only application source packets with no declaration inputs qualify for scoped admission', async t => {
  const { repo, write, git } = await checkout(t);
  for (const [dir, declaration] of [['apps/server', false], ['packages/protocol', true]]) {
    await mkdir(join(repo, dir), { recursive: true });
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

test('scoped coherence is admitted below the full floor using the maximum exact project peak', { skip: process.platform !== 'linux' }, async t => {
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
    [JSON.stringify(['gate-type-coherence', '.', entry, ['packages/protocol']])]: [5 * gib],
  }));
  assert.equal(await runAdmittedTask({ ...base, projects: ['@scoped', 'apps/server'] }, async () => {
    compilerPeakKiB = 12 * gib;
    await delay(1450);
    return broker.status().reservedMemoryKiB;
  }), 18 * gib);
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
    const { withExactGateWorktree } = await import('./commitPackageTypecheck.mjs');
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
    const run = tree => withExactGateWorktree(pool, async (state, slot) => {
      const worktree = join(state, 'worktree');
      execFileSync('git', ['clone', '--quiet', '--shared', repo, worktree]);
      return await runAdmittedTask({ ...options, repoDir: worktree,
        env: { ...options.env, HAPPIER_COMMIT_COHERENCE_SLOT: String(slot) } }, async env => {
        worktrees.add(worktree);
        if (worktrees.size === 2) ready.resolve();
        await ready.promise;
        assert.equal((await requestAdmissionSample(root)).activeCount, 2);
        assert.equal(Number(env.HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB), floor);
        return await compile(worktree, tree, env);
      });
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
});

test('a live coherence comparison releases its worker when compiler inputs reach HEAD', { timeout: 10_000 }, async t => {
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
  const result = compare({ base, tree, rootPaths: ['producer.ts'] });
  const verified = assert.rejects(result, /superseded by compiler inputs/u);
  await started;
  await mkdir(join(repo, 'packages/example'), { recursive: true });
  await write('packages/example/tsconfig.json', '{}\n');
  commitOnly('packages/example/tsconfig.json');
  await verified;
  assert.equal(stopped, 1);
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

test('unrelated same-project HEAD moves finalize with zero compiler admissions', async t => {
  const { repo, write, commitOnly } = await checkout(t);
  await write('unrelatedDependency.ts', 'export const value = 1;\n');
  await write('unrelated.ts', "import { value } from './unrelatedDependency'; export const unrelated = value;\n");
  const base = commitOnly('unrelated.ts', 'unrelatedDependency.ts');
  await write('producer.ts', 'export const original = 2;\n');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('add', '--', 'producer.ts');
  const tree = git('write-tree');
  git('read-tree', base);
  const checked = checkCommitTypeCoherence({ repo, base, tree });
  await write('unrelated.ts', "import { value } from './unrelatedDependency'; export const unrelated = String(value);\n");
  const parent = commitOnly('unrelated.ts');
  const bin = await mkdtemp(join(tmpdir(), 'happier-coherence-no-readmission-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  const marker = join(bin, 'compiler-launch');
  const previousPath = process.env.PATH;
  if (process.platform !== 'win32') {
    // Observe the genuine executable boundary; keep the compiler/admission path real.
    const shim = join(bin, 'node');
    await writeFile(shim, `#!${process.execPath}\nimport { writeFileSync } from 'node:fs';\nimport { spawnSync } from 'node:child_process';\nwriteFileSync(${JSON.stringify(marker)}, 'launched');\nconst result = spawnSync(${JSON.stringify(process.execPath)}, process.argv.slice(2), { stdio: 'inherit' });\nprocess.exit(result.status ?? 1);\n`);
    await chmod(shim, 0o755);
    process.env.PATH = `${bin}${delimiter}${previousPath}`;
  }
  let result;
  try {
    result = await coherence.finalizeCommitTypeCoherence({ repo, checked, message: 'fix: independent packet\n' });
  } finally { process.env.PATH = previousPath; }
  assert.ok(result.commit);
  assert.equal(existsSync(marker), false, 'non-intersecting HEAD movement must not launch another compiler admission');
  assert.equal(git('rev-parse', 'HEAD^'), parent);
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

async function checkedPacket(t) {
  const fixture = await checkout(t);
  const { repo, write, commitOnly } = fixture;
  for (const dir of ['a', 'b']) {
    await mkdir(join(repo, dir));
    await write(`${dir}/tsconfig.json`, JSON.stringify({ extends: '../tsconfig.json', include: ['*.ts'], exclude: ['excluded.ts'] }));
    await write(`${dir}/producer.ts`, 'export const value = 1;\n');
    await write(`${dir}/consumer.ts`, "import { value } from './producer';\nexport const prior = value;\n");
    await write(`${dir}/excluded.ts`, "import { prior } from './consumer';\nexport const excluded = prior;\n");
  }
  const base = commitOnly('a', 'b');
  for (const dir of ['a', 'b'])
    await write(`${dir}/consumer.ts`, "import { value } from './producer';\nexport const prior = value;\nexport const added: number = value;\n");
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('add', '--', 'a/consumer.ts', 'b/consumer.ts');
  const tree = git('write-tree');
  git('read-tree', base);
  const checked = checkCommitTypeCoherence({ repo, base, tree });
  assert.deepEqual(checked.fresh, []);
  return { ...fixture, git, checked };
}

test('moved HEAD with disjoint commits carries over the checked packet and preserves concurrent history', async (t) => {
  const { repo, write, commitOnly, git, checked } = await checkedPacket(t);
  await write('unrelated.md', 'concurrent work\n');
  const parent = commitOnly('unrelated.md');
  const index = git('write-tree');
  assert.equal(typeof coherence.finalizeCommitTypeCoherence, 'function');
  const result = await coherence.finalizeCommitTypeCoherence({ repo, checked, message: 'fix: checked packet\n' });
  assert.equal(git('rev-parse', 'HEAD^'), parent);
  assert.equal(git('rev-parse', 'HEAD'), result.commit);
  assert.equal(git('show', 'HEAD:unrelated.md'), 'concurrent work');
  assert.match(git('show', 'HEAD:a/consumer.ts'), /added: number/);
  assert.equal(git('write-tree'), index, 'finalization leaves shared staging to its caller');
  assert.match(await readFile(join(repo, 'a/consumer.ts'), 'utf8'), /added: number/);
});

test('moved HEAD lands a runtime-safe packet and leaves the new type diagnostic to the checker', async (t) => {
  const { repo, write, commitOnly, git, checked } = await checkedPacket(t);
  await write('a/producer.ts', "export const value = 'changed';\n");
  const parent = commitOnly('a/producer.ts');
  assert.equal(typeof coherence.finalizeCommitTypeCoherence, 'function');
  const result = await coherence.finalizeCommitTypeCoherence({ repo, checked, message: 'fix: checked packet\n' });
  assert.equal(git('rev-parse', 'HEAD'), result.commit);
  assert.equal(git('rev-parse', 'HEAD^'), parent);
  const report = checkCommitTypeCoherence({ repo, base: parent, tree: result.commit });
  assert.deepEqual(report.fresh.map(({ file, code }) => [file, code]), [['a/consumer.ts', 2322]]);
});

test('moved HEAD composes compatible same-file hunks on the locked parent', async (t) => {
  const { repo, write, commitOnly, git, checked } = await checkedPacket(t);
  await write('a/producer.ts', 'export const value = 2;\n');
  commitOnly('a/producer.ts');
  await write('a/producer.ts', 'export const value = 1;\n');
  commitOnly('a/producer.ts');
  await write('a/consumer.ts', "// concurrent comment\nimport { value } from './producer';\nexport const prior = value;\n");
  const parent = commitOnly('a/consumer.ts');
  assert.equal(typeof coherence.finalizeCommitTypeCoherence, 'function');
  const result = await coherence.finalizeCommitTypeCoherence({ repo, checked, message: 'fix: checked packet\n' });
  assert.equal(git('rev-parse', 'HEAD^'), parent);
  assert.match(git('show', 'HEAD:a/consumer.ts'), /^\/\/ concurrent comment[\s\S]*added: number/);
});

test('a packet already committed by another writer never creates an empty duplicate commit', async (t) => {
  const { repo, git, checked } = await checkedPacket(t);
  const other = execFileSync('git', ['commit-tree', checked.tree, '-p', checked.base], {
    cwd: repo, input: 'fix: packet already landed\n', encoding: 'utf8',
  }).trim();
  git('update-ref', 'HEAD', other, checked.base);
  await assert.rejects(coherence.finalizeCommitTypeCoherence({ repo, checked, message: 'fix: checked packet\n' }), /already present/u);
  assert.equal(git('rev-parse', 'HEAD'), other);
});

test('conflicting concurrent packet edits leave HEAD, shared staging and worktree untouched', async (t) => {
  const { repo, write, commitOnly, git, checked } = await checkedPacket(t);
  await write('a/consumer.ts', "import { value } from './producer';\nexport const prior = value;\nexport const added = 'other writer';\n");
  const parent = commitOnly('a/consumer.ts');
  const index = git('write-tree');
  const before = await readFile(join(repo, 'a/consumer.ts'), 'utf8');
  await assert.rejects(coherence.finalizeCommitTypeCoherence({ repo, checked, message: 'fix: checked packet\n' }));
  assert.equal(git('rev-parse', 'HEAD'), parent);
  assert.equal(git('write-tree'), index);
  assert.equal(await readFile(join(repo, 'a/consumer.ts'), 'utf8'), before);
});

test('a foreign CAS win preserves the competing commit and ends finalization', { skip: process.platform === 'win32' }, async (t) => {
  const { repo, write, git, checked } = await checkedPacket(t);
  const ref = git('symbolic-ref', 'HEAD');
  await write('concurrent.md', 'another writer\n');
  git('add', '--', 'concurrent.md');
  const otherTree = git('write-tree');
  git('read-tree', checked.base);
  const otherCommit = execFileSync('git', ['commit-tree', otherTree, '-p', checked.base], {
    cwd: repo, input: 'fix: competing writer\n', encoding: 'utf8',
  }).trim();
  const bin = await mkdtemp(join(tmpdir(), 'happier-coherence-git-boundary-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  const previousPath = process.env.PATH;
  const realGit = previousPath.split(delimiter).map(dir => join(dir, 'git')).find(existsSync);
  assert.ok(realGit);
  // Mock only the OS process boundary: all Git object, replay and CAS operations remain real.
  const shim = join(bin, 'git');
  await writeFile(shim, `#!/usr/bin/env node
import { existsSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
const marker = ${JSON.stringify(join(bin, 'raced'))};
const refArgs = args[0] === 'update-ref' && args[1] === '-m' ? [args[0], ...args.slice(3)] : args;
if (args[0] === 'update-ref' && (refArgs[1] !== ${JSON.stringify(ref)} || refArgs.length !== 4)) {
  process.stderr.write('Finalization must CAS the explicit branch with its observed old value');
  process.exit(1);
}
if (args[0] === 'update-ref' && !existsSync(marker)) {
  writeFileSync(marker, 'raced');
  const raced = spawnSync(${JSON.stringify(realGit)}, ['update-ref', 'HEAD', ${JSON.stringify(otherCommit)}, ${JSON.stringify(checked.base)}], { stdio: 'inherit' });
  if (raced.status !== 0) process.exit(raced.status ?? 1);
}
const result = spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit' });
process.exit(result.status ?? 1);
`);
  await chmod(shim, 0o755);
  try {
    process.env.PATH = `${bin}${delimiter}${previousPath}`;
    await assert.rejects(coherence.finalizeCommitTypeCoherence({ repo, checked, message: 'fix: checked packet\n', ref }),
      /ref update/u);
  } finally {
    process.env.PATH = previousPath;
  }
  assert.equal(git('rev-parse', 'HEAD'), otherCommit);
  assert.equal(git('show', 'HEAD:concurrent.md'), 'another writer');
});

test('the public checker CLI checks and finalizes a private packet with its message file', async (t) => {
  const { repo, git, checked } = await checkedPacket(t);
  const messageFile = join(repo, 'message.txt');
  await writeFile(messageFile, 'fix: public checker finalization\n');
  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL('./checkCommitTypeCoherence.mjs', import.meta.url)),
    `--base=${checked.base}`, `--tree=${checked.tree}`, `--message-file=${messageFile}`, `--ref=${git('symbolic-ref', 'HEAD')}`,
  ], { cwd: repo, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const committed = /^committed ([a-f0-9]+):/mu.exec(result.stdout)?.[1];
  assert.equal(committed, git('rev-parse', 'HEAD'));
  assert.equal(git('show', '-s', '--format=%s', 'HEAD'), 'fix: public checker finalization');
  assert.equal(git('rev-parse', 'HEAD^'), checked.base);
});

// P03-SPLIT-AUDIT-A P1-1: the finalizer is a HEAD writer too. It ran neither the syntax check the other writers refuse
// on, nor moved HEAD under their commit lock.
async function zeroTsPacket(t, source) {
  const { repo, write, git } = await checkout(t);
  await write('tool.mjs', source);
  git('add', '--', 'tool.mjs');
  const tree = git('write-tree').trim();
  git('read-tree', 'HEAD');
  const base = git('rev-parse', 'HEAD').trim();
  const messageFile = join(repo, 'message.txt');
  await writeFile(messageFile, 'fix: zero-TS packet\n');
  const finalize = () => spawnSync(process.execPath, [fileURLToPath(new URL('./checkCommitTypeCoherence.mjs', import.meta.url)),
    `--base=${base}`, `--tree=${tree}`, `--message-file=${messageFile}`], { cwd: repo, encoding: 'utf8' });
  return { repo, git, base, finalize };
}

test('the finalizer refuses an unparsable source, the same commit gate as every other writer', async (t) => {
  const { git, base, finalize } = await zeroTsPacket(t, 'export function broken( {\n');
  const result = finalize();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /refused[\s\S]*tool\.mjs:\d+:/);
  assert.equal(git('rev-parse', 'HEAD').trim(), base);
});

test('the finalizer moves HEAD only under the commit wrapper lock', { skip: !hasFlock }, async (t) => {
  const { repo, git, base, finalize } = await zeroTsPacket(t, 'export const tool = 1;\n');
  const lock = join(repo, '.git', 'p03-commit-partial.lock');
  const observed = join(repo, 'observed-head');
  // The holder records HEAD as it lets go: a finalizer that waits for the lock has not moved it yet.
  const holder = spawn('flock', ['-x', lock, 'sh', '-c', `sleep 1.5; git rev-parse HEAD > '${observed}'`], { cwd: repo, stdio: 'ignore' });
  t.after(() => holder.kill());
  while (!existsSync(lock)) await new Promise(resolve => setTimeout(resolve, 20));
  await new Promise(resolve => setTimeout(resolve, 200));
  const result = finalize();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  await once(holder, 'exit').catch(() => {});
  assert.equal((await readFile(observed, 'utf8')).trim(), base, 'HEAD moved while the wrapper held its lock');
  assert.notEqual(git('rev-parse', 'HEAD').trim(), base);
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
  const result = checkCommitTypeCoherence({ repo, base, tree });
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

test('zero-source packets finalize with zero compiler loads and zero admission requests', { skip: process.platform !== 'linux' }, async t => {
  const { repo, write, commitOnly } = await checkout(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const base = git('rev-parse', 'HEAD');
  await write('tool.mjs', 'export const tool = true;\n');
  await write('notes.md', 'No compiler inputs changed.\n');
  const packetEnv = { ...process.env, GIT_INDEX_FILE: join(repo, 'packet.index') };
  const packetGit = (...args) => execFileSync('git', args, { cwd: repo, env: packetEnv, encoding: 'utf8' }).trim();
  packetGit('read-tree', base);
  packetGit('add', '--', 'tool.mjs', 'notes.md');
  const tree = packetGit('write-tree');
  const native = await installWorkspaceAdmissionProcessFixture(t, repo);
  const floor = resolveHeavyweightMemoryFloorKiB(COMMIT_TYPE_COHERENCE_ADMISSION_CLASS, { machine: 'local' });
  await native.setMemoryObservation({ availableMemoryKiB: floor - 1, totalMemoryKiB: floor - 1 });
  const sourceEntry = new URL('./checkCommitTypeCoherence.mjs', import.meta.url);
  const trace = join(repo, 'compiler-work.jsonl');
  const preload = join(repo, 'observe-compiler-work.mjs');
  // Observe module loading and the real admission process boundary; no internal decisions are mocked.
  await writeFile(preload, `
import { registerHooks } from 'node:module';
import { appendFileSync } from 'node:fs';
registerHooks({ resolve(specifier, context, next) {
  const result = next(specifier, context);
  // The TypeScript 5.9 parser serves the compiler-free producer-closure scan (owner 2026-11-15);
  // only the native compiler API and admission are compiler work.
  const kind = specifier === '@typescript/native/sync' ? 'compiler'
    : result.url.endsWith('/admission_client.mjs') ? 'admission' : undefined;
  if (kind) appendFileSync(${JSON.stringify(trace)}, kind + '\\n');
  return result;
} });
`);
  native.env.NODE_OPTIONS += ` --import=${pathToFileURL(preload).href}`;
  const message = join(repo, 'message.txt');
  await writeFile(message, 'fix: compiler-free finalization\n');
  // HEAD moves after the packet: the same fast path must still reach replay and CAS.
  await write('later.md', 'Concurrent independent change.\n');
  const parent = commitOnly('later.md');
  for (const finalize of [false, true]) {
    const result = spawnSync(process.execPath, [fileURLToPath(sourceEntry), `--base=${base}`, `--tree=${tree}`,
      ...(finalize ? [`--message-file=${message}`] : [])], {
      cwd: repo, env: { ...native.env, CI: '' }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, finalize ? /^committed [a-f0-9]+:/u : /coherent .*changed=0 roots=0 new=0 unowned=0/u);
  }
  const events = existsSync(trace) ? (await readFile(trace, 'utf8')).trim().split('\n') : [];
  assert.equal(events.filter(value => value === 'compiler').length, 0, 'zero compiler module loads');
  assert.equal(events.filter(value => value === 'admission').length, 0, 'zero compiler admission requests');
  assert.equal(git('rev-parse', 'HEAD^'), parent);
  assert.equal(git('show', 'HEAD:later.md'), 'Concurrent independent change.');
  assert.equal(git('show', 'HEAD:tool.mjs'), 'export const tool = true;');

  // The same observer must see real compiler work for a TS/config packet.
  const compileBase = git('rev-parse', 'HEAD');
  await write('producer.ts', 'export const original = 2;\n');
  const config = JSON.parse(await readFile(join(repo, 'tsconfig.json'), 'utf8'));
  config.compilerOptions.noUncheckedIndexedAccess = true;
  await write('tsconfig.json', JSON.stringify(config));
  packetGit('read-tree', compileBase);
  packetGit('add', '--', 'producer.ts', 'tsconfig.json');
  const compileTree = packetGit('write-tree');
  const refused = spawnSync(process.execPath, [fileURLToPath(sourceEntry), `--base=${compileBase}`, `--tree=${compileTree}`], {
    cwd: repo, env: { ...native.env, CI: '' }, encoding: 'utf8',
  });
  assert.notEqual(refused.status, 0, 'the relevant packet must reach real capacity admission');
  assert.match(refused.stderr, /HSTACK_MEMORY_CAPACITY/u);
  assert.doesNotMatch(refused.stdout, /coherent/u, 'refused compilation cannot publish a verdict');
  const refusedEvents = (await readFile(trace, 'utf8')).trim().split('\n');
  assert.ok(!refusedEvents.includes('compiler'), 'capacity refusal precedes compiler loading');
  assert.ok(refusedEvents.includes('admission'), 'the TS packet reaches real admission');
  await native.setMemoryObservation({ availableMemoryKiB: floor * 2, totalMemoryKiB: floor * 2 });
  const admitted = spawnSync(process.execPath, [fileURLToPath(sourceEntry), `--base=${compileBase}`, `--tree=${compileTree}`], {
    cwd: repo, env: { ...native.env, CI: '' }, encoding: 'utf8',
  });
  assert.equal(admitted.status, 0, admitted.stderr + admitted.stdout);
  const observed = (await readFile(trace, 'utf8')).trim().split('\n');
  assert.ok(observed.includes('compiler'), 'positive control observes compiler loading');
  assert.ok(observed.includes('admission'), 'positive control observes a real admission request');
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

test('finalization refuses a checked script packet once a landed commit drops the export it newly reads', async (t) => {
  const { repo, write, commitOnly, git } = await checkout(t);
  await write('producer.mjs', 'export function shipped() {}\nexport function extra() {}\n');
  await write('consumer.mjs', "import { shipped } from './producer.mjs';\nshipped();\n");
  const base = commitOnly('producer.mjs', 'consumer.mjs');
  await write('consumer.mjs', "import { shipped, extra } from './producer.mjs';\nshipped(); extra();\n");
  git('add', '--', 'consumer.mjs');
  const tree = git('write-tree').trim();
  git('read-tree', base);
  const checked = checkCommitTypeCoherence({ repo, base, tree });
  // The landed commit leaves HEAD coherent; only the packet's new import loses its producer.
  await write('producer.mjs', 'export function shipped() {}\n');
  const parent = commitOnly('producer.mjs');
  const result = await coherence.finalizeCommitTypeCoherence({ repo, checked, message: 'fix: checked packet\n' });
  assert.equal(result.commit, undefined);
  assert.ok(result.checked.gate.findings.some(finding => finding.includes('consumer.mjs imports { extra }')), result.checked.gate.findings.join('\n'));
  assert.equal(git('rev-parse', 'HEAD').trim(), parent);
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
