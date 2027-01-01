import { stat } from 'node:fs/promises';
import { loadUndici } from '@/utils/loadUndici';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';

import { DAEMON_CONTROL_TOKEN_HEADER, resolveDaemonControlTimeoutMs } from './controlTokenHeader';

export { DAEMON_CONTROL_TOKEN_HEADER };
export const DAEMON_CONTROL_HOME_PROFILE_HEADER = 'x-happier-home-profile';

// Only this client can report that it never dispatched the request.
export const DAEMON_CONTROL_NOT_SENT_NO_DAEMON = Object.freeze({ status: 'not_sent', reason: 'no_daemon' } as const);

export type DaemonControlRequestOptions = {
  timeoutMs?: number | null;
  signal?: AbortSignal;
  target?: Readonly<{ pid: number; httpPort: number; controlToken?: string }>;
};

type DaemonPostOptions = Omit<DaemonControlRequestOptions, 'target'> & {
  target?: DaemonControlRequestOptions['target'] | null;
  authorityCeiling?: 'account_automation';
  homeProfileId?: string;
  mutation?: boolean;
  allowLocalSessionControl?: true;
  authScope?: 'daemon-control' | 'connected-service-run-materialize';
  authTokenOverride?: string;
  includeFailureDiagnostics?: true;
  reportNoDaemonBeforeDispatch?: true;
  onJsonLine?: (value: unknown) => void;
  accept?: string;
};

type LoadedUndiciAgentCtor = Awaited<ReturnType<typeof loadUndici>>['Agent'];
type LoadedUndiciAgent = InstanceType<LoadedUndiciAgentCtor>;

type DaemonControlDispatcherEntry = Readonly<{
  agentCtor: unknown;
  dispatcher: LoadedUndiciAgent;
}>;

let sharedDaemonControlDispatcher: DaemonControlDispatcherEntry | null = null;

function getSharedDaemonControlDispatcher(Agent: LoadedUndiciAgentCtor): LoadedUndiciAgent {
  if (
    sharedDaemonControlDispatcher
    && sharedDaemonControlDispatcher.agentCtor === Agent
    && !sharedDaemonControlDispatcher.dispatcher.closed
    && !sharedDaemonControlDispatcher.dispatcher.destroyed
  ) {
    return sharedDaemonControlDispatcher.dispatcher;
  }
  const previous = sharedDaemonControlDispatcher?.dispatcher;
  // Use Undici defaults for keep-alive pooling; the containing operation owns the deadline.
  const dispatcher = new Agent({ connect: { timeout: 0 }, headersTimeout: 0, bodyTimeout: 0 });
  sharedDaemonControlDispatcher = { agentCtor: Agent, dispatcher };
  if (previous && !previous.closed && !previous.destroyed) {
    void previous.close().catch(() => undefined);
  }
  return dispatcher;
}

/** A local listener can vanish before connecting or while the response is in flight. */
export function isDaemonControlConnectionLost(code: unknown): boolean {
  return code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'UND_ERR_SOCKET';
}

export async function closeDaemonControlHttpDispatcher(): Promise<void> {
  const entry = sharedDaemonControlDispatcher;
  sharedDaemonControlDispatcher = null;
  if (entry && !entry.dispatcher.closed && !entry.dispatcher.destroyed) {
    await entry.dispatcher.close().catch(() => undefined);
  }
}

type DaemonStateCacheEntry = Readonly<{
  statKey: string;
  reader: unknown;
  state: Readonly<{ pid: number; httpPort: number; controlToken?: string }>;
}>;

let cachedDaemonState: DaemonStateCacheEntry | null = null;

async function readDaemonStateStatKey(stateFilePath: string): Promise<string | null> {
  try {
    const info = await stat(stateFilePath, { bigint: true });
    return `${stateFilePath}\0${info.dev}\0${info.ino}\0${info.mtimeNs}\0${info.ctimeNs}\0${info.size}`;
  } catch {
    return null;
  }
}

export async function resolveDaemonControlState(allowLocalSessionControl?: true): Promise<Readonly<{ pid: number; httpPort: number; controlToken?: string }> | null> {
  const [{ configuration }, persistence] = await Promise.all([
    import('@/configuration'),
    import('@/persistence'),
  ]);
  const reader = persistence.readDaemonState;
  const stateFilePath = configuration.daemonStateFile;
  const statKey = stateFilePath ? await readDaemonStateStatKey(stateFilePath) : null;
  if (
    statKey !== null
    && cachedDaemonState
    && cachedDaemonState.statKey === statKey
    && cachedDaemonState.reader === reader
  ) {
    return cachedDaemonState.state;
  }
  cachedDaemonState = null;
  const state = await reader();
  if (!state?.httpPort) {
    const local = allowLocalSessionControl ? state?.localSessionControl : undefined;
    return state && local ? { pid: state.pid, ...local } : null;
  }
  if (statKey !== null) {
    const postReadStatKey = await readDaemonStateStatKey(stateFilePath);
    if (postReadStatKey === statKey) {
      cachedDaemonState = { statKey, reader, state };
    }
  }
  return state;
}

/** The containing operation owns the deadline, including human approval waits. */
export async function readDaemonControlHttpResponse(params: Readonly<{
  httpPort: number;
  path: string;
  body: unknown;
  headers: Readonly<Record<string, string>>;
  signal?: AbortSignal;
  onJsonLine?: (value: unknown) => void;
}>): Promise<Readonly<{ ok: boolean; status: number; body: string }>> {
  params.signal?.throwIfAborted();
  const [{ Agent, fetch: fetchWithDispatcher }, { fetchWithCredentialRedirectRefusal }] = await Promise.all([
    loadUndici(),
    import('@happier-dev/release-runtime/httpRedirects'),
  ]);
  params.signal?.throwIfAborted();
  const dispatcher = getSharedDaemonControlDispatcher(Agent);
  const options = {
    method: 'POST', headers: params.headers, body: JSON.stringify(params.body),
  };
  // Keep fetch and its dispatcher on the same Undici ABI. The guest's native
  // fetch may use a newer handler contract than the bundled package.
  Object.assign(options, { dispatcher, ...(params.signal ? { signal: params.signal } : {}) });
  const response = await fetchWithCredentialRedirectRefusal(
    `http://127.0.0.1:${params.httpPort}${params.path}`, options,
    // This boundary sends URL strings and JSON strings; Undici returns the standard Fetch response.
    fetchWithDispatcher as unknown as typeof fetch,
    new Set([DAEMON_CONTROL_TOKEN_HEADER]),
  );
  if (!params.onJsonLine || !response.ok || response.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/x-ndjson' || !response.body) {
    return { ok: response.ok, status: response.status, body: await response.text() };
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = '';
  let lastLine = '';
  const consumeLine = (line: string) => {
    if (!line.trim()) return;
    let value: unknown;
    try { value = JSON.parse(line); }
    catch { throw new Error('Invalid daemon control progress'); }
    params.onJsonLine!(value);
    lastLine = line;
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffered += done ? decoder.decode() : decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffered.indexOf('\n')) !== -1) {
        consumeLine(buffered.slice(0, newline));
        buffered = buffered.slice(newline + 1);
      }
      if (done) break;
    }
    consumeLine(buffered);
    return { ok: response.ok, status: response.status, body: lastLine };
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally { reader.releaseLock(); }
}

function positiveTimeout(raw: string | number | undefined, fallback: number, max: number): number {
  const parsed = typeof raw === 'number' ? raw : raw?.trim() ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) ? Math.min(max, Math.max(100, Math.trunc(parsed))) : fallback;
}

export function resolveDaemonPingTimeoutMs(): number {
  return positiveTimeout(process.env.HAPPIER_DAEMON_PING_TIMEOUT_MS, 3_000, 300_000);
}

export function resolveDaemonStopAcknowledgementTimeoutMs(
  options: Readonly<{ stopSessions?: boolean; logout?: boolean }>,
): number | null {
  // Session stop and logout finish requested work before acknowledging shutdown.
  if (options.stopSessions || options.logout) return null;
  const raw = process.env.HAPPIER_DAEMON_HTTP_TIMEOUT;
  const parsed = typeof raw === 'string' ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 10_000;
}

async function resolveTimeout(path: string, options: Pick<DaemonControlRequestOptions, 'timeoutMs'>): Promise<number | null> {
  if (options.timeoutMs === null) return null;
  if (options.timeoutMs !== undefined) {
    // An explicit deadline belongs to the containing caller, not this phase.
    return Math.max(0, Math.trunc(options.timeoutMs));
  }
  // Runner exit and terminal retirement belong to the daemon Stop lifecycle.
  // Explicit caller deadlines and cancellation still apply.
  if (path === '/stop-session' || path === '/stop') return null;
  // Catalog preparation follows its request lifetime. A loaded daemon may
  // take longer than the generic control wait without being unavailable.
  if (path === '/plugins/catalog/read') return null;
  // Source reconciliation may await current Account rules and Home reads.
  // Its operation lifetime, not the generic control wait, bounds completion.
  if (path === '/session-activity-changed') return null;
  // Turn marker custody must settle before the runner publishes its Turn.
  // The Session/caller lifetime owns this write, not the generic control wait.
  if (path === '/connected-service-turn-lifecycle') return null;
  // Applied Account/currentness reads serve the containing Session or Run
  // operation. A generic control wait is not evidence of retired authority.
  if (path === '/connected-service-run/applied-parent-selection'
    || path === '/connected-service-run/generation-current') return null;
  const env = sessionProcessEnvironment();
  if (path === '/spawn-session') {
    const { DEFAULT_SESSION_WEBHOOK_TIMEOUT_MS } = await import('@happier-dev/protocol/sessions/creation/sessionSpawnBudget');
    const raw = env.HAPPIER_DAEMON_SPAWN_HTTP_TIMEOUT;
    return positiveTimeout(raw?.trim() ? raw : env.HAPPIER_DAEMON_HTTP_TIMEOUT, DEFAULT_SESSION_WEBHOOK_TIMEOUT_MS, 300_000);
  }
  return resolveDaemonControlTimeoutMs(env);
}

async function logControlError(message: string): Promise<void> {
  const [{ logger }, { sanitizeConnectedServiceDiagnosticString }] = await Promise.all([
    import('@/ui/logger'),
    import('./connectedServices/runtimeAuth/sanitizeConnectedServiceDiagnosticString'),
  ]);
  logger.debug(`[CONTROL CLIENT] ${sanitizeConnectedServiceDiagnosticString(message)}`);
}

// HTTP JSON is an untyped external boundary. Existing control callers validate
// their own domain responses; new callers must do the same before consuming it.
export async function daemonPost(path: string, body?: unknown, options: DaemonPostOptions = {}): Promise<any> {
  const state = options.target === undefined ? await resolveDaemonControlState(options.allowLocalSessionControl) : options.target;
  if (!state?.httpPort) {
    const error = 'No daemon running, no state file found';
    await logControlError(error);
    if (options.reportNoDaemonBeforeDispatch) return DAEMON_CONTROL_NOT_SENT_NO_DAEMON;
    return { error, ...(options.includeFailureDiagnostics ? { errorCode: 'daemon_unavailable' } : {}) };
  }
  let requestIssued = false;
  let cancelDeadline: (() => void) | undefined;
  try {
    const timeout = await resolveTimeout(path, options);
    const authToken = options.authTokenOverride ?? (options.authScope === 'connected-service-run-materialize'
      ? (await import('./connectedServices/runs/capabilityToken')).deriveConnectedServiceRunMaterializeToken(state.controlToken)
      : state.controlToken);
    // Native Node timers cannot represent delays beyond signed-32 milliseconds.
    // Chunk the timer through the shared owner without shortening the deadline.
    const longDeadline = timeout !== null && timeout > 2_147_483_647 ? new AbortController() : null;
    if (longDeadline && timeout !== null) {
      const { armDeadlineTimer } = await import('@happier-dev/protocol/common/deadlineTimer');
      cancelDeadline = armDeadlineTimer(Date.now() + timeout, () => longDeadline.abort(new DOMException('Timed out', 'TimeoutError')), { unref: true });
    }
    const timeoutSignal = longDeadline?.signal ?? (timeout === null ? null : AbortSignal.timeout(timeout));
    const signal = options.signal && timeoutSignal ? AbortSignal.any([options.signal, timeoutSignal]) : options.signal ?? timeoutSignal ?? undefined;
    signal?.throwIfAborted();
    const authorityHeaders: Record<string, string> = options.authorityCeiling
      ? { [(await import('@happier-dev/protocol/actions/invocationAuthority')).AUTHORITY_CEILING_HEADER_V1]: options.authorityCeiling }
      : {};
    requestIssued = true;
    const response = await readDaemonControlHttpResponse({ httpPort: state.httpPort, path, body: body || {}, headers: {
        ...buildDaemonControlHttpHeaders(authToken),
        ...authorityHeaders,
        ...(options.homeProfileId !== undefined ? { [DAEMON_CONTROL_HOME_PROFILE_HEADER]: options.homeProfileId } : {}),
        ...(options.onJsonLine ? { Accept: 'application/x-ndjson' } : options.accept ? { Accept: options.accept } : {}),
      },
      ...(signal ? { signal } : {}),
      ...(options.onJsonLine ? { onJsonLine: options.onJsonLine } : {}),
    });
    if (!response.ok && (!options.target || cachedDaemonState?.state.httpPort === state.httpPort)) {
      cachedDaemonState = null;
    }
    const raw = response.body;
    let parsed: unknown = null;
    if (raw.trim()) {
      try { parsed = JSON.parse(raw); } catch { parsed = raw; }
    }
    if (response.ok) return parsed ?? {};
    const object = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
    const diagnostic = options.includeFailureDiagnostics ? { httpStatus: response.status } : {};
    if (object && typeof object.success === 'boolean') return { ...object, ...diagnostic };
    if (object?.ok === false && typeof object.code === 'string' && typeof object.message === 'string') {
      return { ...object, ...diagnostic };
    }
    const errorCode = typeof object?.errorCode === 'string' ? object.errorCode : undefined;
    const detail = typeof object?.error === 'string' ? object.error : typeof object?.message === 'string' ? object.message : undefined;
    const suffix = [errorCode, detail].filter(Boolean).join(': ');
    const error = `Request failed: ${path}, HTTP ${response.status}${suffix ? ` (${suffix})` : ''}`;
    await logControlError(error);
    return { error, errorCode, response: parsed, ...diagnostic };
  } catch (cause) {
    if (!options.target || cachedDaemonState?.state.httpPort === state.httpPort) {
      cachedDaemonState = null;
    }
    const { CredentialRequestRedirectError } = await import('@happier-dev/release-runtime/httpRedirects');
    if (cause instanceof CredentialRequestRedirectError) {
      return { error: cause.message, errorCode: cause.code, retryable: cause.retryable, status: cause.status };
    }
    const {
      classifyActionTransportFailure,
      isNetworkConnectionErrorCode,
      isProvenPreDispatchConnectionFailure,
      readNormalizedConnectionErrorCode,
    } = await import('@/api/client/classifyServerEndpointError');
    const connectionCode = readNormalizedConnectionErrorCode(cause);
    // Undici reports every transport failure as `fetch failed`; only the code names the reason.
    const error = `Request failed: ${path}, ${cause instanceof Error ? cause.message : 'Unknown error'}${connectionCode ? ` (${connectionCode})` : ''}`;
    await logControlError(error);
    if (options.reportNoDaemonBeforeDispatch && isProvenPreDispatchConnectionFailure(cause)) {
      return DAEMON_CONTROL_NOT_SENT_NO_DAEMON;
    }
    const failure = classifyActionTransportFailure(cause, {
      mutation: options.mutation === true, requestIssued,
      cancelled: options.signal?.aborted === true,
    });
    const transportErrorCode = isNetworkConnectionErrorCode(connectionCode) ? connectionCode : failure;
    return { error, ...(failure && failure !== 'network' ? { errorCode: failure } : {}),
      ...(options.includeFailureDiagnostics && transportErrorCode ? { transportErrorCode } : {}),
    };
  } finally {
    cancelDeadline?.();
  }
}

export function buildDaemonControlHttpHeaders(
  controlToken?: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (controlToken) {
    headers[DAEMON_CONTROL_TOKEN_HEADER] = controlToken;
  }
  return headers;
}
