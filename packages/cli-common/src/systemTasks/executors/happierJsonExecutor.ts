import { readLocalServiceAction, resolveLocalHappierCommandTimeoutMs, createHappierJsonExecutorFromTextRunner, type HappierJsonExecutor, type HappierTextResult, type RunHappierOptions } from './happierJsonExecutorFromTextRunner.js';
export { resolveLocalHappierCommandTimeoutMs, createHappierJsonExecutorFromTextRunner, type HappierJsonExecutor, type HappierTextResult, type RunHappierOptions } from './happierJsonExecutorFromTextRunner.js';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

import type { PublicReleaseRingId } from '@happier-dev/release-runtime/releaseRings';
import { compareSemVer } from '@happier-dev/protocol/updates/semverComparison';

import {
  FirstPartyAcquisitionError,
  isReleaseCheckFailure,
  readAcquisitionFailureCause,
  redactAcquisitionDiagnostic,
  type FirstPartyAcquisitionOptions,
} from '../../firstPartyRuntime/acquisitionProgress.js';
import type { FirstPartyComponentId } from '../../firstPartyRuntime/componentCatalog.js';
import { readDesktopInstallationContext, recordDesktopInstallation } from '../../firstPartyRuntime/desktopInstallations.js';
import { recordDesktopResourceUse } from '../../firstPartyRuntime/desktopResourceOwnership.js';
import { resolveLocalHappierCliEnv, resolveTerminalHappierCli } from '../../firstPartyRuntime/ensureHappierCliPathExposure.js';
import { readHappierCliChoiceSync } from '../../firstPartyRuntime/happierCliChoice.js';
import { resolveFirstPartyInstallLayout } from '../../firstPartyRuntime/installLayout.js';
import { installVersionedPayload } from '../../firstPartyRuntime/installVersionedPayload.js';
import {
  prepareFirstPartyComponentPayloadFromGitHubRelease,
  resolveFirstPartyComponentRelease,
  type PreparedFirstPartyComponentPayload,
  type ResolvedFirstPartyComponentRelease,
} from '../../firstPartyRuntime/prepareFirstPartyComponentPayloadFromGitHubRelease.js';
import { resolveInstalledFirstPartyComponentPaths } from '../../firstPartyRuntime/resolveInstalledComponentPaths.js';
import {
  ManagedCliUpdateError,
  runManagedCliUpdate,
  type ManagedCliUpdateRestart,
  type ManagedCliUpdateResult,
} from '../../firstPartyRuntime/runManagedCliUpdate.js';
import { readInstalledVersionMarkersSync } from '../../firstPartyRuntime/versionMarkers.js';
import { resolveWindowsCommandInvocation } from '../../process/windows/resolveWindowsCommandInvocation.js';
import { SystemTaskExecutionError } from '../runSystemTask.js';
import { applyPublicReleaseRingScopeToEnv } from './releaseRingScopedEnv.js';
import { mergeAbortSignals } from '../../plugins/http/service.js';

export const DEFAULT_HAPPIER_CLI_ENV_VAR_NAMES = [
  'HAPPIER_BOOTSTRAP_CLI_PATH',
  'HAPPIER_BOOTSTRAP_HAPPIER_PATH',
] as const;

type CommandExecutionResult = Readonly<{
  status: number;
  stdout: string;
  stderr: string;
}>;

const MAX_HAPPIER_PROCESS_INPUT_BYTES = 64 * 1024;

async function runCommandCapture(params: Readonly<{
  command: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  cwd?: string;
  signal?: AbortSignal;
  timeoutMs?: number | null;
  input?: string;
  onStdoutChunk?: (text: string) => void;
}>): Promise<CommandExecutionResult> {
  if (params.input !== undefined && Buffer.byteLength(params.input, 'utf8') > MAX_HAPPIER_PROCESS_INPUT_BYTES) {
    throw new SystemTaskExecutionError('input_limit_exceeded', 'Happier CLI input exceeds the supported size.');
  }
  const invocation = resolveWindowsCommandInvocation({
    command: params.command,
    args: [...params.args],
    env: params.env,
  });

  return await new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const child = spawn(invocation.command, invocation.args, {
      env: params.env,
      cwd: params.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];

    const cleanupAbortListener = () => {
      if (!params.signal) return;
      params.signal.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      if (timeout) {
        clearTimeout(timeout);
      }
      cleanupAbortListener();
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      rejectPromise(new Error('Command aborted.'));
    };

    if (params.signal) {
      if (params.signal.aborted) {
        onAbort();
        return;
      }
      params.signal.addEventListener('abort', onAbort, { once: true });
    }

    if (params.timeoutMs !== null) {
      timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanupAbortListener();
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        rejectPromise(new Error(`Command timed out: ${params.command}`));
      }, Number.isFinite(params.timeoutMs) ? Math.max(1, Math.floor(params.timeoutMs as number)) : 60_000);
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk);
      params.onStdoutChunk?.(chunk.toString('utf8'));
    });
    child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.stdin?.on('error', () => {
      // The child close/error event is the command authority. An early exit can
      // close stdin while bounded input is still being written; do not turn
      // that expected EPIPE into an unhandled process error.
    });

    if (params.input !== undefined) {
      child.stdin?.end(params.input);
    } else {
      child.stdin?.end();
    }

    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      if (timeout) {
        clearTimeout(timeout);
      }
      cleanupAbortListener();
      rejectPromise(error);
    });

    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      if (timeout) {
        clearTimeout(timeout);
      }
      cleanupAbortListener();
      resolvePromise({
        status: typeof code === 'number' ? code : 1,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
      });
    });
  });
}

function resolveRepoRootForFirstPartyComponent(processEnv: NodeJS.ProcessEnv): string | null {
  const explicitRepoRoot = String(
    processEnv.HAPPIER_STACK_REPO_DIR ??
      processEnv.HAPPIER_STACK_CLI_ROOT_DIR ??
      '',
  ).trim();
  const startDir = explicitRepoRoot || process.cwd();
  if (!startDir) return null;

  let cursor = resolve(startDir);
  while (true) {
    const stackBin = join(cursor, 'apps', 'stack', 'bin', 'hstack.mjs');
    const cliBin = join(cursor, 'apps', 'cli', 'bin', 'happier.mjs');
    if (existsSync(stackBin) || existsSync(cliBin)) {
      return cursor;
    }

    const parent = dirname(cursor);
    if (!parent || parent === cursor) break;
    cursor = parent;
  }

  return null;
}

/** A repo checkout's own command (a developer override), or `null` outside a checkout. */
export function resolveRepoLocalFirstPartyCommandPath(params: Readonly<{
  componentId: FirstPartyComponentId;
  processEnv: NodeJS.ProcessEnv;
}>): string | null {
  const repoRoot = resolveRepoRootForFirstPartyComponent(params.processEnv);
  if (!repoRoot) {
    return null;
  }

  const candidates =
    params.componentId === 'hstack'
      ? [
          join(repoRoot, 'apps', 'stack', 'bin', 'hstack.mjs'),
          join(repoRoot, 'packages', 'stack', 'bin', 'hstack.mjs'),
        ]
      : params.componentId === 'happier-cli'
        ? [
            join(repoRoot, 'apps', 'cli', 'bin', 'happier.mjs'),
            join(repoRoot, 'packages', 'cli', 'bin', 'happier.mjs'),
          ]
        : [];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

/**
 * Where a local first-party command came from.
 *
 * `managed` means this machine's install path actually produced it: the verified release payload
 * (`prepareFirstPartyComponentPayloadFromGitHubRelease` -> `installVersionedPayload`) was promoted
 * under the install root, which records `current.version` next to the payload it installed at
 * `versions/<versionId>/`. Both the record and the binary it names must be present, because that
 * install is the only thing release verification ever happened for. Everything else is `override`
 * - an explicit env override, a repo-local checkout, or a binary that merely exists at
 * `<installRoot>/current` with no install behind it: usable, never trusted for automatic pairing
 * approval. Later same-user tampering with a recorded managed install is outside this boundary; a
 * directory nothing ever installed into is not - no verification was performed there at all.
 */
export type LocalFirstPartyCommandProvenance = 'managed' | 'override';

export type ResolvedLocalFirstPartyCommand = Readonly<{
  command: string;
} & ({ provenance: 'managed'; versionId: string } | { provenance: 'override' })>;

export function resolveExplicitOrInstalledLocalFirstPartyCommand(params: Readonly<{
  componentId: FirstPartyComponentId;
  processEnv: NodeJS.ProcessEnv;
  envVarNames?: readonly string[];
  releaseRing?: PublicReleaseRingId;
}>): ResolvedLocalFirstPartyCommand | null {
  for (const envVarName of params.envVarNames ?? []) {
    const explicit = String(params.processEnv[envVarName] ?? '').trim();
    if (explicit) {
      return { command: explicit, provenance: 'override' };
    }
  }

  const repoLocalPath = resolveRepoLocalFirstPartyCommandPath({
    componentId: params.componentId,
    processEnv: params.processEnv,
  });
  if (repoLocalPath) {
    return { command: repoLocalPath, provenance: 'override' };
  }

  // R12 — one CLI per computer. "Keep my own" names the CLI every task runs, even beside a managed
  // copy still on disk. A kept CLI that disappeared is still this computer's answer (R13 b): using a
  // leftover managed copy, or acquiring one, would switch CLIs behind the person's back, so the
  // question setup asks first decides what happens next.
  const usesSharedTerminalCli = params.componentId === 'happier-cli' && params.releaseRing !== 'alpha';
  const choice = usesSharedTerminalCli ? readHappierCliChoiceSync({ processEnv: params.processEnv }) : null;
  if (choice?.mode === 'own') {
    if (existsSync(choice.command)) {
      return { command: choice.command, provenance: 'override' };
    }
    throw new SystemTaskExecutionError(
      'cli_choice_required',
      `The Happier CLI this computer keeps, at ${choice.command}, is no longer there. Choose which command line Happier uses to continue.`,
    );
  }

  try {
    const installed = resolveInstalledLocalFirstPartyCommand(params);
    if (installed) return installed;
  } catch {
    // ignore and continue to managed install acquisition
  }

  // Until this computer answers R12's question, a `happier` the user installed that a new terminal
  // runs first is the CLI here: acquiring a managed one beside it — which any read would otherwise
  // do — is exactly the second CLI the question exists to prevent. "Let Happier manage it" is what
  // lets acquisition run.
  if (usesSharedTerminalCli && choice?.mode !== 'managed') {
    const terminal = resolveTerminalHappierCli({
      binDir: resolveFirstPartyInstallLayout({ componentId: 'happier-cli', processEnv: params.processEnv }).shimDir,
      processEnv: params.processEnv,
    });
    if (terminal && !terminal.managed) {
      return { command: terminal.command, provenance: 'override' };
    }
  }

  return null;
}

/**
 * The installed command under the install root, classified by whether an install actually recorded
 * it. `promoteVersionedPayload` writes the payload to `versions/<versionId>` and only then writes
 * the `current.version` marker, so a marker naming a version whose binary is present is the install
 * path's own record of what it put there. A binary sitting at `<installRoot>/current` without that
 * record was never acquired or verified here, so it resolves as `override`: still runnable, never
 * automatically approved for pairing.
 */
export function resolveInstalledLocalFirstPartyCommand(params: Readonly<{
  componentId: FirstPartyComponentId;
  processEnv: NodeJS.ProcessEnv;
  releaseRing?: PublicReleaseRingId;
}>): ResolvedLocalFirstPartyCommand | null {
  const paths = resolveInstalledFirstPartyComponentPaths({
    componentId: params.componentId,
    processEnv: params.processEnv,
    releaseRing: params.releaseRing,
  });
  const layout = resolveFirstPartyInstallLayout({
    componentId: params.componentId,
    processEnv: params.processEnv,
    releaseRing: params.releaseRing,
  });
  const { currentVersionId } = readInstalledVersionMarkersSync(layout);
  if (currentVersionId && paths.resolvedBinaryPath && existsSync(paths.resolvedBinaryPath)) {
    return { command: paths.binaryPath, provenance: 'managed', versionId: currentVersionId };
  }
  if (existsSync(paths.binaryPath)) {
    return { command: paths.binaryPath, provenance: 'override' };
  }
  return null;
}

type PreparedPayload = Pick<PreparedFirstPartyComponentPayload, 'versionId' | 'payloadRoot' | 'cleanup'>;

type EnsureLocalFirstPartyCommandDeps = Readonly<{
  preparePayload: (params: Parameters<typeof prepareFirstPartyComponentPayloadFromGitHubRelease>[0]) => Promise<PreparedPayload>;
  installPayload: typeof installVersionedPayload;
}>;

async function recordResolvedDesktopCommand(params: Readonly<{
  componentId: FirstPartyComponentId; processEnv: NodeJS.ProcessEnv; releaseRing?: PublicReleaseRingId;
}>, resolved: ResolvedLocalFirstPartyCommand): Promise<void> {
  if (params.componentId !== 'happier-cli') return;
  const desktop = await recordDesktopInstallation(params.processEnv, resolved.command, params.releaseRing);
  if (desktop && resolved.provenance === 'managed') {
    await recordDesktopResourceUse({ resourcePath: resolveFirstPartyInstallLayout(params).installRoot, bundleId: desktop.bundleId, created: false });
  }
}

type LocalFirstPartyCommandOptions = FirstPartyAcquisitionOptions & Readonly<{
  componentId: FirstPartyComponentId;
  processEnv: NodeJS.ProcessEnv;
  envVarNames?: readonly string[];
  releaseRing?: PublicReleaseRingId;
  minimumVersion?: string;
}>;

export async function ensureLocalFirstPartyComponentCommand(params: LocalFirstPartyCommandOptions, overrides: Partial<EnsureLocalFirstPartyCommandDeps> = {}): Promise<string> {
  params.signal?.throwIfAborted();
  const resolved = params.minimumVersion ? null : resolveExplicitOrInstalledLocalFirstPartyCommand(params);
  if (resolved) {
    await recordResolvedDesktopCommand(params, resolved);
    return resolved.command;
  }
  const { command } = await acquireLocalFirstPartyComponentCommand(params, overrides);
  if (params.componentId === 'happier-cli') await recordDesktopInstallation(params.processEnv, command, params.releaseRing);
  return command;
}

type LocalFirstPartyAcquisitionOptions = LocalFirstPartyCommandOptions & Readonly<{
  resolvedRelease?: ResolvedFirstPartyComponentRelease;
}>;

async function acquireLocalFirstPartyComponentCommand(
  params: LocalFirstPartyAcquisitionOptions,
  overrides: Partial<EnsureLocalFirstPartyCommandDeps> = {},
): Promise<ResolvedLocalFirstPartyCommand> {
  await acquireFirstPartyComponentRelease(params, overrides);
  return resolveAcquiredCommand(params);
}

/** The server an install or update runs: the channel's newest release, or the one here when none can be looked up. */
export async function ensureLocalRelayServerInstallCommand(params: Omit<LocalFirstPartyCommandOptions, 'componentId' | 'minimumVersion'> & Readonly<{
  mode: 'user' | 'system';
  installedVersion?: string | null;
}>): Promise<Readonly<{ command: string; versionId: string | null }>> {
  params.signal?.throwIfAborted();
  const component = { ...params, componentId: 'happier-server' as const };
  const channel = params.releaseRing ?? 'stable';
  // Identity-aware setup arrived in 0.3, including its prereleases.
  const firstIdentityAwareVersion = '0.3.0-0';
  const minimumVersion = params.installedVersion
    && (compareSemVer(params.installedVersion, firstIdentityAwareVersion) ?? 0) < 0 ? firstIdentityAwareVersion : undefined;
  const incumbent = minimumVersion ? null : resolveExplicitOrInstalledLocalFirstPartyCommand(component);
  let resolvedRelease: ResolvedFirstPartyComponentRelease | undefined;
  if (incumbent?.provenance === 'managed') {
    const newest = await resolveFirstPartyComponentRelease({ componentId: 'happier-server', channel, signal: params.signal })
      .catch(() => null);
    params.signal?.throwIfAborted();
    if (newest && (compareSemVer(newest.versionId, incumbent.versionId) ?? 0) > 0) resolvedRelease = newest;
  }
  try {
    const selected = incumbent && !resolvedRelease
      ? incumbent
      : await acquireLocalFirstPartyComponentCommand({
        ...component,
        minimumVersion: resolvedRelease?.versionId ?? minimumVersion,
        resolvedRelease,
      });
    return { command: selected.command, versionId: selected.provenance === 'managed' ? selected.versionId : null };
  } catch (error) {
    if (!(error instanceof SystemTaskExecutionError) || error.code !== 'cli_acquisition_resolvingRelease_failed') throw error;
    const { readUnfinishedPersonalHomeUpdatePayload } = await import('../../firstPartyRuntime/relayRuntimeInstall.js');
    const unfinished = await readUnfinishedPersonalHomeUpdatePayload({ channel, mode: params.mode });
    if (!unfinished) throw error;
    return {
      command: join(unfinished.payloadRoot, 'bin', process.platform === 'win32' ? 'happier-server.exe' : 'happier-server'),
      versionId: unfinished.versionId,
    };
  }
}

/**
 * Reads the version a staged or installed executable reports (`<command> --version`) within the
 * owner's process budget (`runCommandCapture` default). `null` when it did not run.
 */
export async function readCommandVersion(command: string, processEnv: NodeJS.ProcessEnv): Promise<string | null> {
  const result = await runCommandCapture({ command, args: ['--version'], env: processEnv }).catch(() => null);
  if (!result || result.status !== 0) return null;
  return result.stdout.trim().split(/\r?\n/u)[0]?.trim() || null;
}

/**
 * Updates the managed install of this channel through the one CLI update transaction
 * (`runManagedCliUpdate`, plan R13 f): target resolved once, staged smoke, capture/activate under
 * the install and activation locks without pruning, restart + proof through the caller's service
 * owner (`restartServiceDaemon`), commit or restore, and `last-update.json` for every end.
 * Refuses by name for a CLI the managed install path did not place: an env or repo override, or a
 * binary with no install record, is never replaced here.
 *
 * Failure codes: `cli_update_rolled_back` (the previous version runs again), `cli_update_failed`
 * (restore or its restart proof failed — the stranded case), `cli_update_smoke_failed`,
 * `cli_update_in_progress`, `cli_acquisition_<phase>_failed`, `cli_not_managed`.
 */
export async function updateManagedLocalFirstPartyComponent(params: FirstPartyAcquisitionOptions & Readonly<{
  componentId: 'happier-cli';
  processEnv: NodeJS.ProcessEnv;
  envVarNames?: readonly string[];
  releaseRing?: PublicReleaseRingId;
  /**
   * Observed once the CLI is known to be managed and before anything changes: the restart (through
   * the service owner, proving the version) of the background service's daemon, or `null` when that
   * daemon is not running. Absent: nothing is restarted.
   */
  planServiceDaemonRestart?: () => Promise<ManagedCliUpdateRestart | null>;
}>, overrides: Partial<Pick<EnsureLocalFirstPartyCommandDeps, 'preparePayload'>> & Readonly<{
  readVersion?: (command: string) => Promise<string | null>;
}> = {}): Promise<Readonly<{
  previousVersion: string;
  version: string;
  command: string;
  restarted: boolean;
}>> {
  params.signal?.throwIfAborted();
  const releaseRing = params.releaseRing ?? 'stable';
  const resolved = resolveExplicitOrInstalledLocalFirstPartyCommand(params);
  const layout = resolveFirstPartyInstallLayout({ componentId: params.componentId, processEnv: params.processEnv, releaseRing });
  const previousVersion = readInstalledVersionMarkersSync(layout).currentVersionId;
  if (!resolved || resolved.provenance !== 'managed' || !previousVersion) {
    throw new SystemTaskExecutionError(
      'cli_not_managed',
      resolved
        ? `The Happier CLI at ${resolved.command} was not installed by Happier, so it is not updated here.`
        : 'No Happier-installed CLI exists for this channel.',
    );
  }

  const restartServiceDaemon = params.planServiceDaemonRestart ? await params.planServiceDaemonRestart() : null;
  let phase: Parameters<NonNullable<FirstPartyAcquisitionOptions['onProgress']>>[0]['phase'] = 'resolvingRelease';
  const onProgress: NonNullable<FirstPartyAcquisitionOptions['onProgress']> = (progress) => {
    phase = progress.phase;
    if (!params.signal?.aborted) params.onProgress?.(progress);
  };
  let result: ManagedCliUpdateResult;
  try {
    result = await runManagedCliUpdate({
      channel: releaseRing,
      processEnv: params.processEnv,
      signal: params.signal,
      onProgress,
      readVersion: overrides.readVersion ?? (async (command) => await readCommandVersion(command, params.processEnv)),
      restartServiceDaemon,
      ...(overrides.preparePayload ? { preparePayload: overrides.preparePayload } : {}),
    });
  } catch (error) {
    params.signal?.throwIfAborted();
    if (error instanceof ManagedCliUpdateError) throw new SystemTaskExecutionError(error.code, error.message);
    const message = error instanceof Error && error.message.trim()
      ? error.message.trim()
      : `Failed to update ${params.componentId}.`;
    const failureCause = readAcquisitionFailureCause(error);
    // A missing signature is noticed while the release is looked up, yet the release was found: it failed its check.
    const failurePhase = isReleaseCheckFailure(failureCause) ? 'verifying'
      : error instanceof FirstPartyAcquisitionError ? error.phase : phase;
    onProgress({ phase: failurePhase, failure: { cause: failureCause } });
    throw new SystemTaskExecutionError(`cli_acquisition_${failurePhase}_failed`, redactAcquisitionDiagnostic(message));
  }
  if (result.outcome === 'rolledBack') throw new SystemTaskExecutionError('cli_update_rolled_back', result.message);
  if (result.outcome === 'failed') throw new SystemTaskExecutionError('cli_update_failed', result.message);
  return {
    previousVersion,
    version: result.targetVersion,
    command: resolveAcquiredCommand(params).command,
    restarted: result.restarted,
  };
}

/**
 * The one download-and-install path for a first-party component: prepares the channel's release
 * payload and promotes it through `installVersionedPayload`, reporting the acquisition phases.
 * Returns the release version. Updates go through `runManagedCliUpdate` instead.
 */
async function acquireFirstPartyComponentRelease(
  params: LocalFirstPartyAcquisitionOptions,
  overrides: Partial<EnsureLocalFirstPartyCommandDeps>,
): Promise<string> {
  const releaseRing = params.releaseRing ?? 'stable';
  const deps: EnsureLocalFirstPartyCommandDeps = {
    preparePayload: async (innerParams) => await prepareFirstPartyComponentPayloadFromGitHubRelease(innerParams),
    installPayload: installVersionedPayload,
    ...overrides,
  };

  let prepared: PreparedPayload | null = null;
  let phase: Parameters<NonNullable<FirstPartyAcquisitionOptions['onProgress']>>[0]['phase'] = 'resolvingRelease';
  const onProgress: NonNullable<FirstPartyAcquisitionOptions['onProgress']> = (progress) => {
    phase = progress.phase;
    if (!params.signal?.aborted) params.onProgress?.(progress);
  };
  try {
    prepared = await deps.preparePayload({
      componentId: params.componentId,
      channel: releaseRing,
      ...(params.minimumVersion ? { minimumVersion: params.minimumVersion } : {}),
      ...(params.resolvedRelease ? { resolvedRelease: params.resolvedRelease } : {}),
      signal: params.signal,
      onProgress,
    });

    const desktop = params.componentId === 'happier-cli' ? await recordDesktopInstallation(params.processEnv, undefined, releaseRing) : null;
    await deps.installPayload({
      ...(desktop ? { desktopBundleId: desktop.bundleId } : {}),
      componentId: params.componentId,
      processEnv: params.processEnv,
      releaseRing,
      versionId: prepared.versionId,
      payloadRoot: prepared.payloadRoot,
      signal: params.signal,
      onProgress,
    });
    return prepared.versionId;
  } catch (error) {
    params.signal?.throwIfAborted();
    if (error instanceof SystemTaskExecutionError) throw error;
    const message = error instanceof Error && error.message.trim()
      ? error.message.trim()
      : `Failed to acquire ${params.componentId}.`;
    const failurePhase = error instanceof FirstPartyAcquisitionError ? error.phase : phase;
    const failureCause = error instanceof FirstPartyAcquisitionError ? error.failureCause : readAcquisitionFailureCause(error);
    onProgress({ phase: failurePhase, failure: { cause: failureCause } });
    throw new SystemTaskExecutionError(`cli_acquisition_${failurePhase}_failed`, redactAcquisitionDiagnostic(message));
  } finally {
    if (prepared) {
      await prepared.cleanup().catch(() => undefined);
    }
  }
}

function resolveAcquiredCommand(params: LocalFirstPartyCommandOptions): ResolvedLocalFirstPartyCommand {
  params.signal?.throwIfAborted();
  const installed = params.minimumVersion
    ? resolveInstalledLocalFirstPartyCommand(params)
    : resolveExplicitOrInstalledLocalFirstPartyCommand({ ...params, releaseRing: params.releaseRing ?? 'stable' });
  if (installed) {
    return installed;
  }

  params.onProgress?.({ phase: 'finalizing', failure: { cause: 'managed_command_unavailable' } });
  throw new SystemTaskExecutionError(
    'cli_acquisition_finalizing_failed',
    `Installed ${params.componentId} but could not resolve it.`,
  );
}

export function createLocalHappierJsonExecutor(params: FirstPartyAcquisitionOptions & Readonly<{
  processEnv?: NodeJS.ProcessEnv;
  envVarNames?: readonly string[];
  releaseRing?: PublicReleaseRingId;
  /** Reports that acquisition completed and the command is about to run. */
  onCommandReady?: () => void;
}> = {}): HappierJsonExecutor {
  const defaultProcessEnv = params.processEnv ?? process.env;
  const envVarNames = params.envVarNames ?? DEFAULT_HAPPIER_CLI_ENV_VAR_NAMES;
  const releaseRing = params.releaseRing;

  let installPromise: Promise<void> | null = null;
  const ensureCommand = async (processEnv: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<string> => {
    signal?.throwIfAborted();
    const resolved = resolveExplicitOrInstalledLocalFirstPartyCommand({
      componentId: 'happier-cli',
      processEnv,
      envVarNames,
      releaseRing,
    });
    if (resolved) {
      await recordResolvedDesktopCommand({ componentId: 'happier-cli', processEnv, releaseRing }, resolved);
      return resolved.command;
    }

    if (!installPromise) {
      installPromise = ensureLocalFirstPartyComponentCommand({
        componentId: 'happier-cli',
        processEnv,
        envVarNames,
        releaseRing,
        signal,
        onProgress: params.onProgress,
      }).then(() => undefined).finally(() => { installPromise = null; });
    }
    await installPromise;
    signal?.throwIfAborted();

    const installed = resolveExplicitOrInstalledLocalFirstPartyCommand({
      componentId: 'happier-cli',
      processEnv,
      envVarNames,
      releaseRing,
    });
    if (installed) {
      return installed.command;
    }

    throw new SystemTaskExecutionError(
      'cli_acquisition_finalizing_failed',
      'Installed happier-cli but could not resolve it.',
    );
  };

  return createHappierJsonExecutorFromTextRunner(async (args, opts) => {
    const merged = mergeAbortSignals([opts?.signal, params.signal]);
    try {
      const processEnv = opts?.env ?? defaultProcessEnv;
      const signal = merged.signal;
      const command = await ensureCommand(processEnv, signal);
      signal?.throwIfAborted();
      params.onCommandReady?.();
      const scopedEnv = { ...applyPublicReleaseRingScopeToEnv(resolveLocalHappierCliEnv(processEnv), releaseRing ?? null) };
      // Attribution is an install request, never an inherited daemon/session identity. The CLI's
      // service owner validates the bundle identifier and preserves installed attribution.
      delete scopedEnv.HAPPIER_DAEMON_SERVICE_BUNDLE_ID;
      if (readLocalServiceAction(args) === 'install' && processEnv.HAPPIER_DESKTOP_BUNDLE_ID) {
        scopedEnv.HAPPIER_DAEMON_SERVICE_BUNDLE_ID = processEnv.HAPPIER_DESKTOP_BUNDLE_ID;
      }
      const desktop = readDesktopInstallationContext(processEnv);
      const serviceAction = readLocalServiceAction(args);
      const daemonIndex = args.indexOf('daemon');
      const recordsUse = serviceAction === 'install' || serviceAction === 'status'
        || (daemonIndex >= 0 && args[daemonIndex + 1] === 'status');
      const commandArgs = desktop && recordsUse && !args.includes('--desktop-bundle-id')
        ? [...args, '--desktop-bundle-id', desktop.bundleId] : args;
      const result = await runCommandCapture({
        command,
        args: commandArgs,
        env: scopedEnv,
        cwd: opts?.cwd,
        signal,
        timeoutMs: opts?.timeoutMs === undefined ? resolveLocalHappierCommandTimeoutMs(args) : opts.timeoutMs,
        input: opts?.input,
        onStdoutChunk: opts?.onStdoutChunk,
      }).catch((error: unknown) => {
        signal?.throwIfAborted();
        const message = error instanceof Error && error.message.trim()
          ? error.message.trim()
          : 'Failed to spawn Happier CLI.';
        throw new SystemTaskExecutionError('cli_spawn_failed', message);
      });

      return result;
    } finally {
      merged.dispose();
    }
  });
}
