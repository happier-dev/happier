import { randomUUID } from 'node:crypto';
import { relative, isAbsolute, sep } from 'node:path';

import { resolveTerminalPromptWriteTimeoutMs } from '@happier-dev/agents/runtime/terminal/promptWriteTimeout';
import type { TerminalAttachmentId, TerminalControlPort, TerminalHostHandle, TerminalInputInjectionResult, TerminalInputState, TerminalSpecialKey } from '@happier-dev/agents';

import type { TerminalHostAdapter } from '@/integrations/terminal/host/_types';
import { TerminalHostCreationError, TerminalHostStartupError } from '@/integrations/terminal/host/errors';
import { buildTerminalControlCapture, normalizeCapturedScreen } from '@/integrations/terminalHost/controlCapture';
import { createTerminalHostDeadline, remainingTerminalHostDeadlineMs } from '@/integrations/terminalHost/deadline';
import { captureTerminalInputState } from '@/integrations/terminalHost/inputStability';
import {
  resolveTerminalPromptSubmissionFailure,
  runTerminalPromptSubmission,
  type TerminalPromptSubmitVerificationPolicy,
} from '@/integrations/terminalHost/promptSubmitVerification';
import { submitTerminalPromptImages } from '@/integrations/terminalHost/promptImageStaging';
import {
  createTerminalLaunchSpec,
  isTerminalLaunchSpecRunnerArgv,
  TERMINAL_ENV_PASSTHROUGH_KEYS,
  type TerminalLaunchSpec,
} from '@/terminal/host/launchSpec';
import { logger } from '@/ui/logger';
import { stripUnsetEnvironmentVariables } from '@/utils/processEnv/buildScopedProcessEnv';
import { delay } from '@/utils/time';

import { createHerdrCoreClient, HerdrCoreApiError, type HerdrCoreClient, type HerdrCoreTerminal } from './client';

/** herdr-core's own key names (`hc keys`), encoded by the core for the program's keyboard modes. */
const SPECIAL_KEYS: Readonly<Record<TerminalSpecialKey, string>> = {
  Enter: 'enter',
  Escape: 'esc',
  ArrowUp: 'up',
  ArrowDown: 'down',
  Tab: 'tab',
  ShiftTab: 'shift+tab',
  CtrlC: 'ctrl+c',
  Backspace: 'backspace',
};

/**
 * The Herdr app shows a terminal in a space when it carries that space's id in this label
 * (herdr-app SKILL.md: "A terminal started with hc opts into the window with `herdr.space=<id>`").
 */
export const HERDR_SPACE_LABEL = 'herdr.space';
/** Which Happier terminal-host session a terminal belongs to; herdr-core never interprets labels. */
export const HAPPIER_SESSION_LABEL = 'happier.session';

/** Variables herdr-core sets in every terminal; the managed command keeps its own terminal identity. */
const HERDR_CORE_TERMINAL_ENV_KEYS = ['HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET', 'HC_SCOPE'] as const;

const ATTACH_METADATA = {
  attachStrategy: 'terminal_host',
  topology: 'shared',
  locality: 'same_machine',
  maxClients: null,
  requiresLocalAttachmentInfo: true,
  liveProbe: 'required',
} as const;

function isWithin(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

/**
 * The space of the terminal whose folder contains `workingDirectory` most closely, so a session
 * in a repo (or one of its subfolders/worktrees) lands in that repo's space. Spaces are known
 * only through the labels of their live terminals; with no match the terminal stays unplaced.
 * A connected machine's terminals (`machine/t7`) name folders on that machine, so they never match.
 */
export function resolveHerdrSpaceForDirectory(
  terminals: readonly Pick<HerdrCoreTerminal, 'address' | 'cwd' | 'labels' | 'state'>[],
  workingDirectory: string,
): string | null {
  let best: Readonly<{ cwd: string; space: string }> | null = null;
  for (const terminal of terminals) {
    const space = terminal.labels[HERDR_SPACE_LABEL];
    if (terminal.state !== 'live' || terminal.address.includes('/') || !space || !terminal.cwd) continue;
    if (!isWithin(terminal.cwd, workingDirectory)) continue;
    if (!best || terminal.cwd.length > best.cwd.length) best = { cwd: terminal.cwd, space };
  }
  return best?.space ?? null;
}

/** Core can retain the address and labels after losing the runner, then start a shell there. */
function ownsSessionTerminal(terminal: HerdrCoreTerminal | null, sessionName: string): terminal is HerdrCoreTerminal {
  return terminal !== null
    && terminal.labels[HAPPIER_SESSION_LABEL] === sessionName
    && isTerminalLaunchSpecRunnerArgv(terminal.argv);
}

export function runsSession(
  terminal: HerdrCoreTerminal | null,
  sessionName: string,
): terminal is HerdrCoreTerminal & { state: 'live'; pid: number } {
  return ownsSessionTerminal(terminal, sessionName) && terminal.state === 'live' && terminal.pid !== null;
}

function terminalGone(error: unknown): boolean {
  return error instanceof HerdrCoreApiError && (error.kind === 'not_found' || error.kind === 'finished');
}

function transportFailure(error: unknown): 'timeout' | 'host_unreachable' {
  return error instanceof HerdrCoreApiError && error.kind === 'timeout' ? 'timeout' : 'host_unreachable';
}

function failedInjection(
  handle: TerminalHostHandle,
  reason: Extract<TerminalInputInjectionResult, { status: 'failed' }>['reason'],
  phase: Extract<TerminalInputInjectionResult, { status: 'failed' }>['phase'],
  duplicateRisk: Extract<TerminalInputInjectionResult, { status: 'failed' }>['duplicateRisk'],
  recoverable = reason !== 'pane_dead',
): TerminalInputInjectionResult {
  return {
    status: 'failed', reason, phase, duplicateRisk, recoverable,
    observedAt: Date.now(), hostKind: 'herdr_core', hostSessionName: handle.sessionName,
    ...(handle.paneId ? { paneId: handle.paneId } : {}),
  };
}

/**
 * Admit the running core before anything is prepared for a session; no managed process exists yet.
 * Returns its client. `socketPath` is null when no core socket exists on this machine.
 */
export async function admitHerdrCore(input: Readonly<{
  socketPath: string | null;
  actionTimeoutMs?: number;
  platform?: NodeJS.Platform;
}>): Promise<HerdrCoreClient> {
  const unavailable = (cause?: unknown) => new TerminalHostStartupError({
    hostKind: 'herdr_core', reason: 'installation_unavailable',
    // No core endpoint is resolved on native Windows, so "start it" would not help there.
    message: (input.platform ?? process.platform) === 'win32'
      ? 'The herdr-core terminal host is unavailable on native Windows; use WSL2.'
      : 'herdr-core is not running on this machine. Start it (for example with `hc server start`) and retry.',
    ...(cause === undefined ? {} : { cause }),
    creationFailure: { creationDisposition: 'not_created', cleanupIncomplete: false },
  });
  if (!input.socketPath) throw unavailable();
  const client = createHerdrCoreClient({
    socketPath: input.socketPath,
    ...(input.actionTimeoutMs !== undefined ? { actionTimeoutMs: input.actionTimeoutMs } : {}),
  });
  try {
    await client.assertSupportedCore();
  } catch (error) {
    if (error instanceof HerdrCoreApiError && error.kind === 'unsupported_core') {
      throw new TerminalHostStartupError({
        hostKind: 'herdr_core', reason: 'server_version_unsupported',
        message: 'The running herdr-core does not provide the API this host needs; update it with `hc update`.',
        cause: error,
        creationFailure: { creationDisposition: 'not_created', cleanupIncomplete: false },
      });
    }
    throw unavailable(error);
  }
  return client;
}

export function createHerdrCoreTerminalHostAdapter(params: Readonly<{
  /** Null when no core socket exists; recorded attachments carry their own socket. */
  socketPath: string | null;
  actionTimeoutMs?: number;
  promptSubmitVerification?: TerminalPromptSubmitVerificationPolicy;
}>): TerminalHostAdapter {
  const clientAt = (socketPath: string): HerdrCoreClient => createHerdrCoreClient({
    socketPath,
    ...(params.actionTimeoutMs !== undefined ? { actionTimeoutMs: params.actionTimeoutMs } : {}),
  });
  const clientFor = (handle: TerminalHostHandle): HerdrCoreClient => {
    const socketPath = handle.socketPath?.trim();
    if (!socketPath) throw new HerdrCoreApiError('unreachable');
    return clientAt(socketPath);
  };

  /** The handle's terminal while its program still runs there; null once it is gone. */
  async function resolveLiveTerminal(handle: TerminalHostHandle): Promise<(HerdrCoreTerminal & { state: 'live'; pid: number }) | null> {
    const address = handle.terminalId?.trim();
    if (!address) return null;
    const terminal = await clientFor(handle).get(address);
    return runsSession(terminal, handle.sessionName) ? terminal : null;
  }

  async function releaseOwnedTerminal(handle: TerminalHostHandle, onlyFinished: boolean): Promise<void> {
    const address = handle.terminalId?.trim();
    if (!address) return;
    const client = clientFor(handle);
    const terminal = await client.get(address);
    if (ownsSessionTerminal(terminal, handle.sessionName) && terminal.state === 'finished') {
      await client.remove(address);
    } else if (!onlyFinished && runsSession(terminal, handle.sessionName)) {
      await client.close(address);
    }
  }

  async function captureInputState(handle: TerminalHostHandle): Promise<TerminalInputState> {
    try {
      const terminal = await resolveLiveTerminal(handle);
      if (!terminal) return { stable: false, currentInput: '', observedAt: Date.now() };
      const client = clientFor(handle);
      return await captureTerminalInputState({
        sample: async () => ({ text: await client.read(terminal.address) }),
        wait: delay,
        now: Date.now,
      });
    } catch {
      return { stable: false, currentInput: '', observedAt: Date.now() };
    }
  }

  function createControlPort(handle: TerminalHostHandle): TerminalControlPort {
    const failure = (error: unknown) => (terminalGone(error)
      ? { status: 'host_dead' as const, recoverable: false }
      : { status: 'failed' as const, reason: transportFailure(error) });
    const send = async (effect: (terminal: HerdrCoreTerminal) => Promise<void>) => {
      try {
        const terminal = await resolveLiveTerminal(handle);
        if (!terminal) return { status: 'host_dead' as const, recoverable: false };
        await effect(terminal);
        return { status: 'sent' as const, at: Date.now() };
      } catch (error) {
        return failure(error);
      }
    };
    return {
      hostKind: 'herdr_core',
      sendLiteralText: (text) => send((terminal) => clientFor(handle).writeInput(terminal, text)),
      sendRawSequence: (sequence) => send((terminal) => clientFor(handle).writeInput(terminal, sequence)),
      sendSpecialKey: (key) => send((terminal) => clientFor(handle).keys(terminal.address, [SPECIAL_KEYS[key]])),
      async captureScreen() {
        try {
          const terminal = await resolveLiveTerminal(handle);
          if (!terminal) return { status: 'host_dead' as const, recoverable: false };
          const rawText = await clientFor(handle).read(terminal.address);
          return {
            status: 'captured' as const,
            capture: buildTerminalControlCapture({ rawText, hostKind: 'herdr_core', capturedAtMs: Date.now() }),
          };
        } catch (error) {
          return failure(error);
        }
      },
    };
  }

  return {
    kind: 'herdr_core',
    interruptSendsEscape: true,
    async createOrAttachHost(opts) {
      // Prepared presentations own an existing handoff. This host starts an argv in Core's
      // environment and uses a single private handoff for its direct native invocation.
      if (opts.preparedLaunch) {
        throw new TerminalHostCreationError([new Error('herdr-core cannot host a prepared native launch')],
          'herdr-core requires a direct launch; choose another host for this presentation.', {
            creationDisposition: 'not_created', cleanupIncomplete: false,
          });
      }
      const client = await admitHerdrCore(params);
      const socketPath = client.socketPath;
      if (opts.prepareLaunch) opts = { ...opts, ...await opts.prepareLaunch() };
      // Placement is a convenience: a session still starts, unplaced, when the list cannot be read.
      const space = await client.list()
        .then((terminals) => resolveHerdrSpaceForDirectory(terminals, opts.workingDirectory))
        .catch(() => {
          logger.infoFile('[WARN] [herdr-core] Could not list terminals; starting the session outside any space');
          return null;
        });
      let launch: TerminalLaunchSpec;
      try {
        launch = await createTerminalLaunchSpec({
          workingDirectory: opts.workingDirectory,
          spawnArgv: opts.spawnArgv,
          spawnEnv: stripUnsetEnvironmentVariables(opts.spawnEnv, opts.unsetEnvKeys ?? []),
          envPassthroughKeys: [...TERMINAL_ENV_PASSTHROUGH_KEYS, ...HERDR_CORE_TERMINAL_ENV_KEYS],
        });
      } catch (error) {
        if (error instanceof TerminalHostCreationError) throw error;
        throw new TerminalHostCreationError([error], 'herdr-core launch preparation failed before submission', {
          creationDisposition: 'not_created', cleanupIncomplete: false,
        });
      }
      let terminal: HerdrCoreTerminal;
      try {
        terminal = await client.run({
          argv: launch.argv,
          cwd: opts.workingDirectory,
          labels: {
            [HAPPIER_SESSION_LABEL]: opts.sessionName,
            ...(space ? { [HERDR_SPACE_LABEL]: space } : {}),
          },
        });
      } catch (error) {
        // Core can return unavailable after spawning and spawn_failed after handing off to its holder.
        // Only request rejections prove that the private handoff can be discarded.
        const refused = error instanceof HerdrCoreApiError
          && ['invalid_params', 'method_not_found'].includes(error.kind);
        let cleanupIncomplete = false;
        const errors: unknown[] = [error];
        if (refused) {
          try {
            await launch.discard();
          } catch (cleanupError) {
            errors.push(cleanupError);
            cleanupIncomplete = true;
          }
        }
        const creationDisposition = refused ? 'not_created' : 'created_or_uncertain';
        // Do not serialize the error's causes: OS/API errors can contain launch inputs.
        logger.infoFile('[WARN] [herdr-core] Terminal creation failed', { creationDisposition, cleanupIncomplete });
        throw new TerminalHostCreationError(errors, refused
          ? 'herdr-core refused the terminal; the managed command was not started.'
          : 'herdr-core terminal creation could not be confirmed. Its command may be running; check `hc ls` before retrying.', {
            creationDisposition, cleanupIncomplete,
          });
      }
      const attachmentId = opts.spawnEnv.HAPPIER_TERMINAL_ATTACHMENT_ID?.trim() || randomUUID();
      return {
        attachmentId: attachmentId as TerminalAttachmentId,
        kind: 'herdr_core',
        sessionName: opts.sessionName,
        paneId: terminal.address,
        terminalId: terminal.address,
        socketPath,
        expectedCommandFragments: opts.spawnArgv.length > 0 ? [opts.spawnArgv[0] ?? ''] : [],
        attachMetadata: ATTACH_METADATA,
      };
    },
    async validateExistingHostAdmission(handle) {
      await clientFor(handle).assertSupportedCore();
      const terminal = await resolveLiveTerminal(handle);
      if (!terminal) throw new HerdrCoreApiError('not_found');
    },
    async evaluateLiveness(handle) {
      const observedAt = Date.now();
      const address = handle.terminalId?.trim();
      if (!address) return { paneAlive: false, paneDead: true, observedAt };
      try {
        const terminal = await clientFor(handle).get(address);
        if (!runsSession(terminal, handle.sessionName)) {
          return {
            paneAlive: false, paneDead: true, observedAt,
            ...(ownsSessionTerminal(terminal, handle.sessionName) && terminal.exitCode !== null
              ? { paneExitStatus: terminal.exitCode } : {}),
          };
        }
        return {
          paneAlive: true,
          panePid: terminal.pid,
          ...(terminal.foreground ? { paneCurrentCommand: terminal.foreground.argv.join(' ') } : {}),
          observedAt,
        };
      } catch {
        return { paneAlive: false, probeInconclusive: true, observedAt };
      }
    },
    async captureProcessObservations(handle) {
      const terminal = await resolveLiveTerminal(handle);
      if (!terminal) return null;
      const runner = { pid: terminal.pid, argv: terminal.argv };
      return terminal.foreground && terminal.foreground.pid !== runner.pid ? [runner, terminal.foreground] : [runner];
    },
    captureInputState,
    createControlPort,
    async injectUserPrompt(handle, input) {
      if (input.scheduling.deferReason) {
        return {
          status: 'deferred',
          reason: input.scheduling.deferReason, recoverable: true, observedAt: Date.now(),
          ...(input.scheduling.retryAfterMs !== undefined ? { retryAfterMs: input.scheduling.retryAfterMs } : {}),
        };
      }
      let terminal: HerdrCoreTerminal | null;
      try {
        terminal = await resolveLiveTerminal(handle);
      } catch (error) {
        return failedInjection(handle, transportFailure(error), 'liveness', 'none');
      }
      if (!terminal) return failedInjection(handle, 'pane_dead', 'liveness', 'none');
      const address = terminal.address;
      if (input.scheduling.deferredUntilQuietMs && !(await captureInputState(handle)).stable) {
        return { status: 'deferred', reason: 'user_typing', recoverable: true, observedAt: Date.now(), retryAfterMs: input.scheduling.deferredUntilQuietMs };
      }
      // The core refuses to type into a program waiting on a permission or question dialog.
      if (terminal.status === 'blocked') return { status: 'deferred', reason: 'permission', recoverable: true, observedAt: Date.now() };
      const policy = params.promptSubmitVerification;
      if (input.images?.length) {
        return submitTerminalPromptImages({ input, handle, port: createControlPort(handle), codec: policy?.imageStaging });
      }
      const submissionDeadline = createTerminalHostDeadline(
        input.scheduling.timeoutMs ?? resolveTerminalPromptWriteTimeoutMs(input.text),
      );
      let refusal: 'blocked' | 'gone' | null = null;
      // herdr-core pastes and submits in one request, so there is no staged-but-unsent state to
      // verify. Its reply arrives after delivery; the shared owner then verifies the composer.
      const submitted = await runTerminalPromptSubmission({
        promptText: input.text,
        signal: input.signal,
        resolveDeliveryState: input.resolveDeliveryState,
        remainingTimeoutMs: () => remainingTerminalHostDeadlineMs(submissionDeadline),
        ...(policy?.shouldVerifyAfterSubmit(input.text)
          ? {
            verifyAfterSubmit: async ({ promptText }) => policy.verifyAfterSubmit({
              promptText,
              screenText: normalizeCapturedScreen(await clientFor(handle).read(address)),
            }),
          }
          : {}),
        submitEnter: async ({ remainingTimeoutMs }) => {
          if (remainingTimeoutMs === 0) return 'timeout';
          try {
            // The core holds a send while a person has an unsent draft (up to 60 s), so the prompt
            // write budget bounds it, not the per-action timeout. Closing the connection cancels a
            // send that is still held (observed on 0.1.22), so the session's end cancels it too.
            await clientFor(handle).send(
              address, input.text, remainingTimeoutMs ?? resolveTerminalPromptWriteTimeoutMs(input.text), input.signal,
            );
            return 'success';
          } catch (error) {
            if (error instanceof HerdrCoreApiError && error.kind === 'blocked') refusal = 'blocked';
            if (terminalGone(error)) refusal = 'gone';
            // A cancelled send may already have been accepted, so its delivery is as unknown as a timeout's.
            return error instanceof HerdrCoreApiError && (error.kind === 'timeout' || error.kind === 'aborted')
              ? 'timeout'
              : 'failed';
          }
        },
      });
      if (submitted.success) return {
        status: 'injected', injectedAt: Date.now(), bytesWritten: Buffer.byteLength(input.text),
        hostKind: 'herdr_core', hostSessionName: handle.sessionName, paneId: address,
      };
      // It became blocked after the check above.
      if (refusal === 'blocked') return { status: 'deferred', reason: 'permission', recoverable: true, observedAt: Date.now() };
      if (refusal === 'gone') return failedInjection(handle, 'pane_dead', 'during_write', 'none');
      const failure = resolveTerminalPromptSubmissionFailure(submitted);
      return failedInjection(handle, failure.reason, failure.phase, failure.duplicateRisk, failure.recoverable);
    },
    async interruptTurn(handle) {
      const terminal = await resolveLiveTerminal(handle);
      if (!terminal) throw new HerdrCoreApiError('not_found');
      await clientFor(handle).keys(terminal.address, ['esc']);
    },
    dispose: (handle) => releaseOwnedTerminal(handle, false),
    releaseEndedHost: (handle) => releaseOwnedTerminal(handle, true),
  };
}
