import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

test('the alpha takes a candidate branch only when it was cut from v0.3', async (t) => {
  const { resolveAlphaSource } = await import('./release-alpha.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'happier-alpha-candidate-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  const commit = (message) => { git('commit', '-q', '--allow-empty', '-m', message); return git('rev-parse', 'HEAD'); };
  const publish = (branch, sha) => git('update-ref', `refs/remotes/origin/${branch}`, sha);
  git('init', '-q', '-b', 'dev');
  publish('dev', commit('released line'));
  git('checkout', '-q', '-b', 'candidate/from-dev');
  publish('candidate/from-dev', commit('not of v0.3'));
  git('checkout', '-q', '-b', 'v0.3', 'dev');
  commit('cut here');
  git('checkout', '-q', '-b', 'candidate/alpha-1');
  const candidate = commit('repair');
  publish('candidate/alpha-1', candidate);
  git('checkout', '-q', 'v0.3');
  const tip = commit('v0.3 moved on');
  publish('v0.3', tip);
  const resolve = (branch, resumeSha) => resolveAlphaSource({ branch, controlSha: tip, resumeSha, cwd: dir });
  assert.equal(resolve('v0.3'), tip);
  assert.equal(resolve('candidate/alpha-1'), candidate);
  assert.throws(() => resolve('candidate/from-dev'), /must start from a commit of v0\.3/u);
  assert.throws(() => resolve('candidate/alpha-1', git('rev-parse', 'origin/candidate/from-dev')), /must start from a commit of v0\.3/u);
  for (const branch of ['dev', 'hotfix/1', 'candidate/', 'candidate/../dev', 'candidate/--upload']) {
    assert.throws(() => resolve(branch), /alpha source must be/u);
  }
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

// `gh` is the GitHub boundary: the publication runs an earlier alpha run started, and what is asked of it.
const ghStub = `#!/usr/bin/env node
const fs = require('node:fs');
const { join } = require('node:path');
const { prior, identity } = JSON.parse(fs.readFileSync(process.env.GH_FIXTURE, 'utf8'));
const args = process.argv.slice(2);
const line = args.join(' ');
if (args[0] === 'run' && args[1] === 'download') {
  const [, node] = prior.find((run) => String(run.id) === args[2]).display_title.match(/cli-graph\\/([a-z:-]+),/);
  fs.writeFileSync(join(args[args.indexOf('--dir') + 1], 'request.json'), JSON.stringify({ ...identity, node }));
} else if (line.includes('/dispatches')) {
  const { inputs } = JSON.parse(fs.readFileSync(0, 'utf8'));
  fs.appendFileSync(process.env.GH_EFFECTS, inputs.deploy_targets + ' ' + inputs.hmaint_attempt_id + '\\n');
  fs.appendFileSync(process.env.GH_EFFECTS + '.json', JSON.stringify(inputs) + '\\n');
  process.stdout.write('{"workflow_run_id":999}');
} else if (line.includes('/workflows/release.yml/runs')) { process.stdout.write(JSON.stringify([{ workflow_runs: prior }]));
} else if (/actions\\/runs\\/[0-9]+/.test(line)) {
  process.stdout.write('HTTP/2.0 200 OK\\r\\n\\r\\n{"status":"completed","conclusion":"success","run_attempt":1}');
} else { process.stderr.write('unexpected gh ' + line); process.exit(2); }
`;

for (const rehearsal of [false, true]) test(rehearsal
  ? 'a cancelled rehearsal reattaches to an unsigned build without scheduling publication'
  : 'an alpha run cancelled after its first publication resumes with that version and publishes nothing twice',
{ skip: process.platform === 'win32' }, async (t) => {
  const { main, recordAlphaStart } = await import('./release-alpha.mjs');
  const { resolveReleaseResume } = await import('./resolve-release-resume.mjs');
  const { executeHostedProduct, projectNodeDispatch } = await import('./run-release-operation.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'happier-alpha-cancelled-'));
  const cwd = process.cwd();
  t.after(async () => { process.chdir(cwd); await rm(dir, { recursive: true, force: true }); });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  await mkdir(join(dir, 'apps/cli'), { recursive: true });
  await writeFile(join(dir, 'apps/cli/package.json'), JSON.stringify({ version: '0.3.0' }));
  await mkdir(join(dir, 'apps/server'), { recursive: true });
  await writeFile(join(dir, 'apps/server/package.json'), JSON.stringify({ version: '0.2.0' }));
  git('init', '-q', '-b', 'v0.3');
  git('add', '.');
  git('commit', '-qm', 'source');
  // The files changed since the first alpha base list several MB; Node stops a child's output at 1 MB by default.
  const blob = git('rev-parse', 'HEAD:apps/cli/package.json');
  execFileSync('git', ['update-index', '--index-info'], { cwd: dir, input: Array.from({ length: 8_000 },
    (_, index) => `100644 ${blob}\tdocs/${'long-directory-name/'.repeat(8)}${index}.json\n`).join('') });
  git('commit', '-qm', 'many files');
  git('remote', 'add', 'origin', dir);
  const sourceSha = git('rev-parse', 'HEAD');
  const controlSha = 'c'.repeat(40);
  const slug = 'happier-dev/happier';
  const version = '0.3.0-alpha.218';
  const risks = { cliUpgrade: false, sessionContinuity: false, relayUpgrade: false };

  const prepareEnv = {
    GITHUB_REPOSITORY: slug, WORKFLOW_REPOSITORY: slug, GITHUB_REF: 'refs/heads/v0.3',
    GITHUB_WORKFLOW_REF: `${slug}/.github/workflows/nightly-alpha.yml@refs/heads/v0.3`,
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTOR: 'release-admin', GITHUB_TRIGGERING_ACTOR: 'release-admin',
    CONTROL_SHA: sourceSha, SOURCE_REF: 'v0.3', GITHUB_RUN_ID: '61', REHEARSAL: 'true', RUNNER_TEMP: dir,
    GITHUB_OUTPUT: join(dir, 'output'), GITHUB_STEP_SUMMARY: join(dir, 'summary'),
  };
  // The run is cancelled while it waits, so this record from its start is all that it leaves.
  if (rehearsal) {
    process.chdir(dir);
    await main(['prepare'], prepareEnv);
  } else {
    await recordAlphaStart({ source_sha: sourceSha, verification_risks: risks }, { GITHUB_RUN_ID: '61', RUNNER_TEMP: dir });
  }
  const digest = `sha256:${'b'.repeat(64)}`;
  const full = { full_name: slug };
  const resumed = resolveReleaseResume({
    originRun: { id: 61, run_number: 1, path: '.github/workflows/nightly-alpha.yml', event: 'workflow_dispatch', status: 'completed',
      conclusion: 'cancelled', head_sha: controlSha, head_branch: 'v0.3', html_url: `https://github.com/${slug}/actions/runs/61`,
      display_title: rehearsal ? 'Alpha rehearsal' : 'NIGHTLY — Alpha Releases', repository: full, head_repository: full },
    artifacts: [{ id: 5, name: 'happier-release-status-alpha', expired: false, digest, workflow_run: { id: 61, head_sha: controlSha } }],
    downloadedDigest: digest, status: JSON.parse(await readFile(join(dir, 'release-status.json'), 'utf8')),
    expected: { repository: slug, workflowPath: '.github/workflows/nightly-alpha.yml', channel: 'alpha', rehearsal },
  });
  assert.equal(resumed.sourceSha, sourceSha);
  assert.deepEqual(resumed.verificationRisks, risks);
  if (rehearsal) {
    await main(['prepare'], { ...prepareEnv, CONTROL_SHA: 'd'.repeat(40), GITHUB_RUN_ID: '62',
      RESUME_RUN_ID: '61', RESUME_SOURCE_SHA: resumed.sourceSha,
      RESUME_VERIFICATION_RISKS: JSON.stringify(resumed.verificationRisks) });
    const status = JSON.parse(await readFile(join(dir, 'release-status.json'), 'utf8'));
    assert.equal(status.sourceSha, sourceSha);
    assert.equal(String(status.run.id), '62');
  }

  t.mock.method(globalThis, 'fetch', async (url) => Response.json(String(url).endsWith('/installation')
    ? { id: 7 } : { token: 'app-token-for-test', expires_at: '2999-01-01T00:00:00Z' }));
  await writeFile(join(dir, 'gh'), ghStub, { mode: 0o700 });
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  process.chdir(dir);
  const request = {
    product: 'cli', phase: 'candidate', selected: true, dryRun: false, environment: 'alpha', repository: slug,
    sourceSha: resumed.sourceSha, plannedSourceSha: resumed.sourceSha, validatedSourceSha: resumed.sourceSha,
    ciResult: 'success', sourceContractsResult: 'success', mutagenResult: 'success',
    risks: [], gates: { mysql: 'skipped', platform: 'skipped', trustRoots: 'success' },
    controlSha: 'd'.repeat(40), controlRef: 'v0.3', parentRunId: '62', resumeRunId: '61', resumeVersion: resumed.versions.cli, rehearsal,
  };
  // Earlier real runs wrote this legacy shape. A rehearsal uses the live child admission writer.
  let identity = { sourceSha, version, environment: 'alpha', controlSha, parentRunId: '61' };
  if (rehearsal) {
    const child = fileURLToPath(new URL('./run-release-operation.mjs', import.meta.url));
    const inputs = projectNodeDispatch({ id: 'cli:build' }, {
      ...request, controlSha, parentRunId: '61', resumeRunId: '', version, baseVersion: '0.3.0',
    });
    const checkpoint = join(dir, 'identity.json');
    execFileSync(process.execPath, [child, '--admit-node'], { env: {
      ...prepareEnv, CONTROL_SHA: controlSha, CLI_WORKFLOW_INPUTS: JSON.stringify(inputs), CLI_REQUEST_FILE: checkpoint,
      WORKFLOW_REF: `${slug}/.github/workflows/release.yml@refs/heads/v0.3`,
      GITHUB_ACTOR: 'happier-release-bot[bot]', GITHUB_TRIGGERING_ACTOR: 'happier-release-bot[bot]',
    } });
    identity = JSON.parse(await readFile(checkpoint, 'utf8'));
  }
  await writeFile(join(dir, 'fixture.json'), JSON.stringify({
    identity,
    prior: (rehearsal ? ['build'] : ['build', 'sign-darwin', 'publish']).map((phase, index) => ({ id: 900 + index, status: 'completed', conclusion: 'success',
      head_sha: controlSha, display_title: `RELEASE node (61, cli-graph/cli:${phase}, ${sourceSha}, ${version})`, event: 'workflow_dispatch',
      path: '.github/workflows/release.yml', actor: { login: 'happier-release-bot[bot]' }, repository: full, head_repository: full })),
  }));
  const env = { ...process.env, PATH: dir + delimiter + process.env.PATH, GH_FIXTURE: join(dir, 'fixture.json'), GH_EFFECTS: join(dir, 'effects'),
    RELEASE_BOT_APP_ID: '1', RELEASE_BOT_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  const results = await executeHostedProduct(request, env);
  if (rehearsal) {
    assert.equal(results['cli:build'].run.id, 900);
    await assert.rejects(() => executeHostedProduct({ ...request, rehearsal: false }, env), /node checkpoint/u);
    await assert.rejects(() => readFile(join(dir, 'effects'), 'utf8'), { code: 'ENOENT' });
  } else {
    assert.equal(results['cli:publish'].run.id, 902);
    assert.deepEqual((await readFile(join(dir, 'effects'), 'utf8')).trim().split('\n'), [`cli-graph/cli:verify ${version}`]);
  }
});

test('npm and Docker publish a candidate branch from that branch', { skip: process.platform === 'win32' }, async (t) => {
  const { main } = await import('./release-alpha.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'happier-alpha-branch-'));
  const cwd = process.cwd();
  t.after(async () => { process.chdir(cwd); await rm(dir, { recursive: true, force: true }); });
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'candidate/alpha-1');
  git('commit', '-q', '--allow-empty', '-m', 'source');
  git('remote', 'add', 'origin', dir);
  const sourceSha = git('rev-parse', 'HEAD');
  t.mock.method(globalThis, 'fetch', async (url) => Response.json(String(url).endsWith('/installation')
    ? { id: 7 } : { token: 'app-token-for-test', expires_at: '2999-01-01T00:00:00Z' }));
  await writeFile(join(dir, 'gh'), ghStub, { mode: 0o700 });
  await writeFile(join(dir, 'fixture.json'), JSON.stringify({ identity: {}, prior: [] }));
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const slug = 'happier-dev/happier';
  const products = ['cli', 'stack', 'server', 'runner', 'ui-web'];
  const each = (value) => JSON.stringify(Object.fromEntries(products.map((product) => [product, value])));
  process.chdir(dir);
  await assert.rejects(() => main(['finalize'], { ...process.env,
    GITHUB_REPOSITORY: slug, WORKFLOW_REPOSITORY: slug, GITHUB_REF: 'refs/heads/v0.3',
    GITHUB_WORKFLOW_REF: `${slug}/.github/workflows/nightly-alpha.yml@refs/heads/v0.3`,
    GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_ACTOR: 'release-admin', GITHUB_TRIGGERING_ACTOR: 'release-admin',
    CONTROL_SHA: 'd'.repeat(40), SOURCE_SHA: sourceSha, SOURCE_REF: 'candidate/alpha-1', SOURCE_CONTRACTS_RESULT: 'success',
    GITHUB_RUN_ID: '62', RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: join(dir, 'summary'), REHEARSAL: 'false', RESUME_RUN_ID: '',
    ALPHA_RELEASE_EVIDENCE: JSON.stringify({ validatedSourceSha: sourceSha, ciResult: 'success', mutagenResult: 'success', risks: [],
      gates: { mysql: 'skipped', platform: 'skipped', trustRoots: 'success' } }),
    ALPHA_CANDIDATES: each({ result: 'success', version: '0.3.0-alpha.218', buildRunId: '900' }),
    ALPHA_VERIFIED_PRODUCTS: each('true'), ALPHA_RESUME_COMPLETION: each(true),
    ALPHA_VERIFICATION_RISKS: '{"cliUpgrade":false,"sessionContinuity":false,"relayUpgrade":false}',
    PATH: dir + delimiter + process.env.PATH, GH_FIXTURE: join(dir, 'fixture.json'), GH_EFFECTS: join(dir, 'effects'),
    RELEASE_BOT_APP_ID: '1', RELEASE_BOT_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }), /alpha ended/u);
  const sent = (await readFile(join(dir, 'effects.json'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  const request = (node) => {
    const inputs = sent.find((entry) => entry.deploy_targets === `cli-graph/${node}`);
    assert.equal(inputs?.authorized_promotion_source_sha, sourceSha, node);
    return JSON.parse(inputs.public_sdk_release_approval);
  };
  assert.equal(request('npm:publish').npm.promotionSourceRef, 'candidate/alpha-1');
  assert.equal(request('docker:publish').delivery.docker.promotionSourceRef, 'candidate/alpha-1');
});

test('a second interruption keeps the versions and deliveries the first resume already knew', async (t) => {
  const { recordAlphaStart } = await import('./release-alpha.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'happier-alpha-second-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await recordAlphaStart({ source_sha: 'a'.repeat(40), verification_risks: { cliUpgrade: true, sessionContinuity: false, relayUpgrade: false } }, {
    GITHUB_RUN_ID: '62', RUNNER_TEMP: dir, RESUME_VERSIONS: JSON.stringify({ cli: '0.3.0-alpha.218', stack: '' }),
    RESUME_COMPLETION: JSON.stringify({ npm: true, docker: false }),
  });
  const { surfaces, terminal } = JSON.parse(await readFile(join(dir, 'release-status.json'), 'utf8'));
  const surface = (id) => surfaces.find((entry) => entry.id === id);
  assert.equal(terminal, 'partial');
  assert.deepEqual([surface('cli-immutable-candidate').result, surface('cli-immutable-candidate').identity.version], ['success', '0.3.0-alpha.218']);
  assert.equal(surface('hstack-immutable-candidate').result, 'pending');
  assert.equal(surface('npm').state, 'published');
  assert.equal(surface('docker').result, 'pending');
});

test('the alpha workflow saves the starting record before any candidate can be published', async () => {
  const { parse } = await import('yaml');
  const workflow = async (name) => parse(
    await readFile(new URL(`../../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'), { merge: true });
  const { jobs } = await workflow('nightly-alpha');
  const source = await workflow('release-source-validation');
  const resolve = jobs.resolve_resume.steps.find(step => step.id === 'resolve');
  const resolveSource = source.jobs.source_plan.steps.find(step => step.id === 'source_resume');
  const recordStart = jobs.resolve_resume.steps.find(step => step.run?.includes('release-alpha.mjs prepare'));
  const finalize = jobs.finalize.steps.find(step => step.run?.includes('release-alpha.mjs finalize'));
  const suites = jobs.verify_candidates.with.include_validation_suites;
  assert.equal(suites, 'installers-smoke');
  assert.equal(resolve.with.include_validation_suites, suites);
  assert.equal(recordStart.env.INCLUDE_VALIDATION_SUITES, suites);
  assert.equal(finalize.env.INCLUDE_VALIDATION_SUITES, suites);
  const start = jobs.resolve_resume.steps.at(-1);
  const end = jobs.finalize.steps.at(-1);
  assert.equal(start.with.name, end.with.name);
  assert.equal(start.with.path, end.with.path);
  assert.equal(end.with.overwrite, true);
  const { evaluate } = await import('../../release/releaseConditionsTestkit.mjs');
  for (const rehearsal of [false, true]) {
    const resume_rehearsal = evaluate(jobs.verify_source_ci.with.resume_rehearsal, { rehearsal });
    assert.equal(evaluate(resolve.with.expected_rehearsal, { rehearsal }), rehearsal);
    assert.equal(evaluate(resolveSource.with.expected_rehearsal, { resume_rehearsal }), rehearsal);
    assert.equal(evaluate(start.if, {}, {}, {}, { prepare: { outputs: { release_needed: 'true', rehearsal: String(rehearsal) } } }), true);
  }
  assert.equal(evaluate(start.if, {}, {}, {}, { prepare: { outputs: { release_needed: 'false' } } }), false);
  assert.ok(jobs.candidates.needs.includes('resolve_resume'));
});

test('refused SDKs are named in the alpha status and stay named when the run is resumed', async () => {
  const { projectReleaseStatus } = await import('./project-release-status.mjs');
  const { resolveReleaseResume } = await import('./resolve-release-resume.mjs');
  const sourceSha = 'a'.repeat(40);
  const slug = 'happier-dev/happier';
  const url = `https://github.com/${slug}/actions/runs/61`;
  const refusal = 'public SDK publication requires explicit maintainer approval';
  const status = projectReleaseStatus('standard', { RELEASE_RUN: '61', RELEASE_RUN_URL: url, RELEASE_RUN_NAME: 'alpha', RELEASE_CHANNEL: 'alpha',
    SOURCE_SHA: sourceSha, REQUEST_NPM: 'true', NPM_RESULT: 'success', PUBLIC_SDK_REFUSAL: refusal });
  const npm = status.surfaces.find(({ id }) => id === 'npm');
  assert.deepEqual([npm.state, npm.identity.publicSdkRefusal], ['published', refusal]);
  const digest = `sha256:${'b'.repeat(64)}`;
  const full = { full_name: slug };
  const resumed = resolveReleaseResume({ status, downloadedDigest: digest,
    originRun: { id: 61, run_number: 1, path: '.github/workflows/nightly-alpha.yml', event: 'workflow_dispatch', status: 'completed',
      conclusion: 'failure', head_sha: sourceSha, head_branch: 'v0.3', html_url: url, display_title: 'NIGHTLY — Alpha Releases', repository: full, head_repository: full },
    artifacts: [{ id: 5, name: 'happier-release-status-alpha', expired: false, digest, workflow_run: { id: 61, head_sha: sourceSha } }],
    expected: { repository: slug, workflowPath: '.github/workflows/nightly-alpha.yml', channel: 'alpha' } });
  assert.equal(resumed.completed.npm, true, 'the packages that were published are not published again');
  assert.equal(resumed.publicSdkRefusal, refusal);
});
