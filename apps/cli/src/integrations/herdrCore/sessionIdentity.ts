import { parseAdoptedSessionName } from '@happier-dev/protocol';

import { isTerminalLaunchSpecRunnerArgv } from '@/terminal/runtime/terminalLaunchSpec';

import type { HerdrCoreTerminal } from './client';

export { adoptedHerdrCoreSessionName, parseAdoptedSessionName } from '@happier-dev/protocol';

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

export function runsSession(
  terminal: HerdrCoreTerminal | null,
  sessionName: string,
): terminal is HerdrCoreTerminal & { state: 'live'; pid: number } {
  if (runsManagedSession(terminal, sessionName)) return true;
  if (terminal === null || terminal.state !== 'live' || terminal.pid === null) return false;
  const adopted = parseAdoptedSessionName(sessionName);
  return adopted !== null && adopted.address === terminal.address && adopted.pid === terminal.pid;
}
