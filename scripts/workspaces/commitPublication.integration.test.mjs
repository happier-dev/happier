import assert from 'node:assert/strict';
import childProcess, { execFileSync, fork, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderIndexedBundledDeclaration } from '../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { finalizeFrozenCommit, runCommitGate } from './commitGate.mjs';
import { checkCommitGeneratedOutputFreshness, renderRegisteredGeneratedOutputs } from './commitTreeEntryLoads.mjs';
import { withCommittedCommitGate } from './commitGateBootstrap.mjs';
import { commitGateLockPath, withCommitLock } from './commitWriterLock.mjs';

const gate = fileURLToPath(new URL('./commitGate.mjs', import.meta.url));
const privateIndex = fileURLToPath(new URL('../git/commitFromPrivateIndex.mjs', import.meta.url));
const lockModule = new URL('./commitWriterLock.mjs', import.meta.url);
const wrapper = fileURLToPath(new URL('../../.project/scripts/p03/cw-head/commit-partial.sh', import.meta.url));

function runPublisher(repo, candidate, ref = 'refs/heads/main', env = process.env) {
  return spawnSync(process.execPath, [gate, '--candidate=' + candidate, '--ref=' + ref], { cwd: repo, env, encoding: 'utf8' });
}

function allowFixtureCapture(t) {
  const nativeSpawnSync = childProcess.spawnSync;
  const disk = t.mock.method(childProcess, 'spawnSync', (command, args, options) => command === 'df'
    ? { status: 0, stdout: 'fixture 67108864 0 67108864 0% /\n' }
    : nativeSpawnSync(command, args, options));
  syncBuiltinESMExports();
  t.after(() => { disk.mock.restore(); syncBuiltinESMExports(); });
}

function fixture(t, files = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'happier-publication-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const write = (name, bytes) => {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), bytes);
  };
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Commit Fixture');
  git('config', 'user.email', 'commit@example.invalid');
  const migration = 'apps/server/prisma/migrations/20261208110000_first/migration.sql';
  write(migration, 'SELECT 1;\n');
  write('shared.txt', 'original\n');
  for (const [name, bytes] of Object.entries(files)) write(name, bytes);
  git('add', '--all');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  const message = 'fix(tooling): publish\n\nLane: FIXTURE\n';
  const commit = (name, bytes, commitMessage = message) => {
    write(name, bytes);
    git('add', '--', name);
    return git('commit-tree', git('write-tree'), '-p', base, '-m', commitMessage);
  };
  const publish = (candidate, ref) => runPublisher(repo, candidate, ref);
  return { repo, git, base, migration, commit, publish };
}

test('website Action catalog follows source publication without a publication worker', async t => {
  allowFixtureCapture(t);
  const keyboard = 'apps/ui/sources/keyboard/rollingFixture.txt';
  const catalog = 'apps/website/src/r11/generated/actions-catalog.js';
  const { repo, git, base, commit } = fixture(t, {
    [keyboard]: 'export default "before";\n',
    [catalog]: 'export default "before";\n',
    'apps/website/package.json': '{"name":"@fixture/website"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'apps/website/scripts/generate-actions-catalog.mjs': `
      import { execFileSync } from 'node:child_process';
      import { appendFileSync, copyFileSync } from 'node:fs';
      copyFileSync(${JSON.stringify(keyboard)}, ${JSON.stringify(catalog)});
      if (process.env.ROLLING_FIXTURE_LOG) appendFileSync(process.env.ROLLING_FIXTURE_LOG, 'render\\n');
      const { ROLLING_FIXTURE_REPO: repo, ROLLING_FIXTURE_PARENT: parent, ROLLING_FIXTURE_NEXT: next,
        ROLLING_FIXTURE_FAIL: fail } = process.env;
      if (fail) throw new Error('fixture catalog generator failed');
      if (next) {
        const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
        if (git('rev-parse', 'HEAD') === parent) git('update-ref', 'HEAD', next, parent);
      }
    `,
  });
  git('branch', '-m', 'v0.3');
  const origin = join(repo, 'fixture-origin.git');
  git('init', '--bare', '-qb', 'v0.3', origin);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'HEAD');
  const candidate = commit(keyboard, 'export default "first";\n');
  commit(catalog, 'export default "lane copy";\n');
  const packet = git('commit-tree', git('write-tree'), '-p', base, '-m', 'fix: keyboard input\n\nLane: FIXTURE');
  let workerCalls = 0;
  const published = await finalizeFrozenCommit({ repo, candidate: packet }, undefined, undefined, async () => {
    workerCalls++;
    return { generated: [] };
  });
  assert.ok(published.commit, JSON.stringify(published));
  assert.equal(workerCalls, 0);
  assert.equal(git('show', `HEAD:${catalog}`), 'export default "before";');
  assert.equal(git('rev-parse', 'HEAD^'), base);
  assert.equal(git('show', `HEAD:${keyboard}`), git('show', `${candidate}:${keyboard}`));

  const { rollingGenerated } = await import('./commitPackageTypecheck.mjs');
  git('read-tree', 'HEAD');
  writeFileSync(join(repo, catalog), 'export default "before";\n');
  const renderLog = join(repo, 'fixture-renders');
  assert.equal(await rollingGenerated(repo, { env: { ...process.env, ROLLING_FIXTURE_LOG: renderLog } }), 0);
  assert.equal(readFileSync(join(repo, catalog), 'utf8'), 'export default "first";\n');
  assert.equal(readFileSync(renderLog, 'utf8'), 'render\n');
  const followup = git('rev-parse', 'HEAD');
  assert.equal(git('rev-parse', 'HEAD^'), published.commit);
  assert.equal(git('diff', '--name-only', 'HEAD^', 'HEAD'), catalog);
  assert.equal(git('show', `HEAD:${catalog}`), git('show', `HEAD:${keyboard}`));
  assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], followup);
  assert.equal(await rollingGenerated(repo), 0);
  assert.equal(git('rev-parse', 'HEAD'), followup);

  const nextInput = value => {
    const parent = git('rev-parse', 'HEAD');
    git('read-tree', parent);
    commit(keyboard, `export default "${value}";\n`);
    return git('commit-tree', git('write-tree'), '-p', parent, '-m', 'fix: concurrent keyboard input\n\nLane: FIXTURE');
  };
  const beforeRace = nextInput('before race');
  git('update-ref', 'HEAD', beforeRace, followup);
  const winner = nextInput('after race');
  assert.equal(await rollingGenerated(repo, { env: { ...process.env, ROLLING_FIXTURE_REPO: repo,
    ROLLING_FIXTURE_PARENT: beforeRace, ROLLING_FIXTURE_NEXT: winner } }), 0);
  assert.equal(git('rev-parse', 'HEAD^'), winner);
  assert.equal(git('show', `HEAD:${catalog}`), 'export default "after race";');
  const lastGood = git('rev-parse', 'HEAD');
  assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], lastGood);

  const failedInput = nextInput('generator failure');
  git('update-ref', 'HEAD', failedInput, lastGood);
  const posts = [];
  assert.equal(await rollingGenerated(repo, { env: { ...process.env, ROLLING_FIXTURE_FAIL: '1' },
    post: entry => posts.push(entry) }), 75);
  assert.equal(git('rev-parse', 'HEAD'), failedInput);
  assert.equal(git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], lastGood);
  assert.equal(posts.length, 1);
  assert.match(posts[0], /P03 ORCH.*Rolling website Action catalog RED/u);
  assert.match(posts[0], /fixture catalog generator failed/u);
  const nextFailedInput = nextInput('still failing');
  git('update-ref', 'HEAD', nextFailedInput, failedInput);
  const failureEnv = { ...process.env, ROLLING_FIXTURE_FAIL: '1' };
  const post = entry => posts.push(entry);
  assert.equal(await rollingGenerated(repo, { env: failureEnv, post }), 75);
  assert.equal(posts.length, 1, 'a continuous failure should only post once');
  assert.doesNotMatch(posts[0], /FIXTURE \(act\)/u);
  assert.equal(await rollingGenerated(repo), 0);
  const recovered = git('rev-parse', 'HEAD');
  const failedAgain = nextInput('new failure after recovery');
  git('update-ref', 'HEAD', failedAgain, recovered);
  assert.equal(await rollingGenerated(repo, { env: failureEnv, post }), 75);
  assert.equal(posts.length, 2, 'a new failure after recovery should post again');
});

test('commit publication refuses a bundled manifest with stale section lengths in the candidate tree', t => {
  const codec = 'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
  const manifest = 'apps/cli/assets/bundled-plugin-manifests/scm-github.json';
  const valid = renderIndexedBundledDeclaration({
    summary: {
      v: 1, manifest: {}, inputHintsByActionId: {},
      declarationDigest: 'declaration', canonicalDeclarationDigest: 'canonical',
    },
    inputSchema: { valuesByActionId: {} },
    resultSchema: { valuesByActionId: {} },
  });
  const malformed = valid.replace('"sectionBytes":{"inputSchema":2', '"sectionBytes":{"inputSchema":3');
  const { repo, base, git, commit, publish } = fixture(t, {
    [codec]: readFileSync(new URL('../../' + codec, import.meta.url)),
    'apps/cli/assets/bundled-plugin-manifests/untouched.json': malformed,
  });
  const candidate = commit(manifest, malformed);
  const control = commit(manifest, valid);
  assert.equal(readFileSync(join(repo, manifest), 'utf8'), valid);

  const refusal = publish(candidate);
  assert.equal(refusal.status, 10, refusal.stdout + refusal.stderr);
  assert.match(refusal.stderr, /scm-github\.json: Invalid bundled plugin declaration section lengths/u);
  assert.equal(git('rev-parse', 'HEAD'), base);

  writeFileSync(join(repo, manifest), malformed);
  const accepted = publish(control);
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  assert.equal(git('rev-parse', 'HEAD'), control);
});

test('commit publication refuses a validly indexed asset with an invalid declaration from the writer', t => {
  const codec = 'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
  const asset = 'apps/cli/assets/bundled-plugin-manifests/design.json';
  const source = 'packages/plugins/design/src/manifest.ts';
  const failureWriter = new URL('./bundledPluginPublicationFailure.mjs', import.meta.url).href;
  const diagnostic = 'contributes.registrySources.0.kinds.0: unsupported registry kind';
  const render = kind => renderIndexedBundledDeclaration({
    summary: {
      v: 1, manifest: { contributes: { registrySources: [{ kinds: [kind] }] } }, inputHintsByActionId: {},
      declarationDigest: kind, canonicalDeclarationDigest: kind,
    },
    inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
  });
  const { base, git, commit, publish } = fixture(t, {
    'apps/cli/package.json': '{"name":"@fixture/cli"}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/plugins/design/package.json': '{"name":"@happier-dev/plugins-design"}',
    [source]: 'export const kind = "app";',
    [codec]: readFileSync(new URL('../../' + codec, import.meta.url)),
    [asset]: render('app'),
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
      import { writeBundledPluginPublicationFailures } from ${JSON.stringify(failureWriter)};
      const output = process.argv[process.argv.indexOf('--daemon-output-root') + 1];
      writeBundledPluginPublicationFailures(output, [{
        packageName: '@happier-dev/plugins-design', pluginId: 'happier.design',
        diagnostic: { code: 'plugin_manifest_invalid', message: ${JSON.stringify(diagnostic)} },
      }]);
    `,
  });
  commit(source, 'export const kind = "asset";');
  const candidate = commit(asset, render('asset'));
  const result = publish(candidate);
  assert.equal(result.status, 10, result.stdout + result.stderr);
  assert.match(result.stderr, /bundled manifest generation/u);
  assert.ok(result.stderr.includes(diagnostic), result.stderr);
  assert.equal(git('rev-parse', 'HEAD'), base);
});

test('existing migrations are immutable, including adding a sibling file in an existing directory', t => {
  const { base, git, migration, commit, publish } = fixture(t);
  const result = publish(commit(dirname(migration) + '/extra.sql', 'SELECT 2;\n'));
  assert.equal(result.status, 10, result.stdout + result.stderr);
  assert.match(result.stderr, /migration/i);
  assert.equal(git('rev-parse', 'HEAD'), base);
});

test('a different migration directory cannot reuse an existing migration timestamp', t => {
  const { base, git, migration, commit, publish } = fixture(t);
  const result = publish(commit(migration.replace('_first/', '_second/'), 'SELECT 2;\n'));
  assert.equal(result.status, 10, result.stdout + result.stderr);
  assert.match(result.stderr, /timestamp/i);
  assert.equal(git('rev-parse', 'HEAD'), base);
});

const gatePath = 'scripts/workspaces/commitGate.mjs';
const bootstrapPath = 'scripts/workspaces/commitGateBootstrap.mjs';
const ref = 'refs/heads/v0.3';

function committedToolingFixture(t) {
  const { repo, git } = fixture(t);
  const wrapperPath = '.project/scripts/p03/cw-head/commit-partial.sh';
  const source = fileURLToPath(new URL('../..', import.meta.url));
  const archive = execFileSync('git', ['archive', 'HEAD', wrapperPath, 'scripts/workspaces',
    'scripts/board', 'scripts/git', 'scripts/plugins', 'scripts/testing/lib', 'apps/stack/scripts/utils', 'apps/stack/scripts/perf/entry-graphs.mjs',
    'apps/ui/scripts', 'apps/cli/scripts', 'packages/cli-common',
    'apps/stack/scripts', 'apps/server/scripts', 'packages/tests/src/testkit', 'scripts/testing'],
    { cwd: source, maxBuffer: 64 * 1024 * 1024 });
  execFileSync('tar', ['-xf', '-'], { cwd: repo, input: archive });
  // The fixture's published tooling is the version under test.
  const actionInputs = 'scripts/workspaces/actionDtoCommitInputs.mjs';
  const treeLoader = 'scripts/workspaces/commitTreeEntryLoads.mjs';
  for (const path of [gatePath, wrapperPath, bootstrapPath, actionInputs, treeLoader, 'scripts/git/commitFromPrivateIndex.mjs',
    'scripts/workspaces/commitGateStatus.mjs']) {
    const file = join(source, path);
    if (existsSync(file)) writeFileSync(join(repo, path), readFileSync(file));
  }
  git('add', '--all');
  git('commit', '-qm', 'publish gate tooling');
  git('branch', '-m', 'v0.3');
  const base = git('rev-parse', 'HEAD');
  const freeze = (path, bytes, parent = base) => {
    const staged = join(repo, '.git', 'fixture-index');
    const packet = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8',
      env: { ...process.env, GIT_INDEX_FILE: staged } }).trim();
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: bytes, encoding: 'utf8' }).trim();
    packet('read-tree', parent);
    packet('update-index', '--add', '--cacheinfo', '100644', blob, path);
    return packet('commit-tree', packet('write-tree'), '-p', parent, '-m', 'fix: frozen fixture\n\nLane: FIXTURE');
  };
  const origin = join(repo, 'origin.git');
  const attachOrigin = () => {
    git('init', '--bare', '-qb', 'v0.3', origin);
    git('remote', 'add', 'origin', origin);
    git('push', '-q', 'origin', ref);
  };
  return { repo, git, base, freeze, origin, attachOrigin, wrapperPath };
}

test('commit-partial uses committed tooling while the shared gate has an unpublished edit', {
  skip: process.platform === 'win32',
}, t => {
  const { repo, git, base, wrapperPath } = committedToolingFixture(t);
  const gateFile = join(repo, gatePath);
  const publishedGate = readFileSync(gateFile, 'utf8');
  const dirtyGate = publishedGate.replace("label = 'commit-partial'", "label = 'unpublished gate edit'");
  assert.notEqual(dirtyGate, publishedGate);
  writeFileSync(gateFile, dirtyGate);
  writeFileSync(join(repo, 'shared.txt'), 'packet change\n');
  writeFileSync(join(repo, 'packet.patch'), git('diff', '--', 'shared.txt') + '\n');
  writeFileSync(join(repo, 'message'), 'fix: publish fixture\n\nLane: FIXTURE\n');

  const result = spawnSync('bash', [join(repo, wrapperPath), 'message', '-', 'packet.patch'], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, DRY: '', P03_COMMIT_KICK: 'true' },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(git('rev-parse', 'HEAD^'), base);
  assert.equal(git('show', 'HEAD:shared.txt'), 'packet change');
  assert.equal(readFileSync(gateFile, 'utf8'), dirtyGate);
});

for (const policy of ['accept', 'refuse', 'bootstrap']) {
  test(`stale-tooling bootstrap settles a queued attempt when the new revision says ${policy}`, {
    skip: process.platform === 'win32' || spawnSync('flock', ['--version']).status !== 0,
  }, async t => {
    const { repo, git, base, freeze, origin, attachOrigin } = committedToolingFixture(t);
    attachOrigin();
    const authorPath = 'queued.txt';
    const candidate = freeze(authorPath, 'selected\n');
    const toolingPath = policy === 'bootstrap' ? bootstrapPath : gatePath;
    let tooling = readFileSync(join(repo, toolingPath), 'utf8');
    if (policy === 'refuse') {
      const marker = '  const paths = commitChangedPaths({ repo, base, tree });';
      assert.ok(tooling.includes(marker));
      tooling = tooling.replace(marker, `${marker}
  if (paths.some(({ path }) => path === '${authorPath}')) return refusal('fixture policy', ['queued path refused']);`);
    }
    const successor = freeze(toolingPath, tooling + '\n// newer tooling\n');
    const scratchAtStart = new Set(readdirSync(tmpdir()).filter(path => path.startsWith('happier-commit-replay-')));
    let attempts = 0;
    const result = await withCommittedCommitGate({ repo, toolingRepo: repo }, async (tooling, verifyTooling) => {
      attempts++;
      if (attempts === 2) {
        assert.equal(git('--git-dir', origin, 'rev-parse', ref), successor);
        assert.equal(existsSync(commitGateLockPath(repo) + '.holder'), false);
        assert.equal(spawnSync('flock', ['-n', commitGateLockPath(repo), 'true']).status, 0);
        assert.deepEqual(readdirSync(tmpdir()).filter(path => path.startsWith('happier-commit-replay-')
          && !scratchAtStart.has(path)), []);
      }
      return await tooling.finalizeFrozenCommit({ repo, candidate, verifyTooling }, undefined,
        (options, publish) => withCommitLock(options, async () => {
          if (attempts === 1) {
            assert.equal(git('--git-dir', origin, 'rev-parse', ref), base);
            git('push', '-q', 'origin', `${successor}:${ref}`);
            git('update-ref', ref, successor, base);
          }
          return await publish();
        }));
    });
    const remote = git('--git-dir', origin, 'rev-parse', ref);
    if (policy === 'accept') {
      assert.equal(attempts, 2, JSON.stringify(result));
      assert.equal(remote, result.commit);
      assert.equal(git('rev-list', '--count', `${successor}..${remote}`), '1');
      assert.equal(git('show', `${remote}:${authorPath}`), 'selected');
    } else {
      assert.equal(attempts, policy === 'refuse' ? 2 : 1, JSON.stringify(result));
      assert.equal(result.gate?.reason?.code ?? result.gate?.check,
        policy === 'refuse' ? 'fixture policy' : 'stale_publication_tooling');
      assert.equal(remote, successor);
    }
  });
}

test('stale-tooling bootstrap returns a stale result at an unchanged tip', async t => {
  const { repo, base, freeze } = committedToolingFixture(t);
  const candidate = freeze('unchanged-tooling.txt', 'selected\n');
  let publishAttempts = 0;
  const published = await withCommittedCommitGate({ repo, toolingRepo: repo }, (tooling, verifyTooling) => {
    publishAttempts += 1;
    return tooling.finalizeFrozenCommit({ repo, candidate, verifyTooling });
  });
  assert.equal(published.commit, candidate);
  assert.equal(publishAttempts, 1);

  const stale = { gate: { verdict: 'incomplete', reason: { code: 'stale_publication_tooling', head: candidate } } };
  let attempts = 0;
  const result = await withCommittedCommitGate({ repo, toolingRepo: repo }, () => {
    assert.equal(++attempts, 1);
    return stale;
  });
  assert.equal(result, stale);
});

test('stale-tooling bootstrap preserves an error thrown after origin accepted the packet', async t => {
  const { repo, git, base, freeze, origin, attachOrigin } = committedToolingFixture(t);
  attachOrigin();
  const candidate = freeze('queued.txt', 'selected\n');
  const successor = freeze(gatePath, readFileSync(join(repo, gatePath), 'utf8') + '\n// newer tooling\n', candidate);
  const afterPush = new Error('injected error after origin accepted the packet');
  await assert.rejects(withCommittedCommitGate({ repo, toolingRepo: repo }, (tooling, verifyTooling) =>
    tooling.finalizeFrozenCommit({ repo, candidate, verifyTooling }, undefined, async (_, publish) => {
      assert.equal((await publish()).commit, candidate);
      assert.equal(git('--git-dir', origin, 'rev-parse', ref), candidate);
      git('update-ref', ref, successor, candidate);
      throw afterPush;
    })), error => error === afterPush);
  assert.equal(git('--git-dir', origin, 'rev-parse', ref), candidate);
  assert.equal(git('rev-list', '--count', `${base}..${candidate}`), '1');
});

test('stale-tooling bootstrap admits a fresh render with the new tooling tree', async t => {
  const { repo, git, base, freeze, origin, attachOrigin } = committedToolingFixture(t);
  mkdirSync(join(repo, 'node_modules'));
  for (const dependency of ['esbuild', 'typescript']) {
    const installed = fileURLToPath(new URL('../../node_modules/' + dependency, import.meta.url));
    symlinkSync(installed, join(repo, 'node_modules', dependency), process.platform === 'win32' ? 'junction' : 'dir');
  }
  const entry = 'packages/plugin-sdk/scripts/generateActionTypeMap.mjs';
  const source = 'packages/protocol/src/actions/specs/fixture.ts';
  const output = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
  const withWriter = freeze(entry, 'export {};\n');
  const start = freeze(source, 'export const action = "before";\n', withWriter);
  git('update-ref', ref, start, base);
  attachOrigin();
  const candidate = freeze(source, 'export const action = "added";\n', start);
  const successor = freeze(gatePath, readFileSync(join(repo, gatePath), 'utf8') + '\n// newer tooling\n', start);
  const renderToolingTrees = [];
  let activeRenderer = false;
  const result = await withCommittedCommitGate({ repo, toolingRepo: repo }, async (tooling, verifyTooling) => {
    assert.equal(activeRenderer, false);
    assert.equal(existsSync(commitGateLockPath(repo) + '.holder'), false);
    return await tooling.finalizeFrozenCommit({ repo, candidate, verifyTooling }, undefined, undefined,
      async ({ toolingTree, generatedPaths }) => {
        assert.equal(activeRenderer, false);
        assert.equal(existsSync(commitGateLockPath(repo) + '.holder'), false);
        assert.ok(generatedPaths?.includes(source));
        activeRenderer = true;
        try {
          renderToolingTrees.push(toolingTree);
          if (renderToolingTrees.length === 1) {
            git('push', '-q', 'origin', `${successor}:${ref}`);
            git('update-ref', ref, successor, start);
          }
          return { generated: [[output, { mode: '100644',
            content: Buffer.from('export const toolingTree = ' + JSON.stringify(toolingTree) + ';\n').toString('base64') }]] };
        } finally {
          activeRenderer = false;
        }
      });
  });
  const newTree = git('rev-parse', `${successor}^{tree}`);
  assert.deepEqual(renderToolingTrees, [git('rev-parse', `${start}^{tree}`), newTree]);
  assert.equal(git('--git-dir', origin, 'rev-parse', ref), result.commit);
  assert.equal(git('show', `${result.commit}:${output}`), 'export const toolingTree = ' + JSON.stringify(newTree) + ';');
});

for (const writer of ['shell', 'private index']) {
  for (const policy of writer === 'shell' ? ['accept', 'refuse', 'bootstrap', 'error'] : ['accept']) {
    test(`stale-tooling bootstrap through the ${writer} writer with ${policy} at the new tip`, {
      skip: process.platform === 'win32' || spawnSync('flock', ['--version']).status !== 0,
      timeout: 45_000,
    }, async t => {
      const { repo, git, base, freeze, origin, attachOrigin, wrapperPath } = committedToolingFixture(t);
      attachOrigin();
      const target = writer === 'shell' ? join(repo, 'target') : repo;
      if (target !== repo) {
        git('clone', '--shared', '-q', '--branch', 'v0.3', origin, target);
        git('-C', target, 'config', 'user.name', 'Commit Fixture');
        git('-C', target, 'config', 'user.email', 'commit@example.invalid');
        // The shell pins the separate tooling checkout's HEAD throughout.
        assert.equal(git('rev-parse', 'HEAD'), base);
      }
      const targetGit = (...args) => git('-C', target, ...args);
      const path = policy === 'bootstrap' ? bootstrapPath : gatePath;
      let replacement = readFileSync(join(repo, path), 'utf8') + '\n// changed tooling\n';
      if (path === gatePath) replacement = replacement.replace(
        "label = 'commit-partial'", "label = 'newly committed gate'");
      if (policy === 'refuse') {
        const marker = '  const paths = commitChangedPaths({ repo, base, tree });';
        assert.ok(replacement.includes(marker));
        replacement = replacement.replace(marker, `${marker}
  if (paths.some(({ path }) => path === 'shared.txt')) return refusal('fixture policy', ['declined']);`);
      }
      if (policy === 'error') replacement += "\nthrow new Error('injected tooling import failure');\n";
      const successor = freeze(path, replacement);
      writeFileSync(join(target, 'shared.txt'), 'selected\n');
      writeFileSync(join(target, 'message'), 'fix: selected packet\n\nLane: FIXTURE\n');
      writeFileSync(join(target, 'packet.patch'), targetGit('diff', '--', 'shared.txt') + '\n');
      const [program, ...args] = writer === 'shell'
        ? ['bash', join(repo, wrapperPath), 'message', '-', 'packet.patch']
        : [process.execPath, join(repo, 'scripts/git/commitFromPrivateIndex.mjs'), '--message-file', 'message', '--', 'shared.txt'];
      let stdout = '';
      let stderr = '';
      let settled;
      await withCommitLock({ repo: target }, async () => {
        const child = spawn(program, args, { cwd: target,
          env: { ...process.env, DRY: '', P03_COMMIT_KICK: 'true' } });
        t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
        child.stdout.on('data', chunk => { stdout += chunk; });
        settled = once(child, 'close');
        const waiting = new Promise(resolve => {
          child.stderr.on('data', chunk => {
            stderr += chunk;
            if (stderr.includes('Waiting for commit publication lock')) resolve(true);
          });
        });
        assert.equal(await Promise.race([waiting, settled.then(() => false)]), true, stdout + stderr);
        assert.equal(git('--git-dir', origin, 'rev-parse', ref), base);
        git('push', '-q', 'origin', `${successor}:${ref}`);
        targetGit('fetch', '-q', 'origin', ref);
        targetGit('update-ref', ref, successor, base);
      });
      const [status] = await settled;
      assert.equal(status, { accept: 0, refuse: 1, bootstrap: 11, error: 75 }[policy], stdout + stderr);
      const remote = git('--git-dir', origin, 'rev-parse', ref);
      if (policy === 'accept') {
        assert.equal(targetGit('show', `${remote}:shared.txt`), 'selected');
        assert.equal(targetGit('rev-list', '--count', `${successor}..${remote}`), '1');
      } else {
        assert.equal(remote, successor);
        assert.match(stderr, { refuse: /fixture policy/u, bootstrap: /stale_publication_tooling/u,
          error: /injected tooling import failure/u }[policy]);
      }
    });
  }
}

const publicationWriterCases = [
  ...['bootstrap CLI', 'private index', 'type coherence'].map(writer => ({ writer, scenario: 'tooling' })),
  { writer: 'private index', scenario: 'worker unavailable' },
  ...['moved tip', 'typed prerequisite', 'worker unavailable', 'throw', 'bootstrap change'].map(scenario => ({ writer: 'bootstrap CLI', scenario })),
];

for (const { writer, scenario } of publicationWriterCases) {
  const name = scenario === 'tooling' ? 'through the ' + writer : 'on ' + scenario;
  test('held publication worker ' + name, {
    skip: process.platform === 'win32' || spawnSync('flock', ['--version']).status !== 0,
    timeout: 60_000,
  }, t => {
    const { repo, git, freeze, origin, attachOrigin } = committedToolingFixture(t);
    const toolRoot = fileURLToPath(new URL('../..', import.meta.url));
    for (const path of ['scripts/workspaces/commitPackageTypecheck.mjs', 'scripts/workspaces/checkCommitTypeCoherence.mjs']) {
      writeFileSync(join(repo, path), readFileSync(join(toolRoot, path)));
    }
    const worker = join(repo, '.git', 'worker.git');
    const events = join(repo, '.git', 'worker-events');
    const fakeBin = join(repo, '.git', 'fixture-bin');
    const launcher = join(repo, 'apps/stack/bin/hstack-exec');
    mkdirSync(fakeBin);
    mkdirSync(dirname(launcher), { recursive: true });
    writeFileSync(launcher, [
      '#!/bin/sh',
      'case "$1" in',
      "  --execution-workers-with-resource-floors=gate-entry-loads) printf '%s\\000' nl3 fixture-worker /dev/null /tmp /usr/bin 0 0 ;;",
      '  --select-git-worker) { test ! -s "$FIXTURE_EVENTS" || test "$FIXTURE_SCENARIO" = "typed prerequisite"; } && printf "nl3\\n" ;;',
      '  *) exit 2 ;;',
      'esac',
    ].join('\n'), { mode: 0o755 });
    git('add', '--', 'apps/stack/bin/hstack-exec', 'scripts/workspaces/commitPackageTypecheck.mjs', 'scripts/workspaces/checkCommitTypeCoherence.mjs');
    git('commit', '--allow-empty', '-qm', 'publish fixture launcher');
    const fixtureBase = git('rev-parse', 'HEAD');
    const entry = 'packages/plugin-sdk/scripts/generateActionTypeMap.mjs';
    const source = 'packages/protocol/src/actions/specs/fixture.ts';
    const output = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
    const withWriter = freeze(entry, 'export {};\n', fixtureBase);
    const start = freeze(source, 'export const action = "before";\n', withWriter);
    git('update-ref', ref, start, fixtureBase);
    git('read-tree', '--reset', '-u', start);
    mkdirSync(join(repo, 'node_modules'));
    for (const dependency of ['esbuild', 'typescript']) {
      symlinkSync(join(toolRoot, 'node_modules', dependency), join(repo, 'node_modules', dependency), 'dir');
    }
    attachOrigin();
    git('init', '--bare', '-q', worker);
    const candidate = freeze(source, 'export const action = "after";\n', start);
    const movedTooling = scenario === 'bootstrap change' ? bootstrapPath : gatePath;
    const successor = scenario === 'moved tip'
      ? freeze('unrelated.txt', 'independent publication\n', start)
      : freeze(movedTooling, readFileSync(join(repo, movedTooling), 'utf8') + '\n// newer publication tooling\n', start);
    const firstTooling = git('rev-parse', start + '^{tree}');
    const secondTooling = git('rev-parse', successor + '^{tree}');
    writeFileSync(join(fakeBin, 'ssh'), '#!' + process.execPath + '\n' + [
      "const assert = require('node:assert/strict');",
      "const { execFileSync, spawnSync } = require('node:child_process');",
      "const { appendFileSync, existsSync } = require('node:fs');",
      "const { createInterface } = require('node:readline');",
      'const env = process.env;',
      'const command = process.argv.at(-1);',
      "const pack = command.match(/^git-(upload|receive)-pack /);",
      "if (pack) process.exit(spawnSync('git', [pack[1] + '-pack', env.FIXTURE_WORKER], { stdio: 'inherit' }).status);",
      "if (!command.includes('--render-publication')) process.exit(0);",
      "const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();",
      "const record = (...row) => appendFileSync(env.FIXTURE_EVENTS, JSON.stringify(row) + '\\n');",
      "const flag = name => command.match(new RegExp('--' + name + '=([a-z0-9/-]+)'))?.[1];",
      "const turn = flag('ref');",
      "const retained = command.includes('HAPPIER_REMOTE_EXEC_CONTROL_STDIN=1');",
      "const firstWorker = !existsSync(env.FIXTURE_EVENTS);",
      "if (env.FIXTURE_SCENARIO === 'typed prerequisite') {",
      "  const arrival = command.match(/HAPPIER_COMMIT_GATE_ARRIVED_AT=[^0-9\\n]*([0-9]+)/)?.[1];",
      "  assert.match(arrival ?? '', /^[0-9]+$/);",
      "  appendFileSync(env.FIXTURE_EVENTS + '-arrivals', arrival + '\\n');",
      "}",
      "let render = 0;",
      "const input = createInterface({ input: process.stdin, crlfDelay: Infinity });",
      "input.on('line', line => {",
      "  const frame = JSON.parse(line);",
      "  if (frame === null) { record('release', turn); process.exit(0); }",
      "  const tree = render ? frame.tree : flag('tree');",
      "  const tooling = render ? frame.toolingTree : flag('tooling-tree');",
      "  assert.equal(existsSync(env.FIXTURE_HOLDER), false);",
      "  assert.equal(git('--git-dir', env.FIXTURE_WORKER, 'rev-parse', 'refs/heads/' + turn + '^{tree}'), tree);",
      "  git('--git-dir', env.FIXTURE_WORKER, 'cat-file', '-e', tooling + '^{tree}');",
      "  record('render', turn, tree, tooling);",
      "  if (++render === 1 && firstWorker) {",
      "    git('push', '-q', 'origin', env.FIXTURE_SUCCESSOR + ':' + env.FIXTURE_REF);",
      "    git('update-ref', env.FIXTURE_REF, env.FIXTURE_SUCCESSOR, env.FIXTURE_START);",
      "  }",
      "  if (render === 2 && env.FIXTURE_SCENARIO === 'typed prerequisite') {",
      "    record('refused', turn);",
      "    process.stderr.write('HSTACK_PUBLICATION_WORKER_PREREQUISITE: different fixture installation\\n', () => process.exit(75));",
      "    return;",
      "  }",
      "  if (render === 2 && env.FIXTURE_SCENARIO === 'worker unavailable') {",
      "    record('unavailable', turn);",
      "    process.exit(75);",
      "  }",
      "  const content = Buffer.from('export const toolingTree = ' + JSON.stringify(tooling) + ';\\n').toString('base64');",
      "  const mode = render === 2 && env.FIXTURE_SCENARIO === 'throw' ? 'invalid' : '100644';",
      "  const payload = JSON.stringify({ generated: [[env.FIXTURE_OUTPUT, { mode, content }]] });",
      "  process.stdout.write('HAPPIER_BUNDLED_MANIFEST_PUBLICATION ' + payload + '\\n', () => { if (!retained) process.exit(0); });",
      '});',
    ].join('\n'), { mode: 0o755 });

    const message = 'fix: publish with one worker\n\nLane: FIXTURE\n';
    const candidateTree = git('rev-parse', candidate + '^{tree}');
    writeFileSync(join(repo, '.git', 'message'), message);
    writeFileSync(join(repo, '.git', 'packet.patch'), git('diff', start, candidate) + '\n');
    const args = {
      'bootstrap CLI': ['--input-type=module', '-e', git('show', start + ':' + bootstrapPath), '--',
        '--committed-gate', repo, start, '--candidate=' + candidate, '--ref=' + ref],
      'private index': [join(repo, 'scripts/git/commitFromPrivateIndex.mjs'), '--message-file', '.git/message', '--patch-file', '.git/packet.patch'],
      'type coherence': ['--input-type=module', '-e', [
        'import { finalizeCommitTypeCoherence } from ' + JSON.stringify(join(repo, 'scripts/workspaces/checkCommitTypeCoherence.mjs')),
        'const outcome = await finalizeCommitTypeCoherence(' + JSON.stringify({ repo, checked: { base: start, tree: candidateTree }, message, ref }) + ')',
        'if (!outcome.commit) throw new Error(JSON.stringify(outcome.checked.gate))',
      ].join('\n')],
    }[writer];
    const result = spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', timeout: 45_000,
      env: { ...process.env, PATH: fakeBin + delimiter + process.env.PATH,
        HAPPIER_COMMIT_TYPECHECK_WORKERS: 'nl3', HSTACK_EXEC_PRE_DISPATCH_EXCLUDED_TARGETS: '',
        FIXTURE_EVENTS: events, FIXTURE_WORKER: worker, FIXTURE_SUCCESSOR: successor, FIXTURE_START: start,
        FIXTURE_REF: ref, FIXTURE_OUTPUT: output, FIXTURE_HOLDER: commitGateLockPath(repo) + '.holder',
        FIXTURE_SCENARIO: scenario,
      },
    });
    const trace = existsSync(events) ? readFileSync(events, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    const detail = result.stdout + result.stderr + JSON.stringify(trace);
    assert.equal(trace[0]?.[3], firstTooling, detail);
    const terminal = {
      'bootstrap change': [11, /stale_publication_tooling/u, ['render', 'release']],
      'worker unavailable': [75, /Publication worker unavailable/u, ['render', 'render', 'unavailable']],
      throw: [75, /Invalid generated publication output/u, ['render', 'render', 'release']],
    }[scenario];
    assert.equal(result.status, terminal?.[0] ?? 0, 'retains the first publication worker after it leaves placement\n' + detail);
    if (scenario === 'typed prerequisite') {
      assert.deepEqual(trace.map(row => row[0]), ['render', 'render', 'refused', 'render', 'release'], detail);
      assert.equal(new Set(trace.slice(0, 3).map(row => row[1])).size, 1, detail);
      assert.notEqual(trace[3][1], trace[0][1], detail);
      assert.equal(trace[4][1], trace[3][1], detail);
      assert.equal(trace[3][3], secondTooling, detail);
      const arrivals = readFileSync(events + '-arrivals', 'utf8').trim().split('\n');
      assert.equal(arrivals.length, 2, detail);
      assert.equal(arrivals[0], arrivals[1], 'successor preparation inherits the first gate arrival');
    } else {
      assert.deepEqual(trace.map(row => row[0]), terminal?.[2] ?? ['render', 'render', 'release'], detail);
      assert.equal(new Set(trace.map(row => row[1])).size, 1, detail);
    }
    const published = git('--git-dir', origin, 'rev-parse', ref);
    if (terminal) {
      assert.match(result.stderr, terminal[1], detail);
      assert.equal(published, successor);
      return;
    }
    assert.notEqual(trace[1][2], trace[0][2], detail);
    const expectedTooling = secondTooling;
    assert.equal(trace[1][3], expectedTooling, detail);
    assert.equal(git('--git-dir', origin, 'rev-parse', published + '^'), successor);
    assert.equal(git('--git-dir', origin, 'show', published + ':' + output),
      'export const toolingTree = ' + JSON.stringify(expectedTooling) + ';');
  });
}

test('publication with superseded gate code returns a replay status before judging the candidate', t => {
  const gatePath = 'scripts/workspaces/commitGate.mjs';
  const { base, git, commit, publish } = fixture(t, { [gatePath]: '// published replacement gate\n' });
  const candidate = commit('apps/cli/assets/bundled-plugin-manifests/design.json', 'invalid JSON');
  git('update-ref', 'refs/heads/v0.3', base);

  const result = publish(candidate, 'refs/heads/v0.3');
  assert.equal(result.status, 11, result.stderr);
  assert.match(result.stderr, /replay on current tooling/i);
  assert.equal(git('rev-parse', 'refs/heads/v0.3'), base);
});

test('publication waiting for its lock detects a gate replacement before publishing', async t => {
  const gatePath = 'scripts/workspaces/commitGate.mjs';
  const { repo, base, git, commit } = fixture(t, { [gatePath]: readFileSync(gate) });
  const candidate = commit('additional.txt', 'queued candidate\n');
  git('read-tree', base);
  const newer = commit(gatePath, '// published replacement gate\n');
  git('update-ref', 'refs/heads/v0.3', base);

  const result = await finalizeFrozenCommit({
    repo, candidate, ref: 'refs/heads/v0.3',
  }, undefined, async (_, publish) => {
    git('update-ref', 'refs/heads/v0.3', newer, base);
    return await publish();
  });
  assert.equal(result.gate?.verdict, 'incomplete', JSON.stringify(result));
  assert.equal(result.gate?.check, 'publication tooling');
  assert.equal(git('rev-parse', 'refs/heads/v0.3'), newer);
});

test('v0.3 publication includes a worker push that wins while the controller packet is pending', async t => {
  const { repo, base, git, commit } = fixture(t);
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  git('symbolic-ref', 'HEAD', ref);
  const origin = join(repo, 'origin.git');
  git('init', '--bare', '-q', origin);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', ref);
  const worker = commit('worker.txt', 'worker change\n');
  git('read-tree', base);
  rmSync(join(repo, 'worker.txt'));
  const candidate = commit('controller.txt', 'controller change\n');
  git('read-tree', base);
  writeFileSync(join(repo, 'shared.txt'), 'unrelated working bytes\n');

  let pushed = false;
  const result = await finalizeFrozenCommit({ repo, candidate }, () => {
    if (pushed) return;
    git('push', '-q', 'origin', `${worker}:${ref}`);
    pushed = true;
  });

  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(git('--git-dir', origin, 'rev-parse', ref), result.commit);
  assert.equal(git('rev-parse', 'HEAD'), result.commit);
  assert.equal(git('rev-parse', 'HEAD^'), worker);
  assert.equal(git('show', 'HEAD:controller.txt'), 'controller change');
  assert.equal(readFileSync(join(repo, 'worker.txt'), 'utf8'), 'worker change\n');
  assert.equal(readFileSync(join(repo, 'shared.txt'), 'utf8'), 'unrelated working bytes\n');
  assert.equal(git('diff', '--cached', '--name-only'), '');
});

test('v0.3 publication preserves the controller ref when origin cannot accept the packet', async t => {
  const { repo, base, git, commit } = fixture(t);
  git('update-ref', 'refs/heads/v0.3', base);
  git('symbolic-ref', 'HEAD', 'refs/heads/v0.3');
  git('remote', 'add', 'origin', join(repo, 'unreachable.git'));
  const candidate = commit('controller.txt', 'controller change\n');

  const result = await finalizeFrozenCommit({ repo, candidate });

  assert.equal(result.gate?.verdict, 'incomplete', JSON.stringify(result));
  assert.equal(git('rev-parse', 'HEAD'), base);
});

test('a queued candidate replays from Git objects onto a new parent and conflicts settle as stale_base', t => {
  const { git, base, commit, publish } = fixture(t);
  const disjoint = commit('disjoint.txt', 'landed\n');
  git('read-tree', base);
  const stale = commit('shared.txt', 'stale\n');
  git('read-tree', base);
  git('update-ref', 'HEAD', commit('shared.txt', 'newer\n'), base);
  const valid = publish(disjoint);
  assert.equal(valid.status, 0, valid.stdout + valid.stderr);
  const head = git('rev-parse', 'HEAD');
  assert.equal(git('show', 'HEAD:shared.txt'), 'newer');
  assert.equal(git('show', 'HEAD:disjoint.txt'), 'landed');
  const invalid = publish(stale);
  assert.equal(invalid.status, 10, invalid.stdout + invalid.stderr);
  assert.match(invalid.stderr, /stale_base/);
  assert.match(invalid.stderr, /shared\.txt/u);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

for (const alreadySupportsWrite of [true, false]) {
  const turn = alreadySupportsWrite ? 'a current writer' : 'a packet from before the writer upgrade';
  test(`publication regenerates the SDK API census with ${turn}`, async t => {
    allowFixtureCapture(t);
    const first = 'packages/plugin-sdk/scripts/publicationSpecFirst.mjs';
    const second = 'packages/plugin-sdk/scripts/publicationSpecSecond.mjs';
    const output = 'packages/plugin-sdk/API.md';
    const generator = 'packages/plugin-sdk/scripts/apiSurfaceCli.mjs';
    const sourceWriter = `
        import { readFileSync, writeFileSync } from 'node:fs';
        if (!process.argv.includes('--write-source-projections')) throw new Error('expected source projection write');
        const read = name => readFileSync(new URL(name, import.meta.url), 'utf8').match(/= (\\d+)/u)[1];
        writeFileSync(new URL('../API.md', import.meta.url),
          read('./publicationSpecFirst.mjs') + ' ' + read('./publicationSpecSecond.mjs') + '\\n');
    `;
    const { repo, base, git, commit } = fixture(t, {
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': '',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
      'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
      [first]: 'export const first = 0;\n',
      [second]: 'export const second = 0;\n',
      [output]: '0 0\n',
      [generator]: alreadySupportsWrite ? sourceWriter : "throw new Error('unknown source census write mode');",
    });
    const makePacket = (source, content, census) => {
      git('read-tree', base);
      commit(source, content);
      return commit(output, census);
    };
    const queued = makePacket(first, 'export const first = 1;\n', '1 0\n');
    const refreshed = makePacket(second, 'export const second = 2;\n', '0 2\n');
    const winner = alreadySupportsWrite ? refreshed : commit(generator, sourceWriter);
    writeFileSync(join(repo, output), 'local uncommitted content\n');
    const result = await finalizeFrozenCommit({ repo, candidate: queued }, undefined, async (_, publish) => {
      if (git('rev-parse', 'HEAD') === base) git('update-ref', 'HEAD', winner, base);
      return await publish();
    });

    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(git('rev-parse', 'HEAD^'), winner);
    assert.equal(git('show', `HEAD:${output}`), '1 2');
    assert.equal(readFileSync(join(repo, output), 'utf8'), 'local uncommitted content\n');
  });
}

for (const scenario of ['retained worker', 'local generation', 'SSH disconnected', 'worker disk floor']) {
  const remote = scenario !== 'local generation';
  const infrastructureLoss = scenario === 'SSH disconnected'
    ? { status: 255, diagnostic: 'client_loop: send disconnect: Broken pipe' }
    : scenario === 'worker disk floor'
      ? { status: 75, refusal: { code: 'COMMIT_GATE_DISK_LOW' }, diagnostic: 'publication generator unavailable: COMMIT_GATE_DISK_LOW: fixture' }
      : undefined;
  test(`publication handles a parent move three-queued-writers (${scenario})`, async t => {
    allowFixtureCapture(t);
    const first = 'packages/plugin-sdk/scripts/publicationSpecFirst.mjs';
    const second = 'packages/plugin-sdk/scripts/publicationSpecSecond.mjs';
    const output = 'packages/plugin-sdk/API.md';
    const { repo, base, git, commit } = fixture(t, {
      'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
      'packages/cli-common/registerSourceRuntime.mjs': '',
      'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
      'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
      'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk"}',
      'packages/plugin-sdk/scripts/apiSurfaceCli.mjs': `
        import { readFileSync, writeFileSync } from 'node:fs';
        const read = path => readFileSync(new URL(path, import.meta.url), 'utf8').trim();
        writeFileSync(new URL('../API.md', import.meta.url),
          read('./publicationSpecFirst.mjs') + ' ' + read('./publicationSpecSecond.mjs') + '\\n');
      `,
      [first]: '// first zero\n', [second]: '// second zero\n', [output]: '// first zero // second zero\n',
    });
    const secondPacket = commit('shared.txt', 'second packet\n');
    const secondRef = 'refs/heads/second-packet';
    git('update-ref', secondRef, base);
    git('read-tree', base);
    const candidate = commit(first, '// first changed\n');
    const ref = remote ? 'refs/heads/v0.3' : 'refs/heads/progress-fixture';
    git('update-ref', ref, base);
    const competingParents = [];
    let winner = base;
    for (const value of ['one', 'two', 'three']) {
      git('read-tree', winner);
      commit(second, `// second ${value}\n`);
      commit(output, `// first zero // second ${value}\n`);
      const next = git('commit-tree', git('write-tree'), '-p', winner, '-m', 'Concurrent writer');
      competingParents.push({ parent: winner, next });
      winner = next;
    }
    const generationInputs = [];
    const { renderCommitPublicationOnWorker } = await import('./commitPackageTypecheck.mjs');
    let locked = false;
    let releases = 0;
    const admittedWorkers = [];
    const arrivals = [];
    let waitingPacket;
    let publishedWhileRenderPending;
    const renderFrame = async (tree, { generatedPaths: paths }) => {
      generationInputs.push(git('show', `${tree}:${second}`));
      if (!infrastructureLoss && generationInputs.length === 2) {
        waitingPacket = finalizeFrozenCommit({ repo, candidate: secondPacket, ref: secondRef });
        let timer;
        try {
          publishedWhileRenderPending = await Promise.race([
            waitingPacket.then(result => result.commit === secondPacket),
            new Promise(resolve => { timer = setTimeout(resolve, 2000, false); }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      }
      const generated = await renderRegisteredGeneratedOutputs({ repo, tree, paths });
      return { status: 0, stdout: `HAPPIER_BUNDLED_MANIFEST_PUBLICATION ${JSON.stringify({ generated })}` };
    };
    const transport = {
      ssh: worker => ({ alias: worker, config: '/dev/null' }),
      listRefs: () => '',
      push: () => ({ status: 0 }),
      async dispatch(worker, args, _ssh, _toolingTree, _signal, { request }) {
        assert.equal(locked, false, 'admission stays outside the publication lock');
        assert.equal(releases, admittedWorkers.length, 'old admission must settle before replacement');
        admittedWorkers.push(worker);
        const closed = new AbortController();
        const tree = args.find(arg => arg.startsWith('--tree=')).slice('--tree='.length);
        return {
          ...await renderFrame(tree, request),
          continuation: {
            signal: closed.signal,
            render: ({ tree, request }) => {
              if (infrastructureLoss && admittedWorkers.length === 1
                && generationInputs.length === (scenario === 'SSH disconnected' ? 2 : 1)) {
                assert.equal(locked, scenario === 'SSH disconnected');
                closed.abort();
                return infrastructureLoss;
              }
              return renderFrame(tree, request);
            },
            async close() {
              assert.equal(locked, false, 'the renderer settles after unlocking');
              releases++;
            },
          },
        };
      },
    };
    const { withCommitLock } = await import(lockModule);
    let writerTurns = 0;
    const lock = async (options, run) => {
      writerTurns++;
      const competing = competingParents.shift();
      if (competing) {
        // The older writer already has its prepared commit and wins before us.
        await withCommitLock({ repo, lane: 'COMPETING' }, () =>
          git('update-ref', ref, competing.next, competing.parent));
      }
      return await withCommitLock(options, async () => {
        locked = true;
        try { return await run(); }
        finally { locked = false; }
      });
    };
    const result = await withCommittedCommitGate({ repo, ref }, (gate, verifyTooling, publication) =>
      gate.finalizeFrozenCommit({ repo, candidate, ref, verifyTooling, publication }, undefined, lock,
        request => {
          arrivals.push(request.env.HAPPIER_COMMIT_GATE_ARRIVED_AT);
          return renderCommitPublicationOnWorker({ ...request, transport, env: {
            ...request.env, HAPPIER_COMMIT_TYPECHECK_WORKERS: infrastructureLoss ? 'nl3 linux1' : 'nl3',
          } });
        }));
    if (remote && !infrastructureLoss) {
      assert.equal((await waitingPacket).commit, secondPacket);
      assert.equal(publishedWhileRenderPending, true, 'the second packet publishes while replay rendering is pending');
    }
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(git('rev-parse', `${ref}^`), winner);
    assert.equal(git('show', `${ref}:${output}`), '// first changed // second three');
    assert.equal(writerTurns, remote && scenario !== 'SSH disconnected' ? 3 : 4);
    assert.deepEqual(generationInputs, remote ? ['// second zero', '// second one', '// second three'] : []);
    assert.deepEqual(admittedWorkers, infrastructureLoss ? ['nl3', 'linux1'] : remote ? ['nl3'] : []);
    assert.equal(releases, admittedWorkers.length);
    if (infrastructureLoss) {
      assert.match(arrivals[0] ?? '', /^\d+$/u);
      assert.deepEqual([...new Set(arrivals)], [arrivals[0]], 'publication keeps its original arrival');
    }
  });
}

test('publication reuses replay checks across unrelated parents and checks a renamed imported export', async t => {
  const consumer = 'packages/plugin-sdk/scripts/publicationSpecConsumer.mjs';
  const producer = 'packages/plugin-sdk/scripts/producer.mjs';
  const { repo, base, git, commit } = fixture(t, {
    'packages/plugin-sdk/scripts/apiSurfaceCli.mjs': 'export {};',
    [consumer]: 'export {};\n',
    [producer]: 'export const originalName = 1;\n',
  });
  const candidate = commit(consumer, "export { originalName } from './producer.mjs';\n");
  git('read-tree', base);
  commit('unrelated.txt', 'first concurrent writer');
  const unrelated = git('commit-tree', git('write-tree'), '-p', base, '-m', 'Unrelated writer');
  commit(producer, 'export const renamed = 1;\n');
  const renamed = git('commit-tree', git('write-tree'), '-p', unrelated, '-m', 'Rename an imported export');
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  const log = t.mock.method(console, 'error');
  const parents = [unrelated, renamed];
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_options, run) => {
    const next = parents.shift();
    if (next) git('update-ref', ref, next);
    return await run();
  }, async () => ({ generated: [] }));
  assert.equal(result.gate?.check, 'local import closure', JSON.stringify(result));
  assert.match(result.gate.findings.join('\n'), /originalName/u);
  const checks = log.mock.calls.map(({ arguments: [line] }) => String(line))
    .filter(line => line.includes('"segment":"replay-check"') && line.includes('"check":"local import closure"'))
    .map(line => JSON.parse(line.slice(line.indexOf('\t') + 1)).head);
  assert.deepEqual(checks, [base, renamed]);
});

for (const scenario of ['unrelated commit', 'new importer', 'conflicting edit']) {
  test(`a worker-free writer handles a moved HEAD (${scenario})`, async t => {
    const producer = 'apps/example/producer.mjs';
    const importer = 'apps/example/importer.mjs';
    const { repo, base, git, commit } = fixture(t, { [producer]: 'export const original = 1;\n' });
    const candidate = commit(producer, 'export const replacement = 2;\n');
    git('read-tree', base);
    const parent = scenario === 'new importer'
      ? commit(importer, "export { original } from './producer.mjs';\n")
      : scenario === 'conflicting edit'
        ? commit(producer, 'export const original = 3;\n')
        : commit('apps/example/unrelated.mjs', 'export const unrelated = 4;\n');
    const ref = 'refs/heads/worker-free-writer';
    git('update-ref', ref, base);
    const { withCommitLock } = await import(lockModule);
    let turns = 0;
    let headAtFirstRelease;
    let heldMs;
    const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, (options, run) => {
      if (turns++ === 0) git('update-ref', ref, parent, base);
      return withCommitLock(options, async () => {
        const start = performance.now();
        try {
          return await run();
        } finally {
          if (turns === 1) {
            heldMs = performance.now() - start;
            headAtFirstRelease = git('rev-parse', ref);
          }
        }
      });
    }, () => assert.fail('an app-only packet must never request a publication worker'));

    if (scenario === 'unrelated commit') {
      assert.equal(turns, 1);
      assert.ok(result.commit, JSON.stringify(result));
      assert.equal(headAtFirstRelease, result.commit);
      assert.equal(git('rev-parse', `${result.commit}^`), parent);
      t.diagnostic(`first writer turn held for ${heldMs.toFixed(1)} ms`);
    } else if (scenario === 'new importer') {
      assert.equal(turns, 1);
      assert.equal(result.gate?.check, 'local import closure');
      assert.match(result.gate.findings.join('\n'), /importer\.mjs.*original/u);
      assert.equal(headAtFirstRelease, parent);
    } else {
      assert.ok(turns > 1, 'release the first turn before preparing again');
      assert.equal(result.gate?.check, 'stale_base');
      assert.match(result.gate.findings.join('\n'), /Patch conflicts.*producer\.mjs/u);
      assert.equal(headAtFirstRelease, parent);
    }
  });
}

for (const scenario of ['dirty producer edit', 'committed producer edit', 'committed export removal']) {
  test(`a worker-free writer rechecks a moving shared import in its first turn (${scenario})`, async t => {
    const producer = 'apps/example/shared.mjs';
    const consumer = 'apps/example/journey.mjs';
    const { repo, base, git, commit } = fixture(t, {
      [producer]: 'export const shared = 0;\n',
      [consumer]: 'export const journey = 0;\n',
    });
    const candidate = commit(consumer, "export { shared as journey } from './shared.mjs';\n");
    git('read-tree', base);
    const parent = scenario === 'dirty producer edit'
      ? commit('unrelated.txt', 'current writer\n')
      : commit(producer, `export const ${scenario === 'committed export removal' ? 'renamed' : 'shared'} = 1;\n`);
    git('read-tree', base);
    writeFileSync(join(repo, producer), 'export const shared = 2;\n');
    const ref = 'refs/heads/worker-free-first-turn';
    git('update-ref', ref, base);
    let turns = 0;
    const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_, run) => {
      if (turns++ === 0) {
        git('update-ref', ref, parent, base);
        if (scenario === 'dirty producer edit') writeFileSync(join(repo, producer), 'export const shared = 3;\n');
      }
      return await run();
    }, () => assert.fail('an app-only packet must never request a publication worker'));
    assert.equal(turns, 1, JSON.stringify(result));
    if (scenario === 'committed export removal') {
      assert.equal(result.gate?.check, 'local import closure');
      assert.match(result.gate.findings.join('\n'), /journey\.mjs.*shared/u);
      assert.equal(git('rev-parse', ref), parent);
    } else {
      assert.ok(result.commit, JSON.stringify(result));
      assert.equal(git('rev-parse', `${result.commit}^`), parent);
    }
  });
}

test('a worker-free writer rechecks unchanged reverse importers when a shared export changes', async t => {
  const producer = 'apps/example/primary.mjs';
  const fallback = 'apps/example/fallback.mjs';
  const { repo, base, git, commit } = fixture(t, {
    'apps/example/binding.mjs': 'export const shared = 1;\n',
    [producer]: "export { shared } from './binding.mjs';\n",
    [fallback]: "export { shared } from './binding.mjs';\n",
    'apps/example/barrel.mjs': "export * from './primary.mjs';\nexport * from './fallback.mjs';\n",
    'apps/example/journey.mjs': "export { shared } from './barrel.mjs';\n",
  });
  const candidate = commit(producer, 'export {};\n');
  git('read-tree', base);
  const parent = commit(fallback, 'export {};\n');
  const ref = 'refs/heads/worker-free-reverse';
  git('update-ref', ref, base);
  let turns = 0;
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_, run) => {
    if (turns++ === 0) git('update-ref', ref, parent, base);
    return await run();
  }, () => assert.fail('an app-only packet must never request a publication worker'));
  assert.equal(turns, 1);
  assert.equal(result.gate?.check, 'local import closure', JSON.stringify(result));
  assert.match(result.gate.findings.join('\n'), /journey\.mjs.*shared/u);
  assert.equal(git('rev-parse', ref), parent);
});

test('a queued lockfile is rechecked when archive attributes change', async t => {
  const { repo, base, git, commit } = fixture(t, {
    'package.json': '{"name":"fixture"}\n',
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
  });
  const dependency = 'examples/leaf/package.json';
  const candidate = commit(dependency, '{"name":"leaf"}\n');
  git('read-tree', base);
  const parent = commit('.gitattributes', '/package.json export-ignore\n');
  const ref = 'refs/heads/lockfile-with-archive-attributes';
  git('update-ref', ref, base);
  const nativeSpawnSync = childProcess.spawnSync;
  const pnpm = t.mock.method(childProcess, 'spawnSync', (command, args, options) => {
    if (command !== 'pnpm') return nativeSpawnSync(command, args, options);
    return !existsSync(join(options.cwd, dependency)) || existsSync(join(options.cwd, 'package.json'))
      ? { status: 0 }
      : { status: 1, stdout: '', stderr: 'ERR_PNPM_OUTDATED_LOCKFILE' };
  });
  syncBuiltinESMExports();
  t.after(() => { pnpm.mock.restore(); syncBuiltinESMExports(); });
  let turns = 0;
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_, run) => {
    if (turns++ === 0) git('update-ref', ref, parent, base);
    return await run();
  });
  assert.equal(result.gate?.check, 'lockfile');
  assert.equal(git('rev-parse', ref), parent);
  assert.equal(turns, 2);
});

test('publication rechecks a removed export when the parent adds an importer', async t => {
  const producer = 'packages/plugin-sdk/scripts/publicationSpecProducer.mjs';
  const importer = 'packages/plugin-sdk/scripts/publicationSpecImporter.mjs';
  const { repo, base, git, commit } = fixture(t, { [producer]: 'export const removed = 1;\n' });
  const candidate = commit(producer, 'export {};\n');
  git('read-tree', base);
  const parent = commit(importer, "export { removed } from './publicationSpecProducer.mjs';\n");
  const ref = 'refs/heads/v0.3';
  git('update-ref', ref, base);
  const result = await finalizeFrozenCommit({ repo, candidate, ref }, undefined, async (_options, run) => {
    git('update-ref', ref, parent);
    return await run();
  }, async () => ({ generated: [] }));
  assert.equal(result.gate?.check, 'local import closure', JSON.stringify(result));
  assert.match(result.gate.findings.join('\n'), /publicationSpecImporter.*removed/u);
  assert.equal(git('rev-parse', ref), parent);
});

for (const state of ['retained', 'lost during turn', 'waiting for admission', 'tooling reload',
  'legacy renderer', 'aborted renderer', 'stalled turn', 'yield to waiting writer']) {
  test(`publication has a bounded writer turn using only an admitted worker (${state})`, async t => {
    const source = 'packages/plugin-sdk/scripts/publicationSpecSource.mjs';
    const { repo, base, git, commit } = fixture(t, {
      'packages/plugin-sdk/scripts/apiSurfaceCli.mjs': 'export {};',
      [source]: 'export const value = 0;\n',
    });
    const candidate = commit(source, 'export const value = 1;\n');
    git('read-tree', base);
    const parents = [];
    for (let index = 0; index < 4; index++) {
      commit('shared.txt', String(index));
      parents.push(git('commit-tree', git('write-tree'), '-p', parents.at(-1) ?? base, '-m', 'Competing writer'));
    }
    const ref = 'refs/heads/v0.3';
    git('update-ref', ref, base);
    const terminal = new AbortController();
    const renderStopped = Promise.withResolvers();
    const admission = { signal: terminal.signal, async close() {} };
    let releases = 0;
    const stalledRender = Promise.withResolvers();
    const staleRenderer = {
      signal: state === 'aborted renderer' ? AbortSignal.abort() : undefined,
      async close() {
        assert.equal(locked, false, 'obsolete renderer closes outside the lock');
        releases++;
      },
    };
    const resumed = ['tooling reload', 'legacy renderer', 'aborted renderer', 'yield to waiting writer'].includes(state);
    const publication = resumed ? {
      lostWriterTurns: 2,
      lastPreparationMs: 2000,
      renderer: ['tooling reload', 'yield to waiting writer'].includes(state) ? admission : staleRenderer,
      ...(state === 'yield to waiting writer' ? { lastProgressHead: base } : {}),
    } : {};
    const underLock = [];
    let turns = resumed ? 2 : 0;
    let locked = false;
    let acquisitions = 0;
    const segments = t.mock.method(console, 'error');
    const result = await finalizeFrozenCommit({ repo, candidate, ref, publication }, undefined, async (_options, run) => {
      const competing = state === 'stalled turn' && turns >= 3 ? undefined : parents[turns];
      turns++;
      if (competing) git('update-ref', ref, competing);
      locked = true;
      try { return await run(); }
      finally {
        locked = false;
        if (terminal.signal.aborted) renderStopped.resolve();
      }
    }, async ({ retainedOnly }) => {
      if (state === 'waiting for admission' || !publication.renderer) {
        assert.equal(locked, false, 'initial admission stays outside the lock');
        acquisitions++;
        if (state !== 'waiting for admission') {
          publication.renderer = state === 'stalled turn' && acquisitions === 1 ? {
            signal: terminal.signal,
            async close({ cancel } = {}) {
              assert.equal(locked, false, 'cancel the stalled renderer after releasing the lock');
              assert.equal(cancel, true);
              releases++;
              stalledRender.resolve();
            },
          } : admission;
        }
      }
      if (locked) {
        assert.equal(retainedOnly, true);
        underLock.push(turns);
        if (state === 'lost during turn') {
          terminal.abort();
          await renderStopped.promise;
          throw Object.assign(new Error('retained worker was lost'), { exitCode: 75 });
        }
        if (state === 'stalled turn') {
          let watchdog;
          try {
            await Promise.race([stalledRender.promise, new Promise((_, reject) => {
              watchdog = setTimeout(() => reject(new Error('publication lock did not release a stalled turn')), 5000);
            })]);
          } finally {
            clearTimeout(watchdog);
          }
          throw new Error('stalled render cancelled');
        }
      }
      return { generated: [] };
    }).catch(error => ({ error }));
    const expectedTurn = ['legacy renderer', 'aborted renderer', 'yield to waiting writer'].includes(state) ? 4 : 3;
    assert.deepEqual(underLock, state === 'waiting for admission' ? [] : [expectedTurn]);
    assert.equal(acquisitions, state === 'waiting for admission' ? 5 : ['tooling reload', 'yield to waiting writer'].includes(state) ? 0
      : state === 'stalled turn' ? 2 : 1);
    if (['legacy renderer', 'aborted renderer', 'stalled turn'].includes(state)) assert.equal(releases, 1);
    if (state === 'stalled turn') {
      const elapsed = segments.mock.calls.map(({ arguments: [line] }) => String(line))
        .filter(line => line.includes('"segment":"progress-turn"'))
        .map(line => JSON.parse(line.slice(line.indexOf('\t') + 1)));
      assert.equal(elapsed.length, 1);
      assert.equal(elapsed[0].reason, 'preparation-budget-exceeded');
      assert.ok(elapsed[0].elapsedMs >= elapsed[0].budgetMs);
    }
    assert.equal(locked, false);
    if (state === 'lost during turn') {
      assert.equal(result.gate?.reason?.code, 'publication_worker_lost', JSON.stringify(result));
      assert.equal(git('rev-parse', ref), parents[2]);
    } else {
      assert.ok(result.commit, JSON.stringify(result));
      assert.equal(git('rev-parse', `${ref}^`), state === 'waiting for admission' || expectedTurn === 4 ? parents[3] : parents[2]);
    }
  });
}

test('publication validates a bundled manifest against replayed transitive workspace inputs', async t => {
  // The tiny committed fixture exercises Git and generation, independent of
  // the developer worker's production scratch-space admission threshold.
  allowFixtureCapture(t);
  const input = 'packages/database-protocol/src/actionIds.ts';
  const companion = 'packages/protocol/src/actionNames.ts';
  const asset = 'apps/cli/assets/bundled-plugin-manifests/klipy.json';
  const codec = 'apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
  const failureWriter = new URL('./bundledPluginPublicationFailure.mjs', import.meta.url).href;
  const render = id => renderIndexedBundledDeclaration({
    summary: { v: 1, manifest: {}, inputHintsByActionId: {},
      declarationDigest: id, canonicalDeclarationDigest: id },
    inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
  });
  const { repo, git, base, commit } = fixture(t, {
    'apps/cli/package.json': '{"name":"@fixture/cli","dependencies":{"@happier-dev/protocol":"workspace:*"}}',
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': 'export {};',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/database-protocol/package.json': '{"name":"@happier-dev/database-protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/plugins/klipy/package.json': '{"name":"@happier-dev/plugins-klipy","dependencies":{"@happier-dev/database-protocol":"workspace:*"}}',
    'packages/plugins/klipy/src/manifest.ts': 'export {};',
    [codec]: readFileSync(new URL('../../' + codec, import.meta.url)),
    [input]: 'export const id = "old";\n',
    [companion]: 'export const name = "initial";\n',
    [asset]: render('old-initial'),
    'apps/cli/scripts/build-owned/generateBundledPluginEntries.ts': `
      import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
      import { dirname, join } from 'node:path';
      import { writeBundledPluginPublicationFailures } from ${JSON.stringify(failureWriter)};
      const output = process.argv[process.argv.indexOf('--daemon-output-root') + 1];
      const read = path => readFileSync(path, 'utf8').split('"')[1];
      const id = read(${JSON.stringify(input)}) + '-' + read(${JSON.stringify(companion)});
      if (id === 'revised-initial') {
        writeBundledPluginPublicationFailures(output, [{
          packageName: '@happier-dev/plugins-klipy', pluginId: 'happier.klipy',
          diagnostic: { code: 'plugin_manifest_invalid', message: 'Unrecognized key packageContent' },
        }]);
      } else {
        const asset = join(output, ${JSON.stringify(asset)});
        mkdirSync(dirname(asset), { recursive: true });
        writeFileSync(asset, ${JSON.stringify(render('revised-newer'))});
        writeBundledPluginPublicationFailures(output, []);
      }
    `,
  });
  const candidate = commit(input, 'export const id = "revised";\n');
  git('read-tree', base);
  const unrelated = commit('shared.txt', 'unrelated newer commit\n');
  git('read-tree', base);
  const winner = commit(companion, 'export const name = "newer";\n');
  writeFileSync(join(repo, input), 'export const id = "dirty";\n');
  git('update-ref', 'HEAD', unrelated, base);
  const invalid = await finalizeFrozenCommit({ repo, candidate, dry: true });
  assert.equal(invalid.gate.check, 'bundled manifest generation');
  assert.match(invalid.gate.findings.join('\n'), /Unrecognized key packageContent/u);
  assert.equal(git('rev-parse', 'HEAD'), unrelated);
  git('update-ref', 'HEAD', winner, unrelated);
  const replay = await finalizeFrozenCommit({ repo, candidate, dry: true });
  assert.ok(replay.commit, JSON.stringify(replay));
  assert.equal(git('show', `${replay.tree}:${asset}`), render('revised-newer').trim());
  git('update-ref', 'HEAD', base, winner);
  let publicationTurns = 0;
  const result = await finalizeFrozenCommit({ repo, candidate }, undefined, async (_, publish) => {
    publicationTurns += 1;
    if (git('rev-parse', 'HEAD') === base) git('update-ref', 'HEAD', winner, base);
    return await publish();
  });
  assert.ok(result.commit, JSON.stringify(result));
  assert.equal(publicationTurns, 2, 'the stale render is discarded before publishing the replacement');
  assert.equal(git('rev-parse', 'HEAD^'), winner);
  assert.equal(git('show', `HEAD:${asset}`), render('revised-newer').trim());
  assert.equal(readFileSync(join(repo, input), 'utf8'), 'export const id = "dirty";\n');
});

test('publication leaves gate-owned projections fresh after an Action edit on the published tip', async t => {
  allowFixtureCapture(t);
  const actions = 'packages/protocol/src/actions/specs/fixture.ts';
  const output = 'packages/protocol/src/tools/autoApprovedNames.generated.ts';
  const map = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
  const website = 'apps/website/src/r11/generated/actions-catalog-entries.js';
  const workflow = 'apps/website/src/r11/generated/workflow-starters.js';
  const protocol = 'packages/protocol/src/plugins/ui/hostProvidedProtocolSubpaths.generated.ts';
  const toolchain = 'packages/plugin-sdk/src/ui/build/publicToolchainCompatibility.generated.ts';
  const census = 'packages/plugin-sdk/API.md';
  const browser = 'packages/plugin-sdk/src/index.browser.ts';
  const workflowInput = 'packages/protocol/src/workflows/builtins/fixture.ts';
  const toolchainInput = 'packages/protocol/src/plugins/publicToolchainFactsV1.ts';
  const sdkInput = 'packages/plugin-sdk/src/fixture.ts';
  const companion = 'packages/protocol/src/actions/specs/companion.ts';
  const ancestor = 'export const extra = [];\n';
  const winnerInput = 'export const extra = ["fixture.latest"];\n';
  const original = 'export const names = ["fixture.read"];\n';
  const updated = 'export const names = ["fixture.read", "fixture.add"];\n';
  // These subprocess fixtures implement each generator's real write/check mode.
  const generator = ({ outputs, command, report }) => `
    import { readFileSync, writeFileSync } from 'node:fs';
    const fromRoot = path => new URL('../../../' + path, import.meta.url);
    const value = readFileSync(fromRoot(${JSON.stringify(actions)}), 'utf8')
      + readFileSync(fromRoot(${JSON.stringify(companion)}), 'utf8');
    const outputs = ${JSON.stringify(outputs)};
    if (${command ? `process.argv.includes(${JSON.stringify(command)})` : '!process.argv.includes("--check")'}) {
      for (const path of outputs) writeFileSync(fromRoot(path), value);
    } else if (outputs.some(path => readFileSync(fromRoot(path), 'utf8') !== value)) {
      console.error(${report});
      process.exitCode = 1;
    }
  `;
  const sdkDrift = outputs => JSON.stringify('SdkGeneratedOutputDriftError: '
    + outputs.map(path => Buffer.from(path).toString('hex')).join(','));
  const { repo, git, commit } = fixture(t, {
    'packages/cli-common/package.json': '{"name":"@happier-dev/cli-common"}',
    'packages/cli-common/registerSourceRuntime.mjs': '',
    'packages/protocol/package.json': '{"name":"@happier-dev/protocol"}',
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs': 'export function writeEmbeddedFeaturePolicies() {}',
    'packages/plugin-sdk/package.json': '{"name":"@happier-dev/plugin-sdk","dependencies":{"@happier-dev/protocol":"workspace:*"}}',
    [actions]: original,
    [companion]: ancestor,
    [output]: original,
    [map]: original,
    [website]: original,
    [workflow]: original,
    [protocol]: original,
    [toolchain]: original,
    [census]: original,
    [browser]: original,
    [workflowInput]: original,
    [toolchainInput]: original,
    [sdkInput]: original,
    'apps/website/package.json': '{"name":"@happier-dev/website"}',
    'apps/website/scripts/generate-actions-catalog.mjs': generator({
      outputs: [website],
      report: JSON.stringify('Stale generated website data: src/r11/generated/actions-catalog-entries.js. Run `pnpm run generate:actions`.'),
    }),
    'apps/website/scripts/generate-workflow-starters.mjs': generator({
      outputs: [workflow],
      report: JSON.stringify('Stale generated workflow starter files: workflow-starters.js. Re-run the generator.'),
    }),
    'packages/plugin-sdk/scripts/apiSurfaceCli.mjs': generator({
      outputs: [census, browser], command: '--write-source-projections', report: sdkDrift([census, browser]),
    }),
    'packages/plugin-sdk/scripts/generatePublicToolchainCompatibility.mjs': generator({
      outputs: [toolchain], command: '--write-source-output', report: sdkDrift([toolchain]),
    }),
    'packages/protocol/scripts/generate-exports.mjs': generator({
      outputs: [protocol], command: '--write',
      report: JSON.stringify('Protocol exports are stale (package.json exports or the generated Plugin UI host modules). Run pnpm --filter @happier-dev/protocol generate:exports.'),
    }),
    'packages/protocol/scripts/hostProvidedModules.mjs': `
      export const HOST_PROVIDED_SUBPATHS_FILE = ${JSON.stringify(protocol.slice('packages/protocol/'.length))};
      export const HOST_PROVIDED_MODULES_FILE = 'src/plugins/ui/hostProvidedProtocolModules.generated.ts';
      export const HOST_PROVIDED_MODULE_LOADERS_FILE = 'src/plugins/ui/hostProvidedProtocolModuleLoaders.generated.ts';
    `,
    'packages/plugin-sdk/scripts/generateActionTypeMap.mjs': `
      import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
      import { dirname } from 'node:path';
      import { fileURLToPath } from 'node:url';
      const file = path => fileURLToPath(new URL('../../../' + path, import.meta.url));
      const source = readFileSync(file(${JSON.stringify(actions)}), 'utf8')
        + readFileSync(file(${JSON.stringify(companion)}), 'utf8');
      if (process.argv.includes('--write')) {
        const paths = [file(${JSON.stringify(output)}), file(${JSON.stringify(map)})];
        for (const path of paths) writeFileSync(path, source);
        const cache = file('packages/plugin-sdk/node_modules/.cache/happier-action-type-map.json');
        mkdirSync(dirname(cache), { recursive: true });
        writeFileSync(cache, JSON.stringify({ version: 1, outputPath: paths[1], outputDigests: paths.map(path => [path, 'fixture']) }));
      } else if (source !== readFileSync(file(${JSON.stringify(output)}), 'utf8')) {
        console.error('ActionDtoDriftError: is stale ' + Buffer.from('${output}').toString('hex'));
        process.exitCode = 1;
      }
    `,
  });
  git('update-index', '--chmod=+x', website);
  git('commit', '-qm', 'website catalog is executable');
  const base = git('rev-parse', 'HEAD');
  for (const withFixedOutput of [false, true]) {
    git('read-tree', base);
    commit(toolchainInput, updated);
    commit(workflowInput, updated);
    commit(sdkInput, updated);
    const authored = commit(actions, updated);
    const queued = withFixedOutput ? commit(output, updated + ancestor) : authored;
    git('read-tree', base);
    commit(companion, winnerInput);
    const winner = commit(output, original + winnerInput);
    let publicationTurns = 0;
    const result = await finalizeFrozenCommit({ repo, candidate: queued }, undefined, async (_, publish) => {
      publicationTurns += 1;
      git('update-ref', 'HEAD', winner);
      return await publish();
    });
    assert.ok(result.commit, JSON.stringify(result));
    assert.equal(publicationTurns, 2);
    assert.equal(git('rev-parse', 'HEAD^'), winner);
    assert.equal(git('show', `HEAD:${output}`), (updated + winnerInput).trim());
    assert.equal(git('show', `HEAD:${map}`), (updated + winnerInput).trim());
    for (const path of [workflow, protocol, toolchain, census, browser]) {
      assert.equal(git('show', `HEAD:${path}`), (updated + winnerInput).trim(), path);
    }
    assert.equal(git('show', `HEAD:${website}`), original.trim());
    assert.match(git('ls-tree', 'HEAD', '--', website), /^100755 blob /u);
    const paths = git('diff', '--name-only', 'HEAD^', 'HEAD').split('\n');
    assert.deepEqual(await checkCommitGeneratedOutputFreshness({
      repo, tree: result.tree, paths, env: process.env,
    }), [website]);
  }
});

test('a queued migration checks the new parent for a timestamp collision', t => {
  const { base, git, migration, commit, publish } = fixture(t);
  const original = '20261208110000_first';
  const next = '20261208110100';
  const candidate = commit(migration.replace(original, next + '_candidate'), 'SELECT 2;\n');
  git('read-tree', base);
  const winner = commit(migration.replace(original, next + '_winner'), 'SELECT 3;\n');
  git('update-ref', 'HEAD', winner, base);
  const result = publish(candidate);
  assert.equal(result.status, 10, result.stdout + result.stderr);
  assert.match(result.stderr, /duplicate migration timestamp/);
  assert.equal(git('rev-parse', 'HEAD'), winner);
});

test('the v0.3 publisher requires a Lane trailer', t => {
  const { git, base, commit, publish } = fixture(t);
  git('update-ref', 'refs/heads/v0.3', base);
  const result = publish(commit('lane.txt', 'selected\n', 'missing trailer'), 'refs/heads/v0.3');
  assert.equal(result.status, 10, result.stdout + result.stderr);
  assert.match(result.stderr, /Lane:/);
  assert.equal(git('rev-parse', 'refs/heads/v0.3'), base);
});

test('a writer supervised before cutover can complete its existing packet', { timeout: 10_000 }, async t => {
  const { repo, git, commit } = fixture(t);
  const candidate = commit('queued.txt', 'selected\n');
  const intent = join(repo, '.git', 'legacy-intent');
  const child = fork(gate, ['--writer-attempt'], { cwd: repo, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  const messages = [];
  child.on('message', message => messages.push(message));
  child.send({ request: { repo, candidate, ref: 'refs/heads/main' }, intent });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
  assert.deepEqual(messages[0], { attached: true });
  assert.equal(messages[1].result.commit, candidate);
  assert.equal(JSON.parse(readFileSync(intent, 'utf8')).commit, candidate);
  assert.equal(git('rev-parse', 'HEAD'), candidate);
});


test('publication refuses a multi-file pnpm patch with a missing Git file header', t => {
  const { base, git, commit, publish } = fixture(t);
  const candidate = commit('patches/vendor.patch', [
    'diff --git a/first.js b/first.js',
    '--- a/first.js',
    '+++ b/first.js',
    '@@ -1 +1 @@',
    '-original',
    '+changed',
    '--- a/second.js',
    '+++ b/second.js',
    '@@ -1 +1 @@',
    '-original',
    '+changed',
    '',
  ].join('\n'));
  const result = publish(candidate);
  assert.equal(result.status, 10, result.stdout + result.stderr);
  assert.match(result.stderr, /patches\/vendor\.patch.*diff --git/);
  assert.equal(git('rev-parse', 'HEAD'), base);
});

test('publication accepts a single plain patch and Git file headers outside patch hunks', async t => {
  const patch = [
    '--- a/first.js',
    '+++ b/first.js',
    '@@ -1 +1 @@',
    '--- old code',
    '+++ new code',
    '',
  ].join('\n');
  await t.test('single plain patch', t => {
    const { commit, publish } = fixture(t);
    const result = publish(commit('patches/vendor.patch', patch));
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
  await t.test('multiple Git file sections', t => {
    const { commit, publish } = fixture(t);
    const bytes = 'diff --git a/first.js b/first.js\n' + patch
      + 'diff --git a/second.js b/second.js\nold mode 100644\nnew mode 100755\n';
    const result = publish(commit('patches/vendor.patch', bytes));
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
});

test('a queued lockfile cannot add an importer whose manifest the new parent removed', t => {
  const { repo, git } = fixture(t);
  mkdirSync(join(repo, 'packages', 'leaf'), { recursive: true });
  writeFileSync(join(repo, 'package.json'), '{}\n');
  writeFileSync(join(repo, 'packages', 'leaf', 'package.json'), '{"name":"leaf"}\n');
  writeFileSync(join(repo, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n');
  git('add', '--all');
  git('commit', '-qm', 'manifest workspace');
  const base = git('rev-parse', 'HEAD');
  const lock = 'pnpm-lock.yaml';
  writeFileSync(join(repo, lock), "lockfileVersion: '9.0'\n\nimporters:\n  .: {}\n  packages/leaf:\n    dependencies: {}\n");
  git('add', lock);
  const candidate = git('commit-tree', git('write-tree'), '-p', base, '-m', 'add pnpm lockfile');
  git('read-tree', base);
  git('rm', 'packages/leaf/package.json');
  git('commit', '-qm', 'remove leaf');
  const head = git('rev-parse', 'HEAD');
  const result = runPublisher(repo, candidate);
  assert.equal(result.status, 10, result.stdout + result.stderr);
  assert.match(result.stderr, /lockfile importer without a tracked package.json/);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('a killed writer can rerun after another packet publishes and repair the shared index', {
  timeout: 15_000, skip: process.platform === 'win32',
}, t => {
  const { repo, git, base, commit } = fixture(t);
  const candidate = commit('shared.txt', 'selected\n');
  git('read-tree', base);
  const later = commit('later.txt', 'later\n');
  git('read-tree', base);
  const gitBin = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const bin = join(repo, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh
if [ "$1" = update-ref ]; then
  kill -KILL "$PPID"
  exit 1
fi
exec "$FIXTURE_GIT" "$@"
`, { mode: 0o755 });
  const killed = runPublisher(repo, candidate, 'refs/heads/main', {
    ...process.env, PATH: bin + delimiter + process.env.PATH, FIXTURE_GIT: gitBin,
  });
  assert.equal(killed.signal, 'SIGKILL', killed.stdout + killed.stderr);
  assert.equal(git('rev-parse', 'HEAD'), base);

  const first = runPublisher(repo, later);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  const published = runPublisher(repo, candidate);
  assert.equal(published.status, 0, published.stdout + published.stderr);
  assert.equal(git('rev-parse', 'HEAD^'), later);
  assert.equal(git('show', 'HEAD:shared.txt'), 'selected');
  assert.equal(git('show', 'HEAD:later.txt'), 'later');
  assert.equal(git('diff', '--cached', '--name-only'), '');
});

test('a publisher killed just after CAS leaves an actionable index recovery command', {
  skip: process.platform === 'win32',
}, t => {
  const { repo, git, base, commit } = fixture(t);
  const candidate = commit('shared.txt', 'selected\n');
  git('read-tree', base);
  const gitBin = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const bin = join(repo, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh
if [ "$1" = update-ref ]; then
  "$FIXTURE_GIT" "$@" || exit $?
  kill -KILL "$PPID"
  exit 0
fi
exec "$FIXTURE_GIT" "$@"
`, { mode: 0o755 });
  const result = runPublisher(repo, candidate, 'refs/heads/main', {
    ...process.env, PATH: bin + delimiter + process.env.PATH, FIXTURE_GIT: gitBin,
  });
  assert.equal(result.signal, 'SIGKILL', result.stdout + result.stderr);
  assert.equal(git('rev-parse', 'HEAD'), candidate);
  assert.equal(git('show', ':shared.txt'), 'original');
  assert.ok(result.stderr.includes('node scripts/git/commitFromPrivateIndex.mjs --sync-commit ' + candidate), result.stderr);
  execFileSync(process.execPath, [privateIndex, '--sync-commit', candidate], { cwd: repo });
  assert.equal(git('diff', '--cached', '--name-only'), '');
});

test('the shell writer rejects board files in patches and whole-file entries', t => {
  const { repo, git, base, commit } = fixture(t);
  const name = '.project/fixture.md';
  const candidate = commit(name, 'board coordination\n');
  git('read-tree', base);
  writeFileSync(join(repo, 'packet'), git('diff', '--full-index', base, candidate) + '\n');
  writeFileSync(join(repo, 'message'), 'fix: board fixture\n');
  writeFileSync(join(repo, 'whole-files'), name + '\n');
  for (const args of [['-', 'packet'], ['whole-files']]) {
    const result = spawnSync('bash', [wrapper, 'message', ...args], { cwd: repo, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /Never stage \.project paths/);
    assert.equal(git('rev-parse', 'HEAD'), base);
  }
});

test('the authorized partial writer reconciles exact dependency preimages and preserves foreign work', t => {
  const clean = 'patches/retired.patch';
  const dirty = 'patches/active.patch';
  const stagedOnly = 'patches/staged.patch';
  const cleanBytes = 'retired dependency patch\n';
  const dirtyBytes = 'active dependency patch\n';
  const stagedOnlyBytes = 'staged dependency patch\n';
  const { repo, git, base } = fixture(t, {
    [clean]: cleanBytes,
    [dirty]: dirtyBytes,
    [stagedOnly]: stagedOnlyBytes,
  });
  const paths = [clean, dirty, stagedOnly];
  for (const name of paths) rmSync(join(repo, name));
  const packet = git('diff', '--full-index', '--binary', base, '--', ...paths);
  writeFileSync(join(repo, 'packet'), packet + '\n');
  writeFileSync(join(repo, 'message'), 'fix: remove retired dependency patches\n');
  writeFileSync(join(repo, clean), cleanBytes);
  writeFileSync(join(repo, dirty), dirtyBytes + 'foreign disk change\n');
  writeFileSync(join(repo, stagedOnly), 'foreign staged patch\n');
  git('add', '--', stagedOnly);
  const staged = git('ls-files', '--stage', '--', stagedOnly);
  writeFileSync(join(repo, stagedOnly), stagedOnlyBytes);

  const result = spawnSync('bash', [wrapper, 'message', '-', 'packet'], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, P03_CP_EXACT_PREIMAGE: '1', P03_COMMIT_KICK: 'true' },
  });

  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(git('ls-tree', 'HEAD', '--', ...paths), '');
  assert.equal(existsSync(join(repo, clean)), false);
  assert.equal(readFileSync(join(repo, dirty), 'utf8'), dirtyBytes + 'foreign disk change\n');
  assert.equal(readFileSync(join(repo, stagedOnly), 'utf8'), stagedOnlyBytes);
  assert.equal(git('ls-files', '--stage', '--', stagedOnly), staged);
  assert.match(result.stderr, /unproven-preimage/);
});

test('an exclusive holder is visible and a blocked writer reports its wait once', {
  timeout: 10_000, skip: process.platform === 'win32' || spawnSync('flock', ['--version']).status !== 0,
}, async t => {
  const { repo } = fixture(t);
  const code = `
    import { withCommitLock } from '${lockModule}';
    await withCommitLock({ repo: process.cwd(), lane: process.argv[1] }, async () => {
      process.send('locked');
      if (process.argv[1] === 'HOLDER') await new Promise(resolve => process.once('message', resolve));
      process.disconnect();
    });
  `;
  const start = lane => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code, lane], {
      cwd: repo, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
    return child;
  };
  const holder = start('HOLDER');
  await once(holder, 'message');
  const marker = join(repo, '.git', 'p03-commit-partial.lock.holder');
  const details = JSON.parse(readFileSync(marker, 'utf8'));
  assert.equal(details.pid, holder.pid);
  assert.equal(details.lane, 'HOLDER');
  assert.ok(Number.isFinite(Date.parse(details.startedAt)));

  const waiter = start('WAITER');
  const closed = once(waiter, 'close');
  let output = '';
  await new Promise(resolve => {
    waiter.stderr.setEncoding('utf8').on('data', chunk => {
      output += chunk;
      if (output.includes('Waiting for commit publication lock')) resolve();
    });
  });
  assert.match(output, /HOLDER/);
  holder.send('release');
  assert.equal((await closed)[0], 0);
  assert.equal(output.match(/Waiting for commit publication lock/g)?.length, 1);
  assert.equal(existsSync(marker), false);
});

test('a generated packet waits for worker admission outside the publication lock', async t => {
  for (const dependencyChange of [false, true]) await t.test(dependencyChange ? 'dependency inputs moved' : 'source tip moved', async t => {
    const entry = 'packages/plugin-sdk/scripts/generateActionTypeMap.mjs';
    const source = 'packages/protocol/src/actions/specs/fixture.ts';
    const output = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
    const { repo, git, base, commit } = fixture(t, {
      [entry]: 'export {};',
      [source]: 'export const action = "before";\n',
      [output]: 'export const published = "before";\n',
    });
    git('update-ref', 'refs/heads/v0.3', base);
    git('symbolic-ref', 'HEAD', 'refs/heads/v0.3');
    const candidate = commit(source, 'export const action = "added";\n');
    git('read-tree', base);
    const contender = dependencyChange
      ? commit('pnpm-workspace.yaml', 'packages: []\n')
      : commit('shared.txt', 'advanced while queued\n');
    const { promise: queued, resolve: markQueued } = Promise.withResolvers();
    const { promise: admitted, resolve: admit } = Promise.withResolvers();
    const { withCommitLock } = await import('./commitWriterLock.mjs');
    let turns = 0;
    const workerTrees = [];
    let admissionStarted = false;
    const pending = finalizeFrozenCommit({ repo, candidate }, undefined, (options, run) => {
      assert.equal(admissionStarted, true, 'worker admission must start before publication');
      turns += 1;
      return withCommitLock(options, run);
    }, async ({ tree, toolingTree, generatedPaths }) => {
      workerTrees.push(toolingTree);
      admissionStarted = true;
      markQueued();
      await admitted;
      assert.ok(generatedPaths?.includes(source), 'a single exact tree accompanies each admitted render');
      assert.equal(existsSync(join(repo, '.git', 'p03-commit-partial.lock.holder')), false);
      assert.equal(git('show', `${tree}:${source}`), 'export const action = "added";');
      const movedPath = dependencyChange ? 'pnpm-workspace.yaml' : 'shared.txt';
      if (workerTrees.length === 2) {
        assert.equal(git('show', `${tree}:${movedPath}`), dependencyChange ? 'packages: []' : 'advanced while queued');
      }
      return { generated: [[output, { mode: '100644', content: Buffer.from('export const published = "added";\n').toString('base64') }]] };
    });
    const observed = await Promise.race([queued.then(() => 'queued'), pending.then(() => 'settled', () => 'failed')]);
    assert.equal(observed, 'queued', 'worker admission must start before publication');
    try {
      assert.equal(turns, 0);
      if (dependencyChange) git('update-ref', 'HEAD', contender, base);
      else {
        const advance = await finalizeFrozenCommit({ repo, candidate: contender });
        assert.equal(advance.commit, contender);
      }
    } finally {
      admit();
    }
    const result = await pending;
    assert.equal(turns, 2);
    assert.deepEqual(workerTrees, [base, contender].map(ref => git('rev-parse', `${ref}^{tree}`)));
    assert.equal(result.head, contender);
    assert.equal(git('show', `HEAD:${output}`), 'export const published = "added";');
  });
});
