import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type { ManagedExecutableRef } from '@happier-dev/plugin-sdk/managed-services';
import type { FileSystemService } from '@happier-dev/plugin-sdk/fs';
import { normalizeRoborevReview, RoborevReviewError, type RoborevReviewResult } from './document.js';

const ROBOREV_UTF8_ENCODER = new TextEncoder();
const ROBOREV_UTF8_DECODER = new TextDecoder();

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
  onProgress?: () => void;
  /** Report cleanup separately so it cannot replace the review result. */
  onCleanupFailure?: (phase: 'cancel' | 'stop') => void;
}>;

export async function runRoborevReview(
  services: Readonly<{ exec: Pick<ExecService, 'run'>; fs: Pick<FileSystemService, 'getPluginDataDirectory' | 'writeFile'> }>,
  input: RoborevReviewRunInput,
): Promise<RoborevReviewResult> {
  input.signal.throwIfAborted();
  const dataDirectory = await services.fs.getPluginDataDirectory({ relativePath: `runs/${input.runId}`, signal: input.signal });
  input.signal.throwIfAborted();
  const configuration = (input.instructions ? `review_guidelines = ${JSON.stringify(input.instructions)}\n` : '') + (input.configuration ?? '');
  if (configuration) await services.fs.writeFile({ root: 'pluginData', relativePath: `runs/${input.runId}/config.toml` },
    ROBOREV_UTF8_ENCODER.encode(configuration), { signal: input.signal });
  const launch = {
    executable: input.executable, cwd: input.cwd,
    env: { ...input.env, ROBOREV_DATA_DIR: dataDirectory, ROBOREV_TELEMETRY_ENABLED: '0', NO_COLOR: '1' },
    unsetEnvKeys: input.unsetEnvKeys,
  };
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
      throw new RoborevReviewError('roborev_native_process_failed', phase, observed.kind === 'exit' ? observed.exitCode : undefined, result.termination);
    }
    return result;
  };
  let jobId: number | null = null;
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
