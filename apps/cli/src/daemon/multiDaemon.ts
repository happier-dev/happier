import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { access, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import { createServerAddressComparableKey } from '@happier-dev/protocol/server/urls/serverUrlComparableKey';
import type { PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type {
  CredentialReadinessState,
  MachineRegistrationState,
} from '@/auth/resolveActiveServerAuthReadiness';
import { configuration } from '@/configuration';
import { resolveCliHomeStoragePaths } from '@/configuration/homeStoragePaths';
import { resolveDaemonStartupSourceServiceManagedState } from '@/daemon/ownership/daemonOwnershipMetadata';
import { DaemonLocallyPersistedStateSchema, inspectDaemonLockOwner, readSettings, reclaimDeadDaemonPublication } from '@/persistence';
import { logger } from '@/ui/logger';
import { readMachineRegistration, resolveRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { resolveDaemonStateCandidatePaths } from '@/daemon/ownership/daemonOwnershipPaths';
import { buildDaemonControlHttpHeaders, DAEMON_CONTROL_TOKEN_HEADER, resolveDaemonStopAcknowledgementTimeoutMs } from '@/daemon/controlHttp';
import type { DaemonStopIncompleteError, PublishedDaemonOwnerObservation } from '@/daemon/controlClient';
import { inspectPublishedDaemonPresence } from './controlLiveness';
import { isLoopbackHttpServerUrl } from '@/server/serverUrlClassification';
import { sanitizeServerIdForFilesystem } from '@/server/serverId';
import type { DaemonStartupSource } from '@/daemon/ownership/daemonOwnershipMetadata';
type NormalizedDaemonState = Readonly<{
  pid: number;
  httpPort: number;
  startedAt: number;
  startedWithCliVersion: string;
  startedWithPublicReleaseChannel?: PublicReleaseRingLabel;
  controlToken?: string;
  startupSource?: DaemonStartupSource;
  serviceLabel?: string;
  machineId?: string;
  accountId?: string;
}>;

type StopDaemonOptions = Readonly<{
  stopSessions?: boolean;
  ring?: PublicReleaseRingLabel;
}>;

function matchesDaemonStopRing(state: NormalizedDaemonState, ring?: PublicReleaseRingLabel): boolean {
  const channel = state.startedWithPublicReleaseChannel;
  return ring === undefined || channel === undefined || channel === ring;
}

function parseDaemonStateFromJson(value: unknown): NormalizedDaemonState | null {
  const parsed = DaemonLocallyPersistedStateSchema.safeParse(value);
  if (!parsed.success) return null;
  const data = parsed.data;
  if (typeof data.pid !== 'number' || typeof data.httpPort !== 'number') return null;
  if ('startedAt' in data) {
    return {
      pid: data.pid,
      httpPort: data.httpPort,
      startedAt: data.startedAt,
      startedWithCliVersion: data.startedWithCliVersion,
      startedWithPublicReleaseChannel: data.startedWithPublicReleaseChannel,
      controlToken: typeof data.controlToken === 'string' ? data.controlToken : undefined,
      startupSource: typeof data.startupSource === 'string' ? data.startupSource : undefined,
      serviceLabel: typeof data.serviceLabel === 'string' ? data.serviceLabel : undefined,
      machineId: typeof data.machineId === 'string' ? data.machineId.trim() || undefined : undefined,
      accountId: typeof data.accountId === 'string' ? data.accountId : undefined,
    };
  }
  const startedAt = Date.parse(String(data.startTime ?? ''));
  return {
    pid: data.pid,
    httpPort: data.httpPort,
    startedAt: Number.isFinite(startedAt) ? startedAt : Date.now(),
    startedWithCliVersion: data.startedWithCliVersion,
  };
}

type DaemonStatePathReadResult =
  | Readonly<{ status: 'missing' }>
  | Readonly<{ status: 'invalid' }>
  | Readonly<{ status: 'valid'; state: NormalizedDaemonState }>;

async function pathExistsAsync(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function readDaemonStateEntryFromPath(path: string): Promise<DaemonStatePathReadResult> {
  try {
    const raw = JSON.parse(await readFile(path, 'utf-8'));
    const state = parseDaemonStateFromJson(raw);
    return state ? { status: 'valid', state } : { status: 'invalid' };
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return { status: 'missing' };
    }
    logger.debug(`[multi-daemon] failed to read daemon state: ${path}`, error);
    return { status: 'invalid' };
  }
}

async function readDaemonStateFromPath(path: string): Promise<NormalizedDaemonState | null> {
  const entry = await readDaemonStateEntryFromPath(path);
  return entry.status === 'valid' ? entry.state : null;
}

async function resolveDaemonStateForServer(serverId: string): Promise<Readonly<{
  daemonStatePath: string;
  state: NormalizedDaemonState | null;
  presence: Awaited<ReturnType<typeof inspectPublishedDaemonPresence>> | null;
  invalidPublication?: true;
}>> {
  const candidatePaths = resolveDaemonStateCandidatePaths({
    serverDir: join(configuration.serversDir, serverId),
    preferredRing: configuration.publicReleaseRing,
  });
  const candidateEntries = await Promise.all(
    candidatePaths.map(async (candidatePath) => ({
      candidatePath,
      entry: await readDaemonStateEntryFromPath(candidatePath),
    })),
  );
  let firstReadableState: Readonly<{ daemonStatePath: string; state: NormalizedDaemonState; presence: Awaited<ReturnType<typeof inspectPublishedDaemonPresence>> }> | null = null;

  for (const { candidatePath, entry } of candidateEntries) {
    if (entry.status !== 'valid') {
      continue;
    }
    const { state } = entry;
    const presence = await inspectPublishedDaemonPresence(state);
    if (presence.status === 'running') {
      return {
        daemonStatePath: candidatePath,
        state,
        presence,
      };
    }
    if (!firstReadableState || (firstReadableState.presence.status === 'not_running' && presence.status === 'unverified')) {
      firstReadableState = {
        daemonStatePath: candidatePath,
        state,
        presence,
      };
    }
  }

  return firstReadableState ?? {
    daemonStatePath: candidatePaths[0]!,
    state: null,
    presence: null,
    ...(candidateEntries.some(({ entry }) => entry.status === 'invalid') ? { invalidPublication: true as const } : {}),
  };
}

/** Observe the selected Home's daemon without reclaiming a stale publication. */
export async function readDaemonPresenceForServerId(serverId: string): Promise<DaemonStatusEntry['daemon']['presence']> {
  const { presence, invalidPublication } = await resolveDaemonStateForServer(serverId);
  return presence?.status ?? (invalidPublication ? 'unverified' : 'not_running');
}

/** The daemon state in `serverId`'s lifecycle directory and whether its process is alive; `null` when none. */
export async function readDaemonStateForServerId(serverId: string): Promise<Readonly<{
  running: boolean;
  state: NormalizedDaemonState;
}> | null> {
  const { state, presence } = await resolveDaemonStateForServer(serverId);
  return state ? { running: presence?.status === 'running', state } : null;
}

/**
 * Resolves one profile-scoped daemon control publication without consulting
 * the process-global lifecycle scope. Long-lived explicit-Home consumers use
 * this target to prevent a stack-scoped ambient override from selecting a
 * different Home's daemon.
 */
export async function resolveLiveDaemonControlTargetForServer(serverId: string): Promise<Readonly<{
  pid: number;
  httpPort: number;
  controlToken?: string;
  machineId?: string;
  accountId?: string;
}> | null> {
  const normalizedServerId = String(serverId ?? '').trim();
  if (!normalizedServerId) return null;
  const { state, presence } = await resolveDaemonStateForServer(normalizedServerId);
  if (!state || state.httpPort === 0 || presence?.status !== 'running') return null;
  return {
    pid: state.pid,
    httpPort: state.httpPort,
    ...(state.controlToken ? { controlToken: state.controlToken } : {}),
    ...(state.machineId ? { machineId: state.machineId } : {}),
    ...(state.accountId ? { accountId: state.accountId } : {}),
  };
}

/**
 * The servers directory, rather than the mutable profile registry, is the
 * durable inventory of daemon publications. A removed profile can still own a
 * live daemon, and each release-ring basename is independently reachable
 * until its owner retires it.
 */
async function listPublishedDaemonStatePaths({
  includeStartupLocks = false,
  serversDir = configuration.serversDir,
}: Readonly<{ includeStartupLocks?: boolean; serversDir?: string }> = {}): Promise<readonly string[]> {
  try {
    const entries = await readdir(serversDir, { withFileTypes: true });
    const candidatePaths = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
      .flatMap((serverId) => resolveDaemonStateCandidatePaths({
        serverDir: join(serversDir, serverId),
        preferredRing: configuration.publicReleaseRing,
      }));
    const present = await Promise.all(
      candidatePaths.map(async (path) => {
        if (await pathExistsAsync(path)) return path;
        if (includeStartupLocks && await pathExistsAsync(`${path}.lock`)) return path;
        return null;
      }),
    );
    return present.filter((path): path is string => path !== null);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return [];
    throw error;
  }
}

export async function stopPublishedServicesWithSessions(params: Readonly<{
  happierHomeDir: string;
  labels: ReadonlySet<string>;
  signal?: AbortSignal;
}>): Promise<void> {
  params.signal?.throwIfAborted();
  const { stopPublishedDaemonWithSessions } = await import('@/daemon/controlClient');
  const { serversDir } = resolveCliHomeStoragePaths(params.happierHomeDir);
  for (const statePath of await listPublishedDaemonStatePaths({ serversDir })) {
    params.signal?.throwIfAborted();
    const state = await readDaemonStateFromPath(statePath);
    if (state?.serviceLabel && params.labels.has(state.serviceLabel)
      && resolveDaemonStartupSourceServiceManagedState(state.startupSource, state.serviceLabel) === true) {
      await stopPublishedDaemonWithSessions(state, `${statePath}.lock`, params.signal);
    }
  }
}

function readLoopbackHttpEndpointPort(endpoint: string): number | null {
  if (!isLoopbackHttpServerUrl(endpoint)) return null;
  try {
    const url = new URL(endpoint);
    const port = url.port ? Number(url.port) : 80;
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null;
  } catch {
    return null;
  }
}

/**
 * Resolves a direct daemon Action ingress only when its loopback endpoint is
 * published by one live daemon in this CLI home. A loopback URL alone is not
 * enough: local Account servers retain their explicit-target behavior.
 */
export async function resolveLiveDaemonExternalActionEndpoint(
  endpoint: string,
): Promise<Readonly<{ machineId: string; accountId?: string }> | null> {
  const port = readLoopbackHttpEndpointPort(endpoint);
  if (port === null) return null;

  let statePaths: readonly string[];
  try {
    statePaths = await listPublishedDaemonStatePaths();
  } catch (error) {
    logger.debug('[multi-daemon] failed to enumerate daemon Action endpoints', error);
    return null;
  }

  const targets = new Map<string, Readonly<{ machineId: string; accountId?: string }>>();
  const resolved = await Promise.all(statePaths.map(async (statePath) => {
    const state = await readDaemonStateFromPath(statePath);
    if (!state || state.httpPort !== port || (await inspectPublishedDaemonPresence(state)).status !== 'running') return null;
    if (!state.machineId) return null;
    return { machineId: state.machineId, ...(state.accountId ? { accountId: state.accountId } : {}) };
  }));
  for (const target of resolved) {
    if (target) targets.set(JSON.stringify(target), target);
  }
  return targets.size === 1 ? [...targets.values()][0]! : null;
}

export type DaemonStatusEntry = Readonly<{
  serverId: string;
  name: string;
  serverUrl: string;
  comparableKey: string | null;
  daemonStatePath: string;
  auth?: Readonly<{
    authenticated: boolean;
    credentialState: CredentialReadinessState;
    needsAuth: boolean;
    machineRegistered: boolean;
    machineRegistrationState: MachineRegistrationState;
    machineId: string | null;
    accountId: string | null;
  }>;
  drift?: Readonly<{
    activeComparableKey: string | null;
    matchesActiveRelay: boolean | null;
  }>;
  service: Readonly<{
    installed: boolean;
    running?: boolean;
    platform?: string;
    installedPath?: string;
  }>;
  daemon: Readonly<{
    pid: number | null;
    httpPort: number | null;
    running: boolean;
    presence: Awaited<ReturnType<typeof inspectPublishedDaemonPresence>>['status'];
    staleStateFile: boolean;
  }>;
}>;

function resolveComparableKey(rawUrl: string): string | null {
  const value = String(rawUrl ?? '').trim();
  if (!value) {
    return null;
  }
  try {
    return createServerAddressComparableKey(value);
  } catch {
    return null;
  }
}

function resolveCredentialPathCandidates(serverId: string): Readonly<{ primaryPath: string; legacyPath: string }> {
  const primaryPath = join(configuration.serversDir, serverId, 'access.key');
  const legacyPath = join(configuration.happyHomeDir, 'access.key');
  return { primaryPath, legacyPath };
}

async function readAuthTokenFile(path: string): Promise<Readonly<{ present: boolean; token: string | null }>> {
  let content: string;
  try {
    content = await readFile(path, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
      return { present: false, token: null };
    }
    return { present: true, token: null };
  }
  try {
    const raw = JSON.parse(content);
    const token = typeof raw?.token === 'string' ? raw.token.trim() : '';
    return { present: true, token: token || null };
  } catch {
    return { present: true, token: null };
  }
}

async function readAuthTokenForServerId(serverId: string): Promise<string | null> {
  const { primaryPath, legacyPath } = resolveCredentialPathCandidates(serverId);
  if (serverId !== 'cloud') {
    return (await readAuthTokenFile(primaryPath)).token;
  }
  const [primary, legacy] = await Promise.all([
    readAuthTokenFile(primaryPath),
    readAuthTokenFile(legacyPath),
  ]);
  return primary.present ? primary.token : legacy.token;
}

type ServerServiceInstallation = Readonly<{ installed: boolean; platform?: string; installedPath?: string }>;

/**
 * The background service that serves `serverId` on this computer: its own pinned service, else —
 * for the server this home's persisted selection names — the default-following service, which
 * follows that selection. Any other server has no service unless it has a pinned one.
 */
async function resolveServiceInstallationForServer(
  params: Readonly<{ serverId: string; serverUrl: string; persistedActiveServerId: string }>,
): Promise<ServerServiceInstallation> {
  const [{ resolveDaemonServiceInstallationSnapshotFromEnv }, { selectServingDaemonService }] = await Promise.all([
    import('@/daemon/service/cli'),
    import('@happier-dev/cli-common/systemTasks'),
  ]);
  const readSnapshot = (targetMode: 'pinned' | 'default-following'): ServerServiceInstallation => {
    const snapshot = resolveDaemonServiceInstallationSnapshotFromEnv({
      processEnv: {
        ...process.env,
        HAPPIER_DAEMON_SERVICE_INSTANCE_ID: params.serverId,
        HAPPIER_DAEMON_SERVICE_SERVER_URL: params.serverUrl,
        HAPPIER_DAEMON_SERVICE_TARGET_MODE: targetMode,
      },
    });
    return { installed: snapshot.installed, platform: snapshot.platform, installedPath: snapshot.installedPath };
  };
  const pinned = readSnapshot('pinned');
  const serving = selectServingDaemonService([
    ...(pinned.installed ? [{ targetMode: 'pinned' as const }] : []),
    ...(params.serverId === params.persistedActiveServerId ? [{ targetMode: 'default-following' as const }] : []),
  ]);
  return serving?.targetMode === 'default-following' ? readSnapshot('default-following') : pinned;
}

export async function listDaemonStatusesForAllKnownServers(): Promise<DaemonStatusEntry[]> {
  const settings = await readSettings();
  const persistedServers = settings.servers ?? {};
  const servers: Record<string, { name?: string; serverUrl?: string }> = { ...persistedServers };
  const activeServerId = (configuration.activeServerId ?? '').toString().trim();
  if (activeServerId && !servers[activeServerId]) {
    servers[activeServerId] = {
      name: 'Active Server (current scope)',
      serverUrl: configuration.serverUrl,
    };
  }
  const serverIds = Object.keys(servers);
  const activeComparableKey = resolveComparableKey(configuration.publicServerUrl || configuration.serverUrl);
  // The default-following service follows the persisted selection, never this invocation's `--server`.
  const persistedActiveServerId = sanitizeServerIdForFilesystem(settings.activeServerId ?? 'cloud', 'cloud');
  const activeReadinessPromise = activeServerId
    ? import('@/auth/resolveActiveServerAuthReadiness')
      .then(({ resolveActiveServerAuthReadiness }) => resolveActiveServerAuthReadiness().catch(() => null))
    : Promise.resolve(null);

  return await Promise.all(serverIds.map(async (serverId): Promise<DaemonStatusEntry> => {
    const profile = servers[serverId];
    const name = profile?.name ?? serverId;
    const serverUrl =
      (profile?.serverUrl ?? '').toString().trim() ||
      (serverId === activeServerId ? (configuration.serverUrl ?? '').toString().trim() : '');
    const [{ daemonStatePath, state, presence }, token, { registration, activeReadiness }] = await Promise.all([
      resolveDaemonStateForServer(serverId),
      readAuthTokenForServerId(serverId),
      serverId === activeServerId
        ? activeReadinessPromise.then(async (readiness) => ({
            registration: await readMachineRegistration(serverId),
            activeReadiness: readiness,
          }))
        : readMachineRegistration(serverId).then((reg) => ({
            registration: reg,
            activeReadiness: null,
          })),
    ]);
    const running = presence?.status === 'running';
    const serviceManagedDaemonRunning = running
      && resolveDaemonStartupSourceServiceManagedState(state?.startupSource) === true;
    const staleStateFile = Boolean(state && presence?.status === 'not_running');
    const comparableKey = resolveComparableKey(serverUrl);
    const serviceInstallation = await resolveServiceInstallationForServer({ serverId, serverUrl, persistedActiveServerId });
    const accountId = token ? readAccountIdFromToken(token) : null;
    const machineId = resolveRegisteredMachineId(registration, accountId);
    const credentialState: CredentialReadinessState = token == null
      ? 'missing'
      : serverId === activeServerId && activeReadiness
        ? activeReadiness.credentialState
        : 'unknown';
    const machineRegistrationState: MachineRegistrationState = machineId == null
      ? 'no-local-id'
      : registration.confirmedByServer === true
        ? 'server-confirmed'
        : 'local-only';
    const authenticated = credentialState === 'valid';
    const machineRegistered = machineRegistrationState === 'server-confirmed';
    const needsAuth = !authenticated || !machineRegistered;
    const matchesActiveRelay = activeComparableKey && comparableKey ? activeComparableKey === comparableKey : null;
    return {
      serverId,
      name,
      serverUrl,
      comparableKey,
      daemonStatePath,
      auth: {
        authenticated,
        credentialState,
        needsAuth,
        machineRegistered,
        machineRegistrationState,
        machineId,
        accountId,
      },
      drift: {
        activeComparableKey,
        matchesActiveRelay,
      },
      service: {
        ...serviceInstallation,
        running: serviceInstallation.installed && serviceManagedDaemonRunning,
      },
      daemon: {
        pid: state?.pid ?? null,
        httpPort: state?.httpPort || null,
        running,
        presence: presence?.status ?? 'not_running',
        staleStateFile,
      },
    };
  }));
}

async function waitForProcessDeath(observation: PublishedDaemonOwnerObservation, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!await observation.isPresent()) return true;
    await new Promise((r) => setTimeout(r, 75));
  }
  return !await observation.isPresent();
}

async function requestPublishedDaemonStop(state: NormalizedDaemonState, opts: StopDaemonOptions): Promise<DaemonStopIncompleteError | null> {
  const { DaemonStopIncompleteError, isDaemonStopIncompleteError, throwIfDaemonStopRefused } = await import('./controlClientCore');
  try {
    const timeout = resolveDaemonStopAcknowledgementTimeoutMs();
    const headers = buildDaemonControlHttpHeaders(state.controlToken);

    const response = await fetchWithCredentialRedirectRefusal(`http://127.0.0.1:${state.httpPort}/stop`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        ...(opts.stopSessions ? { stopSessions: true } : {}),
      }),
      signal: AbortSignal.timeout(timeout),
    }, undefined, new Set([DAEMON_CONTROL_TOKEN_HEADER]));
    if (!response.ok) return new DaemonStopIncompleteError({ reason: 'control_client_failure', pid: state.pid });
    await throwIfDaemonStopRefused(await response.json().catch(() => undefined), state.pid);
    return null;
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError) throw error;
    return isDaemonStopIncompleteError(error)
      ? error
      : new DaemonStopIncompleteError({ reason: 'control_client_failure', pid: state.pid });
  }
}

async function assertNoLiveDaemonPublicationAfterStop(
  hiddenPublicationPaths: ReadonlySet<string>,
  ring?: PublicReleaseRingLabel,
): Promise<void> {
  const { DaemonStopIncompleteError, observePublishedDaemonOwner } = await import('@/daemon/controlClient');
  let statePaths: readonly string[];
  try {
    // Re-enumerate through the same durable state owner after every originally
    // observed daemon has stopped. A successor can replace a predecessor's
    // state publication during its graceful shutdown, and this observer must
    // fail closed rather than let logout remove that successor's home.
    statePaths = await listPublishedDaemonStatePaths({ includeStartupLocks: true });
  } catch (error) {
    logger.debug('[multi-daemon] failed to re-enumerate daemon stop targets', error);
    throw new DaemonStopIncompleteError({ reason: 'control_client_failure' });
  }

  const failures = await Promise.all(statePaths.map(async (statePath) => {
    const entry = await readDaemonStateEntryFromPath(statePath);
    if (entry.status !== 'valid') {
      if (entry.status === 'invalid') return new DaemonStopIncompleteError({ reason: 'control_client_failure' });
      const owner = await inspectDaemonLockOwner(`${statePath}.lock`, { unobservablePidIsUnverified: hiddenPublicationPaths.has(statePath) });
      if (owner.status === 'starting') {
        return new DaemonStopIncompleteError({ reason: 'startup_in_progress', pid: owner.pid });
      }
      return null;
    }
    const { state } = entry;
    if (!matchesDaemonStopRing(state, ring)) return null;
    if (await observePublishedDaemonOwner(state, `${statePath}.lock`, { unobservablePidIsUnverified: hiddenPublicationPaths.has(statePath) }).isPresent()) {
      return new DaemonStopIncompleteError({
        reason: 'graceful_stop_unconfirmed',
        pid: state.pid,
      });
    }
    return null;
  }));
  const firstFailure = failures.find((failure) => failure !== null);
  if (firstFailure) throw firstFailure;
}

/** Asks the daemon published at `statePath` to stop and waits until its process is gone. */
async function stopPublishedDaemonAtPath(
  state: NormalizedDaemonState,
  statePath: string,
  opts: StopDaemonOptions,
  waitForDeathMs: number,
): Promise<Readonly<{ incomplete: DaemonStopIncompleteError | null; stopped: boolean; hidden: boolean }>> {
  const { DaemonStopIncompleteError, observePublishedDaemonOwner } = await import('@/daemon/controlClient');
  const observation = observePublishedDaemonOwner(state, `${statePath}.lock`);
  if (!await observation.isPresent()) {
    await observation.reclaimIfDead();
    return { incomplete: null, stopped: false, hidden: false };
  }

  const refusal = await requestPublishedDaemonStop(state, opts);
  if (refusal) return { incomplete: refusal, stopped: false, hidden: false };

  observation.acknowledgeStop();
  if (!await waitForProcessDeath(observation, waitForDeathMs)) {
    return {
      incomplete: new DaemonStopIncompleteError({ reason: 'graceful_stop_unconfirmed', pid: state.pid }),
      stopped: false,
      hidden: false,
    };
  }
  await observation.reclaimIfDead();
  return { incomplete: null, stopped: true, hidden: observation.hasHiddenPid() };
}

/**
 * Stops the daemons that run for one Home, whichever Home this command uses. Running Sessions keep running.
 * Returns whether one was stopped; throws when one that runs can't be stopped.
 */
export async function stopDaemonForServerId(serverId: string): Promise<boolean> {
  const { resolveDaemonStopWaitForDeathTimeoutMs } = await import('@/daemon/controlClientCore');
  let stopped = false;
  for (const statePath of resolveDaemonStateCandidatePaths({
    serverDir: join(configuration.serversDir, serverId),
    preferredRing: configuration.publicReleaseRing,
  })) {
    const state = await readDaemonStateFromPath(statePath);
    if (!state || (await inspectPublishedDaemonPresence(state)).status !== 'running') continue;
    const outcome = await stopPublishedDaemonAtPath(state, statePath, {}, resolveDaemonStopWaitForDeathTimeoutMs() ?? Infinity);
    if (outcome.incomplete) throw outcome.incomplete;
    stopped ||= outcome.stopped;
  }
  return stopped;
}

export type DaemonsStopResult = Readonly<
  | { status: 'not_running' }
  | { status: 'stopped'; stoppedCount: number }
>;

/**
 * Best-effort stop for every durable daemon publication and startup lock in the current home.
 * Safety: does not force-kill processes; uses the daemon control HTTP endpoint.
 * Persistence reclaims proven-dead, unchanged publications; normal shutdown cleanup remains
 * daemon-owned. Exact-owner checks preserve successor publications.
 */
export async function stopAllDaemonsBestEffort(opts: StopDaemonOptions = {}): Promise<DaemonsStopResult> {
  const { DaemonStopIncompleteError } = await import('@/daemon/controlClient');
  let statePaths: readonly string[];
  try {
    statePaths = await listPublishedDaemonStatePaths({ includeStartupLocks: true });
  } catch (error) {
    logger.debug('[multi-daemon] failed to enumerate daemon stop targets', error);
    throw new DaemonStopIncompleteError({ reason: 'control_client_failure' });
  }
  const outcomes = await Promise.all(statePaths.map(async (statePath) => {
    const entry = await readDaemonStateEntryFromPath(statePath);
    if (entry.status !== 'valid') {
      if (entry.status === 'invalid') {
        return { incomplete: new DaemonStopIncompleteError({ reason: 'control_client_failure' }), stopped: false, hidden: false };
      }
      const owner = await inspectDaemonLockOwner(`${statePath}.lock`);
      if (owner.status === 'starting') {
        return { incomplete: new DaemonStopIncompleteError({ reason: 'startup_in_progress', pid: owner.pid }), stopped: false, hidden: false };
      }
      await reclaimDeadDaemonPublication({ stateFile: statePath });
      return { incomplete: null, stopped: false, hidden: false };
    }
    if (!matchesDaemonStopRing(entry.state, opts.ring)) return { incomplete: null, stopped: false, hidden: false };
    return await stopPublishedDaemonAtPath(entry.state, statePath, opts, 2500);
  }));
  let incomplete: DaemonStopIncompleteError | null = null;
  let stoppedCount = 0;
  const hiddenPublicationPaths = new Set<string>();
  for (let index = 0; index < outcomes.length; index += 1) {
    const outcome = outcomes[index]!;
    if (outcome.incomplete) incomplete ??= outcome.incomplete;
    if (outcome.stopped) stoppedCount += 1;
    if (outcome.hidden) hiddenPublicationPaths.add(statePaths[index]!);
  }
  if (incomplete) throw incomplete;
  await assertNoLiveDaemonPublicationAfterStop(hiddenPublicationPaths, opts.ring);
  return stoppedCount > 0 ? { status: 'stopped', stoppedCount } : { status: 'not_running' };
}
