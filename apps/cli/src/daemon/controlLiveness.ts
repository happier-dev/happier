import { isPidAliveBySignal } from './processRunState';

export type DaemonControlLivenessProbeResult =
  | 'running'
  | 'control_not_running'
  | 'unauthorized'
  | 'unreachable';

async function pingAuthenticatedControl(input: Readonly<{
  httpPort: number;
  controlToken: string;
  timeoutMs: number;
}>): Promise<DaemonControlLivenessProbeResult> {
  try {
    const response = await fetch(`http://127.0.0.1:${input.httpPort}/ping`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-happier-daemon-token': input.controlToken,
      },
      body: '{}',
      signal: AbortSignal.timeout(input.timeoutMs),
    });
    if (response.status === 401 || response.status === 403) return 'unauthorized';
    if (!response.ok) return 'unreachable';
    const payload = await response.json() as unknown;
    return payload && typeof payload === 'object' && !Array.isArray(payload)
      && (payload as Readonly<{ status?: unknown }>).status === 'ok'
      ? 'running'
      : 'unreachable';
  } catch (error) {
    const cause = error && typeof error === 'object' && 'cause' in error ? error.cause : error;
    return cause && typeof cause === 'object' && 'code' in cause
      && (cause.code === 'ECONNREFUSED' || cause.code === 'ConnectionRefused')
      ? 'control_not_running'
      : 'unreachable';
  }
}

/**
 * Proves that persisted daemon coordinates still name a live Happier daemon.
 * The authenticated ping defeats PID/port reuse; neither PID liveness nor a
 * stale state-file generation is execution authority by itself.
 *
 * A PID the caller cannot see (ESRCH) is not proof of absence either: containers
 * and host boundaries hide the daemon's pid namespace while its control endpoint
 * stays reachable. The probe preserves unknown transport failures separately from a refused endpoint;
 * neither a refused endpoint nor an unobservable PID proves lifecycle cleanup completed.
 */
export async function probeDaemonAuthenticatedControl(input: Readonly<{
  pid: number;
  httpPort: number;
  controlToken: string;
  timeoutMs: number;
}>): Promise<DaemonControlLivenessProbeResult> {
  try {
    process.kill(input.pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ESRCH') {
      return 'unreachable';
    }
    return await pingAuthenticatedControl(input);
  }

  return await pingAuthenticatedControl(input);
}

export type DaemonPublicationPresenceInspection = Readonly<
  | { status: 'running'; hiddenPid: boolean; controlVerified: boolean }
  | { status: 'not_running' | 'unverified' }
>;

/** Decide whether published coordinates still identify a live owner. */
export async function inspectDaemonPublicationPresence(input: Readonly<{
  pid: number;
  httpPort: number;
  controlToken?: string;
  timeoutMs: number;
  verifyVisiblePid?: boolean;
}>): Promise<DaemonPublicationPresenceInspection> {
  let pidUnverified = false;
  const pidAlive = isPidAliveBySignal(input.pid, () => { pidUnverified = true; });
  if (pidUnverified) return { status: 'unverified' };
  if (pidAlive && input.verifyVisiblePid === false) return { status: 'running', hiddenPid: false, controlVerified: false };

  if (input.controlToken) {
    const liveness = await probeDaemonAuthenticatedControl({ ...input, controlToken: input.controlToken });
    if (liveness === 'running') return { status: 'running', hiddenPid: !pidAlive, controlVerified: true };
    if (liveness === 'unreachable') return { status: 'unverified' };
    if (liveness === 'unauthorized') return { status: 'not_running' };
  }
  if (!pidAlive) return { status: 'not_running' };

  const { classifyDaemonLifecycleProcessByPid } = await import('./doctor');
  const owner = await classifyDaemonLifecycleProcessByPid(input.pid)
    .catch(() => ({ kind: 'unknown' as const }));
  if (owner.kind === 'not_daemon') return { status: 'not_running' };
  return input.controlToken ? { status: 'unverified' } : { status: 'running', hiddenPid: false, controlVerified: false };
}
