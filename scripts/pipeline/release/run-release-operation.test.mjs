import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { evaluate } from '../../release/releaseConditionsTestkit.mjs';
import { admitRelease } from './admit-release.mjs';
import { planGraph, RELEASE_NODES, resolveReleaseGraphProducts } from './release-graph.mjs';
import { runRelease } from './release-runner.mjs';
import { createReleaseNodeExecutor } from './release-node.mjs';
import { resolveReleaseResume } from './resolve-release-resume.mjs';
import { admitHostedNodes, hostedNodeRequestFromEnvironment, hostedRunIdentity, hostedReleaseRequestFromEnvironment, materialize, projectHostedReleaseNodeInputs, runHostedNodes, runReleaseOperation, writeHostedReleaseStatus } from './run-release-operation.mjs';
import { signingDependencyProfile } from './install-signing-dependencies.mjs';
import { prepareHostedRelease } from './prepare-hosted-release.mjs';
import { DEFAULT_RELEASE_CI_LANES, requiredReleaseCiLanes } from './verify-existing-ci.mjs';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const hotfixCoreLanes = requiredReleaseCiLanes('hotfix')
  .filter(id => !['ci_plan', 'trusted_ref_guard', 'release-contracts'].includes(id));

async function installDarwinCopyFixture(dir) {
  if (process.platform === 'darwin') return;
  // Fixtures emulate Darwin placement. Use this host's recursive, symlink-preserving copy.
  const cp = execFileSync('sh', ['-c', 'command -v cp'], { encoding: 'utf8' }).trim();
  await writeFile(join(dir, 'cp'), `#!/bin/sh
[ "$1" = "-Rc" ] || exit 91
shift
exec "${cp}" -R "$@"
`, { mode: 0o755 });
}

test('ready local builds get private installed checkouts and hosted builds reuse one checkout', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-candidate-isolation-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'source');
  await mkdir(root);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  const builds = [['server', 'publish-server-runtime'], ['ui-web', 'build-ui-web-bundle']];
  const nodes = builds.map(([product]) => `${product}:build`);
  const installLog = join(dir, 'installs');
  const fixtureDir = join(dir, 'probe');
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const previousPath = process.env.PATH;
  t.after(() => { process.env.PATH = previousPath; });
  process.env.PATH = `${dir}:${previousPath}`;

  // Model Yarn Classic's POSIX workspace and executable links at the installer boundary.
  await writeFile(join(dir, 'corepack'), `#!/usr/bin/env node
const { appendFileSync, mkdirSync, symlinkSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
if (process.argv[3] !== 'install') process.exit(0);
appendFileSync(${JSON.stringify(installLog)}, process.cwd() + '\\n');
mkdirSync('node_modules/.bin', { recursive: true });
symlinkSync('../apps/ui', 'node_modules/fixture-workspace');
writeFileSync('apps/ui/fixture-bin', 'installed');
symlinkSync('../fixture-workspace/fixture-bin', 'node_modules/.bin/fixture-bin');
mkdirSync('apps/ui/node_modules/react', { recursive: true });
symlinkSync(join(process.cwd(), 'apps/ui/node_modules/react'), 'node_modules/react');
`, { mode: 0o755 });
  for (const command of ['gh', 'security']) {
    await writeFile(join(dir, command), '#!/bin/sh\nexit 92\n', { mode: 0o755 });
  }
  await installDarwinCopyFixture(dir);
  git('init', '-b', 'dev');
  for (const path of ['apps/server/package.json', 'packages/relay-server/package.json', 'apps/ui/package.json']) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, '{"version":"1.2.3"}');
  }
  const scripts = join(root, 'scripts/pipeline/release');
  await mkdir(scripts, { recursive: true });
  for (const [product, script] of builds) {
    await writeFile(join(scripts, `${script}.mjs`), `
      import assert from 'node:assert/strict';
      import { execFileSync } from 'node:child_process';
      import { existsSync } from 'node:fs';
      import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
      import { join } from 'node:path';
      import { setTimeout } from 'node:timers/promises';
      const fixtureDir = ${JSON.stringify(fixtureDir)};
      const product = ${JSON.stringify(product)};
      const mode = await readFile(join(fixtureDir, 'mode'), 'utf8');
      const writePath = 'node_modules/react/collision';
      assert.equal(await readFile('node_modules/.bin/fixture-bin', 'utf8'), 'installed');
      assert.equal(await realpath('node_modules/.bin/fixture-bin'), join(await realpath('.'), 'apps/ui/fixture-bin'));
      await writeFile(join(fixtureDir, product), '');
      const deadline = Date.now() + 10000;
      while (!['server', 'ui-web'].every((name) => existsSync(join(fixtureDir, name)))) {
        assert.ok(Date.now() < deadline, 'both ready children must overlap');
        await setTimeout(10);
      }
      if (mode === 'fail' && product === 'server') process.exit(71);
      if (mode !== 'hosted') await writeFile(writePath, product, { flag: 'wx' });
      const assets = join('dist/release-assets', product);
      await mkdir(assets, { recursive: true });
      await writeFile(join(assets, 'fixture.tar.gz'), JSON.stringify({
        root: process.cwd(), sha: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        value: mode === 'hosted' ? product : await readFile(writePath, 'utf8'),
      }));
    `);
  }
  git('add', '.');
  git('commit', '-m', 'fixture candidate');
  const sha = git('rev-parse', 'HEAD');
  const request = { repository: 'fixture/release', environment: 'dev', profile: 'fast', ciRunId: '23',
    operationId: 'rel_candidate_fixture', sourceSha: sha, controlSha: sha,
    versions: { server: '1.2.3-dev.1', 'ui-web': '1.2.3-dev.1' } };
  for (const mode of ['hosted', 'local', 'fail']) {
    await t.test(mode, async () => {
      await rm(fixtureDir, { recursive: true, force: true });
      await mkdir(fixtureDir);
      await writeFile(join(fixtureDir, 'mode'), mode);
      await writeFile(installLog, '');
      const operationDir = join(dir, mode);
      if (mode === 'hosted') {
        const requestFile = join(dir, 'hosted-request.json');
        await writeFile(requestFile, JSON.stringify({ ...request, nodes, upstream: {} }));
        await runHostedNodes({ repoRoot: root, requestFile, operationDir });
      } else {
        // An earlier run of this operation was killed before it could clean up.
        const killed = '00000000-0000-4000-8000-000000000000';
        for (const name of [`candidate-${killed}`, `control-${killed}`, `ota-control-${killed}`, 'artifacts/kept']) {
          await mkdir(join(operationDir, name), { recursive: true });
        }
        await writeFile(join(operationDir, `control-${killed}.tar`), 'archive');
        Object.defineProperty(process, 'platform', { value: 'darwin' });
        try {
          const run = runReleaseOperation(request, { repoRoot: root, mode: 'local', operationDir, admittedNodeIds: nodes });
          if (mode === 'fail') await assert.rejects(run, /exit 71/u);
          else assert.equal((await run).terminal, 'complete');
        } finally {
          Object.defineProperty(process, 'platform', platform);
        }
      }

      const installed = (await readFile(installLog, 'utf8')).trim().split('\n');
      assert.equal(installed.length, 1, 'one candidate installation per operation');
      const roots = [];
      for (const [product] of builds) {
        if (mode === 'fail' && product === 'server') continue;
        const artifact = join(operationDir, mode === 'hosted' ? 'results' : 'artifacts',
          `release-node-${product}-build`, 'fixture.tar.gz');
        const result = JSON.parse(await readFile(artifact, 'utf8'));
        assert.equal(result.value, product);
        assert.equal(result.sha, sha);
        roots.push(result.root);
      }
      if (mode === 'hosted') {
        assert.deepEqual(roots, [installed[0], installed[0]]);
      } else {
        assert.equal(new Set(roots).size, roots.length, 'each successful build sees a different checkout');
        assert.ok(roots.every((path) => path !== installed[0]), 'the install base cannot be a build root');
        assert.deepEqual((await readdir(operationDir)).sort(), ['artifacts', 'release-status.json'],
          'a finished local run keeps its results and removes every source checkout');
        assert.ok(existsSync(join(operationDir, 'artifacts/kept')));
      }
    });
  }
});

test('materialize reads the exact admitted source from a shallow control checkout', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-materialize-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const origin = join(dir, 'origin');
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(dir, 'init', '-b', 'dev', origin);
  await writeFile(join(origin, 'payload'), 'base');
  git(origin, 'add', 'payload');
  git(origin, 'commit', '-m', 'base');
  const parent = git(origin, 'rev-parse', 'HEAD');
  git(origin, 'branch', 'hotfix/candidate');
  await writeFile(join(origin, 'payload'), 'control');
  git(origin, 'commit', '-am', 'control');
  const controlSha = git(origin, 'rev-parse', 'HEAD');
  git(origin, 'switch', 'hotfix/candidate');
  await writeFile(join(origin, 'payload'), 'candidate');
  await writeFile(join(origin, '.cursorrules'), 'payload');
  const linkBlob = git(origin, 'hash-object', '-w', '.cursorrules');
  git(origin, 'add', 'payload');
  git(origin, 'update-index', '--add', '--cacheinfo', `120000,${linkBlob},.cursorrules`);
  git(origin, 'commit', '-m', 'candidate');
  const sourceSha = git(origin, 'rev-parse', 'HEAD');

  for (const [label, withGit] of [['shared clone', true], ['archive', false]]) {
    await t.test(label, async () => {
      const root = join(dir, withGit ? 'clone-worker' : 'archive-worker');
      const output = join(root, 'candidate');
      git(dir, 'clone', '--depth=1', '--branch=dev', pathToFileURL(origin).href, root);
      assert.throws(() => git(root, 'cat-file', '-e', sourceSha));
      // Windows runners put Git Bash's GNU tar first on PATH; it reads `D:\\x.tar` as a remote host.
      const shadow = join(dir, `shadow-${label.replace(' ', '-')}`);
      await mkdir(shadow);
      // Stand-in for the drive-letter rule: refuse an absolute archive path, else run the real tar.
      const realTar = execFileSync('sh', ['-c', 'command -v tar'], { encoding: 'utf8' }).trim();
      await writeFile(join(shadow, 'tar'), `#!/bin/sh\nfor a in "$@"; do case "$a" in /*.tar) echo "tar: Cannot connect to D: resolve failed" >&2; exit 128;; esac; done\nexec ${realTar} "$@"\n`, { mode: 0o755 });
      await materialize(root, sourceSha, output, { ...process.env, PATH: `${shadow}:${process.env.PATH}` }, withGit);
      assert.equal(await readFile(join(output, 'payload'), 'utf8'), 'candidate');
      assert.equal(git(root, 'rev-parse', 'HEAD'), controlSha);
      assert.throws(() => git(root, 'cat-file', '-e', parent), 'the worker only needs the source commit');
      if (withGit) {
        assert.equal(git(output, 'rev-parse', 'HEAD'), sourceSha);
        assert.equal(git(output, 'rev-list', 'HEAD'), sourceSha, 'the clone records the fetched commit as shallow');
      }
    });
  }

  await t.test('a blob-filtered control produces a complete candidate for a nested transport clone', async () => {
    const root = join(dir, 'partial-worker');
    const output = join(dir, 'partial-candidate');
    const nested = join(dir, 'eas-candidate');
    git(origin, 'config', 'uploadpack.allowFilter', 'true');
    git(dir, 'clone', '--filter=blob:none', '--branch=dev', pathToFileURL(origin).href, root);
    git(root, 'fetch', '--no-tags', 'origin', sourceSha);
    assert.match(git(root, 'rev-list', '--objects', '--missing=print', sourceSha), /^\?[a-f0-9]{40}$/mu);

    await materialize(root, sourceSha, output, process.env, true);

    assert.equal(git(root, 'rev-parse', 'HEAD'), controlSha);
    assert.equal(git(root, 'rev-parse', '--is-shallow-repository'), 'false');
    assert.equal(git(output, 'rev-parse', 'HEAD'), sourceSha);
    assert.equal(git(output, 'status', '--porcelain'), '');
    git(dir, 'clone', '--no-checkout', '--no-hardlinks', '--depth=1', pathToFileURL(output).href, nested);
    assert.equal(git(nested, 'show', 'HEAD:payload'), 'candidate');
  });

  await t.test('a full local checkout keeps its history', async () => {
    const root = join(dir, 'full-worker');
    git(dir, 'clone', '--branch=dev', '--single-branch', pathToFileURL(origin).href, root);
    assert.throws(() => git(root, 'cat-file', '-e', sourceSha));
    await materialize(root, sourceSha, join(root, 'candidate'), process.env, false);
    assert.equal(await readFile(join(root, 'candidate', 'payload'), 'utf8'), 'candidate');
    assert.equal(git(root, 'rev-parse', '--is-shallow-repository'), 'false');
  });

  await t.test('Windows snapshots materialize the admitted tree without symlink privileges or Git metadata', async () => {
    const root = join(dir, 'windows-worker');
    const output = join(dir, 'windows-source');
    git(dir, 'clone', '--depth=1', '--branch=dev', pathToFileURL(origin).href, root);
    const shadow = join(dir, 'shadow-windows');
    await mkdir(shadow);
    await writeFile(join(shadow, 'tar'), "#!/bin/sh\necho 'tar: .cursorrules: Cannot create symlink' >&2\nexit 2\n", { mode: 0o755 });
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    t.after(() => Object.defineProperty(process, 'platform', platform));
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await materialize(root, sourceSha, output, { ...process.env, PATH: `${shadow}:${process.env.PATH}` }, false);
    assert.equal(await readFile(join(output, 'payload'), 'utf8'), 'candidate');
    assert.equal(await readFile(join(output, '.cursorrules'), 'utf8'), 'payload');
    assert.equal((await lstat(join(output, '.cursorrules'))).isFile(), true);
    await assert.rejects(lstat(join(output, '.git')), { code: 'ENOENT' });
    assert.equal(git(root, 'rev-parse', 'HEAD'), controlSha);
  });
});

async function nodeRequestFromWorkflow(workflow, inputs, repository) {
  assert.match(workflow.jobs.admit_release_node.steps.find(({ id }) => id === 'admit').run, /--admit-request-env/u);
  return hostedNodeRequestFromEnvironment({ GITHUB_REPOSITORY: repository, INPUTS: JSON.stringify(inputs) });
}

test('the scheduled dev request with empty deploy targets still selects CLI and server Docker images', () => {
  const request = hostedReleaseRequestFromEnvironment({
    GITHUB_EVENT_NAME: 'schedule',
  });
  const graph = planGraph(request);
  assert.deepEqual(graph.filter(({ id }) => id.startsWith('docker:publish')).map(({ id, products }) => [id, products]),
    [['docker:publish-relay', ['server']], ['docker:publish-dev-box', ['cli']]]);
  assert.ok(graph.some(({ id }) => id === 'cli:promote'));
  for (const id of ['stack:promote', 'server:promote', 'ui-web:promote', 'mobile:publish-ota', 'mobile:dev-ios', 'desktop:promote']) {
    assert.ok(graph.some((node) => node.id === id), id);
  }
});

test('nightly selects the newest completed green dev source without waiting on the tip', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'nightly-ci-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-b', 'dev');
  git('commit', '--allow-empty', '-m', 'older green source');
  const older = git('rev-parse', 'HEAD');
  for (const tag of ['cli-dev', 'stack-dev', 'server-dev', 'ui-web-dev']) git('tag', tag, older);
  git('commit', '--allow-empty', '-m', 'newest green source');
  const green = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-m', 'dev head');
  git('remote', 'add', 'origin', dir);
  const sha = git('rev-parse', 'HEAD');
  const repository = 'happier-dev/happier';
  const run = { id: 21, head_sha: sha, head_branch: 'dev', event: 'push',
    head_repository: { full_name: repository }, path: '.github/workflows/tests.yml', conclusion: null };
  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_EVENT_NAME: 'schedule', GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: '42' };
  const dispatchEnv = { ...env, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF_NAME: 'dev',
    GITHUB_RUN_ID: '42', INPUTS: JSON.stringify({ channel: 'dev', source_ref: '', ci_run_id: '', resume_run_id: '' }) };
  const prepare = (testEnv) => prepareHostedRelease(hostedReleaseRequestFromEnvironment(testEnv), { repoRoot: dir, env: testEnv });
  await writeFile(join(dir, 'gh'), `#!/usr/bin/env node
const args = process.argv.slice(2);
const route = args.at(-1) ?? '';
if (route.includes('/workflows/tests.yml/runs?')) {
  const query = new URLSearchParams(route.split('?')[1]);
  const runs = !query.has('status') ? [{ ...${JSON.stringify(run)}, status: 'queued' }]
    : process.env.COMPLETED_SHA ? [{ ...${JSON.stringify(run)}, head_sha: process.env.COMPLETED_SHA,
        status: 'completed', conclusion: 'success' }]
    : process.env.NO_GREEN ? [] : [
      { ...${JSON.stringify(run)}, id: 25, head_sha: '${older}', status: 'completed', conclusion: 'success' },
      { ...${JSON.stringify(run)}, id: 24, head_sha: '${green}', status: 'completed', conclusion: 'success' },
      { ...${JSON.stringify(run)}, id: 26, head_sha: '${sha}', status: 'in_progress' },
    ];
  const payload = { workflow_runs: runs };
  console.log(JSON.stringify(args.includes('--slurp') ? [payload] : payload));
} else if (args.includes('--paginate')) {
  const runs = [{ id: 42, display_title: 'RELEASE — Publish (dev)' }, { id: 43, display_title: 'RELEASE node (rel_fixture, darwin)' }];
  if (process.env.OTHER_RELEASE) runs.push({ id: 44, display_title: 'RELEASE — Publish (manual)' });
  console.log(JSON.stringify([{ workflow_runs: runs, padding: process.env.LARGE_PAGES ? 'x'.repeat(2 * 1024 * 1024) : '' }]));
} else process.exit(83);
`, { mode: 0o755 });
  for (const testEnv of [env, dispatchEnv]) {
    await t.test(`selects the newest green commit for ${testEnv.GITHUB_EVENT_NAME}`, async () => {
      const prepared = await prepare(testEnv);
      assert.equal(prepared.sourceSha, green);
      assert.equal(prepared.ciRunId, '24');
      assert.equal(prepared.skip, undefined);
    });
  }
  await t.test('in-progress release pages above the default output buffer are read', async () => {
    assert.match((await prepare({ ...dispatchEnv, OTHER_RELEASE: '1', LARGE_PAGES: '1' })).skip, /release is in progress/u);
  });
  await t.test('plain dispatch skips another coordinator and no-ops without an advancing green source', async () => {
    const overlap = await prepare({ ...dispatchEnv, OTHER_RELEASE: '1' });
    assert.match(overlap.skip, /release is in progress/u);
    for (const testEnv of [{ ...dispatchEnv, NO_GREEN: '1' }, { ...dispatchEnv, COMPLETED_SHA: older }]) {
      const prepared = await prepare(testEnv);
      assert.ok(prepared.skip);
      assert.equal(prepared.decision, 'already_current');
    }
  });
  await t.test('plain dispatch skips a promoted HEAD while exact selectors keep manual semantics', async () => {
    for (const tag of ['cli-dev', 'stack-dev', 'server-dev', 'ui-web-dev']) git('tag', '-f', tag, sha);
    const currentEnv = { ...dispatchEnv, COMPLETED_SHA: sha, CI_STATUS: 'completed', OTHER_RELEASE: '' };
    assert.equal((await prepare(currentEnv)).decision, 'already_current');
    for (const inputs of [{ source_ref: sha, ci_run_id: '21' }, { ci_run_id: '21' }, { resume_run_id: '20' }]) {
      const prepared = await prepare({ ...currentEnv, OTHER_RELEASE: '1',
        INPUTS: JSON.stringify({ channel: 'dev', ...inputs }) });
      assert.equal(prepared.sourceSha, sha);
      assert.equal(prepared.ciRunId, '21');
      assert.equal(prepared.skip, undefined);
    }
  });
});

test('publication waits for the issue snapshot even when no binary publication is selected', () => {
  const npmOnly = planGraph({ environment: 'production', profile: 'hotfix', bumpPlan: { publish_cli: true } });
  assert.ok(!npmOnly.some(({ id }) => id === 'cli:publish'));
  assert.ok(npmOnly.find(({ id }) => id === 'npm:publish').deps.includes('issues:snapshot'));

  const dev = planGraph({ ...hostedReleaseRequestFromEnvironment({ GITHUB_EVENT_NAME: 'schedule' }),
    sourceSha: 'a'.repeat(40), devHeadSha: 'a'.repeat(40) });
  assert.ok(dev.find(({ id }) => id === 'mobile:dev-ios').deps.includes('issues:snapshot'));
  assert.ok(!dev.find(({ id }) => id === 'cli:build-darwin-arm64').deps.includes('issues:snapshot'));
});

test('the Mac can build dev iOS while the issue snapshot runs, but submission waits', () => {
  const sourceSha = 'a'.repeat(40);
  const graph = planGraph({ environment: 'dev', sourceSha, devHeadSha: sourceSha,
    deployTargets: ['ui'], uiExpoAction: 'native_submit', desktopMode: 'none' },
  { host: { mode: 'local', platform: 'darwin' } });
  assert.ok(graph.some(({ id }) => id === 'issues:snapshot'));
  assert.deepEqual(graph.find(({ id }) => id === 'mobile:build-ios').deps, []);
  assert.ok(graph.find(({ id }) => id === 'mobile:submit-ios').deps.includes('issues:snapshot'));
});

test('a failed issue snapshot or label update leaves publication and the production tail successful', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-issue-failure-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const failure of ['issues:snapshot', 'terminal:issues']) {
    await t.test(failure, async () => {
      const operations = [];
      const operationId = 'rel_issue_failure';
      const status = await runRelease({
        mode: 'hosted', operationDir: join(dir, failure.replace(':', '-')),
        execute: async ({ id }) => { assert.equal(id, 'terminal:verify'); operations.push(id); return {}; },
        admit: () => ({ environment: 'production', profile: 'hotfix', sourceSha: 'a'.repeat(40),
          controlSha: 'a'.repeat(40), ciRunId: '23', operationId, versions: { cli: '1.2.3' },
          bumpPlan: { publish_cli: true, publish_cli_binaries: true } }),
        async dispatch(group) {
          for (const { id } of group) operations.push(id);
          if (group.some(({ id }) => id === failure)) throw new Error('Issue runner unavailable');
          return Object.fromEntries(group.map(({ id }) => [id, {}]));
        },
      });
      for (const id of ['cli:publish', 'npm:publish', 'terminal:main', 'terminal:latest']) {
        assert.ok(operations.indexOf(id) > operations.indexOf('issues:snapshot'), id);
      }
      assert.equal(operations.includes('terminal:issues'), failure === 'terminal:issues');
      assert.equal(status.surfaces.find(({ id }) => id === failure).result, 'failed');
      assert.equal(status.terminal, 'complete');
    });
  }
});

test('hosted rolling readback executes after promotion in the coordinator', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-rolling-coordinator-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const finished = new Set();
  const status = await runRelease({
    mode: 'hosted', operationDir,
    admit: () => ({ environment: 'production', profile: 'hotfix', sourceSha: 'a'.repeat(40),
      operationId: 'rel_rolling_fixture', controlSha: 'a'.repeat(40), ciRunId: '23', versions: { cli: '1.2.3' },
      bumpPlan: { publish_cli: true, publish_cli_binaries: true } }),
    async execute(node, { out }) {
      assert.equal(node.id, 'terminal:verify');
      assert.deepEqual(out('cli:promote'), { tag: 'cli-stable' });
      finished.add(node.id);
      return {};
    },
    async dispatch(group) {
      return Object.fromEntries(group.map(({ id }) => {
        assert.notEqual(id, 'terminal:verify', 'rolling readback must not dispatch another runner');
        if (id === 'terminal:main') assert.ok(finished.has('terminal:verify'));
        finished.add(id);
        return [id, id === 'cli:promote' ? { tag: 'cli-stable' } : {}];
      }));
    },
  });
  assert.equal(status.surfaces.find(({ id }) => id === 'terminal:verify').result, 'success');
  assert.equal(status.terminal, 'complete');
});

test('hosted status artifact projects complete, npm-pending and failed runner checkpoints for hmaint', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-public-status-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repository = 'happier-dev/happier';
  const operationId = 'rel_hmaint_fixture';
  const run = { id: 142, name: `RELEASE — Publish (${operationId}, attempt_1)`,
    url: `https://github.com/${repository}/actions/runs/142` };
  const sha = 'a'.repeat(40);
  for (const [scenario, terminal] of [['complete', 'complete'], ['npm-pending', 'partial'], ['failed', 'failed'],
    ['full-production', 'complete']]) {
    const operationDir = join(dir, scenario);
    const execution = runRelease({
      mode: 'hosted', operationDir,
      execute: async ({ id }) => { assert.equal(id, 'terminal:verify'); return {}; },
      admit: () => ({ environment: 'production', profile: 'stable', sourceSha: sha, operationId,
        run: { ...run, controlSha: sha, ciRunId: '23' },
        ...(scenario === 'full-production' && { deployTargets: ['server', 'ui', 'website', 'docs'],
          uiExpoAction: 'full', desktopMode: 'build_and_publish' }),
        bumpPlan: { publish_cli: true, publish_cli_binaries: true,
          ...(scenario === 'full-production' && { publish_stack: true, publish_server_runtime_needed: true,
            publish_ui_web_needed: true, deploy_server_needed: true, deploy_docs_needed: true,
            deploy_website_needed: true, publish_docker_relay: true, publish_docker_dev_box: true }) } }),
      async dispatch(group, { onRun }) {
        if (group[0].id === 'npm:publish' && ['npm-pending', 'failed'].includes(scenario)) {
          if (scenario === 'npm-pending') onRun({ id: 143, url: `https://github.com/${repository}/actions/runs/143` });
          throw new Error('npm did not finish');
        }
        return Object.fromEntries(group.map(({ id }) => [id, {}]));
      },
    });
    if (terminal === 'complete') await execution;
    else await assert.rejects(execution, /npm did not finish/u);
    await writeHostedReleaseStatus({ operationDir, env: {
      GITHUB_OUTPUT: join(dir, 'output'), GITHUB_STEP_SUMMARY: join(dir, 'summary'),
    } });
    const output = JSON.parse(await readFile(join(operationDir, 'public', 'release-status.json'), 'utf8'));
    assert.deepEqual(Object.keys(output).sort(), ['channel', 'kind', 'operationId', 'run', 'schemaVersion', 'sourceSha', 'surfaces', 'terminal']);
    assert.deepEqual(output.run, run);
    assert.equal(output.operationId, operationId);
    assert.equal(output.channel, 'production');
    assert.equal(output.sourceSha, sha);
    assert.equal(output.terminal, terminal);
    for (const surface of output.surfaces) {
      assert.deepEqual(Object.keys(surface).sort(), ['evidence', 'id', 'identity', 'requested', 'required', 'result', 'state']);
    }
    if (scenario === 'npm-pending') {
      assert.equal(output.surfaces.find(({ id }) => id === 'terminal:main').result, 'pending');
    }
    if (scenario === 'full-production') {
      const checkpoint = JSON.parse(await readFile(join(operationDir, 'release-status.json'), 'utf8'));
      assert.ok(checkpoint.surfaces.length > 32);
      assert.ok(output.surfaces.length <= 32);
      for (const id of ['npm:publish', 'deploy:server', 'terminal:main', 'terminal:latest']) {
        assert.equal(output.surfaces.find((surface) => surface.id === id).result, 'success', id);
      }
    }
  }
});

test('hosted admission failure still publishes the bound hmaint verdict', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-public-admission-failure-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const operationId = 'rel_refused_request';
  const sourceSha = 'a'.repeat(40);
  await writeHostedReleaseStatus({ operationDir, env: {
    GITHUB_REPOSITORY: 'happier-dev/happier', GITHUB_RUN_ID: '147', GITHUB_EVENT_NAME: 'workflow_dispatch',
    INPUTS: JSON.stringify({ environment: 'production', validation_profile: 'unsupported',
      authorized_promotion_source_sha: sourceSha, hmaint_operation_id: operationId, hmaint_attempt_id: 'attempt_1' }),
  } });
  const result = JSON.parse(await readFile(join(operationDir, 'public', 'release-status.json'), 'utf8'));
  assert.equal(result.terminal, 'failed');
  assert.equal(result.operationId, operationId);
  assert.equal(result.run.name, `RELEASE — Publish (${operationId}, attempt_1)`);
  assert.equal(result.sourceSha, sourceSha);
  await assert.rejects(readFile(join(operationDir, 'release-status.json')), { code: 'ENOENT' });
});

test('a hosted dry run can render its graph without publishing an hmaint verdict', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-public-dry-run-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const repository = 'happier-dev/happier';
  const operationId = 'rel_dry_run_fixture';
  const sourceSha = 'a'.repeat(40);
  const summary = join(operationDir, 'summary');
  const env = {
    GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: '147', GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_STEP_SUMMARY: summary,
    INPUTS: JSON.stringify({ environment: 'production', dry_run: true,
      authorized_promotion_source_sha: sourceSha, hmaint_operation_id: operationId, hmaint_attempt_id: 'attempt_1' }),
  };
  await writeHostedReleaseStatus({ operationDir, env });
  await assert.rejects(readFile(join(operationDir, 'public', 'release-status.json')), { code: 'ENOENT' });
  await runRelease({
    mode: 'hosted', dryRun: true, operationDir,
    admit: () => ({ environment: 'production', profile: 'hotfix', sourceSha, operationId,
      bumpPlan: { publish_cli_binaries: true }, versions: { cli: '1.2.3' },
      run: { id: 147, name: operationId, url: `https://github.com/${repository}/actions/runs/147`, controlSha: sourceSha, ciRunId: '23' } }),
    dispatch: async (nodes) => Object.fromEntries(nodes.map(({ id }) => [id, { sourceSha }])),
  });
  assert.equal(JSON.parse(await readFile(join(operationDir, 'release-status.json'), 'utf8')).terminal, 'complete');
  await writeHostedReleaseStatus({ operationDir, env });
  await assert.rejects(readFile(join(operationDir, 'public', 'release-status.json')), { code: 'ENOENT' });
});

test('approved production CI waivers run server-only and web-only releases through hosted admission and refuse local execution without exact validation evidence', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-ci-waiver-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'source');
  await mkdir(root);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  const sourceFile = async (path, contents) => {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, contents);
    git('add', path);
  };
  git('init', '-b', 'dev');
  for (const path of ['apps/server/package.json', 'packages/relay-server/package.json', 'apps/ui/package.json']) {
    await sourceFile(path, '{"version":"1.2.3"}');
  }
  for (const [script, assets] of [
    ['publish-server-runtime', 'dist/release-assets/server'],
    ['build-ui-web-bundle', 'dist/release-assets/ui-web'],
    ['release-notes/build-release-notes-assets', 'dist/release-notes-assets'],
  ]) {
    await sourceFile(`scripts/pipeline/release/${script}.mjs`, `
      import { mkdirSync, writeFileSync } from 'node:fs';
      mkdirSync('${assets}', { recursive: true });
      writeFileSync('${assets}/fixture.tar.gz', 'build output');`);
  }
  git('commit', '-m', 'fixture base');
  git('branch', 'main');
  await sourceFile('apps/ui/package.json', '{"version":"1.2.4"}');
  await sourceFile('apps/server/package.json', '{"version":"1.2.4"}');
  await sourceFile('packages/relay-server/package.json', '{"version":"1.2.4"}');
  await sourceFile('apps/server/prisma/schema.prisma', '// mysql contract change');
  await sourceFile('apps/stack/scripts/self_host/runtime.mjs', '// platform service change');
  git('commit', '-m', 'fixture candidate');
  git('remote', 'add', 'origin', root);
  const sha = git('rev-parse', 'HEAD');
  const reason = 'Canonical source CI unavailable for this candidate';
  await writeFile(join(dir, 'gh'), '#!/bin/sh\ncase "$*" in *status=in_progress*) exit 0;; *) exit 91;; esac\n', { mode: 0o755 });
  await writeFile(join(dir, 'corepack'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const oldPath = process.env.PATH;
  t.after(() => { process.env.PATH = oldPath; });
  process.env.PATH = `${dir}:${oldPath}`;

  const operationId = 'rel_waiver_fixture';
  const repository = 'happier-dev/happier';
  const request = { repository, environment: 'production', profile: 'stable', sourceSha: sha, controlSha: sha, repoRoot: root, operationId };
  const localRequest = (deployTargets, { waiveCi = true, overrideReason = reason } = {}) => {
    const approvedIntent = { hostedDispatch: { repository, inputs: {
      environment: 'production', validation_profile: 'stable', confirm: 'release dev to main',
      deploy_targets: deployTargets, authorized_promotion_source_sha: sha, workflow_control_sha: sha,
      hmaint_operation_id: operationId, hmaint_attempt_id: 'attempt_1', release_notes_id: 'fixture',
      waive_ci: String(waiveCi), override_reason: overrideReason,
    } } };
    return { ...request, entry: 'local', ciRunId: '', approvedIntent, dispatchPlan: structuredClone(approvedIntent) };
  };
  const workflow = parse(await readFile(join(repoRoot, '.github/workflows/release.yml'), 'utf8'));
  const nodeRequest = (inputs) => nodeRequestFromWorkflow(workflow, inputs, repository, dir);
  const output = join(dir, 'admitted-node.json');
  const assertWaived = (value) => assert.deepEqual(value, { status: 'WAIVED', reason });
  const hostedRequest = {
    ...request, entry: 'hosted', sourceChecksWaived: true, overrideReason: reason,
    risks: { mysqlContract: true, platformServices: true, trustRoots: true },
  };
  const dispatchSourceValidation = async ({ sourceSha, needs }) => {
    assert.equal(sourceSha, sha);
    assert.deepEqual(needs, { contracts: true, mysql: false, platform: false, trustRoots: true });
    return async () => ({ validatedSourceSha: sha, sourceContractsResult: 'success', gates: { trustRoots: 'success' } });
  };
  for (const [target, product] of [['server', 'server'], ['ui', 'ui-web']]) {
    await t.test(target, async () => {
      const operationDir = join(dir, target);
      const version = '1.2.4';
      const observe = ({ id }) => ({ sourceSha: sha, version, id });
      const hostedAdmission = () => admitRelease({ ...hostedRequest, bumpPlan: {
        publish_server_runtime_needed: product === 'server', publish_ui_web_needed: product === 'ui-web',
      } }, { dispatchSourceValidation });
      const status = await runRelease({
        mode: 'local', platform: 'darwin', operationDir,
        admit: hostedAdmission,
        prepare: (admitted) => ({ ...admitted, versions: { [product]: version } }),
        execute: async (node, { admitted }) => {
          assertWaived(admitted.ciWaiver);
          if (node.id === `${product}:build`) {
            const inputs = projectHostedReleaseNodeInputs([node], admitted, () => undefined);
            await admitHostedNodes(await nodeRequest(inputs), { repoRoot: root, output });
            const accepted = JSON.parse(await readFile(output, 'utf8'));
            assertWaived(accepted.ciWaiver);
            await runHostedNodes({ repoRoot: root, requestFile: output, operationDir });
            const result = JSON.parse(await readFile(join(operationDir, 'results', `release-node-${product}-build`, 'node-result.json'), 'utf8'));
            assert.deepEqual(result, { sourceSha: sha, version });
          }
          return observe(node);
        },
        dispatch: async (nodes) => Object.fromEntries(nodes.map((node) => [node.id, observe(node)])),
      });
      assert.equal(status.surfaces.find(({ id }) => id === `${product}:promote`).result, 'success');
      assert.equal(status.surfaces.some(({ id }) => id.startsWith(product === 'server' ? 'ui-web:' : 'server:')), false);
      assertWaived(status.run.ciWaiver);
      assert.equal(status.run.ciRunId, undefined);
      const saved = JSON.parse(await readFile(join(operationDir, 'release-status.json'), 'utf8'));
      assertWaived(saved.run.ciWaiver);
      const resumed = resolveReleaseResume({ operationOrigin: true, status: saved, expected: {
        repository, operationId, channel: 'production', sourceSha: sha, controlSha: sha,
      } });
      assert.equal(resumed.completed[`${product}:promote`].sourceSha, sha);

      const hosted = await admitRelease({ ...hostedRequest, bumpPlan: {
        publish_server_runtime_needed: product === 'server', publish_ui_web_needed: product === 'ui-web',
      } }, { dispatchSourceValidation });
      assertWaived(hosted.ciWaiver);
      assert.equal(hosted.sourceContractsResult, 'success');
      assert.equal(hosted.sourceBinarySmokeValidated, false);
    });
  }
  await t.test('the hosted operation records waived validation suite IDs and the reason', async () => {
    const summary = join(dir, 'waiver-summary');
    t.mock.method(console, 'log', () => {});
    for (const [key, value] of Object.entries({ GITHUB_STEP_SUMMARY: summary, GITHUB_RUN_ID: '147', GITHUB_RUN_ATTEMPT: '1' })) {
      const old = process.env[key];
      process.env[key] = value;
      t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    }
    const env = {
      GITHUB_REPOSITORY: repository, GITHUB_REF_NAME: 'dev', CONTROL_SHA: sha,
      INPUTS: JSON.stringify({ environment: 'production', validation_profile: 'stable', confirm: 'release dev to main',
        authorized_promotion_source_sha: sha, deploy_targets: 'docs', waive_ci: true,
        hmaint_operation_id: operationId, hmaint_attempt_id: 'attempt_1', release_notes_id: 'fixture',
        waive_validation_suites: 'cli-update', override_reason: reason, dry_run: true }),
    };
    await runReleaseOperation({ ...hostedReleaseRequestFromEnvironment(env),
      sourceValidation: { validatedSourceSha: sha, sourceContractsResult: 'success', gates: { trustRoots: 'success' } },
    }, { repoRoot: root, mode: 'hosted', operationDir: join(dir, 'waiver-report-operation') });
    const text = await readFile(summary, 'utf8');
    assert.ok(text.includes('cli-update'));
    assert.ok(text.includes(reason));
  });
  await t.test('local release reuses trusted exact-source validation runs and dispatches when only mismatches exist', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const key = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const bundle = JSON.stringify({ RELEASE_BOT_APP_ID: '123', RELEASE_BOT_PRIVATE_KEY: key });
    const dispatch = join(dir, 'validation-dispatch.json');
    const candidates = join(dir, 'validation-runs.json');
    const reads = join(dir, 'validation-reads');
    const title = ['RELEASE source validation', sha, 'dev', 'stable', 'true', 'false', 'false', 'false', 'false', 'false'].join(' ');
    const exact = {
      id: 43, display_title: title, status: 'completed', conclusion: 'success',
      head_branch: 'dev', event: 'workflow_dispatch', actor: { login: 'happier-release-bot[bot]' },
      head_repository: { full_name: repository },
    };
    const mismatches = [
      { ...exact, id: 31, display_title: title.replace(sha, 'b'.repeat(40)) },
      { ...exact, id: 32, display_title: title.replace(' dev stable', ' main stable') },
      { ...exact, id: 33, display_title: title.replace(' stable ', ' deep ') },
      { ...exact, id: 34, display_title: title.replace('true false false false', 'true true false false') },
      { ...exact, id: 35, display_title: title.replace(/false$/, 'true') },
      { ...exact, id: 36, head_branch: 'feature' },
      { ...exact, id: 37, head_repository: { full_name: 'fork/happier' } },
      { ...exact, id: 38, actor: { login: 'contributor' } },
      { ...exact, id: 39, conclusion: 'failure' },
    ];
    await writeFile(candidates, JSON.stringify({ workflow_runs: mismatches }));
    await writeFile(join(dir, 'security'), `#!/bin/sh
printf '%s' '${bundle}'
`, { mode: 0o755 });
    await writeFile(join(dir, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.join(' ');
if (args.includes('status=in_progress')) process.exit(0);
if (process.env.GH_TOKEN !== 'fixture-installation') process.exit(81);
if (args.includes('release-source-validation.yml/dispatches')) {
  fs.writeFileSync(${JSON.stringify(dispatch)}, fs.readFileSync(0));
  console.log('{"workflow_run_id":42}');
} else if (args.includes('release-source-validation.yml/runs?')) {
  process.stdout.write(fs.readFileSync(${JSON.stringify(candidates)}));
} else if (/^repos\\/happier-dev\\/happier\\/actions\\/runs\\/\\d+$/.test(process.argv[3])) {
  fs.appendFileSync(${JSON.stringify(reads)}, process.argv[3].split('/').at(-1) + '\\n');
  console.log('{"status":"completed","conclusion":"success"}');
}
else process.exit(91);
`, { mode: 0o755 });
    const fetch = t.mock.method(globalThis, 'fetch', async (url) => {
      if (url.endsWith('/installation')) return Response.json({ id: 123 });
      assert.match(url, /access_tokens$/u);
      return Response.json({ token: 'fixture-installation', expires_at: new Date(Date.now() + 3600000).toISOString() });
    });
    try {
      const status = await runReleaseOperation(localRequest('docs'), {
        repoRoot: root, mode: 'local', dryRun: true, operationDir: join(dir, 'local-source-validation'),
      });
      const { inputs } = JSON.parse(await readFile(dispatch, 'utf8'));
      assert.equal(inputs.source_sha, sha);
      assert.equal(inputs.run_contracts, 'true');
      assert.equal(inputs.run_mysql, 'false');
      assert.equal(inputs.run_platform, 'false');
      const workflowPath = join(repoRoot, '.github/workflows/release-source-validation.yml');
      const runName = parse(await readFile(workflowPath, 'utf8'))['run-name'];
      assert.equal(runName.replace(/\$\{\{ github\.event\.inputs\.(\w+) \}\}/gu, (_, key) => inputs[key]), title);
      assertWaived(status.run.ciWaiver);
      for (const [runStatus, conclusion] of [['completed', 'success'], ['in_progress', null]]) {
        await writeFile(candidates, JSON.stringify({ workflow_runs: [...mismatches, { ...exact, status: runStatus, conclusion }] }));
        await rm(dispatch, { force: true });
        const repeated = await runReleaseOperation(localRequest('docs'), {
          repoRoot: root, mode: 'local', dryRun: true, operationDir: join(dir, `local-source-validation-${runStatus}`),
        });
        assertWaived(repeated.run.ciWaiver);
        assert.equal(existsSync(dispatch), false, 'the matching validation must be reused');
      }
      assert.equal(await readFile(reads, 'utf8'), '42\n43\n43\n');
    } finally {
      fetch.mock.restore();
    }
  });
  await t.test('refusals', async () => {
    await assert.rejects(admitRelease({ ...localRequest('server_runner'), resumeNodeIds: ['cli:validate'] }),
      /waive_ci cannot be used when CLI is selected/);
    await assert.rejects(admitRelease(localRequest('server_runner,cli')), /waive_ci cannot be used when CLI is selected/);
    await assert.rejects(admitRelease(localRequest('server_runner', { waiveCi: false })), /canonical CI run ID/);
    await assert.rejects(admitRelease(localRequest('server_runner', { overrideReason: '' })), /override_reason is required/);
    // Hosted source validation runs the release contract suite for a waived candidate; local admission has no such evidence.
    await assert.rejects(admitRelease(localRequest('server_runner')), /exact-source release contract evidence is required/);
    await assert.rejects(admitRelease(localRequest('ui')), /exact-source release contract evidence is required/);

    const project = (id) => projectHostedReleaseNodeInputs([RELEASE_NODES.find((node) => node.id === id)], {
      ...request, ciWaiver: { status: 'WAIVED', reason }, versions: { server: '1.2.4', cli: '1.2.3' },
    }, () => undefined);
    const admit = async (inputs) => admitHostedNodes(await nodeRequest(inputs), { repoRoot: root, output });
    await assert.rejects(admit(project('cli:build-darwin-arm64')), /waive_ci cannot be used when CLI is selected/);
    await assert.rejects(admit({ ...project('server:build'), waive_ci: 'false' }), /canonical CI run ID/);
    await assert.rejects(admit({ ...project('server:build'), override_reason: '' }), /override_reason is required/);
    await assert.rejects(admit({ ...project('server:build'), validation_profile: 'hotfix' }), /canonical CI run ID/);
    await assert.rejects(admitRelease({
      ...hostedRequest, deployTargets: ['server'], sourceValidation: { validatedSourceSha: 'b'.repeat(40) },
    }), /exact planned source SHA/);

    await sourceFile('scripts/release/installers/fixture.sh', '# trust-root change');
    git('commit', '-m', 'fixture trust-root change');
    const changed = git('rev-parse', 'HEAD');
    const source = { authorized_promotion_source_sha: changed };
    await admit({ ...project('server:build'), ...source });
    await assert.rejects(admit({ ...project('server:sign-darwin'), ...source }), /successful installer and updater trust validation/);
  });
});

test('node execution reads its selection and exact artifact identity from the admitted request', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'admitted-node-execution-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const request = {
    controlSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
    sourceSha: 'a'.repeat(40),
    repository: 'happier-dev/happier', environment: 'production',
    nodes: ['terminal:issues'], upstream: { 'issues:snapshot': 21 },
  };
  const requestFile = join(operationDir, 'admitted-node.json');
  await writeFile(requestFile, JSON.stringify(request));
  await writeFile(join(operationDir, 'gh'), `#!/usr/bin/env node
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const dir = join(process.argv.at(-1), 'release-node-issues-snapshot');
mkdirSync(dir);
writeFileSync(join(dir, 'issues.json'), '{}');
writeFileSync(join(dir, 'node-result.json'), JSON.stringify({ version: '1.2.3', sourceSha: process.env.FIXTURE_SOURCE_SHA }));
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${operationDir}:${process.env.PATH}`, GH_TOKEN: 'fixture', FIXTURE_SOURCE_SHA: 'b'.repeat(40) };
  t.mock.method(globalThis, 'fetch', () => assert.fail('an empty snapshot requires no GitHub writes'));
  const originalEnv = process.env;
  process.env = env;
  try {
    await assert.rejects(runHostedNodes({ repoRoot, requestFile, operationDir }), /artifact belongs to another release candidate/);
    env.FIXTURE_SOURCE_SHA = request.sourceSha;
    await runHostedNodes({ repoRoot, requestFile, operationDir });
  } finally {
    process.env = originalEnv;
  }
  const result = JSON.parse(await readFile(join(operationDir, 'results/release-node-terminal-issues/node-result.json'), 'utf8'));
  assert.deepEqual(result, { sourceSha: request.sourceSha });
});

test('hosted node ingress admits exact source and supplies the placement contract', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'admitted-node-npm-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-b', 'dev');
  for (const app of ['cli', 'server', 'stack', 'ui']) {
    await mkdir(join(root, 'apps', app), { recursive: true });
    await writeFile(join(root, 'apps', app, 'package.json'), '{"version":"1.2.3"}');
    git('add', `apps/${app}/package.json`);
  }
  await writeFile(join(root, 'apps/ui/eas.json'), '{"fixture":"candidate"}');
  git('add', 'apps/ui/eas.json');
  git('commit', '-m', 'candidate fixture');
  git('remote', 'add', 'origin', root);
  const sha = git('rev-parse', 'HEAD');
  const repository = 'happier-dev/happier';
  const classifiers = ['ui', 'server', 'cli', 'stack', 'ui_e2e', 'server_db_contract', 'release_contracts',
    'installers_smoke', 'binary_smoke', 'cli_daemon_e2e', 'e2e_core', 'typecheck'];
  await writeFile(join(root, 'gh'), `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
if (process.argv[2] === 'api') console.log(JSON.stringify(${JSON.stringify({
  id: 21, path: '.github/workflows/tests.yml', head_sha: sha, head_branch: 'dev',
  event: 'push', head_repository: { full_name: repository }, status: 'completed', conclusion: 'success',
})}));
else writeFileSync(join(process.argv.at(-1), 'ci-summary.json'), JSON.stringify(${JSON.stringify({
  schemaVersion: 1, runId: '21', sourceSha: sha, failures: [], lanes: [
    ...[...new Set([...DEFAULT_RELEASE_CI_LANES, ...hotfixCoreLanes])].map((id) => ({
      id, result: 'success',
      ...(id === 'ci_plan' && { outputs: Object.fromEntries(classifiers.map((key) => [`run_${key}`, 'false'])) }),
    })),
    { id: 'release-contracts', result: 'success', outputs: { source_suite: 'release-contracts', source_sha: sha, source_profile: 'stable', source_policy: 'production' } },
  ],
})}));
`, { mode: 0o755 });
  const githubOutput = join(root, 'outputs');
  const originalEnv = process.env;
  process.env = { ...originalEnv, PATH: `${root}:${originalEnv.PATH}`, GITHUB_OUTPUT: githubOutput, GH_TOKEN: 'fixture' };
  t.mock.method(globalThis, 'fetch', () => assert.fail('node ingress must leave published-candidate reads to npm admission'));
  t.after(() => { process.env = originalEnv; });
  const output = join(root, 'admitted-node.json');
  const readOutputs = async () => Object.fromEntries((await readFile(githubOutput, 'utf8')).trim().split('\n').map((line) => line.split('=')));
  await t.test('npm leaves immutable candidate admission to its pack workflow', async () => {
    await admitHostedNodes({
      repository, environment: 'production', profile: 'hotfix', sourceSha: sha, controlSha: sha,
      ciRunId: '21', operationId: 'rel_npm_fixture', placement: 'npm-oidc', nodes: 'npm:publish',
      context: { version: '1.2.3', deps: { 'shared:windows-launcher': 23 } },
    }, { repoRoot: root, output });
    const outputs = await readOutputs();
    assert.equal(outputs.version, '1.2.3');
    assert.equal(outputs.tag, 'latest');
    assert.equal(outputs.authorized_sha, sha);
    assert.equal(outputs.launcher_run, '23');
  });

  const workflow = parse(await readFile(join(repoRoot, '.github/workflows/release.yml'), 'utf8'));
  async function admitPlacement(inputs) {
    await writeFile(githubOutput, '');
    const request = await nodeRequestFromWorkflow(workflow, inputs, repository);
    await admitHostedNodes(request, { repoRoot: root, output });
    const steps = { admit: { outputs: await readOutputs() } };
    return steps;
  }
  await t.test('mobile cache keys use the tree already fetched by node admission', async () => {
    const script = join(repoRoot, 'scripts/pipeline/expo/native-build-cache-inputs.mjs');
    const expectedFile = join(root, 'expected-cache-output');
    execFileSync(process.execPath, [script, sha, 'android'], { cwd: root, env: { ...process.env, GITHUB_OUTPUT: expectedFile } });
    const [key, digest] = (await readFile(expectedFile, 'utf8')).trim().split('=');
    assert.equal(key, 'digest');
    assert.match(digest, /^[0-9a-f]{40}$/u);

    const inputs = projectHostedReleaseNodeInputs([RELEASE_NODES.find(({ id }) => id === 'mobile:build-android')], {
      repository, environment: 'production', profile: 'hotfix', sourceSha: sha, controlSha: sha,
      ciRunId: '21', operationId: 'rel_native_cache_fixture', versions: { mobile: '1.2.3' },
    }, () => undefined);
    const steps = await admitPlacement(inputs);
    const job = workflow.jobs.release_node_ui;
    assert.equal(evaluate(job.if, inputs, {}), true);
    assert.match(job.steps.find(({ id }) => id === 'admit')?.run ?? '', /--admit-request-env/u);
    const output = job.steps.find(({ uses }) => uses === './.github/actions/cache-android-native-inputs').with.digest;
    assert.equal(evaluate(output ?? '${{ undefined }}', inputs, {}, {}, steps), digest);
  });
  await t.test('hosted TestFlight admits the Mac-submitted IPA identity without an artifact run', async () => {
    const storeBuild = { easBuildId: '', buildNumber: '79', appVersion: '1.2.3' };
    const inputs = projectHostedReleaseNodeInputs([RELEASE_NODES.find(({ id }) => id === 'mobile:testflight')], {
      repository, environment: 'dev', profile: 'integrated', sourceSha: sha, controlSha: sha,
      ciRunId: '21', operationId: 'rel_local_ipa_fixture', versions: { mobile: '1.2.3' },
    }, (id) => id === 'mobile:submit-ios' ? { sourceSha: sha, storeBuild } : { sourceSha: sha, artifact: 'local.ipa' });
    await admitPlacement(inputs);
    const transfer = JSON.parse(await readFile(output, 'utf8'));
    assert.deepEqual(transfer.upstream, {});
    assert.deepEqual(transfer.localIosBuild, storeBuild);
  });
  await t.test('Docker dispatch and ingress carry only the selected binary version', async () => {
    const admitted = {
      repository, environment: 'production', profile: 'hotfix', sourceSha: sha, controlSha: sha,
      ciRunId: '21', operationId: 'rel_docker_fixture', versions: { cli: '1.2.3', server: '1.2.4' },
      bumpPlan: { publish_cli_binaries: true, publish_docker_dev_box: true },
    };
    const node = planGraph(admitted).find(({ id }) => id === 'docker:publish-dev-box');
    const inputs = projectHostedReleaseNodeInputs([node], admitted, () => undefined);
    await admitPlacement(inputs);
    const transfer = JSON.parse(await readFile(output, 'utf8'));
    assert.deepEqual(transfer.versions, { cli: '1.2.3' });
    // A node's own checkpoint (the detached dev-ios coordinator) names the run as release.yml's run-name does.
    assert.equal(hostedRunIdentity(transfer, { GITHUB_RUN_ID: '7' }).name, `RELEASE node (rel_docker_fixture, ${inputs.placement})`);
  });
  await t.test('only a Darwin desktop finalizer enables Xcode, Rust targets and Bun', async () => {
    const job = workflow.jobs.release_node_darwin;
    for (const [id, enabled] of [['desktop:finalize-darwin-aarch64', true], ['cli:sign-darwin', false]]) {
      const inputs = projectHostedReleaseNodeInputs([RELEASE_NODES.find((node) => node.id === id)], {
        environment: 'production', profile: 'hotfix', sourceSha: sha, controlSha: sha, ciRunId: '21',
        operationId: 'rel_placement_fixture', versions: { desktop: '1.2.3', cli: '1.2.3' },
      }, () => undefined);
      const steps = await admitPlacement(inputs);
      assert.equal(evaluate(job.if, inputs, {}), true);
      for (const action of ['.github/actions/setup-xcode', 'dtolnay/rust-toolchain', 'oven-sh/setup-bun']) {
        const step = job.steps.find(({ uses }) => uses?.includes(action));
        assert.equal(Boolean(evaluate(step.if, inputs, {}, {}, steps)), enabled, `${id} / ${action}`);
      }
    }
  });
  await t.test('Darwin archive signing enables Yarn and selects the required control dependencies', async () => {
    const job = workflow.jobs.release_node_darwin;
    for (const [id, profile] of [
      ['server:sign-darwin', 'runtime'], ['stack:sign-darwin', 'runtime'],
      ['cli:sign-darwin', 'binary'], ['desktop:finalize-darwin-aarch64', undefined],
    ]) {
      const inputs = projectHostedReleaseNodeInputs([RELEASE_NODES.find((node) => node.id === id)], {
        repository, environment: 'production', profile: 'hotfix', sourceSha: sha, controlSha: sha, ciRunId: '21',
        operationId: 'rel_signing_setup_fixture', versions: { server: '1.2.3', stack: '1.2.3', cli: '1.2.3', desktop: '1.2.3' },
      }, () => undefined);
      const steps = await admitPlacement(inputs);
      assert.equal(evaluate(job.if, inputs, {}), true);
      for (const [action, runs] of [['enable-corepack-yarn', true], ['install-yarn-dependencies', profile === undefined]]) {
        const step = job.steps.find(({ uses }) => uses?.endsWith(action));
        assert.ok(step);
        assert.equal(!step.if || Boolean(evaluate(step.if, inputs, {}, {}, steps)), runs, `${id} / ${action}`);
      }
      assert.equal(signingDependencyProfile(id), profile, `${id} control dependencies`);
    }
  });
  await t.test('release notes and the detached iOS coordinator skip Yarn while mobile submission and publication keep it', async () => {
    const job = workflow.jobs.release_node_linux_release_shared;
    for (const [id, needsYarn, restoresDownloads] of [
      ['release-notes:publish', false, false], ['mobile:dev-ios', false, false],
      ['mobile:submit-ios', true, true], ['mobile:publish-ota', true, true], ['cli:publish', true, false],
    ]) {
      const dev = id === 'mobile:dev-ios';
      const inputs = projectHostedReleaseNodeInputs([RELEASE_NODES.find((node) => node.id === id)], {
        repository, environment: dev ? 'dev' : 'production', profile: dev ? 'integrated' : 'hotfix',
        sourceSha: sha, controlSha: sha, ciRunId: '21',
        operationId: 'rel_shared_setup_fixture', versions: { cli: '1.2.3', mobile: '1.2.3' },
      }, () => undefined);
      const steps = await admitPlacement(inputs);
      assert.equal(evaluate(job.if, inputs, {}), true);
      for (const [action, runs] of [['enable-corepack-yarn', needsYarn], ['install-yarn-dependencies', restoresDownloads]]) {
        const step = job.steps.find(({ uses }) => uses?.endsWith(action));
        assert.ok(step);
        assert.equal(!step.if || Boolean(evaluate(step.if, inputs, {}, {}, steps)), runs, `${id} / ${action}`);
      }
    }
  });
  for (const [environment, profile, uiExpoAction, installs] of [
    ['production', 'stable', 'native_submit', ['mobile:submit-android', 'mobile:submit-ios']],
    ['dev', 'integrated', 'full', ['mobile:publish-ota']],
  ]) await t.test(`${environment} ${uiExpoAction} dispatches scope signing and Sentry credentials`, async () => {
    const dispatched = [];
    const version = '1.2.3';
    await runRelease({
      mode: 'hosted', platform: 'linux', operationDir: join(root, environment),
      execute: async ({ id }) => { assert.equal(id, 'terminal:verify'); return {}; },
      admit: async () => ({
        repository, environment, profile, sourceSha: sha, controlSha: sha, ciRunId: '21',
        operationId: 'rel_placement_fixture', deployTargets: ['ui'], uiExpoAction,
        desktopMode: 'none', versions: { mobile: version },
      }),
      async dispatch(nodes, { admitted, out }) {
        dispatched.push(projectHostedReleaseNodeInputs(nodes, admitted, out));
        return Object.fromEntries(nodes.map(({ id }) => [id, { sourceSha: sha, version }]));
      },
    });

    const job = workflow.jobs.release_node_linux_release_shared;
    const runner = job.steps.find(({ name }) => name === 'Run admitted placement nodes');
    const secrets = { MINISIGN_SECRET_KEY: 'test-key', MINISIGN_PASSPHRASE: 'test-password', SENTRY_AUTH_TOKEN: 'test-sentry' };
    const sharedNodes = new Set();
    const observed = [];
    for (const inputs of dispatched) {
      const ids = JSON.parse(inputs.nodes).ids.split(',');
      const steps = await admitPlacement(inputs);
      const runsSharedJob = evaluate(job.if, inputs, {});
      const env = { ...job.env, ...runner.env };
      const credentials = Object.fromEntries(Object.keys(secrets).map((key) => [
        key, runsSharedJob && env[key] ? evaluate(env[key], inputs, {}, {}, steps, {}, {}, secrets) : '',
      ]));
      observed.push({ ids, credentials });
      if (runsSharedJob) for (const id of ids) sharedNodes.add(id);
    }
    for (const id of ['mobile:publish-apk', ...installs]) assert.ok(sharedNodes.has(id), `missing shared Linux dispatch for ${id}`);
    for (const { ids, credentials } of observed) {
      const group = ids.join(', ');
      if (ids.includes('mobile:publish-apk')) {
        assert.equal(credentials.MINISIGN_SECRET_KEY, secrets.MINISIGN_SECRET_KEY, group);
        assert.equal(credentials.MINISIGN_PASSPHRASE, secrets.MINISIGN_PASSPHRASE, group);
      }
      if (ids.some((id) => installs.includes(id) || id === 'mobile:dev-ios')) {
        assert.equal(credentials.MINISIGN_SECRET_KEY, '', group);
        assert.equal(credentials.MINISIGN_PASSPHRASE, '', group);
      }
      const uploadsSourceMaps = ids.includes('ui-web:publish') || ids.includes('mobile:publish-ota');
      assert.equal(credentials.SENTRY_AUTH_TOKEN, uploadsSourceMaps ? secrets.SENTRY_AUTH_TOKEN : '', group);
    }
  });
});

test('hosted release notes travel only with immutable publication and rolling promotion', () => {
  const releaseMessage = 'Approved release notes\n'.repeat(1_500);
  const request = { releaseMessage, versions: { cli: '1.2.3' }, ciRunId: '23', sourceContractsResult: 'success' };
  const notesConsumers = [];
  for (const node of RELEASE_NODES.filter((node) => !node.workflow)) {
    const { nodes } = projectHostedReleaseNodeInputs([node], request, () => undefined);
    const context = JSON.parse(nodes);
    if (context.releaseMessage !== undefined) {
      assert.equal(context.releaseMessage, releaseMessage);
      notesConsumers.push(node.id);
    }
  }
  assert.deepEqual(notesConsumers, ['cli:publish', 'cli:promote', 'stack:publish', 'stack:promote', 'server:publish', 'server:promote', 'ui-web:publish', 'ui-web:promote',
    'mobile:publish-ota', 'mobile:publish-apk', 'desktop:publish', 'desktop:promote']);
});

test('the approved hotfix and hosted bump plan agree on exact-source server and web candidates', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-hotfix-selection-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'source');
  await mkdir(root);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  async function commit(files) {
    for (const [file, contents] of Object.entries(files)) {
      const path = join(root, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, contents);
      git('add', file);
    }
    git('commit', '-m', 'fixture change');
    return git('rev-parse', 'HEAD');
  }
  git('init', '-b', 'main');
  const packageVersion = (version) => JSON.stringify({ version });
  const nativeInstall = join(dir, 'native-install');
  const appKeyReads = join(dir, 'app-key-reads');
  const appKeys = { POSTHOG_API_KEY: 'phc_fixture', SENTRY_DSN: `https://${'a'.repeat(32)}@sentry.example.test/1` };
  const expectedBuildKeys = [appKeys.POSTHOG_API_KEY, appKeys.SENTRY_DSN];
  const baseSha = await commit({
    'apps/ui/package.json': JSON.stringify({ version: '1.2.3', happierExpoRuntimeVersion: 'runtime' }),
    'apps/ui/eas.json': JSON.stringify({ build: { production: {} } }),
    'scripts/ci/yarn-install-with-retry.sh': `#!/bin/sh\ntouch '${nativeInstall}'\n`,
    'apps/cli/package.json': packageVersion('1.2.3'),
    'apps/stack/package.json': packageVersion('1.2.3'),
    'apps/ui/CHANGELOG.md': '## Release fixture - 2026-12-15\n\n<!-- happier-release-note-projections:v1\n{"expo":{"message":"Fixture notes."}}\n-->\n\nFixture notes.\n',
    'apps/server/package.json': packageVersion('1.2.3'),
    'packages/relay-server/package.json': packageVersion('1.2.3'),
    'scripts/pipeline/tauri/build-updater-artifacts.mjs': `
      console.error('fixture desktop build reached', JSON.stringify([
        process.env.EXPO_PUBLIC_POSTHOG_KEY, process.env.EXPO_PUBLIC_SENTRY_DSN,
      ]));
      process.exit(31);
    `,
  });
  git('tag', 'ui-web-v1.2.3');
  git('tag', 'server-v1.2.3');
  git('tag', 'cli-v1.2.3');
  git('branch', '-m', 'dev');
  git('branch', 'main');
  git('branch', 'deploy/production/server');
  git('remote', 'add', 'origin', root);
  const unchanged = await commit({ 'README.md': 'hotfix for another component' });
  const serverOnly = await commit({
    'apps/server/package.json': packageVersion('1.2.4'),
    'packages/relay-server/package.json': packageVersion('1.2.4'),
  });
  const changed = await commit({
    'apps/ui/package.json': JSON.stringify({ version: '1.2.4', happierExpoRuntimeVersion: 'runtime' }),
    'apps/cli/package.json': packageVersion('1.2.4'),
    'apps/server/package.json': packageVersion('1.2.4'),
    'packages/relay-server/package.json': packageVersion('1.2.4'),
    'scripts/pipeline/expo/ota-update.mjs': `
      console.log('fixture OTA preparation', JSON.stringify([
        process.env.POSTHOG_API_KEY, process.env.SENTRY_DSN,
      ]));
    `,
    'apps/docs/fixture.md': 'Changed docs',
    'apps/website/fixture.md': 'Changed website',
  });
  git('branch', 'hotfix/fixture');
  for (const target of ['docs', 'website']) git('branch', `deploy/production/${target}`, unchanged);

  function scopedSource(paths, extra = {}) {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'scoped-index') };
    const indexGit = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args],
      { cwd: root, env, encoding: 'utf8' }).trim();
    indexGit('read-tree', baseSha);
    for (const path of paths) {
      indexGit('update-index', '--add', '--cacheinfo', '100644', git('rev-parse', `${changed}:${path}`), path);
    }
    for (const [path, contents] of Object.entries(extra)) {
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: root, input: contents, encoding: 'utf8' }).trim();
      indexGit('update-index', '--add', '--cacheinfo', '100644', blob, path);
    }
    const source = indexGit('commit-tree', indexGit('write-tree'), '-p', baseSha, '-m', 'scoped hotfix source');
    git('update-ref', 'refs/heads/hotfix/fixture', source);
    return source;
  }
  const repository = 'happier-dev/happier';
  const classifiers = ['ui', 'server', 'cli', 'stack', 'ui_e2e', 'server_db_contract', 'release_contracts',
    'installers_smoke', 'binary_smoke', 'cli_daemon_e2e', 'e2e_core', 'typecheck'];
  const operationId = 'rel_hotfix_selection';
  function request(sourceSha, publishUiWeb, deployTargets = 'server_runner,ui') {
    const makePacket = (inputs) => ({
      kind: 'happier.release-dispatch-plan.v3', schemaVersion: 3,
      sourceBranch: 'dev', productionPromotionMode: 'fast-forward', authorizedPromotionSourceSha: sourceSha,
      effectiveDeployTargets: inputs.deploy_targets.split(','), uiExpoAction: inputs.ui_expo_action, desktopMode: inputs.desktop_mode,
      validationProfile: 'hotfix', hotfixBaseRef: inputs.hotfix_base_ref, operationId: inputs.hmaint_operation_id,
      releaseNotesId: inputs.release_notes_id, approvals: { qualifiedV4Activation: false },
      overrides: { waiveCi: false, includeValidationSuiteIds: [], waiveValidationSuiteIds: [], reason: '' },
      hostedDispatch: { workflow: 'release.yml', ref: 'dev', repository, inputs },
    });
    const approvedIntent = makePacket({
      environment: 'production', validation_profile: 'hotfix', confirm: 'release dev to main',
      deploy_targets: deployTargets, authorized_promotion_source_sha: sourceSha, workflow_control_sha: changed,
      hmaint_operation_id: operationId, hmaint_attempt_id: 'attempt_1', release_notes_id: 'fixture',
      hotfix_base_ref: 'server-v1.2.3', hotfix_publish_ui_web: String(publishUiWeb),
      dry_run: 'false', force_deploy: 'false', ui_expo_action: 'none', desktop_mode: 'none', waive_ci: 'false',
      include_validation_suites: '', waive_validation_suites: '', override_reason: '',
    });
    const dispatchPlan = structuredClone(approvedIntent);
    dispatchPlan.hostedDispatch.inputs.ci_run_id = '21';
    return { repository, environment: 'production', profile: 'hotfix', sourceSha, controlSha: changed,
      repoRoot: root, operationId, entry: 'local', ciRunId: '21', approvedIntent, dispatchPlan,
      packet: (overrides) => makePacket({ ...approvedIntent.hostedDispatch.inputs, ...overrides }) };
  }
  const oldPath = process.env.PATH;
  t.after(() => { process.env.PATH = oldPath; });
  process.env.PATH = `${dir}:${oldPath}`;
  const nativeId = 20;
  const nativeRun = { id: nativeId, path: '.github/workflows/release.yml', event: 'workflow_dispatch',
    status: 'completed', conclusion: 'success', head_branch: 'dev', head_sha: baseSha,
    html_url: `https://github.com/${repository}/actions/runs/${nativeId}`,
    repository: { full_name: repository }, head_repository: { full_name: repository } };
  const nativeStatus = await runRelease({
    mode: 'hosted', operationDir: join(dir, 'native'),
    admittedNodeIds: ['mobile:build-ios', 'mobile:build-android', 'mobile:submit-ios', 'mobile:submit-android'],
    admit: () => ({ environment: 'production', sourceSha: baseSha, operationId,
      run: { id: nativeId, url: nativeRun.html_url, name: operationId, controlSha: baseSha, ciRunId: '19' } }),
    async dispatch(nodes) { return Object.fromEntries(nodes.map(({ id }) => [id, { sourceSha: baseSha }])); },
  });
  const archive = spawnSync('zip', ['-q', '-', 'release-status.json'], { cwd: join(dir, 'native') });
  assert.equal(archive.status, 0, archive.stderr.toString());
  assert.equal(nativeStatus.terminal, 'complete');
  const nativeArtifact = { id: 200, name: 'cli-release-operation-production', expired: false,
    digest: `sha256:${createHash('sha256').update(archive.stdout).digest('hex')}`, workflow_run: { id: nativeId, head_sha: baseSha } };
  await writeFile(join(dir, 'yarn'), `#!/bin/sh
test -z "$RELEASE_BOT_PRIVATE_KEY" || exit 81
echo '{"hash":"fixture","sources":[{"type":"contents","id":"native","hash":"same"}]}'
`, { mode: 0o755 });
  async function serveCi(sourceSha, extraLanes = [], variables = {}, { run = {}, contracts = {}, completeAfter } = {}) {
    await rm(appKeyReads, { force: true });
    const ciRun = run === null ? null : {
      id: 21, path: '.github/workflows/tests.yml', head_sha: sourceSha, head_branch: 'hotfix/fixture',
      event: 'push', head_repository: { full_name: repository }, status: 'completed', conclusion: 'success',
      ...run,
    };
    await writeFile(join(dir, 'gh'), `#!/usr/bin/env node
const { appendFileSync, existsSync, watchFile, unwatchFile, writeFileSync } = require('node:fs');
const { join } = require('node:path');
if (process.argv.join(' ').includes('status=in_progress')) process.exit(0);
const route = process.argv[3] ?? '';
if (process.argv[2] === 'api' && route.startsWith('repos/${repository}/actions/variables/')) {
  const name = route.split('/').at(-1);
  appendFileSync(${JSON.stringify(appKeyReads)}, name + '\\n');
  const value = ${JSON.stringify(variables)}[name];
  if (value === undefined) process.exit(1);
  console.log(JSON.stringify({ name, value }));
}
else if (route.includes('/workflows/release.yml/runs?')) console.log(JSON.stringify({ workflow_runs: [${JSON.stringify(nativeRun)}] }));
else if (route.includes('/runs/20/artifacts?')) console.log(JSON.stringify([{ artifacts: [${JSON.stringify(nativeArtifact)}] }]));
else if (route.endsWith('/artifacts/200/zip')) process.stdout.write(Buffer.from('${archive.stdout.toString('base64')}', 'base64'));
else if (process.argv[2] === 'api' && route === 'repos/${repository}/actions/runs/21') {
  const run = ${JSON.stringify(ciRun)};
  if (!run) {
    console.error('HTTP 404: CI run not found');
    process.exit(1);
  }
  const completionMarker = ${JSON.stringify(completeAfter ?? '')};
  const report = () => console.log(JSON.stringify(completionMarker && existsSync(completionMarker)
    ? { ...run, status: 'completed', conclusion: 'success' } : run));
  if (completionMarker && process.argv.includes('--include') && !existsSync(completionMarker)) {
    // Both the coordinator and the unsigned worker must make progress for CI to settle.
    const timer = setTimeout(() => {
      unwatchFile(completionMarker);
      console.log(JSON.stringify({ ...run, status: 'completed', conclusion: 'failure' }));
    }, 10000);
    function finish() {
      if (!existsSync(completionMarker)) return;
      unwatchFile(completionMarker);
      clearTimeout(timer);
      report();
    }
    watchFile(completionMarker, { interval: 20 }, finish);
    finish();
  } else report();
}
else if (process.argv[2] === 'run' && process.argv[3] === 'download') writeFileSync(join(process.argv.at(-1), 'ci-summary.json'), JSON.stringify(${JSON.stringify({
  schemaVersion: 1, runId: '21', sourceSha, failures: [], lanes: [
    { id: 'ci_plan', result: 'success', outputs: Object.fromEntries(classifiers.map((id) => [`run_${id}`, 'false'])) },
    { id: 'trusted_ref_guard', result: 'success' },
    { id: 'release-contracts', result: 'success', outputs: { source_suite: 'release-contracts', source_sha: sourceSha, source_profile: 'stable', source_policy: 'production', ...contracts } },
    ...hotfixCoreLanes.map(id => ({ id, result: 'success' })),
    ...extraLanes,
  ],
})}));
else process.exit(91);
`, { mode: 0o755 });
  }
  const ids = (admitted) => planGraph(admitted).map(({ id }) => id);
  async function prepareHotfix(inputs, bindAnalysis = (analysis) => analysis) {
    const env = { ...process.env, GITHUB_REPOSITORY: repository, GITHUB_REF_NAME: 'dev', GITHUB_EVENT_NAME: 'workflow_dispatch',
      CONTROL_SHA: changed, INPUTS: JSON.stringify(inputs), GITHUB_OUTPUT: join(dir, 'hotfix-analysis-output'),
    };
    await rm(env.GITHUB_OUTPUT, { force: true });
    const isolated = spawnSync(process.execPath, [join(repoRoot, 'scripts/pipeline/release/prepare-hosted-release.mjs'), '--analyze-hotfix'], {
      cwd: root, encoding: 'utf8', env,
    });
    assert.equal(isolated.status, 0, isolated.stderr);
    const analysis = JSON.parse((await readFile(env.GITHUB_OUTPUT, 'utf8')).trim().slice('analysis='.length));
    await rm(nativeInstall, { force: true });
    const prepared = await prepareHostedRelease(hostedReleaseRequestFromEnvironment(env), {
      repoRoot: root, env: { ...env, HOTFIX_ANALYSIS: JSON.stringify(bindAnalysis(analysis)), RELEASE_BOT_PRIVATE_KEY: 'fixture-key' },
    });
    await assert.rejects(readFile(nativeInstall), { code: 'ENOENT' }, 'the coordinator repeated the native comparison');
    return prepared;
  }
  async function hosted(sourceSha, publishUiWeb, deployTargets = 'server_runner,ui', uiExpoAction = 'none') {
    const inputs = request(sourceSha, publishUiWeb, deployTargets).dispatchPlan.hostedDispatch.inputs;
    inputs.ui_expo_action = uiExpoAction;
    return admitRelease({ ...await prepareHotfix(inputs), entry: 'hosted', repoRoot: root });
  }

  await t.test('local dev consumes the canonical production contract summary and plans issue advancement', async () => {
    const head = git('rev-parse', 'HEAD');
    git('tag', 'ui-web-dev', baseSha);
    const tests = parse(await readFile(join(repoRoot, '.github/workflows/tests.yml'), 'utf8'));
    const output = tests.jobs.ci_summary.steps.find(({ id }) => id === 'summary');
    const proof = { ...tests.jobs['release-contracts'].outputs, source_sha: head };
    const needs = Object.fromEntries(DEFAULT_RELEASE_CI_LANES.map((id) => [id, { result: 'success' }]));
    needs.ci_plan.outputs = Object.fromEntries(classifiers.map((id) => [`run_${id}`, String(id === 'release_contracts')]));
    needs['release-contracts'] = { result: 'success', outputs: proof };
    execFileSync('bash', ['-c', output.run], { cwd: dir, env: { ...process.env, GITHUB_OUTPUT: '',
      CI_RUN_ID: '21', CI_SOURCE_SHA: head, NEEDS_JSON: JSON.stringify(needs) } });
    const run = { id: 21, path: '.github/workflows/tests.yml', head_sha: head, head_branch: 'dev',
      event: 'push', head_repository: { full_name: repository }, status: 'completed', conclusion: 'success' };
    const ciCompleted = join(dir, 'dev-ci-completed');
    await writeFile(ciCompleted, '');
    await writeFile(join(dir, 'gh'), `#!/bin/sh
case "$*" in
  *status=in_progress*) exit 0;;
  api*--include) touch '${ciCompleted}'; echo '${JSON.stringify(run)}';;
  api*) if [ -f '${ciCompleted}' ]; then echo '${JSON.stringify(run)}'
    else echo '${JSON.stringify({ ...run, status: 'queued', conclusion: null })}'; fi;;
  "run download"*) for last do :; done; cp '${join(dir, 'ci-summary.json')}' "$last/ci-summary.json";;
  *) exit 91;;
esac
`, { mode: 0o755 });
    const request = { repoRoot: root, repository, environment: 'dev', profile: 'integrated',
      sourceSha: head, controlSha: head, entry: 'local', ciRunId: '21', deployTargets: ['cli'] };
    const admitted = await admitRelease(request);
    assert.equal(admitted.sourceContractsResult, 'success');
    assert.equal(admitted.devHeadSha, head);
    assert.ok(ids(admitted).includes('terminal:issues'));
    assert.equal(admitted.risks.mysqlContract, false);
    assert.equal(admitted.risks.platformServices, false);

    const nightly = hostedReleaseRequestFromEnvironment({ GITHUB_EVENT_NAME: 'schedule', GITHUB_REPOSITORY: repository });
    for (const queuedRequest of [request, { ...request, ...nightly, entry: 'hosted', sourceSha: head, ciRunId: '21' }]) {
      await rm(ciCompleted, { force: true });
      const queued = await admitRelease(queuedRequest, { deferSourceEvidence: true });
      assert.equal(queued.sourceSha, head);
      assert.equal(queued.ciRunId, '21');
      await assert.rejects(readFile(ciCompleted), { code: 'ENOENT' });
      assert.equal((await queued.verifySource()).sourceContractsResult, 'success');
    }
  });

  await t.test('hosted CLI refuses missing hotfix analysis before reading native baselines or installing', async () => {
    await serveCi(changed);
    const inputs = request(changed, true, 'cli,server,server_runner,ui,docs,website').dispatchPlan.hostedDispatch.inputs;
    inputs.ui_expo_action = 'ota';
    inputs.dry_run = true;
    const result = spawnSync(process.execPath, ['scripts/pipeline/run.mjs', 'release', '--run', 'hosted',
      '--out', join(dir, 'missing-hotfix-analysis')], {
      cwd: repoRoot, encoding: 'utf8',
      env: { ...process.env, HAPPIER_PIPELINE_REPO_ROOT: root, GITHUB_REPOSITORY: repository,
        GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF_NAME: 'dev', GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1',
        CONTROL_SHA: changed, INPUTS: JSON.stringify(inputs), HOTFIX_ANALYSIS: '', RELEASE_BOT_PRIVATE_KEY: 'fixture-key' },
    });
    await assert.rejects(readFile(nativeInstall), { code: 'ENOENT' }, 'the coordinator reached the native install boundary');
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, /missing isolated hotfix analysis/u);
  });

  await t.test('the isolated output is bound to the exact candidate and base ref', async () => {
    await serveCi(changed);
    const inputs = request(changed, true, 'cli,server,server_runner,ui,docs,website').dispatchPlan.hostedDispatch.inputs;
    inputs.ui_expo_action = 'ota';
    for (const override of [{ head: serverOnly }, { baseRef: 'cli-v1.2.3' }]) {
      await assert.rejects(prepareHotfix(inputs, (analysis) => ({ ...analysis, ...override })),
        /does not match the authorized source SHA and base ref/u);
    }
  });

  async function localCli(args, grant, env = {}) {
    const packet = join(dir, 'approved.json');
    if (grant) await writeFile(packet, JSON.stringify(grant));
    const darwin = 'data:text/javascript,Object.defineProperty(process,"platform",{value:"darwin"})';
    return spawnSync(process.execPath, ['--import', darwin, 'scripts/pipeline/run.mjs', 'release', '--run', 'local',
      '--ci-run-id', '21', '--dry-run', ...(grant ? ['--approved-intent', packet] : []), ...args,
    ], { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, HOME: dir, HAPPIER_PIPELINE_REPO_ROOT: root,
      GITHUB_ACTIONS: '', POSTHOG_API_KEY: '', SENTRY_DSN: '', RELEASE_BOT_PRIVATE_KEY: 'fixture-key', ...env } });
  }

  await installDarwinCopyFixture(dir);
  await writeFile(join(dir, 'corepack'), `#!/bin/sh
test -z "$RELEASE_BOT_PRIVATE_KEY" || exit 81
case " $* " in
  *" yarn install "*" --prefer-offline "*) exit 0 ;;
  *" yarn install "*) echo "candidate install did not prefer cached downloads" >&2; exit 82 ;;
  *) exit 0 ;;
esac
`, { mode: 0o755 });
  await writeFile(join(dir, 'security'), '#!/bin/sh\nexit 44\n', { mode: 0o755 });
  await t.test('pending exact hotfix CI admits only unsigned work and resume checks the bound proof again', async () => {
    const built = join(dir, 'hotfix-build-complete');
    const sourceSha = scopedSource(['apps/server/package.json', 'packages/relay-server/package.json'], {
      'scripts/pipeline/release/publish-server-runtime.mjs': `
        import assert from 'node:assert/strict';
        import { execFileSync } from 'node:child_process';
        import { mkdirSync, writeFileSync } from 'node:fs';
        assert.equal(process.env.RELEASE_BOT_PRIVATE_KEY, undefined);
        assert.equal(process.argv[process.argv.indexOf('--phase') + 1], 'build-candidate');
        mkdirSync('dist/release-assets/server', { recursive: true });
        writeFileSync('dist/release-assets/server/fixture.tar.gz', 'unsigned');
        writeFileSync(${JSON.stringify(built)}, execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
      `,
    });
    const input = request(sourceSha, false, 'server,server_runner');
    const operationDir = join(dir, 'overlap-operation');
    const mode = { repoRoot: root, mode: 'local', operationDir, dryRun: true };
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    try {
      for (const [run, reason] of [
        [null, /HTTP 404: CI run not found/u],
        [{ conclusion: 'failure' }, /not a successful canonical push CI/u],
        [{ status: 'queued', conclusion: null, head_sha: changed }, /not a successful canonical push CI/u],
      ]) {
        await serveCi(sourceSha, [], {}, { run });
        await assert.rejects(runReleaseOperation(input, mode), reason);
        await assert.rejects(readFile(built), { code: 'ENOENT' });
      }

      const run = { status: 'in_progress', conclusion: null };
      await serveCi(sourceSha, [], {}, { run, completeAfter: built });
      const workflow = parse(await readFile(join(repoRoot, '.github/workflows/release.yml'), 'utf8'));
      const dispatchRequest = { ...input, versions: { server: '1.2.4' } };
      async function admitWorker(id, output) {
        const node = RELEASE_NODES.find((candidate) => candidate.id === id);
        const inputs = projectHostedReleaseNodeInputs([node], dispatchRequest, () => undefined);
        const worker = await nodeRequestFromWorkflow(workflow, inputs, repository);
        return admitHostedNodes(worker, { repoRoot: root, output });
      }
      const admittedBuild = join(dir, 'overlap-build-node.json');
      await admitWorker('server:build', admittedBuild);
      const worker = JSON.parse(await readFile(admittedBuild, 'utf8'));
      assert.deepEqual(worker.nodes, ['server:build']);
      assert.equal(worker.sourceSha, sourceSha);
      assert.equal(worker.ciRunId, '21');
      const admittedSigner = join(dir, 'overlap-sign-node.json');
      await assert.rejects(admitWorker('server:sign-darwin', admittedSigner), /not a successful canonical push CI/u);
      await assert.rejects(readFile(admittedSigner), { code: 'ENOENT' });

      const status = await runReleaseOperation(input, mode);
      assert.equal(await readFile(built, 'utf8'), sourceSha);
      assert.equal(status.terminal, 'complete');
      assert.equal(status.surfaces.find(({ id }) => id === 'server:build')?.result, 'success');

      const resume = () => runReleaseOperation({ ...input, sourceSha: undefined, ciRunId: undefined }, {
        ...mode, resumeOperation: input.operationId,
      });
      await rm(built);
      for (const contracts of [{ source_sha: changed }, { source_profile: 'integrated' }]) {
        await serveCi(sourceSha, [], {}, { contracts });
        await assert.rejects(resume(), /Hotfix requires exact-SHA release-contracts proof for stable production/u);
      }
      await serveCi(sourceSha);
      assert.equal((await resume()).terminal, 'complete');
      await assert.rejects(readFile(built), { code: 'ENOENT' }, 'resume rebuilt its completed unsigned candidate');
      const statusPath = join(operationDir, 'release-status.json');
      const saved = JSON.parse(await readFile(statusPath, 'utf8'));
      const currentControl = saved.run.controlSha;
      await writeFile(statusPath, JSON.stringify({ ...saved, run: { ...saved.run, controlSha: sourceSha } }));
      assert.equal((await resume()).run.controlSha, currentControl, 'a corrected control resumes the same operation');
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  async function localAppRelease(id, { source, ui_expo_action = 'none', desktop_mode = 'build_and_publish' }, env) {
    const operationId = `rel_hotfix_${id}`;
    const grant = request(source, ui_expo_action === 'ota', 'ui').packet({ ui_expo_action, desktop_mode, hmaint_operation_id: operationId });
    const result = await localCli([], grant, env);
    assert.match(result.stdout, new RegExp(`\\[release\\] ${operationId} control=${changed} source=${source} status=`, 'u'), result.stderr);
    const status = JSON.parse(await readFile(join(dir, '.happier', 'release-operations', operationId, 'release-status.json'), 'utf8'));
    return { ...result, surfaces: status.surfaces };
  }

  await t.test('production desktop reaches the local build worker with repository app keys', async () => {
    const source = scopedSource([], { 'apps/ui/src-tauri/fixture.rs': '// desktop change' });
    await serveCi(source, [], appKeys);
    const result = await localAppRelease('desktop_with_keys', { source });
    // Stop at the build boundary, after admission, without running a Mac toolchain.
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /fixture desktop build reached/u);
    assert.ok(result.surfaces.length > 0 && result.surfaces.every(({ id }) => id.startsWith('desktop:build-')));
    assert.ok(result.stderr.includes(JSON.stringify(expectedBuildKeys)), result.stderr);
    assert.deepEqual((await readFile(appKeyReads, 'utf8')).trim().split('\n').sort(), Object.keys(appKeys).sort());
  });

  await t.test('production desktop refuses missing repository app keys before reaching the local build worker', async () => {
    const source = scopedSource([], { 'apps/ui/src-tauri/fixture.rs': '// desktop change' });
    await serveCi(source);
    const result = await localAppRelease('desktop_no_keys', { source });
    assert.equal(result.status, 1, result.stderr);
    assert.doesNotMatch(result.stderr, /fixture desktop build reached/u);
    assert.match(result.stderr, /POSTHOG_API_KEY is missing.*SENTRY_DSN is missing/u);
    assert.match(result.stderr, /GitHub repository variables.*happier-dev\/happier/u);
    assert.deepEqual((await readFile(appKeyReads, 'utf8')).trim().split('\n').sort(), Object.keys(appKeys).sort());
  });

  await t.test('production OTA keeps the supplied app key and fetches the missing variable for both platforms', async () => {
    const source = scopedSource(['apps/ui/package.json', 'scripts/pipeline/expo/ota-update.mjs'], {
      'scripts/pipeline/release/build-ui-web-bundle.mjs': `
        import { mkdirSync, writeFileSync } from 'node:fs';
        mkdirSync('dist/release-assets/ui-web', { recursive: true });
        writeFileSync('dist/release-assets/ui-web/fixture.tar.gz', 'fixture');
      `,
    });
    await serveCi(source, [], appKeys);
    const env = { POSTHOG_API_KEY: 'phc_fromEnv' };
    const result = await localAppRelease('ota_only', { source, ui_expo_action: 'ota', desktop_mode: 'none' }, env);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.surfaces.map(({ id, result }) => [id, result]).sort(),
      [['mobile:prepare-ota', 'success'], ['ui-web:build', 'success']]);
    const workers = result.stdout.split('\n').filter((line) => line.startsWith('fixture OTA preparation'));
    assert.deepEqual(workers, Array(2).fill(`fixture OTA preparation ${JSON.stringify([env.POSTHOG_API_KEY, appKeys.SENTRY_DSN])}`));
    assert.equal(await readFile(appKeyReads, 'utf8'), 'SENTRY_DSN\n');
  });

  await t.test('local dev validates the public target list and selects web from ui', async () => {
    const invalid = await localCli(['--channel', 'dev', '--source-sha', changed, '--deploy-targets', 'ui_web']);
    assert.match(invalid.stderr, /unsupported target 'ui_web'/u);
    const { products } = resolveReleaseGraphProducts({ environment: 'dev', deployTargets: ['cli', 'ui'] });
    assert.equal(products['ui-web'], true);
    const ota = planGraph({ environment: 'dev', deployTargets: ['ui'], uiExpoAction: 'ota', desktopMode: 'none' });
    assert.deepEqual(ota.map(({ id }) => id), ['mobile:prepare-ota', 'mobile:publish-ota']);
    const web = planGraph({ environment: 'dev', deployTargets: ['ui'], uiExpoAction: 'none', desktopMode: 'none' });
    assert.ok(web.some(({ id }) => id === 'ui-web:promote'));
    assert.ok(web.every(({ id }) => id.startsWith('ui-web:') || id.startsWith('terminal:')));
  });

  await t.test('approved packets select the requested production deploy chains', async () => {
    await serveCi(changed);
    for (const targets of ['docs', 'website', 'docs,website', 'server', 'server,ui']) {
      const requested = targets.split(',');
      const source = scopedSource(requested.flatMap((id) => ({
        docs: ['apps/docs/fixture.md'], website: ['apps/website/fixture.md'],
        server: ['apps/server/package.json', 'packages/relay-server/package.json'], ui: ['apps/ui/package.json'],
      })[id]));
      await serveCi(source);
      const input = request(source, requested.includes('ui'), targets);
      if (requested.includes('ui')) {
        input.approvedIntent.hostedDispatch.inputs.ui_expo_action = 'ota';
        input.dispatchPlan.hostedDispatch.inputs.ui_expo_action = 'ota';
      }
      if (requested.every((target) => ['docs', 'website'].includes(target))) {
        const result = await localCli([], input.approvedIntent);
        assert.equal(result.status, 0, result.stderr);
      }
      const admitted = await admitRelease(input);
      const expected = requested.flatMap((target) => {
        if (target === 'server') return ['docker:hosted-server', 'deploy:ref-server', 'deploy:server', 'deploy:verify-server'];
        if (target === 'ui') return ['docker:hosted-ui', 'deploy:ref-ui', 'deploy:ui'];
        return [`deploy:${target}`];
      });
      assert.deepEqual(ids(admitted).filter((id) => id.startsWith('deploy:') || id.startsWith('docker:hosted-')).sort(), expected.sort(), targets);
    }
  });

  await t.test('unchanged server and web leave existing immutable tags alone', async () => {
    await serveCi(unchanged);
    await assert.rejects(hosted(unchanged, false, 'ui'), { code: 'HOTFIX_SCOPE_CHANGED' });
    const local = await admitRelease(request(unchanged, false, 'docs'));
    assert.deepEqual(ids(local), ids(await hosted(unchanged, false, 'docs')));
    assert.deepEqual(ids(local), []);
  });

  await t.test('F1 consumes the changed server hotfix grant through the same graph as hosted', async () => {
    await serveCi(serverOnly);
    const local = await admitRelease(request(serverOnly, false, 'server,server_runner'));
    const hostedIds = ids(await hosted(serverOnly, false, 'server,server_runner'));
    assert.deepEqual(ids(local), hostedIds);
    assert.ok(ids(local).includes('server:publish'));
    assert.ok(hostedIds.includes('deploy:verify-server'));

    const operated = new Set();
    function finish(node, env) {
      assert.ok(!operated.has(node.id), node.id);
      for (const dep of node.deps) assert.ok(operated.has(dep), `${dep} must precede ${node.id}`);
      if (node.build) assert.deepEqual(env, { PATH: '/fixture' });
      operated.add(node.id);
      return { version: '1.2.4' };
    }
    const status = await runRelease({
      mode: 'local', platform: 'darwin', operationDir: join(dir, 'f1'),
      env: { PATH: '/fixture', MINISIGN_SECRET_KEY: 'secret', SENTRY_AUTH_TOKEN: 'secret' },
      admit: () => admitRelease(request(serverOnly, false, 'server,server_runner')),
      execute: async (node, { env }) => {
        if (node.id === 'server:sign-darwin') assert.equal(node.placement, 'darwin');
        return finish(node, env);
      },
      dispatch: async (group) => Object.fromEntries(group.map((node) => [node.id, finish(node)])),
    });
    assert.deepEqual([...operated].sort(), hostedIds.sort());
    assert.equal(status.surfaces.find(({ id }) => id === 'server:promote').result, 'success');
  });
  await t.test('F1 approved CLI and server hotfix completes deployment while npm holds the production tail', async () => {
    const source = scopedSource(['apps/cli/package.json', 'apps/server/package.json', 'packages/relay-server/package.json']);
    await serveCi(source);
    const input = request(source, false, 'cli,server,server_runner');
    const npm = Promise.withResolvers();
    const deployment = Promise.withResolvers();
    const rolling = Promise.withResolvers();
    const events = [];
    function finish(node) {
      for (const dep of node.deps) assert.ok(events.includes(dep), `${dep} must precede ${node.id}`);
      events.push(node.id);
      if (node.id === 'deploy:verify-server') deployment.resolve();
      if (node.id === 'cli:promote') rolling.resolve();
      return { sourceSha: source, version: '1.2.4' };
    }
    const result = runRelease({
      mode: 'local', platform: 'darwin', operationDir: join(dir, 'f1-cli-server'),
      admit: () => admitRelease(input),
      execute: async (node) => finish(node),
      async dispatch(group) {
        if (group.some(({ id }) => id === 'npm:publish')) await npm.promise;
        return Object.fromEntries(group.map((node) => [node.id, finish(node)]));
      },
    });
    try {
      await Promise.race([Promise.all([deployment.promise, rolling.promise]), result]);
      for (const id of ['server:publish', 'server:validate', 'docker:hosted-server', 'deploy:ref-server',
        'deploy:server', 'deploy:verify-server', 'cli:promote']) assert.ok(events.includes(id), id);
      for (const id of ['terminal:main', 'terminal:latest', 'terminal:issues']) assert.ok(!events.includes(id), id);
    } finally {
      npm.resolve();
    }
    const status = await result;
    for (const [before, after] of [['npm:publish', 'terminal:main'], ['terminal:main', 'terminal:latest'],
      ['terminal:latest', 'terminal:issues']]) {
      assert.ok(events.indexOf(before) >= 0 && events.indexOf(after) > events.indexOf(before), after);
    }
    assert.equal(status.terminal, 'complete');
    assert.ok(!events.includes('terminal:sync-dev'), 'a hotfix must not sync dev');
  });

  await t.test('hosted admission runs missing risk suites and reuses exact CI proof', async () => {
    const platformLanes = ['self-host-systemd-e2e', 'self-host-launchd-e2e', 'self-host-schtasks-e2e', 'self-host-daemon-e2e']
      .map((id) => ({ id, result: 'success' }));
    for (const [lanes, risks, expected] of [
      [[], { mysqlContract: true, platformServices: true, trustRoots: true },
        { contracts: false, mysql: true, platform: true, trustRoots: true }],
      [platformLanes, { mysqlContract: true, platformServices: true, trustRoots: true },
        { contracts: false, mysql: true, platform: false, trustRoots: true }],
      [platformLanes, { mysqlContract: false, platformServices: true, trustRoots: false }, null],
    ]) {
      await serveCi(serverOnly, lanes);
      const inputs = request(serverOnly, false, 'server,server_runner').dispatchPlan.hostedDispatch.inputs;
      const prepared = await prepareHotfix(inputs);
      let selection;
      const admitted = await admitRelease({ ...prepared, entry: 'hosted', repoRoot: root, risks }, {
        dispatchSourceValidation: async (input) => {
          assert.equal(input.sourceSha, serverOnly);
          assert.equal(input.sourceBranch, 'dev');
          assert.equal(input.profile, 'hotfix');
          selection = input.needs;
          return async () => ({ validatedSourceSha: serverOnly, gates: {
            mysql: 'success', platform: 'success', trustRoots: 'success',
          } });
        },
      });
      assert.equal(admitted.sourceContractsResult, 'success');
      assert.deepEqual(selection ?? null, expected);
    }
  });

  await t.test('hosted web reuses an existing exact-source candidate', async () => {
    await serveCi(changed);
    assert.ok(ids(await hosted(changed, true, 'cli,server,server_runner,ui,docs,website', 'ota')).includes('ui-web:publish'));
    git('tag', 'ui-web-v1.2.4', changed);
    const reused = await hosted(changed, true, 'cli,server,server_runner,ui,docs,website', 'ota');
    assert.ok(ids(reused).includes('ui-web:verify'));
    assert.ok(!ids(reused).includes('ui-web:publish'));
  });
  await t.test('local hotfix refuses an unapproved native store build', async () => {
    const nativeChanged = await commit({
      'apps/ui/package.json': JSON.stringify({ version: '1.2.5', happierExpoRuntimeVersion: 'new-runtime' }),
      'apps/ui/ios/NativeFixture.m': 'native change',
    });
    git('update-ref', 'refs/heads/hotfix/fixture', nativeChanged);
    await serveCi(nativeChanged);
    const input = request(nativeChanged, true, 'cli,server,server_runner,ui,docs,website');
    input.controlSha = nativeChanged;
    for (const packet of [input.approvedIntent, input.dispatchPlan]) Object.assign(packet.hostedDispatch.inputs, {
      ui_expo_action: 'ota', workflow_control_sha: nativeChanged,
    });
    await assert.rejects(admitRelease(input), { code: 'HOTFIX_SCOPE_CHANGED' });
  });
});

test('hosted tail uses its scoped token and binds promotion to admitted source', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-tail-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sha = 'a'.repeat(40);
  const github = join(dir, 'scripts', 'pipeline', 'github');
  const log = join(dir, 'args.json');
  await mkdir(github, { recursive: true });
  await writeFile(join(github, 'promote-branch.mjs'), `
    import { writeFileSync } from 'node:fs';
    writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), token: process.env.GH_TOKEN }));
  `);
  const env = { PATH: `${dir}:${process.env.PATH}`, GH_TOKEN: 'scoped-token' };
  const executor = createReleaseNodeExecutor({ controlRoot: dir, env,
    secrets: async () => ({ env, secretValues: [] }), artifactDir: (id) => join(dir, id.replace(':', '-')) });
  for (const [id, profile, resetMain, source, target, mode] of [
    ['terminal:main', 'hotfix', false, sha, 'main', 'fast_forward'],
    ['terminal:main', 'stable', true, 'dev', 'main', 'reset'],
    ['terminal:sync-dev', 'stable', true, 'main', 'dev', 'fast_forward'],
  ]) {
    await executor.execute(RELEASE_NODES.find(node => node.id === id), { admitted: {
      entry: 'node', repository: 'happier-dev/happier', environment: 'production', profile, sourceSha: sha, sourceBranch: 'dev', resetMain,
    } });
    const output = JSON.parse(await readFile(log, 'utf8'));
    assert.equal(output.token, 'scoped-token');
    assert.deepEqual(output.args, ['--source', source, '--source-sha', sha, '--target', target, '--mode', mode,
      '--allow-reset', String(mode === 'reset'), '--confirm', `${mode === 'reset' ? 'reset' : 'promote'} ${target} from ${source}`,
      ...(target === 'dev' ? ['--preserve-target-descendant'] : [])]);
  }
});

test('terminal verification reads remote rolling tags without writing to the shallow control checkout', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-tail-verification-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const origin = join(dir, 'origin');
  const control = join(dir, 'control');
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(dir, 'init', '-b', 'dev', origin);
  git(origin, 'commit', '--allow-empty', '-m', 'admitted source');
  const sourceSha = git(origin, 'rev-parse', 'HEAD');
  git(origin, 'tag', 'cli-dev');
  git(origin, 'tag', '-a', 'stack-dev', '-m', 'rolling release');
  git(origin, 'commit', '--allow-empty', '-m', 'workflow control');
  const otherSha = git(origin, 'rev-parse', 'HEAD');
  git(dir, 'clone', '--depth=1', '--no-tags', pathToFileURL(origin).href, control);
  assert.throws(() => git(control, 'cat-file', '-e', sourceSha));
  // Model another fetch already holding the shallow repository's write lock.
  await writeFile(join(control, '.git', 'shallow.lock'), '');
  const releaseShaFile = join(dir, 'release-sha');
  await writeFile(releaseShaFile, sourceSha);
  await writeFile(join(dir, 'gh'), `#!/bin/sh
test "$GH_TOKEN" = scoped-token && test -z "$RELEASE_BOT_APP_ID" || exit 1
echo "{\\"target_commitish\\":\\"$(cat "${releaseShaFile}")\\"}"
`, { mode: 0o755 });
  const env = { PATH: `${dir}:${process.env.PATH}`, GH_TOKEN: 'scoped-token', RELEASE_BOT_APP_ID: 'must-not-leak' };
  const { execute } = createReleaseNodeExecutor({ controlRoot: control, env,
    secrets: async () => assert.fail('rolling readback must not acquire write credentials'),
    artifactDir: (id) => join(dir, id.replace(':', '-')) });
  const node = RELEASE_NODES.find(({ id }) => id === 'terminal:verify');
  const admitted = { repository: 'happier-dev/happier', environment: 'dev', sourceSha, resumeRollingComplete: { stack: true } };
  const context = { admitted, out: (id) => id === 'cli:promote' ? { tag: 'cli-dev' } : undefined };
  assert.deepEqual(await execute(node, context), { sourceSha });

  await writeFile(releaseShaFile, otherSha);
  await assert.rejects(execute(node, context), /release target does not match/u);
  await writeFile(releaseShaFile, sourceSha);
  git(origin, 'tag', '-f', 'stack-dev', otherSha);
  await assert.rejects(execute(node, context), /stack-dev tag does not match/u);
  git(origin, 'tag', '-f', 'stack-dev', sourceSha);
  git(origin, 'tag', '-f', 'cli-dev', otherSha);
  await assert.rejects(execute(node, context), /cli-dev tag does not match/u);
});

test('zero-suite CLI validation consumes the verified candidate without dispatching', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-no-suites-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  const version = JSON.parse(execFileSync('git', ['show', `${sha}:apps/cli/package.json`], { cwd: repoRoot })).version;
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const oldEnv = process.env;
  process.env = { ...oldEnv, PATH: `${operationDir}:${oldEnv.PATH}`, GITHUB_RUN_ID: '', GITHUB_RUN_ATTEMPT: '' };
  t.after(() => { process.env = oldEnv; });
  t.mock.method(globalThis, 'fetch', async (url) => url.endsWith('/installation')
    ? Response.json({ id: 123 })
    : Response.json({ token: 'fixture-installation', expires_at: new Date(Date.now() + 3600000).toISOString() }));
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' });
  await writeFile(join(operationDir, 'security'), `#!/bin/sh
printf '%s' '${JSON.stringify({ RELEASE_BOT_APP_ID: '123', RELEASE_BOT_PRIVATE_KEY: key })}'
`, { mode: 0o755 });
  await writeFile(join(operationDir, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args.includes('repos/happier-dev/happier/actions/workflows/release-verify.yml/dispatches')) {
  console.error('unexpected release-verify dispatch');
  process.exit(91);
}
if (args.includes('repos/happier-dev/happier/actions/workflows/release.yml/dispatches')) console.log('{"workflow_run_id":42}');
else if (args.includes('repos/happier-dev/happier/actions/runs/42')) console.log('{"status":"completed","conclusion":"success"}');
else if (args[0] === 'run' && args[1] === 'download') {
  const artifact = path.join(args.at(-1), 'release-node-cli-verify');
  fs.mkdirSync(artifact);
  fs.writeFileSync(path.join(artifact, 'node-result.json'), JSON.stringify({ sourceSha: '${sha}', version: '${version}' }));
} else process.exit(92);
`, { mode: 0o755 });
  const status = await runReleaseOperation({ repository: 'happier-dev/happier', environment: 'production',
    operationId: 'rel_no_suites', profile: 'hotfix', sourceBinarySmokeValidated: true, sourceSha: sha, controlSha: sha, ciRunId: '23', versions: { cli: version } },
  { repoRoot, mode: 'local', operationDir, admittedNodeIds: ['cli:verify', 'cli:validate'] });
  const validated = status.surfaces.find(({ id }) => id === 'cli:validate');
  assert.equal(validated.result, 'success');
  assert.equal(validated.identity.version, version);
  assert.equal(validated.identity.hostedRun, undefined);
});

test('production OTA-only requests schedule the same release-notes assets as web releases', () => {
  const request = { environment: 'production', profile: 'hotfix', uiExpoAction: 'ota', desktopMode: 'none' };
  const graph = planGraph(request);
  assert.ok(graph.find(({ id }) => id === 'mobile:publish-ota').deps.includes('release-notes:publish'));
  assert.ok(graph.find(({ id }) => id === 'release-notes:publish').deps.includes('release-notes:build'));
  assert.ok(!graph.some(({ id }) => id.startsWith('ui-web:')));
});
