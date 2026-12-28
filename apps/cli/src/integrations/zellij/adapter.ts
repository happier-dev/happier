import { basename } from 'node:path';

import { resolveTerminalPromptWriteTimeoutMs } from '@happier-dev/agents/runtime/terminal/promptWriteTimeout';
import type { TerminalHostHandle, TerminalHostLivenessV1, TerminalInjectionDuplicateRisk, TerminalInjectionFailurePhase, TerminalInputInjectionResult, TerminalInputState, TerminalPromptInput } from '@happier-dev/agents';
import type { TerminalHostAdapter } from '@/integrations/terminal/host/_types';
import type { TerminalPromptSubmitVerificationPolicy } from '../terminalHost/promptSubmitVerification';
import { submitTerminalPromptImages } from '../terminalHost/promptImageStaging';

import {
  defaultZellijActions,
  DEFAULT_ZELLIJ_ACTION_TIMEOUT_MS,
  DEFAULT_ZELLIJ_WRITE_BYTES_CHUNK_SIZE,
  isZellijActionTimeoutError,
  resolveZellijActionPasteSafeBytes,
  type ZellijActions,
  type ZellijPane,
} from './actions';
import {
  createTerminalHostDeadline,
  remainingTerminalHostDeadlineMs,
} from '../terminalHost/deadline';
import { normalizeCapturedScreen } from '../terminalHost/controlCapture';
import { captureTerminalInputState } from '../terminalHost/inputStability';
import { sanitizeTerminalHostDiagnosticText } from '../terminalHost/sanitizeTerminalHostDiagnosticText';
import { TerminalHostCreationError, TerminalHostStartupError, type TerminalHostCreationFailure } from '../terminal/host/errors';
import { logger } from '@/ui/logger';
import { createZellijTerminalControlPort } from './control';
import { writeZellijSinglePaneLayout } from './singlePaneLayout';
import {
  inspectZellijSessionSocketPresence,
  type InspectZellijSessionSocketPresence,
} from './socketPresence';
import {
  resolveTerminalPromptSubmissionFailure,
  runTerminalPromptSubmission,
} from '../terminalHost/promptSubmitVerification';

const DEFAULT_STARTUP_ACTION_TIMEOUT_MS = 60_000;
const PANE_POLL_INTERVAL_MS = 250;
const MAX_LIVENESS_SCREEN_DUMP_CHARS = 2_000;
const launchedPanePid = Symbol('zellijLaunchedPanePid');
type ZellijHostHandle = TerminalHostHandle & Readonly<{ [launchedPanePid]?: number }>;

function wait(delayMs: number): Promise<void> {
  return delayMs <= 0 ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, delayMs));
}

function baseEnv(socketDir: string, sessionName: string): Readonly<Record<string, string>> {
  return { ZELLIJ_SOCKET_DIR: socketDir, ZELLIJ_SESSION_NAME: sessionName };
}

function normalizePaneId(paneId: string): string {
  return paneId.startsWith('terminal_') ? paneId : `terminal_${paneId}`;
}

function paneIdFromPane(pane: ZellijPane): string | null {
  const value = pane.pane_id ?? pane.id;
  return value === undefined || value === null ? null : normalizePaneId(String(value));
}

/** Zellij numbers plugin panes separately, so plugin 0 and terminal 0 stand in the same list. */
function paneMatches(pane: ZellijPane, paneId: string): boolean {
  return pane.is_plugin !== true && paneIdFromPane(pane) === normalizePaneId(paneId);
}

function isLiveTerminalPane(pane: ZellijPane): boolean {
  if (pane.is_plugin === true) return false;
  if (pane.exited === true) return false;
  if (pane.is_held === true) return false;
  return true;
}

function isLiveCommandPane(pane: ZellijPane): boolean {
  return isLiveTerminalPane(pane)
    && typeof pane.terminal_command === 'string'
    && pane.terminal_command.trim().length > 0;
}

type ResolvedZellijPaneTarget = Readonly<{
  pane: ZellijPane;
  paneId: string;
}>;

function isUniqueCommandProofFragment(value: string): boolean {
  return !value.startsWith('-') && (value.includes('/') || value.includes('\\'));
}

function buildExpectedCommandFragments(command: readonly string[]): readonly string[] {
  const primaryExecutable = typeof command[0] === 'string' ? command[0].trim() : '';
  const launcher = typeof command[1] === 'string' ? basename(command[1].trim()) : '';
  const uniqueProof = typeof command[2] === 'string' && isUniqueCommandProofFragment(command[2].trim())
    ? command[2].trim()
    : '';
  const fragments = [primaryExecutable, launcher, uniqueProof].filter((value) => value.length > 0);
  return [...new Set(fragments)];
}

function readExpectedCommandFragments(handle: TerminalHostHandle): readonly string[] {
  const value = handle.expectedCommandFragments;
  if (!Array.isArray(value)) return [];
  return value.filter((fragment) => typeof fragment === 'string' && fragment.trim().length > 0);
}

function commandIncludesExpectedFragment(command: string, fragment: string): boolean {
  return command.includes(fragment);
}

function commandHasExpectedProofFragment(command: string, expectedCommandFragments: readonly string[]): boolean {
  const proofFragments = expectedCommandFragments.length > 2
    ? expectedCommandFragments.slice(2)
    : expectedCommandFragments.length > 1
      ? expectedCommandFragments.slice(1)
      : expectedCommandFragments;
  return proofFragments.some((fragment) => commandIncludesExpectedFragment(command, fragment));
}

function commandIsExecutableOnlyMatch(command: string, expectedCommandFragments: readonly string[]): boolean {
  const tokens = command.trim().split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length !== 1) return false;
  return expectedCommandFragments.some((fragment) => commandIncludesExpectedFragment(tokens[0], fragment));
}

function paneCommandIsCompatibleWithExpectedFragments(
  pane: ZellijPane,
  expectedCommandFragments: readonly string[],
): boolean {
  if (expectedCommandFragments.length === 0) return true;
  const command = pane.terminal_command;
  if (typeof command !== 'string' || command.trim().length === 0) return false;
  const normalizedCommand = command.trim();
  return commandHasExpectedProofFragment(normalizedCommand, expectedCommandFragments)
    || commandIsExecutableOnlyMatch(normalizedCommand, expectedCommandFragments);
}

function commandPaneMatchesExpectedFragments(
  pane: ZellijPane,
  expectedCommandFragments: readonly string[],
): boolean {
  const command = pane.terminal_command;
  return isLiveCommandPane(pane)
    && expectedCommandFragments.length > 0
    && typeof command === 'string'
    && commandHasExpectedProofFragment(command.trim(), expectedCommandFragments);
}

function resolveRuntimePaneTarget(params: Readonly<{
  panes: readonly ZellijPane[];
  paneId: string;
  expectedCommandFragments: readonly string[];
}>): ResolvedZellijPaneTarget | null {
  const exactPane = params.panes.find((pane) => paneMatches(pane, params.paneId));
  if (exactPane) {
    if (!paneCommandIsCompatibleWithExpectedFragments(exactPane, params.expectedCommandFragments)) return null;
    const exactPaneId = paneIdFromPane(exactPane);
    return exactPaneId === null ? null : { pane: exactPane, paneId: exactPaneId };
  }

  const liveCommandPanes = params.panes.filter((pane) => commandPaneMatchesExpectedFragments(
    pane,
    params.expectedCommandFragments,
  ));
  if (liveCommandPanes.length !== 1) return null;
  const replacementPaneId = paneIdFromPane(liveCommandPanes[0]);
  return replacementPaneId === null ? null : { pane: liveCommandPanes[0], paneId: replacementPaneId };
}

function paneDeadInjectionFailureIsRecoverable(params: Readonly<{
  panes: readonly ZellijPane[];
  target: ResolvedZellijPaneTarget | null;
}>): boolean {
  if (params.target !== null) return false;
  return !params.panes.some(isLiveCommandPane);
}

function truncateScreenDump(value: string): Readonly<{ text: string; truncated: boolean }> {
  if (value.length <= MAX_LIVENESS_SCREEN_DUMP_CHARS) return { text: value, truncated: false };
  return { text: value.slice(0, MAX_LIVENESS_SCREEN_DUMP_CHARS), truncated: true };
}

function summarizeDiagnosticError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return sanitizeTerminalHostDiagnosticText(message).replace(/\s+/g, ' ').trim().slice(0, 240) || 'unknown_error';
}

function resolvePaneFromRunOutput(stdout: string): string | null {
  const value = stdout.trim();
  return /^(?:terminal_)?\d+$/.test(value) ? normalizePaneId(value) : null;
}

function handleFields(handle: TerminalHostHandle): Pick<Extract<TerminalInputInjectionResult, { status: 'injected' }>, 'hostKind' | 'hostSessionName' | 'paneId'> {
  return {
    hostKind: 'zellij',
    hostSessionName: handle.sessionName,
    ...(handle.paneId ? { paneId: handle.paneId } : {}),
  };
}

function scheduledDeferral(
  handle: TerminalHostHandle,
  input: TerminalPromptInput,
  observedAt: number,
): Extract<TerminalInputInjectionResult, { status: 'deferred' }> | null {
  const reason = input.scheduling.deferReason;
  if (!reason) return null;
  return {
    status: 'deferred',
    reason,
    recoverable: true,
    observedAt,
    ...(input.scheduling.retryAfterMs !== undefined ? { retryAfterMs: input.scheduling.retryAfterMs } : {}),
    ...handleFields(handle),
  };
}

function livenessUncertainDeferral(
  handle: TerminalHostHandle,
  input: TerminalPromptInput,
  observedAt: number,
): Extract<TerminalInputInjectionResult, { status: 'deferred' }> {
  return {
    status: 'deferred',
    reason: 'liveness_uncertain',
    recoverable: true,
    observedAt,
    ...(input.scheduling.retryAfterMs !== undefined ? { retryAfterMs: input.scheduling.retryAfterMs } : {}),
    ...handleFields(handle),
  };
}

function failedInjectionResult(params: Readonly<{
  handle?: TerminalHostHandle;
  reason: Extract<TerminalInputInjectionResult, { status: 'failed' }>['reason'];
  phase: TerminalInjectionFailurePhase;
  duplicateRisk: TerminalInjectionDuplicateRisk;
  recoverable: boolean;
  observedAt: number;
  diagnostic?: string;
}>): Extract<TerminalInputInjectionResult, { status: 'failed' }> {
  return {
    status: 'failed',
    reason: params.reason,
    phase: params.phase,
    duplicateRisk: params.duplicateRisk,
    recoverable: params.recoverable,
    observedAt: params.observedAt,
    ...(params.handle ? handleFields(params.handle) : {}),
    ...(params.diagnostic ? { diagnostic: params.diagnostic } : {}),
  };
}

function resolveLivePaneId(params: Readonly<{
  paneIdFromRun: string | null;
  panes: readonly ZellijPane[];
  expectedCommandFragments: readonly string[];
}>): string | null {
  const paneIdFromRun = params.paneIdFromRun;
  if (paneIdFromRun) {
    const matchingPane = params.panes.find((pane) => paneMatches(pane, paneIdFromRun));
    if (matchingPane && isLiveTerminalPane(matchingPane)) return normalizePaneId(paneIdFromRun);
  }
  // Zellij opens a shell pane of its own beside the launched command, so the command names the pane.
  const launchedPanes = params.panes.filter(pane => isLiveTerminalPane(pane)
    && paneCommandIsCompatibleWithExpectedFragments(pane, params.expectedCommandFragments));
  return launchedPanes.length === 1 ? paneIdFromPane(launchedPanes[0]) : null;
}

export function createZellijTerminalHostAdapter(params: Readonly<{
  zellijBinary: string;
  socketDir: string;
  actions?: ZellijActions;
  now?: () => number;
  actionTimeoutMs?: number;
  startupActionTimeoutMs?: number;
  writeChunkSize?: number;
  pasteMaxBytes?: number;
  wait?: (delayMs: number) => Promise<void>;
  promptSubmitVerification?: TerminalPromptSubmitVerificationPolicy;
  inspectSocketPresence?: InspectZellijSessionSocketPresence;
}>): TerminalHostAdapter {
  const actions = params.actions ?? defaultZellijActions;
  const now = params.now ?? Date.now;
  const actionTimeoutMs = params.actionTimeoutMs ?? DEFAULT_ZELLIJ_ACTION_TIMEOUT_MS;
  const startupActionTimeoutMs = params.startupActionTimeoutMs
    ?? params.actionTimeoutMs
    ?? DEFAULT_STARTUP_ACTION_TIMEOUT_MS;
  const writeChunkSize = params.writeChunkSize ?? DEFAULT_ZELLIJ_WRITE_BYTES_CHUNK_SIZE;
  const pasteMaxBytes = Math.max(0, Math.trunc(params.pasteMaxBytes ?? resolveZellijActionPasteSafeBytes()));
  const waitFn = params.wait ?? wait;
  const inspectSocketPresence = params.inspectSocketPresence ?? inspectZellijSessionSocketPresence;

  type SessionEndpoint = Pick<TerminalHostHandle, 'sessionName' | 'socketDir'>;
  const socketDirFor = (endpoint: SessionEndpoint) => endpoint.socketDir ?? params.socketDir;
  const sessionEnv = (endpoint: SessionEndpoint) => baseEnv(socketDirFor(endpoint), endpoint.sessionName);

  // Positive death evidence before any client action: a zellij server is the sole owner of the
  // session's IPC socket, so an absent socket means no server holds the session and a `list-panes`
  // client would block forever waiting for a socket that will never appear. Consulting the socket
  // first converts that indefinite hang into a conclusive, fast `paneDead` verdict, while a present
  // (or undeterminable) socket falls through to the normal probe so a wedged-but-alive host still
  // times out into an inconclusive observation rather than being falsely declared dead.
  async function readSocketPresence(endpoint: SessionEndpoint) {
    try {
      return await inspectSocketPresence({ socketDir: socketDirFor(endpoint), sessionName: endpoint.sessionName });
    } catch {
      return 'unknown';
    }
  }

  async function socketProvesSessionGone(endpoint: SessionEndpoint): Promise<boolean> {
    return await readSocketPresence(endpoint) === 'absent';
  }

  async function listSessionPanes(endpoint: SessionEndpoint, timeoutMs = actionTimeoutMs): Promise<ZellijPane[]> {
    return actions.listPanes({
      zellijBinary: params.zellijBinary,
      env: sessionEnv(endpoint),
      timeoutMs,
    });
  }

  async function killManagedSession(endpoint: SessionEndpoint): Promise<void> {
    const result = await actions.killSession({
        zellijBinary: params.zellijBinary,
        env: sessionEnv(endpoint),
        sessionName: endpoint.sessionName,
        timeoutMs: actionTimeoutMs,
      });
    if (result.exitCode !== 0) throw new Error('Zellij managed session cleanup could not be confirmed');
  }

  function normalizeStartupError(error: unknown, sessionName: string, creationFailure: TerminalHostCreationFailure, cleanupError?: unknown): unknown {
    const errors = cleanupError === undefined ? [error] : [error, cleanupError];
    if (error instanceof TerminalHostStartupError) {
      return new TerminalHostStartupError({
        hostKind: error.hostKind, reason: error.reason, message: error.message, diagnostics: error.diagnostics,
        creationFailure, cause: cleanupError === undefined ? error : new AggregateError(errors, error.message, { cause: error }),
      });
    }
    if (!isZellijActionTimeoutError(error)) return new TerminalHostCreationError(errors, error instanceof Error ? error.message : 'Zellij startup failed', creationFailure);
    return new TerminalHostStartupError({
      hostKind: 'zellij',
      reason: 'startup_action_timeout',
      message: `zellij startup action timed out: ${error.message}`,
      diagnostics: {
        action: error.action,
        sessionName,
        timeoutMs: startupActionTimeoutMs,
      },
      creationFailure,
      cause: cleanupError === undefined ? error : new AggregateError(errors, error.message, { cause: error }),
    });
  }

  /** A new Zellij server accepts the command before it lists any pane, a second or more on a busy computer. */
  async function discoverLaunchedPane(
    sessionName: string,
    paneIdFromRun: string | null,
    expectedCommandFragments: readonly string[],
    deadline: number | undefined,
    failedLaunchSpecPath?: string,
  ) {
    let timeoutMs = remainingTerminalHostDeadlineMs(deadline) ?? startupActionTimeoutMs;
    for (;;) {
      const panes = await listSessionPanes({ sessionName }, timeoutMs);
      // Some successful run clients return no pane ID. For a failed receipt, the
      // private launch spec identifies the new pane even when Zellij held it open.
      const failedPanes = failedLaunchSpecPath ? panes.filter(pane =>
        pane.is_plugin !== true && pane.terminal_command?.includes(failedLaunchSpecPath),
      ) : [];
      const paneId = failedLaunchSpecPath
        ? (failedPanes.length === 1 ? paneIdFromPane(failedPanes[0]) : null)
        : resolveLivePaneId({ paneIdFromRun, panes, expectedCommandFragments });
      const ended = !failedLaunchSpecPath && panes.some(pane => pane.is_plugin !== true && !isLiveTerminalPane(pane)
        && paneCommandIsCompatibleWithExpectedFragments(pane, expectedCommandFragments));
      const remainingMs = remainingTerminalHostDeadlineMs(deadline) ?? 0;
      if (paneId !== null || ended || remainingMs <= PANE_POLL_INTERVAL_MS) return { panes, paneId };
      await waitFn(PANE_POLL_INTERVAL_MS);
      timeoutMs = Math.max(1, remainingMs - PANE_POLL_INTERVAL_MS);
    }
  }

  function createPaneDiscoveryStartupError(sessionName: string): TerminalHostStartupError {
    return new TerminalHostStartupError({
      hostKind: 'zellij',
      reason: 'startup_action_timeout',
      message: 'zellij launch produced no terminal target pane',
      diagnostics: {
        action: 'pane_discovery',
        sessionName,
        timeoutMs: startupActionTimeoutMs,
      },
    });
  }

  async function cleanupAndThrowStartupError(sessionName: string, error: unknown, cleanup: (() => Promise<void>) | undefined): Promise<never> {
    if (!cleanup) {
      throw normalizeStartupError(error, sessionName, { creationDisposition: 'created_or_uncertain', cleanupIncomplete: true });
    }
    try {
      await cleanup();
    } catch (cleanupError) {
      logger.infoFile('[Zellij] Managed session cleanup incomplete (terminal_host_launch_cleanup_incomplete)');
      throw normalizeStartupError(error, sessionName, { creationDisposition: 'created_or_uncertain', cleanupIncomplete: true }, cleanupError);
    }
    throw normalizeStartupError(error, sessionName, { creationDisposition: 'created_and_absent', cleanupIncomplete: false });
  }

  async function inspectLiveness(handle: ZellijHostHandle): Promise<Readonly<{
    liveness: TerminalHostLivenessV1;
    targetPaneId?: string;
    paneDeadRecoverable?: boolean;
  }>> {
    const observedAt = now();
    const trackedPaneId = handle.paneId;
    if (!trackedPaneId) return { liveness: { paneAlive: false, paneDead: true, observedAt }, paneDeadRecoverable: true };
    if (await socketProvesSessionGone(handle)) {
      // The owning zellij server is gone: conclusive death reached via the authoritative socket
      // artifact, without spawning a `list-panes` client that would hang on the absent socket. Not
      // recoverable — there is no live pane to retarget.
      return { liveness: { paneAlive: false, paneDead: true, observedAt }, paneDeadRecoverable: false };
    }
    const panes = await listSessionPanes(handle);
    const target = resolveRuntimePaneTarget({
      panes,
      paneId: trackedPaneId,
      expectedCommandFragments: readExpectedCommandFragments(handle),
    });
    const exactPane = panes.find((candidate) => paneMatches(candidate, trackedPaneId));
    const pane = target?.pane ?? exactPane;
    const paneAlive = Boolean(pane && isLiveTerminalPane(pane));
    const panePid = paneAlive && target?.paneId === trackedPaneId ? handle[launchedPanePid] : undefined;
    const liveness: {
      paneAlive: boolean;
      paneDead: boolean;
      panePid?: number;
      paneCurrentCommand?: string;
      paneExitStatus?: number;
      paneScreenDumpCaptured?: boolean;
      paneScreenDumpTruncated?: boolean;
      paneScreenDumpError?: string;
      observedAt: number;
    } = {
      paneAlive,
      paneDead: !paneAlive,
      ...(panePid !== undefined ? { panePid } : {}),
      ...(pane?.terminal_command ? { paneCurrentCommand: sanitizeTerminalHostDiagnosticText(pane.terminal_command) } : {}),
      ...(typeof pane?.exit_status === 'number' ? { paneExitStatus: pane.exit_status } : {}),
      observedAt,
    };

    if (!paneAlive && pane) {
      const diagnosticPaneId = target?.paneId ?? paneIdFromPane(pane);
      if (diagnosticPaneId) {
        try {
          const rawDump = await actions.dumpScreen({
            zellijBinary: params.zellijBinary,
            env: sessionEnv(handle),
            paneId: diagnosticPaneId,
            timeoutMs: actionTimeoutMs,
          });
          const dump = truncateScreenDump(sanitizeTerminalHostDiagnosticText(rawDump));
          liveness.paneScreenDumpCaptured = true;
          liveness.paneScreenDumpTruncated = dump.truncated;
        } catch (error) {
          liveness.paneScreenDumpError = summarizeDiagnosticError(error);
        }
      }
    }

    return {
      liveness,
      ...(paneAlive && target ? { targetPaneId: target.paneId } : {}),
      ...(!paneAlive || !target ? { paneDeadRecoverable: paneDeadInjectionFailureIsRecoverable({ panes, target: target ?? null }) } : {}),
    };
  }

  async function evaluateLiveness(handle: ZellijHostHandle): Promise<TerminalHostLivenessV1> {
    return (await inspectLiveness(handle)).liveness;
  }

  async function captureInputState(handle: TerminalHostHandle): Promise<TerminalInputState> {
    if (!handle.paneId) return { stable: false, currentInput: '', observedAt: now() };
    const inspection = await inspectLiveness(handle);
    if (!inspection.liveness.paneAlive || !inspection.targetPaneId) {
      throw new Error('zellij terminal pane is not alive');
    }
    const paneId = inspection.targetPaneId;
    return await captureTerminalInputState({
      sample: async () => ({
        text: await actions.dumpScreen({
          zellijBinary: params.zellijBinary,
          env: sessionEnv(handle),
          paneId,
          timeoutMs: actionTimeoutMs,
        }),
      }),
      wait: waitFn,
      now,
    });
  }

  function createControlPort(handle: TerminalHostHandle) {
    return createZellijTerminalControlPort({
      actions,
      zellijBinary: params.zellijBinary,
      env: sessionEnv(handle),
      sessionName: handle.sessionName,
      ...(handle.paneId !== undefined ? { paneId: handle.paneId } : {}),
      chunkSize: writeChunkSize,
      timeoutMs: actionTimeoutMs,
      nowMs: now,
    });
  }

  async function disposePane(
    handle: SessionEndpoint & Pick<TerminalHostHandle, 'paneId'>,
    expectedCommandFragments: readonly string[],
    exactStartupPane = false,
  ): Promise<void> {
    if (!handle.paneId) return;
    const deadline = createTerminalHostDeadline(actionTimeoutMs);
    // A server that is still starting answers close-pane with success and leaves the pane open.
    while (!await socketProvesSessionGone(handle)) {
      const panes = await listSessionPanes(handle, remainingTerminalHostDeadlineMs(deadline) ?? actionTimeoutMs)
        .catch((error: unknown) => {
          // A native client can return success with an empty reply as a pane closes.
          if (error instanceof SyntaxError && remainingTerminalHostDeadlineMs(deadline) !== 0) return null;
          throw error;
        });
      if (panes === null) {
        await waitFn(PANE_POLL_INTERVAL_MS);
        continue;
      }
      const target = resolveRuntimePaneTarget({ panes, paneId: handle.paneId, expectedCommandFragments });
      if (!target) {
        // Startup cleanup owns only the pane returned by run. After Stop, Zellij may
        // keep a session with only its own plugin panes; an empty list says nothing.
        if (!exactStartupPane && panes.length > 0 && panes.every(pane => pane.is_plugin === true)) {
          await killManagedSession(handle).catch((error: unknown) => {
            logger.infoFile('[Zellij] Empty session stays after Stop (terminal_host_session_cleanup_incomplete)', {
              sessionName: handle.sessionName, message: summarizeDiagnosticError(error) });
          });
        }
        return;
      }
      if (remainingTerminalHostDeadlineMs(deadline) === 0) throw new Error('zellij left the pane open after close-pane');
      await actions.closePane({
        zellijBinary: params.zellijBinary,
        env: sessionEnv(handle),
        paneId: target.paneId,
        timeoutMs: actionTimeoutMs,
      });
      await waitFn(PANE_POLL_INTERVAL_MS);
    }
  }

  const adapter: TerminalHostAdapter = {
    kind: 'zellij',
    interruptSendsEscape: true,
    async createOrAttachHost(opts) {
      if (opts.prepareLaunch) opts = { ...opts, ...await opts.prepareLaunch() };
      // Zellij panes inherit the server environment, not the later `run` client.
      // Native attach rejects a target advertised as the client's current session.
      // Creation names its target in argv; subsequent pane actions use the handle's name.
      const env = { ...opts.spawnEnv, ...baseEnv(params.socketDir, '') };
      const endpoint = { sessionName: opts.sessionName };
      const target = {
        zellijBinary: params.zellijBinary,
        env,
        unsetEnvKeys: opts.unsetEnvKeys,
        sessionName: opts.sessionName,
        cwd: opts.workingDirectory,
        timeoutMs: startupActionTimeoutMs,
      };
      const presence = await readSocketPresence(endpoint);
      const readReceipt = opts.preparedLaunch?.awaitNativeSpawnReceipt;
      let layout: Awaited<ReturnType<typeof writeZellijSinglePaneLayout>> | undefined;
      let cleanup: (() => Promise<void>) | undefined;
      let submitted = false;
      let paneIdFromRun: string | null = null;
      async function runNewPane(required: boolean): Promise<void> {
        submitted = true;
        const run = await actions.runCommand({ ...target, command: opts.spawnArgv });
        if (run.exitCode === 0) {
          paneIdFromRun = resolvePaneFromRunOutput(run.stdout);
          if (paneIdFromRun) {
            const paneId = paneIdFromRun;
            cleanup = () => disposePane({ ...endpoint, paneId }, [], true);
          }
        } else {
          submitted = false;
          if (required) throw new Error(`zellij run failed: ${run.stderr || run.stdout}`);
        }
      }

      try {
        if (presence !== 'absent') await runNewPane(presence === 'present');
        if (!submitted) {
          // After a native run refusal or an absent socket, the exact name can still be
          // listed as EXITED. Native background attach restores that layout before run.
          const restoring = await actions.isSessionListed(target);
          if (!restoring) {
            layout = await writeZellijSinglePaneLayout({ command: opts.spawnArgv, cwd: opts.workingDirectory });
            if (presence === 'absent') cleanup = () => killManagedSession(endpoint);
          }
          submitted = true;
          const attach = await actions.attachCreateBackground({ ...target, layoutPath: layout?.path });
          if (attach.exitCode !== 0) {
            submitted = false;
            throw new Error(`zellij attach failed: ${attach.stderr || attach.stdout}`);
          }
          if (restoring) await runNewPane(true);
          else cleanup = () => killManagedSession(endpoint);
        }
        const deadline = createTerminalHostDeadline(startupActionTimeoutMs);
        const receipt = await readReceipt?.(deadline ?? Date.now());
        const pid = receipt?.status === 'spawned' ? receipt.pid : undefined;
        let receiptError: Error | undefined;
        if (receipt?.status === 'failed') receiptError = new Error('Zellij could not start the Session runner');
        else if (receipt && pid === undefined) {
          receiptError = new TerminalHostStartupError({
            hostKind: 'zellij',
            reason: 'startup_action_timeout',
            message: 'Zellij did not report the launched runner PID',
            diagnostics: { action: 'native_startup', sessionName: opts.sessionName, timeoutMs: startupActionTimeoutMs },
          });
        }
        if (cleanup && receiptError) throw receiptError;
        const expectedCommandFragments = buildExpectedCommandFragments(opts.spawnArgv);
        const { panes, paneId } = await discoverLaunchedPane(
          opts.sessionName, paneIdFromRun, expectedCommandFragments, deadline,
          receiptError ? opts.preparedLaunch?.specPath : undefined,
        ).catch((error: unknown) => { throw receiptError ?? error; });
        if (paneId === null) throw receiptError ?? createPaneDiscoveryStartupError(opts.sessionName);
        if (receiptError) {
          cleanup = () => disposePane({ ...endpoint, paneId }, [], true);
          throw receiptError;
        }
        const hasUnprovenLivePanes = panes.some((pane) =>
          isLiveTerminalPane(pane) && !paneMatches(pane, paneId),
        );
        const handle: ZellijHostHandle = {
          ...(opts.spawnEnv.HAPPIER_TERMINAL_ATTACHMENT_ID?.trim()
            ? { attachmentId: opts.spawnEnv.HAPPIER_TERMINAL_ATTACHMENT_ID.trim() as NonNullable<TerminalHostHandle['attachmentId']> }
            : {}),
          kind: 'zellij',
          sessionName: opts.sessionName,
          paneId,
          ...(pid !== undefined ? { [launchedPanePid]: pid } : {}),
          socketDir: params.socketDir,
          expectedCommandFragments,
          attachMetadata: {
            attachStrategy: 'terminal_host',
            // A colliding named zellij session can contain foreign panes. The adapter has no
            // registry-backed ownership proof for them, so it must surface shared topology rather
            // than destroying an unproven terminal.
            topology: hasUnprovenLivePanes ? 'shared' : 'exclusive',
            locality: 'same_machine',
            maxClients: null,
            requiresLocalAttachmentInfo: true,
            liveProbe: 'required',
          },
        };
        return handle;
      } catch (error) {
        if (!submitted) {
          throw normalizeStartupError(error, opts.sessionName, { creationDisposition: 'not_created', cleanupIncomplete: false });
        }
        return await cleanupAndThrowStartupError(opts.sessionName, error, cleanup);
      } finally {
        // A leftover layout folder never replaces the started terminal or the reason it did not start.
        await layout?.dispose().catch((error: unknown) => {
          logger.infoFile('[Zellij] Layout folder could not be removed', {
            sessionName: opts.sessionName, message: summarizeDiagnosticError(error) });
        });
      }
    },
    async injectUserPrompt(handle, input): Promise<TerminalInputInjectionResult> {
      const observedAt = now();
      const deferral = scheduledDeferral(handle, input, observedAt);
      if (deferral) return deferral;
      if (!handle.paneId) {
        return failedInjectionResult({
          handle,
          reason: 'no_target',
          phase: 'liveness',
          duplicateRisk: 'none',
          recoverable: true,
          observedAt,
        });
      }
      let paneId: string;
      let liveness;
      let trustedTargetPaneId: string | undefined;
      let paneDeadRecoverable = false;
      try {
        const inspection = await inspectLiveness(handle);
        liveness = inspection.liveness;
        trustedTargetPaneId = inspection.targetPaneId;
        paneDeadRecoverable = inspection.paneDeadRecoverable === true;
        paneId = trustedTargetPaneId ?? handle.paneId;
      } catch {
        return livenessUncertainDeferral(handle, input, observedAt);
      }
      if (!liveness.paneAlive || !trustedTargetPaneId) {
        if (paneDeadRecoverable) {
          return livenessUncertainDeferral(handle, input, liveness.observedAt);
        }
        return failedInjectionResult({
          handle,
          reason: 'pane_dead',
          phase: 'liveness',
          duplicateRisk: 'none',
          recoverable: paneDeadRecoverable,
          observedAt: liveness.observedAt,
        });
      }

      if (input.scheduling.deferredUntilQuietMs !== undefined && input.scheduling.deferredUntilQuietMs > 0) {
        let inputState: TerminalInputState;
        try {
          inputState = await captureInputState(handle);
        } catch {
          return livenessUncertainDeferral(handle, input, observedAt);
        }
        if (!inputState.stable) {
          return {
            status: 'deferred',
            reason: input.scheduling.deferReason ?? 'user_typing',
            recoverable: true,
            observedAt: inputState.observedAt,
            retryAfterMs: input.scheduling.deferredUntilQuietMs,
            ...handleFields(handle),
          };
        }
      }

      const deadline = createTerminalHostDeadline(
        input.scheduling.timeoutMs ?? resolveTerminalPromptWriteTimeoutMs(input.text),
      );
      const remainingForWrite = remainingTerminalHostDeadlineMs(deadline);
      const textToWrite = input.text;
      if (Buffer.byteLength(textToWrite, 'utf8') > pasteMaxBytes) {
        return failedInjectionResult({
          handle,
          reason: 'payload_too_large',
          phase: 'before_write',
          duplicateRisk: 'none',
          recoverable: true,
          observedAt: now(),
        });
      }
      if (input.images?.length) {
        return submitTerminalPromptImages({
          input, handle, port: createControlPort({ ...handle, paneId }), codec: params.promptSubmitVerification?.imageStaging, now,
        });
      }
      try {
        await actions.pasteText({
          zellijBinary: params.zellijBinary,
          env: sessionEnv(handle),
          paneId,
          text: textToWrite,
          timeoutMs: remainingForWrite,
        });
      } catch (error) {
        return failedInjectionResult({
          handle,
          reason: isZellijActionTimeoutError(error) ? 'timeout' : 'write_failed',
          phase: 'during_write',
          duplicateRisk: 'possible',
          recoverable: true,
          observedAt: now(),
        });
      }

      const submissionDeadline = createTerminalHostDeadline(
        input.scheduling.timeoutMs ?? resolveTerminalPromptWriteTimeoutMs(textToWrite),
      );
      const submission = await runTerminalPromptSubmission({
        promptText: textToWrite,
        signal: input.signal,
        resolveDeliveryState: input.resolveDeliveryState,
        ...(params.promptSubmitVerification?.shouldVerifyAfterSubmit(textToWrite)
          ? {
            verifyStagedBeforeSubmit: async ({ promptText, remainingTimeoutMs }) => {
              const screenText = await actions.dumpScreen({
                zellijBinary: params.zellijBinary,
                env: sessionEnv(handle),
                paneId,
                timeoutMs: remainingTimeoutMs ?? actionTimeoutMs,
              });
              return (
                params.promptSubmitVerification?.verifyBeforeSubmitStaging
                ?? params.promptSubmitVerification?.verifyAfterSubmit
              )?.({
                promptText,
                screenText: normalizeCapturedScreen(screenText),
              }) ?? false;
            },
          }
          : {}),
        submitEnter: async ({ remainingTimeoutMs }) => {
          try {
            await actions.sendEnter({
              zellijBinary: params.zellijBinary,
              env: sessionEnv(handle),
              paneId,
              timeoutMs: remainingTimeoutMs ?? DEFAULT_ZELLIJ_ACTION_TIMEOUT_MS,
            });
            return 'success';
          } catch (error) {
            return isZellijActionTimeoutError(error) ? 'timeout' : 'failed';
          }
        },
        ...(params.promptSubmitVerification?.shouldVerifyAfterSubmit(textToWrite)
          ? {
            verifyAfterSubmit: async ({ promptText, remainingTimeoutMs }) => {
              const screenText = await actions.dumpScreen({
                zellijBinary: params.zellijBinary,
                env: sessionEnv(handle),
                paneId,
                timeoutMs: remainingTimeoutMs ?? actionTimeoutMs,
              });
              return params.promptSubmitVerification?.verifyAfterSubmit({
                promptText,
                screenText: normalizeCapturedScreen(screenText),
              }) ?? false;
            },
          }
          : {}),
        remainingTimeoutMs: () => remainingTerminalHostDeadlineMs(submissionDeadline),
        wait: waitFn,
      });
      if (!submission.success) {
        return failedInjectionResult({
          handle,
          ...resolveTerminalPromptSubmissionFailure(submission),
          observedAt: now(),
        });
      }

      return {
        status: 'injected',
        injectedAt: now(),
        bytesWritten: Buffer.byteLength(textToWrite),
        ...handleFields(handle),
      };
    },
    async interruptTurn(handle): Promise<void> {
      if (!handle.paneId) throw new Error('Cannot interrupt zellij terminal host without a pane id');
      const inspection = await inspectLiveness(handle);
      if (!inspection.liveness.paneAlive || !inspection.targetPaneId) {
        throw new Error('Cannot interrupt zellij terminal host because the pane is not alive');
      }
      await actions.sendEscape({
        zellijBinary: params.zellijBinary,
        env: sessionEnv(handle),
        paneId: inspection.targetPaneId,
        timeoutMs: actionTimeoutMs,
      });
    },
    evaluateLiveness,
    captureInputState,
    createControlPort,
    dispose(handle) {
      return disposePane(handle, readExpectedCommandFragments(handle));
    },
  };
  return adapter;
}
