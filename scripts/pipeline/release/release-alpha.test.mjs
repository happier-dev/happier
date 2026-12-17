import { strict as assert } from 'node:assert';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkNightlyReleasePriority } from './nightly-release-priority.mjs';
import { RELEASE_PRODUCTS } from './release-graph.mjs';
import { runRelease } from './release-runner.mjs';

const repository = { owner: 'happier-dev', repo: 'happier' };

test('alpha rehearsal executes the normal unsigned builds without scheduling release effects', async () => {
  const sourceSha = 'a'.repeat(40);
  const version = '0.3.0-alpha.218';
  const dispatched = [];
  const execute = async (node) => {
    dispatched.push(node.id);
    return { sourceSha, version };
  };
  for (const product of [...Object.keys(RELEASE_PRODUCTS), 'npm', 'docker', 'homebrew', 'hosted-server', 'hosted-ui', 'website', 'docs']) {
    await runRelease({ product, selected: true, sourceSha, version, rehearsal: true }, { execute });
  }
  assert.deepEqual(dispatched, [...Object.keys(RELEASE_PRODUCTS).map((product) => `${product}:build`), 'docker:build']);
});

test('alpha yields to an active coordinator and ignores release graph workers', async () => {
  for (const [runs, expected] of [
    [[{ display_title: 'RELEASE node (71, cli-graph/cli:build, sha, version)' }], 'true'],
    [[{ display_title: 'RELEASE node (71, cli-graph/cli:build, sha, version)' },
      { display_title: 'RELEASE — Publish (manual)' }], 'false'],
  ]) {
    const api = async () => ({ data: { total_count: runs.length, workflow_runs: runs } });
    const output = {};
    await checkNightlyReleasePriority({
      github: { rest: { actions: { listWorkflowRuns: api } } },
      context: { repo: repository, eventName: 'workflow_dispatch' },
      core: { setOutput: (key, value) => { output[key] = value; }, notice() {} },
      devEntry: false,
    });
    assert.equal(output.admitted, expected);
  }
});

test('the v0.3 alpha entry invokes the graph without using the channel planner or scheduler', async () => {
  const workflow = await readFile(new URL('../../../.github/workflows/nightly-alpha.yml', import.meta.url), 'utf8');
  assert.match(workflow, /release-alpha\.mjs candidates/u);
  assert.match(workflow, /release-alpha\.mjs finalize/u);
  assert.doesNotMatch(workflow, /uses:.*release-channel(?:-plan)?\.yml/u);
});

test('alpha no-op requires the previous exact run and every peeled rolling tag; resume bypasses it', async () => {
  const { checkAlphaPublication } = await import('./release-alpha.mjs');
  const sourceSha = 'a'.repeat(40);
  const prior = { id: 21, head_sha: sourceSha, head_branch: 'v0.3', conclusion: 'success',
    event: 'workflow_dispatch', path: '.github/workflows/nightly-alpha.yml' };
  const pages = (...runs) => JSON.stringify(runs.map((run) => ({ workflow_runs: [run] })));
  const read = async () => pages(prior);
  const readTags = async () => new Map([
    ['refs/tags/cli-alpha', 'b'.repeat(40)], ['refs/tags/cli-alpha^{}', sourceSha],
    ...['stack', 'server', 'runner', 'ui-web'].map(product => [`refs/tags/${product}-alpha`, sourceSha]),
  ]);
  assert.deepEqual(await checkAlphaPublication({ sourceSha, read, readTags }), { needed: false, priorRunId: 21 });
  assert.equal((await checkAlphaPublication({ sourceSha, read, readTags: async () => {
    const tags = await readTags();
    tags.set('refs/tags/runner-alpha', 'c'.repeat(40));
    return tags;
  } })).needed, true);
  assert.equal((await checkAlphaPublication({ sourceSha: 'b'.repeat(40), read, readTags })).needed, true);
  assert.equal((await checkAlphaPublication({ sourceSha, resumeRunId: '44', read, readTags })).needed, true);
  const rehearsal = { ...prior, id: 22, display_title: 'Alpha rehearsal' };
  assert.deepEqual(await checkAlphaPublication({
    sourceSha, read: async () => pages(rehearsal, prior), readTags,
  }), { needed: false, priorRunId: 21 });
  assert.deepEqual(await checkAlphaPublication({
    sourceSha, read: async () => pages(rehearsal), readTags,
  }), { needed: true });
});

test('alpha status records independent progress when another candidate fails verification', async (t) => {
  const { main } = await import('./release-alpha.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'happier-alpha-status-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const slug = 'happier-dev/happier';
  const sourceSha = 'a'.repeat(40);
  const version = '0.3.0-alpha.218';
  const env = {
    GITHUB_REPOSITORY: slug, WORKFLOW_REPOSITORY: slug, GITHUB_REF: 'refs/heads/v0.3',
    GITHUB_WORKFLOW_REF: `${slug}/.github/workflows/nightly-alpha.yml@refs/heads/v0.3`,
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTOR: 'release-admin', GITHUB_TRIGGERING_ACTOR: 'release-admin',
    CONTROL_SHA: sourceSha, SOURCE_SHA: sourceSha, GITHUB_RUN_ID: '61',
    RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: join(dir, 'summary'),
    ALPHA_RELEASE_EVIDENCE: JSON.stringify({ validatedSourceSha: sourceSha, ciResult: 'success',
      gates: { mysql: 'skipped', platform: 'skipped', trustRoots: 'success' } }),
    ALPHA_CANDIDATES: JSON.stringify({ cli: { result: 'success', version }, server: { result: 'failure' } }),
    ALPHA_VERIFIED_PRODUCTS: JSON.stringify({ cli: 'true', server: 'false' }),
    ALPHA_RESUME_COMPLETION: JSON.stringify({ cli: true }),
    ALPHA_VERIFICATION_RISKS: '{"cliUpgrade":false,"sessionContinuity":false,"relayUpgrade":false}',
  };
  await assert.rejects(() => main(['finalize'], env), /alpha ended (partial|failed)/u);
  const status = JSON.parse(await readFile(join(dir, 'release-status.json'), 'utf8'));
  const surfaces = new Map(status.surfaces.map(surface => [surface.id, surface]));
  assert.equal(status.channel, 'alpha');
  assert.equal(status.sourceSha, sourceSha);
  assert.equal(surfaces.get('cli-immutable-candidate').identity.version, version);
  assert.equal(surfaces.get('cli_rolling_release').state, 'complete');
  assert.equal(surfaces.get('server-immutable-candidate').result, 'failed');
  assert.equal(surfaces.get('npm').result, 'skipped');
  assert.equal(surfaces.get('docker').result, 'skipped');
  for (const id of ['channel_promotion', 'github_latest', 'ui_mobile', 'ui_desktop']) assert.equal(surfaces.has(id), false, id);
});
