import { isAxiosError } from 'axios';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { bindRestrictedSessionSocketSigningPathV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { readSpawnSessionRefusalCode } from '@happier-dev/protocol/spawnSession';
import { resolvePermissionPrivilegeOrdinal } from '@happier-dev/protocol/actions/permissionPrivilege';
import type { SessionInputMachineTargetV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import {
  isPendingActivationTeamModelFailureReasonV1,
  type PendingActivationFailureDetailsV1,
} from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import { teamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';

import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { readHomeRefusalCode, readHttpStatus } from '@/api/client/httpStatusError';
import { readAxiosResponseErrorCode } from '@/api/client/readAxiosResponseErrorCode';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { reportPendingSessionActivationFailure } from '@/api/session/pendingActivationTransport';
import { listPendingQueueV2DeliveryStatusesFromServer } from '@/api/session/pendingQueueV2Transport';
import { fetchRestrictedSessionAttachDetail } from '@/session/transport/http/sessionsHttp';
import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';
import { SPAWN_SESSION_ERROR_CODES, type SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { logger } from '@/ui/logger';

import type { DeviceLocalSecretStorage } from '../deviceLocalSecretStorage';
import { buildSpawnSessionOptionsFromRespawnDescriptorV1 } from '../processSupervision/sessionRunnerRespawnDescriptor';
import { forgetStoppedScopedSession, listStoppedScopedSessions, readKeptScopedSession, readKeptScopedSessionConnectedServices, type StoppedScopedSession } from '../sessionRegistry';
import { readScopedSessionHomeAuthority } from '../spawn/scopedSessionHomeCalls';
import { answeredSinceMove } from './moveRecap';
import { readKeptStartRole } from './scopedSessionRole';
import { renewScopedSessionSignIn } from './scopedSessionSignIn';
import { classifyPendingActivationSpawnResult, type AwaitSourceHandoff, type PendingSessionResumePort } from './activatePendingInactiveSession';

type ScopedSessionHost = Readonly<{
  token: string;
  /** The Home this Machine is connected to, and this Machine there. */
  serverId: string;
  machineId: string;
  serverHttpBaseUrl: string;
  signal?: AbortSignal;
}>;
type ScopedReopenHost = ScopedSessionHost & Readonly<{
  deviceLocalSecretStorage?: DeviceLocalSecretStorage;
  spawnSession: PendingSessionResumePort;
  settleMessageSends?: (sessionId: string) => Promise<boolean>;
  awaitSourceHandoff?: AwaitSourceHandoff;
  /** Settles once this Machine's endpoint is acknowledged; a start refused before that is tried once more. */
  retryAfterEndpointPublication?: Promise<boolean>;
  /** Tells the Home, as this Machine itself, that it can't start this Session any more. */
  refuseStart?: (sessionId: string, request?: ScopedReopenRequest) => Promise<void>;
}>;

/** What the Home asked for: it checked the person's access when it accepted their request. */
export type ScopedReopenRequest = Readonly<{ requestId: string; requestedAt: number }>;

type ReopenInput = ScopedReopenRequest & Readonly<{ activation?: true; accessRefused?: true }>;

type DetailProof = () => Promise<Readonly<Record<string, string>> | null>;

type UntakenMessageScope = Readonly<{ kind: 'returned' }> | Readonly<{ kind: 'ended'; startedFor?: ScopedReopenRequest }>;

// False means the opener found no work; a contender may have newer evidence or a different request.
const reopening = new Map<string, Promise<boolean>>();

/**
 * Reopens a stopped scoped Session for the person it belongs to, when their Home asks this Machine to. The Machine
 * holds no sign-in of theirs: it runs again on the start the Home signed, in the same Agent conversation.
 * The start owner waits for a runner that is ending and leaves a living one alone.
 * Returns false when this Machine keeps no such Session for them.
 */
export async function reopenScopedSessionAtHomeRequest(host: ScopedReopenHost, input: Readonly<{
  target: SessionInputMachineTargetV1;
  request: ScopedReopenRequest;
}>): Promise<boolean> {
  const { target, request } = input;
  const stopped = await readKeptScopedSession(target.sessionId);
  const attribution = stopped?.scopedSessionRequester.attribution;
  if (!stopped || attribution?.serverId !== target.homeId || attribution.accountId !== target.accountId
    || attribution.machineId !== target.machineId || attribution.installationId !== target.installationId) return false;
  await reopenOnce(host, stopped, async (detailProof, _authority, waitedForHandoff) => {
    // A direct send can publish this hint before it finishes starting its Session with the sign-in it brought.
    const waitedForSend = await host.settleMessageSends?.(target.sessionId);
    if (!waitedForHandoff && !waitedForSend) return { ...request, activation: true };
    const waiting = await readWaitingRequest(host, stopped, detailProof).catch((error: unknown) => {
      if (isKeptSignatureRefused(error)) return 'no_access' as const;
      throw error;
    });
    if (waiting === 'no_access') return { ...request, activation: true, accessRefused: true };
    return waiting?.requestId === request.requestId && waiting.requestedAt === request.requestedAt ? waiting : null;
  }, { hintedRequest: request });
  return true;
}

/** After this Machine was away, reads which of its stopped scoped Sessions still have a request waiting at the Home. */
export async function reopenWaitingScopedSessions(host: ScopedReopenHost): Promise<void> {
  for (const stopped of await listStoppedScopedSessions()) {
    if (stopped.scopedSessionRequester.attribution.machineId !== host.machineId) continue;
    await reopenOnce(host, stopped, async (detailProof, authority) => {
      await host.settleMessageSends?.(stopped.sessionId);
      return await readWaitingRequest(host, stopped, detailProof, { authority, scope: { kind: 'returned' } });
    });
  }
}

/**
 * This Session's process ended here by itself. A message sent while it still ran asked for no start, so a message that
 * still waits counts as well. One the process was already started for does not: it would only end the next one the same way.
 */
export async function reopenEndedScopedSession(host: ScopedReopenHost, sessionId: string, startedFor?: ScopedReopenRequest): Promise<void> {
  const stopped = (await listStoppedScopedSessions()).find(session => session.sessionId === sessionId);
  if (stopped?.scopedSessionRequester.attribution.machineId !== host.machineId) return;
  await reopenOnce(host, stopped, (detailProof, authority) => readWaitingRequest(host, stopped, detailProof,
    { authority, scope: { kind: 'ended', startedFor } }), { logEmptyExit: true });
}

/** This Machine starts the Session no more, or not for `onlyRequest`: a message that still waits for its start says so, and can be sent again. */
export async function reportScopedSessionGivenUp(host: ScopedSessionHost, sessionId: string,
  onlyRequest?: Readonly<{ requestId: string; requestedAt?: number }>): Promise<void> {
  const stopped = await readKeptScopedSession(sessionId);
  if (stopped?.scopedSessionRequester.attribution.machineId !== host.machineId) return;
  await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, async () => {
    const signed = await readScopedSessionHomeAuthority(host, stopped.scopedSessionRequester);
    if (!signed) return;
    const { authority } = signed;
    const request = await readWaitingRequest(host, stopped, () => readDetailProof(authority, sessionId));
    if (request && request !== 'no_access' && (!onlyRequest || request.requestId === onlyRequest.requestId && request.requestedAt === onlyRequest.requestedAt)) {
      await reportFailedStart(host, authority, sessionId, request, { reason: 'ineligible' });
    }
  });
}

/** Starts the accepted provider binding for a Session's waiting input. */
export async function openScopedSessionProviderBinding<T>(
  host: ScopedSessionHost, reopen: NonNullable<SpawnSessionOptions['scopedSessionReopen']>, open: () => Promise<T>,
): Promise<T> {
  try {
    return await open();
  } catch (error) {
    const code = error instanceof SessionTeamCredentialBindingRejectedError ? teamCredentialRefusalCodeV1(error.reason)
      : error instanceof SessionTeamCredentialLaunchUnavailableError
        ? error.code === 'team_credential_provider_selection_not_current' || error.code === 'resource_forbidden'
          ? 'team_credential_provider_binding_unavailable'
          : error.code
        : null;
    if (isPendingActivationTeamModelFailureReasonV1(code)) {
      const { sessionId, requestedAt, waitingMessageId, requester } = reopen;
      await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, async () => {
        const signed = await readScopedSessionHomeAuthority(host, requester);
        if (!signed) return;
        // The runner can fail after spawn succeeds. Settle the same request before returning its refusal.
        await reportFailedStart(host, signed.authority, sessionId, { requestId: waitingMessageId, requestedAt }, {
          reason: 'spawn-rejected', spawnErrorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_VALIDATION_FAILED, runtimeReason: code,
        });
      }).catch(reportError => logger.warn('[DAEMON RUN] A scoped Session Team model refusal could not be reported', {
        sessionId, error: serializeAxiosErrorForLog(reportError),
      }));
    }
    throw error;
  }
}

type ScopedSessionAuthority = NonNullable<Awaited<ReturnType<typeof readScopedSessionHomeAuthority>>>['authority'];

export const readDetailProof = (authority: ScopedSessionAuthority, sessionId: string) =>
  authority.authorizeRequest({ method: 'GET', path: `/v2/sessions/${encodeURIComponent(sessionId)}` });

async function readAnsweredSinceMove(host: ScopedSessionHost, authority: ScopedSessionAuthority, sessionId: string, atSeq: number): Promise<boolean> {
  const proof = await authority.authorizeRequest({ method: 'GET', path: bindRestrictedSessionSocketSigningPathV1(sessionId) });
  if (!proof) return true;
  return await answeredSinceMove({ sessionId, atSeq, token: host.token, headers: { ...proof, Authorization: `Bearer ${host.token}` } });
}

/** The person reads the reason beside their waiting message. */
async function reportFailedStart(host: ScopedSessionHost, authority: ScopedSessionAuthority, sessionId: string, request: ScopedReopenRequest,
  failureDetails: PendingActivationFailureDetailsV1): Promise<boolean> {
  const headers = await authority.authorizeRequest({ method: 'GET', path: bindRestrictedSessionSocketSigningPathV1(sessionId) });
  if (!headers) return false;
  const { didFail } = await reportPendingSessionActivationFailure({ token: host.token, authorizationHeaders: headers, sessionId,
    requestId: request.requestId, requestedAt: request.requestedAt, failureCode: 'runtime_start_failed', failureDetails });
  return didFail;
}

/**
 * Reads the Session from the Home as this Machine's own. Without access nothing runs, but the owner can let the person
 * in again, so only a Session that is gone or moved to another computer is forgotten. Null for that one.
 */
export async function readScopedSessionHere(host: Pick<ScopedSessionHost, 'token' | 'signal'>, { sessionId }: Pick<StoppedScopedSession, 'sessionId'>, detailProof: DetailProof, waitForRateLimit?: AbortSignal) {
  const detail = await fetchRestrictedSessionAttachDetail({ token: host.token, sessionId,
    reason: 'manual-recovery', resolveAuthorizationHeaders: detailProof,
    signal: host.signal, waitForRateLimit }).catch((error: unknown) => {
    if (isScopedStartAuthorityRefused(error) && !isKeptSignatureRefused(error)) return 'no_access' as const;
    throw error;
  });
  if (!detail) await forgetStoppedScopedSession(sessionId);
  return detail;
}

/** Reads the admitted start, or the input covered by this recovery trigger. */
async function readWaitingRequest(host: ScopedSessionHost, stopped: StoppedScopedSession, detailProof: DetailProof,
  untaken?: Readonly<{ authority: ScopedSessionAuthority; scope: UntakenMessageScope }>): Promise<ReopenInput | 'no_access' | null> {
  const detail = await readScopedSessionHere(host, stopped, detailProof, host.signal);
  if (detail === 'no_access') return detail;
  if (!detail) return null;
  const waiting = detail.session.pendingActivationAuthorization;
  const { machineId, installationId } = stopped.scopedSessionRequester.attribution;
  if (waiting?.status === 'waiting' && waiting.admittedTarget?.machineId === machineId
    && waiting.admittedTarget.installationId === installationId) return { ...waiting, activation: true };
  if (!untaken || stopped.personStoppedAt !== undefined) return null;
  if (untaken.scope.kind === 'returned' && (detail.session.pendingBlockedCount ?? detail.session.pendingCount ?? 0) === 0) return null;
  return await readUntakenMessage(host, untaken.authority, stopped.sessionId, untaken.scope);
}

/** The oldest eligible input. A reconnect needs proof of return; a local exit can also recover an input no runner took. */
async function readUntakenMessage(host: ScopedSessionHost, authority: ScopedSessionAuthority, sessionId: string,
  scope: UntakenMessageScope): Promise<ScopedReopenRequest | null> {
  const startedFor = scope.kind === 'ended' ? scope.startedFor : undefined;
  const proof = await authority.authorizeRequest({ method: 'GET', path: bindRestrictedSessionSocketSigningPathV1(sessionId) });
  if (!proof) return null;
  const messages = await listPendingQueueV2DeliveryStatusesFromServer({ token: host.token, sessionId,
    resolveAuthorizationHeaders: () => ({ ...proof, Authorization: `Bearer ${host.token}` }) });
  for (const { localId, deliveryStatus, requestedAction, createdAt } of messages) {
    if (!requestedAction || requestedAction.kind === 'reset_start' || requestedAction.kind === 'recover_execution_run') continue;
    // The successor releases inputs that the retiring runner recorded as undispatched.
    const waitsForRunner = (scope.kind === 'ended' && deliveryStatus.status === 'queued')
      || (deliveryStatus.status === 'blocked' && deliveryStatus.reason === 'host_retired_before_dispatch');
    if (waitsForRunner && createdAt !== undefined && (!startedFor || createdAt > startedFor.requestedAt)) {
      return { requestId: localId, requestedAt: createdAt };
    }
  }
  return null;
}

function isKeptSignatureRefused(error: unknown): boolean {
  const status = readHttpStatus(error);
  return (status === 401 || status === 403) && error instanceof SignedHomeAuthorizationHttpError
    && (error.authorizationRefusal === 'principal' || error.authorizationRefusal === 'authorization_token'
      || status === 401 && error.authorizationRefusal === undefined);
}

function isScopedStartAuthorityRefused(error: unknown): boolean {
  if (isKeptSignatureRefused(error)) return true;
  if (readHttpStatus(error) !== 403
    || (readHomeRefusalCode(error) ?? readAxiosResponseErrorCode(error)) !== 'credential_scope_denied') return false;
  const phase = error instanceof SignedHomeAuthorizationHttpError ? error.authorizationRefusal
    : isAxiosError(error) ? readRecord(error.response?.data).authorizationRefusal : undefined;
  return phase !== 'machine_admission';
}

async function reopenOnce(host: ScopedReopenHost, stopped: StoppedScopedSession,
  readRequest: (detailProof: DetailProof, authority: ScopedSessionAuthority, waitedForHandoff: boolean) => Promise<ReopenInput | 'no_access' | null>,
  options?: Readonly<{ logEmptyExit?: true; hintedRequest?: ScopedReopenRequest }>): Promise<void> {
  const { sessionId } = stopped;
  for (let running = reopening.get(sessionId); running; running = reopening.get(sessionId)) {
    if (await running) return;
  }
  let exactRequest = options?.hintedRequest;
  let machineRefusalAttempted = false;
  const refuseStart = async (request?: ScopedReopenRequest) => {
    machineRefusalAttempted = true;
    await host.refuseStart?.(sessionId, request);
  };
  const work = runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => reopen(host, stopped, async (...args) => {
    const request = await readRequest(...args);
    if (request && request !== 'no_access') exactRequest = request;
    return request;
  }, refuseStart)).catch(async (error: unknown) => {
      // A refused kept signature can escape before the signed report is reached, even after the exact request was read.
      const refused = !machineRefusalAttempted && isKeptSignatureRefused(error);
      logger.warn(`[DAEMON RUN] Scoped Session could not be reopened; its message ${refused ? 'is refused' : 'keeps waiting'}`, {
        sessionId, error: error instanceof Error ? error.message : String(error),
      });
      if (refused) await refuseStart(exactRequest);
      return true;
    })
    .catch(error => {
      logger.warn('[DAEMON RUN] A refused scoped Session could not be reported; its message keeps waiting', {
        sessionId, error: error instanceof Error ? error.message : String(error),
      });
      return true;
    })
    .finally(() => reopening.delete(sessionId));
  reopening.set(sessionId, work);
  if (!await work && options?.logEmptyExit) {
    logger.debug(`[DAEMON RUN] Scoped Session ${sessionId} has no eligible input for a reopen after exit`);
  }
}

async function reopen(host: ScopedReopenHost, stopped: StoppedScopedSession, readRequest: Parameters<typeof reopenOnce>[2],
  refuseStart: (request: ScopedReopenRequest) => Promise<void>): Promise<boolean> {
  const { sessionId, scopedSessionRequester: requester, respawn, conversationId } = stopped;
  const handoff = await host.awaitSourceHandoff?.(sessionId);
  if (handoff === 'aborted' || handoff === 'unavailable') {
    logger.warn(`[DAEMON RUN] Scoped Session ${sessionId} could not be reopened`, { reason: `source-handoff-${handoff}` });
    return true;
  }
  // The Home admitted the person's request; each read below still carries the signed start, which it checks as always.
  const signed = await readScopedSessionHomeAuthority(host, requester);
  if (!signed) {
    logger.warn(`[DAEMON RUN] Scoped Session ${sessionId} could not be reopened`, { reason: 'signed-start-unavailable' });
    return true;
  }
  const { authorization, authority } = signed;
  const detailProof = () => readDetailProof(authority, sessionId);
  const request = await readRequest(detailProof, authority, handoff === 'released');
  if (!request || request === 'no_access') return false;
  const report = async (failureDetails: PendingActivationFailureDetailsV1, authorityRefused = false) => {
    try {
      const didFail = await reportFailedStart(host, authority, sessionId, request, failureDetails);
      if (didFail || !authorityRefused) return;
    } catch (error) {
      if (!isScopedStartAuthorityRefused(error)) throw error;
    }
    await refuseStart(request);
  };
  if (request.accessRefused) {
    await report({ reason: 'identity-unavailable' }, true);
    return true;
  }
  await renewScopedSessionSignIn(host, stopped);

  // Stopped here before the Agent answered, a Session that began from a recap starts from it again.
  const recapAtSeq = authorization.binding.movesSession?.atSeq ?? (requester.startValues?.recap?.copies ? 0 : undefined);
  const resume = recapAtSeq !== undefined && conversationId && !await readAnsweredSinceMove(host, authority, sessionId, recapAtSeq) ? undefined : conversationId;
  const { existingSessionId: _existing, spawnNonce: _nonce, resume: _resume, environmentVariables, ...restored } = buildSpawnSessionOptionsFromRespawnDescriptorV1(
    respawn, host.deviceLocalSecretStorage ? { deviceLocalSecretStorage: host.deviceLocalSecretStorage } : {});
  // The home its Agent ran in comes again with this start. Until then the Agent's program is looked up as at the first start.
  const { HOME: _home, USERPROFILE: _profile, ...keptEnvironment } = environmentVariables ?? {};
  // The kept start values hold the Preset this Session started on. One the start didn't name itself was its Crew row's.
  const { limits, tellLeadWhenQuietAfterMs } = requester;
  const followedApprovalProfile = respawn.approvalProfile;
  const keptMode = restored.permissionMode ?? 'default';
  const keptPresetId = requester.startValues?.launchProfile?.id;
  const role = readKeptStartRole(requester);
  const options: SpawnSessionOptions = {
    ...restored, ...requester.picks, environmentVariables: keptEnvironment,
    connectedServices: readKeptScopedSessionConnectedServices(stopped),
    ...(limits ? { allowedTools: limits.allowedTools ?? undefined, unlistedTools: limits.unlistedTools ?? undefined,
      nativeSandbox: limits.nativeSandbox ?? undefined, workspaceWrites: limits.workspaceWrites ?? undefined,
      approvalProfileId: limits.approvalProfileId, approvalProfileTeamOrGroupDerived: limits.approvalProfileTeamOrGroupDerived ?? undefined,
      sessionMessageCollect: limits.sessionMessageCollect, tellLeadWhenQuietAfterMs: limits.tellLeadWhenQuietAfterMs } : {}),
    ...(requester.startValues?.sessionStartSettings ? { startSettingsApplied: requester.startValues.sessionStartSettings.startSettingsApplied } : {}),
    ...(followedApprovalProfile !== undefined ? { approvalProfileId: followedApprovalProfile?.id ?? null } : {}),
    ...(role ? { initialSessionRolesV1: role } : {}),
    ...(tellLeadWhenQuietAfterMs === undefined ? {} : { tellLeadWhenQuietAfterMs }),
    ...(resume ? { resume } : {}),
    spawnNonce: `scoped-reopen:${sessionId}:${request.requestId}:${request.requestedAt}`,
    approvedNewDirectoryCreation: false,
    // Any message may have asked for this start, and the person may have chosen a lower mode while the Session was stopped.
    // At 0, whatever their own message or App then says is newer.
    permissionMode: resolvePermissionPrivilegeOrdinal(keptMode)! > resolvePermissionPrivilegeOrdinal('default')! ? 'default' : keptMode,
    permissionModeUpdatedAt: 0,
    scopedSessionReopen: { sessionId, waitingMessageId: request.requestId, requestedAt: request.requestedAt,
      localPersonStopAt: stopped.personStoppedAt, requester, followedApprovalProfile,
      ...(resume && stopped.retainedConversationTranscript
        ? { retainedConversationTranscript: stopped.retainedConversationTranscript } : {}),
      readMachineRole: async () => {
        const detail = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () => readScopedSessionHere(host, stopped, detailProof, host.signal));
        return detail && detail !== 'no_access' ? detail.machineRole : undefined;
      } },
    spawnActionContext: { externalActionExecutionAuthorization: authorization,
      // Its secrets come back through the picks and grants of this Session.
      ...(keptPresetId && keptPresetId !== restored.profileId
        ? { admittedPresetSecretBindingsV1: { presetId: keptPresetId, requirements: [], bindings: {} } } : {}) },
  };
  const spawn = async () => {
    let result = await host.spawnSession(options);
    let outcome = classifyPendingActivationSpawnResult(result, sessionId);
    if (outcome.status === 'not-needed' && outcome.reason === 'spawn-retryable' && await host.retryAfterEndpointPublication) {
      result = await host.spawnSession(options);
      outcome = classifyPendingActivationSpawnResult(result, sessionId);
    }
    return { result, outcome };
  };
  const spawned = await spawn().catch(async (error: unknown) => {
    if (!isScopedStartAuthorityRefused(error)) throw error;
    await report({ reason: 'identity-unavailable' }, true);
    return undefined;
  });
  if (!spawned || spawned.outcome.status === 'activated') return true;
  const { result, outcome } = spawned;
  logger.warn(`[DAEMON RUN] Scoped Session ${sessionId} could not be reopened`, {
    ...(outcome.status === 'rejected' ? outcome.failureDetails : { reason: outcome.reason }),
    ...(result.type === 'error' ? { spawnErrorCode: result.errorCode,
      refusal: readSpawnSessionRefusalCode(result.errorDetail) ?? result.runtimeFailureReason } : {}),
  });
  if (outcome.status !== 'rejected') {
    if (request.activation && outcome.reason === 'held' && result.type === 'error'
      && readSpawnSessionRefusalCode(result.errorDetail) === 'held_by_person') {
      await reportFailedStart(host, authority, sessionId, request, {
        reason: 'ineligible', spawnErrorCode: result.errorCode, runtimeReason: 'held_by_person',
      }).catch(error => logger.warn('[DAEMON RUN] A held scoped Session could not be reported; its message keeps waiting', {
        sessionId, error: error instanceof Error ? error.message : String(error),
      }));
    }
    return true;
  }
  // The Home may have refused because the Session ended meanwhile; then nothing is kept for it. The person reads the refusal either way.
  await readScopedSessionHere(host, stopped, detailProof).catch(error => logger.warn('[DAEMON RUN] A refused scoped Session could not be looked up', {
    sessionId, error: error instanceof Error ? error.message : String(error),
  }));
  const refusalCode = result.type === 'error'
    ? readSpawnSessionRefusalCode(result.errorDetail) ?? result.runtimeFailureReason : undefined;
  await report(outcome.failureDetails, refusalCode === 'credential_scope_denied');
  return true;
}
