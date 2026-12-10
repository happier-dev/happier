import assert from 'node:assert/strict';
import { createHook } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { runDevTargetsDoctor } from '../utils/dev_targets/doctor.mjs';
import { readHappyCliRuntimeInputFreshness } from '../utils/proc/cli_runtime_inputs.mjs';
import { inspectUiPostinstallOutputs } from '../utils/proc/ui_postinstall.mjs';
import { inspectLatestPublishedRuntimeSnapshot } from './activate_runtime_snapshot.mjs';
import { applySourceRevision, readDeclaredShippedPaths, readSourceRevisionDescriptor, resolveSourceRevision } from './source_revision.mjs';
import { sweepSourceRevisionUploads } from '../utils/dev_targets/source_revision_upload.mjs';
import { syncExecutionHostSkills } from '../utils/execution_host/skills_sync.mjs';
import { commitSourceSyntax } from '../../../../scripts/workspaces/commitSourceSyntax.mjs';
import { captureBuildInputFiles, readBuildInputIdentity } from '../../../../scripts/workspaces/buildInputConvergence.mjs';
import { createTypecheckInputObservation } from '../../../../scripts/workspaces/typecheckDiagnostics.mjs';
import { publishWorkspaceSourceTypecheckProjects } from '../../../../scripts/workspaces/workspaceSourceTypecheck.mjs';

async function measureFsConcurrency(fn) {
  let inFlight = 0;
  let maxInFlight = 0;
  const active = new Set();
  const hook = createHook({
    init(asyncId, type) {
      if (type === 'FSREQPROMISE' || type === 'FSREQCALLBACK') {
        active.add(asyncId);
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
      }
    },
    after(asyncId) {
      if (active.delete(asyncId)) inFlight -= 1;
    },
    destroy(asyncId) {
      if (active.delete(asyncId)) inFlight -= 1;
    },
  });
  hook.enable();
  try {
    const result = await fn();
    return { result, maxInFlight };
  } finally {
    hook.disable();
  }
}

test('runDevTargetsDoctor overlaps mutagen and target SSH/managed-runtime checks', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const targets = Array.from({ length: 4 }, (_, i) => ({
    name: `target-${i}`,
    platform: 'posix',
    ssh: `host-${i}`,
    repoDir: '/repo',
    cliHomeDir: '/home',
    remoteServerPort: null,
    managedRuntime: { kind: 'lima', instance: `vm-${i}` },
  }));
  const result = await runDevTargetsDoctor(
    { targets, env: {} },
    {
      async runProcess() {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return { code: 0 };
      },
      async doctorManagedRuntime() {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return { ok: true };
      },
    },
  );
  assert.equal(result.ok, true);
  assert.equal(result.targets.length, 4);
  assert.ok(maxInFlight >= 5, `expected concurrent doctor probes, observed maxInFlight=${maxInFlight}`);
});

test('readHappyCliRuntimeInputFreshness overlaps FS reads across CLI tree', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'w75-cli-inputs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cliDir = join(root, 'apps', 'cli');
  await mkdir(join(cliDir, 'src'), { recursive: true });
  await writeFile(join(cliDir, 'package.json'), JSON.stringify({ name: '@happier-dev/cli' }));
  await Promise.all(Array.from({ length: 30 }, (_, i) => writeFile(join(cliDir, 'src', `file-${i}.ts`), `export const v${i} = ${i};\n`)));

  const { result, maxInFlight } = await measureFsConcurrency(() => readHappyCliRuntimeInputFreshness(cliDir));
  assert.match(result.fingerprint, /^[a-f0-9]{64}$/);
  assert.ok(maxInFlight > 1, `expected concurrent FS ops in readHappyCliRuntimeInputFreshness, observed maxInFlight=${maxInFlight}`);
});

test('inspectUiPostinstallOutputs overlaps directory traversal in uiInputDigest', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'w75-ui-postinstall-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const uiDir = join(root, 'apps', 'ui');
  await mkdir(join(uiDir, 'tools', 'patches'), { recursive: true });
  await mkdir(join(root, 'node_modules', 'react-native-enriched-markdown', 'lib', 'module', 'web'), { recursive: true });
  await writeFile(join(root, 'node_modules', 'react-native-enriched-markdown', 'lib', 'module', 'web', 'streamingReveal.js'), '');
  await writeFile(join(uiDir, 'package.json'), JSON.stringify({
    name: '@happier-dev/app',
    scripts: { 'postinstall:real': 'echo ok' },
    happier: { installFreshnessInputs: ['tools/patches'] },
  }));
  await writeFile(join(uiDir, 'tools', 'resolveUiPostinstallTasks.mjs'), [
    "export function resolveUiPostinstallTasks() { return ['task-a']; }",
    "export function resolveUiPostinstallTaskInputs({ installFreshnessInputs }) { return { 'task-a': installFreshnessInputs }; }",
  ].join('\n'));
  await Promise.all(Array.from({ length: 24 }, (_, i) => writeFile(join(uiDir, 'tools', 'patches', `p-${i}.txt`), `patch-${i}`)));

  const { maxInFlight } = await measureFsConcurrency(() => inspectUiPostinstallOutputs(uiDir, root, { env: {} }));
  assert.ok(maxInFlight > 1, `expected concurrent FS ops in uiInputDigest, observed maxInFlight=${maxInFlight}`);
});

test('inspectLatestPublishedRuntimeSnapshot overlaps manifest reads across buildsDir', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'w75-snapshots-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const buildsDir = join(root, 'runtime', 'builds');
  await mkdir(buildsDir, { recursive: true });
  await Promise.all(Array.from({ length: 16 }, async (_, i) => {
    const dir = join(buildsDir, `snap-${i}`);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({ version: 1, snapshotId: `snap-${i}`, components: {} }));
  }));

  const { maxInFlight } = await measureFsConcurrency(() => inspectLatestPublishedRuntimeSnapshot({ stackBaseDir: root }));
  assert.ok(maxInFlight > 1, `expected concurrent manifest reads in inspectLatestPublishedRuntimeSnapshot, observed maxInFlight=${maxInFlight}`);
});

test('applySourceRevision and readDeclaredShippedPaths overlap FS operations', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'w75-source-rev-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repoDir = join(root, 'repo');
  const captureDir = join(root, 'capture');
  await mkdir(join(repoDir, 'apps', 'cli', 'src'), { recursive: true });
  await mkdir(join(captureDir, 'apps', 'cli', 'src'), { recursive: true });
  await writeFile(join(repoDir, 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
  await writeFile(join(repoDir, 'apps', 'cli', 'package.json'), JSON.stringify({ name: '@happier-dev/cli', files: ['dist'] }));
  const files = ['apps/cli/package.json'];
  for (let i = 0; i < 24; i += 1) {
    const rel = `apps/cli/src/f-${i}.ts`;
    files.push(rel);
    await writeFile(join(repoDir, rel), `export const x${i} = ${i};\n`);
  }
  const git = (...args) => execFileSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' });
  git('init', '--quiet');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'init');
  const rev = await resolveSourceRevision({ repoDir, outputDir: join(root, 'revs'), components: ['daemon'] });
  const descriptor = await readSourceRevisionDescriptor(rev.descriptorPath);
  for (const rel of files) {
    await mkdir(dirname(join(captureDir, rel)), { recursive: true });
    await writeFile(join(captureDir, rel), await readFile(join(repoDir, rel)));
  }

  const applied = await measureFsConcurrency(() => applySourceRevision({ captureDir, files, ownerDirs: ['apps/cli'], descriptor }));
  assert.ok(applied.maxInFlight > 1, `expected concurrent FS ops in applySourceRevision, observed maxInFlight=${applied.maxInFlight}`);

  const ownerDirs = Array.from({ length: 12 }, (_, i) => `packages/pkg-${i}`);
  await Promise.all(ownerDirs.map(async (d) => {
    await mkdir(join(captureDir, d), { recursive: true });
    await writeFile(join(captureDir, d, 'package.json'), JSON.stringify({ name: d, files: ['dist'] }));
  }));
  const shipped = await measureFsConcurrency(() => readDeclaredShippedPaths(captureDir, ownerDirs));
  assert.equal(shipped.result.size, 12);
  assert.ok(shipped.maxInFlight > 1, `expected concurrent manifest reads in readDeclaredShippedPaths, observed maxInFlight=${shipped.maxInFlight}`);
});

test('sweepSourceRevisionUploads overlaps lstat operations', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'w75-rev-uploads-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const oldTime = new Date(Date.now() - 3 * 60 * 60 * 1000);
  await Promise.all(Array.from({ length: 20 }, async (_, i) => {
    const filePath = join(root, `source-revision-${String(i).padStart(4, '0')}.json.gz`);
    await writeFile(filePath, `payload-${i}`);
    await utimes(filePath, oldTime, oldTime);
  }));
  const { result, maxInFlight } = await measureFsConcurrency(() => sweepSourceRevisionUploads({ root, dryRun: true }));
  assert.equal(result.reclaimablePaths.length, 20);
  assert.ok(maxInFlight > 1, `expected concurrent lstat ops in sweepSourceRevisionUploads, observed maxInFlight=${maxInFlight}`);
});

test('syncExecutionHostSkills overlaps skill root synchronizations', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'w75-skills-sync-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const rel of ['.codex/skills', '.agents/skills', '.claude/skills']) {
    await mkdir(join(root, rel), { recursive: true });
    await writeFile(join(root, rel, 'SKILL.md'), '# skill');
  }
  let inFlight = 0;
  let maxInFlight = 0;
  const result = await syncExecutionHostSkills({
    profile: { instance: 'test-vm', limaHome: '/tmp/lima', guestHomeDir: '/home/guest', hostWorkspaceDir: root, guestWorkspaceDir: '/work', sshConfigFile: '/tmp/ssh' },
    executor: {
      capture: async (_cmd, args) => args.includes('mkdir') ? { exitCode: 0, out: '', err: '' } : { exitCode: 0, out: '/home/guest\n', err: '' },
    },
    hostHomeDir: root,
    boundary: {
      capture: async () => {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 20));
        inFlight -= 1;
        return { exitCode: 0, out: '', err: '' };
      },
    },
  });
  assert.equal(result.roots.filter((r) => r.status === 'synced').length, 3);
  assert.ok(maxInFlight >= 2, `expected concurrent rsync across skill roots, observed maxInFlight=${maxInFlight}`);
});

test('commitSourceSyntax batches git object reads instead of spawning git show per file', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'w75-commit-syntax-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repoDir = join(root, 'repo');
  const binDir = join(root, 'bin');
  const logFile = join(root, 'git-calls.log');
  await mkdir(repoDir, { recursive: true });
  await mkdir(binDir, { recursive: true });

  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const wrapper = join(binDir, 'git');
  await writeFile(wrapper, `#!/bin/sh\necho "$*" >> ${JSON.stringify(logFile)}\nexec ${JSON.stringify(realGit)} "$@"\n`);
  await chmod(wrapper, 0o755);

  const git = (...args) => execFileSync(realGit, ['-C', repoDir, ...args], { encoding: 'utf8' });
  git('init', '--quiet');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  await writeFile(join(repoDir, 'base.ts'), 'export const base = 0;\n');
  git('add', '-A');
  git('commit', '--quiet', '-m', 'base');
  const base = git('rev-parse', 'HEAD').trim();

  await Promise.all(Array.from({ length: 20 }, (_, i) => writeFile(join(repoDir, `f-${i}.ts`), `export const v${i}: number = ${i};\n`)));
  git('add', '-A');
  git('commit', '--quiet', '-m', 'add 20 files');
  const tree = git('rev-parse', 'HEAD^{tree}').trim();

  const origPath = process.env.PATH;
  process.env.PATH = `${binDir}:${origPath}`;
  let res;
  try {
    res = await commitSourceSyntax({ repo: repoDir, base, tree });
  } finally {
    process.env.PATH = origPath;
  }
  assert.deepEqual(res, { findings: [], parsed: 20 });
  const calls = (await readFile(logFile, 'utf8')).trim().split('\n').filter(Boolean);
  assert.ok(calls.length <= 2, `expected <= 2 batched git invocations for 20 files, observed ${calls.length}: ${calls.slice(0, 5).join(' | ')}`);

  // Preserve exact syntax-error detection, duplicate-import detection, and fail-closed missing-tree throws.
  await writeFile(join(repoDir, 'a-bad-syntax.ts'), 'export const broken = ;\n');
  await writeFile(join(repoDir, 'b-dup-import.ts'), "import { join } from 'node:path';\nimport { join } from 'node:path';\nexport const p = join('a', 'b');\n");
  git('add', '-A');
  git('commit', '--quiet', '-m', 'add broken files');
  const brokenTree = git('rev-parse', 'HEAD^{tree}').trim();
  const brokenRes = await commitSourceSyntax({ repo: repoDir, base, tree: brokenTree });
  assert.equal(brokenRes.parsed, 22);
  assert.equal(brokenRes.findings.length, 2);
  assert.match(brokenRes.findings[0], /^a-bad-syntax\.ts:1:/);
  assert.match(brokenRes.findings[1], /^b-dup-import\.ts:2:\d+: Duplicate import binding: join$/);
  await assert.rejects(() => commitSourceSyntax({ repo: repoDir, base, tree: '0000000000000000000000000000000000000000' }));
});

test('buildInputConvergence readBuildInputIdentity and captureBuildInputFiles overlap FS ops', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'w75-build-conv-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sourceDir = join(root, 'src');
  const captureDir = join(root, 'cap');
  await mkdir(join(sourceDir, 'files'), { recursive: true });
  const relFiles = Array.from({ length: 24 }, (_, i) => `files/f-${i}.ts`);
  await Promise.all(relFiles.map((rel, i) => writeFile(join(sourceDir, rel), `export const x${i} = ${i};\n`)));

  const idRun = await measureFsConcurrency(() => readBuildInputIdentity({ sourceDir, files: relFiles }));
  assert.match(idRun.result, /^[a-f0-9]{64}$/);
  assert.ok(idRun.maxInFlight > 1, `expected concurrent FS ops in readBuildInputIdentity, observed maxInFlight=${idRun.maxInFlight}`);

  const capRun = await measureFsConcurrency(() => captureBuildInputFiles({ sourceDir, captureDir, readPaths: () => relFiles }));
  assert.equal(capRun.result.files.length, 24);
  assert.ok(capRun.maxInFlight > 1, `expected concurrent FS ops in captureBuildInputFiles, observed maxInFlight=${capRun.maxInFlight}`);
});

test('createTypecheckInputObservation overlaps stat operations in initial capture and publish', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'w75-tc-obs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'src'), { recursive: true });
  await Promise.all(Array.from({ length: 24 }, (_, i) => writeFile(join(root, 'src', `m-${i}.ts`), `export const m${i} = ${i};\n`)));
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { noEmit: true }, include: ['src/**/*.ts'] }));
  const projects = [{ args: ['--noEmit', '-p', join(root, 'tsconfig.json')] }];

  const initRun = await measureFsConcurrency(() => createTypecheckInputObservation(projects, root));
  assert.ok(initRun.maxInFlight > 1, `expected concurrent stat ops in createTypecheckInputObservation init, observed maxInFlight=${initRun.maxInFlight}`);

  const pubRun = await measureFsConcurrency(() => initRun.result.publish());
  assert.deepEqual(pubRun.result.changed, []);
  assert.ok(pubRun.maxInFlight > 1, `expected concurrent stat ops in createTypecheckInputObservation publish, observed maxInFlight=${pubRun.maxInFlight}`);
});

test('publishWorkspaceSourceTypecheckProjects overlaps writeJsonAtomic calls', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'w75-ws-tc-pub-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const preparedProjects = new Map();
  for (let i = 0; i < 12; i += 1) {
    const key = join(root, `orig-${i}.json`);
    preparedProjects.set(key, {
      project: {},
      target: join(root, `out-${i}.json`),
      config: { extends: key, compilerOptions: { noEmit: true }, references: [] },
    });
  }
  const pubRun = await measureFsConcurrency(() => publishWorkspaceSourceTypecheckProjects({
    declarationImports: new Map(),
    preparedProjects,
  }));
  assert.deepEqual(pubRun.result, []);
  assert.ok(pubRun.maxInFlight > 1, `expected concurrent writeJsonAtomic ops in publishWorkspaceSourceTypecheckProjects, observed maxInFlight=${pubRun.maxInFlight}`);
});
