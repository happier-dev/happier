import { randomUUID } from 'node:crypto';
import { relative, isAbsolute, sep } from 'node:path';

import type { TerminalControlPort, TerminalSpecialKey } from '@happier-dev/agents';

import { buildTerminalControlCapture } from '@/integrations/terminalHost/controlCapture';
import {
  resolveTerminalPromptSubmissionFailureReason,
  runTerminalPromptSubmission,
  type TerminalPromptSubmitVerificationPolicy,
} from '@/integrations/terminalHost/promptSubmitVerification';
import type {
  TerminalAttachmentId,
  TerminalHostAdapter,
  TerminalHostHandle,
  TerminalInputInjectionResult,
  TerminalInputState,
} from '@/integrations/terminalHost/_types';
import { resolveTerminalPromptWriteTimeoutMs } from '@/agent/runtime/terminal/injection/promptWriteTimeout';
import { createTerminalHostDeadline, remainingTerminalHostDeadlineMs } from '@/integrations/terminalHost/deadline';
import {
  TerminalHostCreationError,
  TerminalHostStartupError,
  resolveTerminalHostLaunchFailure,
} from '@/integrations/terminalHost/errors';
import { createTerminalHostLaunchSpec } from '@/integrations/terminalHost/launchSpec';
import { isTerminalLaunchSpecRunnerArgv } from '@/terminal/runtime/terminalLaunchSpec';
import { logger } from '@/ui/logger';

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

/** Variables herdr-core sets in every terminal; the provider keeps its own terminal identity. */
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
function launchedSessionTerminal(terminal: HerdrCoreTerminal, sessionName: string): boolean {
  return terminal.labels[HAPPIER_SESSION_LABEL] === sessionName
    && isTerminalLaunchSpecRunnerArgv(terminal.argv);
}

/**
 * The session name of a person's own terminal that a terminal-started session runs in. It names the
 * terminal's program, not just its address, so a program Core starts there later is not the session's,
 * and the session's process group, which must hold the terminal's foreground for anything to reach it.
 * Happier never labels, ends or removes such a terminal.
 */
export function adoptedHerdrCoreSessionName(adopted: Readonly<{ address: string; pid: number; processGroup: number }>): string {
  return `adopted-${adopted.address}-${adopted.pid}-${adopted.processGroup}`;
}

function parseAdoptedSessionName(sessionName: string): Readonly<{ address: string; pid: number; processGroup: number }> | null {
  const match = /^adopted-(.+)-(\d+)-(\d+)$/.exec(sessionName);
  return match ? { address: match[1]!, pid: Number(match[2]), processGroup: Number(match[3]) } : null;
}

export function runsSession(
  terminal: HerdrCoreTerminal | null,
  sessionName: string,
): terminal is HerdrCoreTerminal & { state: 'live'; pid: number } {
  if (terminal === null || terminal.state !== 'live' || terminal.pid === null) return false;
  if (launchedSessionTerminal(terminal, sessionName)) return true;
  const adopted = parseAdoptedSessionName(sessionName);
  return adopted !== null && adopted.address === terminal.address && adopted.pid === terminal.pid;
}

/**
 * Whether input and screen reads reach the session's program. A terminal Happier launched runs only the
 * session; in an adopted one the person's shell takes the foreground back when the session is
 * suspended (Ctrl+Z), and a prompt must never be typed into that shell.
 */
function sessionHoldsForeground(terminal: HerdrCoreTerminal, sessionName: string): boolean {
  const adopted = parseAdoptedSessionName(sessionName);
  return adopted === null || terminal.foreground?.pid === adopted.processGroup;
}

function terminalGone(error: unknown): boolean {
  return error instanceof HerdrCoreApiError && (error.kind === 'not_found' || error.kind === 'finished');
}

function transportFailure(error: unknown): 'timeout' | 'host_unreachable' {
  return error instanceof HerdrCoreApiError && error.kind === 'timeout' ? 'timeout' : 'host_unreachable';
}

function failedInjection(
  reason: Extract<TerminalInputInjectionResult, { status: 'failed' }>['reason'],
  phase: Extract<TerminalInputInjectionResult, { status: 'failed' }>['phase'],
  duplicateRisk: Extract<TerminalInputInjectionResult, { status: 'failed' }>['duplicateRisk'],
): TerminalInputInjectionResult {
  return { status: 'failed', reason, phase, duplicateRisk, recoverable: reason !== 'pane_dead' };
}

/**
 * Admit the running core before anything is prepared for a session; no managed process exists yet.
 * Returns its client. `socketPath` is null when no core socket exists on this machine.
 */
export async function admitHerdrCore(input: Readonly<{
  socketPath: string | null;
  actionTimeoutMs: number;
  platform?: NodeJS.Platform;
}>): Promise<HerdrCoreClient> {
  const unavailable = (cause?: unknown) => new TerminalHostStartupError({
    hostKind: 'herdr_core', reason: 'installation_unavailable',
    // No core endpoint is resolved on native Windows, so "start it" would not help there.
    message: (input.platform ?? process.platform) === 'win32'
      ? 'The herdr-core terminal host is unavailable on native Windows; use WSL2.'
      : 'herdr-core is not running on this machine. Start it (for example with `hc server start`) and retry.',
    ...(cause === undefined ? {} : { cause }),
    launchFailure: { launchDisposition: 'not_started', cleanupIncomplete: false },
  });
  if (!input.socketPath) throw unavailable();
  const client = createHerdrCoreClient({ socketPath: input.socketPath, actionTimeoutMs: input.actionTimeoutMs });
  try {
    await client.assertSupportedCore();
  } catch (error) {
    if (error instanceof HerdrCoreApiError && error.kind === 'unsupported_core') {
      throw new TerminalHostStartupError({
        hostKind: 'herdr_core', reason: 'server_version_unsupported',
        message: 'The running herdr-core does not provide the API this host needs; update it with `hc update`.',
        cause: error,
        launchFailure: { launchDisposition: 'not_started', cleanupIncomplete: false },
      });
    }
    throw unavailable(error);
  }
  return client;
}

export function createHerdrCoreTerminalHostAdapter(params: Readonly<{
  /** Null when no core socket exists; recorded attachments carry their own socket. */
  socketPath: string | null;
  actionTimeoutMs: number;
  promptSubmitVerification?: TerminalPromptSubmitVerificationPolicy;
}>): TerminalHostAdapter {
  const clientAt = (socketPath: string): HerdrCoreClient => createHerdrCoreClient({
    socketPath, actionTimeoutMs: params.actionTimeoutMs,
  });
  const clientFor = (handle: TerminalHostHandle): HerdrCoreClient => {
    const socketPath = handle.socketPath?.trim() || params.socketPath;
    if (!socketPath) throw new HerdrCoreApiError('unreachable');
    return clientAt(socketPath);
  };

  /** The handle's terminal while its program still runs there; null once it is gone. */
  async function resolveLiveTerminal(handle: TerminalHostHandle): Promise<HerdrCoreTerminal | null> {
    const address = handle.terminalId?.trim();
    if (!address) return null;
    const terminal = await clientFor(handle).get(address);
    return runsSession(terminal, handle.sessionName) ? terminal : null;
  }

  /**
   * The live terminal when the session's program holds its foreground: `null` once the terminal is
   * gone, `'not_foreground'` while the person's own program is in front.
   */
  async function resolveDeliveryTerminal(handle: TerminalHostHandle): Promise<HerdrCoreTerminal | null | 'not_foreground'> {
    const terminal = await resolveLiveTerminal(handle);
    if (!terminal) return null;
    return sessionHoldsForeground(terminal, handle.sessionName) ? terminal : 'not_foreground';
  }

  /**
   * The session program's screen, or null while the person's own program is in front: each read
   * re-checks the foreground, so a suspension between requests never passes off the shell's screen
   * as the session's.
   */
  async function readSessionScreen(handle: TerminalHostHandle): Promise<string | null> {
    const terminal = await resolveDeliveryTerminal(handle);
    if (terminal === 'not_foreground') return null;
    if (!terminal) throw new HerdrCoreApiError('not_found', 'The session terminal is gone.');
    return await clientFor(handle).read(terminal.address);
  }

  /** Remove a finished runner record or stop the managed runner if it is still running. */
  async function closeOwnTerminal(handle: TerminalHostHandle, options: Readonly<{ onlyFinished: boolean }>): Promise<void> {
    const address = handle.terminalId?.trim();
    if (!address) return;
    const client = clientFor(handle);
    const terminal = await client.get(address);
    // Only a terminal Happier launched is ended or removed; an adopted one belongs to its person.
    if (!terminal || !launchedSessionTerminal(terminal, handle.sessionName)) return;
    if (terminal.state === 'finished') {
      await client.remove(address);
    } else if (!options.onlyFinished && runsSession(terminal, handle.sessionName)) {
      await client.close(address);
    }
  }

  async function captureInputState(handle: TerminalHostHandle): Promise<TerminalInputState> {
    try {
      const terminal = await resolveDeliveryTerminal(handle);
      if (!terminal || terminal === 'not_foreground') return { stable: false, currentInput: '', observedAt: Date.now() };
      const first = await clientFor(handle).read(terminal.address);
      await new Promise((resolve) => setTimeout(resolve, 50));
      const currentInput = await readSessionScreen(handle);
      if (currentInput === null) return { stable: false, currentInput: '', observedAt: Date.now() };
      return { stable: first === currentInput, currentInput, observedAt: Date.now() };
    } catch {
      return { stable: false, currentInput: '', observedAt: Date.now() };
    }
  }

  function createControlPort(handle: TerminalHostHandle): TerminalControlPort {
    const notForeground = { status: 'unsupported' as const, reason: 'no_target' as const };
    const failure = (error: unknown) => (terminalGone(error)
      ? { status: 'host_dead' as const, recoverable: false }
      : { status: 'failed' as const, reason: transportFailure(error) });
    const send = async (effect: (terminal: HerdrCoreTerminal) => Promise<void>) => {
      try {
        const terminal = await resolveDeliveryTerminal(handle);
        if (!terminal) return { status: 'host_dead' as const, recoverable: false };
        if (terminal === 'not_foreground') return notForeground;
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
          const terminal = await resolveDeliveryTerminal(handle);
          if (!terminal) return { status: 'host_dead' as const, recoverable: false };
          if (terminal === 'not_foreground') return notForeground;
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
    providerTerminalEnvKeys: HERDR_CORE_TERMINAL_ENV_KEYS,
    async createOrAttachHost(opts) {
      // A prepared native launch expects the host to supply its environment. herdr-core starts every
      // terminal in the core's own environment, so it hosts only launches it wraps itself.
      if (opts.preparedLaunch) {
        throw new TerminalHostCreationError([new Error('herdr-core cannot host a prepared native launch')], {
          launchDisposition: 'not_started', cleanupIncomplete: false,
        }, 'herdr-core hosts only the Claude unified terminal; choose another terminal host for this session.');
      }
      const client = await admitHerdrCore(params);
      const socketPath = client.socketPath;
      // Placement is a convenience: a session still starts, unplaced, when the list cannot be read.
      const space = await client.list()
        .then((terminals) => resolveHerdrSpaceForDirectory(terminals, opts.workingDirectory))
        .catch(() => {
          logger.infoFile('[WARN] [herdr-core] Could not list terminals; starting the session outside any space');
          return null;
        });
      let launch;
      try {
        launch = await createTerminalHostLaunchSpec({
          hostLabel: 'herdr-core',
          workingDirectory: opts.workingDirectory,
          spawnArgv: opts.spawnArgv,
          spawnEnv: opts.spawnEnv,
          hostEnvPassthroughKeys: HERDR_CORE_TERMINAL_ENV_KEYS,
        });
      } catch (error) {
        if (resolveTerminalHostLaunchFailure(error)) throw error;
        throw new TerminalHostCreationError([error], {
          launchDisposition: 'not_started', cleanupIncomplete: false,
        }, 'herdr-core launch preparation failed before the managed command was submitted');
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
        // Do not serialize the error's causes: OS/API errors can contain launch inputs.
        logger.infoFile('[WARN] [herdr-core] Terminal creation failed', {
          launchDisposition: refused ? 'not_started' : 'unconfirmed',
          cleanupIncomplete,
        });
        throw new TerminalHostCreationError(errors, {
          launchDisposition: refused ? 'not_started' : 'unconfirmed', cleanupIncomplete,
        }, refused
          ? 'herdr-core refused the terminal; the managed command was not started.'
          : 'herdr-core terminal creation could not be confirmed. Its command may be running; check `hc ls` before retrying.');
      }
      return {
        attachmentId: randomUUID() as TerminalAttachmentId,
        kind: 'herdr_core',
        sessionName: opts.sessionName,
        paneId: terminal.address,
        terminalId: terminal.address,
        socketPath,
        expectedCommandFragments: opts.spawnArgv.length > 0 ? [opts.spawnArgv[0] ?? ''] : [],
        attachMetadata: ATTACH_METADATA,
      };
    },
    async adoptExistingHost(handle) {
      await clientFor(handle).assertSupportedCore();
      const terminal = await resolveLiveTerminal(handle);
      if (!terminal) throw new HerdrCoreApiError('not_found');
      return { ...handle, paneId: terminal.address };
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
            ...(terminal && terminal.exitCode !== null ? { paneExitStatus: terminal.exitCode } : {}),
          };
        }
        return {
          paneAlive: true,
          ...(terminal.pid !== null ? { panePid: terminal.pid } : {}),
          ...(terminal.foreground
            ? {
              paneCurrentCommand: terminal.foreground.argv.join(' '),
              paneForegroundProcesses: [terminal.foreground],
            }
            : {}),
          observedAt,
        };
      } catch {
        return { paneAlive: false, probeInconclusive: true, observedAt };
      }
    },
    captureInputState,
    createControlPort,
    async injectUserPrompt(handle, input, writeBoundary) {
      if (input.scheduling.deferReason) {
        return {
          status: 'deferred',
          reason: input.scheduling.deferReason,
          ...(input.scheduling.retryAfterMs !== undefined ? { retryAfterMs: input.scheduling.retryAfterMs } : {}),
        };
      }
      let terminal: HerdrCoreTerminal | null | 'not_foreground';
      try {
        terminal = await resolveDeliveryTerminal(handle);
      } catch (error) {
        return failedInjection(transportFailure(error), 'liveness', 'none');
      }
      if (!terminal) return failedInjection('pane_dead', 'liveness', 'none');
      // The person suspended the session to their shell; the prompt waits until it is back in front.
      if (terminal === 'not_foreground') return { status: 'deferred', reason: 'terminal_busy' };
      const address = terminal.address;
      if (input.scheduling.deferredUntilQuietMs && !(await captureInputState(handle)).stable) {
        return { status: 'deferred', reason: 'user_typing', retryAfterMs: input.scheduling.deferredUntilQuietMs };
      }
      // The core refuses to type into a program waiting on a permission or question dialog.
      if (terminal.status === 'blocked') return { status: 'deferred', reason: 'permission_blocked' };
      if (writeBoundary && !await writeBoundary.authorizeBeforeWrite()) {
        return failedInjection('no_target', 'before_write', 'none');
      }
      const policy = params.promptSubmitVerification;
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
            verifyAfterSubmit: async ({ promptText }) => {
              const screenText = await readSessionScreen(handle);
              // The person's shell is in front: its screen says nothing about the composer, so the
              // prompt stays pending and is re-observed once the session is back.
              if (screenText === null) return true;
              return policy.isPromptStillPendingAfterSubmit({ promptText, screenText });
            },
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
      if (submitted.success) return { status: 'injected', at: Date.now(), bytesWritten: Buffer.byteLength(input.text) };
      // It became blocked after the check above.
      if (refusal === 'blocked') return { status: 'deferred', reason: 'permission_blocked' };
      if (refusal === 'gone') return failedInjection('pane_dead', 'during_write', 'none');
      return failedInjection(
        resolveTerminalPromptSubmissionFailureReason(submitted.reason),
        submitted.phase,
        submitted.duplicateRisk,
      );
    },
    async interruptTurn(handle) {
      const terminal = await resolveDeliveryTerminal(handle);
      if (!terminal) throw new HerdrCoreApiError('not_found');
      if (terminal === 'not_foreground') throw new Error('The session is not in the foreground of its herdr-core terminal');
      await clientFor(handle).keys(terminal.address, ['esc']);
    },
    // Live or finished, only this session's own terminal is ended and removed.
    dispose: (handle) => closeOwnTerminal(handle, { onlyFinished: false }),
    // herdr-core keeps a finished terminal until removed; drop only this session's own.
    releaseEndedHost: (handle) => closeOwnTerminal(handle, { onlyFinished: true }),
  };
}
