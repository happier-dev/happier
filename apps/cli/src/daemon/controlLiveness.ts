import { isPidPresent } from '@happier-dev/cli-common/process';
import { legacyDaemonLockProvesPidReuse, type DaemonLockFileSnapshot } from './ownership/legacyDaemonLock';
import { buildDaemonControlHttpHeaders, DAEMON_CONTROL_TOKEN_HEADER, resolveDaemonPingTimeoutMs } from './controlHttp';

export type DaemonControlLivenessProbeResult =
  | 'running'
  | 'control_not_running'
  | 'foreign_control'
  | 'unauthorized'
  | 'unreachable';

async function pingAuthenticatedControl(input: Readonly<{
  httpPort: number;
  controlToken: string;
  timeoutMs: number;
}>): Promise<DaemonControlLivenessProbeResult> {
  const { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } = await import('@happier-dev/release-runtime/httpRedirects');
  try {
    const response = await fetchWithCredentialRedirectRefusal(`http://127.0.0.1:${input.httpPort}/ping`, {
      method: 'POST',
      headers: buildDaemonControlHttpHeaders(input.controlToken),
      body: '{}',
      signal: AbortSignal.timeout(input.timeoutMs),
    }, undefined, new Set([DAEMON_CONTROL_TOKEN_HEADER]));
    if (response.status === 401 || response.status === 403) return 'unauthorized';
    if (response.status === 404 || response.status === 405) return 'foreign_control';
    if (!response.ok) return 'unreachable';
    const payload = await response.json().catch(() => null) as unknown;
    return payload && typeof payload === 'object' && !Array.isArray(payload)
      && (payload as Readonly<{ status?: unknown }>).status === 'ok'
      ? 'running'
      : 'foreign_control';
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError) throw error;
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

type DaemonPublicationCoordinates = Readonly<{
  pid: number;
  httpPort: number;
  controlToken?: string;
  machineControlReady?: boolean;
  processBirth?: unknown;
}>;

export type DaemonPublicationPresenceInspection = Readonly<
  | { status: 'running'; hiddenPid: boolean; controlVerified: boolean; machineControlReady?: boolean }
  | { status: 'not_running' | 'unverified' }
>;

/** Coarse publication presence, shared by status projections and confirmed stop. */
export async function inspectDaemonPublicationPresence(
  input: DaemonPublicationCoordinates & Readonly<{ timeoutMs: number }>,
  lock: string | DaemonLockFileSnapshot | null = null,
): Promise<DaemonPublicationPresenceInspection> {
  const pidPresent = isPidPresent(input.pid);
  const liveness = input.controlToken
    ? await probeDaemonAuthenticatedControl({ ...input, controlToken: input.controlToken })
    : 'control_not_running';
  if (liveness === 'running') {
    return { status: 'running', hiddenPid: !pidPresent, controlVerified: true, machineControlReady: input.machineControlReady };
  }
  // An unrelated HTTP responder is not a busy daemon, even if the recycled PID
  // now names another Happier daemon. A refused listener remains distinct.
  if (liveness === 'foreign_control') return { status: 'not_running' };
  if (!pidPresent) return { status: liveness === 'unreachable' ? 'unverified' : 'not_running' };

  // Before control exists, the publication's own birth witness can identify even a renamed
  // launcher. It only proves this process exists and never authorizes control or confirms readiness.
  if (input.httpPort === 0 && !input.controlToken && input.processBirth !== undefined) {
    const { inspectProcessBirthWitness, ProcessBirthWitnessSchema } = await import('./processIdentity');
    const witness = ProcessBirthWitnessSchema.safeParse(input.processBirth).data;
    if (witness?.pid === input.pid) {
      const birth = await inspectProcessBirthWitness(witness);
      if (birth.status === 'same') {
        return { status: 'running', hiddenPid: false, controlVerified: false, machineControlReady: false };
      }
      if (birth.status === 'absent' || birth.status === 'reused') return { status: 'not_running' };
    }
  }

  if (await legacyDaemonLockProvesPidReuse(input.pid, lock)) return { status: 'not_running' };

  // A reused PID is not the published daemon. Keep platform identity discovery
  // at this owner so status, start and stop consume the same evidence.
  const { classifyDaemonLifecycleProcessByPid } = await import('./processInspection');
  const owner = await classifyDaemonLifecycleProcessByPid(input.pid).catch(() => ({ kind: 'unknown' as const }));
  if (owner.kind === 'not_daemon') return { status: 'not_running' };
  if (owner.kind === 'daemon') {
    // Process classification can establish presence, but a recycled PID can name
    // another daemon. Only the publication's own control token can confirm readiness.
    return {
      status: 'running',
      hiddenPid: false,
      controlVerified: false,
      machineControlReady: input.machineControlReady === false ? false : undefined,
    };
  }
  return { status: liveness === 'unreachable' ? 'unverified' : 'not_running' };
}

export async function inspectPublishedDaemonPresence(
  state: DaemonPublicationCoordinates,
  lock: string | DaemonLockFileSnapshot | null = null,
): Promise<DaemonPublicationPresenceInspection> {
  return await inspectDaemonPublicationPresence({ ...state, timeoutMs: resolveDaemonPingTimeoutMs() }, lock);
}

/**
 * Running and healthy for the single-status JSON of `daemon status` and `doctor`. A visible process counts as running;
 * a hidden one only when its own control answers. Healthy is `null` while it is unknown.
 */
export async function readPublishedDaemonRunState(
  state: Parameters<typeof inspectPublishedDaemonPresence>[0] | null,
  lockFile?: string,
): Promise<Readonly<{ running: boolean; healthy: boolean | null; controlVerified: boolean }>> {
  if (!state) return { running: false, healthy: false, controlVerified: false };
  const pidPresent = isPidPresent(state.pid) && !await legacyDaemonLockProvesPidReuse(state.pid, lockFile ?? null);
  const presence = state.controlToken && (!pidPresent || state.machineControlReady === true)
    ? await inspectPublishedDaemonPresence(state).catch(() => null) : null;
  const controlVerified = presence?.status === 'running' && presence.controlVerified;
  const running = pidPresent || controlVerified;
  if (!running) return { running, healthy: presence?.status === 'unverified' ? null : false, controlVerified };
  const healthy = state.machineControlReady === true && !controlVerified ? null : state.machineControlReady ?? null;
  return { running, healthy, controlVerified };
}
