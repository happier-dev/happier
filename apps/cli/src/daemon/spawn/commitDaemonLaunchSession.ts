import { exchangeAfterHomeReconnect } from '@/api/client/retryHomeOperation';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import { randomUUID } from 'node:crypto';

import { applySessionLifecycle } from '@/agent/runtime/identity/metadata/sessionLifecycle';
import { beginDaemonSessionStarting, type DaemonSessionStarting } from './daemonSessionStarting';
import { pickSessionCreateOriginFields } from '@/session/shared/sessionCreateOrigin';
import { pickDefinedSpawnSessionOptions, SpawnDaemonSessionRequestSchema } from '@/rpc/handlers/spawnSessionOptionsContract';

import { teamCredentialRefusalCodeV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingRejectionV1';
import { SPAWN_SESSION_ERROR_DETAIL_KINDS } from '@happier-dev/protocol/spawnSession';
import { canStartDirectSessionV1, startsDirectBySavedChoiceV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';
import { SessionCreationTagV1Schema, type SessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';

import type { ApiClient } from '@/api/api';
import { readSessionCreationTerminalSpawnErrorDetail } from '@/api/session/sessionCreationTerminalSpawnErrorDetail';
import type { SessionCreationOutcome } from '@/api/types';
import type { SessionBirthProjectPlacement } from '@/workspaces/resolveSessionProjectKey';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { keepSessionStartLimits } from '@/api/session/keepSessionStartLimits';
import { RestrictedSessionSocketProofSchema, buildRestrictedSessionRuntime, type SessionAttachFilePayload } from '@/agent/runtime/sessionAttachPayload';
import type { StoredCredentials } from '@/persistence';
import { isSessionModelRefSourceBound, readSessionModelSelectionProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';
import { findAssignedProviderModelCredentialBinding, readTeamCredentialProviderModelSelection, replaceProviderModelCredentialBinding,
  resolveRetainedTeamProviderBindingRevisionV1,
  type SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { resolveAvailableAccountSettings } from '@/settings/accountSettings/resolveAvailableAccountSettings';
import { SessionTeamCredentialLaunchUnavailableError } from '@/session/services/sessionTeamCredentialLaunchError';
import {
  SPAWN_SESSION_ERROR_CODES,
  projectDaemonSpawnUnavailable,
  projectSpawnValidationFailure,
  type SpawnSessionOptions,
  type SpawnSessionResult,
} from '@/session/shared/spawnSessionContract';

import {
  readConnectedServiceMaterializationIdentityFromMetadata,
  resolveConnectedServiceMaterializationIdentityForSpawn,
} from '../connectedServices/materialization/identity';
import { AccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client/account/accountModeAdmission';
import { SessionStoredContentError } from '@/session/transport/encryption/sessionStoredContentCodec';
import { buildExistingSessionAttachContext, resolveExistingSessionAttachContext } from '../sessionEncryption/resolveExistingSessionAttachContext';
import type { OpenedBirthOwnerMetadata } from '../sessionEncryption/requesterSessionCredentials';
import { buildSessionCreationTerminalSpawnErrorResult } from '../sessions/onHappySessionWebhook';
import { mapExistingSessionAttachFailureToSpawnError } from './resolveSpawnBackendIdentity';
import { listRestrictedStartProviderSessionGrantsV1 } from '@happier-dev/protocol/sessions/creation/restrictedSessionStartValuesV1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readRestrictedSessionBirthCarrier } from '../sessionEncryption/restrictedSessionBirthCarrier';
import type { HostAgentIsolationLaunchContext } from '../agentIsolation/agentIsolationLaunchPolicy';
import { guestAgentRunsAsAnotherUser } from '../agentIsolation/sessionPreparation';
import { SessionMoveRecapUnavailableError } from '../sessions/moveRecap';
import { commitRestrictedDaemonSessionBirth, readRestrictedSessionHttpAuthority } from './commitRestrictedDaemonSessionBirth';
import { allowsNativeAccountCredentials, canPickScopedSessionConnectedAccount, isScopedSessionLaunch, projectScopedSessionRequesterProvider,
  readScopedConnectedAccountChoices, readScopedSessionRequester, readScopedSessionStart } from './scopedSessionLaunch';
import { describeMissingStartSecrets, readRestrictedDaemonSessionEnvironment, startProjectMissing, type RestrictedDaemonSessionGrants } from './readRestrictedDaemonSessionEnvironment';
import { CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { openRestrictedDaemonSession, readCopiedSessionRecap, resolveRestrictedDaemonSessionAttach } from './resolveRestrictedDaemonSessionAttach';
import { createScopedSessionTeamModelReads } from './scopedSessionHomeCalls';
import { bindRestrictedSessionSocketSigningPathV1,
  readRestrictedSpawnSavedSecretSelectionV1, readRestrictedSpawnTeamSelectionV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { listStartToolKeysV1 } from '@happier-dev/protocol/sessions/creation/restrictedStartToolServersV1';
import { ConnectedServicesBindingsIngressSchema } from '../connectedServices/parseConnectedServicesBindings';
import { parseActionExecuteFailure, readActionErrorCodeV1, readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionInitialTriggerV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { readHttpStatus } from '@/api/client/httpStatusError';
import { REQUESTER_HOME_READ_UNAVAILABLE_MESSAGE } from '../sessionEncryption/requesterCurrentness';
import { logger } from '@/ui/logger';
import { readPublishableSessionProjectSourceId } from '@/session/metadata/sessionProjectSourceId';


type SpawnError = Extract<SpawnSessionResult, { type: 'error' }>;

function projectActionSpawnFailure(code: Parameters<typeof projectSpawnValidationFailure>[0], message: string | undefined,
  cause: ReturnType<typeof readActionFailureCauseV1> | undefined): SpawnError {
  const refusal = projectSpawnValidationFailure(code, message);
  return cause ? { ...refusal, errorDetail: { ...refusal.errorDetail, failureCause: {
    phase: 'client_start', failureReason: 'unknown', actionCause: cause,
  } } } : refusal;
}

export type CommittedDaemonLaunchSession = Readonly<{
  sessionId: string;
  /** True only when the Home reported this call created the row; a launch refused before start archives only such a row. */
  created: boolean;
  starting?: DaemonSessionStarting;
  sessionCreationOutcome?: SessionCreationOutcome;
  machineAccessBindingCommittedFor?: string;
  openedBirthMetadata?: OpenedBirthOwnerMetadata;
  registrationBirthRow?: RawSessionRecord;
  launchPlacement?: Pick<Extract<SessionBirthProjectPlacement, { workspaceId: string }>, 'projectKey' | 'workspaceId'>;
  attachPayload: SessionAttachFilePayload;
  /** The launch continues as an attach to this Session with these options. */
  options: SpawnSessionOptions;
  pendingBirth?: Readonly<{
    sessionCreationTag: SessionCreationTagV1;
    submit: Awaited<ReturnType<ApiClient['preparePendingSessionCreation']>>['submit'];
  }>;
  releaseNativeBindingOnLaunchFailure?: () => Promise<void>;
  restrictedEnvironment?: Readonly<Record<string, string>>;
  /** Each picked connected account's credential, opened from this Session's own grant; never read from an Account. */
  restrictedConnectedServices?: RestrictedDaemonSessionGrants['connectedServices'];
  /** Each direct Team pick's material, opened by the member's device and sealed to this Session; never read from an Account. */
  restrictedTeamCredentials?: RestrictedDaemonSessionGrants['teamCredentials'];
  /** The key of a direct Team model, for this Session's own Agent. */
  restrictedTeamModelMaterial?: NonNullable<RestrictedDaemonSessionGrants['teamModel']>['material'];
  /** The Skills chosen for this Session, as its start brought them. */
  restrictedStartSkills?: RestrictedDaemonSessionGrants['startSkills'];
  admittedRunOwnAgents?: RestrictedDaemonSessionGrants['runOwnAgents'];
}>;

/**
 * Commits a fresh daemon launch's Session through the Home's
 * create-or-load endpoint (`ApiClient.getOrCreateSession`, keyed by the launch's
 * creation tag) with its initial access, primary Team and Team slot bindings,
 * so the Home writes the accepted binding in the create transaction. The runner
 * then attaches to that exact Session, as to any existing Session.
 */
export async function commitDaemonLaunchSession(input: Readonly<{
  api: Pick<ApiClient, 'getOrCreateSession'> & Partial<Pick<ApiClient, 'getServerFeaturesSnapshot'>>;
  preparePendingBirth?: (options: Parameters<ApiClient['preparePendingSessionCreation']>[0]) =>
    ReturnType<ApiClient['preparePendingSessionCreation']>;
  credentials: StoredCredentials;
  options: SpawnSessionOptions;
  /** The Agent this launch runs. Only a Direct start needs it. */
  agentId?: string | null;
  /** A connected account selected solely for the model that was running. */
  previousModelOnlyConnectedServiceId?: string;
  /** How Agents run on this computer. Only a Direct start needs it. */
  agentIsolation?: HostAgentIsolationLaunchContext;
  initialTriggerDrafts?: readonly SessionInitialTriggerV1[];
  directory: string;
  signal?: AbortSignal;
  /** Record durable birth identity synchronously. A returned promise keeps post-commit preparation ordered before attach. */
  onCommitted?: (session: Pick<CommittedDaemonLaunchSession, 'sessionId' | 'created' | 'starting'>) => void | Promise<void>;
  /** The installed Machine for an own-Account birth. A foreign launch has no local owner lifecycle. */
  startingMachineId?: string | null;
  agentModeId?: string;
  agentModeUpdatedAt?: number;
  accountSettings?: Readonly<Record<string, unknown>>;
  localBirthMachineId?: string;
  readProjectPlacement?: () => Promise<SessionBirthProjectPlacement | undefined>;
  onRestrictedBirthReadiness?: Parameters<typeof readRestrictedDaemonSessionEnvironment>[0]['onReadiness'];
  readRecordedTeamModel?: Parameters<typeof readRestrictedDaemonSessionEnvironment>[0]['readRecordedTeamModel'];
  prepareNativeTeamCredentialBinding?: (input: Readonly<{
    sessionId: string;
    created: boolean;
    binding: Exclude<SessionTeamCredentialBindingIntentV1, { resourceId: null }>;
    spawnActionContext: SpawnSessionOptions['spawnActionContext'];
  }>) => Promise<() => Promise<void>>;
}>): Promise<
  | Readonly<{ ok: true; session: CommittedDaemonLaunchSession }>
  | Readonly<{ ok: false; result: SpawnError }>
> {
  const scoped = isScopedSessionLaunch({ token: input.credentials.token, options: input.options });
  const managedCreation = input.options.sessionCreationCorrespondence?.recipe.managedCreation;
  // A cloud computer goes away, and the conversation with it.
  const computerStays = !managedCreation && !input.options.managedTargetPlacement;
  const signal = input.signal ?? input.options.projectSetupOperation?.signal;
  signal?.throwIfAborted();
  const homeReadConnection = input.options.workflowHomeReadConnection;
  const readHome = <T>(read: () => Promise<T>) => exchangeAfterHomeReconnect(homeReadConnection, signal, read);
  const savedDirect = input.options.transcriptStorage === undefined && computerStays
    && startsDirectBySavedChoiceV1(input.options.spawnActionContext?.admittedPresetSecretBindingsV1, input.agentId);
  const separateUser = (savedDirect || input.options.transcriptStorage === 'direct') && await guestAgentRunsAsAnotherUser({
    isOwnersSession: allowsNativeAccountCredentials(input.options, { token: input.credentials.token }),
    agentIsolation: input.agentIsolation, signal });
  const options: SpawnSessionOptions = savedDirect && !separateUser ? { ...input.options, transcriptStorage: 'direct' } : input.options;
  const offerBirthReceipt = (sessionId: string) => {
    const acceptance = options.projectSetupOperation?.operationAcceptance;
    if (acceptance?.actionId === 'session.spawn_new') {
      const { workerHasInitialInput, sessionCreationTag } = options;
      acceptance.accept({
        type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted', sessionId,
        ...(workerHasInitialInput && sessionCreationTag ? { initialInputLocalId: buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag }) } : {}),
      });
    }
  };
  const direct = options.transcriptStorage === 'direct';
  const keptByHome = () => projectSpawnValidationFailure(
    'direct_session_unavailable', 'This Home can\u2019t keep this Session\u2019s messages on your computer. Start it with its messages stored on your Home.');
  if (direct && !computerStays) return { ok: false, result: projectSpawnValidationFailure(
    'direct_session_unavailable', 'A Direct Session needs a computer that stays. Start this one with its messages stored on your Home.') };
  if (direct && separateUser) return { ok: false, result: projectSpawnValidationFailure(
    'direct_session_unavailable', 'Your Agent runs as a separate user on this shared computer, so Happier can\u2019t read a Direct Session there. Start it with its messages stored on your Home.') };
  if (direct && !canStartDirectSessionV1(input.agentId)) return { ok: false, result: projectSpawnValidationFailure(
    'direct_session_unavailable', 'This Agent can\u2019t start a Direct Session. Start it with its messages stored on your Home, or choose another Agent.') };
  if (scoped) {
    let refusal: { stage: string; httpStatus?: number; grantRefusal?: string } | undefined;
    const noteRefusal = (stage: string, httpStatus?: number, grantRefusal?: string) => {
      refusal = { stage, ...(httpStatus !== undefined ? { httpStatus } : {}), ...(grantRefusal ? { grantRefusal } : {}) };
    };
    const refuse = (stage: string) => {
      logger.warnLocalFile('[DAEMON RUN] Scoped Session launch refused', refusal ?? { stage });
      return { ok: false as const, result: projectSpawnValidationFailure('credential_scope_denied') };
    };
    const authorization = readScopedSessionStart({ token: input.credentials.token, options });
    if (!authorization) return refuse('start_authorization');
    const { token } = input.credentials;
    const authority = readRestrictedSessionHttpAuthority(authorization, token);
    const { scopedSessionReopen } = options;
    const requester = readScopedSessionRequester({ token, options });
    const mayUsePreviouslyLentAccounts = !!scopedSessionReopen && canPickScopedSessionConnectedAccount(requester);
    if (!authority) return refuse('home_authorization');
    if (options.initialTriggers?.length || input.initialTriggerDrafts?.length) {
      return { ok: false, result: buildSessionCreationTerminalSpawnErrorResult({
        kind: SPAWN_SESSION_ERROR_DETAIL_KINDS.SESSION_CREATION_INITIAL_TRIGGER_REFUSED,
        code: SPAWN_SESSION_ERROR_CODES.AUTOMATIONS_UNSUPPORTED_ON_RESTRICTED_MACHINE,
      }) };
    }
    const readRecordedTeamModel = input.readRecordedTeamModel
      ?? ((id, readSignal) => createScopedSessionTeamModelReads({ authority, token, sessionId: id }).readRecorded(readSignal));
    const { movesSession } = authorization.binding;
    const unreadRecap = (error: unknown) => {
      if (error instanceof SessionMoveRecapUnavailableError) return { unread: error };
      throw error;
    };
    const sessionRead = (sessionId: string) => ({ sessionId, binding: authorization.binding, authority, token, signal,
      sessionKeyDigest: requester?.sessionKeyDigest, reportHomeReadFailure: true as const, onRefusal: noteRefusal });
    const retainedTeamModel = scopedSessionReopen ? readTeamCredentialProviderModelSelection(options) : null;
    const teamModelNeedsHomeBinding = retainedTeamModel !== null && retainedTeamModel.deliveryMode !== 'vendor-native';
    const attachSession = async (sessionId: string) => {
      const attach = await resolveRestrictedDaemonSessionAttach({ ...sessionRead(sessionId),
        ...(scopedSessionReopen ? { waitingMessageId: scopedSessionReopen.waitingMessageId, requestedAt: scopedSessionReopen.requestedAt,
          localPersonStopAt: scopedSessionReopen.localPersonStopAt, readWaitingPersonModel: teamModelNeedsHomeBinding } : {}),
        // Once the Agent has answered here it resumes its own conversation instead.
        ...(movesSession && !options.resume ? { goesOnFromRecap: { directory: input.directory, recap: requester?.startValues?.recap } } : {}),
      }).catch(unreadRecap);
      if (attach && 'unread' in attach) return { ok: false as const, result: projectSpawnValidationFailure(attach.unread.code, attach.unread.message) };
      if (attach && 'transportUnavailable' in attach) return { ok: false as const, result: {
        ...projectSpawnValidationFailure('server_unreachable', REQUESTER_HOME_READ_UNAVAILABLE_MESSAGE), runtimeFailureReason: 'transport_unavailable' as const } };
      if (attach && 'unopenedMessage' in attach) return { ok: false as const, result: {
        ...projectSpawnValidationFailure('encryption_material_unavailable'), runtimeFailureReason: 'encryption_material_unavailable' as const } };
      if (attach && 'resumeRefusal' in attach && attach.resumeRefusal) {
        return { ok: false as const, result: projectSpawnValidationFailure(attach.resumeRefusal) };
      }
      if (!attach?.ok || !attach.attachPayload.snapshot) return refuse('attach.snapshot');
      return { ok: true as const, attach, snapshot: attach.attachPayload.snapshot };
    };
    const reopened = scopedSessionReopen ? await attachSession(scopedSessionReopen.sessionId) : undefined;
    if (reopened?.ok === false) return reopened;

    let admittedOptions = options;
    let readAcceptedTeamModel = readRecordedTeamModel;
    let admittedRequester = requester;
    // Read the model and its binding from the same signed Home snapshot. The stopped marker can still name the prior model.
    const accepted = reopened?.snapshot.acceptedTeamCredentialBinding;
    const slot = accepted?.slot;
    const usesAcceptedTeamProvider = accepted && slot?.kind === 'provider_model' && accepted.resourceId !== null
      && accepted.deliveryMode !== 'vendor-native';
    if (scopedSessionReopen && reopened) {
      const retainedTarget = options.modelSelection?.ref.agentTargetKey ?? retainedTeamModel?.agentTargetKey;
      const unavailable = () => ({ ok: false as const, result: projectSpawnValidationFailure('team_credential_provider_binding_unavailable') });
      if (usesAcceptedTeamProvider) {
        const oldRecordOfSameResource = accepted.resourceId === retainedTeamModel?.resourceId && accepted.teamId === retainedTeamModel.teamId;
        const selection = accepted.providerModelSelection ?? (oldRecordOfSameResource ? retainedTeamModel : undefined);
        if (accepted.teamId === undefined || !selection || (retainedTarget && selection.agentTargetKey !== retainedTarget)) return unavailable();
        admittedRequester = projectScopedSessionRequesterProvider(scopedSessionReopen.requester, undefined);
        admittedOptions = { ...options,
          scopedSessionReopen: { ...scopedSessionReopen, requester: admittedRequester },
          providerBindingMetadataV1: undefined, connectedAccountProviderAdmissionV1: undefined,
          teamCredentialBindings: replaceProviderModelCredentialBinding(options.teamCredentialBindings, { ...accepted, slot }),
          modelSelection: { v: 2, updatedAt: options.modelSelection?.updatedAt ?? 0,
            ref: { source: 'team_resource', teamId: accepted.teamId, resourceId: accepted.resourceId,
              expectedResourceRevision: accepted.expectedResourceRevision, deliveryMode: accepted.deliveryMode,
              agentTargetKey: selection.agentTargetKey, modelId: selection.modelId } },
        };
      } else if (teamModelNeedsHomeBinding) {
        const { personModelSelection } = reopened.attach;
        if (accepted !== null || !personModelSelection || personModelSelection.ref.agentTargetKey !== retainedTeamModel.agentTargetKey) return unavailable();
        let { requester: keptRequester } = scopedSessionReopen;
        if (isSessionModelRefSourceBound(personModelSelection.ref)) {
          const start = keptRequester.startProviderModel;
          if (!start || !listRestrictedStartProviderSessionGrantsV1(start.provider).length
            || readSessionModelSelectionProviderConnectionId(personModelSelection) !== start.model.providerConnectionId
            || personModelSelection.ref.agentTargetKey !== start.model.agentTargetKey
            || personModelSelection.ref.modelId !== start.model.modelId) return unavailable();
          keptRequester = projectScopedSessionRequesterProvider(keptRequester, start.provider);
        }
        const teamCredentialBindings = replaceProviderModelCredentialBinding(options.teamCredentialBindings, null);
        admittedRequester = { ...keptRequester, picks: { ...keptRequester.picks, teamCredentialBindings } };
        admittedOptions = { ...options, modelSelection: personModelSelection, teamCredentialBindings,
          providerBindingMetadataV1: undefined, connectedAccountProviderAdmissionV1: undefined,
          scopedSessionReopen: { ...scopedSessionReopen, requester: admittedRequester },
        };
      }
      readAcceptedTeamModel = async () => accepted;
    }
    const oldModelService = scopedSessionReopen && options.modelSelection?.v === 2
      && options.modelSelection.ref.source === 'connected_account'
      && usesAcceptedTeamProvider
      ? input.previousModelOnlyConnectedServiceId : undefined;
    const parsedBindings = ConnectedServicesBindingsIngressSchema.safeParse(admittedOptions.connectedServices);
    if (!parsedBindings.success) return refuse('connected_service_selection');
    let connectedServices = parsedBindings.data;
    if (oldModelService && scopedSessionReopen && admittedRequester) {
      const bindingsByServiceId = Object.fromEntries(Object.entries(connectedServices?.bindingsByServiceId ?? {})
        .filter(([serviceId]) => serviceId !== oldModelService));
      connectedServices = { v: 2, bindingsByServiceId };
      admittedRequester = { ...admittedRequester,
        automaticConnectedServices: admittedRequester.automaticConnectedServices?.filter(service => service !== oldModelService) };
      admittedOptions = { ...admittedOptions, connectedServices,
        scopedSessionReopen: { ...scopedSessionReopen, requester: admittedRequester } };
    }
    const connectedChoices = readScopedConnectedAccountChoices(connectedServices,
      mayUsePreviouslyLentAccounts ? admittedRequester?.automaticConnectedServices : undefined);
    if (!connectedChoices) return refuse('connected_service_selection');
    const { connectedSelection } = connectedChoices;
    const overlay = scopedSessionReopen ? admittedRequester?.picks?.secretReferenceOverlay : options.secretReferenceOverlay;
    const selection = overlay ? readRestrictedSpawnSavedSecretSelectionV1(overlay) : [];
    if (!selection) return refuse('secret_selection');
    const originalProviderGrants = listRestrictedStartProviderSessionGrantsV1(authorization.binding.startProvider);
    const keptProvider = scopedSessionReopen ? admittedRequester?.startValues?.provider : undefined;
    const providerGrants = usesAcceptedTeamProvider ? []
      : scopedSessionReopen ? listRestrictedStartProviderSessionGrantsV1(keptProvider) : originalProviderGrants;
    for (const { name, ref } of providerGrants) {
      const original = originalProviderGrants.some(grant => grant.name === name && grant.ref === ref);
      const existing = selection.find(grant => grant.name === name);
      if (existing) {
        // App starts already select the Provider's exact Saved Secret in their sealed launch picks.
        if (keptProvider && existing.ref === ref) continue;
        return refuse('secret_selection');
      }
      const parsed = parseSavedSecretRefV1(ref);
      const picked = parsed.kind === 'shared_resource'
        && (original ? authorization.binding.startSavedSecrets?.find(({ resourceId }) => resourceId === parsed.resourceId)
          // Home serves the current grant for this exact Saved Secret and Session.
          : { resourceId: parsed.resourceId, resourceRevision: 0 });
      if (!picked) return refuse('secret_selection');
      selection.push({ name, ref, credential: { kind: 'savedSecret', ...picked } });
    }
    const teamSelection = readRestrictedSpawnTeamSelectionV1({ connectedServices,
      teamCredentialBindings: admittedOptions.teamCredentialBindings, modelSelection: admittedOptions.modelSelection });
    if (!teamSelection) return refuse('team_selection');
    const birthIdentity = !scopedSessionReopen && (connectedSelection.length > 0 || teamSelection.length > 0)
      ? resolveConnectedServiceMaterializationIdentityForSpawn({ options }) : undefined;
    const launchMetadata = (identity: SpawnSessionOptions['connectedServiceMaterializationIdentityV1']) =>
      buildCommittedLaunchMetadata({ options: admittedOptions, directory: input.directory,
      agentModeId: input.agentModeId, agentModeUpdatedAt: input.agentModeUpdatedAt,
      ...(identity ? { materializationIdentity: identity } : {}) });
    // A reopening attaches to the Session its first start created. A move uses the Home's signed Session ID
    // and brings its key when encrypted. The Home puts the Session here when the person's device publishes its grants.
    const existingSessionId = scopedSessionReopen?.sessionId ?? movesSession?.sessionId;
    if (!scopedSessionReopen && movesSession && authorization.binding.accountEncryptionMode === 'e2ee'
      && readRestrictedSessionBirthCarrier(authorization)?.birth.sessionId !== movesSession.sessionId) return refuse('move_birth_carrier');
    // Read before the birth, so a conversation that can't be read leaves no empty copy.
    const copied = requester && !options.resume
      ? await readHome(() => readCopiedSessionRecap({ requester, directory: input.directory, token, authority, signal })).catch(unreadRecap) : undefined;
    if (copied && 'unread' in copied) return { ok: false as const, result: projectSpawnValidationFailure(copied.unread.code, copied.unread.message) };
    const birth = existingSessionId !== undefined
      ? { sessionId: existingSessionId, created: false, organizationPlacement: { folderId: null, tagIds: [] } }
      : await commitRestrictedDaemonSessionBirth({ authorization, authority, token, signal, homeReadConnection,
      metadata: launchMetadata(birthIdentity), keptOutsideHome: direct, managedCreation, manager: options.manager,
      discussion: { discussionParticipant: options.discussionParticipant, discussionParticipantLaunch: options.discussionParticipantLaunch },
      onHttpRefusal: status => noteRefusal('birth', status),
    }).catch((error): Readonly<{ errorDetail: NonNullable<ReturnType<typeof readSessionCreationTerminalSpawnErrorDetail>> }>
      | Readonly<{ publicationRefusal: SpawnError }> | null => {
      const errorDetail = readSessionCreationTerminalSpawnErrorDetail(error);
      if (errorDetail) return { errorDetail };
      const failure = parseActionExecuteFailure(error);
      if (failure) return { publicationRefusal: projectActionSpawnFailure(failure.errorCode, failure.error, failure.failureCause) };
      const status = readHttpStatus(error);
      if (status === 401 || status === 403 || status === 404 || status === 409) {
        noteRefusal('birth', status);
        return null;
      }
      throw error;
    });
    if (!birth) return refuse('birth');
    if ('errorDetail' in birth) return { ok: false, result: buildSessionCreationTerminalSpawnErrorResult(birth.errorDetail) };
    if ('publicationRefusal' in birth) return { ok: false, result: birth.publicationRefusal };
    if (!scopedSessionReopen) {
      const bindingWork = input.onCommitted?.({ sessionId: birth.sessionId, created: birth.created });
      offerBirthReceipt(birth.sessionId);
      await bindingWork;
      if (direct && 'currentStorageState' in birth && birth.currentStorageState !== 'machine_only') return { ok: false, result: keptByHome() };
    }
    // The grants and the Session open with one key: the one the person's sealed start brought.
    const grants = await readRestrictedDaemonSessionEnvironment({
      sessionId: birth.sessionId, binding: authorization.binding, authority, token, selection, connectedSelection, teamSelection, signal,
      automaticConnectedServices: connectedChoices.automaticConnectedServices,
      ...(requester?.guestWorkKey ? { keptConnectedAccountAuthority: {
        key: requester.guestWorkKey, original: requester.startConnectedAccounts ?? [],
      } } : {}),
      suppliedSecretNames: requester?.startValues?.secretEnvironmentNames ?? [], chosenSkills: requester?.startValues?.skills ?? [],
      bringsProject: requester?.startValues?.project === true,
      projectRead: scopedSessionReopen ? 'reopen' : 'birth',
      bringsRunOwnAgents: requester?.startValues?.bringsRunOwnAgents,
      ...(scopedSessionReopen && requester?.startValues?.mcp
        ? { optionalSecretNames: listStartToolKeysV1(requester.startValues.mcp).map(({ name }) => name) } : {}),
      openSession: () => openRestrictedDaemonSession(sessionRead(birth.sessionId)),
      onRefusal: noteRefusal,
      readRecordedTeamModel: readAcceptedTeamModel,
      onReadiness: input.onRestrictedBirthReadiness, remainingStartupMs: options.projectSetupOperation?.remainingStartupMs,
    });
    if (!grants || 'refusal' in grants || 'projectAuthenticationFailure' in grants) return refuse('grants');
    if ('connectedAccountMissing' in grants) return { ok: false as const, result: projectSpawnValidationFailure('connected_account_session_binding_unavailable',
      "The connected account you chose isn't available. Choose another sign-in or start the Session in the Happier app.") };
    if ('projectMissing' in grants) return { ok: false as const, result: projectSpawnValidationFailure(startProjectMissing.code, startProjectMissing.message) };
    if ('teamCredentialMissing' in grants) return { ok: false as const, result: projectSpawnValidationFailure('team_credential_provider_binding_unavailable') };
    if ('missingSecretNames' in grants) return { ok: false as const, result: projectSpawnValidationFailure('saved_secret_unavailable',
      describeMissingStartSecrets(grants.missingSecretNames, admittedRequester?.startValues, scopedSessionReopen !== undefined)) };
    // The Team owner's reason passes through as the refusal, so the member sees why their pick was not delivered.
    if ('withheld' in grants) return { ok: false as const, result: projectSpawnValidationFailure(teamCredentialRefusalCodeV1(grants.withheld)) };
    if (scopedSessionReopen && authorization.binding.accountId !== authorization.binding.custodianAccountId) {
      const { readPreviouslyLentConnectedAccountRefusal } = await import('../connectedServices/sessionGrants/lendConnectedAccounts');
      for (const { account, content } of grants.connectedServices.values()) {
        if (content.brokerRental) continue;
        const blocked = readPreviouslyLentConnectedAccountRefusal(account, content.authenticationModeId, false);
        if (blocked) return { ok: false as const, result: projectSpawnValidationFailure(blocked, CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE) };
      }
    }
    refusal = undefined;
    const attached = reopened ?? await attachSession(birth.sessionId);
    if (!attached.ok) return attached;
    const { attach, snapshot } = attached;
    const sign = async (path: string) => RestrictedSessionSocketProofSchema.safeParse(
      await authority.authorizeRequest({ method: 'GET', path }, signal));
    const proof = await sign(bindRestrictedSessionSocketSigningPathV1(birth.sessionId));
    const detailProof = await sign(`/v2/sessions/${encodeURIComponent(birth.sessionId)}`);
    if (!proof.success) return refuse('attach.socket_proof');
    if (!detailProof.success) return refuse('attach.detail_proof');
    const creationOutcome = { disposition: birth.created ? 'created' as const : 'rejoined' as const,
      organizationPlacement: birth.organizationPlacement };
    const { secretReferenceOverlay: _selectedGrants, ...launchOptions } = admittedOptions;
    const storedQuietInterval = existingSessionId === undefined ? undefined : snapshot.metadata.tellLeadWhenQuietAfterMs;
    const quietInterval = typeof storedQuietInterval === 'number' ? storedQuietInterval
      : storedQuietInterval === null ? null : requester?.tellLeadWhenQuietAfterMs;
    if (quietInterval !== undefined) launchOptions.tellLeadWhenQuietAfterMs = quietInterval;
    if ((requester?.guestWorkKey || mayUsePreviouslyLentAccounts) && connectedServices) {
      // Only a later pick gives Automatic a meaning here. Resolve it to the loan for this launch.
      const bindingsByServiceId = Object.fromEntries(Object.entries(connectedServices.bindingsByServiceId)
        .filter(([, binding]) => binding.source !== 'native'));
      for (const [serviceId, grant] of grants.connectedServices) {
        bindingsByServiceId[serviceId] = { source: 'connected', selection: 'profile', profileId: grant.account.accountId };
      }
      launchOptions.connectedServices = { v: 2, bindingsByServiceId };
    }
    // An Automatic loan is known only after the grants arrive. A scoped reopen keeps the Session's private home.
    const reopenIdentity = scopedSessionReopen && (grants.connectedServices.size > 0 || teamSelection.length > 0)
      ? resolveConnectedServiceMaterializationIdentityForSpawn({ options, previousMaterializationKey: scopedSessionReopen.sessionId })
      : undefined;
    // A rejoined birth carries no identity here; the existing-Session identity owner refuses it visibly.
    const identity = reopenIdentity ?? (birth.created || movesSession ? birthIdentity : undefined);
    const startSkills = requester?.startValues?.skillsIncomplete
      ? { ...(grants.startSkills ?? { chosen: [], contents: new Map() }), incomplete: true as const }
      : grants.startSkills;
    const lead = requester?.startValues?.agent;
    const leadSecretNames = requester?.startValues?.agentSecretEnvironmentNames;
    const admittedRunOwnAgents = (grants.runOwnAgents ?? []).filter(({ definition }) => definition.id !== lead?.id);
    if (lead && leadSecretNames && leadSecretNames.every(name => Object.hasOwn(grants.environment, name))) {
      admittedRunOwnAgents.push({ definition: lead,
        secretEnvironment: Object.fromEntries(leadSecretNames.map(name => [name, grants.environment[name]])) });
    }
    return { ok: true, session: {
      sessionId: birth.sessionId, created: birth.created, sessionCreationOutcome: creationOutcome,
      restrictedEnvironment: grants.environment,
      ...(grants.connectedServices.size > 0 ? { restrictedConnectedServices: grants.connectedServices } : {}),
      ...(grants.teamCredentials.length > 0 ? { restrictedTeamCredentials: grants.teamCredentials } : {}),
      ...(grants.teamModel?.material ? { restrictedTeamModelMaterial: grants.teamModel.material } : {}),
      ...(startSkills ? { restrictedStartSkills: startSkills } : {}),
      ...(admittedRunOwnAgents.length > 0 ? { admittedRunOwnAgents } : {}),
      attachPayload: { ...attach.attachPayload,
        restrictedSessionRuntime: buildRestrictedSessionRuntime({ sessionId: birth.sessionId, binding: authorization.binding,
          projection: authority.projection, machineBearer: token, proof: proof.data, detailProof: detailProof.data,
          discussion: requester?.startValues?.discussion }),
        // The person's sealed settings don't open here, so the runner gets what limits the start with it.
        snapshot: { ...snapshot, sessionCreationOutcome: creationOutcome,
          ...(grants.teamModel ? { acceptedTeamCredentialBinding: grants.teamModel.binding } : {}),
          metadata: { ...keepSessionStartLimits(launchMetadata(reopenIdentity ?? birthIdentity), snapshot.metadata),
            ...(quietInterval === undefined ? {} : { tellLeadWhenQuietAfterMs: quietInterval }),
            ...('replaySeedV1' in attach ? { replaySeedV1: attach.replaySeedV1 } : copied ? { replaySeedV1: copied } : {}) } },
      },
      options: { ...launchOptions, existingSessionId: birth.sessionId,
        ...(identity ? { connectedServiceMaterializationIdentityV1: identity } : {}),
        attachMetadataIdentityPolicy: launchOptions.attachMetadataIdentityPolicy ?? 'replace_with_runtime_identity' },
    } };
  }
  if (options.discussionParticipant !== undefined
    || options.sessionCreationCorrespondence?.recipe.discussionParticipant !== undefined) {
    SpawnDaemonSessionRequestSchema.parse(pickDefinedSpawnSessionOptions(options));
  }
  const tag = options.sessionCreationTag
    ? SessionCreationTagV1Schema.parse(options.sessionCreationTag)
    : randomUUID();
  const mintedIdentity = resolveConnectedServiceMaterializationIdentityForSpawn({ options });
  const [accountSettingsResult, projectResult] = await Promise.allSettled([
    input.accountSettings !== undefined
      ? Promise.resolve(input.accountSettings)
      : resolveAvailableAccountSettings({
          credentials: input.credentials, publication: 'invocation', signal, homeConnection: homeReadConnection,
        }),
    input.readProjectPlacement ? readHome(input.readProjectPlacement) : Promise.resolve(undefined),
  ]);
  if (accountSettingsResult.status === 'rejected') throw accountSettingsResult.reason;
  if (projectResult.status === 'rejected') throw projectResult.reason;
  const accountSettings = accountSettingsResult.value;
  const project = projectResult.value;
  const checkout = project && project.projectKey !== null ? project : undefined;
  const homeFeatures = checkout?.projectSourceId ? await input.api.getServerFeaturesSnapshot?.() : undefined;
  const projectSourceId = readPublishableSessionProjectSourceId(
    checkout?.projectSourceId, homeFeatures?.status === 'ready' ? homeFeatures.features : undefined,
  );
  let prepared: Awaited<ReturnType<typeof import('./prepareRawDaemonBirthAutomations').prepareRawDaemonBirthAutomations>> | undefined;
  if (input.initialTriggerDrafts?.length) {
    const { prepareRawDaemonBirthAutomations } = await import('./prepareRawDaemonBirthAutomations');
    try {
      prepared = await prepareRawDaemonBirthAutomations({ credentials: input.credentials, options,
        directory: input.directory, initialTriggerDrafts: input.initialTriggerDrafts, signal });
    } catch (error) {
      const failure = parseActionExecuteFailure(error);
      const code = failure?.errorCode ?? readActionErrorCodeV1(error);
      if (!code && !signal?.aborted) throw error;
      return { ok: false, result: projectActionSpawnFailure(code ?? 'cancelled', failure?.error,
        failure?.failureCause ?? readActionFailureCauseV1(error)) };
    }
  }
  const initialTriggers = prepared?.initialTriggers ?? options.initialTriggers;
  const preparedFinalSessionId = prepared?.preparedFinalSessionId ?? options.preparedFinalSessionId;
  const startingMachineId = input.startingMachineId === undefined
    ? options.machineId ?? input.localBirthMachineId
    : input.startingMachineId;
  const startingAt = Date.now();
  const birthMetadata = buildCommittedLaunchMetadata({
    options: { ...options, ...(startingMachineId ? { machineId: startingMachineId } : {}) }, directory: input.directory,
    agentModeId: input.agentModeId, agentModeUpdatedAt: input.agentModeUpdatedAt,
    materializationIdentity: mintedIdentity,
    ...(accountSettings ? { accountSettings } : {}),
  });
  const preparePendingBirth = direct || initialTriggers?.length || options.initialAccess
    || options.primaryTeamId || options.teamCredentialBindings?.length ? undefined : input.preparePendingBirth;
  const starting = preparePendingBirth || startingMachineId === null ? undefined : await beginDaemonSessionStarting({
    credentials: input.credentials, tag, machineId: startingMachineId, startingAt,
  });
  const creationOptions: Parameters<ApiClient['getOrCreateSession']>[0] = {
    ...pickSessionCreateOriginFields(options),
    ...(signal ? { signal } : {}),
    homeReadConnection,
    tag,
    ...(!preparePendingBirth ? { requestLaunchWitness: true } : {}),
    ...(direct ? { currentStorageState: 'machine_only' as const } : {}),
    ...(input.localBirthMachineId ? { localBirthMachineId: input.localBirthMachineId } : {}),
    ...(options.creationAuthorization ? { creationAuthorization: options.creationAuthorization } : {}),
    ...(project ? { initialProjectKey: project.projectKey } : {}),
    metadata: {
      ...(starting ? applySessionLifecycle(birthMetadata, 'starting', startingAt) : birthMetadata),
      ...(checkout ? { workspaceId: checkout.workspaceId, projectId: checkout.projectKey } : {}),
      ...(projectSourceId === undefined ? {} : { projectSourceId }),
    },
    state: { controlledByUser: false },
    ...(options.initialAccess !== undefined ? { initialAccess: options.initialAccess } : {}),
    ...(initialTriggers !== undefined ? { initialTriggers } : {}),
    ...(preparedFinalSessionId ? { preparedFinalSessionId } : {}),
    ...(options.manager !== undefined ? { manager: options.manager } : {}),
    ...(options.primaryTeamId !== undefined ? { primaryTeamId: options.primaryTeamId } : {}),
    ...(options.teamCredentialBindings !== undefined
      ? { teamCredentialBindings: options.teamCredentialBindings }
      : {}),
    ...(options.sessionCreationCorrespondence
      ? { organizationPlacement: options.sessionCreationCorrespondence.recipe.organization }
      : {}),
  };
  let created: Awaited<ReturnType<ApiClient['getOrCreateSession']>>;
  try {
    if (preparePendingBirth) {
      const prepared = await preparePendingBirth(creationOptions);
      return {
        ok: true,
        session: {
          sessionId: prepared.sessionId,
          created: false,
          attachPayload: prepared.attachPayload,
          pendingBirth: { sessionCreationTag: SessionCreationTagV1Schema.parse(tag), submit: prepared.submit },
          options: withoutFreshSessionCreationFields({ ...options, existingSessionId: prepared.sessionId }),
        },
      };
    }
    created = await input.api.getOrCreateSession(creationOptions);
  } catch (error) {
    starting?.releasePreparation();
    if (error instanceof AccountModeDowngradeUnverifiedError || error instanceof SessionStoredContentError) {
      await starting?.discard().catch(() => undefined);
      await prepared?.releaseUnusedCustody?.().catch(() => undefined);
      return { ok: false, result: projectSpawnValidationFailure(error.code, error.message) };
    }
    const errorDetail = readSessionCreationTerminalSpawnErrorDetail(error);
    if (errorDetail) await starting?.discard().catch(() => undefined);
    if (errorDetail) {
      await prepared?.releaseUnusedCustody?.();
      return { ok: false, result: buildSessionCreationTerminalSpawnErrorResult(errorDetail, error) };
    }
    throw error;
  }
  if (!created) {
    starting?.releasePreparation();
    return {
      ok: false,
      result: {
        type: 'error',
        errorCode: SPAWN_SESSION_ERROR_CODES.SPAWN_FAILED,
        // The API's null result means offline mode at Session creation.
        // Pre-create currentness failures carry their typed detail above.
        errorMessage: 'Unable to start the Agent because the Happier server is unreachable (offline).',
      },
    };
  }
  const sessionId = created.id;
  const creationOutcome = created.sessionCreationOutcome;
  const createdHere = creationOutcome?.disposition === 'created';
  if (creationOutcome?.disposition === 'rejoined') await starting?.discard().catch(() => undefined);
  const committedStarting = createdHere ? starting : undefined;
  if (!committedStarting || !input.onCommitted) starting?.releasePreparation();
  await input.onCommitted?.({ sessionId, created: createdHere, starting: committedStarting });
  if (creationOutcome?.disposition === 'rejoined') await prepared?.releaseUnusedCustody?.();
  if (direct && created.currentStorageState !== 'machine_only') return { ok: false, result: keptByHome() };

  const witness = createdHere ? created.launchWitness : undefined;
  const selectedTeamModel = options.modelSelection?.v === 2 && options.modelSelection.ref.source === 'team_resource'
    ? options.modelSelection.ref
    : undefined;
  const requestedTeamResourceId = selectedTeamModel?.resourceId
    ?? findAssignedProviderModelCredentialBinding(options.teamCredentialBindings)?.resourceId;
  if (!creationOutcome || (createdHere && !witness)) {
    return { ok: false, result: requestedTeamResourceId
      ? projectSpawnValidationFailure('team_credential_provider_binding_unavailable')
      : projectDaemonSpawnUnavailable('daemon_invalid_response', 'The Home did not return the committed Session launch witness.') };
  }
  const attach = witness
    ? await buildExistingSessionAttachContext({
        ...witness, credentials: input.credentials,
      })
    : await resolveExistingSessionAttachContext({
        token: input.credentials.token, sessionId, credentials: input.credentials, signal,
        admittedE2ee: created.encryptionMode === 'e2ee',
      });
  const acceptedTeamModel = attach.ok ? attach.attachPayload.snapshot?.acceptedTeamCredentialBinding : null;
  const missingTeamModelWitness = requestedTeamResourceId !== undefined
    && (acceptedTeamModel?.slot.kind !== 'provider_model' || acceptedTeamModel.resourceId === null
      || (createdHere && acceptedTeamModel.resourceId !== requestedTeamResourceId));
  if (!attach.ok || missingTeamModelWitness) {
    return { ok: false, result: !attach.ok ? mapExistingSessionAttachFailureToSpawnError(attach) : projectSpawnValidationFailure('team_credential_provider_binding_unavailable') };
  }

  // Keep Account spawn custody through the exact first native install before
  // acceptance may retire the ingress or launch Agent work.
  let releaseNativeBindingOnLaunchFailure: (() => Promise<void>) | undefined;
  if (acceptedTeamModel?.resourceId && acceptedTeamModel.deliveryMode === 'vendor-native') {
    if (!input.prepareNativeTeamCredentialBinding) throw new SessionTeamCredentialLaunchUnavailableError();
    releaseNativeBindingOnLaunchFailure = await input.prepareNativeTeamCredentialBinding({ sessionId: created.id, created: createdHere, binding: acceptedTeamModel,
      // A person's own start stays unscoped; its operation still names who asked and what they signed.
      spawnActionContext: options.spawnActionContext ?? options.projectSetupOperation });
  }

  // The same operation continues launch, native open and original-input admission.
  // Only its individually opted-in observers can receive this committed proof.
  offerBirthReceipt(sessionId);

  const rejoined = !createdHere;
  const attached = attach.attachPayload.snapshot;
  const rawSession = witness?.rawSession;
  const committedLaunchTuple = witness?.accountEncryptionCurrentness && rawSession
    ? {
      accountEncryptionCurrentness: witness.accountEncryptionCurrentness,
      ownerReadAuthority: witness.ownerReadAuthority,
      rawSession: {
        id: rawSession.id,
        metadata: rawSession.metadata,
        metadataLayoutVersion: rawSession.metadataLayoutVersion,
        metadataVersion: rawSession.metadataVersion,
        ownerMetadata: rawSession.ownerMetadata,
        agentState: rawSession.agentState,
        agentStateVersion: rawSession.agentStateVersion,
        encryptionMode: rawSession.encryptionMode,
        dataEncryptionKey: rawSession.dataEncryptionKey,
        displayProjectionV1: rawSession.displayProjectionV1,
        effectiveAccess: rawSession.effectiveAccess,
        share: rawSession.share,
      },
    }
    : undefined;
  const openedBirthMetadata: OpenedBirthOwnerMetadata | undefined =
    witness?.openedBirth && typeof witness.rawSession.metadata === 'string'
      && attached?.ownerMetadata && attached.ownerMetadataEnvelope
      ? {
          accountEncryptionMode: witness.accountEncryptionMode,
          sharedMetadataCiphertext: witness.rawSession.metadata,
          sessionKeyEnvelope: witness.rawSession.dataEncryptionKey ?? null,
          ownerMetadata: attached.ownerMetadata,
          ownerMetadataEnvelope: attached.ownerMetadataEnvelope,
        }
      : undefined;
  // A rejoined Session keeps the identity its first launch persisted; without
  // one, the existing-Session identity owner repairs or refuses it.
  const identity = rejoined
    ? readConnectedServiceMaterializationIdentityFromMetadata(created.metadata)
    : mintedIdentity;
  const {
    connectedServiceMaterializationIdentityV1: _requestedIdentity,
    ...optionsWithoutIdentity
  } = options;
  return {
    ok: true,
    session: {
      ...(releaseNativeBindingOnLaunchFailure ? { releaseNativeBindingOnLaunchFailure } : {}),
      sessionId,
      created: createdHere,
      ...(committedStarting ? { starting: committedStarting } : {}),
      ...(createdHere && checkout ? { launchPlacement: { projectKey: checkout.projectKey, workspaceId: checkout.workspaceId } } : {}),
      ...(createdHere && created.machineAccessBindingCommittedFor
        ? { machineAccessBindingCommittedFor: created.machineAccessBindingCommittedFor } : {}),
      sessionCreationOutcome: creationOutcome,
      attachPayload: attached ? {
        ...attach.attachPayload,
        snapshot: {
          ...attached,
          sessionCreationOutcome: creationOutcome,
          ...(committedLaunchTuple ? { committedLaunchTuple } : {}),
        },
      } : attach.attachPayload,
      ...(openedBirthMetadata ? { openedBirthMetadata } : {}),
      ...(committedLaunchTuple && rawSession ? { registrationBirthRow: rawSession } : {}),
      options: {
        ...optionsWithoutIdentity,
        existingSessionId: sessionId,
        ...(identity ? { connectedServiceMaterializationIdentityV1: identity } : {}),
        attachMetadataIdentityPolicy: options.attachMetadataIdentityPolicy ?? 'replace_with_runtime_identity',
      },
    },
  };
}

/** Launch options for the runner attaching to a committed Session. */
export function withoutFreshSessionCreationFields(options: SpawnSessionOptions): SpawnSessionOptions {
  const {
    initialAccess: _initialAccess,
    initialTriggers: _initialTriggers,
    preparedFinalSessionId: _preparedFinalSessionId,
    initialTitle: _initialTitle,
    startProvenance: _startProvenance,
    startSettingsApplied: _startSettingsApplied,
    agentAccountSettings: _agentAccountSettings,
    authoringOrigin: _authoringOrigin,
    identity: _initialIdentity,
    memoryEnabled: _initialMemoryEnabled,
    approvalProfileId: _initialApprovalProfileId,
    approvalProfileTeamOrGroupDerived: _initialApprovalProfileTeamOrGroupDerived,
    promptStack: _initialPromptStack,
    manager: _manager,
    tellLeadWhenQuietAfterMs: _tellLeadWhenQuietAfterMs,
    sessionMessageCollect: _sessionMessageCollect,
    initialWorkCapacityLimit: _initialWorkCapacityLimit,
    initialSessionRolesV1: _initialSessionRolesV1,
    multiProviderPoolLaunchAdmission: _multiProviderPoolLaunchAdmission,
    originKind: _originKind,
    originSessionId: _originSessionId,
    originRunId: _originRunId,
    discussionParticipant: _discussionParticipant,
    discussionParticipantLaunch: _discussionParticipantLaunch,
    workDepth: _workDepth,
    primaryTeamId: _primaryTeamId,
    teamCredentialBindings: _teamCredentialBindings,
    creationAuthorization: _creationAuthorization,
    spawnActionContext: _spawnActionContext,
    ...attachOptions
  } = options;
  return attachOptions;
}
