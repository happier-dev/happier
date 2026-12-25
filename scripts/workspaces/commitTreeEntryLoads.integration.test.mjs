// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// A miniature shared checkout: this repository's HEAD objects (alternates, no copy), a full working
// tree of HEAD with the installation mounted the way captured trees mount it, and uncommitted edits
// on top. Entry loads of that working tree are what the gate used to judge.
// The repository that owns the installation (through apps/, so a scratch copy of this file resolves it too).
const real = path.dirname(fs.realpathSync(fileURLToPath(new URL('../../apps', import.meta.url))));
test('the catalog entry prepares ignored UI assets from the captured source before importing native leaves', async t => {
  const c = await sharedCheckout(t);
  const { ENTRY_GRAPHS, loadEntryGraph } = await import('../../apps/stack/scripts/perf/entry-load.mjs');
  const graph = ENTRY_GRAPHS.find(graph => graph.id === 'ui-catalog');
  assert.ok(graph);
  // Match the exact-tree harness's existing Protocol input preparation.
  const { writeEmbeddedFeaturePolicies } = await import(path.join(c.dir,
    'packages/protocol/scripts/generate-embedded-feature-policies.mjs'));
  await writeEmbeddedFeaturePolicies({ repoRoot: c.dir });
  assert.equal(fs.existsSync(path.join(c.dir,
    'apps/ui/sources/components/atmosphere/backdropWorkletCore.generated.js')), false);
  // Voice has its own registry assertions; this regression exercises the catalog import graph.
  const result = await loadEntryGraph({ ...graph, testFiles: ['sources/agents/catalog/catalog.test.ts'] },
    { repoDir: c.dir, signal: t.signal });
  assert.equal(result.status, 'passed', JSON.stringify(result));
});

async function sharedCheckout(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commit-tree-checkout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.GIT_INDEX_FILE;
  const git = (args, input) => execFileSync('git', args, { cwd: dir, env, input, encoding: 'utf8', maxBuffer: 2 ** 30 });
  git(['init', '-q']);
  const objects = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: real, encoding: 'utf8' }).trim();
  fs.writeFileSync(path.join(dir, '.git/objects/info/alternates'), `${path.join(objects, 'objects')}\n`);
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: real, encoding: 'utf8' }).trim();
  git(['update-ref', 'HEAD', head]);
  git(['read-tree', head]);
  const { extractRevision } = await import('../../apps/stack/scripts/build/source_revision_install.mjs');
  const { mountCapturedWorkspaceDependencies } = await import('./buildInputConvergence.mjs');
  const { readWorkspacePackages } = await import('../../packages/cli-common/sourceRuntimeEntries.mjs');
  await extractRevision({ repoDir: dir, revision: head, outputDir: dir });
  const workspaceDirs = [...(await readWorkspacePackages(dir)).values()].map(w => path.relative(dir, w.root)).filter(Boolean);
  await mountCapturedWorkspaceDependencies({ sourceDir: real, captureDir: dir, workspaceDirs });
  const read = name => fs.readFileSync(path.join(dir, name), 'utf8');
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), value);
  // A lane's packet: its own working-tree edits, committed from HEAD in a private index (no worktree).
  const packet = (files, from = head) => {
    for (const [name, value] of Object.entries(files)) write(name, value);
    const index = path.join(dir, '.git', `packet-${process.hrtime.bigint()}`);
    const penv = { ...env, GIT_INDEX_FILE: index };
    execFileSync('git', ['read-tree', from], { cwd: dir, env: penv });
    for (const [name, value] of Object.entries(files)) {
      const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: value, encoding: 'utf8' }).trim();
      execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${blob},${name}`], { cwd: dir, env: penv });
    }
    const tree = execFileSync('git', ['write-tree'], { cwd: dir, env: penv, encoding: 'utf8' }).trim();
    fs.rmSync(index, { force: true });
    return tree;
  };
  return { dir, head, git, read, write, packet };
}
