import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PluginError, projectPluginFailureText } from '@happier-dev/plugin-sdk';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type { FileSystemService } from '@happier-dev/plugin-sdk/fs';
import { createSecureTempDirectorySync } from '@happier-dev/plugin-sdk/fs';
import type { ReviewFinding } from '@happier-dev/plugin-sdk/reviews';
import { readSliceFinding, readSliceRun, readSliceSelection, type SliceFindingEvidence } from './state.js';

export type ClawpatchReviewResult = Readonly<{
  status: 'completed' | 'partial' | 'failed';
  nativeRunId: string | null;
  findings: readonly ReviewFinding[];
  findingEvidence: readonly SliceFindingEvidence[];
  errors: readonly Readonly<{ message: string; code: string | null }>[];
}>;

export type RunClawpatchReviewInput = Readonly<{
  exec: Pick<ExecService, 'run' | 'spawn'>;
  fs: Pick<FileSystemService, 'getPluginDataDirectory' | 'readFile' | 'stat' | 'list'>;
  cwd: string;
  /** Plugin-owned configuration/repository subdirectory beneath the SDK root. */
  stateRelativePath: string;
  featureIds?: readonly string[];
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

/** Native 0.8.4 ends the stderr of a failed command with `error: <reason>`. */
function readFailureReason(result: PluginProcessResult): string | undefined {
  return Buffer.from(result.stderr).toString('utf8').match(/^error: .+$/gmu)?.at(-1)?.slice('error: '.length).trim();
}

/** The failure a person reads: clawpatch's own reason, or where to look when it gave none. */
export function clawpatchFailure(reason: string | undefined) {
  return { code: 'clawpatch_review_failed', severity: 'error', message: reason
    ? `clawpatch could not finish: ${projectPluginFailureText(new Error(reason))}`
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
 * selects explicit slices and joins this invocation's run IDs to native records. */
export async function runClawpatchReview(input: RunClawpatchReviewInput): Promise<ClawpatchReviewResult> {
  checkCancellation(input.signal);
  const directory = await input.fs.getPluginDataDirectory({ relativePath: input.stateRelativePath, signal: input.signal });
  const statePath = (name: string) => ({ root: 'pluginData' as const, relativePath: `${input.stateRelativePath}/${name}` });
  const readState = async (name: string) => new TextDecoder().decode(await input.fs.readFile(statePath(name), { signal: input.signal }));
  const common = ['--no-input', '--root', input.cwd, '--state-dir', directory, '--json'];
  const providerArgs = [
    ...(input.provider ? ['--provider', input.provider] : []),
    ...(input.model ? ['--model', input.model] : []),
    ...(input.reasoningEffort ? ['--reasoning-effort', input.reasoningEffort] : []),
  ];
  const invoke = async (args: readonly string[]) => {
    checkCancellation(input.signal);
    input.onProgress?.();
    const request = { executable: { kind: 'managedDependency', id: 'review-executable' } as const,
      args: [...args, ...common], cwd: input.cwd, env: input.environment, unsetEnvKeys: input.unsetEnvKeys };
    const options = { signal: input.signal, outputDelivery: 'invocation' } as const;
    let result: PluginProcessResult;
    if (args[0] === 'review') {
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
  let initialized = true;
  try { await input.fs.stat(statePath('project.json'), { signal: input.signal }); }
  catch (error) {
    if (error instanceof PluginError && error.code === 'plugin_fs_not_found') initialized = false;
    else throw error;
  }
  if (!initialized) {
    requireSuccess(await invoke(['init']));
  }
  // Invocation-only CLI files are absolute secure temp paths, outside the rooted
  // FileSystemService contract; retained native state uses pluginData above.
  const selection = createSecureTempDirectorySync({ prefix: 'review-clawpatch-selection' });
  try {
    if (input.codexConfig) {
      // Init owns native defaults. Preserve those settings and override only the
      // admitted route in a trusted explicit file; never persist credentials.
      const config: Record<string, unknown> & { provider: Readonly<Record<string, unknown>> } = JSON.parse(
        await readState('config.json'));
      const configPath = join(selection.path, 'config.json');
      await writeFile(configPath, JSON.stringify({ ...config, provider: { ...config.provider, codexConfig: input.codexConfig } }));
      common.unshift('--config', configPath);
    }
    requireSuccess(await invoke(['map', ...providerArgs]));
    let featureIds = input.featureIds;
    if (featureIds === undefined) {
      const names: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await input.fs.list(statePath('features'), { cursor, signal: input.signal });
        names.push(...page.items.filter(item => item.kind === 'file' && item.name.endsWith('.json')).map(item => item.name));
        cursor = page.nextCursor;
      } while (cursor !== undefined);
      names.sort();
      featureIds = (await Promise.all(names.map(async name => readSliceSelection(JSON.parse(
        await readState(`features/${name}`)))))).filter(item => item.status !== 'skipped').map(item => item.featureId);
    }
    if (featureIds.length === 0) return { status: 'completed', nativeRunId: null, findings: [], findingEvidence: [], errors: [] };
    const selectionPath = join(selection.path, 'slices.txt');
    await writeFile(selectionPath, featureIds.join('\n') + '\n');
    const promptPath = join(selection.path, 'instructions.txt');
    if (input.instructions) await writeFile(promptPath, input.instructions);
    const result = await invoke(['review', '--feature-list', selectionPath,
      ...(input.instructions ? ['--prompt-file', promptPath] : []), ...providerArgs]);
    // A failed native review still writes its run and full findings. Its start
    // diagnostic identifies that run; never discover it by scanning old history.
    const response = succeeded(result) ? decode(result) : null;
    const runId = response && typeof response === 'object' && 'run' in response && typeof response.run === 'string'
      ? response.run
      : !result.stderrTruncated ? /(?:^|\n)clawpatch review start run=([A-Za-z0-9_-]+)(?:\s|$)/u.exec(Buffer.from(result.stderr).toString('utf8'))?.[1] : undefined;
    if (!runId) throw new PluginError(clawpatchFailure(readFailureReason(result)));
    const run = readSliceRun(JSON.parse(await readState(`runs/${safeRecordId(runId)}.json`)), runId);
    const mapped = await Promise.all(run.findingIds.map(async (id, index) => readSliceFinding(JSON.parse(
      await readState(`findings/${safeRecordId(id)}.json`)), id, runId, index)));
    return { status: !succeeded(result) || run.status !== 'completed' ? 'failed' : run.errors.length ? 'partial' : 'completed',
      nativeRunId: runId, findings: mapped.map(item => item.finding), findingEvidence: mapped.map(item => item.evidence), errors: run.errors };
  } finally {
    try { selection.cleanup(); }
    catch { input.onCleanupFailure?.(); }
  }
}

function safeRecordId(id: string): string {
  if (!/^[A-Za-z0-9_-]+$/u.test(id)) throw new Error('Invalid native slice record identity');
  return id;
}
