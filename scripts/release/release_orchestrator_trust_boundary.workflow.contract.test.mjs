import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function loadReleaseWorkflow(name = 'release.yml') {
  const raw = await readFile(join(repoRoot, '.github', 'workflows', name), 'utf8');
  return parse(raw);
}

function checkoutSteps(job) {
  return job.steps.filter((step) => step?.uses === 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262');
}

function assertTrustedControlCheckout(step) {
  assert.equal(step?.with?.repository, '${{ job.workflow_repository }}');
  assert.equal(step?.with?.ref, '${{ job.workflow_sha }}');
  assert.equal(step?.with?.['persist-credentials'], false);
  assert.equal(step?.with?.path, undefined, 'trusted control must remain the workspace root');
}

function assertNoExpressionInterpolationInShell(job, jobName) {
  for (const step of job.steps) {
    if (typeof step?.run !== 'string') continue;
    assert.doesNotMatch(
      step.run,
      /\$\{\{/,
      `${jobName} must pass workflow metadata through env instead of interpolating it into shell`,
    );
  }
}

test('trusted bump orchestrator never executes a candidate-local bump script', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'happier-release-bump-trust-'));
  const candidateRoot = join(tempRoot, 'candidate');
  const remoteRoot = join(tempRoot, 'remote.git');
  const marker = join(tempRoot, 'candidate-script-executed');
  const trustedScript = join(repoRoot, 'scripts', 'pipeline', 'release', 'bump-versions-dev.mjs');

  try {
    await mkdir(candidateRoot, { recursive: true });
    execFileSync('git', ['init', '--bare', remoteRoot]);
    execFileSync('git', ['init'], { cwd: candidateRoot });
    execFileSync('git', ['config', 'user.name', 'Release Trust Test'], { cwd: candidateRoot });
    execFileSync('git', ['config', 'user.email', 'release-trust@example.invalid'], { cwd: candidateRoot });
    execFileSync('git', ['remote', 'add', 'origin', remoteRoot], { cwd: candidateRoot });

    for (const rel of [
      'apps/ui/package.json',
      'apps/server/package.json',
      'apps/website/package.json',
      'apps/cli/package.json',
      'apps/stack/package.json',
      'packages/relay-server/package.json',
    ]) {
      await mkdir(dirname(join(candidateRoot, rel)), { recursive: true });
      await writeFile(join(candidateRoot, rel), '{"version":"1.0.0"}\n');
    }
    await writeFile(join(candidateRoot, 'apps/ui/app.config.js'), 'export default { version: "1.0.0" };\n');
    execFileSync('git', ['add', '.'], { cwd: candidateRoot });
    execFileSync('git', ['commit', '-m', 'fixture'], { cwd: candidateRoot });

    const candidateScript = join(candidateRoot, 'scripts', 'pipeline', 'release', 'bump-version.mjs');
    await mkdir(dirname(candidateScript), { recursive: true });
    await writeFile(candidateScript, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'executed');\n`);

    execFileSync(process.execPath, [trustedScript, '--bump-cli', 'patch'], {
      cwd: candidateRoot,
      stdio: 'pipe',
    });

    const cliPackage = JSON.parse(await readFile(join(candidateRoot, 'apps/cli/package.json'), 'utf8'));
    assert.equal(cliPackage.version, '1.0.1');
    await assert.rejects(access(marker), 'candidate-local executable must remain inert');
    assert.equal(execFileSync('git', ['rev-parse', 'refs/remotes/origin/dev'], { cwd: candidateRoot, encoding: 'utf8' }).trim().length, 40);
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});
