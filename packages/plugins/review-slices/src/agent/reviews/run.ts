import { cp, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { PluginError, projectPluginFailureText } from '@happier-dev/plugin-sdk';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type { FileSystemService } from '@happier-dev/plugin-sdk/fs';
import { createSecureTempDirectorySync } from '@happier-dev/plugin-sdk/fs';
import type { ReviewFinding } from '@happier-dev/plugin-sdk/reviews';
import { readSliceFinding, readSliceLastAttempt, readSliceReviewCheckpoint, readSliceRun, readSliceSelection, readSlicePaths,
  wasOpenFindingSavedInReview, type SliceFindingEvidence } from './state.js';

export const CLAWPATCH_MANAGED_DEPENDENCY = 'review-executable';

export type ClawpatchReviewResult = Readonly<{
  status: 'completed' | 'partial' | 'failed';
  nativeRunId: string | null;
  nativeFailureCode?: string;
  coverage?: Readonly<{ reviewed: number; mapped: number; failed?: number; limited?: true }>;
  recoveredCount?: number;
  findings: readonly ReviewFinding[];
  findingEvidence: readonly SliceFindingEvidence[];
  errors: readonly Readonly<{ message: string; code: string | null }>[];
}>;

export type RunClawpatchReviewInput = Readonly<{
  exec: Pick<ExecService, 'run' | 'spawn'>;
  fs: Pick<FileSystemService, 'getPluginDataDirectory' | 'readFile' | 'stat' | 'list'>;
  cwd: string;
  /** Omit to keep the native state in this invocation's scratch directory. */
  stateRelativePath?: string;
  featureIds?: readonly string[];
  reviewAll?: boolean;
  jobs?: number;
  folder?: string;
  changedSince?: string;
  includeDirty?: boolean;
  excludeFolders?: readonly string[];
  limit?: number;
  mode?: 'default' | 'deslopify';
  provider?: string;
  model?: string;
  reasoningEffort?: string;
  instructions?: string;
  onProgress?: (progress?: Readonly<{ phase: 'start' | 'done'; featureId: string; index: number; total: number }>) => void;
  environment?: Readonly<Record<string, string>>;
  unsetEnvKeys?: readonly string[];
  /** Secret-free scalar projection of the native Codex owner's admitted config. */
  codexConfig?: Readonly<Record<string, string | number | boolean | null>>;
  signal: AbortSignal;
  /** Report cleanup separately so it cannot replace the review result. */
  onCleanupFailure?: () => void;
}>;

function checkCancellation(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('clawpatch cancelled', 'AbortError');
}

function succeeded(result: PluginProcessResult): boolean {
  return result.termination.requestedBy.kind === 'none'
    && result.termination.observed.kind === 'exit' && result.termination.observed.exitCode === 0;
}

/** Native 0.8.4 ends the stderr of a failed command with `error: <reason>`; a launch as another user puts its heading before it. */
function readFailureReason(result: PluginProcessResult): string | undefined {
  return [...Buffer.from(result.stderr).toString('utf8').matchAll(/^(?:agent_launch_failed stage=child_exit [^:\n]*: )?error: (.+)$/gmu)]
    .at(-1)?.[1]?.trim();
}

/** The failure a person reads: clawpatch's own reason, or where to look when it gave none. */
export function clawpatchFailure(reason: string | undefined, code = 'clawpatch_review_failed') {
  return { code, severity: 'error', message: reason
    ? `clawpatch could not finish: ${projectPluginFailureText(new Error(reason))}${/EACCES|permission denied/iu.test(reason)
      // Its state folder belongs to the user Happier runs as.
      ? '\nIf this computer runs sessions as a separate user, Hunts with clawpatch do not work there yet.' : ''}`
    : 'clawpatch could not finish. Check the native installation and selected model access.' } as const;
}

function requireSuccess(result: PluginProcessResult): void {
  if (!succeeded(result)) throw new PluginError(clawpatchFailure(readFailureReason(result)));
}

function decode(result: PluginProcessResult): unknown {
  if (result.stdoutTruncated) throw new Error('Native clawpatch result is incomplete');
  return JSON.parse(Buffer.from(result.stdout).toString('utf8'));
}

/** Native 0.8.4 owns mapping, scheduling and retained state. This adapter only
 * selects explicit slices and joins native run and finding records. */
export function runClawpatchReview(input: RunClawpatchReviewInput): Promise<ClawpatchReviewResult> {
  return withNativeSelection(input, directory => selectAndReview(input, directory, false));
}

export function countClawpatchSlices(input: RunClawpatchReviewInput): Promise<number> {
  return withNativeSelection(input, directory => selectAndReview(input, directory, true));
}

async function withNativeSelection<T>(input: RunClawpatchReviewInput, execute: (directory: string) => Promise<T>): Promise<T> {
  checkCancellation(input.signal);
  const selection = createSecureTempDirectorySync({ prefix: 'review-clawpatch-selection' });
  try {
    return await execute(selection.path);
  } finally {
    try { selection.cleanup(); }
    catch { input.onCleanupFailure?.(); }
  }
}

function selectAndReview(input: RunClawpatchReviewInput, selectionDirectory: string, countOnly: false): Promise<ClawpatchReviewResult>;
function selectAndReview(input: RunClawpatchReviewInput, selectionDirectory: string, countOnly: true): Promise<number>;
async function selectAndReview(input: RunClawpatchReviewInput, selectionDirectory: string, countOnly: boolean): Promise<ClawpatchReviewResult | number> {
  const scoped = Boolean(input.folder || input.changedSince);
  if (scoped && (input.reviewAll || input.featureIds !== undefined)) throw new PluginError({
    code: 'clawpatch_scope_unsupported',
    message: 'Choose a folder or changed-since scope, or choose slices to rerun.',
  });
  const excluded = (input.excludeFolders ?? []).map(folder => {
    const relative = folder.replace(/\\/gu, '/').replace(/^(?:\.\/)+/u, '').replace(/\/+$/u, '');
    if (folder.startsWith('/') || folder.startsWith('\\') || relative.startsWith('/')
        || /^[a-z]:/iu.test(relative) || relative.split('/').includes('..') || !relative) {
      throw new PluginError({ code: 'clawpatch_scope_unsupported', message: 'Enter folders relative to the repository.' });
    }
    return relative.endsWith('/**') ? relative : relative + '/**';
  });
  const { stateRelativePath } = input;
  const statePath = stateRelativePath === undefined ? undefined
    : (name: string) => ({ root: 'pluginData' as const, relativePath: `${stateRelativePath}/${name}` });
  let initialized = false;
  if (statePath) {
    try {
      await input.fs.stat(statePath('project.json'), { signal: input.signal });
      initialized = true;
    } catch (error) {
      if (!(error instanceof PluginError) || error.code !== 'plugin_fs_not_found') throw error;
    }
  }

  // Mapping and stale-lock cleanup update state. A Count gives them private
  // copies of the native selection inputs, including prior attempts and claims.
  const retained = stateRelativePath !== undefined && (!countOnly || initialized)
    ? await input.fs.getPluginDataDirectory({ relativePath: stateRelativePath, signal: input.signal }) : undefined;
  const directory = countOnly || !retained ? join(selectionDirectory, 'state') : retained;
  if (countOnly && retained) {
    const selectionState = new Set(['project.json', 'config.json', 'features', 'runs', 'locks']);
    await cp(retained, directory, { recursive: true, filter: source => {
      checkCancellation(input.signal);
      const [top, name] = relative(retained, source).split(sep);
      return !top || selectionState.has(top) && (!name || /^[A-Za-z0-9_-]+\.json$/u.test(name));
    } });
  }
  const durableRecordPath = countOnly ? undefined : statePath;
  const readState = async (name: string) => durableRecordPath
    ? new TextDecoder().decode(await input.fs.readFile(durableRecordPath(name), { signal: input.signal }))
    : readFile(join(directory, name), { encoding: 'utf8', signal: input.signal });
  const readRecord = async (folder: string, id: string): Promise<unknown> =>
    JSON.parse(await readState(`${folder}/${safeRecordId(id)}.json`));
  const listRecordIds = async (folder: string) => {
    const names: string[] = [];
    if (!durableRecordPath) {
      checkCancellation(input.signal);
      for (const item of await readdir(join(directory, folder), { withFileTypes: true })) {
        if (item.isFile()) names.push(item.name);
      }
    } else {
      let cursor: string | undefined;
      do {
        const page = await input.fs.list(durableRecordPath(folder), { cursor, signal: input.signal });
        for (const item of page.items) {
          if (item.kind === 'file') names.push(item.name);
        }
        cursor = page.nextCursor;
      } while (cursor !== undefined);
    }
    return names.filter(name => /^[A-Za-z0-9_-]+\.json$/u.test(name)).map(name => name.slice(0, -5)).sort();
  };
  const common = ['--no-input', '--root', input.cwd, '--state-dir', directory, '--json'];
  const commonFiles: string[] = [];
  const providerArgs = [
    ...(input.provider ? ['--provider', input.provider] : []),
    ...(input.model ? ['--model', input.model] : []),
    ...(input.reasoningEffort ? ['--reasoning-effort', input.reasoningEffort] : []),
  ];
  const invoke = async (args: readonly string[], files: readonly string[] = []) => {
    checkCancellation(input.signal);
    input.onProgress?.();
    const requiredFiles = [...commonFiles, ...files];
    const request = { executable: { kind: 'managedDependency', id: CLAWPATCH_MANAGED_DEPENDENCY } as const,
      args: [...args, ...common], cwd: input.cwd,
      ...(requiredFiles.length ? { requiredFiles } : {}),
      // Clawpatch has no unlimited option. The containing Run ends a slice.
      env: { ...input.environment, CLAWPATCH_PROVIDER_TIMEOUT_MS: '2147483647' }, unsetEnvKeys: input.unsetEnvKeys };
    const options = { signal: input.signal, outputDelivery: 'invocation' } as const;
    let result: PluginProcessResult;
    if (args[0] === 'review' && !args.includes('--dry-run')) {
      const child = await input.exec.spawn(request, options);
      const decoder = new TextDecoder();
      let pending = '';
      const consume = (text: string) => {
        pending += text;
        let end: number;
        while ((end = pending.indexOf('\n')) !== -1) {
          const line = pending.slice(0, end);
          pending = pending.slice(end + 1);
          // Native 0.8.4 progress.ts emits these ordered fields on stderr.
          // Forward reported units only, never infer completion from log volume.
          const match = /^clawpatch review feature-(start|done) index=(\d+) total=(\d+) feature=(\S+)(?:\s|$)/u.exec(line);
          if (match) input.onProgress?.({ phase: match[1] === 'start' ? 'start' : 'done',
            index: Number(match[2]), total: Number(match[3]), featureId: match[4]! });
        }
      };
      const subscription = child.onOutput(chunk => {
        if (chunk.stream === 'stderr') consume(decoder.decode(chunk.data, { stream: true }));
      });
      try {
        result = await child.wait();
        consume(decoder.decode() + '\n');
      } finally {
        subscription.dispose();
        try { await child.dispose(); }
        catch { input.onCleanupFailure?.(); }
      }
    } else result = await input.exec.run(request, options);
    checkCancellation(input.signal);
    if (result.termination.requestedBy.kind === 'abort') throw new DOMException('clawpatch cancelled', 'AbortError');
    if (result.termination.observed.kind === 'failed') {
      throw new PluginError(result.termination.observed.diagnostic);
    }
    return result;
  };
  const defaultHunt = !scoped && input.featureIds === undefined && !input.reviewAll;
  const readFeatures = async () => Promise.all((await listRecordIds('features')).map(id => readRecord('features', id)));
  if (!initialized) {
    requireSuccess(await invoke(['init']));
  } else {
    // A hard stop can leave a claimed feature. Only the native lock owner
    // knows which claims are stale and can return them to its pending queue.
    requireSuccess(await invoke(['clean-locks', '--stale-only']));
  }
  if (input.codexConfig || excluded.length) {
    // Init owns native defaults. Preserve those settings and override only the
    // admitted route in a trusted explicit file; never persist credentials.
    const config: Record<string, unknown> & { exclude: readonly string[]; provider: Readonly<Record<string, unknown>> } =
      JSON.parse(await readState('config.json'));
    const configPath = join(selectionDirectory, 'config.json');
    await writeFile(configPath, JSON.stringify({
      ...config, exclude: [...config.exclude, ...excluded],
      provider: { ...config.provider, codexConfig: input.codexConfig ?? {} },
    }));
    common.unshift('--config', configPath);
    commonFiles.push(configPath);
  }
  // Mapping can drop deleted paths from an otherwise active slice.
  const previousPaths = new Map(defaultHunt && initialized
    ? (await readFeatures()).map(feature => [readSliceSelection(feature).featureId, readSlicePaths(feature)] as const)
    : []);
  const mapResult = await invoke(['map', ...providerArgs]);
  requireSuccess(mapResult);
  const mappedRepository = decode(mapResult);
  if (!mappedRepository || typeof mappedRepository !== 'object' || !('features' in mappedRepository)
      || typeof mappedRepository.features !== 'number' || !Number.isSafeInteger(mappedRepository.features)
      || mappedRepository.features < 0) throw new Error('Invalid native clawpatch mapped feature count');
  const mappedCount = mappedRepository.features;
  let mappedFeatures: ReturnType<typeof readFeatures> | undefined;
  const readMappedFeatures = () => mappedFeatures ??= readFeatures();
  const scopeArgs = [
    ...(input.folder ? ['--project', input.folder] : []),
    ...(input.changedSince ? ['--since', input.changedSince, ...(input.includeDirty ? ['--include-dirty'] : [])] : []),
  ];
  let featureIds = input.featureIds;
  const features = excluded.length || scoped && input.limit !== undefined ? (await readMappedFeatures()).map(readSliceSelection) : undefined;
  const skipped = new Set(features?.filter(feature => feature.status === 'skipped').map(feature => feature.featureId));
  if (scoped && (features || input.limit !== undefined) && mappedCount > 0) {
    // Changed-since selection includes skipped records. Keep native scope and
    // sort order, intersected with the current mapping.
    const nativeSelection = await invoke(['review', '--dry-run', '--limit', String(features?.length ?? mappedCount), ...scopeArgs, ...providerArgs]);
    requireSuccess(nativeSelection);
    featureIds = readDryRunFeatureIds(decode(nativeSelection));
  }
  featureIds = featureIds?.filter(id => !skipped.has(id));
  const recoveryErrors: ClawpatchReviewResult['errors'][number][] = [];
  const runs = new Map<string, ReturnType<typeof readSliceRun>>();
  const recovered = defaultHunt && initialized
    ? await readUnfinishedReviewFindings(listRecordIds, readRecord, recoveryErrors, runs, skipped, countOnly)
    : new Map<string, UnfinishedFinding>();
  if (defaultHunt || input.reviewAll && featureIds === undefined) {
    let untrackedPaths: Promise<readonly string[] | null> | undefined;
    const changesByCommit = new Map<string, Promise<ReadonlySet<string> | null>>();
    const activeFeatures = (await readMappedFeatures()).map(native => ({ native, ...readSliceSelection(native) }))
      .filter(feature => feature.status !== 'skipped');
    const selected = await Promise.all(activeFeatures.map(async ({ native, featureId, status }) => {
      if (input.reviewAll || status === 'pending' || status === 'error') return featureId;
      if (status === 'claimed') return undefined;
      const checkpoint = readSliceReviewCheckpoint(native, featureId);
      const commit = checkpoint && runs.get(checkpoint.runId)?.headSha;
      if (!commit) return featureId;
      let changes = changesByCommit.get(commit);
      if (!changes) {
        untrackedPaths ??= readGitPaths(input, ['ls-files', '-z', '--others', '--exclude-standard']);
        changes = readChangedPaths(input, commit, untrackedPaths);
        changesByCommit.set(commit, changes);
      }
      const paths = await changes;
      return !paths || [...readSlicePaths(native), ...previousPaths.get(featureId) ?? []].some(path => paths.has(path))
        ? featureId : undefined;
    }));
    featureIds = selected.filter(id => id !== undefined);
  }
  checkCancellation(input.signal);
  if (mappedCount === 0 || featureIds?.length === 0) {
    if (countOnly) return 0;
    const mapped = await collectFindings(null, [], recovered, readRecord, recoveryErrors);
    checkCancellation(input.signal);
    return {
      status: mappedCount === 0 && !scoped && !recoveryErrors.length ? 'completed' : 'partial', nativeRunId: null,
      ...(defaultHunt ? { coverage: { reviewed: 0, mapped: mappedCount }, recoveredCount: mapped.length } : {}),
      findings: mapped.map(item => item.finding), findingEvidence: mapped.map(item => item.evidence), errors: recoveryErrors,
    };
  }
  // Without an explicit limit the native selector takes just one eligible slice.
  const eligibleCount = featureIds ? new Set(featureIds).size : mappedCount;
  const limited = input.limit !== undefined && eligibleCount > input.limit;
  if (limited && featureIds) {
    // Preserve the selector's order for ties. Native records failed attempts
    // as well as successful reviews in the same history.
    const eligible = new Set(featureIds);
    const lastAttempt = new Map((await readMappedFeatures()).flatMap(feature => {
      const { featureId } = readSliceSelection(feature);
      return eligible.has(featureId) ? [[featureId, readSliceLastAttempt(feature)] as const] : [];
    }));
    const lastAttemptFor = (id: string) => lastAttempt.get(id) ?? Number.NEGATIVE_INFINITY;
    featureIds = [...featureIds].sort((a, b) => lastAttemptFor(a) - lastAttemptFor(b));
  }
  const selectionPath = join(selectionDirectory, 'slices.txt');
  if (featureIds) await writeFile(selectionPath, featureIds.join('\n') + '\n');
  const selectionArgs = featureIds
    ? ['--feature-list', selectionPath, ...(limited ? ['--limit', String(input.limit)] : [])]
    : ['--limit', String(mappedCount)];
  const promptPath = join(selectionDirectory, 'instructions.txt');
  if (input.instructions) await writeFile(promptPath, input.instructions);
  const result = await invoke(['review', ...(countOnly ? ['--dry-run'] : []), ...selectionArgs,
    ...(input.mode === 'deslopify' ? ['--mode', input.mode] : []),
    ...(input.jobs === undefined ? [] : ['--jobs', String(input.jobs)]),
    ...(featureIds ? [] : scopeArgs),
    ...(input.instructions ? ['--prompt-file', promptPath] : []), ...providerArgs],
    [...(featureIds ? [selectionPath] : []), ...(input.instructions ? [promptPath] : [])]);
  if (countOnly) {
    requireSuccess(result);
    return readDryRunFeatureIds(decode(result)).length;
  }
  // A failed native review still writes its run and full findings. Its start
  // diagnostic identifies that run; never discover it by scanning old history.
  const response = succeeded(result) ? decode(result) : null;
  if (input.changedSince && response && typeof response === 'object'
      && 'next' in response && response.next === 'no features touched by diff') {
    return { status: 'partial', nativeRunId: null, findings: [], findingEvidence: [], errors: [] };
  }
  const runId = response && typeof response === 'object' && 'run' in response && typeof response.run === 'string'
    ? response.run
    : !result.stderrTruncated ? /(?:^|\n)clawpatch review start run=([A-Za-z0-9_-]+)(?:\s|$)/u.exec(Buffer.from(result.stderr).toString('utf8'))?.[1] : undefined;
  if (!runId) throw new PluginError(clawpatchFailure(readFailureReason(result)));
  const run = readSliceRun(await readRecord('runs', runId), runId);
  const errors = [...run.errors, ...recoveryErrors];
  const mapped = await collectFindings(runId, run.findingIds, recovered, readRecord, errors);
  checkCancellation(input.signal);
  // Native 0.8.7 records one fatal error per failed slice. Finding drops
  // are recorded alongside them but do not mean the slice failed to run.
  const fatalErrors = run.errors.filter(({ code }) => code !== 'schema-drop'
    && code !== 'validation-drop' && code !== 'registry-verifier-drop');
  const failed = fatalErrors.length;
  const reviewed = run.claimedFeatureIds.length - failed;
  const status = run.status === 'failed' && failed > 0 && reviewed > 0 ? 'partial'
    : !succeeded(result) || run.status !== 'completed' ? 'failed'
      : errors.length || scoped || reviewed < mappedCount ? 'partial' : 'completed';
  const nativeFailureCode = status === 'failed' ? fatalErrors.find(({ code }) => code)?.code : undefined;
  return { status, ...(nativeFailureCode ? { nativeFailureCode } : {}),
    ...(defaultHunt || failed > 0 || limited ? { coverage: { reviewed, mapped: limited ? eligibleCount : mappedCount,
      ...(failed ? { failed } : {}), ...(limited ? { limited: true } : {}) } } : {}),
    ...(defaultHunt ? { recoveredCount: mapped.filter(item => item.evidence.runId !== runId).length } : {}),
    nativeRunId: runId, findings: mapped.map(item => item.finding), findingEvidence: mapped.map(item => item.evidence), errors };
}

function readDryRunFeatureIds(response: unknown): readonly string[] {
  if (response && typeof response === 'object') {
    if ('next' in response && response.next === 'no features touched by diff') return [];
    if ('featureIds' in response && Array.isArray(response.featureIds)
        && response.featureIds.every((id): id is string => typeof id === 'string')) return response.featureIds;
  }
  throw new Error('Invalid native clawpatch dry-run selection');
}

/** One comparison of the files as they are now per distinct retained review commit,
 * named from the review folder like the slices. A missing object or incomplete Git response cannot establish that a slice is current. */
async function readChangedPaths(input: RunClawpatchReviewInput, commit: string, untrackedPaths: Promise<readonly string[] | null>) {
  const [changed, untracked] = await Promise.all([
    readGitPaths(input, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '--relative', '-z', commit, '--']),
    untrackedPaths,
  ]);
  return changed && untracked ? new Set([...changed, ...untracked]) : null;
}

async function readGitPaths(input: RunClawpatchReviewInput, args: readonly string[]): Promise<readonly string[] | null> {
  const result = await input.exec.run({
    executable: { kind: 'systemTool', id: 'git' },
    cwd: input.cwd,
    args,
  }, { signal: input.signal });
  checkCancellation(input.signal);
  if (!succeeded(result) || result.stdoutTruncated) return null;
  return new TextDecoder().decode(result.stdout).split('\0').filter(Boolean);
}

type UnfinishedFinding = Readonly<{ runId: string; native: unknown }>;

async function collectFindings(
  runId: string | null,
  findingIds: readonly string[],
  recovered: ReadonlyMap<string, UnfinishedFinding>,
  readRecord: (folder: string, id: string) => Promise<unknown>,
  errors: ClawpatchReviewResult['errors'][number][],
) {
  const recordedNow = new Set(findingIds);
  const ids = [...new Set([...findingIds, ...recovered.keys()])];
  const records = await Promise.allSettled(ids.map(async (id, index) => {
    if (runId !== null && recordedNow.has(id)) return readSliceFinding(await readRecord('findings', id), id, runId, index);
    const prior = recovered.get(id)!;
    return readSliceFinding(prior.native, id, prior.runId, index);
  }));
  return records.flatMap((record, index) => {
    if (record.status === 'fulfilled') return [record.value];
    errors.push({ code: 'clawpatch_finding_unreadable', message: `Saved finding ${ids[index]} could not be read.` });
    return [];
  });
}

async function readUnfinishedReviewFindings(
  listRecordIds: (folder: string) => Promise<string[]>,
  readRecord: (folder: string, id: string) => Promise<unknown>,
  errors: ClawpatchReviewResult['errors'][number][],
  runs: Map<string, ReturnType<typeof readSliceRun>>,
  skipped: ReadonlySet<string>,
  countOnly: boolean,
): Promise<Map<string, UnfinishedFinding>> {
  const readForRecovery = async <T>(folder: string, id: string, read: (native: unknown) => T): Promise<T | undefined> => {
    try { return read(await readRecord(folder, id)); }
    catch {
      errors.push({ code: 'clawpatch_recovery_record_unreadable', message: `Saved clawpatch record ${folder}/${id} could not be read for recovery.` });
      return undefined;
    }
  };
  const runIds = await listRecordIds('runs');
  const unfinished = new Map<string, ReturnType<typeof readSliceRun>>();
  await Promise.all(runIds.map(async id => {
    const run = await readForRecovery('runs', id, native => readSliceRun(native, id));
    if (run?.command === 'review') {
      runs.set(id, run);
      if (run.status === 'running') unfinished.set(id, run);
    }
  }));
  if (countOnly) return new Map();
  const featureIds = [...new Set([...unfinished.values()].flatMap(run => run.claimedFeatureIds))].sort();
  // Native writes the finding before the slice checkpoint and indexes it in the
  // run only at settlement. The checkpoint's ids are cumulative, so limit the
  // replay to open records written between that run's start and the checkpoint.
  const recovered = await Promise.all(featureIds.map(async featureId => {
    if (skipped.has(featureId)) return [];
    const checkpoint = await readForRecovery('features', featureId, native => readSliceReviewCheckpoint(native, featureId));
    if (!checkpoint) return [];
    const run = unfinished.get(checkpoint.runId);
    if (!run?.claimedFeatureIds.includes(featureId)) return [];
    return (await Promise.all(checkpoint.findingIds.map(id => readForRecovery('findings', id, native => {
      if (!wasOpenFindingSavedInReview(native, featureId, run.startedAt, checkpoint.finishedAt)) return undefined;
      return [id, { runId: checkpoint.runId, native }] as const;
    })))).flatMap(entry => entry ? [entry] : []);
  }));
  return new Map(recovered.flat());
}

function safeRecordId(id: string): string {
  if (!/^[A-Za-z0-9_-]+$/u.test(id)) throw new Error('Invalid native slice record identity');
  return id;
}
