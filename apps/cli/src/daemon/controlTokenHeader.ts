/** Shared with a typed command that reaches the service before it loads the control client. */
export const DAEMON_CONTROL_TOKEN_HEADER = 'x-happier-daemon-token';
/** A typed Agent start asks for an unused warm process to run in. */
export const LEND_TERMINAL_PATH = '/terminal/lend';
export const LENT_TERMINAL_READY_PATH = '/terminal/lend/ready';

/** How long a control call waits for the service unless its operation owns another limit. */
export function resolveDaemonControlTimeoutMs(env: Readonly<Record<string, string | undefined>>): number {
  const parsed = Number.parseInt(env.HAPPIER_DAEMON_HTTP_TIMEOUT?.trim() || '', 10);
  return Number.isFinite(parsed) ? Math.min(300_000, Math.max(100, parsed)) : 10_000;
}
