import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type { ManagedExecutableRef } from '@happier-dev/plugin-sdk/managed-services';
import { createSecureTempDirectorySync, type FileSystemService } from '@happier-dev/plugin-sdk/fs';
import { normalizeRoborevReview, RoborevReviewError, type RoborevReviewResult } from './document.js';

const ROBOREV_UTF8_ENCODER = new TextEncoder();
const ROBOREV_UTF8_DECODER = new TextDecoder();

const NO_USABLE_PANEL_OUTPUT = 'all review agents failed or produced no usable output';

/** v0.79.0 ends stderr with `Error: <reason>`, or writes `{"error":{"message"}}` for a `--json` command. */
function readFailureReason(result: PluginProcessResult, jobId: number | null): string | undefined {
  const stderr = ROBOREV_UTF8_DECODER.decode(result.stderr).trim();
  let message: unknown;
  try { message = JSON.parse(stderr)?.error?.message; }
  catch { message = /^Error: (.+)$/mu.exec(stderr)?.[1] ?? stderr.split('\n').at(-1); }
  if (typeof message !== 'string' || !message.trim()) return undefined;
  // A failed job has no review document, so `job show` names the job's own failure here.
  const prefix = `job ${jobId} has no review: it failed: `;
  return (message.startsWith(prefix) ? message.slice(prefix.length) : message).trim();
}

export type RoborevReviewRunInput = Readonly<{
  /** Host-issued unique create-run identity; this adapter does not resume runs. */
  runId: string;
  cwd: string;
  executable: ManagedExecutableRef;
  /** Native arguments supplied by the shared admitted scope/options adapter. */
  reviewArgs: readonly string[];
  env: Readonly<Record<string, string>>;
  unsetEnvKeys?: readonly string[];
  signal: AbortSignal;
  instructions?: string;
  /** Native non-secret settings translated from the host's selected runner. */
  configuration?: string;
  /** Native settings that hold a secret: RoboRev then keeps this Run's data in a private folder that is removed at the end. */
  secretConfiguration?: string;
  onProgress?: () => void;
  /** Report cleanup separately so it cannot replace the review result. */
  onCleanupFailure?: (phase: 'cancel' | 'stop' | 'remove') => void;
}>;

type RoborevServices = Readonly<{ exec: Pick<ExecService, 'run'>; fs: Pick<FileSystemService, 'getPluginDataDirectory' | 'writeFile'> }>;

export async function runRoborevReview(services: RoborevServices, input: RoborevReviewRunInput): Promise<RoborevReviewResult> {
  input.signal.throwIfAborted();
  const configuration = (input.instructions ? `review_guidelines = ${JSON.stringify(input.instructions)}\n` : '') + (input.configuration ?? '');
  if (input.secretConfiguration !== undefined) {
    const folder = createSecureTempDirectorySync({ prefix: 'review-roborev' });
    try {
      await writeFile(join(folder.path, 'config.toml'), input.secretConfiguration + configuration, { mode: 0o600 });
      return await runInDataDirectory(services, input, folder.path);
    } finally {
      try { folder.cleanup(); }
      catch { input.onCleanupFailure?.('remove'); }
    }
  }
  const dataDirectory = await services.fs.getPluginDataDirectory({ relativePath: `runs/${input.runId}`, signal: input.signal });
  input.signal.throwIfAborted();
  if (configuration) await services.fs.writeFile({ root: 'pluginData', relativePath: `runs/${input.runId}/config.toml` },
    ROBOREV_UTF8_ENCODER.encode(configuration), { signal: input.signal });
  return await runInDataDirectory(services, input, dataDirectory);
}

async function runInDataDirectory(services: RoborevServices, input: RoborevReviewRunInput, dataDirectory: string): Promise<RoborevReviewResult> {
  const launch = {
    executable: input.executable, cwd: input.cwd,
    env: { ...input.env, ROBOREV_DATA_DIR: dataDirectory, ROBOREV_TELEMETRY_ENABLED: '0', NO_COLOR: '1' },
    unsetEnvKeys: input.unsetEnvKeys,
  };
  let jobId: number | null = null;
  const command = async (
    phase: Exclude<RoborevReviewError['phase'], 'document'>,
    args: readonly string[],
    options?: Parameters<ExecService['run']>[1],
  ): Promise<PluginProcessResult> => {
    const result = await services.exec.run({ ...launch, args }, options);
    options?.signal?.throwIfAborted();
    const observed = result.termination.observed;
    // Native wait uses 1 for either a completed FAIL verdict or a job failure.
    // The selected stored document, never this exit code, supplies the result.
    if (observed.kind !== 'exit' || (observed.exitCode !== 0 && !(phase === 'wait' && observed.exitCode === 1))) {
      const reason = readFailureReason(result, jobId);
      const code = phase === 'show' && reason === NO_USABLE_PANEL_OUTPUT ? 'roborev_panel_no_usable_output' : 'roborev_native_process_failed';
      throw new RoborevReviewError(code, phase, observed.kind === 'exit' ? observed.exitCode : undefined, result.termination, reason);
    }
    return result;
  };
  let waitSettled = false;
  try {
    // Native start/enqueue/list acquire daemon/job custody. Complete these short
    // native operations before honoring Stop, so cleanup always knows what it
    // owns. The native CLI owns their startup/request deadlines.
    await command('start', ['daemon', 'start'], { descendantDisposition: 'preserve-on-success' });
    input.signal.throwIfAborted();
    // Quiet skips Git hook installation and omits the enqueue receipt.
    // Review events still run repository hooks, with global hooks supplied by
    // this Run's data directory. Native listing hides panel members under the
    // top-level synthesis job in the isolated database.
    await command('review', ['review', ...input.reviewArgs, '--quiet']);
    const listed = await command('list', ['job', 'list', '--json']);
    let jobs: unknown;
    try { jobs = JSON.parse(ROBOREV_UTF8_DECODER.decode(listed.stdout)); }
    catch { throw new RoborevReviewError('roborev_job_missing', 'list'); }
    if (!Array.isArray(jobs) || jobs.length !== 1) throw new RoborevReviewError('roborev_job_missing', 'list');
    const selected: unknown = jobs[0];
    if (!selected || typeof selected !== 'object' || !('id' in selected)
      || typeof selected.id !== 'number' || !Number.isSafeInteger(selected.id) || selected.id < 1) {
      throw new RoborevReviewError('roborev_job_missing', 'list');
    }
    jobId = selected.id;
    input.onProgress?.();
    input.signal.throwIfAborted();
    await command('wait', ['job', 'wait', '--job', String(jobId)], { signal: input.signal });
    waitSettled = true;
    input.onProgress?.();
    const shown = await command('show', ['job', 'show', '--job', String(jobId), '--json'], { signal: input.signal });
    let record: unknown;
    try {
      record = JSON.parse(ROBOREV_UTF8_DECODER.decode(shown.stdout));
    } catch {
      throw new RoborevReviewError('roborev_document_invalid', 'document');
    }
    return normalizeRoborevReview(record, jobId);
  } finally {
    // Native synthesis cancellation cascades to its panel members. Stop alone
    // drains active work, so cancel first when the native wait was interrupted.
    if (jobId !== null && !waitSettled) {
      try { await command('cancel', ['job', 'cancel', String(jobId)]); }
      catch { input.onCleanupFailure?.('cancel'); }
    }
    try { await command('stop', ['daemon', 'stop']); }
    catch { input.onCleanupFailure?.('stop'); }
  }
}
