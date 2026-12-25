import { isDeepStrictEqual } from 'node:util';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import { DEFAULT_SPAWN_INITIAL_INPUT_ADMISSION_TIMEOUT_MS } from '@happier-dev/protocol/sessions/creation/sessionSpawnBudget';
import { countSessionStructuredInputAttachmentsV1, hasSessionInputContentV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAuthoringV1';
import { SessionInputAdmissionRejectionCodeV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { sanitizeSessionUserMessageSendMeta } from '@happier-dev/protocol/sessions/userMessageRpc';
import type { SessionSpawnNewInitialInputDispositionV1 } from '@happier-dev/protocol';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { StoredCredentials } from '@/persistence';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { resolveExactSessionOrCredentialCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';
import { findPersistedSessionUserMessageAdmission } from '@/api/session/client/transcript/sessionUserMessageAdmissionRejoin';
import { measureSessionLaunchPhase } from '@/session/creation/sessionLaunchTiming';
import { logger } from '@/utils/logger';
import type { CreateSpawnedSessionParams } from './createSpawnedSession';
import { sendSessionMessage } from './sendSessionMessage';
import { resolveSessionUserMessageRequestedAction } from './resolveSessionUserMessageRequestedAction';

type SubmitSpawnInitialInputParams = Readonly<{
  credentials: StoredCredentials;
  serverId?: string;
  serverIdentityId?: string | null;
  sessionId: string;
  targetMachineId?: string;
  initialInput?: CreateSpawnedSessionParams['initialInput'];
  localId: string;
  initialInputHandoff?: ReturnType<NonNullable<CreateSpawnedSessionParams['buildInitialInputHandoff']>>;
  machineAdmissionTransport?: CreateSpawnedSessionParams['machineAdmissionTransport'];
  authorizeRequest?: CreateSpawnedSessionParams['authorizeRequest'];
  callerInputAuthorization?: ExternalActionExecutionAuthorizationV1;
  resumeInactiveSession?: false;
  rejoinSession?: RawSessionRecord;
  /** The Session belongs to another person whose signed Start created it on this Machine, now or in an earlier attempt. */
  restrictedStart?: 'created' | 'rejoined';
  signal?: AbortSignal;
}>;

/** Opens the requester's new Session through their signed Start, never through the Machine owner's Account. */
async function openRestrictedStartSession(params: SubmitSpawnInitialInputParams, authorization: ExternalActionExecutionAuthorizationV1) {
  const [{ readRestrictedSessionHttpAuthority }, { openRestrictedDaemonSession }, { readRestrictedSessionKeyDigest }] = await Promise.all([
    import('@/daemon/spawn/commitRestrictedDaemonSessionBirth'),
    import('@/daemon/spawn/resolveRestrictedDaemonSessionAttach'),
    import('@/daemon/sessionEncryption/restrictedSessionBirthCarrier'),
  ]);
  const { token } = params.credentials;
  const authority = readRestrictedSessionHttpAuthority(authorization, token);
  return authority && await openRestrictedDaemonSession({ sessionId: params.sessionId, binding: authorization.binding,
    authority, token, sessionKeyDigest: readRestrictedSessionKeyDigest(authorization), ...(params.signal ? { signal: params.signal } : {}) });
}

export async function submitSpawnInitialInput(params: SubmitSpawnInitialInputParams): Promise<SessionSpawnNewInitialInputDispositionV1> {
  return measureSessionLaunchPhase('spawn_initial_input_submit', { sessionId: params.sessionId },
    () => submitInitialInput(params));
}

async function submitInitialInput(params: SubmitSpawnInitialInputParams): Promise<SessionSpawnNewInitialInputDispositionV1> {
  const text = typeof params.initialInput?.text === 'string' ? params.initialInput.text : '';
  const attachmentCount = (params.initialInput?.attachments?.length ?? 0)
    + countSessionStructuredInputAttachmentsV1(params.initialInput?.structuredInput);
  if (!hasSessionInputContentV1({ text, attachmentCount })) return { status: 'notRequested' };
  // Session identity is already settled at this call site. A caller that
  // retired before Message admission began has a definite nested rejection,
  // not a reason to recast the committed Session as cancelled.
  if (params.signal?.aborted) {
    return { status: 'rejected', code: 'session_input_cancelled' };
  }
  if (!params.initialInputHandoff) {
    throw Object.assign(new Error('Initial input requires Message-owned admission identity'), {
      code: SPAWN_SESSION_ERROR_CODES.INVALID_REQUEST, details: { sessionId: params.sessionId },
    });
  }
  const initialInputHandoff = params.initialInputHandoff;
  const reviewComments = params.initialInput?.reviewComments;
  const messageMeta = reviewComments
    ? {
        ...(initialInputHandoff.meta ?? {}),
        displayText: reviewComments.displayText,
        happier: {
          kind: 'review_comments.v1',
          payload: { sessionId: params.sessionId, comments: reviewComments.comments },
        },
      }
    : initialInputHandoff.meta;
  let signedStartSession: Awaited<ReturnType<typeof openRestrictedStartSession>> = null;
  try {
    // A held Workflow Run opens the Sessions of its own steps with the Run's key, as its later messages to them do.
    if (params.restrictedStart && !params.credentials.heldWorkflowRun) {
      const refuse = <Disposition extends SessionSpawnNewInitialInputDispositionV1 & { code: string }>(disposition: Disposition, reason: string) => {
        logger.warn('[SESSION SPAWN] Initial input admission did not accept the message', {
          sessionId: params.sessionId, localId: params.localId, status: disposition.status, code: disposition.code, reason });
        return disposition;
      };
      if (!params.callerInputAuthorization) {
        return refuse({ status: 'rejected', code: 'session_input_unauthorized' }, 'signed_first_input_missing');
      }
      try {
        signedStartSession = await openRestrictedStartSession(params, params.callerInputAuthorization);
      } catch (error) {
        if (!params.signal?.aborted) throw error;
      }
      if (!signedStartSession) {
        const reason = params.signal?.aborted ? 'cancelled' : 'signed_session_unavailable';
        // An earlier attempt may already have delivered this message.
        if (params.restrictedStart === 'rejoined') {
          return refuse({ status: 'outcomeUnknown', localId: params.localId, code: 'session_input_rejoin_unavailable' }, reason);
        }
        return refuse({ status: 'rejected',
          code: params.signal?.aborted ? 'session_input_cancelled' : 'session_input_target_unavailable' }, reason);
      }
    }
    // A creation retry observes the already-admitted input. Rebuilding it from
    // the retry's modality would replace its original provenance and defaults.
    if (params.rejoinSession && initialInputHandoff.inputAdmission.request.caller?.kind === 'host') {
      const crypto = await resolveExactSessionOrCredentialCryptoContext({ credentials: params.credentials },
        params.sessionId, params.rejoinSession);
      if (!crypto) return { status: 'outcomeUnknown', localId: params.localId, code: 'session_input_rejoin_unavailable' };
      let original: Awaited<ReturnType<typeof findPersistedSessionUserMessageAdmission>>;
      try {
        original = await findPersistedSessionUserMessageAdmission({ token: params.credentials.token,
          sessionId: params.sessionId, localId: params.localId,
          queryContext: crypto.mode === 'plain' ? { encryptionMode: 'plain' }
            : { encryptionMode: 'e2ee', ...crypto.ctx },
        });
      } catch {
        return { status: 'outcomeUnknown', localId: params.localId, code: 'session_input_rejoin_unavailable' };
      }
      if (original) {
        const authoredMeta = sanitizeSessionUserMessageSendMeta(messageMeta ?? {}, { text });
        const authoredPayload = (meta: Record<string, unknown>) => ({
          structuredInput: meta[HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1] ?? null,
          reviewComments: meta.happier && typeof meta.happier === 'object'
            && 'kind' in meta.happier && meta.happier.kind === 'review_comments.v1' ? meta.happier : null,
          displayText: meta.displayText ?? null,
        });
        if (original.text !== text || !isDeepStrictEqual(authoredPayload(authoredMeta), authoredPayload(original.meta))) {
          return { status: 'rejected', code: 'session_input_idempotency_conflict' };
        }
        return { status: 'alreadyAccepted', localId: params.localId };
      }
    }
    const sent = await measureSessionLaunchPhase('spawn_initial_input_admission', { sessionId: params.sessionId, localId: params.localId }, () => sendSessionMessage({
      credentials: params.credentials,
      serverIdentityId: params.serverIdentityId,
      ...(params.serverId ? { serverId: params.serverId } : {}),
      idOrPrefix: params.sessionId,
      message: text,
      wait: false,
      timeoutMs: DEFAULT_SPAWN_INITIAL_INPUT_ADMISSION_TIMEOUT_MS,
      localId: params.localId,
      inputAdmission: initialInputHandoff.inputAdmission,
      executionAuthority: initialInputHandoff.executionAuthority,
      ...(params.callerInputAuthorization ? { callerInputAuthorization: params.callerInputAuthorization } : {}),
      ...(signedStartSession ? { signedStartSession } : {}),
      // The Start already launched this Session; the Machine owner's credential cannot resume it.
      ...(params.resumeInactiveSession === false || params.restrictedStart ? { resumeInactiveSession: false } : {}),
      ...(params.targetMachineId ? { targetMachineId: params.targetMachineId } : {}),
      ...(messageMeta ? { messageMeta } : {}),
      requestedAction: resolveSessionUserMessageRequestedAction({ deliveryIntent: 'runtime_bootstrap' }),
      ...(params.machineAdmissionTransport
        ? { machineAdmissionTransport: params.machineAdmissionTransport }
        : {}),
      ...(params.authorizeRequest ? { resolveAuthorizationHeaders: params.authorizeRequest } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
    }));
    const disposition = sent.admissionResult;
    if (disposition.status === 'rejected' || disposition.status === 'outcomeUnknown') {
      logger.warn('[SESSION SPAWN] Initial input admission did not accept the message', {
        sessionId: params.sessionId,
        localId: params.localId,
        status: disposition.status,
        code: disposition.code,
        ...('failureCause' in disposition && disposition.failureCause ? { failureCause: disposition.failureCause } : {}),
        ...(!sent.ok && sent.message ? { reason: sent.message } : {}),
      });
    }
    // Message admission explains a refusal in more detail than the published start result carries.
    return disposition.status === 'rejected' ? { status: 'rejected', code: disposition.code } : disposition;
  } catch (error) {
    const parsedCause = SessionInputAdmissionRejectionCodeV1Schema.safeParse(
      error !== null && typeof error === 'object' ? (error as { code?: unknown }).code : undefined,
    );
    const code = parsedCause.success ? parsedCause.data : 'session_input_action_execution_failed';
    logger.warn('[SESSION SPAWN] Initial input admission failed', {
      sessionId: params.sessionId,
      localId: params.localId,
      status: 'outcomeUnknown',
      code,
    });
    return {
      status: 'outcomeUnknown',
      localId: params.localId,
      code,
    };
  } finally {
    if (signedStartSession?.material.mode === 'e2ee') signedStartSession.material.dataEncryptionKey.fill(0);
  }
}

