import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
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
      assert.equal(job.with.source_contracts_result, "${{ inputs[format('shared_source_contracts_{0}', inputs.environment == 'production' && 'production' || 'preview')] }}");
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
