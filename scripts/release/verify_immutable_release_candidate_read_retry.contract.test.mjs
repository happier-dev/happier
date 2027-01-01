import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import YAML from 'yaml';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

// The release identity check and the signature verifier are network/OS boundaries here; the
// candidate inspector is the real owner under test.
async function writeNodeMock(binDir) {
  const nodeMock = path.join(binDir, 'node');
  await writeFile(nodeMock, `#!/usr/bin/env bash
case "$*" in *immutable-release-candidate.mjs*) exec ${JSON.stringify(process.execPath)} "$@" ;; esac
exit 0
`);
  await chmod(nodeMock, 0o755);
}

// The action runs the checked-out control bytes from $GITHUB_WORKSPACE/.release-control.
async function createWorkspace(fixtureRoot) {
  const workspace = path.join(fixtureRoot, 'workspace');
  await mkdir(workspace);
  await symlink(repoRoot, path.join(workspace, '.release-control'));
  return workspace;
}

async function readAction() {
  return YAML.parse(await readFile(
    path.join(repoRoot, '.github', 'actions', 'verify-immutable-release-candidate', 'action.yml'),
    'utf8',
  ));
}

test('immutable candidate verification refuses an asset the signed checksum envelope does not name', async (t) => {
  const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'happier-candidate-unsigned-'));
  t.after(() => rm(fixtureRoot, { recursive: true, force: true }));
  const binDir = path.join(fixtureRoot, 'bin');
  const candidateDir = path.join(fixtureRoot, 'candidate');
  await mkdir(binDir);
  await mkdir(candidateDir);
  await writeNodeMock(binDir);
  const workspace = await createWorkspace(fixtureRoot);
  await writeFile(path.join(candidateDir, 'happier-v0.3.0-preview.1-linux-x64.tar.gz'), 'archive');
  await writeFile(
    path.join(candidateDir, 'checksums-happier-v0.3.0-preview.1.txt'),
    `${'a'.repeat(64)}  happier-v0.3.0-preview.1-linux-x64.tar.gz\n`,
  );
  await writeFile(path.join(candidateDir, 'checksums-happier-v0.3.0-preview.1.txt.minisig'), 'signature');
  await writeFile(path.join(candidateDir, 'checksums-happier-v0.3.0-preview.1.txt.minisig2'), 'signature');
  const verifyStep = (await readAction()).runs.steps.find((step) => step.id === 'verify');
  const run = () => spawnSync('bash', ['-c', verifyStep.run], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      GITHUB_WORKSPACE: workspace,
      RUNNER_TEMP: fixtureRoot,
      CANDIDATE_DIR: candidateDir,
      CANDIDATE_TAG: 'cli-v0.3.0-preview.1',
      CHECKSUMS: path.join(candidateDir, 'checksums-happier-v0.3.0-preview.1.txt'),
    },
  });
  assert.equal(run().status, 0, 'a complete signed envelope reaches the verifier');
  await writeFile(path.join(candidateDir, 'unbound.json'), '{}');
  const refused = run();
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /unsigned assets: unbound\.json/);
});
