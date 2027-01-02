import { signCliMachineInstallationMessage } from '@/api/encryption/native25519';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { randomUUID } from 'node:crypto';
import { readServerIdentityIdFromFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { RequestOriginDeclaration } from '@happier-dev/protocol/telemetryRequestOrigin';
import { requestOriginHeaders } from '@/api/client/requestOrigin';
import type { ExternalSessionSourceDatesV1 } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import axios from '@/api/client/credentialAxios';
import { AxiosHeaders, type AxiosResponse } from 'axios';
import { readRetryLaterReason } from '@happier-dev/connection-supervisor';
import { exchangeAfterHomeReconnect, isHomeReconnectInterruption, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { SESSION_BIRTH_LAUNCH_WITNESS_HEADER_V1, SESSION_BIRTH_PROJECT_HEADER_V1 } from '@happier-dev/protocol/sessions/creation/sessionBirthLaunchWitnessV1';
import { SESSION_CREATION_AUTHORIZATION_HEADER_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { classifyHomeDomainHttpMutationFailureV1, readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { SESSION_MANAGED_TARGET_BUSY_CODE } from '@happier-dev/protocol/spawnSession';
import { DiscussionSealedParticipantLaunchV1Schema, isDiscussionSealedParticipantLaunch } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import type { AccountEncryptionCurrentnessResponse, SessionInitialAccessDraftV1, SessionManagerV1, SessionOrganizationPlacementV1, SessionTeamCredentialBindingIntentListV1, V2SessionByIdResponse } from '@happier-dev/protocol';

import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { pickSessionCreateOriginFields } from '@/session/shared/sessionCreateOrigin';
import { readSessionCreationInitialTriggerError } from '@/api/session/sessionCreationInitialTriggerError';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { SessionManagerRefusalV1Schema } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { SessionCreationPlacementError } from '@/api/session/sessionCreationPlacementError';
import { SessionCreationHomeRefusalError, SessionCreationManagerRefusedError } from '@/api/session/sessionCreationTerminalSpawnErrorDetail';
import { createAuthenticationHttpStatusError, createHttpStatusError, isAuthenticationStatus, isHomeHttpRefusal, readHttpStatus, readServerRefusalCode } from '@/api/client/httpStatusError';
import { classifyServerEndpointError, readNormalizedConnectionErrorCode } from '@/api/client/classifyServerEndpointError';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders, readCliClientUpgradeRequired } from '@/api/clientCompatibility/cliClientCompatibility';
import { resolveSessionCreateEncryptionMode } from '@/api/session/resolveSessionCreateEncryptionMode';
import { resolveSessionEncryptionContext } from '@/api/client/encryptionKey';
import { admitSessionCreateReceiptMode } from '@/session/transport/encryption/sessionEncryptionContext';
import { assertSessionEncryptionModeAllowedByEffectiveClientRequirement } from '@/settings/accountSettings/resolveEffectiveClientEncryptionRequirement';
import { encodeBase64 } from '@/api/encryption';
import { createSessionContentRootUpgradePendingError, readOlderSessionFormatRefusal, resolveSessionBirthEncryption, resolveSessionLaunchInstallation, type OlderSessionFormatRefusal } from '@/api/session/rotatedSessionBirth';
import { buildSessionMetadataEnvelopeCreateFields, SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_CODE } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { addSessionInitialAccessShareStatement, buildSessionInitialAccessCreateFields, materializeSessionInitialAccessCreateFields, prepareSessionInitialAccessDataKeyEnvelopes, readSessionTeamCredentialBindingRejectedError, readSessionTeamCredentialBindingUpdateRequiredError, readSessionInitialAccessServerError } from '@/api/session/sessionCreationInitialAccess';
import { deriveRestrictedSpawnSessionCreationTagV1, type SessionCreationAuthorizationV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { SessionCreationCorrespondenceConflictError } from '@/api/session/sessionCreationCorrespondenceConflictError';
import { SESSION_RECORD_ASSOCIATION_CONFLICT } from '@happier-dev/protocol/sessions/listing/recordHistory';
import { buildManagedSessionBirthProofPayloadV1, MANAGED_SESSION_BIRTH_HEADER_V1, readSessionCreationCorrespondence, SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE, SESSION_LAUNCH_HEADER_V1, type SessionLaunchHeaderV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { projectAutomationSessionLifecycleLaunchProfileId } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';

function readManagedSessionBirthHeader(machineId: string | undefined, token: string, body: unknown): string | undefined {
  if (!machineId) return undefined;
  const accountId = readAccountIdFromToken(token);
  if (!accountId) return undefined;
  try {
    const installation = readInstallationIdentityIfExistsSync();
    if (!installation) return undefined;
    const proof = signMachineInstallationProof({
      privateKey: installation.privateKey,
      payload: buildManagedSessionBirthProofPayloadV1({ machineId, accountId, installationId: installation.installationId, body }),
    }, signCliMachineInstallationMessage);
    return JSON.stringify({ machineId, proof });
  } catch {
    // Missing or unreadable local proof can leave usage unknown without blocking a valid Session.
    return undefined;
  }
}


const REQUEST_ORIGIN = {
  owner: 'session-birth', purpose: 'commit-session-birth',
  callSite: 'session/transport/http/sessionCreation.ts#postSessionCreationRequest',
} satisfies RequestOriginDeclaration;

/** One HTTP boundary for the API client's and seeded creator's Session birth. */
export async function postSessionCreationRequest<T>(params: Readonly<{
  serverUrl: string;
  token: string;
  body: Readonly<Record<string, unknown>>;
  /** Required for a Discussion origin, whose launch follows the inviter Account's custody. */
  accountEncryptionMode?: AccountEncryptionCurrentnessResponse['mode'];
  localBirthMachineId?: string;
  launchMachineId?: string;
  launchInstallationId?: string;
  launchProfileId?: string;
  requestLaunchWitness?: boolean;
  initialProjectKey?: string | null;
  creationAuthorizationToken?: string;
  /** Binds the admitted Action's child-creation proof to the exact birth body posted here. */
  prepareCreationAuthorizationProof?: SessionCreationAuthorizationV1['prepareRequestProof'];
  /** The installed spawn binds birth to the same Action identity Home uses for its first reads. */
  restrictedSpawn?: Parameters<typeof deriveRestrictedSpawnSessionCreationTagV1>[0];
  /** Host-only signer for the exact birth request under the admitted Action. */
  authorizeRequest?: (request: Readonly<{ method: string; path: string; body?: unknown }>) =>
    Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
  signal?: AbortSignal;
  homeReadConnection?: HomeReadConnection;
  validateStatus?: (status: number) => boolean;
}>): Promise<AxiosResponse<T>> {
  params.signal?.throwIfAborted();
  if (params.body.originKind === 'discussion' || params.body.discussionParticipant !== undefined
    || params.body.discussionParticipantLaunch !== undefined) {
    const launch = params.body.discussionParticipantLaunch;
    const valid = params.accountEncryptionMode === 'e2ee'
      ? DiscussionSealedParticipantLaunchV1Schema.safeParse(launch).success
      : params.accountEncryptionMode === 'plain' && !isDiscussionSealedParticipantLaunch(launch);
    if (!valid) {
      throw createHttpStatusError(409, 'Invite this Agent again', 'discussion_participant_launch_unavailable');
    }
  }
  if (params.restrictedSpawn && !params.authorizeRequest) throw new Error('Restricted Session birth requires the admitted Action signer');
  const creationAuthorizationProof = params.restrictedSpawn ? undefined : await params.prepareCreationAuthorizationProof?.(params.body);
  const body = params.restrictedSpawn
    ? { ...params.body, tag: deriveRestrictedSpawnSessionCreationTagV1(params.restrictedSpawn) }
    : creationAuthorizationProof ? { ...params.body, creationAuthorizationProof } : params.body;
  const managedBirthHeader = params.restrictedSpawn ? undefined : readManagedSessionBirthHeader(params.localBirthMachineId, params.token, body);
  if (params.body.ownerRecipientContentPublicKeyFingerprint !== undefined && !managedBirthHeader && !params.restrictedSpawn) {
    throw createHttpStatusError(403, 'Managed Session birth requires the committing installation');
  }
  const launch: SessionLaunchHeaderV1 = {
    ...(params.launchMachineId ? { machineId: params.launchMachineId,
      ...(params.launchInstallationId ? { installationId: params.launchInstallationId } : {}),
    } : {}),
    ...(params.launchProfileId ? { profileDigest: projectAutomationSessionLifecycleLaunchProfileId(params.launchProfileId) } : {}),
  };
  const bindings = params.body.teamCredentialBindings;
  const hasTeamCredentialBindings = Array.isArray(bindings) && bindings.length > 0;
  const readConfirmedCreationFailure = (status: number, data: unknown): Error | undefined => {
    if (status < 400) return undefined;
    if (params.body.manager !== undefined && (status === 400 || status === 403 || status === 409)) {
      const refusal = SessionManagerRefusalV1Schema.safeParse(data);
      if (refusal.success) return new SessionCreationManagerRefusedError(refusal.data);
    }
    if (status === 409 && readServerRefusalCode(data) === 'discussion_participant_launch_unavailable') {
      return createHttpStatusError(status, 'Invite this Agent again', 'discussion_participant_launch_unavailable');
    }
    if (status === 409 && readServerRefusalCode(data) === SESSION_RECORD_ASSOCIATION_CONFLICT) {
      return new SessionCreationCorrespondenceConflictError();
    }
    if (status === 409) {
      const updateRequired = readSessionTeamCredentialBindingUpdateRequiredError(data);
      if (updateRequired) return updateRequired;
    }
    if (hasTeamCredentialBindings) {
      const rejection = readSessionTeamCredentialBindingRejectedError(data, status);
      if (rejection) return rejection;
    }
    if (status === 409 && readServerRefusalCode(data) === SESSION_CONTENT_ROOT_UPGRADE_PENDING_CODE) {
      return createSessionContentRootUpgradePendingError();
    }
    // Home names this refusal in `code`; its `error` is a sentence.
    if (status === 409 && typeof data === 'object' && data !== null
      && (data as Readonly<Record<string, unknown>>).code === SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_CODE) {
      return new SessionCreationHomeRefusalError(status, SESSION_METADATA_PRIVACY_UPGRADE_REQUIRED_CODE, 'Home refused this Session format for the Account');
    }
    if (status === 409 && readServerRefusalCode(data) === SESSION_MANAGED_TARGET_BUSY_CODE) {
      return createHttpStatusError(status, 'The shared sandbox already has a Session', SESSION_MANAGED_TARGET_BUSY_CODE);
    }
    const initialTrigger = readSessionCreationInitialTriggerError(data, status);
    if (initialTrigger) return initialTrigger;
    const initialAccess = readSessionInitialAccessServerError(data, status);
    if (initialAccess) return initialAccess;

    const rollback = readHomeDomainConfirmedRollbackV1(status, data);
    if (rollback) return createHttpStatusError(status, 'Session creation transaction rolled back', rollback.code);
    // Availability failures and compatibility negotiation have their own recovery paths.
    if (!isHomeHttpRefusal(status) || status === 426 || classifyServerEndpointError({ status }).kind === 'server_error') return undefined;

    const errorCode = readServerRefusalCode(data);
    const reason = data && typeof data === 'object' && 'code' in data
      ? readServerRefusalCode({ error: data.code })
      : null;
    if (status === 400 && errorCode === 'invalid-params' && reason === 'invalid-session-organization-placement') {
      return new SessionCreationPlacementError();
    }
    // A bare `invalid-params` names no reason. Other requests use the same word, so name this one here.
    const refusal = reason ?? errorCode;
    const code = refusal === 'invalid-params' ? 'home_refused_session_request' : refusal;
    return code ? new SessionCreationHomeRefusalError(status, code) : undefined;
  };
  // The committed body (including the key, ciphertext and proof) belongs to this
  // birth. Home looks up that same Account and tag if an answer was lost.
  const home = typeof body.tag === 'string' && body.tag.length > 0 ? params.homeReadConnection : undefined;
  const result = await exchangeAfterHomeReconnect(home, params.signal, async () => {
    let authorizationHeaders: Readonly<Record<string, string>> | null;
    try {
      authorizationHeaders = params.authorizeRequest
        ? await params.authorizeRequest({ method: 'POST', path: '/v1/sessions', body })
        : { Authorization: `Bearer ${params.token}` };
    } catch (error) {
      return { kind: 'failed', error } as const;
    }
    params.signal?.throwIfAborted();
    if (!authorizationHeaders) throw createHttpStatusError(403, 'Session creation authorization unavailable');
    const { answer, rejected } = await axios.post<T>(`${params.serverUrl}/v1/sessions`, body, {
      headers: {
        ...requestOriginHeaders(REQUEST_ORIGIN),
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        ...(params.requestLaunchWitness ? { [SESSION_BIRTH_LAUNCH_WITNESS_HEADER_V1]: '1' } : {}),
        ...(!params.restrictedSpawn && params.initialProjectKey !== undefined
          ? { [SESSION_BIRTH_PROJECT_HEADER_V1]: encodeURIComponent(JSON.stringify(params.initialProjectKey)) } : {}),
        ...(managedBirthHeader ? { [MANAGED_SESSION_BIRTH_HEADER_V1]: managedBirthHeader } : {}),
        ...(launch.machineId || launch.profileDigest ? { [SESSION_LAUNCH_HEADER_V1]: JSON.stringify(launch) } : {}),
        ...(params.creationAuthorizationToken ? { [SESSION_CREATION_AUTHORIZATION_HEADER_V1]: params.creationAuthorizationToken } : {}),
        ...authorizationHeaders,
        'Content-Type': 'application/json',
      },
      // An admitted creation operation owns its lifetime through native open.
      // Standalone callers without that lifetime retain the existing timeout.
      timeout: params.signal ? 0 : 60_000,
      ...(params.signal ? { signal: params.signal } : {}),
      ...(params.validateStatus ? { validateStatus: params.validateStatus } : {}),
    }).then(
      answer => ({ answer, rejected: undefined }),
      (error: unknown) => {
        if (!axios.isAxiosError<T>(error) || !error.response) throw error;
        return { answer: error.response, rejected: error };
      },
    );
    // Settle a response the Home authored before classifying a transport interruption.
    const refusal = readConfirmedCreationFailure(answer.status, answer.data);
    if (refusal) return { kind: 'failed', error: refusal } as const;
    const refusalCode = readServerRefusalCode(answer.data);
    if (home && answer.status >= 400 && (!refusalCode || refusalCode === 'server_restarting')) {
      if (rejected) throw rejected;
      const headers = answer.headers instanceof AxiosHeaders ? answer.headers : {
        get: (name: string) => Object.entries(answer.headers ?? {})
          .find(([header]) => header.toLowerCase() === name.toLowerCase())?.[1],
      };
      const failure = createHttpStatusError(answer.status, 'Home could not complete Session creation', refusalCode ?? undefined,
        refusalCode, readRetryLaterReason(headers));
      if (isHomeReconnectInterruption(failure)) throw failure;
    }
    if (rejected) return { kind: 'failed', error: rejected } as const;
    return { kind: 'answered', answer } as const;
  }).catch((cause: unknown) => {
    // Losing the response after dispatch cannot prove that Session birth rolled back.
    if (readHttpStatus(cause) !== null || classifyHomeDomainHttpMutationFailureV1({
      error: cause, issued: true, aborted: params.signal?.aborted === true,
    }) !== 'outcome_unknown') throw cause;
    throw Object.assign(new Error('Session creation outcome is unknown; reconcile the original creation key before retrying'), {
      code: 'outcome_unknown' as const,
      cause: { ...serializeAxiosErrorForLog(cause), code: readNormalizedConnectionErrorCode(cause) },
    });
  });
  if (result.kind === 'failed') throw result.error;
  // Cancellation cannot undo a remote commit, but it cannot report success to
  // an invocation that has already retired either.
  params.signal?.throwIfAborted();
  return result.answer;
}

export async function getOrCreateSessionByTag(params: Readonly<import('@happier-dev/protocol').SessionCreateOriginFieldsV1 & {
  credentials: StoredCredentials;
  tag: string;
  metadata: Record<string, unknown>;
  agentState: Record<string, unknown> | null;
  launchMachineId?: string;
  launchProfileId?: string;
  currentStorageState?: 'machine_only';
  externalSourceDates?: ExternalSessionSourceDatesV1;
  organizationPlacement?: SessionOrganizationPlacementV1;
  shouldCommit?: () => boolean;
  /** The caller already proved this Session's tag and is restoring the retained row. */
  retainedSessionId?: string;
  /** Whether the authenticated row named by retainedSessionId was E2EE. */
  retainedSessionE2ee?: boolean;
  initialAccess?: SessionInitialAccessDraftV1;
  initialTriggers?: readonly import('@happier-dev/protocol').SessionInitialTriggerAdmissionV1[];
  preparedFinalSessionId?: string;
  manager?: SessionManagerV1;
  primaryTeamId?: string | null;
  teamCredentialBindings?: SessionTeamCredentialBindingIntentListV1;
  creationAuthorizationToken?: string;
  /** Synchronous: this creation's follow-up requests spend the same signer without awaiting it. */
  authorizeRequest?: (request: Readonly<{ method: string; path: string; body?: unknown }>) => Readonly<Record<string, string>> | null;
  prepareCreationAuthorizationProof?: import('@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1').SessionCreationAuthorizationV1['prepareRequestProof'];
  accountEncryptionCurrentness?: AccountEncryptionCurrentnessResponse;
  signal?: AbortSignal;
  homeReadConnection?: HomeReadConnection;
}>, olderFormatRefusal?: OlderSessionFormatRefusal): Promise<{
  session: V2SessionByIdResponse['session'];
  created: boolean;
  creationConfirmed: boolean;
  organizationPlacement?: SessionOrganizationPlacementV1;
}> {
  const serverUrl = resolveServerHttpBaseUrl();

  const encryptionModeResolution = await resolveSessionCreateEncryptionMode({
    credentials: params.credentials,
    serverBaseUrl: serverUrl,
    homeReadConnection: params.homeReadConnection,
    ...(params.signal ? { signal: params.signal } : {}),
    ...(params.accountEncryptionCurrentness
      ? { accountEncryptionCurrentness: params.accountEncryptionCurrentness }
      : {}),
  });
  if (encryptionModeResolution.status === 'currentness_unavailable') {
    const { error } = encryptionModeResolution;
    // Match ApiClient's stable auth refusal while preserving the currentness
    // phase for every other failure before the Session request is issued.
    if (isAuthenticationStatus(readHttpStatus(error.cause ?? error))) throw error.cause ?? error;
    throw error;
  }
  const {
    desiredSessionEncryptionMode,
    accountEncryptionCurrentness,
    accountWritePolicy,
    serverSupportsFeatureSnapshot,
    serverFeaturesSnapshot,
  } = encryptionModeResolution;

  const initialAccessFields = buildSessionInitialAccessCreateFields(params, serverFeaturesSnapshot);
  const creationMetadata = addSessionInitialAccessShareStatement(params.metadata, initialAccessFields, desiredSessionEncryptionMode);
  const preparedFinalSessionId = params.preparedFinalSessionId
    ?? (desiredSessionEncryptionMode === 'e2ee' ? randomUUID() : undefined);
  const birthServerId = configuration.activeServerId;
  const { format, credentials } = await exchangeAfterHomeReconnect(params.homeReadConnection, params.signal, () => resolveSessionBirthEncryption({
    credentials: params.credentials, mode: desiredSessionEncryptionMode, currentness: accountEncryptionCurrentness,
    homeId: readServerIdentityIdFromFeaturesSnapshot(serverFeaturesSnapshot),
    custody: 'local-root', predecessorRejoinCandidate: params.retainedSessionId !== undefined,
    ...(olderFormatRefusal ? { olderFormatRefusal } : {}), signal: params.signal,
  }));
  const selfLaunch = format === 'self' ? await exchangeAfterHomeReconnect(params.homeReadConnection, params.signal, () =>
    resolveSessionLaunchInstallation({ credentials, serverId: birthServerId, launchMachineId: params.launchMachineId, signal: params.signal })) : undefined;
  const sessionEncryptionContext = format === 'self' || format === 'legacy'
    ? await resolveSessionEncryptionContext(credentials, { suite: format })
    : null;
  const metadataEnvelopeFields =
    desiredSessionEncryptionMode === 'plain'
      ? buildSessionMetadataEnvelopeCreateFields({
          credentials: params.credentials,
          accountEncryptionMode: accountEncryptionCurrentness.mode,
          writePolicy: accountWritePolicy,
          metadata: creationMetadata,
          agentState: params.agentState,
          storedContentMode: 'plain',
        })
      : (() => {
          if (!sessionEncryptionContext) {
            throw new Error('Session encryption context is unavailable');
          }
          return buildSessionMetadataEnvelopeCreateFields({
            credentials,
            accountEncryptionMode: accountEncryptionCurrentness.mode,
            writePolicy: accountWritePolicy,
            metadata: creationMetadata,
            agentState: params.agentState,
            ...(preparedFinalSessionId ? { preparedFinalSessionId } : {}),
            storedContentMode: 'e2ee',
            encryptionKey: sessionEncryptionContext.encryptionKey,
            encryptionVariant: sessionEncryptionContext.encryptionVariant,
          });
        })();
  const dataEncryptionKeyPayload =
    sessionEncryptionContext?.dataEncryptionKey
      ? encodeBase64(sessionEncryptionContext.dataEncryptionKey)
      : null;
  const materializedInitialAccessFields = await materializeSessionInitialAccessCreateFields({
    homeReadConnection: params.homeReadConnection,
    recipientHomeId: readServerIdentityIdFromFeaturesSnapshot(serverFeaturesSnapshot),
    fields: initialAccessFields,
    sessionEncryptionMode: desiredSessionEncryptionMode,
    sessionDataKey: sessionEncryptionContext?.encryptionVariant === 'dataKey'
      ? sessionEncryptionContext.encryptionKey
      : null,
    token: params.credentials.token,
    serverHttpBaseUrl: serverUrl,
    ...(params.signal ? { signal: params.signal } : {}),
  });

  if (params.shouldCommit && !params.shouldCommit()) {
    throw new Error('Session creation commit precondition failed');
  }
  const recordAssociationKey = readSessionCreationCorrespondence(params.metadata)?.recipe.recordAssociationKey;
  const body = {
    ...pickSessionCreateOriginFields(params),
    ...(params.manager !== undefined ? { manager: params.manager } : {}),
    tag: params.tag,
    ...(recordAssociationKey === undefined ? {} : { recordAssociationKey }),
    ...metadataEnvelopeFields,
    dataEncryptionKey: dataEncryptionKeyPayload,
    ...(params.currentStorageState ? {
      currentStorageState: params.currentStorageState,
      ...(params.externalSourceDates ? { externalSourceDates: params.externalSourceDates } : {}),
    } : {}),
      ...(params.organizationPlacement ? { organizationPlacement: params.organizationPlacement } : {}),
      ...(params.teamCredentialBindings !== undefined ? { teamCredentialBindings: params.teamCredentialBindings } : {}),
    ...materializedInitialAccessFields,
    ...(params.initialTriggers !== undefined ? { initialTriggers: params.initialTriggers } : {}),
    ...(preparedFinalSessionId !== undefined ? { preparedFinalSessionId } : {}),
    ...(serverSupportsFeatureSnapshot ? { encryptionMode: desiredSessionEncryptionMode } : {}),
  };
  let response: AxiosResponse<unknown>;
  try {
    response = await postSessionCreationRequest<unknown>({
      serverUrl,
      token: params.credentials.token,
      accountEncryptionMode: accountEncryptionCurrentness.mode,
      body,
      ...('sharedMetadata' in body ? {
        launchMachineId: params.launchMachineId,
        launchProfileId: params.launchProfileId,
        ...selfLaunch,
      } : {}),
      ...(params.creationAuthorizationToken ? { creationAuthorizationToken: params.creationAuthorizationToken } : {}),
      ...(params.prepareCreationAuthorizationProof ? { prepareCreationAuthorizationProof: params.prepareCreationAuthorizationProof } : {}),
      ...(params.authorizeRequest ? { authorizeRequest: params.authorizeRequest } : {}),
      ...(params.signal ? { signal: params.signal } : {}),
      homeReadConnection: params.homeReadConnection,
      validateStatus: () => true,
    });
  } catch (error) {
    const formatRefusal = readOlderSessionFormatRefusal({ format, writePolicy: accountWritePolicy, previous: olderFormatRefusal }, error);
    if (!formatRefusal) throw error;
    // The caller's held Account observation led to the refused format, so the next try reads its own.
    return await getOrCreateSessionByTag({ ...params, accountEncryptionCurrentness: undefined }, formatRefusal);
  }

  if (isAuthenticationStatus(response.status)) {
    throw createAuthenticationHttpStatusError(response.status, `Unauthorized (${response.status})`, response.data, {
      preserveUnauthorizedRefusal: params.prepareCreationAuthorizationProof !== undefined,
    });
  }
  if (response.status === 426) {
    const upgradeRequired = readCliClientUpgradeRequired(response.data);
    if (
      upgradeRequired?.requirement
      && 'kind' in upgradeRequired.requirement
      && upgradeRequired.requirement.kind === 'account-stored-content'
    ) {
      throw Object.assign(
        new Error('Session creation requires a stored-content-compatible server'),
        {
          code: 'client-upgrade-required' as const,
          retryable: false as const,
          requirement: upgradeRequired.requirement,
        },
      );
    }
  }
  if (response.status !== 200) {
    throw new Error(`Unexpected status from /v1/sessions: ${response.status}`);
  }

  const admission = answerReader(V2SessionByIdResponseSchema).safeParse(response.data);
  if (!admission.success) throw new Error('Unexpected /v1/sessions response shape');
  const parsed = admission.data;
  if (!parsed || !parsed.session || typeof parsed.session !== 'object') {
    throw new Error('Unexpected /v1/sessions response shape');
  }
  if (params.retainedSessionId !== undefined && parsed.session.id !== params.retainedSessionId) {
    throw new SessionCreationCorrespondenceConflictError();
  }
  const rejoining = parsed.created === false || (parsed.created === undefined && params.retainedSessionId !== undefined);
  const returnedMode = admitSessionCreateReceiptMode(
    parsed.session, desiredSessionEncryptionMode, rejoining,
    params.retainedSessionId === undefined ? undefined : params.retainedSessionE2ee,
  );
  assertSessionEncryptionModeAllowedByEffectiveClientRequirement(returnedMode);
  await prepareSessionInitialAccessDataKeyEnvelopes({
    fields: initialAccessFields,
    sessionId: parsed.session.id,
    sessionEncryptionMode: returnedMode,
    credentials,
    session: parsed.session,
    token: params.credentials.token,
    serverHttpBaseUrl: serverUrl,
    ...(params.shouldCommit ? { isScopeCurrent: params.shouldCommit } : {}),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  params.signal?.throwIfAborted();
  // Released and predecessor servers omit `created`; preserve their historical
  // create-or-load behavior while current servers report the exact race result.
  return {
    session: parsed.session,
    created: parsed.created !== false,
    creationConfirmed: parsed.created === true,
    ...(parsed.organizationPlacement
      ? { organizationPlacement: parsed.organizationPlacement }
      : {}),
  };
}

