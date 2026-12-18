import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { planGraph, RELEASE_NODES } from './release-graph.mjs';

const sourceSha = 'a'.repeat(40);
const controlSha = 'b'.repeat(40);
const operationId = 'rel_f1fixture';

async function fixture(t, environment, npmError, { mode = 'local', profile = 'stable' } = {}) {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-operation-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const { runRelease } = await import('./release-runner.mjs');
  const executed = [];
  const dispatched = [];
  const finished = new Set();
  let admissionCount = 0;
  let finishNpm;
  const npm = new Promise((resolve) => { finishNpm = resolve; });
  let markNpmStarted;
  const npmStarted = new Promise((resolve) => { markNpmStarted = resolve; });
  let markUsable;
  const cliUsable = new Promise((resolve) => { markUsable = resolve; });
  const result = runRelease({
    operationDir, mode, platform: 'darwin', env: { PATH: '/fixture', MINISIGN_SECRET_KEY: 'secret' },
    admit: async () => {
      admissionCount++;
      return { environment, sourceSha, controlSha, operationId, ciRunId: '23', repository: 'happier-dev/happier',
        profile, versions: { cli: environment === 'dev' ? '1.2.3-dev.1' : '1.2.3' },
        bumpPlan: { publish_cli_binaries: true, publish_cli: true } };
    },
    execute: async (node, { env, admitted }) => {
      executed.push(node.id);
      for (const dep of node.deps) assert.ok(finished.has(dep), `${dep} must finish before ${node.id}`);
      if (node.id.startsWith('cli:build-')) {
        assert.equal(env.MINISIGN_SECRET_KEY, undefined);
        assert.equal(env.PATH, '/fixture');
      }
      if (node.id === 'cli:promote') markUsable();
      finished.add(node.id);
      return { version: admitted.versions.cli };
    },
    dispatch: async (group, { onRun, detach }) => {
      const placement = group[0].placement;
      dispatched.push(placement);
      await onRun({ id: 21 + dispatched.length, url: `https://github.com/happier-dev/happier/actions/runs/${21 + dispatched.length}` });
      if (placement === 'npm-oidc') {
        markNpmStarted(detach);
        if (detach) return null;
        await npm;
        if (npmError) throw npmError;
      }
      for (const node of group) finished.add(node.id);
      return Object.fromEntries(group.map(({ id }) => [id, {}]));
    },
  });
  return { executed, dispatched, result, cliUsable, npmStarted, finishNpm, operationDir, count: () => admissionCount };
}

test('F1 builds selected CLI targets, leaves npm parallel with CLI promotion, and holds stable terminal steps', async (t) => {
  const f = await fixture(t, 'production');
  const error = f.result.then(() => new Promise(() => {}), (cause) => { throw cause; });
  await Promise.race([f.cliUsable, error]);
  assert.ok(!f.executed.some((id) => ['terminal:main', 'terminal:latest', 'terminal:sync-dev'].includes(id)));
  f.finishNpm();
  const status = await f.result;
  assert.equal(f.count(), 1);
  assert.deepEqual(f.dispatched.sort(), ['issues', 'issues', 'linux-arm64', 'linux-release-shared', 'linux-untrusted', 'npm-oidc', 'release-source-validation', 'release-verify', 'windows']);
  assert.ok(!f.executed.includes('cli:build-linux-x64'), 'the Mac has no native Linux x64 PTY binding');
  assert.ok(f.executed.includes('terminal:main'));
  assert.ok(f.executed.includes('terminal:latest'));
  assert.equal(status.surfaces.find(({ id }) => id === 'terminal:issues').result, 'success');
  assert.equal(f.executed.filter((id) => id.startsWith('cli:build-')).length, 4);
  assert.equal(new Set(f.executed).size, f.executed.length);
});

test('dev finishes with a durable pending npm URL while CLI is already usable', async (t) => {
  const f = await fixture(t, 'dev');
  const status = await f.result;
  f.finishNpm();
  assert.ok(f.executed.includes('cli:promote'));
  assert.deepEqual(f.executed.filter((id) => id.startsWith('terminal:')), ['terminal:verify']);
  const npm = status.surfaces.find(({ id }) => id === 'npm:publish');
  assert.equal(npm.result, 'pending');
  assert.match(npm.identity.hostedRun.url, /github\.com\/happier-dev\/happier\/actions\/runs\/\d+$/u);
  assert.equal(JSON.parse(await readFile(join(f.operationDir, 'release-status.json'))).operationId, operationId);
});

test('one source smoke overlaps CLI and server verification and gates both rolling promotions', async (t) => {
  const { runRelease } = await import('./release-runner.mjs');
  const operationDir = await mkdtemp(join(tmpdir(), 'release-source-smoke-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const events = [];
  const verified = new Set();
  let finishSmoke;
  const smoke = new Promise((resolve) => { finishSmoke = resolve; });
  const complete = (node) => {
    events.push(node.id);
    if (node.id === 'cli:verify' || node.id === 'server:verify') {
      verified.add(node.id);
      if (verified.size === 2) finishSmoke();
    }
    return { sourceSha };
  };
  await runRelease({
    operationDir, mode: 'local', platform: 'darwin',
    admit: () => ({ environment: 'dev', profile: 'integrated', sourceSha, controlSha, operationId,
      ciRunId: '23', repository: 'happier-dev/happier', deployTargets: ['cli', 'server_runner'] }),
    execute: async (node) => complete(node),
    dispatch: async (group) => {
      if (group[0].id === 'shared:source-binary-smoke') {
        events.push('smoke-started');
        await smoke;
      }
      return Object.fromEntries(group.map((node) => [node.id, complete(node)]));
    },
  });
  assert.equal(events.filter((id) => id === 'smoke-started').length, 1);
  for (const product of ['cli', 'server']) {
    const smokeStarted = events.indexOf('smoke-started');
    const verifiedAt = events.indexOf(`${product}:verify`);
    const smokePassed = events.indexOf('shared:source-binary-smoke');
    assert.ok(smokeStarted < verifiedAt && verifiedAt < smokePassed);
    assert.ok(smokePassed < events.indexOf(`${product}:promote`));
  }
});

test('a configured Mac builds the APK locally and feeds it to publication', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-apk-placement-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const { runRelease } = await import('./release-runner.mjs');
  const env = { JAVA_HOME: '/jdk17', ANDROID_HOME: '/android-sdk' };
  const cases = [
    { mode: 'local', env, expected: ['local build', 'local publish'] },
    { mode: 'local', env: { ANDROID_HOME: env.ANDROID_HOME }, expected: ['mobile-android remote build', 'local publish'] },
    { mode: 'hosted', env, expected: ['mobile-android remote build', 'linux-release-shared remote publish'] },
  ];
  for (const [index, scenario] of cases.entries()) {
    const steps = [];
    const artifact = { sourceSha, version: '1.2.3', artifact: 'happier.apk' };
    const status = await runRelease({
      mode: scenario.mode, env: scenario.env, platform: 'darwin', operationDir: join(operationDir, String(index)),
      admittedNodeIds: ['mobile:build-apk', 'mobile:publish-apk'],
      admit: () => ({ environment: 'dev', profile: 'dev', sourceSha, controlSha, operationId, ciRunId: '23',
        versions: { mobile: artifact.version } }),
      execute: async ({ id }, { out }) => {
        if (id === 'mobile:build-apk') {
          steps.push('local build');
          return artifact;
        }
        steps.push('local publish');
        assert.deepEqual(out('mobile:build-apk'), artifact);
        return { sourceSha, version: artifact.version };
      },
      dispatch: async ([node], { out }) => {
        const build = node.id === 'mobile:build-apk';
        steps.push(`${node.placement} remote ${build ? 'build' : 'publish'}`);
        if (!build) assert.deepEqual(out('mobile:build-apk'), artifact);
        return { [node.id]: artifact };
      },
    });
    assert.deepEqual(steps, scenario.expected);
    assert.equal(status.terminal, 'complete');
  }
});

for (const profile of ['stable', 'hotfix']) {
  test(`O1 hosted ${profile} verifies rolling references but holds all terminal writes for npm`, async (t) => {
    const f = await fixture(t, 'production', undefined, { mode: 'hosted', profile });
    const detached = await f.npmStarted;
    const pending = JSON.parse(await readFile(join(f.operationDir, 'release-status.json')));
    f.finishNpm();
    const status = await f.result;
    assert.equal(detached, false);
    for (const id of ['terminal:main', 'terminal:latest', 'terminal:issues']) {
      assert.equal(pending.surfaces.find((surface) => surface.id === id).result, 'pending');
      assert.equal(status.surfaces.find((surface) => surface.id === id).result, 'success');
    }
    assert.equal(status.surfaces.find(({ id }) => id === 'terminal:verify').result, 'success');
    assert.equal(status.surfaces.some(({ id }) => id === 'terminal:sync-dev'), profile !== 'hotfix');
  });
}

test('F4 resumes from the local status projection, reattaches to npm, and does not replay the published graph', async (t) => {
  const operation = await fixture(t, 'production');
  await Promise.race([Promise.all([operation.cliUsable, operation.npmStarted]), operation.result]);
  const observed = JSON.parse(await readFile(join(operation.operationDir, 'release-status.json')));
  const hostedRun = observed.surfaces.find(({ id }) => id === 'npm:publish').identity.hostedRun;
  operation.finishNpm();
  await operation.result;
  const { resolveReleaseResume } = await import('./resolve-release-resume.mjs');
  const { runRelease } = await import('./release-runner.mjs');
  const repository = 'happier-dev/happier';
  const resume = resolveReleaseResume({
    operationOrigin: true, status: observed, expected: { operationId, repository, channel: 'production' },
  });
  const result = await runRelease({
    mode: 'local', platform: 'darwin', operationDir: operation.operationDir, resume,
    // Source planning after publication can now see the immutable tag and select no new CLI work.
    admit: async () => ({ sourceSha, controlSha, operationId, ciRunId: '23', repository, environment: 'production',
      versions: { cli: '1.2.3' }, bumpPlan: { publish_cli: false, publish_cli_binaries: false } }),
    inspectCandidate: async () => ({ version: '1.2.3', tag: 'cli-v1.2.3', sourceSha }),
    inspectHostedRun: async () => ({ status: 'completed', conclusion: 'success' }),
    reattach: async (run, group) => {
      const [node] = group;
      const saved = observed.surfaces.find(({ id }) => id === node.id);
      assert.deepEqual(run, node.id === 'npm:publish' ? hostedRun : saved.identity.hostedRun);
      assert.ok(['npm:publish', 'homebrew:publish'].includes(node.id));
      return { [node.id]: { version: '1.2.3' } };
    },
    dispatch: async (group) => {
      const [node] = group;
      assert.ok(['homebrew:publish', 'terminal:issues'].includes(node.id));
      if (node.id === 'homebrew:publish') {
        assert.equal(observed.surfaces.find(({ id }) => id === node.id).result, 'pending');
      }
      return { [node.id]: {} };
    },
    execute: async (node) => {
      assert.match(node.id, /^terminal:/u, 'resume must reuse already published outputs');
      return {};
    },
  });
  assert.equal(result.surfaces.find(({ id }) => id === 'npm:publish').result, 'success');
});


test('F4 an interrupted hosted wait retains the accepted run identity for resume', async (t) => {
  const operation = await fixture(t, 'production', new Error('lost connection'));
  await operation.npmStarted;
  const before = JSON.parse(await readFile(join(operation.operationDir, 'release-status.json')));
  const run = before.surfaces.find(({ id }) => id === 'npm:publish').identity.hostedRun;
  operation.finishNpm();
  await assert.rejects(operation.result, /lost connection/u);
  const status = JSON.parse(await readFile(join(operation.operationDir, 'release-status.json')));
  const { resolveReleaseResume } = await import('./resolve-release-resume.mjs');
  const resume = resolveReleaseResume({ operationOrigin: true, status, expected: {
    operationId, repository: 'happier-dev/happier', channel: 'production',
  } });
  assert.deepEqual(resume.hostedRuns['npm:publish'], run);
});

test('F4 selected-node resume reattaches to npm and preserves the pending terminal nodes', async (t) => {
  const operation = await fixture(t, 'production');
  await Promise.race([Promise.all([operation.cliUsable, operation.npmStarted]), operation.result]);
  const observed = JSON.parse(await readFile(join(operation.operationDir, 'release-status.json')));
  observed.surfaces.find(({ id }) => id === 'terminal:latest').result = 'failed';
  const npmRun = observed.surfaces.find(({ id }) => id === 'npm:publish').identity.hostedRun;
  operation.finishNpm();
  await operation.result;

  const { resolveReleaseResume } = await import('./resolve-release-resume.mjs');
  const { runRelease } = await import('./release-runner.mjs');
  const repository = 'happier-dev/happier';
  const resume = resolveReleaseResume({ operationOrigin: true, status: observed, expected: {
    operationId, repository, channel: 'production',
  } });
  const options = {
    mode: 'local', platform: 'darwin', operationDir: operation.operationDir, resume,
    admit: async () => ({ sourceSha, controlSha, operationId, ciRunId: '23', repository, environment: 'production', versions: { cli: '1.2.3' } }),
    inspectCandidate: async () => ({ version: '1.2.3', tag: 'cli-v1.2.3', sourceSha }),
    inspectHostedRun: async () => ({ status: 'in_progress', conclusion: null }),
    reattach: async (run, group) => {
      assert.deepEqual(run, npmRun);
      assert.deepEqual(group.map(({ id }) => id), ['npm:publish']);
      return { 'npm:publish': { version: '1.2.3', hostedRun: run } };
    },
    dispatch: async (group) => {
      const [node] = group;
      assert.ok(['homebrew:publish', 'terminal:issues'].includes(node.id));
      if (node.id === 'homebrew:publish') {
        assert.equal(observed.surfaces.find(({ id }) => id === node.id).result, 'pending');
      }
      return { [node.id]: {} };
    },
    execute: async (node) => assert.fail(`selected-node resume must not execute ${node.id}`),
  };
  await assert.rejects(runRelease({ ...options, requestedNodeIds: ['another-product:publish'] }), /outside the resumed operation/u);
  const status = await runRelease({ ...options, requestedNodeIds: ['npm:publish'] });
  assert.equal(status.surfaces.find(({ id }) => id === 'npm:publish').result, 'success');
  assert.equal(status.surfaces.find(({ id }) => id === 'terminal:main').result, 'pending');
  assert.equal(status.surfaces.find(({ id }) => id === 'terminal:latest').result, 'failed');
  assert.equal(status.surfaces.find(({ id }) => id === 'cli:promote').result, 'success');
});

test('hosted CLI builds and Darwin signing start as soon as their own inputs are ready', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-hosted-build-batch-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const { runRelease } = await import('./release-runner.mjs');
  const pendingNative = Promise.withResolvers();
  const batches = [];
  const signing = Promise.withResolvers();
  const result = runRelease({
    mode: 'hosted', operationDir,
    execute: async ({ id }) => { assert.equal(id, 'terminal:verify'); return {}; },
    admit: async () => ({ environment: 'production', sourceSha, controlSha, operationId,
      ciRunId: '23', repository: 'happier-dev/happier', versions: { cli: '1.2.3' },
      bumpPlan: { publish_cli_binaries: true, publish_cli: false } }),
    dispatch: async (group) => {
      if (['windows', 'linux-arm64'].includes(group[0].placement)) await pendingNative.promise;
      if (group.some((node) => node.target)) batches.push(group.map(({ target }) => target).sort());
      if (group.some(({ id }) => id === 'cli:sign-darwin')) signing.resolve(true);
      return Object.fromEntries(group.map(({ id }) => [id, {}]));
    },
  });
  const signedEarly = await Promise.race([signing.promise, new Promise((resolve) => setImmediate(() => resolve(false)))]);
  const early = batches.flat();
  pendingNative.resolve();
  await result;
  assert.equal(signedEarly, true);
  assert.deepEqual(early.sort(), ['darwin-arm64', 'darwin-x64', 'linux-x64']);
  assert.deepEqual(batches.flat().sort(), ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'windows-x64']);
});

test('CLI candidate validation gates both rolling and npm, and npm starts during rolling promotion', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-cli-validation-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const { runRelease } = await import('./release-runner.mjs');
  const validate = Promise.withResolvers();
  const promote = Promise.withResolvers();
  const started = new Set();
  const result = runRelease({
    mode: 'hosted', operationDir,
    execute: async ({ id }) => { assert.equal(id, 'terminal:verify'); return {}; },
    admit: async () => ({ environment: 'production', sourceSha, controlSha, operationId,
      ciRunId: '23', repository: 'happier-dev/happier', versions: { cli: '1.2.3' },
      bumpPlan: { publish_cli_binaries: true, publish_cli: true } }),
    dispatch: async (group, { out }) => {
      for (const { id } of group) {
        started.add(id);
        if (id === 'cli:validate') {
          assert.ok(out('cli:verify'));
          await validate.promise;
        }
        if (id === 'cli:promote') await promote.promise;
      }
      return Object.fromEntries(group.map(({ id }) => [id, {}]));
    },
  });
  await new Promise(setImmediate);
  const startedBeforeValidation = [...started];
  validate.resolve();
  await new Promise(setImmediate);
  const npmDuringPromotion = started.has('npm:publish');
  promote.resolve();
  await result;
  assert.ok(startedBeforeValidation.includes('cli:validate'));
  assert.ok(!startedBeforeValidation.includes('cli:promote'));
  assert.ok(!startedBeforeValidation.includes('npm:publish'));
  assert.ok(npmDuringPromotion);
});

test('a detached npm dispatch surfaces errors raised after accepting the run', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-detach-error-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const { runRelease } = await import('./release-runner.mjs');
  await assert.rejects(runRelease({
    mode: 'hosted', operationDir,
    admit: async () => ({ environment: 'dev', sourceSha, controlSha, operationId,
      ciRunId: '23', repository: 'happier-dev/happier', versions: { cli: '1.2.3-dev.1' } }),
    dispatch: async (group, { onRun, detach }) => {
      if (detach) {
        onRun({ id: 21, url: 'https://github.com/happier-dev/happier/actions/runs/21' });
        await new Promise(setImmediate);
        throw new Error('npm handoff failed');
      }
      return Object.fromEntries(group.map(({ id }) => [id, {}]));
    },
  }), /npm handoff failed/);
});

test('hosted CLI, HStack and npm consume the same completed launcher run', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-shared-launcher-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const { runRelease } = await import('./release-runner.mjs');
  const { projectHostedReleaseNodeInputs } = await import('./run-release-operation.mjs');
  let launches = 0;
  const consumers = new Map();
  await runRelease({
    mode: 'hosted', operationDir,
    execute: async ({ id }) => { assert.equal(id, 'terminal:verify'); return {}; },
    admit: async () => ({ environment: 'preview', sourceSha, controlSha, operationId,
      repository: 'happier-dev/happier', ciRunId: '23', versions: { cli: '1.2.3-alpha.1' },
      bumpPlan: { publish_cli: true, publish_cli_binaries: true, publish_stack: true, npm_publish_stack_needed: true } }),
    dispatch: async (group, { admitted, out, onRun }) => {
      const ids = group.map(({ id }) => id);
      if (ids.includes('shared:windows-launcher')) {
        launches++;
        await onRun({ id: 432, url: 'https://github.com/happier-dev/happier/actions/runs/432' });
      }
      const payload = JSON.parse(projectHostedReleaseNodeInputs(group, admitted, out).nodes);
      for (const id of ids) {
        if (['cli:build-windows-x64', 'stack:build', 'npm:publish'].includes(id)) {
          consumers.set(id, payload.deps['shared:windows-launcher']);
        }
      }
      return Object.fromEntries(ids.map((id) => [id, id === 'shared:windows-launcher' ? { hostedRun: { id: 432 } } : {}]));
    },
  });
  assert.equal(launches, 1);
  assert.deepEqual([...consumers.entries()].sort(), [['cli:build-windows-x64', 432], ['npm:publish', 432], ['stack:build', 432]]);
});

test('a hosted server failure leaves the independent web product usable', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-hosted-siblings-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const { runRelease } = await import('./release-runner.mjs');
  await assert.rejects(runRelease({
    mode: 'hosted', operationDir,
    admit: async () => ({ environment: 'production', sourceSha, controlSha, operationId,
      repository: 'happier-dev/happier', ciRunId: '23',
      bumpPlan: { publish_server_runtime_needed: true, publish_ui_web_needed: true } }),
    dispatch: async (group) => {
      if (group.some(({ id }) => id === 'server:build')) throw new Error('server build failed');
      return Object.fromEntries(group.map(({ id }) => [id, { version: '4.5.6' }]));
    },
  }), /server build failed/);
  const { surfaces } = JSON.parse(await readFile(join(operationDir, 'release-status.json')));
  assert.equal(surfaces.find(({ id }) => id === 'ui-web:promote').result, 'success');
  assert.equal(surfaces.find(({ id }) => id === 'server:build').result, 'failed');
});

test('a failed server verdict leaves a verified web product free to promote', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-suite-siblings-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const { runRelease } = await import('./release-runner.mjs');
  await assert.rejects(runRelease({
    mode: 'hosted', operationDir,
    admit: async () => ({ environment: 'production', sourceSha, controlSha, operationId,
      repository: 'happier-dev/happier', ciRunId: '23',
      bumpPlan: { publish_server_runtime_needed: true, publish_ui_web_needed: true } }),
    dispatch: async (group) => {
      return Object.fromEntries(group.map(({ id }) => [id, { verified: id !== 'server:validate' }]));
    },
  }), /server:validate.*failed/);
  const { surfaces } = JSON.parse(await readFile(join(operationDir, 'release-status.json')));
  assert.equal(surfaces.find(({ id }) => id === 'ui-web:promote').result, 'success');
  assert.equal(surfaces.find(({ id }) => id === 'server:validate').result, 'failed');
  assert.equal(surfaces.find(({ id }) => id === 'server:promote').result, 'pending');
});

test('same-placement hosted builds start before either product finishes', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-parallel-builds-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const { runRelease } = await import('./release-runner.mjs');
  const started = [];
  await runRelease({
    mode: 'hosted', operationDir, dryRun: true,
    admit: async () => ({ environment: 'production', sourceSha, controlSha, operationId,
      repository: 'happier-dev/happier', ciRunId: '23',
      bumpPlan: { publish_server_runtime_needed: true, publish_ui_web_needed: true } }),
    dispatch: async ([node]) => {
      started.push(node.id);
      await new Promise(setImmediate);
      assert.deepEqual([...started].sort(), ['server:build', 'ui-web:build']);
      return { [node.id]: {} };
    },
  });
});

test('hosted CLI validation starts while Stack, server and web builds are still running', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-parallel-validation-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const { runRelease } = await import('./release-runner.mjs');
  const slowBuilds = ['stack:build', 'server:build', 'ui-web:build'];
  const building = new Set();
  const validations = [];
  const { promise: releaseBuilds, resolve: finishBuilds } = Promise.withResolvers();
  await runRelease({
    mode: 'hosted', operationDir,
    execute: async ({ id }) => { assert.equal(id, 'terminal:verify'); return {}; },
    admit: async () => ({ environment: 'dev', sourceSha, controlSha, operationId,
      repository: 'happier-dev/happier', ciRunId: '23',
      bumpPlan: { publish_stack: true, publish_server_runtime_needed: true, publish_ui_web_needed: true } }),
    dispatch: async (group) => {
      const first = group[0].id;
      if (slowBuilds.includes(first)) {
        building.add(first);
        await releaseBuilds;
        building.delete(first);
      }
      if (first === 'cli:linux-arm64-pty') {
        setImmediate(() => finishBuilds());
      }
      if (first === 'cli:validate') validations.push({ nodes: group.map(({ id }) => id), building: [...building].sort() });
      return Object.fromEntries(group.map(({ id }) => [id, {}]));
    },
  });
  assert.deepEqual(validations, [{ nodes: ['cli:validate'], building: [...slowBuilds].sort() }]);
});

for (const mode of ['local', 'hosted']) {
  for (const fails of [false, true]) {
    test(`${mode} unsigned builds overlap source evidence (${fails ? 'refused' : 'verified'})`, async (t) => {
      const operationDir = await mkdtemp(join(tmpdir(), 'release-source-gate-'));
      t.after(() => rm(operationDir, { recursive: true, force: true }));
      const { runRelease } = await import('./release-runner.mjs');
      const gate = Promise.withResolvers();
      const build = Promise.withResolvers();
      const cause = new Error('source validation failed for this release');
      const started = new Set();
      const finished = new Set();
      // Include every declared node, including optional and production-only surfaces.
      const ids = RELEASE_NODES.map(({ id }) => id);
      async function start(nodes, { admitted }) {
        for (const node of nodes) {
          started.add(node.id);
          if (node.trusted) assert.equal(admitted.sourceContractsResult, 'success', node.id);
        }
        if (nodes.some(({ id }) => id === 'cli:build-darwin-arm64')) await build.promise;
        for (const node of nodes) finished.add(node.id);
        return Object.fromEntries(nodes.map(({ id }) => [id, {}]));
      }
      const result = runRelease({
        mode, platform: 'darwin', operationDir, admittedNodeIds: ids,
        admit: () => ({ environment: 'production', profile: 'hotfix', sourceSha, controlSha, operationId,
          ciRunId: '23', resumeDockerProducts: ['cli', 'server'], verifySource: () => gate.promise }),
        execute: async (node, context) => (await start([node], context))[node.id],
        dispatch: start,
      });
      const outcome = result.then((status) => ({ status }), (error) => ({ error }));
      try {
        await nextTurn();
        assert.ok(started.has('cli:build-darwin-arm64'), 'an unsigned build starts while validation is pending');
        for (const node of RELEASE_NODES) {
          if (node.trusted || !node.build) assert.equal(started.has(node.id), false, node.id);
        }
        if (fails) {
          gate.reject(cause);
          await nextTurn();
          assert.equal(await Promise.race([outcome, Promise.resolve('running build')]), 'running build');
          build.resolve();
          const { error } = await outcome;
          assert.equal(error, cause);
          assert.ok(finished.has('cli:build-darwin-arm64'));
          const status = JSON.parse(await readFile(join(operationDir, 'release-status.json'), 'utf8'));
          assert.equal(status.terminal, 'failed');
          assert.equal(status.surfaces.find(({ id }) => id === 'source_ci_admission').result, 'failed');
          const { resolveReleaseResume } = await import('./resolve-release-resume.mjs');
          const resume = resolveReleaseResume({
            operationOrigin: true, status, expected: { operationId, repository: 'happier-dev/happier', channel: 'production' },
          });
          assert.deepEqual(resume.nodeIds.sort(), [...ids].sort());
          assert.equal(resume.completed['cli:build-darwin-arm64'].verified, true);
          assert.equal(resume.completed['issues:snapshot'], undefined);
          for (const node of RELEASE_NODES) {
            if (node.trusted) assert.equal(started.has(node.id), false, node.id);
          }
        } else {
          gate.resolve({ sourceContractsResult: 'success' });
          build.resolve();
          const { status, error } = await outcome;
          assert.ifError(error);
          assert.equal(status.terminal, 'complete');
          assert.deepEqual([...started].sort(), ids.sort());
        }
      } finally {
        gate.resolve({ sourceContractsResult: 'success' });
        build.resolve();
        await outcome;
      }
    });
  }
}

test('resuming a saved production selection in dry-run schedules only unsigned builds', () => {
  const graph = planGraph({ environment: 'production' }, {
    dryRun: true, resumeNodeIds: ['cli:build-darwin-arm64', 'cli:sign-darwin', 'cli:publish', 'issues:snapshot'],
  });
  assert.deepEqual(graph.map(({ id }) => id), ['cli:build-darwin-arm64']);
});
