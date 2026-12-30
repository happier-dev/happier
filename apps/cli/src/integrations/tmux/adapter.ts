import { randomUUID } from 'node:crypto';

import {
  resolveTerminalPromptWriteTimeoutMs,
  type TerminalHostHandle,
  type TerminalInjectionDuplicateRisk,
  type TerminalInjectionFailurePhase,
  type TerminalInputInjectionResult,
  type TerminalInputState,
  type TerminalPromptInput,
} from '@happier-dev/agents';
import type { TerminalHostAdapter } from '@/integrations/terminal/host/_types';
import { readProcessCensus } from '@/processes/census/processCensus';
import {
  resolveTerminalPromptSubmissionFailure,
  type TerminalPromptSubmitVerificationPolicy,
} from '../terminalHost/promptSubmitVerification';
import { submitTerminalPromptImages } from '../terminalHost/promptImageStaging';

import { captureTerminalInputState } from '../terminalHost/inputStability';
import { createTmuxTerminalControlPort } from './control';
import { resolveTmuxPromptSubmitDelayMs, resolveTmuxSendKeysChunkSize } from './env';
import { evaluateTmuxPaneLiveness } from './paneLiveness';
import { TmuxUtilities, type TmuxSpawnOptions, type TmuxSpawnResult } from './TmuxUtilities';
import { TerminalHostCreationError } from '../terminal/host/errors';
import { pasteTextViaTmuxBuffer } from './typeText';
import type { TmuxCommandResult, TmuxControlSequence } from './types';
import { createTmuxTerminalHostHandle } from './hostHandle';
import { formatTmuxSessionIdentifier } from './identifiers';
import { bindToHostedSessionScope, sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import {
  normalizeCapturedScreen,
} from '../terminalHost/controlCapture';

function logTmuxDebug(message: string, ...args: unknown[]): void {
  void import('@/ui/logger').then(({ logger }) => logger.debug(message, ...args)).catch(() => undefined);
}

function logTmuxWarn(message: string, ...args: unknown[]): void {
  void import('@/ui/logger').then(({ logger }) => logger.warn(message, ...args)).catch(() => undefined);
}

export type TmuxTerminalHostUtility = Readonly<{
  executeTmuxCommand(
    cmd: readonly string[],
    session?: string,
    window?: string,
    pane?: string,
    socketPath?: string,
    stdin?: string,
    options?: Readonly<{ timeoutMs?: number }>,
  ): Promise<TmuxCommandResult | null>;
  spawnInTmux(
    args: string[],
    options?: TmuxSpawnOptions,
    env?: Record<string, string>,
  ): Promise<TmuxSpawnResult>;
  captureCurrentInput(session?: string, window?: string, pane?: string): Promise<string>;
  captureCursorPosition(session?: string, window?: string, pane?: string): Promise<Readonly<{ x: number; y: number }> | null>;
  sendKeys(keys: string | TmuxControlSequence, session?: string, window?: string, pane?: string): Promise<boolean>;
  killWindow(sessionIdentifier: string): Promise<boolean>;
}>;

function targetFromHandle(handle: TerminalHostHandle): string {
  // Window IDs are reused after a server restart. Keep the exact owning session.
  return formatTmuxSessionIdentifier({
    session: handle.sessionName,
    window: handle.paneId?.trim(),
  }, { exactSession: true });
}

export function resolveTmuxCommandEnvironmentForHostHandle(
  handle: TerminalHostHandle,
): Record<string, string> | undefined {
  const tmuxTmpDir = typeof handle.socketDir === 'string' ? handle.socketDir.trim() : '';
  return tmuxTmpDir ? { TMUX_TMPDIR: tmuxTmpDir } : undefined;
}

function createTmuxPromptBufferName(): string {
  return `happier_prompt_${randomUUID().replace(/-/g, '')}`;
}

function handleFields(handle: TerminalHostHandle): Pick<Extract<TerminalInputInjectionResult, { status: 'injected' }>, 'hostKind' | 'hostSessionName' | 'paneId'> {
  return {
    hostKind: handle.kind,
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

export function createTmuxTerminalHostAdapter(params?: Readonly<{
  tmux?: TmuxTerminalHostUtility;
  now?: () => number;
  wait?: (delayMs: number) => Promise<void>;
  promptSubmitVerification?: TerminalPromptSubmitVerificationPolicy;
}>): TerminalHostAdapter {
  const environment = sessionProcessEnvironment();
  const tmux = params?.tmux ?? new TmuxUtilities();
  const now = params?.now ?? Date.now;
  const wait = params?.wait ?? ((delayMs: number) => (delayMs <= 0 ? Promise.resolve() : new Promise<void>((resolve) => setTimeout(resolve, delayMs))));
  const tmuxForEnvironment = bindToHostedSessionScope((environment: Record<string, string> | undefined): TmuxTerminalHostUtility => {
    if (params?.tmux) return params.tmux;
    return environment ? new TmuxUtilities(undefined, environment) : tmux;
  });
  const tmuxForHandle = (handle: TerminalHostHandle): TmuxTerminalHostUtility =>
    tmuxForEnvironment(resolveTmuxCommandEnvironmentForHostHandle(handle));

  async function leaveCopyMode(handle: TerminalHostHandle): Promise<boolean> {
    const target = targetFromHandle(handle);
    // tmux parses the conditional command separately from the format's target.
    const quotedTarget = `'${target.replaceAll("'", `'"'"'`)}'`;
    const result = await tmuxForHandle(handle).executeTmuxCommand([
      'if-shell', '-F', '-t', target, '#{pane_in_mode}', `send-keys -t ${quotedTarget} -X cancel`,
    ]);
    return result?.returncode === 0;
  }

  async function evaluateLiveness(handle: TerminalHostHandle) {
    const handleTmux = tmuxForHandle(handle);
    const target = targetFromHandle(handle);
    logTmuxDebug('[TMUX] Liveness probe starting', { target });
    const result = await evaluateTmuxPaneLiveness({
      target,
      executor: (args) => handleTmux.executeTmuxCommand([...args]),
      observedAt: now(),
    });
    logTmuxDebug('[TMUX] Liveness probe completed', {
      target,
      paneAlive: result.paneAlive,
      paneDead: result.paneDead ?? null,
      probeInconclusive: result.probeInconclusive ?? false,
    });
    return result;
  }

  async function captureInputState(handle: TerminalHostHandle): Promise<TerminalInputState> {
    const target = targetFromHandle(handle);
    const handleTmux = tmuxForHandle(handle);
    logTmuxDebug('[TMUX] Input capture starting', { target });
    // Two full-pane captures with a short stability delay, mirroring the zellij adapter:
    // `stable` means the screen did not change between samples. Returns the FULL pane so the
    // multi-line steer-veto parser sees dialogs/prompts above the bottom composer. Replaces
    // the old captureCurrentInput + isUserTyping(50,2) path that did three captures and fed a
    // single line into the parser.
    try {
      const result = await captureTerminalInputState({
        sample: async () => ({
          text: await handleTmux.captureCurrentInput(target),
          cursor: await handleTmux.captureCursorPosition(target),
        }),
        wait,
        now,
      });
      logTmuxDebug('[TMUX] Input capture completed', {
        target,
        stable: result.stable,
        textLength: result.currentInput.length,
        hasCursor: result.cursor !== undefined,
      });
      return result;
    } catch {
      logTmuxWarn('[TMUX] Input capture failed', { target });
      return {
        stable: false,
        currentInput: '',
        observedAt: now(),
      };
    }
  }

  function createControlPort(handle: TerminalHostHandle) {
    const handleTmux = tmuxForHandle(handle);
    return createTmuxTerminalControlPort({
      hostKind: handle.kind,
      chunkSize: resolveTmuxSendKeysChunkSize(environment),
      target: targetFromHandle(handle),
      executor: (args, options) => handleTmux.executeTmuxCommand(
        [...args],
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined,
      ),
      nowMs: now,
    });
  }

  return {
    kind: 'tmux',
    interruptSendsEscape: true,
    async captureProcessObservations(handle) {
      const { paneAlive, panePid } = await evaluateLiveness(handle);
      if (!paneAlive || panePid === undefined) return null;
      const processes = await readProcessCensus({ freshness: 'fresh', pids: [panePid], fields: ['argv'] });
      if (processes.status !== 'ok') return null;
      const pane = processes.rows.find(row => row.pid === panePid);
      return pane?.argv ? [{ pid: pane.pid, argv: pane.argv }] : null;
    },
    async createOrAttachHost(opts) {
      // requireNewSession below never attaches to an existing native process.
      if (opts.prepareLaunch) opts = { ...opts, ...await opts.prepareLaunch() };
      // The socket root selects the tmux client/server as well as the child environment.
      const commandEnv = opts.spawnEnv.TMUX_TMPDIR ? { TMUX_TMPDIR: opts.spawnEnv.TMUX_TMPDIR } : undefined;
      const result = await tmuxForEnvironment(commandEnv).spawnInTmux([...opts.spawnArgv], {
        sessionName: opts.sessionName,
        windowName: opts.sessionName,
        cwd: opts.workingDirectory,
        unsetEnvKeys: opts.unsetEnvKeys,
        isolatedEnv: opts.isolatedEnv,
        requireNewSession: true,
      }, { ...opts.spawnEnv });
      if (!result.success) {
        const error = Object.assign(
          new Error(result.error ?? 'Failed to create tmux terminal host'),
          result.spawnFailure?.errno ? { code: result.spawnFailure.errno } : {},
        );
        throw new TerminalHostCreationError([error], error.message, {
          creationDisposition: result.creationDisposition,
          cleanupIncomplete: result.cleanupIncomplete === true,
        });
      }
      return createTmuxTerminalHostHandle({
        sessionName: result.sessionName ?? opts.sessionName,
        windowId: result.windowId ?? '',
        topology: 'exclusive',
        ...(opts.spawnEnv.TMUX_TMPDIR ? { tmuxTmpDir: opts.spawnEnv.TMUX_TMPDIR } : {}),
      });
    },
    async injectUserPrompt(handle, input) {
      const observedAt = now();
      const handleTmux = tmuxForHandle(handle);
      const deferral = scheduledDeferral(handle, input, observedAt);
      if (deferral) return deferral;

      if (handle.sessionName.trim().length === 0) {
        return failedInjectionResult({
          handle,
          reason: 'no_target',
          phase: 'liveness',
          duplicateRisk: 'none',
          recoverable: true,
          observedAt,
        });
      }

      const liveness = await evaluateLiveness(handle);
      if (!liveness.paneAlive) {
        if (liveness.paneDead !== true) {
          return {
            status: 'deferred',
            reason: 'liveness_uncertain',
            recoverable: true,
            observedAt: liveness.observedAt,
            ...handleFields(handle),
          };
        }
        return failedInjectionResult({
          handle,
          reason: 'pane_dead',
          phase: 'liveness',
          duplicateRisk: 'none',
          recoverable: false,
          observedAt: liveness.observedAt,
        });
      }

      if (!await leaveCopyMode(handle)) {
        return failedInjectionResult({
          handle,
          reason: 'write_failed',
          phase: 'before_write',
          duplicateRisk: 'none',
          recoverable: true,
          observedAt,
          diagnostic: 'Failed to leave tmux copy mode before writing the prompt',
        });
      }

      if (input.scheduling.deferredUntilQuietMs !== undefined && input.scheduling.deferredUntilQuietMs > 0) {
        const inputState = await captureInputState(handle);
        if (!inputState.stable) {
          return {
            status: 'deferred',
            reason: 'user_typing',
            recoverable: true,
            observedAt: inputState.observedAt,
            retryAfterMs: input.scheduling.deferredUntilQuietMs,
            ...handleFields(handle),
          };
        }
      }

      if (input.images?.length) {
        return submitTerminalPromptImages({
          input, handle, port: createControlPort(handle), codec: params?.promptSubmitVerification?.imageStaging, now,
        });
      }
      const typed = await pasteTextViaTmuxBuffer({
        target: targetFromHandle(handle),
        text: input.text,
        signal: input.signal,
        resolveDeliveryState: input.resolveDeliveryState,
        bufferName: createTmuxPromptBufferName(),
        submitDelayMs: resolveTmuxPromptSubmitDelayMs(environment),
        postSubmitSettleMs: resolveTmuxPromptSubmitDelayMs(environment),
        timeoutMs: input.scheduling.timeoutMs ?? resolveTerminalPromptWriteTimeoutMs(input.text),
        wait,
        ...(params?.promptSubmitVerification?.shouldVerifyAfterSubmit(input.text)
          ? {
              verifyStagedBeforeSubmit: async ({ text }) => (
                params.promptSubmitVerification?.verifyBeforeSubmitStaging
                ?? params.promptSubmitVerification?.verifyAfterSubmit
              )?.({
                promptText: text,
                screenText: normalizeCapturedScreen(await handleTmux.captureCurrentInput(targetFromHandle(handle))),
              }) ?? false,
              verifyAfterSubmit: async ({ text }) => params.promptSubmitVerification?.verifyAfterSubmit({
                promptText: text,
                screenText: normalizeCapturedScreen(await handleTmux.captureCurrentInput(targetFromHandle(handle))),
              }) ?? false,
            }
          : {}),
        executor: (args, options) => handleTmux.executeTmuxCommand(
          [...args],
          undefined,
          undefined,
          undefined,
          undefined,
          options?.stdin,
          options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined,
        ),
      });

      if (!typed.success) {
        const reason = typed.reason === 'verification_failed' || typed.reason === 'submit_failed' || typed.reason === 'timeout'
          ? typed.reason
          : 'write_failed';
        return failedInjectionResult({
          handle,
          ...resolveTerminalPromptSubmissionFailure({ reason, phase: typed.phase, duplicateRisk: typed.duplicateRisk }),
          observedAt: now(),
        });
      }

      return {
        status: 'injected',
        injectedAt: now(),
        bytesWritten: Buffer.byteLength(input.text),
        ...handleFields(handle),
      };
    },
    async interruptTurn(handle): Promise<void> {
      if (!await leaveCopyMode(handle)) throw new Error('Failed to leave tmux copy mode before stopping the turn');
      const success = await tmuxForHandle(handle).sendKeys('Escape', targetFromHandle(handle));
      if (!success) throw new Error('Failed to interrupt tmux terminal host');
    },
    evaluateLiveness,
    captureInputState,
    createControlPort,
    async dispose(handle): Promise<void> {
      const handleTmux = tmuxForHandle(handle);
      if (handle.attachMetadata.topology === 'exclusive') {
        const result = await handleTmux.executeTmuxCommand(['kill-session'], targetFromHandle({ ...handle, paneId: undefined }));
        if (!result || result.returncode !== 0) {
          throw new Error(`Failed to destroy owned tmux session ${handle.sessionName}`);
        }
        return;
      }
      if (!handle.paneId?.trim()) {
        throw new Error('Cannot destroy shared tmux terminal host without its owned window id');
      }
      const removed = await handleTmux.killWindow(targetFromHandle(handle));
      if (!removed) {
        throw new Error(`Failed to destroy owned tmux window ${targetFromHandle(handle)}`);
      }
    },
  };
}
