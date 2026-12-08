import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveArtifactVerifyExecution } from '../pipeline/release/publishing/artifact-verify-target.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

// Copy the real control module graph, retaining its package-resolution boundary.
// Only filesystem/package installation is a fixture; verifier logic is unmodified.
async function copyControlModules(fixture, entry, seen = new Set()) {
  if (seen.has(entry)) return;
  seen.add(entry);
  const source = await readFile(join(repoRoot, entry), 'utf8');
  const destination = join(fixture, entry);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, source);
  const imports = source.matchAll(/(?:from\s*|import\s*\(\s*|import\s*|require\s*\(\s*)['"]([^'"]+)['"]/gu);
  for (const [, specifier] of imports) {
    if (!specifier.startsWith('.') || !/\.[cm]js$/u.test(specifier)) continue;
    await copyControlModules(fixture, relative(repoRoot, resolve(repoRoot, dirname(entry), specifier)), seen);
  }
}

test('artifact verification control child runs with source-only workspace dependencies', async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), 'release-control-source-only-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  await copyControlModules(fixture, 'scripts/pipeline/release/verify-artifacts.mjs');
  await mkdir(join(fixture, 'node_modules', '@happier-dev', 'release-runtime'), { recursive: true });
  // The actual package exports point at absent dist files unless happier-source is selected.
  await copyFile(join(repoRoot, 'packages/release-runtime/package.json'), join(fixture, 'node_modules/@happier-dev/release-runtime/package.json'));
  await symlink(join(repoRoot, 'packages/release-runtime/src'), join(fixture, 'node_modules/@happier-dev/release-runtime/src'), 'junction');
  for (const entry of await readdir(join(repoRoot, 'node_modules'), { withFileTypes: true })) {
    if (entry.name === '@happier-dev' || entry.name.startsWith('.') || entry.isFile()) continue;
    await symlink(join(repoRoot, 'node_modules', entry.name), join(fixture, 'node_modules', entry.name), 'junction');
  }
  await mkdir(join(fixture, 'artifacts'));
  const payload = 'verified without built workspace dist\n';
  await writeFile(join(fixture, 'artifacts/payload.txt'), payload);
  await writeFile(join(fixture, 'artifacts/checksums-test.txt'), `${createHash('sha256').update(payload).digest('hex')}  payload.txt\n`);

  const execution = resolveArtifactVerifyExecution({
    repoRoot: fixture,
    source: { kind: 'local-build', ref: 'artifacts' },
    options: { skipSmoke: true },
  });
  const result = spawnSync(execution.command, execution.args, { cwd: execution.cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).verified, ['payload.txt']);
});
