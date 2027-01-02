import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import type { SessionInputMachineTargetV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { fetchSessionById, fetchSessionListPage, type RawCompactSessionListRow, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { reportPendingSessionActivationFailure } from '@/api/session/pendingActivationTransport';
import type { AdmittedRequesterSessionBootstrap, RequesterSessionCredentialBinding, RequesterSessionRuntimeContext,
  ResolveRequesterSessionRuntimeContext, ReleaseRequesterSessionRuntimeContext, RequesterSessionRecoveryRefusal,
  RequesterPendingSessionBootstrapRecovery } from '../sessionEncryption/requesterSessionCredentials';
import { retainRequesterSessionRuntimeContext } from '../sessionEncryption/requesterSessionRuntimeContextLifetime';
import type { CurrentMachineExecutionOriginContext } from '@/api/machine/resolveCurrentMachineExecutionOriginContext';
import { activatePendingInactiveSession, assertPendingActivationReceiptApplied, type AwaitSourceHandoff, type PendingInactiveSessionActivationRejected, type PendingInactiveSessionActivationResult, type PendingSessionResumePort } from './activatePendingInactiveSession';
import { logger } from '@/utils/logger';

export type PendingSessionActivationInput = Readonly<{
  sessionId: string;
  requestId: string;
  pendingVersion: number;
  source: 'live' | 'changes' | 'scan';
  target?: SessionInputMachineTargetV1;
  requestedAt?: number;
}>;

/** Live hints and reconnect scans share exact requester recovery and failure settlement. */
export async function activateRequesterPendingSession(params: Readonly<{
  machineId: string;
  binding: Pick<RequesterSessionCredentialBinding, 'sessionId' | 'attribution'>;
  hint?: PendingSessionActivationInput;
  pendingBootstrap?: RequesterPendingSessionBootstrapRecovery;
  signal?: AbortSignal;
  homeReadConnection?: HomeReadConnection;
  resolveRequesterSessionRuntimeContext: ResolveRequesterSessionRuntimeContext;
  releaseRequesterSessionRuntimeContext: ReleaseRequesterSessionRuntimeContext;
  resolveCurrentMachineExecutionOriginContext(): Promise<CurrentMachineExecutionOriginContext | null>;
  onActivationRejected?: (event: PendingInactiveSessionActivationRejected) => Promise<void>;
  spawnSessionForInternalResume: PendingSessionResumePort;
  awaitSourceHandoff?: AwaitSourceHandoff;
  waitForStartupAgentIsolation?: () => Promise<boolean>;
  retryAfterEndpointPublication?: Promise<boolean>;
}>): Promise<PendingInactiveSessionActivationResult | Readonly<{ status: 'requester-sign-in-unavailable' }>> {
  const { binding, hint } = params;
  const stale = { status: 'not-needed', reason: 'authorization-stale' } as const;
  if (binding.attribution.machineId !== params.machineId) return stale;
  const handoff = await params.awaitSourceHandoff?.(binding.sessionId);
  if (handoff === 'aborted' || handoff === 'unavailable') {
    const result = { status: 'not-needed', reason: 'spawn-retryable' } as const;
    if (hint?.source === 'changes') assertPendingActivationReceiptApplied(result);
    return result;
  }
  const activate = async (context: RequesterSessionRuntimeContext): Promise<PendingInactiveSessionActivationResult> => {
    const { bootstrap } = context;
    const readHome = <T>(read: () => Promise<T>) => exchangeAfterHomeReconnect(params.homeReadConnection, params.signal, read);
    const isCurrent = () => readHome(() => context.isCurrent(params.signal));
    if (!await isCurrent()) return stale;
    const current = await readHome(() => readRequesterPendingSessionActivation({ sessionId: binding.sessionId, bootstrap, signal: params.signal,
      resolveCurrentMachineExecutionOriginContext: params.resolveCurrentMachineExecutionOriginContext }));
    if (!await isCurrent() || !current || hint && (hint.requestId !== current.requestId
      || hint.requestedAt !== undefined && hint.requestedAt !== current.requestedAt)) return stale;
    const result = await activatePendingInactiveSession({ credentials: bootstrap.credentials,
      machineId: params.machineId, sessionId: current.sessionId, requestId: current.requestId,
      pendingVersion: hint?.pendingVersion ?? current.pendingVersion, requester: bootstrap, signal: params.signal,
      waitForStartupAgentIsolation: params.waitForStartupAgentIsolation,
      retryAfterEndpointPublication: params.retryAfterEndpointPublication,
      expectedTarget: current.target,
      resolveCurrentMachineExecutionOriginContext: params.resolveCurrentMachineExecutionOriginContext,
      onActivationRejected: params.onActivationRejected,
      spawnSessionForInternalResume: (options, pendingActivation) => params.spawnSessionForInternalResume({ ...options, requesterSessionBootstrap: bootstrap,
        requesterSessionRuntimeContext: context }, pendingActivation) }, current.session);
    if (hint?.source === 'changes') assertPendingActivationReceiptApplied(result);
    if (result.status === 'rejected') logger.warn('[DAEMON RUN] Requester Pending activation rejected; custody retained', {
      sessionId: current.sessionId, requestId: current.requestId, reason: result.reason, failureDetails: result.failureDetails,
    });
    return result;
  };
  let signInUnavailable = false;
  const context = await params.resolveRequesterSessionRuntimeContext(binding.sessionId, binding.attribution, params.signal,
    async refusal => {
      if (refusal.sessionId !== binding.sessionId) return;
      const settlement = await settleRequesterPendingSessionPreparationRefusal({ refusal, hint, onActivationRejected: params.onActivationRejected });
      signInUnavailable = settlement === 'requester-sign-in-unavailable';
    }, params.pendingBootstrap, undefined, params.homeReadConnection);
  if (!context) return signInUnavailable ? { status: 'requester-sign-in-unavailable' } : stale;
  // Failure settlement uses the same admitted requester even when no runner took custody.
  const releaseOperation = retainRequesterSessionRuntimeContext(context);
  try { return await activate(context); }
  finally {
    releaseOperation();
    await params.releaseRequesterSessionRuntimeContext(context);
  }
}

/** Every cold requester recovery settles an existing Pending refusal through its original owner. */
export async function settleRequesterPendingSessionPreparationRefusal(params: Readonly<{
  refusal: RequesterSessionRecoveryRefusal;
  hint?: PendingSessionActivationInput;
  onActivationRejected?: (event: PendingInactiveSessionActivationRejected) => Promise<void>;
}>): Promise<'requester-sign-in-unavailable' | void> {
  const { refusal, hint } = params;
  return await runWithServerHttpBaseUrl(refusal.serverHttpBaseUrl, async (): Promise<'requester-sign-in-unavailable' | void> => {
    let authorization: Pick<PendingSessionActivationInput, 'requestId' | 'requestedAt'> | undefined;
    let didFail: boolean | null = null;
    try {
      // A stamped hint needs no executable admission to report failure.
      // Reconnect recovery can read the stamp through the retained bearer.
      authorization = hint?.requestedAt !== undefined ? hint
        : (await fetchSessionById({ reason: 'session-control', token: refusal.credentials.token,
          sessionId: refusal.sessionId, serverUrl: refusal.serverHttpBaseUrl, ...(refusal.signal ? { signal: refusal.signal } : {}) }))?.pendingActivationAuthorization;
      if (refusal.signal?.aborted || !authorization || authorization.requestedAt === undefined) return;
      ({ didFail } = await reportPendingSessionActivationFailure({ token: refusal.credentials.token,
        sessionId: refusal.sessionId, requestId: authorization.requestId, requestedAt: authorization.requestedAt,
        failureCode: 'runtime_start_failed', failureDetails: { reason: 'identity-unavailable' } }));
    } catch (error) {
      if (classifyServerEndpointError(error).statusCode === 401) return 'requester-sign-in-unavailable';
      throw error;
    } finally {
      if (authorization) logger.infoFile('[DAEMON RUN] Requester Pending preparation refused', {
        sessionId: refusal.sessionId, requestId: authorization.requestId, code: 'session_input_target_unavailable', didFail,
      });
    }
    if (didFail) await params.onActivationRejected?.({ sessionId: refusal.sessionId,
      reason: 'identity-unavailable', requester: refusal.attribution });
  });
}

/** A protected local ref identifies the read; only fresh requester Home facts authorize recovery. */
export async function readRequesterPendingSessionActivation(params: Readonly<{
  sessionId: string; bootstrap: AdmittedRequesterSessionBootstrap; signal?: AbortSignal;
  resolveCurrentMachineExecutionOriginContext(): Promise<CurrentMachineExecutionOriginContext | null>;
}>): Promise<(PendingSessionActivationInput & Readonly<{ session: RawSessionRecord }>) | null> {
  const { bootstrap, sessionId } = params;
  const origin = await params.resolveCurrentMachineExecutionOriginContext();
  if (!origin || origin.machineId !== bootstrap.attribution.machineId
    || bootstrap.getBoundSessionId() !== sessionId || !await bootstrap.isCurrent()) return null;
  const session = await runWithServerHttpBaseUrl(bootstrap.serverHttpBaseUrl,
    () => fetchSessionById({ reason: 'session-control', token: bootstrap.credentials.token, sessionId, serverUrl: bootstrap.serverHttpBaseUrl,
      waitForRateLimit: params.signal }));
  const authorization = session?.pendingActivationAuthorization;
  const target = authorization?.admittedTarget;
  const attribution = bootstrap.attribution;
  if (!session || session.id !== sessionId || !isOwnedSessionForPendingActivation(session)
    || authorization?.status !== 'waiting' || !target || target.sessionId !== sessionId
    || target.homeId !== origin.serverIdentityId || target.accountId !== attribution.accountId
    || target.machineId !== attribution.machineId || target.installationId !== attribution.installationId
    || !await bootstrap.isCurrent()) return null;
  const finalOrigin = await params.resolveCurrentMachineExecutionOriginContext();
  if (finalOrigin?.serverIdentityId !== target.homeId || finalOrigin.machineId !== target.machineId) return null;
  return { sessionId, target, requestId: authorization.requestId, requestedAt: authorization.requestedAt,
    pendingVersion: session.pendingVersion ?? 0, source: 'scan', session };
}

/**
 * Owner-only pending-activation eligibility through the canonical access projection.
 * Valid current effectiveAccess wins. Released share fallback only when absent.
 * Malformed current projection fails closed, so Team/Group-only recipients never activate.
 */
function isOwnedSessionForPendingActivation(
  session: Readonly<{
    effectiveAccess?: unknown;
    share?: unknown;
    metadataLayoutVersion?: unknown;
  }>,
): boolean {
  return readSessionAccessProjectionRoleV1(session) === 'owner';
}

type PendingActivationRow = Pick<RawCompactSessionListRow,
  'id' | 'effectiveAccess' | 'share' | 'pendingActivationAuthorization' | 'pendingVersion'>
  & Partial<Pick<RawCompactSessionListRow, 'metadataLayoutVersion'>>;

/** The start an owned Session's message still waits for. */
export function readOwnedWaitingActivation(session: PendingActivationRow): PendingSessionActivationInput | null {
  const authorization = session.pendingActivationAuthorization;
  if (authorization?.status !== 'waiting' || !isOwnedSessionForPendingActivation(session)) return null;
  return { sessionId: session.id, requestId: authorization.requestId, pendingVersion: session.pendingVersion ?? 0, source: 'scan' };
}

type ReadPendingActivationPage = (input: Parameters<typeof fetchSessionListPage>[0]) => Promise<Readonly<{
  sessions: readonly PendingActivationRow[];
  nextCursor: string | null;
  hasNext: boolean;
}>>;

export async function recoverPendingSessionActivations(params: Readonly<{
  token: string;
  activate: (input: PendingSessionActivationInput) => Promise<void>;
  warn: (message: string, input: PendingSessionActivationInput, error: unknown) => void;
  fetchSessionsPage?: ReadPendingActivationPage;
  signal?: AbortSignal;
}>): Promise<void> {
  const fetchPage = params.fetchSessionsPage ?? fetchSessionListPage;
  let cursor: string | undefined;
  const seenCursors = new Set<string>();
  const recoveries: Promise<void>[] = [];
  try {
    while (true) {
      params.signal?.throwIfAborted();
      const page = await fetchPage({
        token: params.token,
        limit: 200,
        pendingActivation: 'waiting',
        ...(cursor ? { cursor } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
      });
      for (const session of page.sessions) {
        params.signal?.throwIfAborted();
        const input = readOwnedWaitingActivation(session);
        if (!input) continue;
        // One Session's startup does not hold discovery of another Session.
        recoveries.push(params.activate(input).catch(error => {
          params.warn('Pending session activation reconnect item failed; waiting custody retained', input, error);
        }));
      }
      if (!page.hasNext || !page.nextCursor || seenCursors.has(page.nextCursor)) break;
      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
  } finally {
    await Promise.all(recoveries);
  }
}

export function createPendingSessionActivationRecovery(params: Readonly<{
  token: string;
  activate: (input: PendingSessionActivationInput, retryAfterEndpointPublication?: Promise<boolean>) => Promise<void>;
  warn: (message: string, input: PendingSessionActivationInput, error: unknown) => void;
  fetchSessionsPage?: ReadPendingActivationPage;
  signal?: AbortSignal;
  /** Host composition discovers protected refs and admitted installation-sealed Pending birth. */
  recoverRequesterSessions?: (retryAfterEndpointPublication?: Promise<boolean>) => Promise<void>;
}>): Readonly<{
  activateHint: (input: PendingSessionActivationInput) => Promise<void>;
  recoverAfterConnect: (retryAfterEndpointPublication?: Promise<boolean>) => Promise<void>;
}> {
  return {
    activateHint: params.activate,
    recoverAfterConnect: async retryAfterEndpointPublication => {
      await Promise.all([
        recoverPendingSessionActivations({ ...params,
          activate: input => params.activate(input, retryAfterEndpointPublication) }),
        params.recoverRequesterSessions?.(retryAfterEndpointPublication),
      ]);
    },
  };
}
