import { evaluate } from './releaseConditionsTestkit.mjs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { everyTruthyPathRequires, inheritedCallerAdmission } from './guardAdmissionTestkit.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, cpSync, mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const directory = resolve(root, '.github/workflows');
const workflows = Object.fromEntries(readdirSync(directory).filter(file => /\.ya?ml$/.test(file))
  .map(file => [file, YAML.parse(readFileSync(resolve(directory, file), 'utf8'))]));
function needs(job) { return Array.isArray(job?.needs) ? job.needs : job?.needs ? [job.needs] : []; }
function admitted(file, id, seen = new Set(), inheritedContext = true) {
  const key = `${file}/${id}`;
  if (seen.has(key)) return false;
  seen = new Set([...seen, key]);
  const job = workflows[file]?.jobs?.[id];
  if (!job) return false;
  if (job.steps?.some(step => step.uses === './.github/actions/release-actor-guard'
    && (step.if === undefined || step.if === '${{ !(' + inheritedCallerAdmission(file, workflows) + ') }}') && step['continue-on-error'] !== true)) return true;
  const dependencies = needs(job);
  if (/\b(?:always|cancelled|failure)\s*\(/.test(job.if ?? '')) {
    return everyTruthyPathRequires(inheritedContext ? job.if : String(job.if).replaceAll(inheritedCallerAdmission(file, workflows), 'false'), atom => {
      if (atom === 'false') return true;
      if (atom === inheritedCallerAdmission(file, workflows)) return true;
      const dependency = atom.match(/^needs\.([\w-]+)\.result\s*==\s*'success'$/)?.[1];
      return dependencies.includes(dependency) && admitted(file, dependency, seen, inheritedContext);
    });
  }
  return dependencies.some(dependency => admitted(file, dependency, seen, inheritedContext));
}
test('scheduled release root admits trusted dev control and its actor before reusable work', () => {
  assert.equal(admitted('release.yml', 'prepare_release_candidate', new Set(), false), true);
  const steps = workflows['release.yml'].jobs.prepare_release_candidate.steps;
  const control = steps.find(step => step.env?.WORKFLOW_REF === '${{ job.workflow_ref }}' && step.run);
  const actor = steps.find(step => step.uses === './.github/actions/release-actor-guard');
  assert.ok(control);
  assert.ok(steps.indexOf(control) < steps.indexOf(actor));
  assert.equal(actor.if, undefined);
  for (const [repository, ref, expected] of [
    ['happier-dev/happier', 'refs/heads/dev', 0],
    ['happier-dev/happier', 'refs/heads/preview', 1],
    ['happier-dev/happier', 'refs/heads/main', 1],
    ['other/repo', 'refs/heads/dev', 1],
    ['happier-dev/happier', 'refs/heads/untrusted', 1],
  ]) {
    const result = spawnSync('bash', ['-c', control.run], { env: {
      ...process.env, CALLER_REPOSITORY: repository, WORKFLOW_REPOSITORY: 'happier-dev/happier',
      EVENT_NAME: 'schedule', ACTOR: 'release-bot', TRIGGERING_ACTOR: 'release-bot',
      WORKFLOW_REF: `happier-dev/happier/.github/workflows/release.yml@${ref}`,
    } });
    assert.equal(result.status, expected, `${repository}@${ref}: ${result.stderr}`);
  }
  assert.equal(admitted('release.yml', 'plan_dev', new Set(), false), true);
  assert.equal(admitted('release.yml', 'release_channels', new Set(), false), true);
});

test('channel execution consumes root release actor admission', () => {
  const channel = workflows['release-channel.yml'];
  assert.deepEqual(Object.keys(channel.on), ['workflow_call']);
  assert.equal(channel.jobs.release_actor_guard, undefined, 'channel must not repeat root actor authorization');
  const callers = Object.entries(workflows).flatMap(([file, workflow]) => Object.entries(workflow.jobs ?? {})
    .filter(([, job]) => job.uses === './.github/workflows/release-channel.yml')
    .map(([id]) => ({ file, id })));
  assert.ok(callers.length > 0);
  for (const { file, id } of callers) {
    assert.equal(file, 'release.yml', 'only the guarded release dispatcher owns channel calls');
    assert.equal(admitted(file, id), true, `${file}/${id} must require successful actor admission`);
  }
});
test('direct release entry retains trusted-ref and actor admission', () => {
  const entry = workflows['release.yml'];
  assert.ok(entry.on.workflow_dispatch);
  assert.ok(entry.jobs.release_preflight.steps.some(step => step.name === 'Reject cross-repository or untrusted release control'));
  assert.ok(entry.jobs.release_preflight.steps.some(step => step.uses === './.github/actions/release-actor-guard'));
  assert.equal(admitted('release.yml', 'source_validation'), true);
});

// GitHub preserves the original caller identity through nested workflow calls.
function parents(file) {
  return Object.entries(workflows).flatMap(([caller, workflow]) => Object.entries(workflow.jobs ?? {})
    .filter(([, job]) => job.uses === `./.github/workflows/${file}`).map(([id]) => ({ caller, id })));
}
function reachable(file, target, seen = new Set()) {
  if (file === target) return true;
  if (seen.has(file)) return false;
  return parents(file).some(({ caller }) => reachable(caller, target, new Set([...seen, file])));
}
test('mixed release children consume caller admission without suppressing their output producers', () => {
  for (const [file, workflow] of Object.entries(workflows)) {
    const guard = workflow.jobs?.release_actor_guard;
    if (!guard || !Object.hasOwn(workflow.on ?? {}, 'workflow_call') || ['providers-contracts.yml','publish-ui-mobile-dev.yml'].includes(file)) continue;
    const inherited = inheritedCallerAdmission(file, workflows);
    const guardRequired = '${{ !(' + inherited + ') }}';
    const actor = guard.steps.find(step => step.uses === './.github/actions/release-actor-guard');
    assert.ok(actor, file);
    if (guard.outputs || guard.steps.length !== 2) {
      assert.ok(!guard.if?.includes('!(' + inherited + ')'), `${file} must still produce resume/source outputs and input validation`);
      assert.equal(actor.if, guardRequired, `${file} must skip only actor admission`);
      assert.ok(guard.steps.filter(step => step !== actor).every(step => step.if !== guardRequired));
    } else {
      if (file === 'tests.yml') {
        assert.ok(guard.if.includes('!('+inherited+')'), 'provider test guard skips only admitted callers');
        assert.ok(guard.if.includes('inputs.run_providers'), 'provider selection is preserved');
      } else assert.equal(guard.if, guardRequired, `${file} must avoid a duplicate actor runner`);
      assert.equal(actor.if, undefined, `${file} direct admission must be unconditional within its job`);
      for (const [id, job] of Object.entries(workflow.jobs)) {
        if (!needs(job).includes('release_actor_guard')) continue;
        if (job.if?.includes('always()') && !job.environment && !/secrets\s*(?:\.|\[)/.test(JSON.stringify(job))) continue; // result collectors must still report admission failures
        assert.ok(needs(job).includes('trusted_ref_guard'), `${file}/${id} must retain called-control admission`);
        assert.match(job.if, /needs\.trusted_ref_guard\.result == 'success'/, `${file}/${id} refuses failed ref/input admission`);
        if (job.if.includes("needs.release_actor_guard.result == 'skipped'")) assert.ok(job.if.includes(inherited), `${file}/${id} permits skipped actor admission only under the root identity`);
      }
    }
  }
});
test('every caller identity bypass is restricted to guarded workflow entries', () => {
  for (const [file, workflow] of Object.entries(workflows)) {
    for (const [id, job] of Object.entries(workflow.jobs ?? {})) {
      for (const value of [job.if, ...(job.steps ?? []).map(step => step.if)]) {
        if (!String(value).includes('github.workflow_ref')) continue;
        if (!String(value).includes('release.yml@') && !String(value).includes('deploy-on-deploy-branch.yml@')) continue;
        assert.ok(String(value).includes(String(value).includes(inheritedCallerAdmission(file, workflows)) ? inheritedCallerAdmission(file, workflows) : inheritedCallerAdmission('release-npm.yml', workflows)), `${file}/${id} must use GitHub caller identity, never an input`);
        assert.ok(reachable(file, file === 'deploy.yml' ? 'deploy-on-deploy-branch.yml' : 'release.yml'), `${file}/${id} skip must have a reachable admitted caller`);
      }
    }
  }
  // Every root call must transitively depend on successful admission. Nested calls
  // inherit this same run identity; nightly and direct child identities cannot match it.
  for (const [id, job] of Object.entries(workflows['release.yml'].jobs)) {
    if (job.uses?.startsWith('./.github/workflows/')) assert.equal(admitted('release.yml', id), true, id);
  }
});

test('GitHub release publisher retains direct actor admission', () => {
  assert.equal(admitted('publish-github-release.yml', 'publish', new Set(), false), true);
});

if (!process.env.GUARD_ADMISSION_MUTATION) test('OS-temp control passes and removing direct entry admission fails closed', () => {
  const scratch = mkdtempSync(resolve(tmpdir(), 'guard-admission-'));
  try {
    mkdirSync(resolve(scratch, 'scripts/release'), { recursive: true });
    mkdirSync(resolve(scratch, '.github'), { recursive: true });
    cpSync(directory, resolve(scratch, '.github/workflows'), { recursive: true });
    symlinkSync(resolve(root, 'node_modules'), resolve(scratch, 'node_modules'), 'dir');
    const spec = resolve(scratch, 'scripts/release/guard_admission.contract.test.mjs');
    cpSync(fileURLToPath(import.meta.url), spec);
    cpSync(resolve(root, 'scripts/release/guardAdmissionTestkit.mjs'), resolve(scratch, 'scripts/release/guardAdmissionTestkit.mjs'));
    cpSync(resolve(root, 'scripts/release/releaseConditionsTestkit.mjs'), resolve(scratch, 'scripts/release/releaseConditionsTestkit.mjs'));
    const childEnv = { ...process.env, GUARD_ADMISSION_MUTATION: '1' };
    delete childEnv.NODE_TEST_CONTEXT;
    const run = () => spawnSync(process.execPath, ['--test', spec], {
      encoding: 'utf8', env: childEnv,
    });
    const control = run();
    assert.equal(control.status, 0, control.stdout + control.stderr);
    const entry = structuredClone(workflows['release.yml']);
    entry.jobs.release_preflight.steps = entry.jobs.release_preflight.steps.filter(step => step.uses !== './.github/actions/release-actor-guard');
    writeFileSync(resolve(scratch, '.github/workflows/release.yml'), YAML.stringify(entry));
    const red = run();
    assert.equal(red.status, 1, red.stdout + red.stderr);
    assert.match(red.stdout, /direct release entry retains trusted-ref and actor admission/);
    writeFileSync(resolve(scratch, '.github/workflows/release.yml'), YAML.stringify(workflows['release.yml']));
    const child = structuredClone(workflows['build-tauri.yml']);
    child.jobs.release_actor_guard.if = "${{ !(github.event_name == 'workflow_dispatch' && github.workflow_ref == format('{0}/.github/workflows/release.yml@{1}', github.repository, github.ref)) }}";
    writeFileSync(resolve(scratch, '.github/workflows/build-tauri.yml'), YAML.stringify(child));
    const duplicate = run();
    assert.equal(duplicate.status, 1, duplicate.stdout + duplicate.stderr);
    assert.match(duplicate.stdout, /mixed release children consume caller admission/);

  } finally { rmSync(scratch, { recursive: true, force: true }); }
});

test('every direct release entry requires actor admission before secret or environment jobs', () => {
  for (const [file, workflow] of Object.entries(workflows)) {
    if (!Object.keys(workflow.on ?? {}).some(event => event !== 'workflow_call')) continue;
    if (!workflow.jobs?.trusted_ref_guard && !reachable(file, 'release.yml')) continue;
    for (const [id, job] of Object.entries(workflow.jobs ?? {})) {
      if (job.uses?.startsWith('./.github/workflows/')) continue; // callee owns admission before disclosure
      if (!job.environment && !/secrets\s*(?:\.|\[)/.test(JSON.stringify({ env: workflow.env, job }))) continue;
      assert.equal(admitted(file, id, new Set(), false), true, `${file}/${id} direct-trigger credentials require successful admission`);
    }
  }
});

test('every additional caller identity requires successful admission on every path to its child', () => {
  function reaches(caller, target, seen = new Set()) {
    if (caller === target) return true;
    if (seen.has(caller)) return false;
    return Object.values(workflows[caller]?.jobs ?? {}).some(job => job.uses?.startsWith('./.github/workflows/')
      && reaches(job.uses.split('/').pop(), target, new Set([...seen, caller])));
  }
  for (const [file, workflow] of Object.entries(workflows)) {
    const expressions = [workflow.jobs?.release_actor_guard?.if,
      ...(workflow.jobs?.release_actor_guard?.steps ?? []).map(step => step.if)].filter(Boolean);
    if (!expressions.some(value => value.includes('github.workflow_ref'))) continue;
    for (const [, caller] of inheritedCallerAdmission(file, workflows).matchAll(/workflows\/([\w-]+\.yml)@/g)) {
      assert.notEqual(caller, file, 'direct entry must never bypass itself');
      const entryCalls = Object.entries(workflows[caller]?.jobs ?? {}).filter(([, job]) =>
        job.uses?.startsWith('./.github/workflows/') && reaches(job.uses.split('/').pop(), file));
      assert.ok(entryCalls.length, `${caller} must reach ${file}`);
      for (const [id] of entryCalls) assert.equal(admitted(caller, id, new Set(), false), true, `${caller}/${id} before ${file}`);
    }
  }
});


test('scheduled dev inherits release admission only from canonical root control and the original actor', () => {
  const trusted = { repository: 'happier-dev/happier', event_name: 'schedule', ref: 'refs/heads/dev', actor: 'maintainer', triggering_actor: 'maintainer', workflow_ref: 'happier-dev/happier/.github/workflows/release.yml@refs/heads/dev' };
  for (const file of ['publish-cli-binaries.yml', 'publish-hstack-binaries.yml', 'publish-server-runtime.yml', 'publish-ui-web.yml', 'build-tauri.yml', 'build-ui-mobile-local.yml', 'release-npm.yml', 'publish-docker.yml', 'publish-github-release.yml', 'tests.yml', 'publish-ui-mobile-dev.yml']) {
    const guard = workflows[file].jobs.release_actor_guard;
    const actor = guard?.steps.find(step => step.uses === './.github/actions/release-actor-guard');
    const refusal = actor?.if || guard?.if;
    // Candidate publishers authorize in prepare rather than a separate actor job.
    const candidateActor = workflows[file].jobs.prepare?.steps.find(step => step.uses === './.github/actions/release-actor-guard');
    const condition = candidateActor?.if || refusal;
    assert.ok(condition, `${file} has an inherited admission decision`);
    const inputs = { run_providers: true, select_jobs_explicitly: true };
    assert.equal(evaluate(condition, inputs, {}, trusted), false, `${file} consumes admitted schedule`);
    for (const override of [{ repository: 'fork/happier' }, { event_name: 'push' }, { triggering_actor: 'other' }, { ref: 'refs/heads/main' }, { workflow_ref: 'happier-dev/happier/.github/workflows/nightly-dev.yml@refs/heads/dev' }]) {
      assert.equal(evaluate(condition, inputs, {}, { ...trusted, ...override }), true, `${file} preserves admission for ${JSON.stringify(override)}`);
    }
  }
  for (const file of ['promote-branch.yml', 'promote-ui.yml', 'promote-server.yml', 'promote-docs.yml', 'promote-website.yml']) {
    const guard = workflows[file].jobs.release_actor_guard;
    const actor = guard.steps.find(step => step.uses === './.github/actions/release-actor-guard');
    assert.equal(evaluate(actor.if || guard.if, {}, {}, trusted), true, `${file} receives no scheduled standard authority`);
  }
});
