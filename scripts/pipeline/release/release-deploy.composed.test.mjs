import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { resolveReleaseResume } from './resolve-release-resume.mjs';
import { resolveDeployPlan } from './compute-deploy-plan.mjs';
import { dispatchReleaseDeploy } from './release-deploy-node.mjs';
import { createReleaseNodeExecutor } from './release-node.mjs';
import { planGraph } from './release-graph.mjs';
import { runRelease } from './release-runner.mjs';

const sha = 'a'.repeat(40);
const request = {
  environment: 'production', sourceSha: sha, controlSha: sha, ciRunId: '23',
  repository: 'happier-dev/happier', operationId: 'rel_deploy_test',
};

test('a Cloudflare release dispatches only the requested publisher even when both sites changed', async (t) => {
  const repoRoot = await mkdtemp(join(tmpdir(), 'release-static-deploy-'));
  t.after(() => rm(repoRoot, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Release Test', '-c', 'user.email=release@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd: repoRoot, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'dev');
  git('commit', '-qm', 'deployed base', '--allow-empty');
  for (const target of ['docs', 'website']) {
    git('branch', `deploy/production/${target}`);
    const product = join(repoRoot, 'apps', target);
    await mkdir(product, { recursive: true });
    await writeFile(join(product, 'test.txt'), target);
  }
  git('add', 'apps');
  git('commit', '-qm', 'both static products changed');
  git('remote', 'add', 'origin', repoRoot);
  const sourceSha = git('rev-parse', 'HEAD');
  for (const [mode, target] of [['local', 'docs'], ['hosted', 'docs'], ['local', 'website'], ['hosted', 'website']]) {
    const plan = resolveDeployPlan({ repoRoot, deployEnvironment: 'production', sourceRef: sourceSha,
      deployDocs: target === 'docs', deployWebsite: target === 'website' });
    const other = target === 'docs' ? 'website' : 'docs';
    assert.equal(plan[other].relevant_changes, true);
    const status = await runRelease({
      mode, platform: 'darwin', operationDir: join(repoRoot, `${mode}-${target}`),
      admit: () => ({ ...request, sourceSha, deployTargets: [target], bumpPlan: {
        deploy_docs_needed: plan.docs.needed, deploy_website_needed: plan.website.needed,
      } }),
      execute: () => ({}),
      dispatch: (group, context) => !group[0].workflow ? Object.fromEntries(group.map(({ id }) => [id, {}])) : dispatchReleaseDeploy(group[0], context, {
        command: async (args, body) => {
          if (args.includes('POST')) {
            assert.ok(args.some((arg) => arg.endsWith(`/promote-${target}.yml/dispatches`)));
            assert.deepEqual(JSON.parse(body), {
              ref: 'dev', return_run_details: true, inputs: {
                environment: 'production', source_ref: sourceSha,
                allow_cross_promote: 'true',
                ...(target === 'website' && { bump: 'none' }),
              },
            });
            return JSON.stringify({ workflow_run_id: 45 });
          }
          assert.ok(args.some((arg) => arg.endsWith('/actions/runs/45')));
          return JSON.stringify({ status: 'completed', conclusion: 'success' });
        },
      }),
    });
    assert.deepEqual(status.surfaces.filter(({ id }) => id.startsWith('deploy:')).map(({ id, result }) => [id, result]), [[`deploy:${target}`, 'success']]);
    assert.equal(status.surfaces[0].identity.hostedRun.id, 45);
  }
});

test('the hosted UI deploy uses its promoted ref and the exact web image map', async () => {
  const node = planGraph({
    ...request, deployTargets: ['ui'], bumpPlan: { publish_ui_web_needed: true },
  }).find(({ id }) => id === 'deploy:ui');
  for (const environment of ['production', 'preview']) {
    const images = { ui: `ghcr.io/happier-dev/webapp@sha256:${'b'.repeat(64)}` };
    const result = await dispatchReleaseDeploy(node, {
      admitted: { ...request, environment },
      out(id) {
        assert.equal(id, 'docker:hosted-ui');
        return { images };
      },
    }, {
      command: async (args, body) => {
        if (args.includes('POST')) {
          assert.deepEqual(JSON.parse(body), {
            ref: `deploy/${environment}/ui`, return_run_details: true, inputs: {
              environment, component: 'ui', confirm: `deploy ${environment} ui`, hosted_images: JSON.stringify(images),
            },
          });
          return '{"workflow_run_id":45}';
        }
        return '{"status":"completed","conclusion":"success"}';
      },
    });
    assert.equal(result['deploy:ui'].hostedRun.id, 45);
  }
});

test('historical hosted resume selects unfinished work and an operation checkpoint replays its own selection', () => {
  const admitted = {
    ...request, deployTargets: ['docs', 'website'], bumpPlan: {
      resume_deploy_docs_requested: 'true',
      resume_deploy_website_requested: 'true', resume_deploy_website_complete: 'true',
    },
  };
  assert.deepEqual(planGraph(admitted).map(({ id }) => id).filter((id) => id.startsWith('deploy:')), ['deploy:docs']);
  assert.deepEqual(planGraph(admitted, { resumeNodeIds: ['cli:promote'] }).map(({ id }) => id), ['cli:promote']);
});

test('server rollout refusal leaves UI deployment independent on fresh run and resume', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-deploy-independence-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const checkpoint = async () => JSON.parse(await readFile(join(operationDir, 'release-status.json'), 'utf8'));
  const admitted = {
    ...request, deployTargets: ['server', 'ui'],
    bumpPlan: { deploy_server_needed: true, publish_ui_web_needed: true },
  };
  const run = ({ resume, refuseUi = false } = {}) => runRelease({
    mode: 'hosted', operationDir, admit: () => admitted, resume,
    inspectCandidate: () => ({ sourceSha: sha }),
    dispatch: async (group) => {
      if (group.some(({ id }) => id === 'deploy:ref-server')) throw new Error('rollout guard refused server');
      if (refuseUi && group.some(({ id }) => id === 'deploy:ref-ui')) throw new Error('UI placement was interrupted');
      if (resume) assert.ok(group.every(({ id }) => !id.startsWith('docker:')), 'resume reuses the saved images');
      return Object.fromEntries(group.map(({ id }) => [id, { sourceSha: sha }]));
    },
  });
  const result = async (id) => (await checkpoint()).surfaces.find((surface) => surface.id === id).result;
  await assert.rejects(run(), /rollout guard refused server/u);
  assert.equal(await result('deploy:ref-server'), 'failed');
  assert.equal(await result('deploy:server'), 'pending');
  assert.equal(await result('deploy:ui'), 'success', 'fresh UI deploy succeeds');

  await assert.rejects(run({ refuseUi: true }), /UI placement was interrupted/u);
  const resume = resolveReleaseResume({ operationOrigin: true, status: await checkpoint(), expected: {
    ...request, channel: 'production',
  } });
  assert.equal(resume.observed['deploy:ref-ui'].result, 'failed');
  assert.equal(resume.observed['docker:hosted-ui'].result, 'success');
  assert.equal(resume.observed['docker:hosted-server'].result, 'success');
  await assert.rejects(run({ resume }), /rollout guard refused server/u);
  assert.equal(await result('deploy:ui'), 'success', 'resumed UI deploy succeeds');
});

test('server deploy ref execution applies the rollout guard before promoting the admitted candidate', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-server-deploy-ref-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const control = join(dir, 'control');
  const repo = join(dir, 'origin.git');
  await mkdir(control);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Release Test', '-c', 'user.email=release@example.test',
    '-c', 'commit.gpgsign=false', ...args], { cwd: control, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'dev');
  git('commit', '-qm', 'deployed base', '--allow-empty');
  const target = 'refs/heads/deploy/production/server';
  git('update-ref', target, 'HEAD');
  const before = git('rev-parse', 'HEAD');
  git('commit', '-qm', 'candidate with fence', '--allow-empty');
  const candidate = git('rev-parse', 'HEAD');
  git('commit', '-qm', 'drain attestation', '--allow-empty');
  const drained = git('rev-parse', 'HEAD');
  git('clone', '-q', '--bare', '.', repo);
  git('remote', 'add', 'origin', repo);

  const trusted = fileURLToPath(new URL('../', import.meta.url));
  const run = (sourceSha) => spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { execFileSync } from 'node:child_process';
    import { join } from 'node:path';
    import { executeDeployRef } from ${JSON.stringify(new URL('./release-deploy-node.mjs', import.meta.url).href)};
    await executeDeployRef('server', {
      admitted: { sourceSha: process.argv[1], environment: 'production' },
      credentials: { env: process.env, secretValues: [] },
      run: (name, args, { env }) => execFileSync(process.execPath, [join(process.argv[2], name + '.mjs'), ...args], { env }),
    });
  `, sourceSha, trusted], {
    cwd: control, encoding: 'utf8',
    env: { ...process.env, GH_TOKEN: '', GH_REPO: request.repository, GITHUB_STEP_SUMMARY: '', RUNTIME_ACTIVITY_ROLLOUT_STAGE: 'post_activation',
      RUNTIME_ACTIVITY_MINIMUM_FENCE_SHA: candidate, RUNTIME_ACTIVITY_R2_DRAINED_SHA: drained },
  });
  const denied = run(candidate);
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /predates the attested R2 full-fleet drain build/u);
  assert.equal(git('--git-dir', repo, 'rev-parse', target), before);
  const accepted = run(drained);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(git('--git-dir', repo, 'rev-parse', target), drained);
});

for (const mode of ['local', 'hosted']) {
  test(`${mode} server release waits for Docker and deploys its exact images`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'release-deploy-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const events = [];
    const probe = 'https://fixture.invalid/version';
    t.mock.method(globalThis, 'fetch', async (url) => {
      assert.equal(url, probe);
      assert.equal(events.at(-1), 'deploy:verify-server');
      return Response.json({ source_sha: sha });
    });
    const digest = `sha256:${'b'.repeat(64)}`;
    const version = JSON.parse(await readFile('apps/server/package.json', 'utf8')).version;
    const image = `ghcr.io/happier-dev/relay-server:${version}-stable-${sha}@${digest}`;
    const images = { api: image, worker: image };
    const deploymentRun = { id: 45, url: 'https://github.com/happier-dev/happier/actions/runs/45' };
    await writeFile(join(dir, 'gh'), `#!/usr/bin/env node
console.log('${sha}');
`, { mode: 0o755 });
    await writeFile(join(dir, 'docker'), `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'login') readFileSync(0);
if (args[0] === 'buildx' && args[1] === 'inspect') console.log('Driver: docker-container');
const metadata = args.indexOf('--metadata-file');
if (metadata >= 0) writeFileSync(args[metadata + 1], JSON.stringify({'containerimage.digest': '${digest}'}));
`, { mode: 0o755 });
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_ACTIONS: 'false',
      GHCR_USERNAME: 'fixture', GHCR_TOKEN: 'fixture', SERVER_API_VERSION_URL: probe };
    const executor = createReleaseNodeExecutor({
      controlRoot: process.cwd(), candidateRoot: async () => process.cwd(),
      artifactDir: (id) => join(dir, id), env, secrets: async () => ({ env, secretValues: [] }),
    });
    const status = await runRelease({
      mode, platform: 'darwin', operationDir: dir,
      admit: () => ({ ...request, versions: { server: version }, deployTargets: ['server'], dispatch: { deployTargets: ['server'] },
        bumpPlan: { deploy_server_needed: true, publish_server_runtime_needed: true } }),
      execute: async () => ({ sourceSha: sha, version: '1.2.3' }),
      dispatch: async (group, context) => {
        if (group[0].workflow === 'deploy.yml') {
          events.push(group[0].id);
          return dispatchReleaseDeploy(group[0], context, {
            command: async (args, body) => {
              if (args.includes('POST')) {
                assert.ok(args.some((arg) => arg.endsWith('/deploy.yml/dispatches')));
                const { inputs, ref } = JSON.parse(body);
                assert.equal(ref, 'deploy/production/server');
                assert.deepEqual(JSON.parse(inputs.hosted_images), images);
                return JSON.stringify({ workflow_run_id: deploymentRun.id });
              }
              assert.ok(args.some((arg) => arg.endsWith(`/actions/runs/${deploymentRun.id}`)));
              return JSON.stringify({ status: 'completed', conclusion: 'success' });
            },
          });
        }
        const entries = await Promise.all(group.map(async (node) => {
          events.push(node.id);
          const result = ['docker:hosted-server', 'deploy:verify-server'].includes(node.id)
            ? await executor.execute(node, context) : { sourceSha: sha, version };
          return [node.id, result];
        }));
        return Object.fromEntries(entries);
      },
    });
    assert.ok(events.includes('docker:hosted-server'), 'the selected server deploy published its hosted images');
    assert.ok(events.indexOf('deploy:server') > events.indexOf('docker:hosted-server'));
    assert.ok(events.indexOf('deploy:verify-server') > events.indexOf('deploy:server'));
    assert.equal(status.surfaces.find(({ id }) => id === 'deploy:server').result, 'success');
    const loaded = status.surfaces.find(({ id }) => id === 'deploy:verify-server');
    assert.equal(loaded.identity.sourceSha, sha);
    assert.equal(loaded.identity.url, probe);
    const checkpoint = JSON.parse(await readFile(join(dir, 'release-status.json'), 'utf8'));
    assert.deepEqual(checkpoint.surfaces.find(({ id }) => id === 'deploy:server').identity.hostedRun, { ...deploymentRun, conclusion: 'success' });
  });
}

test('public Docker images publish independently and resume only the failed image', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-docker-resume-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const admitted = { ...request, environment: 'dev', deployTargets: ['cli', 'server_runner'] };
  const publishIds = ['docker:publish-dev-box', 'docker:publish-relay'];
  const firstWave = [];
  const retried = [];
  const run = (resume) => runRelease({
    mode: 'hosted', operationDir, resume, admit: () => admitted,
    execute: async () => ({ sourceSha: sha }),
    inspectCandidate: async () => ({ sourceSha: sha }),
    inspectHostedRun: async () => ({ status: 'completed', conclusion: 'failure' }),
    dispatch: async (nodes) => {
      for (const { id } of nodes) {
        if (!id.startsWith('docker:')) continue;
        if (resume) retried.push(id);
        else {
          firstWave.push(id);
          // Both ready images must start before either settles.
          await new Promise((resolve) => setImmediate(resolve));
          assert.deepEqual([...firstWave].sort(), publishIds);
          if (id === 'docker:publish-relay') throw new Error('registry rejected relay');
        }
      }
      return Object.fromEntries(nodes.map(({ id }) => [id, { sourceSha: sha }]));
    },
  });
  const first = await run();
  assert.equal(first.surfaces.find(({ id }) => id === publishIds[0])?.result, 'success');
  assert.equal(first.surfaces.find(({ id }) => id === publishIds[1])?.result, 'failed');
  const checkpoint = JSON.parse(await readFile(join(operationDir, 'release-status.json'), 'utf8'));
  const resume = resolveReleaseResume({ operationOrigin: true, status: checkpoint, expected: {
    operationId: admitted.operationId, repository: admitted.repository, channel: admitted.environment,
  } });
  const final = await run(resume);
  assert.deepEqual(retried, [publishIds[1]]);
  assert.equal(final.surfaces.find(({ id }) => id === publishIds[1]).result, 'success');
});

for (const mode of ['local', 'hosted']) {
  test(`a ${mode} dev Docker failure does not prevent rolling verification`, async (t) => {
    const operationDir = await mkdtemp(join(tmpdir(), 'release-dev-docker-'));
    t.after(() => rm(operationDir, { recursive: true, force: true }));
    const status = await runRelease({
      mode, platform: 'darwin', operationDir,
      admit: () => ({ ...request, environment: 'dev', deployTargets: ['cli'] }),
      execute: async () => ({ sourceSha: sha }),
      dispatch: async (nodes) => {
        if (nodes[0].id === 'docker:publish-dev-box') throw new Error('registry rejected publication');
        return Object.fromEntries(nodes.map(({ id }) => [id, { sourceSha: sha }]));
      },
    });
    assert.equal(status.surfaces.find(({ id }) => id === 'terminal:verify').result, 'success');
    assert.equal(status.surfaces.find(({ id }) => id === 'docker:publish-dev-box').result, 'failed');
    assert.equal(status.terminal, 'failed');
  });
}

test('failed image publication blocks deployment and terminal promotion', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'release-blocked-deploy-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  await assert.rejects(runRelease({
    mode: 'hosted', operationDir,
    admit: () => ({ ...request, deployTargets: ['server'], bumpPlan: { deploy_server_needed: true } }),
    dispatch: async (nodes) => {
      if (nodes[0].id === 'docker:hosted-server') throw new Error('registry rejected hosted images');
      assert.ok(nodes.every(({ id }) => !id.startsWith('deploy:')));
      return Object.fromEntries(nodes.map(({ id }) => [id, { sourceSha: sha }]));
    },
  }), /registry rejected hosted images/u);
  const status = JSON.parse(await readFile(join(operationDir, 'release-status.json'), 'utf8'));
  assert.equal(status.surfaces.find(({ id }) => id === 'docker:hosted-server').result, 'failed');
  assert.equal(status.surfaces.find(({ id }) => id === 'deploy:server').result, 'pending');
  assert.equal(status.surfaces.find(({ id }) => id === 'terminal:main').result, 'pending');
  assert.equal(status.terminal, 'failed');
});
