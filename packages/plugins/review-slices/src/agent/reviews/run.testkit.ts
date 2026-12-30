import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, expect } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, matchesGlob } from 'node:path';
import type { ExecService, PluginProcessOutput, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type { FileSystemService } from '@happier-dev/plugin-sdk/fs';
import { PluginError } from '@happier-dev/plugin-sdk';
import { runClawpatchReview } from './run.js';

const runGit = promisify(execFile);

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

function completed(value: unknown, exitCode = 0, stderr = ''): PluginProcessResult {
  return { termination: { observed: { kind: 'exit', exitCode }, requestedBy: { kind: 'none' } },
    stdout: Buffer.from(JSON.stringify(value)), stderr: Buffer.from(stderr), stdoutTruncated: false, stderrTruncated: false };
}

// Published 0.8.4 native state shape, with distinct evidence for two slices and unrelated history.
function finding(id: string, featureId: string) {
  return { schemaVersion: 1, findingId: id, featureId, title: `Defect ${id}`, category: 'bug', severity: 'critical',
    confidence: 'high', evidence: [{ path: `${featureId}.ts`, startLine: 4, endLine: 6, symbol: 'run', quote: 'lost write' }],
    reasoning: 'The write is lost before commit.', reproduction: 'Run two concurrent writes.', recommendation: 'Commit before returning.',
    whyTestsDoNotAlreadyCoverThis: 'Only one writer is exercised.', suggestedRegressionTest: 'Run concurrent writers.',
    minimumFixScope: 'transaction', status: 'open', signature: id, linkedPatchAttemptIds: [], createdByRunId: 'native-run',
    createdAt: '2026-11-17T00:00:00Z', updatedAt: '2026-11-17T00:00:00Z' };
}

export async function createClawpatchProcessFixture(mode: 'success' | 'counts-only' | 'failed' | 'all-failed' = 'success', reviewCompletion?: Promise<void>, cleanupFailure = false, slices: readonly string[] = ['slice-a', 'slice-b'], paths: Record<string, string> = {}, folder = '') {
  const repository = await mkdtemp(join(tmpdir(), 'happier-clawpatch-')); directories.push(repository);
  const directory = join(repository, folder);
  await mkdir(directory, { recursive: true });
  const git = async (...args: string[]) => (await runGit('git', args, { cwd: directory })).stdout.trim();
  await runGit('git', ['init', '-q'], { cwd: repository });
  const pathFor = (id: string) => paths[id] ?? `${id}.ts`;
  for (const id of slices) {
    await mkdir(dirname(join(directory, pathFor(id))), { recursive: true });
    await writeFile(join(directory, pathFor(id)), 'export const value = 1;\n');
  }
  await git('add', '--', ...slices.map(pathFor));
  await git('-c', 'user.name=Review Test', '-c', 'user.email=review@example.test', 'commit', '-qm', 'Initial files');
  const controller = new AbortController();
  const stateRoot = join(repository, '.git', 'clawpatch-state');
  let stateDirectory = join(stateRoot, 'repository-a');
  const nativeStatePath = (relativePath: string) => join(stateRoot, relativePath);
  // OS boundary fixture: native process writes and rooted host reads share real files.
  const fs: Pick<FileSystemService, 'getPluginDataDirectory' | 'readFile' | 'stat' | 'list'> = {
    async getPluginDataDirectory(input) {
      stateDirectory = nativeStatePath(input?.relativePath ?? '');
      return stateDirectory;
    },
    async readFile(path) { expect(path.root).toBe('pluginData'); return readFile(nativeStatePath(path.relativePath)); },
    async stat(path) { expect(path.root).toBe('pluginData'); const item = await stat(nativeStatePath(path.relativePath)).catch(error => {
      if (error.code === 'ENOENT') throw new PluginError({ code: 'plugin_fs_not_found', message: 'Missing fixture state.' });
      throw error;
    });
      return { kind: item.isDirectory() ? 'directory' : 'file', size: item.size, modifiedAtMs: item.mtimeMs }; },
    async list(path, options) { expect(path.root).toBe('pluginData');
      const entries = await readdir(nativeStatePath(path.relativePath), { withFileTypes: true });
      const offset = Number(options?.cursor ?? 0);
      return { items: entries.slice(offset, offset + 1).map(item => ({ name: item.name,
        kind: item.isDirectory() ? 'directory' as const : 'file' as const })),
        ...(offset + 1 < entries.length ? { nextCursor: String(offset + 1) } : {}) }; },
  };
  const commands: string[][] = [];
  const environments: unknown[] = [];
  const unsets: (readonly string[] | undefined)[] = [];
  const configs: unknown[] = [];
  const unmapped = new Set<string>();
  let selected: string[] = [];
  let attempts = 0;
  let abandonedSlice: string | undefined;
  let pausedReview: (() => void) | undefined;
  let completeFirstSlice = false;
  const pauseNextReview = (options?: { completeFirstSlice: boolean }) => new Promise<void>(resolve => {
    pausedReview = resolve;
    completeFirstSlice = options?.completeFirstSlice ?? false;
  });
  const exec: Pick<ExecService, 'run' | 'spawn'> = { async run(request, options) {
    const args = [...request.args ?? []];
    if (request.executable.kind === 'systemTool' && request.executable.id === 'git') {
      try {
        const { stdout } = await runGit('git', args, { cwd: request.cwd as string, encoding: 'buffer' });
        return { ...completed({}), stdout };
      } catch {
        return completed({}, 128);
      }
    }
    commands.push(args); environments.push(request.env); unsets.push(request.unsetEnvKeys);
    const config = args.includes('--config') ? JSON.parse(await readFile(args[args.indexOf('--config') + 1]!, 'utf8')) : undefined;
    if (config) configs.push(config);
    expect(request.executable).toEqual({ kind: 'managedDependency', id: 'review-executable' });
    expect(options?.signal?.aborted).toBe(false);
    const state = args[args.indexOf('--state-dir') + 1]!;
    expect(args.slice(-5)).toEqual(['--root', directory, '--state-dir', expect.any(String), '--json']);
    if (args[0] === 'init') {
      await mkdir(join(state, 'runs'), { recursive: true });
      await writeFile(join(state, 'project.json'), '{}');
      await writeFile(join(state, 'config.json'), JSON.stringify({ schemaVersion: 1, exclude: ['dist/**'], provider: { name: 'codex', model: null },
        review: { preservedNativeSetting: true } }));
      return completed({ initialized: true });
    }
    if (args[0] === 'clean-locks') {
      expect(args).toContain('--stale-only');
      if (!abandonedSlice) return completed({ cleared: 0, lockFilesCleared: 0 });
      await writeFile(join(state, 'features', `${abandonedSlice}.json`),
        JSON.stringify({ schemaVersion: 1, featureId: abandonedSlice, status: 'pending', ownedFiles: [{ path: `${abandonedSlice}.ts` }], findingIds: [], analysisHistory: [] }));
      abandonedSlice = undefined;
      return completed({ cleared: 1, lockFilesCleared: 1 });
    }
    if (args[0] === 'map') {
      selected = [];
      await mkdir(join(state, 'features'), { recursive: true });
      const active = slices.filter(id => !unmapped.has(id) && !config?.exclude?.some((folder: string) => matchesGlob(pathFor(id), folder) || pathFor(id).startsWith(folder + '/')));
      for (const featureId of [...slices, 'stale']) {
        const path = join(state, 'features', `${featureId}.json`);
        const previous = await readFile(path, 'utf8').then(JSON.parse, () => undefined);
        if (!active.includes(featureId) && previous === undefined && featureId !== 'stale') continue;
        const status = !active.includes(featureId) ? 'skipped' : previous?.status === 'skipped' ? 'pending' : previous?.status ?? 'pending';
        await writeFile(path, JSON.stringify({ schemaVersion: 1, featureId, ownedFiles: [{ path: pathFor(featureId) }],
          findingIds: [], analysisHistory: [], ...previous, status }));
      }
      return completed({ features: active.length });
    }
    expect(args[0]).toBe('review');
    const since = args.indexOf('--since');
    const changed = since === -1 ? undefined : await git('diff', '--name-only', `${args[since + 1]}...HEAD`, '--')
      .then(output => new Set(output.split('\n')), () => new Set<string>());
    if (changed && args.includes('--include-dirty')) {
      const { stdout } = await runGit('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], { cwd: directory });
      for (const entry of stdout.split('\0').filter(Boolean)) {
        changed.add(entry.slice(3));
      }
    }
    const featureList = args.indexOf('--feature-list');
    const limit = args.indexOf('--limit');
    selected = featureList !== -1
      ? [...new Set((await readFile(args[featureList + 1]!, 'utf8')).trim().split('\n'))]
        .slice(0, limit === -1 ? undefined : Number(args[limit + 1]))
      : (await Promise.all(slices.map(async id => {
        const feature = await readFile(join(state, 'features', `${id}.json`), 'utf8').then(JSON.parse, () => undefined);
        if (!feature) return [];
        if (changed) return changed.has(pathFor(id)) ? [id] : [];
        return feature.status === 'pending' || feature.status === 'error' ? [id] : [];
      }))).flat().slice(0, limit === -1 ? 1 : Number(args[limit + 1]));
    if (changed && !selected.length) return completed({ next: 'no features touched by diff' });
    if (args.includes('--dry-run')) return completed({ dryRun: true, wouldReview: selected.length, featureIds: selected });
    if (pausedReview) {
      const started = pausedReview;
      pausedReview = undefined;
      // The native process boundary observes the runtime's local Stop signal.
      if (completeFirstSlice) {
        await mkdir(join(state, 'runs'), { recursive: true });
        await mkdir(join(state, 'findings'), { recursive: true });
        await writeFile(join(state, 'runs', 'interrupted.json'), JSON.stringify({
          schemaVersion: 1, runId: 'interrupted', command: 'review', status: 'running', finishedAt: null, headSha: await git('rev-parse', 'HEAD'),
          startedAt: '2026-11-17T00:00:00Z', claimedFeatureIds: selected, findingIds: [], errors: [],
        }));
        await writeFile(join(state, 'findings', 'one.json'), JSON.stringify({
          ...finding('one', 'slice-a'), updatedAt: '2026-11-17T00:00:00.500Z', createdByRunId: 'interrupted',
        }));
        await writeFile(join(state, 'features', 'slice-a.json'), JSON.stringify({
          schemaVersion: 1, featureId: 'slice-a', status: 'needs-fix', ownedFiles: [{ path: 'slice-a.ts' }], findingIds: ['one'],
          analysisHistory: [{ kind: 'review', runId: 'interrupted', createdAt: '2026-11-17T00:00:01Z' }],
        }));
      }
      abandonedSlice = selected[completeFirstSlice ? 1 : 0]!;
      await writeFile(join(state, 'features', `${abandonedSlice}.json`),
        JSON.stringify({ schemaVersion: 1, featureId: abandonedSlice, status: 'claimed', findingIds: [], analysisHistory: [] }));
      await new Promise<void>(resolve => {
        options!.signal!.addEventListener('abort', () => resolve(), { once: true });
        started();
      });
      return { ...completed({}), termination: { observed: { kind: 'signal', signal: 'SIGTERM' }, requestedBy: { kind: 'abort' } } };
    }
    await mkdir(join(state, 'runs'), { recursive: true });
    await mkdir(join(state, 'findings'), { recursive: true });
    for (const [id, slice] of [['one', 'slice-a'], ['two', 'slice-b'], ['old', 'stale']]) {
      await writeFile(join(state, 'findings', `${id}.json`), JSON.stringify(finding(id!, slice!)), { flag: 'wx' }).catch(error => {
        if (error.code !== 'EEXIST') throw error;
      });
    }
    const failed = mode === 'all-failed' ? selected : mode === 'failed' ? selected.slice(-1) : [];
    const reviewed = selected.filter(id => !failed.includes(id));
    const attemptedAt = new Date(Date.UTC(2026, 10, 17, 0, 0, ++attempts)).toISOString();
    for (const id of reviewed) await writeFile(join(state, 'features', `${id}.json`),
      JSON.stringify({ schemaVersion: 1, featureId: id, status: 'reviewed', ownedFiles: [{ path: pathFor(id) }], findingIds: [id === 'slice-a' ? 'one' : 'two'],
        analysisHistory: [{ kind: 'review', runId: 'native-run', createdAt: attemptedAt }] }));
    for (const id of failed) {
      const path = join(state, 'features', `${id}.json`);
      const feature = JSON.parse(await readFile(path, 'utf8'));
      await writeFile(path, JSON.stringify({ ...feature, status: 'error',
        analysisHistory: [...feature.analysisHistory, { kind: 'review-error', runId: 'native-run', createdAt: attemptedAt }] }));
    }
    if (mode !== 'counts-only') await writeFile(join(state, 'runs', 'native-run.json'), JSON.stringify({
      schemaVersion: 1, runId: 'native-run', command: 'review', startedAt: '2026-11-17T00:00:01Z',
      status: failed.length ? 'failed' : 'completed', headSha: await git('rev-parse', 'HEAD'),
      claimedFeatureIds: selected, findingIds: reviewed.map(id => id === 'slice-a' ? 'one' : 'two'),
      errors: failed.map(() => ({ message: 'provider unavailable', code: 'provider-failed' })),
    }));
    await reviewCompletion;
    return failed.length ? completed({}, 1, 'clawpatch review start run=native-run features=2 jobs=2\n')
      : completed({ run: 'native-run', reviewed: 2, findings: 2 });
  }, async spawn(request, options) {
    let listener: ((chunk: PluginProcessOutput) => void) | undefined;
    return { write: async () => {}, closeStdin: async () => {}, dispose: async () => { if (cleanupFailure) throw new Error('OS cleanup failed'); },
      waitForExit: async () => completed({}).termination,
      onOutput(callback) { listener = callback; return { dispose() { listener = undefined; } }; },
      async wait() {
        // Published 0.8.4 stderr progress is independent of final stdout JSON.
        // Byte chunks exercise event framing rather than assuming one line per chunk.
        const bytes = Buffer.from('clawpatch review feature-start index=1 total=2 feature=slice-a title=First slice\n'
          + 'clawpatch review feature-done index=1 total=2 feature=slice-a findings=1 elapsed=1s\n'
          + 'clawpatch review feature-start index=2 total=2 feature=slice-b title=Second slice\n'
          + 'clawpatch review feature-done index=2 total=2 feature=slice-b findings=1 elapsed=1s\n');
        for (let offset = 0; offset < bytes.length; offset++) {
          listener?.({ sequence: offset, stream: 'stderr', data: bytes.subarray(offset, offset + 1) });
        }
        return exec.run(request, options);
      },
    };
  } };
  return { directory, get state() { return stateDirectory; }, git, fs, commands, environments, unsets, configs, unmapped, controller, exec, pauseNextReview, selected: () => selected,
    run: () => runClawpatchReview({ exec, fs, cwd: directory,
      stateRelativePath: 'repository-a', signal: controller.signal }) };
}
