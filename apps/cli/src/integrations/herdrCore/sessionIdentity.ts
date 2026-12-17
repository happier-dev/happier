import { isTerminalLaunchSpecRunnerArgv } from '@/terminal/runtime/terminalLaunchSpec';

import type { HerdrCoreTerminal } from './client';

/** Which Happier terminal-host session a terminal belongs to; herdr-core never interprets labels. */
export const HAPPIER_SESSION_LABEL = 'happier.session';

/** Variables herdr-core sets in every terminal; the provider keeps its own terminal identity. */
export const HERDR_CORE_TERMINAL_ENV_KEYS = ['HC_TERMINAL_ID', 'HC_TERMINAL_SOCKET', 'HC_SCOPE'] as const;

/** Core can retain the address and labels after losing the runner, then start a shell there. */
export function launchedSessionTerminal(terminal: HerdrCoreTerminal, sessionName: string): boolean {
  return terminal.labels[HAPPIER_SESSION_LABEL] === sessionName
    && isTerminalLaunchSpecRunnerArgv(terminal.argv);
}

export function runsManagedSession(
  terminal: HerdrCoreTerminal | null,
  sessionName: string,
): terminal is HerdrCoreTerminal & { state: 'live'; pid: number } {
  return terminal !== null && terminal.state === 'live' && terminal.pid !== null
    && launchedSessionTerminal(terminal, sessionName);
}

/**
 * The session name of a person's own terminal that a terminal-started session runs in. It names the
 * terminal's program, not just its address, so a program Core starts there later is not the session's,
 * and the runner's process group, which owns the local foreground viewer.
 * Happier never labels, ends or removes such a terminal.
 */
export function adoptedHerdrCoreSessionName(adopted: Readonly<{ address: string; pid: number; processGroup: number }>): string {
  return `adopted-${adopted.address}-${adopted.pid}-${adopted.processGroup}`;
}

export function parseAdoptedSessionName(sessionName: string): Readonly<{ address: string; pid: number; processGroup: number }> | null {
  const match = /^adopted-(.+)-(\d+)-(\d+)$/.exec(sessionName);
  return match ? { address: match[1]!, pid: Number(match[2]), processGroup: Number(match[3]) } : null;
}

export function runsSession(
  terminal: HerdrCoreTerminal | null,
  sessionName: string,
): terminal is HerdrCoreTerminal & { state: 'live'; pid: number } {
  if (runsManagedSession(terminal, sessionName)) return true;
  if (terminal === null || terminal.state !== 'live' || terminal.pid === null) return false;
  const adopted = parseAdoptedSessionName(sessionName);
  return adopted !== null && adopted.address === terminal.address && adopted.pid === terminal.pid;
}
