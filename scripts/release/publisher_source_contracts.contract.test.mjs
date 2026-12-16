import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { evaluate } from './releaseConditionsTestkit.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
for (const [name, environment, sourceJob, channelJob] of [
  ['release.yml', 'dev', 'source_validation', 'release_channels'],
  ['nightly-alpha.yml', 'alpha', 'verify_source_ci', 'candidates'],
]) test(`${name} carries stable production proof through the shared exact-source owner`, async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { parse } = await import('yaml');
  const workflow = parse(readFileSync(join(root, '.github/workflows', name), 'utf8'));
  const validation = workflow.jobs[sourceJob];
  const inputs = { channel: environment };
  const github = { event_name: environment === 'dev' ? 'schedule' : 'workflow_dispatch' };
  const resolve = value => typeof value === 'string' && value.startsWith('${{') ? evaluate(value, inputs, {}, github) : value;
  assert.equal(validation.uses, './.github/workflows/release-source-validation.yml');
  assert.equal(resolve(validation.with.validation_profile), 'stable');
  assert.equal(resolve(validation.with.nightly), true);
  assert.equal(resolve(validation.with.base_refs), 'main');
  const consumer = workflow.jobs[channelJob];
  assert.ok(consumer.needs.includes(sourceJob));
  const needs = Object.fromEntries(consumer.needs.map(id => [id, { result: 'success', outputs: {} }]));
  assert.equal(Boolean(evaluate(consumer.if, inputs, needs, github)), true);
  needs[sourceJob].result = 'failure';
  assert.equal(Boolean(evaluate(consumer.if, inputs, needs, github)), false, 'failed source proof cannot reach signing or publication');
  if (environment === 'alpha') {
    const graph = consumer.steps.find(step => step.id === 'run');
    assert.equal(graph.env.SOURCE_CONTRACTS_RESULT, '${{ needs.verify_source_ci.outputs.source_contracts_production }}');
    assert.match(graph.env.ALPHA_RELEASE_EVIDENCE, /needs\.verify_source_ci\.outputs\.source_sha/u);
    assert.equal(workflow.jobs.verify_candidates.with.source_binary_smoke_validated,
      "${{ needs.verify_source_ci.outputs.binary_smoke_production == 'success' }}");
  } else {
    assert.equal(consumer.with[`shared_source_contracts_${environment}`], '${{ needs.' + sourceJob + '.outputs.source_contracts_production }}');
    assert.equal(consumer.with[`shared_binary_smoke_${environment}`], '${{ needs.' + sourceJob + '.outputs.binary_smoke_production }}');
    const channel = parse(readFileSync(join(root, '.github/workflows/release-channel.yml'), 'utf8'));
    const smoke = channel.jobs.verify_candidates.with.source_binary_smoke_validated;
    assert.equal(evaluate(smoke, { environment, [`shared_binary_smoke_${environment}`]: 'success' }, {}), true);
    assert.equal(evaluate(smoke, { environment, [`shared_binary_smoke_${environment}`]: 'failure' }, {}), false);
  }
  const source = parse(readFileSync(join(root, '.github/workflows/release-source-validation.yml'), 'utf8'));
  assert.equal(source.on.workflow_call.inputs.nightly.default, false);
  assert.equal(source.jobs.ci['timeout-minutes'], '${{ inputs.nightly == true && 180 || 15 }}');
  const selection = source.jobs.source_plan.steps.find((step) => step.id === 'selection');
  assert.equal(selection.env.RISK_MYSQL_CONTRACT, '${{ inputs.nightly != true && steps.source.outputs.risk_mysql_contract }}');
  assert.equal(selection.env.RISK_PLATFORM_SERVICES, '${{ inputs.nightly != true && steps.source.outputs.risk_platform_services }}');
  assert.equal(selection.env.RISK_TRUST_ROOTS, '${{ steps.source.outputs.risk_trust_roots }}');
});

test('nightly production policy consumes proof or runs one fallback and never projects a failed fallback', async (t) => {
  const { readFileSync, writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { spawnSync } = await import('node:child_process');
  const { parse } = await import('yaml');
  const release = parse(readFileSync(join(root, '.github/workflows/release.yml'), 'utf8'));
  const source = parse(readFileSync(join(root, release.jobs.source_validation.uses), 'utf8'));
  const step = source.jobs.source_contracts.steps.find((step) => step.id === 'contracts');
  const scratch = mkdtempSync(join(tmpdir(), 'happier-nightly-production-proof-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  // Only the external command boundary is replaced; policy selection and proof projection remain real.
  for (const command of ['pnpm', 'yarn']) writeFileSync(join(scratch, command), '#!/bin/sh\nprintf "%s\\n" "$HAPPIER_EMBEDDED_POLICY_ENV" >> "$CALL_LOG"\nexit "${FALLBACK_EXIT:-0}"\n', { mode: 0o755 });
  for (const [proof, exit, calls] of [['success', '0', ''], ['', '0', 'production\n'], ['', '7', 'production\n']]) {
    const output = join(scratch, 'output'); const log = join(scratch, 'calls');
    writeFileSync(output, ''); writeFileSync(log, '');
    const result = spawnSync('bash', ['-c', step.run], { cwd: root, encoding: 'utf8', env: { ...process.env,
      PATH: `${scratch}:${process.env.PATH}`, CALL_LOG: log, GITHUB_OUTPUT: output,
      BASE_REFS: evaluate(release.jobs.source_validation.with.base_refs, { channel: 'dev' }, {}, { event_name: 'schedule' }), PREVIEW_RESULT: '', PRODUCTION_RESULT: proof,
      CONTROL_PREVIEW_RESULT: '', CONTROL_PRODUCTION_RESULT: '', FALLBACK_EXIT: exit } });
    assert.equal(result.status === 0, exit === '0', result.stderr);
    assert.equal(readFileSync(log, 'utf8'), calls);
    assert.equal(readFileSync(output, 'utf8'), exit === '0' ? 'source_contracts_production=success\n' : '');
  }
});
for (const [script, product] of [
  ['scripts/pipeline/release/publish-ui-web.mjs', []],
  ['scripts/pipeline/release/publishing/publish-binary-release.mjs', ['--product', 'cli']],
]) {
  test(`${script}: standalone false cannot bypass source contracts; admitted proof skips the duplicate`, () => {
    const args = [script, ...product, '--channel', 'preview', '--run-contracts', 'false', '--check-installers', 'false', '--dry-run'];
    const execute = (proof) => execFileSync(process.execPath, args, {
      cwd: root, encoding: 'utf8',
      env: { ...process.env, GH_REPO: 'happier-dev/happier', GH_TOKEN: '',
        HAPPIER_RELEASE_SOURCE_CONTRACTS_RESULT: proof,
        HAPPIER_RELEASE_PUBLISHED_VERSIONS_JSON: JSON.stringify({ github: {}, npm: {} }) },
    });
    assert.match(execute(''), /test:release:contracts/);
    assert.match(execute('skipped'), /test:release:contracts/);
    assert.doesNotMatch(execute('success'), /test:release:contracts/);
  });
}


test('shared source contracts consume matching proof and run each missing selected policy once', async (t) => {
  const { readFileSync, writeFileSync, mkdtempSync, rmSync, chmodSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { parse } = await import('yaml');
  const workflow = parse(readFileSync(join(root, '.github/workflows/release-source-validation.yml'), 'utf8'));
  const step = workflow.jobs.source_contracts.steps.find((step) => step.id === 'contracts');
  const scratch = mkdtempSync(join(tmpdir(), 'happier-source-contract-test-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const command = join(scratch, 'pnpm');
  writeFileSync(command, '#!/bin/sh\nprintf "%s\\n" "$HAPPIER_EMBEDDED_POLICY_ENV" >> "$CALL_LOG"\n');
  chmodSync(command, 0o755);
  writeFileSync(join(scratch, 'yarn'), readFileSync(command)); chmodSync(join(scratch, 'yarn'), 0o755);
  for (const [preview, production, calls] of [['success', 'success', ''], ['success', '', 'production\n'], ['', '', 'preview\nproduction\n']]) {
    const log = join(scratch, 'calls'); const output = join(scratch, 'output');
    writeFileSync(log, ''); writeFileSync(output, '');
    execFileSync('bash', ['-c', step.run], { cwd: root, env: { ...process.env,
      PATH: `${scratch}:${process.env.PATH}`, CALL_LOG: log, GITHUB_OUTPUT: output,
      BASE_REFS: 'preview,main,preview', SOURCE_PROFILE: 'stable',
      PREVIEW_RESULT: preview, PRODUCTION_RESULT: production } });
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').sort(), calls.trim().split('\n').sort());
    assert.equal(readFileSync(output, 'utf8'), 'source_contracts_preview=success\nsource_contracts_production=success\n');
  }
});

test('control-only parent proof refreshes workflow contracts and cannot project success after refresh failure', async (t) => {
  const { readFileSync, writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { parse } = await import('yaml');
  const { spawnSync } = await import('node:child_process');
  const step = parse(readFileSync(join(root, '.github/workflows/release-source-validation.yml'), 'utf8')).jobs.source_contracts.steps.find(step => step.id === 'contracts');
  const scratch = mkdtempSync(join(tmpdir(), 'happier-control-contracts-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  // Node/package-manager invocations are the process boundary; execute the real workflow selection.
  writeFileSync(join(scratch, 'node'), '#!/bin/sh\nprintf "%s:control\\n" "$HAPPIER_EMBEDDED_POLICY_ENV" >> "$CALL_LOG"\nexit "${CONTROL_EXIT:-0}"\n', { mode: 0o755 });
  writeFileSync(join(scratch, 'pnpm'), '#!/bin/sh\nprintf "%s:full\\n" "$HAPPIER_EMBEDDED_POLICY_ENV" >> "$CALL_LOG"\n', { mode: 0o755 });
  for (const exit of ['0', '7']) {
    const log = join(scratch, 'calls'); const output = join(scratch, 'output');
    writeFileSync(log, ''); writeFileSync(output, '');
    const result = spawnSync('bash', ['-c', step.run], { cwd: root, encoding: 'utf8', env: { ...process.env,
      PATH: `${scratch}:${process.env.PATH}`, CALL_LOG: log, GITHUB_OUTPUT: output,
      BASE_REFS: 'v0.3,main', PREVIEW_RESULT: '', PRODUCTION_RESULT: '',
      CONTROL_PREVIEW_RESULT: 'success', CONTROL_PRODUCTION_RESULT: '', CONTROL_EXIT: exit } });
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').sort(), ['preview:control', 'production:full']);
    assert.equal(result.status === 0, exit === '0', result.stderr);
    assert.equal(readFileSync(output, 'utf8').includes('success'), exit === '0');
  }
});

test('publisher proof is available only to reusable calls and is projected by channel without cross-policy fallback', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { parse } = await import('yaml');
  const workflows = join(root, '.github/workflows');
  const channel = parse(readFileSync(join(workflows, 'release-channel.yml'), 'utf8'));
  for (const job of Object.values(channel.jobs)) {
    if (/workflows\/(publish-(cli-binaries|hstack-binaries|server-runtime|runner-binaries|ui-web)|release-npm)\.yml$/.test(job.uses ?? '')) {
      for (const environment of ['preview', 'production', 'dev', 'alpha']) {
        const proofs = Object.fromEntries(['preview', 'production', 'dev', 'alpha'].map(name => [`shared_source_contracts_${name}`, `proof-${name}`]));
        assert.equal(evaluate(job.with.source_contracts_result, { environment, ...proofs }, {}), `proof-${environment}`);
        proofs[`shared_source_contracts_${environment}`] = '';
        assert.equal(evaluate(job.with.source_contracts_result, { environment, ...proofs }, {}), '', 'another policy cannot stand in for the selected source proof');
      }
    }
  }
  for (const name of readdirSync(workflows).filter((name) => /^publish-(cli-binaries|hstack-binaries|server-runtime|runner-binaries|ui-web)\.yml$/.test(name))) {
    const workflow = parse(readFileSync(join(workflows, name), 'utf8'));
    assert.equal(workflow.on.workflow_dispatch.inputs.source_contracts_result, undefined);
    assert.equal(workflow.on.workflow_call.inputs.source_contracts_result.default, '');
  }
});

test('missing policies overlap and a failed policy cannot publish aggregate proof', async (t) => {
  const { readFileSync, writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { parse } = await import('yaml');
  const { spawnSync } = await import('node:child_process');
  const step = parse(readFileSync(join(root, '.github/workflows/release-source-validation.yml'), 'utf8')).jobs.source_contracts.steps.find(step => step.id === 'contracts');
  const scratch = mkdtempSync(join(tmpdir(), 'happier-parallel-policy-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  // Package-manager processes are the system boundary. The readiness files make
  // the serial implementation fail instead of merely comparing elapsed time.
  const stub = '#!/bin/sh\ntouch "$PROBE/$HAPPIER_EMBEDDED_POLICY_ENV"\nsleep 1\ntest -f "$PROBE/preview" && test -f "$PROBE/production" || exit 12\nif [ "$HAPPIER_EMBEDDED_POLICY_ENV" = production ]; then exit "${POLICY_EXIT:-0}"; fi\n';
  for (const command of ['pnpm', 'yarn']) writeFileSync(join(scratch, command), stub, { mode: 0o755 });
  for (const failure of ['0', '1']) {
    const output = join(scratch, 'output'); writeFileSync(output, '');
    const result = spawnSync('bash', ['-c', step.run], { cwd: root, encoding: 'utf8', env: { ...process.env,
      PATH: scratch + ':' + process.env.PATH, PROBE: scratch, POLICY_EXIT: failure,
      BASE_REFS: 'preview,main', PREVIEW_RESULT: '', PRODUCTION_RESULT: '',
      CONTROL_PREVIEW_RESULT: '', CONTROL_PRODUCTION_RESULT: '', GITHUB_OUTPUT: output } });
    assert.equal(result.status, Number(failure), result.stderr);
    assert.equal(readFileSync(output, 'utf8').includes('success'), failure === '0');
  }
});

for (const [script, product, build] of [
  ['scripts/pipeline/release/publish-ui-web.mjs', [], /build-ui-web-bundle\.mjs/],
  ['scripts/pipeline/release/publishing/publish-binary-release.mjs', ['--product', 'cli'], /build-cli-binaries\.mjs/],
]) {
  test(`${script}: only admitted trust roots suppress installer source checks while preserving candidate checks`, () => {
    for (const [proof, enabled] of [['', true], ['skipped', true], ['failure', true], ['success', false]]) {
      const output = execFileSync(process.execPath, [script, ...product,
        '--channel', 'stable', '--allow-stable', 'true', '--version', '0.3.0', '--base-version', '0.3.0',
        '--run-contracts', 'false', '--check-installers', 'true', '--dry-run'], {
        cwd: root, encoding: 'utf8', env: { ...process.env,
          GH_REPO: 'happier-dev/happier', GH_TOKEN: '',
          HAPPIER_RELEASE_SOURCE_CONTRACTS_RESULT: 'success',
          HAPPIER_RELEASE_TRUST_ROOTS_RESULT: proof,
          HAPPIER_RELEASE_PUBLISHED_VERSIONS_JSON: JSON.stringify({ github: {}, npm: {} }) },
      });
      assert.equal(/sync-installers\.mjs --check/.test(output), enabled, `trust roots: ${proof || 'absent'}`);
      assert.match(output, build, 'source proof must retain the candidate build');
      assert.match(output, /verify-artifacts\.mjs/, 'source proof must retain candidate verification');
    }
  });
}

test('publisher trust-root admission follows the exact admitted source through reusable calls only', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { parse } = await import('yaml');
  const workflows = join(root, '.github/workflows');
  const publisher = /^publish-(cli-binaries|hstack-binaries|server-runtime|runner-binaries|ui-web)\.yml$/;
  const channel = parse(readFileSync(join(workflows, 'release-channel.yml'), 'utf8'));
  for (const job of Object.values(channel.jobs)) {
    if (!publisher.test((job.uses ?? '').split('/').at(-1))) continue;
    assert.equal(job.with.trust_roots_result, '${{ inputs.shared_trust_roots_result }}');
    assert.equal(job.with.authorized_sha, '${{ needs.plan.outputs.source_sha }}');
  }
  for (const name of readdirSync(workflows).filter(name => publisher.test(name))) {
    const workflow = parse(readFileSync(join(workflows, name), 'utf8'));
    assert.equal(workflow.on.workflow_dispatch.inputs.trust_roots_result, undefined);
    assert.equal(workflow.on.workflow_call.inputs.trust_roots_result.default, '');
    assert.equal(workflow.env.HAPPIER_RELEASE_TRUST_ROOTS_RESULT, '${{ inputs.trust_roots_result }}');
  }
});
