import { REVIEW_APPLY_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { collectDiscussionAskedRequestPagesV1, projectDiscussionAskedRequestsV1 } from '@happier-dev/protocol/discussions/askedRequests';
import { isOwnWorkflowStartV1, readInitiatingActionCallerV1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { projectDiscussionGrantRecipientPreparationFailureV1 } from '@happier-dev/protocol/discussions/errors';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { DISCUSSION_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/discussions/idsV1';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { deriveDiscussionCreationDataKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { readCommentedArtifactIdV1, resolveDiscussionCreationModeV1, withDiscussionCreationAnchorV1 } from '@happier-dev/protocol/discussions/artifactCommentRecipientsV1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { AccountRecipientKeyUnavailableError } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { requireExternalActionHeaders } from '@/api/externalActionHeaderRefusal';
import axios from '@/api/client/credentialAxios';
import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { type Method } from 'axios';
import { randomUUID } from 'node:crypto';
import { z } from 'zod/mini';
import { ApprovalRequestOriginV1Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildDiscussionAttachmentBindingsV1, type DiscussionCreateRequestV1 } from '@happier-dev/protocol/discussions/api';
import { createAccountScopedCryptoMaterialSnapshotV1, openAccountScopedBlobCiphertextWithHistory, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { bindDiscussionActionHttpRequestV1, discussionActionOutputSchemaV1, hasProtectedDiscussionActionContextV1, prepareDiscussionOwnerTransferRequestV1, projectDiscussionTaskFirstPostV1, readDiscussionCandidatesV1, readDiscussionTaskAnchorV1 } from '@happier-dev/protocol/actions/discussionActionFamily';
import { internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isRpcMethodNotAvailableError } from '@happier-dev/protocol/rpcErrors';
import { readRpcRequestDisposition } from '@happier-dev/sync-client/rpc/rpcDisposition';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { prepareTaskDiscussionKeyV1, sealDiscussionArtifactWrappedKeyV1 } from '@happier-dev/protocol/discussions/taskKeys';
import { createCliTaskResourceOptions } from '@/api/client/taskResourceTransport';
import { admitCliDiscussionForMutation, openCliDiscussionKey, readCommittedDiscussionCreation } from './taskDiscussionKeys';
import { cryptoContext, openPayload } from './storedContent';
import { readHomeDomainConfirmedRollbackV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { SessionInputSourceSessionV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { buildDiscussionMutationRequestBodyV1, discussionCreateHasOtherReadersV1, DISCUSSION_EXACT_MESSAGE_KEY_CONTEXT_ACCEPT_V1, DISCUSSION_HTTP_PATHS_V1, DiscussionCreateResponseV1Schema, DiscussionDetailsResponseV1Schema, DiscussionErrorResponseV1Schema, DiscussionListResponseV1Schema, DiscussionMessagesResponseV1Schema, DiscussionAgentPostRequestV1Schema, DiscussionAgentPostResponseV1Schema, DiscussionAgentCreateRequestV1Schema, DiscussionAgentCreateResponseV1Schema, type DiscussionAgentPublisherRequestV1, type DiscussionAgentPublisherResponseV1, type DiscussionMessagesResponseV1, DiscussionPostResponseV1Schema, DiscussionReadResponseV1AnswerSchema } from '@happier-dev/protocol/discussions/api';
import { DISCUSSION_ACTION_INPUT_SCHEMAS_V1, DiscussionCreateInputV1Schema, DiscussionCreateResultV1Schema, DiscussionDetailsResultV1Schema, DiscussionListResultV1Schema, DiscussionOpenedMessageV1Schema, DiscussionOpenedSummaryV1Schema, DiscussionPostInputV1Schema, DiscussionPostResultV1Schema, DiscussionReadInputV1Schema, DiscussionReadResultV1Schema, DiscussionReadStateResultV1Schema, DiscussionRenameInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import { DiscussionMessageV1Schema, DiscussionSummaryV1Schema, type DiscussionSummaryV1 } from '@happier-dev/protocol/discussions/models';
import { DiscussionMessageContentV1StoredSchema, isDiscussionArtifactEditProposalContentV1, readDiscussionMentionedParticipantIdsV1, DiscussionTitleV1Schema, type DiscussionTitleV1 } from '@happier-dev/protocol/discussions/content';
import { deriveDiscussionMutationEqualityTagV1, serializeDiscussionMutationEqualityIntentV1 } from '@happier-dev/protocol/discussions/equality';
import { createDiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { DiscussionAddressingV1Schema } from '@happier-dev/protocol/discussions/references';
import { DISCUSSION_AUDIENCE_ACCEPT_V1, DiscussionInitialParticipantsV1Schema, DiscussionInviteResponseV1Reader, DiscussionParticipantsListResponseV1Schema,
  DiscussionPreparedInviteResponseV1Schema, DiscussionStoredInviteRequestV1Schema, DiscussionStoredParticipantsListResponseV1AnswerSchema,
  type DiscussionStoredParticipantsListResponseV1 } from '@happier-dev/protocol/discussions/participants';
import { createDiscussionParticipantLaunchSaltV1, discussionParticipantLaunchTagV1, DiscussionParticipantLaunchPayloadV1Schema,
  DiscussionParticipantNamePayloadV1Schema, DiscussionSealedParticipantLaunchV1Schema, isDiscussionCrewParticipantLaunch, isDiscussionSealedParticipantLaunch,
  matchesDiscussionParticipantLaunchReservationV1, projectDiscussionModelParticipantDisplayV1,
  type DiscussionParticipantLaunchReservationV1, type DiscussionSealedParticipantLaunchV1 } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { DiscussionAccessRecipientCensusResponseV1AnswerSchema, DiscussionRecipientKeyEnvelopeCommitResponseV1AnswerSchema } from '@happier-dev/protocol/discussions/access';
import { hasResourceAccessLevelV1, type ResourceRecipientKeyEnvelopeCommitInputV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { fetchAccountSealEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { refreshOwnResourceKeyCopyV1, requireAccountSealCurrentnessProofV1, runResourceRecipientKeyPreparationV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { ActionExecutorContext, ActionExecutorDeps, FeatureDecision } from '@happier-dev/protocol';
import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';
import { admitOwnItemPlainMode, isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client/account/accountModeAdmission';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { encryptWithDataKey, getRandomBytes } from '@/api/encryption';
import { createResourceDataKey, readOwnAccountXWingPublicKey, requireOwnAccountSealRecipient, ResourceDataKeyUnavailableError, withResourceContentRoot, type ResourceDataKey, type ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import { resolveCliAccountContentStorageContext, withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { resolveCliFeatureDecision, resolveCliFeatureDecisionForServer } from '@/features/featureDecisionService';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { sealSessionStoredContent, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionStoredContentCodec';
import { resolveExternalActionServerRequestHeaders, type ExternalActionHomeBinding } from '@/api/externalActionExecutionAuthorization';
import { deriveApprovedDiscussionMutationLocalId } from './discussionPublicationIdentity';
import { deriveCanvasCommentDiscussionCreationLocalIdV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { deriveWorkflowCanvasDiscussionLocalIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { readAxiosResponseErrorCode } from '@/api/client/readAxiosResponseErrorCode';
import { createWorkflowRunStorageClient } from '@/daemon/workflows/workflowRunStorageClient';
import { readWorkflowCanvasDiscussionAdmission, withWorkflowCanvasDiscussionReplay } from '@/daemon/workflows/workflowActionAdmission';
import type { CreatePluginInstallationPublisherHeader } from '@/plugins/installations/publisherProof';
import { projectDiscussionSecondOpinionPreviewInputV1 } from '@happier-dev/protocol/actions/executor/discussionSecondOpinion';
import { DiscussionSecondOpinionStartInputV1Schema } from '@happier-dev/protocol/discussions/secondOpinionActions';
import { DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1, DiscussionSecondOpinionPreviewResponseV1AnswerSchema } from '@happier-dev/protocol/discussions/secondOpinion';
import { DiscussionCandidatesListInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { isSessionTargetPreparationAction, SignedRootActionIdSchema } from '@happier-dev/protocol/actions/actionSpecs';
import { bindDiscussionSettingsResponderSlotsPathV1, DISCUSSION_SETTINGS_DEFAULT_RESPONDER_ACCEPT_V1 } from '@happier-dev/protocol/discussions/api';
import { DiscussionSettingsNegotiatedResponseV1Schema } from '@happier-dev/protocol/discussions/settings';
import type { DiscussionAddressV1 } from '@happier-dev/protocol/discussions/references';
import { areServerProfileIdentifiersEquivalent } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import { DiscussionAttachmentReadInputV1Schema, DiscussionAttachmentReadResponseV1Schema, DiscussionAttachmentReadResultV1Schema } from '@happier-dev/protocol/discussions/attachments';
import { readDiscussionAttachmentReferencesV1 } from '@happier-dev/protocol/discussions/content';
import type { BinaryBlobReferenceV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import { openResourceBinaryContent } from '@/api/encryption/resourceBinaryContent';
import { decodeBase64, encodeBase64 } from '@/api/encryption';
import { Readable } from 'node:stream';
import { DISCUSSION_UPLOAD_CONTENT_TYPE_V1, DISCUSSION_UPLOAD_PATH_V1 } from '@happier-dev/transfers';
import { createDiscussionAttachmentFileReader, prepareDiscussionAttachmentUpload, type DiscussionAttachmentSourceReader } from './discussionAttachmentUpload';
import type { DiscussionAttachmentSourceV1 } from '@happier-dev/protocol/discussions/attachments';
import type { DiscussionMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import { ActionExecuteFailureSchema, parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { bindDiscussionDraftReply } from './bindDiscussionDraftReply';
import { admitCreatedDiscussionRecipientsV1, admitDiscussionRecipientsV1, deriveDiscussionIdV1, readDiscussionTitleV1 } from '@happier-dev/protocol/discussions/sealedIdentityV1';
import { buildItemSharesKvKeyV1, createItemShareStoreV1, type ItemRecipientAdmissionV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { openShareRecordForRead } from '@/api/client/readShareRecord';

const diagnosticRequestId = z.uuid();
type DiscussionReadStage = 'summary' | 'messages' | 'request';
type DiscussionReadOptions = Readonly<{ stage?: DiscussionReadStage; accept?: string }>;
type DiscussionUnavailableDiagnostic =
  | Readonly<{ stage: 'feature'; blockerCode: FeatureDecision['blockerCode'];
      probeStatus: CliServerFeaturesSnapshot['status'] | 'missing';
      probeReason?: Extract<CliServerFeaturesSnapshot, { status: 'error' }>['reason']; httpStatus?: number }>
  | Readonly<{ stage: DiscussionReadStage } & ({ transport: 'timeout' | 'request_failed' } | { httpStatus: number })>;

function reportUnavailable(actionId: string, context: ActionExecutorContext, details: DiscussionUnavailableDiagnostic) {
  const requestId = diagnosticRequestId.safeParse(context.actionRequestId);
  logger.warnLocalFile('[Discussion] Action unavailable', { actionId,
    ...(requestId.success ? { actionRequestId: requestId.data } : {}), code: 'discussions_unavailable', ...details });
}

function failure(code: string) {
  return { ok: false as const, errorCode: code, error: code };
}

/** An encrypted Discussion whose key this Session didn't get. The Agent tells the person. */
const SESSION_WITHOUT_DISCUSSION_KEY = "This Session can't open this Discussion: it runs on another person's computer and has no key for it. Ask the person to remove this Session from the Discussion and invite it again in the app, or to write here instead.";

/** The Home's refusal of an Agent's Discussion or message, with what helps when its Session can't reach that Discussion. The Agent tells the person. */
function agentPublicationRefusal(code: string, publishes: 'discussion' | 'message') {
  if (code !== 'discussion_publication_context_unavailable') return failure(code);
  return { ...failure(code), error: publishes === 'discussion'
    ? "This Session can't start a Discussion. Ask the person to start it in the app, or in a new Session here if they have Full access to this computer."
    : "This Session can only post in its own Discussion. Ask the person to add it there, or to post in the app." };
}

/** A Session on another person's computer that came without its person's sign-in. */
export type SignedSessionDiscussions = Readonly<{ sessionId: string; accountId: string; encryptionMode: 'plain' | 'e2ee';
  /** For an encrypted person: the key of a Discussion that its start brought, or that came with a later invitation. */
  readDiscussionKey?: (discussionId: string, signal?: AbortSignal) => Promise<string | null> }>;

const SIGNED_SESSION_ACTIONS = new Set<string>(['discussion.read', 'discussion.attachment.read', 'discussion.post', 'discussion.reply']);

/** Such a Session reads and answers where it takes part, which the Home checks each time. Nothing else in Discussions is open to it. */
function refuseForSignedSession(actionId: string) {
  if (actionId === 'discussion.create') return agentPublicationRefusal('discussion_publication_context_unavailable', 'discussion');
  if (!SIGNED_SESSION_ACTIONS.has(actionId)) return { ...failure('discussion_read_denied'),
    error: 'This Session can only read and answer in its own Discussions. Ask the person to open the rest in the app.' };
  return null;
}

async function readSignedSessionKey(own: SignedSessionDiscussions, discussionId: unknown, signal?: AbortSignal): Promise<ResourceDataKey | null> {
  if (own.encryptionMode === 'plain') return { mode: 'plain', dataKey: null, dataEncryptionKey: null };
  const dataKey = typeof discussionId === 'string' ? await own.readDiscussionKey?.(discussionId, signal) : null;
  return dataKey ? { mode: 'e2ee', dataKey: decodeBase64(dataKey), dataEncryptionKey: '' } : null;
}

/** Preserve definite transport/domain failures across auxiliary reads. */
class DiscussionRequestError extends Error {
  constructor(readonly code: string) { super(code); }
}

/** Nothing was written when the Session has no running host, or when the request didn't leave. */
function publicationFailure(error: unknown) {
  return failure(isRpcMethodNotAvailableError(error) ? 'session_not_running'
    : readRpcRequestDisposition(error) === 'notSent' ? 'discussions_unavailable' : 'outcome_unknown');
}

function projectDiscussionActionFailure(error: unknown) {
  if (error instanceof SignedHomeAuthorizationHttpError) return error.failure;
  if (error instanceof DiscussionRequestError) return failure(error.code);
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') return failure(error.code);
  return failure('outcome_unknown');
}

type DiscussionActionFixedHome =
  | Readonly<{ serverId?: undefined; serverHttpBaseUrl?: undefined }>
  | Readonly<{ serverId: string; serverHttpBaseUrl: string }>;

/** Process-local reuse of content already opened by the same admitted hydration. */
type OpenedDiscussionAttachment = Readonly<{
  discussionId: string; messageId: string; reference: BinaryBlobReferenceV1; key: ResourceDataKey;
}>;
type DiscussionKeyRow = NonNullable<DiscussionMessagesResponseV1['keyContext']> & Pick<DiscussionSummaryV1, 'id'>
  & Partial<Pick<DiscussionSummaryV1, 'anchor'>>;
type DiscussionAction = NonNullable<ActionExecutorDeps['discussionAction']>;
type DiscussionInvocation = Parameters<DiscussionAction>[0] & Readonly<{
  onReadEncryptionMode?: (mode: ResourceDataKey['mode']) => void;
}>;
type DiscussionActionDeps = Readonly<{
  discussionAction: ((input: DiscussionInvocation) => Promise<unknown>) & Pick<DiscussionAction, 'prepareInput'>;
  readOpenedAttachment: (input: OpenedDiscussionAttachment & Readonly<{ throughSeq: number; signal: AbortSignal }>) => Promise<unknown>;
  readAttachmentContext: (input: Readonly<{ discussionId: string; signal: AbortSignal }>) => Promise<ResourceDataKey>;
}>;

/** C2 consumes one captured Home/Account settings observation, never a second check-in policy. */
export function createDiscussionAutonomousCheckInReader(options: Parameters<typeof createDiscussionActionDeps>[0] & Readonly<{
  capturedHomeIdentity?: Promise<string | null>;
}>) {
  const serverId = options.serverId ?? configuration.activeServerId;
  const homeIdentity = options.capturedHomeIdentity ?? Promise.resolve(options.serverIdentityId ?? null);
  const deps = createDiscussionActionDeps(options);
  return async (origin: DiscussionAddressV1): Promise<Readonly<{ afterTurns: number | null }> | undefined | null> => {
    try {
      const homeId = await homeIdentity;
      if (!areServerProfileIdentifiersEquivalent(origin.serverId, serverId,
        id => id === serverId || id === homeId ? homeId : null)) return null;
      const value = DiscussionSettingsNegotiatedResponseV1Schema.safeParse(await deps.discussionAction!({
        actionId: 'discussion.settings.get', input: { discussionId: origin.discussionId },
        context: { serverId, surface: 'cli', authority: 'account_automation' },
      }));
      return value.success && value.data.discussionId === origin.discussionId
        ? value.data.settings.coordination?.autonomousCheckIn : null;
    } catch { return null; }
  };
}

/**
 * Account/Home transport for independent Discussion resources. The server owns
 * access, participants, publication and retries; only the admitted recipient
 * envelope supplies the resource key. Optional Session anchors supply no keys.
 */
export function createDiscussionActionDeps(options: Readonly<{
  credentials: StoredCredentials;
  /** Session binding observation only needs the slot identity and Session ID. */
  projectParticipantRosterOnly?: true;
  /** Set instead of a person's sign-in: these calls carry the proof of this one Session. */
  signedSession?: SignedSessionDiscussions;
  /** Process-local byte capture for callers such as the UI that already selected a file. */
  readAttachmentSource?: DiscussionAttachmentSourceReader;
  serverHttpBaseUrl?: string;
  resolveServerFeaturesSnapshot?: () => CliServerFeaturesSnapshot | undefined | Promise<CliServerFeaturesSnapshot | undefined>;
  /** Actual current Session publisher, supplied by the host's custody owner. */
  postAgentMessage?: (request: DiscussionAgentPublisherRequestV1, options?: Readonly<{
    signal?: AbortSignal;
    approvedActionReplay?: ActionExecutorContext['approvedActionReplay'];
    /** Resolved by the exact Task lookup. Consumed only by the local daemon publication bridge. */
    taskThread?: Pick<DiscussionSummaryV1, 'id' | 'anchor'>;
  }>) => Promise<DiscussionAgentPublisherResponseV1>;
  /** The existing signed storage transport uses the local installation signer. */
  createWorkflowPublisherHeader?: CreatePluginInstallationPublisherHeader;
  /** Exact accepted Workflow custody, supplied only by its host publication owner. */
  postWorkflowMessage?: (request: Readonly<{ discussionId: string; request: import('@happier-dev/protocol/discussions/api').DiscussionPostRequestV1 }>,
    options: Readonly<{ signal?: AbortSignal; context: ActionExecutorContext;
      content: import('@happier-dev/protocol/discussions/content').DiscussionMessageContentV1 }>) => Promise<import('@happier-dev/protocol/discussions/api').DiscussionAgentPostResponseV1 | ActionExecuteFailure>;
}> & ExternalActionHomeBinding & DiscussionActionFixedHome): DiscussionActionDeps {
  if ((options.serverId === undefined) !== (options.serverHttpBaseUrl === undefined)
    || (options.serverId !== undefined && !options.serverId.trim())
    || (options.serverHttpBaseUrl !== undefined && !options.serverHttpBaseUrl.trim())) {
    throw new Error('fixed_action_server_target_incomplete');
  }
  const serverId = options.serverId ?? configuration.activeServerId;
  const serverUrl = (options.serverHttpBaseUrl ?? resolveServerHttpBaseUrl()).replace(/\/+$/, '');
  const discussionHomeId = options.serverIdentityId ?? serverId;
  const isSameHome = (candidateServerId: string) => areServerProfileIdentifiersEquivalent(candidateServerId, serverId,
    id => id === serverId || id === options.serverIdentityId ? options.serverIdentityId : null);

  const own = options.signedSession;

  async function openDiscussionKey(row: DiscussionKeyRow,
    history?: ResourceDataKeyHistory, readAnchor?: () => Promise<DiscussionSummaryV1['anchor']>, credentials = options.credentials): Promise<ResourceDataKey> {
    if (!row.keyReadiness) throw new DiscussionRequestError('encryption_material_unavailable');
    try { return await openCliDiscussionKey(credentials, row, history, readAnchor); }
    catch (error) {
      if (!history || error instanceof ResourceDataKeyUnavailableError) throw new DiscussionRequestError('encryption_material_unavailable');
      throw error;
    }
  }

  function projectMessage(key: ResourceDataKey, discussionId: string, input: unknown) {
    const stored = DiscussionMessageV1Schema.parse(input);
    const { content, reactions: _reactions, ...row } = stored;
    const opened = DiscussionMessageContentV1StoredSchema.safeParse(openPayload(cryptoContext(key), content));
    return DiscussionOpenedMessageV1Schema.parse({
      ...row, content: opened.success ? opened.data : null,
      messageRef: createDiscussionMessageRefV1({ serverId: discussionHomeId, discussionId }, stored),
    });
  }

  function createTransport({ actionId, context, signal }: Pick<Parameters<NonNullable<ActionExecutorDeps['discussionAction']>>[0], 'actionId' | 'context' | 'signal'>) {
    const binding = context.externalActionExecutionAuthorization?.binding;
    const root = SignedRootActionIdSchema.safeParse(binding?.actionId);
    // Roster preparation remains signed under its admitted containing operation.
    const sourceRead = root.success && root.data === 'session.transcript.get'
      && (actionId === 'discussion.get' || actionId === 'discussion.read')
      && hasProtectedDiscussionActionContextV1(context);
    const effectActionId = sourceRead ? root.data : actionId === 'discussion.participants.list' && root.success
      && (isSessionTargetPreparationAction(root.data) || root.data === 'discussion.post' || root.data === 'discussion.reply')
      ? root.data : actionId === 'discussion.create' && (binding?.actionId === 'discussion.post' && binding.discussionTask
        || binding?.actionId === REVIEW_APPLY_ACTION_ID_V1 && binding.reviewApplyTask) ? 'discussion.post' : actionId;
    const authorizationFor = (method: string, path: string, body?: unknown) => resolveExternalActionServerRequestHeaders({
      context, effectActionId, method, path, ...(body === undefined ? {} : { body }),
      daemonToken: options.credentials.token, serverIdentityId: options.serverIdentityId,
      ...(options.externalActionMachineRequestPrivateKey ? { privateKey: options.externalActionMachineRequestPrivateKey } : {}),
      ...(options.externalActionMachineInstallationId ? { installationId: options.externalActionMachineInstallationId } : {}),
    });
    async function rawRequest(method: string, path: string, body?: unknown, binary?: Readonly<{ body: AsyncIterable<Uint8Array>; contentType: string }>,
      { stage = 'request', accept }: DiscussionReadOptions = {}) {
      if (signal?.aborted) throw new DiscussionRequestError('cancelled');
      if (own) {
        // The same reads, asked for this Session: the Home answers them only while it takes part in the Discussion.
        if (method !== 'GET' || !path.startsWith('/v1/discussions/')) throw new DiscussionRequestError('discussion_read_denied');
        path = `/v2/sessions/${encodeURIComponent(own.sessionId)}/${path.slice('/v1/'.length)}`;
      }
      const authorization = authorizationFor(method, path, body);
      if (!authorization.ok) throw new DiscussionRequestError('not_authenticated');
      try {
        const data = binary ? Readable.from(binary.body) : body === undefined ? undefined
          : authorization.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER] ? body : JSON.stringify(body);
        return await axios.request<unknown>({ url: serverUrl + path, method: method as Method,
          ...(data === undefined ? {} : { data }),
          headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), ...authorization.headers,
            ...(accept === undefined ? {} : { Accept: accept }),
            'Content-Type': binary?.contentType ?? 'application/json' },
          timeout: configuration.sessionControlHttpTimeoutMs, validateStatus: () => true, signal,
        });
      } catch (error) {
        if (error instanceof SignedHomeAuthorizationHttpError) throw error;
        const code = method === 'GET' ? signal?.aborted ? 'cancelled' : 'discussions_unavailable' : 'outcome_unknown';
        if (code === 'discussions_unavailable') reportUnavailable(actionId, context, { stage,
          transport: classifyServerEndpointError(error).kind === 'timeout' ? 'timeout' : 'request_failed' });
        throw new DiscussionRequestError(code);
      }
    }
    async function request(bound: ReturnType<typeof bindDiscussionActionHttpRequestV1>, body = bound.body,
      binary?: Readonly<{ body: AsyncIterable<Uint8Array>; contentType: string }>, options: DiscussionReadOptions = {}): Promise<unknown> {
      const response = await rawRequest(bound.method, bound.path, body, binary, options);
      if (response.status !== 200) {
        if (response.status === 403 && response.data && typeof response.data === 'object'
          && 'error' in response.data && response.data.error === 'present_user_required') throw new DiscussionRequestError('present_user_required');
        const rollback = readHomeDomainConfirmedRollbackV1(response.status, response.data);
        const error = DiscussionErrorResponseV1Schema.safeParse(response.data);
        const code = rollback?.code ?? (error.success ? error.data.error
          : bound.method === 'GET' ? 'discussions_unavailable' : 'outcome_unknown');
        if (code === 'discussions_unavailable') reportUnavailable(actionId, context, { stage: options.stage ?? 'request', httpStatus: response.status });
        throw new DiscussionRequestError(code);
      }
      return response.data;
    }
    async function getSummary(discussionId: string) {
      const value = DiscussionDetailsResponseV1Schema.parse(await request(bindDiscussionActionHttpRequestV1('discussion.get', { discussionId }), undefined, undefined, { stage: 'summary' }));
      if (value.discussion.id !== discussionId) throw new DiscussionRequestError('discussion_content_unavailable');
      return value.discussion;
    }
    return { authorizationFor, rawRequest, request, getSummary };
  }

  function withDiscussionReadHistory<T>(transport: ReturnType<typeof createTransport>, signal: AbortSignal | undefined,
    use: (history: ResourceDataKeyHistory) => Promise<T>,
    admittedCurrentness?: Parameters<typeof withCliReadRecoveryHistory>[0]['admittedCurrentness'], credentials = options.credentials) {
    return withCliReadRecoveryHistory({ credentials, serverBaseUrl: serverUrl, signal, admittedCurrentness,
      resolveAuthorizationHeaders: () => {
        const authorization = transport.authorizationFor('GET', ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1);
        return authorization.ok ? authorization.headers : null;
      },
    }, async history => {
      try { return await use(history); }
      finally {
        if (signal?.aborted) throw new DiscussionRequestError('cancelled');
      }
    });
  }

  const executeDiscussionAction = async ({ actionId, input, context, signal, shares, onReadEncryptionMode }: DiscussionInvocation,
    transport: ReturnType<typeof createTransport>, openedAttachment?: OpenedDiscussionAttachment,
    history?: ResourceDataKeyHistory, ownKey?: ResourceDataKey): Promise<unknown> => {
    if (context.serverId && !isSameHome(context.serverId)) return failure('server_target_mismatch');
    const parsed = DISCUSSION_ACTION_INPUT_SCHEMAS_V1[actionId].safeParse(input);
    if (!parsed.success) return failure('discussion_invalid_content');
    const authorization = context.externalActionExecutionAuthorization;
    const signedBinding = authorization?.binding;
    const reviewTask = signedBinding?.actionId === REVIEW_APPLY_ACTION_ID_V1 ? signedBinding.reviewApplyTask : undefined;
    const requesterCredentials = reviewTask && authorization && authorization.binding.accountId !== readAccountIdFromToken(options.credentials.token)
      ? readRequesterAccountActionTransportContext(authorization)?.credentials
        ?? (authorization.binding.accountEncryptionMode === 'plain' ? { token: authorization.token, encryption: null } : undefined)
      : options.credentials;
    if (!requesterCredentials) return failure('encryption_material_unavailable');
    const credentials: StoredCredentials = requesterCredentials;
    const openKey = (row: DiscussionKeyRow) => openDiscussionKey(row, history, undefined, credentials);
    if (signedBinding?.actionId === actionId
        && !sameStrictJsonValue(signedBinding.discussionTask, 'anchorTask' in parsed.data ? parsed.data.anchorTask : undefined)) {
      return failure('discussion_access_forbidden');
    }
    if (signal?.aborted) return failure('cancelled');
    const isPost = actionId === 'discussion.post' || actionId === 'discussion.reply';
    const externalRequester = Boolean(context.externalActionCredential || signedBinding);
    const workflowCanvas = actionId === DISCUSSION_CREATE_ACTION_ID_V1 ? readWorkflowCanvasDiscussionAdmission(context) : undefined;
    const initiatingCaller = readInitiatingActionCallerV1(context.actionCaller);
    const accountWorkflowPost = isPost && initiatingCaller?.kind === 'workflowRun'
      && initiatingCaller.authorization?.principal.kind === 'host' && isOwnWorkflowStartV1(initiatingCaller);
    // A returned answer is the Agent's, also when an API token started its Run and the saved request names the API.
    const agentOrigin = !workflowCanvas && ((context.surface === 'agent' && !accountWorkflowPost)
      || initiatingCaller?.kind === 'session' || context.discussionReplyReturn !== undefined);
    const workflowReturn = context.discussionReplyReturn && 'kind' in context.discussionReplyReturn
      ? context.discussionReplyReturn : undefined;
    const usesAgentPublisher = agentOrigin && !(isPost && options.postWorkflowMessage && workflowReturn);
    if ((actionId === 'discussion.create' || isPost) && 'attachmentSources' in parsed.data
      && parsed.data.attachmentSources !== undefined && externalRequester) {
      // The publisher reads with the installed process's filesystem permissions.
      // A guest Session's permissions do not authorize those reads.
      const ownsSessionPublisher = usesAgentPublisher && options.postAgentMessage && !context.externalActionCredential
        && signedBinding && 'authentication' in signedBinding && signedBinding.accountId === signedBinding.custodianAccountId
        && signedBinding.sessionActionSource && initiatingCaller?.kind === 'session'
        && signedBinding.sessionActionOrigin?.caller.sessionId === initiatingCaller.sessionId;
      if (!ownsSessionPublisher) return failure('discussion_attachment_upload_authority_unavailable');
    }
    if (workflowCanvas?.acquireRequester) {
      const { acquireRequester, ...retained } = workflowCanvas;
      const requester = await acquireRequester(signal);
      if (!requester) return failure('requester_account_unavailable');
      try {
        return await createDiscussionActionDeps({ ...options, credentials: requester.credentials }).discussionAction!({
          actionId, input, context: withWorkflowCanvasDiscussionReplay(context, retained), signal,
        });
      } finally {
        try { await requester.release(); }
        catch { logger.warn('[discussions] Failed to release Workflow approval requester custody'); }
      }
    }
    const admittedSessionId = initiatingCaller?.kind === 'session' ? initiatingCaller.sessionId : context.defaultSessionId;
    const source = context.sessionInputSource !== null && typeof context.sessionInputSource === 'object'
      ? context.sessionInputSource as Record<string, unknown> : null;
    const protectedDiscussionContext = hasProtectedDiscussionActionContextV1(context);
    const origin = ApprovalRequestOriginV1Schema.safeParse(context.approvalOrigin);
    const publicationOptions = { ...(signal ? { signal } : {}),
      // Original caller defaults are host-only, not part of the private RPC ABI.
      ...(context.approvedActionReplay?.artifactId ? { approvedActionReplay: { artifactId: context.approvedActionReplay.artifactId } } : {}) };
    const omittedLocalId = (purpose: Parameters<typeof deriveApprovedDiscussionMutationLocalId>[0]['purpose']) =>
      context.approvedActionReplay && context.actionRequestId
        ? deriveApprovedDiscussionMutationLocalId({ requestId: context.actionRequestId, purpose }) : randomUUID();
    if (usesAgentPublisher && (isPost || actionId === 'discussion.create')) {
      if (!admittedSessionId) return failure('discussion_action_session_missing');
      if (context.defaultSessionId !== undefined && context.defaultSessionId !== admittedSessionId) {
        return failure('discussion_action_session_mismatch');
      }
      // A reviewed draft without a tool call replays with an explicit null origin.
      if (context.approvalOrigin !== undefined && context.approvalOrigin !== null) {
        if (!origin.success) return failure('discussion_action_approval_origin_invalid');
        if (origin.data.sessionId !== admittedSessionId) return failure('discussion_action_approval_session_mismatch');
      }
      if (!options.postAgentMessage) return failure('discussion_action_session_publisher_missing');
    }

    async function projectSummary(input: unknown, openedKey?: ResourceDataKey | null) {
      const { titleContent, firstMessage, taskKey, artifactKey, ...row } = DiscussionSummaryV1Schema.parse(input);
      let key: ResourceDataKey | null = null;
      let crypto: SessionStoredContentCryptoContext | null = null;
      try {
        key = openedKey === undefined ? await openKey({ ...row, taskKey, artifactKey }) : openedKey;
        crypto = key === null ? null : cryptoContext(key);
      } catch { /* Locked resources remain visible without disclosure. */ }
      const first = firstMessage === undefined ? {} : { firstMessage: firstMessage === null || key === null
        ? null : projectMessage(key, row.id, firstMessage) };
      const title = readDiscussionTitleV1(openPayload(crypto, titleContent), row.id)?.title ?? null;
      const latestMessage = row.latestMessage;
      if (latestMessage?.content !== undefined) {
        // U2's discussion.read is the bounded content port for an addressed turn. A current
        // summary is not a cutoff snapshot, including when returned by a mutation.
        const opened = protectedDiscussionContext ? null
          : DiscussionMessageContentV1StoredSchema.safeParse(openPayload(crypto, latestMessage.content));
        return DiscussionOpenedSummaryV1Schema.parse({ ...row, ...first, title,
          latestMessage: { ...latestMessage, content: opened?.success ? opened.data : null } });
      }
      return DiscussionOpenedSummaryV1Schema.parse({ ...row, ...first, title });
    }

    const { authorizationFor, rawRequest, request, getSummary } = transport;
    async function writeMutation(bound: ReturnType<typeof bindDiscussionActionHttpRequestV1>, operation: 'create' | 'post' | 'reply',
      body: unknown, content: DiscussionMessageContentV1, key: ResourceDataKey, discussionId?: string,
      sources?: readonly DiscussionAttachmentSourceV1[]): Promise<unknown> {
      const references = readDiscussionAttachmentReferencesV1(content);
      if (references.length === 0) return await request(bound, body);
      // Signed Agent attachments use the installed publisher before reaching this transport.
      if (externalRequester) throw new DiscussionRequestError('discussion_attachment_upload_authority_unavailable');
      const uploadRequest = operation === 'create' ? body : body && typeof body === 'object' ? { ...body, discussionId } : body;
      const prepared = prepareDiscussionAttachmentUpload({ operation, request: uploadRequest, key, references,
        readAttachmentSource: sources ? createDiscussionAttachmentFileReader({ references, sources }) : options.readAttachmentSource, signal });
      return await request({ method: 'POST', path: DISCUSSION_UPLOAD_PATH_V1, body: prepared.metadata }, prepared.metadata,
        { body: prepared.body, contentType: DISCUSSION_UPLOAD_CONTENT_TYPE_V1 });
    }
    function narrowRead<T extends Readonly<{ discussionId: string; throughSeq?: number }>>(args: T): T {
      const addressed = protectedDiscussionContext ? DiscussionAddressingV1Schema.safeParse(source?.discussionAddressing) : null;
      if (addressed && (!addressed.success || source?.sourceSessionId !== addressed.data.participantSessionId
        || admittedSessionId !== addressed.data.participantSessionId)) throw new DiscussionRequestError('discussion_read_denied');
      const cutoff = addressed?.success && addressed.data.discussionId === args.discussionId ? addressed.data.throughSeq : undefined;
      return cutoff === undefined ? args : { ...args, throughSeq: Math.min(args.throughSeq ?? cutoff, cutoff) };
    }
    const commitRecipientKeys = async (discussionId: string, body: ResourceRecipientKeyEnvelopeCommitInputV1) =>
      DiscussionRecipientKeyEnvelopeCommitResponseV1AnswerSchema.parse(await request({
        method: 'PUT', path: DISCUSSION_HTTP_PATHS_V1.recipientEnvelopes.replace(':discussionId', encodeURIComponent(discussionId)), body,
      }));
    /**
     * Opens a Discussion to write or share it. An admitted recipient can use their stored copy.
     * An owner's historical copy is resealed to their current key before use.
     */
    async function openKeyForWrite(row: DiscussionSummaryV1): Promise<ResourceDataKey> {
      await admitCliDiscussionForMutation({ credentials, row, serverUrl, signal, ownRequester: actsForOwnAccount || reviewTask !== undefined,
        readMessages: bound => request(bound, undefined, undefined, { stage: 'messages' }) });
      try { return await openKey(row); }
      catch (error) {
        if (!(error instanceof DiscussionRequestError) || error.code !== 'encryption_material_unavailable'
          || signedBinding || context.externalActionCredential) throw error;
        if (row.access !== 'owner') {
          if (!hasResourceAccessLevelV1(row.access, isPost ? 'comment' : 'edit')
            || readAccountE2eeCustody(options.credentials) !== 'active') throw error;
          const currentness = await fetchAccountEncryptionCurrentness({
            token: options.credentials.token, credentials: options.credentials, serverBaseUrl: serverUrl,
            ...(signal ? { signal } : {}),
          });
          if (currentness.mode !== 'e2ee') throw error;
          return await withDiscussionReadHistory(transport, signal, history => openDiscussionKey(row, history), currentness);
        }
        const { dataEncryptionKey } = row;
        const accountId = readAccountIdFromToken(options.credentials.token);
        if (!dataEncryptionKey || !accountId) throw error;
        return await withDiscussionReadHistory(transport, signal, async history => {
          const key = await openDiscussionKey(row, history);
          if (key.mode !== 'e2ee' || !key.historical) throw error;
          const homeId = options.serverIdentityId ?? await resolveServerProfileHomeIdentityId(serverId);
          if (!homeId) throw new DiscussionRequestError('recipient_key_unavailable');
          const currentness = await fetchAccountSealEncryptionCurrentness({ token: options.credentials.token, serverBaseUrl: serverUrl,
            ...(signal ? { signal } : {}) });
          const refreshed = await refreshOwnResourceKeyCopyV1({ purpose: 'discussion', dataKey: key.dataKey,
            openedDataEncryptionKey: dataEncryptionKey, randomBytes: getRandomBytes, ...(signal ? { signal } : {}),
            opensContent: dataKey => openTitle({ mode: 'e2ee', dataKey, dataEncryptionKey }, row) !== null,
            ownRecipient: await requireOwnAccountSealRecipient({ credentials: options.credentials, homeId, accountId,
              signedXWingRecipient: requireAccountSealCurrentnessProofV1(currentness) }),
            commit: body => commitRecipientKeys(row.id, body) });
          return { mode: 'e2ee', dataKey: key.dataKey, dataEncryptionKey: refreshed };
        });
      }
    }
    const openTitle = (key: ResourceDataKey, row: Pick<DiscussionSummaryV1, 'id' | 'titleContent'>) =>
      readDiscussionTitleV1(openPayload(cryptoContext(key), row.titleContent), row.id);
    const sealTitle = (key: ResourceDataKey, title: DiscussionTitleV1) => buildDiscussionMutationRequestBodyV1({
      kind: 'rename', titleContent: sealSessionStoredContent({ ...cryptoContext(key), payload: DiscussionTitleV1Schema.parse(title) }),
    });
    /** Opens a Discussion that the person shares now. A title from before its id was sealed, as a link review has, gets it first. */
    async function openForShare(row: DiscussionSummaryV1) {
      const key = await openKeyForWrite(row).catch(error => {
        if (isAccountModeDowngradeUnverifiedError(error)) throw error;
        return null;
      });
      let title = key && openTitle(key, row);
      if (key?.mode === 'e2ee' && title && title.discussionId === undefined) {
        title = { ...title, discussionId: row.id };
        await request(bindDiscussionActionHttpRequestV1('discussion.rename', { discussionId: row.id, title: title.title }), sealTitle(key, title));
      }
      return { row, title, key: title ? key : null };
    }
    // The record and a Document's own key belong to the Account of these credentials, so they can't answer for another requester.
    const actsForOwnAccount = !signedBinding || signedBinding.accountId === readAccountIdFromToken(options.credentials.token);
    let accountStorage: ReturnType<typeof resolveCliAccountContentStorageContext> | undefined;
    function readAccountStorage() {
      if (!actsForOwnAccount) throw new DiscussionRequestError('discussion_participant_launch_unavailable');
      accountStorage ??= resolveCliAccountContentStorageContext({
        credentials: options.credentials, serverBaseUrl: serverUrl, signal,
        request: () => rawRequest('GET', ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1),
      }).catch(error => {
        if (error instanceof Error && 'code' in error && error.code === 'account_storage_currentness_unavailable') {
          throw new DiscussionRequestError('discussion_participant_launch_unavailable');
        }
        throw error;
      });
      return accountStorage;
    }
    async function openParticipantLaunch(discussionId: string, participantSlotId: string,
      reserved: DiscussionSealedParticipantLaunchV1): Promise<DiscussionParticipantLaunchReservationV1 | null> {
      try {
        const account = await readAccountStorage();
        if (account.mode !== 'e2ee' || !account.material) return null;
        const opened = await openAccountScopedBlobCiphertextWithHistory({
          kind: 'discussion_participant_launch', material: account.material, ciphertext: reserved.launch,
          readPredecessorHistory: account.readPredecessorHistory,
        });
        const parsed = DiscussionParticipantLaunchPayloadV1Schema.safeParse(opened?.value);
        if (!parsed.success || parsed.data.discussionId !== discussionId || parsed.data.participantSlotId !== participantSlotId) return null;
        const reservation = { reserved, salt: parsed.data.salt, launch: parsed.data.launch };
        return matchesDiscussionParticipantLaunchReservationV1(reservation, parsed.data.launch) ? reservation : null;
      } catch {
        signal?.throwIfAborted();
        return null;
      }
    }
    function participantRoster(discussionId: string, value: DiscussionStoredParticipantsListResponseV1) {
      let discussionKey: Promise<ResourceDataKey | null> | undefined;
      async function openName(participantSlotId: string, ciphertext: string) {
        discussionKey ??= getSummary(discussionId).then(row => openKey(row)).catch(() => null);
        const key = await discussionKey;
        if (key?.mode !== 'e2ee') return undefined;
        const parsed = DiscussionParticipantNamePayloadV1Schema.safeParse(openPayload(cryptoContext(key), { t: 'encrypted', c: ciphertext }));
        return parsed.success && parsed.data.discussionId === discussionId && parsed.data.participantSlotId === participantSlotId
          ? parsed.data.name : undefined;
      }
      return Promise.all(value.participants.map(async slot => {
        if ('launch' in slot) {
          if (!isDiscussionSealedParticipantLaunch(slot.launch)) {
            if (options.projectParticipantRosterOnly) return slot;
            const account = await readAccountStorage().catch(() => undefined);
            if (account?.mode === 'plain') return slot;
            const { launch: _launch, ...identity } = slot;
            return { ...identity, display: projectDiscussionModelParticipantDisplayV1(slot.launch), launchUnavailable: true as const };
          }
          const { participantSlotId } = slot.participant;
          const { launch: _launch, ...identity } = slot;
          const { agentIdentity, modelId, name } = slot.launch;
          const reservation = options.projectParticipantRosterOnly
            ? null : await openParticipantLaunch(discussionId, participantSlotId, slot.launch);
          if (reservation) return { ...identity, launch: reservation.launch };
          const openedName = name?.t === 'plain' ? name.v
            : name && !options.projectParticipantRosterOnly ? await openName(participantSlotId, name.c) : undefined;
          return { ...identity, display: { agentIdentity, ...(modelId === undefined ? {} : { modelId }),
            ...(openedName === undefined ? {} : { name: openedName }) },
            ...(options.projectParticipantRosterOnly ? {} : { launchUnavailable: true as const }) };
        }
        if (!('display' in slot)) return slot;
        const { sealedName, ...shared } = slot;
        const name = sealedName && !options.projectParticipantRosterOnly
          ? await openName(shared.participant.participantSlotId, sealedName) : undefined;
        return name === undefined ? shared : { ...shared, display: { ...shared.display, name } };
      }));
    }
    /** Hands the key to the people this person chose who still wait. Anybody else's own choice stays theirs to deliver. */
    async function deliverRecordedShares(row: DiscussionSummaryV1, key: ResourceDataKey) {
      const title = openTitle(key, row);
      if (!title?.discussionId || !actsForOwnAccount) return;
      const record = await openShareRecordForRead({ credentials: options.credentials, serverBaseUrl: serverUrl, ...(signal ? { signal } : {}) }, buildItemSharesKvKeyV1('discussion'));
      const recorded = record.mode === 'e2ee' ? await createItemShareStoreV1('discussion', record.transport).read() : null;
      if (recorded?.items.some(item => item.id === row.id)) await prepareRecipients(row, key, admitDiscussionRecipientsV1(recorded, title));
    }
    async function prepareRecipients(discussion: DiscussionSummaryV1, key: ResourceDataKey | null, admits: ItemRecipientAdmissionV1) {
      if (discussion.encryptionMode === 'plain') return;
      const accountId = signedBinding?.accountId ?? readAccountIdFromToken(options.credentials.token);
      if (!accountId) throw new DiscussionRequestError('not_authenticated');
      const path = (template: string) => template.replace(':discussionId', encodeURIComponent(discussion.id));
      await runResourceRecipientKeyPreparationV1({
        purpose: 'discussion', admits,
        actor: { accountId, readXWingPublicKey: () => readOwnAccountXWingPublicKey(options.credentials) },
        homeId: options.serverIdentityId ?? await resolveServerProfileHomeIdentityId(serverId) ?? undefined,
        dataKey: key?.dataKey ?? null, openedDataEncryptionKey: key?.dataEncryptionKey ?? null, randomBytes: getRandomBytes, signal,
        readCensus: async () => DiscussionAccessRecipientCensusResponseV1AnswerSchema.parse(await request({
          method: 'GET', path: path(DISCUSSION_HTTP_PATHS_V1.recipientCensus), body: undefined,
        })),
        validateIdentity: census => {
          if (census.discussionId !== discussion.id || census.ownerAccountId !== discussion.ownerAccountId
            || census.encryptionMode !== discussion.encryptionMode) throw new DiscussionRequestError('discussion_content_unavailable');
        },
        dataKeyChangedError: () => new DiscussionRequestError('discussion_data_key_changed'),
        commit: body => commitRecipientKeys(discussion.id, body),
      });
    }

    try {
      let decision: Awaited<ReturnType<typeof resolveCliFeatureDecisionForServer>>['decision'];
      let serverSnapshot: CliServerFeaturesSnapshot | undefined;
      if (options.resolveServerFeaturesSnapshot) {
        try { serverSnapshot = await options.resolveServerFeaturesSnapshot(); } catch { serverSnapshot = undefined; }
        decision = resolveCliFeatureDecision({ featureId: 'sessions.conversations',
          ...(serverSnapshot ? { serverSnapshot } : {}) });
      } else {
        const resolved = await resolveCliFeatureDecisionForServer({
          featureId: 'sessions.conversations', serverUrl,
          ...(context.externalActionCredential ? { resolveAuthorizationHeaders: (request: Readonly<{ method: 'GET'; path: string }>) => {
            const authorization = authorizationFor(request.method, request.path);
            return requireExternalActionHeaders(authorization);
          } } : {}),
        });
        decision = resolved.decision;
        serverSnapshot = resolved.serverSnapshot;
      }
      if (decision.state !== 'enabled') {
        if (decision.state === 'unknown') reportUnavailable(actionId, context, { stage: 'feature',
          blockerCode: decision.blockerCode, probeStatus: serverSnapshot?.status ?? 'missing',
          ...(serverSnapshot?.status === 'error' ? { probeReason: serverSnapshot.reason,
            ...(serverSnapshot.httpStatus === undefined ? {} : { httpStatus: serverSnapshot.httpStatus }) } : {}) });
        return failure(decision.state === 'unknown' ? 'discussions_unavailable' : 'unsupported_action');
      }
      if (actionId === 'discussion.candidates.list') {
        const accountId = context.externalActionExecutionAuthorization?.binding.accountId ?? readAccountIdFromToken(options.credentials.token);
        if (!accountId) return failure('not_authenticated');
        return await readDiscussionCandidatesV1({ scope: { serverId, accountId }, isSameHome,
          args: DiscussionCandidatesListInputV1Schema.parse(parsed.data), signal,
          request: requestInput => request({ ...requestInput, body: requestInput.body }) });
      }
      if (actionId === 'discussion.second_opinion.start') {
        const args = DiscussionSecondOpinionStartInputV1Schema.parse(parsed.data);
        if (args.intent !== 'preview') return failure('unsupported_action');
        return DiscussionSecondOpinionPreviewResponseV1AnswerSchema.parse(await request({ method: 'POST',
          path: DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1,
          body: projectDiscussionSecondOpinionPreviewInputV1(args) }));
      }
      // Results name the canonical Home, as message refs do; a local profile alias is not portable.
      const envelope = { v: 1 as const, serverId: discussionHomeId };
      let actionInput: unknown = parsed.data;
      let taskThread: DiscussionSummaryV1 | null = null;
      if (actionId !== 'discussion.list' && 'anchorTask' in parsed.data && parsed.data.anchorTask) {
        const { anchorTask, ...operands } = parsed.data;
        const readTaskThread = () => readDiscussionTaskAnchorV1(anchorTask, signedBinding?.accountId ?? readAccountIdFromToken(options.credentials.token) ?? '', request);
        taskThread = await readTaskThread();
        let retryLocalId: string | undefined;
        if (taskThread === null && actionId === 'discussion.post' && !workflowReturn && !protectedDiscussionContext) {
          const post = DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.post'].parse(parsed.data);
          const localId = post.localId ?? omittedLocalId('post');
          const createInput = projectDiscussionTaskFirstPostV1(parsed.data, localId);
          const created = await discussionAction({ actionId: 'discussion.create', input: createInput, context, signal });
          const value = DiscussionCreateResultV1Schema.safeParse(created);
          if (value.success) return DiscussionPostResultV1Schema.parse({ ...envelope,
            message: value.data.firstMessage, messageSeq: value.data.discussion.messageSeq });
          const refusal = ActionExecuteFailureSchema.safeParse(created);
          if (!refusal.success || refusal.data.errorCode !== 'discussion_task_thread_exists') return created;
          taskThread = await readTaskThread();
          retryLocalId = localId;
        }
        if (!taskThread) return failure('discussion_not_found');
        actionInput = { ...operands, discussionId: taskThread.id, ...(retryLocalId ? { localId: retryLocalId } : {}) };
      }
      const bound = bindDiscussionActionHttpRequestV1(actionId, actionInput);
      if (actionId === 'discussion.settings.get' || actionId === 'discussion.settings.set') {
        const value = DiscussionSettingsNegotiatedResponseV1Schema.parse(await request(
          // A signed call is admitted for the Action's own path only; it sees no waiting member, like an older client.
          signedBinding ? bound : { ...bound, path: bindDiscussionSettingsResponderSlotsPathV1(bound.path) }, bound.body, undefined,
          { accept: DISCUSSION_SETTINGS_DEFAULT_RESPONDER_ACCEPT_V1 }));
        const args = DISCUSSION_ACTION_INPUT_SCHEMAS_V1[actionId].parse(actionInput);
        return value.discussionId === args.discussionId ? value : failure('discussion_not_found');
      }

      if (actionId === 'discussion.participants.list') {
        const args = DISCUSSION_ACTION_INPUT_SCHEMAS_V1[actionId].parse(actionInput);
        const value = DiscussionStoredParticipantsListResponseV1AnswerSchema.parse(await request(bound, undefined, undefined,
          args.includeAudience ? { accept: DISCUSSION_AUDIENCE_ACCEPT_V1 } : undefined));
        if (value.discussionId !== args.discussionId) return failure('discussion_not_found');
        return DiscussionParticipantsListResponseV1Schema.parse({ ...value, participants: await participantRoster(args.discussionId, value) });
      }
      if (actionId === 'discussion.list') {
        const value = DiscussionListResponseV1Schema.parse(await request(bound));
        const discussions = await Promise.all(value.discussions.map(row => projectSummary(row)));
        return DiscussionListResultV1Schema.parse({ ...envelope, discussions, nextCursor: value.nextCursor,
          incomplete: discussions.some(row => row.title === null || row.latestMessage?.content === null) });
      }
      if (actionId === 'discussion.get') {
        const value = DiscussionDetailsResponseV1Schema.parse(await request(bound));
        const key = await openKey(value.discussion).catch(() => null);
        const discussion = await projectSummary(value.discussion, key);
        if (key?.mode === 'e2ee' && !key.historical && value.discussion.recipientKeyPreparationRequired === true) {
          // Home projects demand from the current audience, bindings and envelopes.
          // Keep a readable result when maintenance is unavailable; a later
          // demanded open retries through the same fenced owner.
          try { await deliverRecordedShares(value.discussion, key); } catch { /* retry on a later open */ }
        }
        return DiscussionDetailsResultV1Schema.parse({ ...envelope, discussion });
      }
      if (actionId === 'discussion.create') {
        const args = withDiscussionCreationAnchorV1(DiscussionCreateInputV1Schema.parse(parsed.data));
        if (args.firstMessage.returnedEdition) return failure('discussion_post_denied');
        const participants = args.participants === undefined ? undefined : DiscussionInitialParticipantsV1Schema.parse(args.participants);
        const localId = workflowCanvas ? deriveWorkflowCanvasDiscussionLocalIdV1(workflowCanvas.creation.source)
          : args.firstMessage.localId ?? omittedLocalId('first_message');
        const creationLocalId = workflowCanvas && args.anchor?.kind === 'canvas'
          ? deriveCanvasCommentDiscussionCreationLocalIdV1({ ref: args.anchor.canvas.ref, localId })
          : args.creationLocalId ?? omittedLocalId('creation');
        const internalTask = args.anchor?.kind === 'task' && isInternalTaskReferenceV1(args.anchor.entry) ? args.anchor.entry : null;
        const currentness = !internalTask ? await fetchAccountEncryptionCurrentness({
          credentials: options.credentials, token: options.credentials.token, serverBaseUrl: serverUrl, allowCredentialRecovery: false, signal,
          request: () => rawRequest('GET', ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1),
        }) : null;
        const commentedArtifactId = readCommentedArtifactIdV1(args);
        const accountId = signedBinding?.accountId ?? readAccountIdFromToken(options.credentials.token);
        const ownCreation = actsForOwnAccount && !internalTask && !commentedArtifactId && !discussionCreateHasOtherReadersV1({
          creatorAccountId: accountId, participants,
        });
        const existing = !ownCreation && signedBinding?.discussionTask === undefined && reviewTask === undefined
          && (workflowCanvas || args.creationLocalId || context.approvedActionReplay) && (currentness?.mode === 'e2ee' || internalTask)
          ? await readCommittedDiscussionCreation(creationLocalId, request) : null;
        const followsItemMode = commentedArtifactId !== null && !isDiscussionArtifactEditProposalContentV1(args.firstMessage.content);
        if (!followsItemMode && args.expectedItemEncryptionMode !== undefined) return failure('discussion_invalid_content');
        const commentedItem = commentedArtifactId && existing?.encryptionMode !== 'e2ee' && actsForOwnAccount && args.expectedItemEncryptionMode !== 'plain'
          ? await runWithServerHttpBaseUrl(serverUrl, () => createCredentialedAccountArtifactStore(options.credentials,
            { serverIdentityId: options.serverIdentityId }).openCommentedItem(commentedArtifactId, signal)) : null;
        // Signed for somebody else, the item can't be read here: their Account's mode applies, and the Home refuses one that doesn't match.
        if (followsItemMode && actsForOwnAccount && !existing && !args.expectedItemEncryptionMode && !commentedItem) return failure('discussion_content_unavailable');
        let ownerContentPublicKeyFingerprint: string | undefined;
        let taskKey: DiscussionCreateRequestV1['taskKey'] = existing?.taskKey ? { wrappedDiscussionKey: existing.taskKey.wrappedDiscussionKey } : undefined;
        let key: ResourceDataKey;
        if (existing) {
          if (existing.encryptionMode === 'plain'
            && (!followsItemMode || (args.expectedItemEncryptionMode ?? commentedItem?.mode) !== 'plain')) {
            const ownAccountId = readAccountIdFromToken(options.credentials.token);
            const taskOwnerId = internalTask && ownAccountId ? internalTaskOwnerAccountIdV1(internalTask, ownAccountId) : null;
            const foreignTask = taskOwnerId !== null && taskOwnerId !== ownAccountId && existing.ownerAccountId === taskOwnerId;
            const ownsRequest = actsForOwnAccount && !foreignTask;
            admitOwnItemPlainMode({ own: ownsRequest, custody: readAccountE2eeCustody(options.credentials) });
          }
          key = await openKey(existing);
        } else if (internalTask) {
          if (!accountId) return failure('not_authenticated');
          const prepare = (readHistory?: ResourceDataKeyHistory) => prepareTaskDiscussionKeyV1(internalTask,
            createCliTaskResourceOptions({ credentials,
              serverBaseUrl: serverUrl, accountId, signal, readHistory, requireCurrent: () => signal?.throwIfAborted(),
              resolveAuthorizationHeaders: ({ method, path, body }) => {
                const auth = authorizationFor(method, path, body);
                return auth.ok ? auth.headers : null;
              } }));
          const prepared = readAccountE2eeCustody(credentials) === 'active'
            ? await withDiscussionReadHistory(transport, signal, prepare, undefined, credentials) : await prepare();
          taskKey = prepared.taskKey;
          key = prepared.mode === 'plain' ? { mode: 'plain', dataKey: null, dataEncryptionKey: null }
            : { mode: 'e2ee', dataKey: prepared.dataKey, dataEncryptionKey: prepared.taskKey.wrappedDiscussionKey };
        } else {
          const mode = resolveDiscussionCreationModeV1(currentness!.mode,
            followsItemMode ? args.expectedItemEncryptionMode ?? commentedItem?.mode : undefined);
          if (mode === 'e2ee') {
            let accountRecipient;
            const homeId = options.serverIdentityId ?? await resolveServerProfileHomeIdentityId(serverId);
            if (!homeId || !accountId) throw new DiscussionRequestError('recipient_key_unavailable');
            try {
              accountRecipient = await requireOwnAccountSealRecipient({ credentials: options.credentials,
                signedXWingRecipient: currentness!.signedXWingRecipient, homeId, accountId });
            } catch (error) {
              if (error instanceof AccountRecipientKeyUnavailableError) throw new DiscussionRequestError(error.code);
              throw error;
            }
            signal?.throwIfAborted();
            let dataKey: Uint8Array | undefined;
            if (ownCreation) {
              if (!options.credentials.encryption) return failure('encryption_material_unavailable');
              dataKey = withResourceContentRoot(options.credentials.encryption, root =>
                deriveDiscussionCreationDataKeyV1(root, { homeId, accountId, creationLocalId }));
            }
            key = await createResourceDataKey({ credentials: options.credentials, mode, purpose: 'discussion', accountRecipient, dataKey });
          } else {
            key = { mode: 'plain', dataKey: null, dataEncryptionKey: null };
          }
          if (key.mode === 'e2ee' && key.recipientFingerprint) ownerContentPublicKeyFingerprint = key.recipientFingerprint;
        }
        const createdId = key.mode === 'e2ee' && accountId ? deriveDiscussionIdV1({ createdByAccountId: accountId, creationLocalId, anchor: args.anchor }) : null;
        if (existing && createdId && existing.id !== createdId) return failure('outcome_unknown');
        const title = DiscussionTitleV1Schema.parse({ v: 1, title: args.title, ...(createdId ? { discussionId: createdId } : {}) });
        const mentions = readDiscussionMentionedParticipantIdsV1(args.firstMessage.content);
        const firstMessage = { localId, content: args.firstMessage.content, mentionedAccountIds: args.firstMessage.mentionedAccountIds ?? mentions.mentionedAccountIds,
          mentionedSessionIds: args.firstMessage.mentionedSessionIds ?? mentions.mentionedSessionIds,
          ...buildDiscussionAttachmentBindingsV1(args.firstMessage.content, key.mode === 'plain' ? 'plain' : 'encrypted'),
          ...(args.firstMessage.replyTarget === undefined ? {} : { replyTarget: args.firstMessage.replyTarget }) };
        const equality = (canonicalIntent: string) => key.mode === 'e2ee'
          ? { kind: 'e2eeTag' as const, tag: deriveDiscussionMutationEqualityTagV1({ dataKey: key.dataKey, canonicalIntent }) } : undefined;
        const crypto = cryptoContext(key);
        const body = buildDiscussionMutationRequestBodyV1({
          kind: 'create', creationLocalId, replayOnly: args.replayOnly, titleContent: sealSessionStoredContent({ ...crypto, payload: title }),
          creationEqualityEvidenceV1: equality(serializeDiscussionMutationEqualityIntentV1({ kind: 'create', title, firstMessage, anchor: args.anchor, participants })),
          ...(args.anchor === undefined ? {} : { anchor: args.anchor }),
          ...(participants === undefined ? {} : { participants }),
          ...(taskKey ? { taskKey } : key.mode === 'e2ee' && ownerContentPublicKeyFingerprint ? { dataEncryptionKey: key.dataEncryptionKey,
            expectedOwnerContentPublicKeyFingerprint: ownerContentPublicKeyFingerprint } : {}),
          ...(commentedItem?.mode === 'e2ee' && createdId && key.mode === 'e2ee' && ownerContentPublicKeyFingerprint ? { artifactWrappedKey: await sealDiscussionArtifactWrappedKeyV1(createdId, key.dataKey,
            commentedItem.dataKey, async (value, itemKey) => encodeBase64(encryptWithDataKey(value, itemKey))) } : {}),
          firstMessage: { ...firstMessage, reviewedAudience: args.firstMessage.reviewedAudience,
            authoredContent: firstMessage.content, content: sealSessionStoredContent({ ...crypto, payload: firstMessage.content }),
            requestEqualityEvidenceV1: equality(serializeDiscussionMutationEqualityIntentV1({ kind: 'post', ...firstMessage })) },
        });
        let value;
        if (workflowCanvas) {
          const { source, producer } = workflowCanvas.creation;
          const storage = createWorkflowRunStorageClient({ token: options.credentials.token, machineId: workflowCanvas.machineId,
            serverHttpBaseUrl: serverUrl,
            ...(options.createWorkflowPublisherHeader ? { createPublisherHeader: options.createWorkflowPublisherHeader } : {}) });
          try {
            value = DiscussionCreateResponseV1Schema.parse(await storage.execute({ operation: 'discussion.canvas.create',
              runId: source.result.runId, source, producer, request: body }, { signal }));
          } catch (error) {
            const code = readAxiosResponseErrorCode(error);
            if (code) return failure(code);
            throw error;
          }
        } else if (agentOrigin) {
          if (!args.replayOnly && readDiscussionAttachmentReferencesV1(firstMessage.content).length && !args.attachmentSources) return failure('discussion_attachment_source_unavailable');
          if (!options.postAgentMessage) return failure('discussion_action_session_publisher_missing');
          if (!admittedSessionId) return failure('discussion_action_session_missing');
          const toolCallId = origin.success ? origin.data.toolCallId : context.actionRequestId;
          let response;
          try {
            response = DiscussionAgentCreateResponseV1Schema.parse(await options.postAgentMessage(DiscussionAgentCreateRequestV1Schema.parse({
              v: 1, operation: 'create', sessionId: admittedSessionId, request: body,
              ...(args.attachmentSources ? { attachmentSources: args.attachmentSources } : {}),
              ...(context.runtimeRunId ? { runId: context.runtimeRunId } : {}), ...(toolCallId ? { toolCallId } : {}),
            }), publicationOptions));
          } catch (error) {
            const failure = parseActionExecuteFailure(error);
            if (failure) return failure;
            if (error instanceof DiscussionRequestError || (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string')) throw error;
            return publicationFailure(error);
          }
          if (!response.ok) return agentPublicationRefusal(response.error, 'discussion');
          value = response.value;
        } else {
          value = DiscussionCreateResponseV1Schema.parse(args.replayOnly ? await request(bound, body)
            : await writeMutation(bound, 'create', body, firstMessage.content, key, undefined, args.attachmentSources));
        }
        if (createdId && value.discussion.id !== createdId) return failure('outcome_unknown');
        // The create transaction already includes every chosen grant. Key
        // delivery then uses the admitted resource census, never a fake one.
        const encryptedItemOwnerId = commentedItem?.mode === 'e2ee' ? commentedItem.ownerAccountId : undefined;
        if (!args.replayOnly && !taskKey && key.mode === 'e2ee' && discussionCreateHasOtherReadersV1({
          creatorAccountId: accountId, artifactOwnerAccountId: encryptedItemOwnerId, participants })) {
          try {
            const chosen = admitCreatedDiscussionRecipientsV1(openTitle(key, value.discussion), participants);
            await prepareRecipients(value.discussion, key, recipientId => chosen(recipientId) || recipientId === encryptedItemOwnerId);
          } catch (error) {
            if (error instanceof DiscussionRequestError || (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string')) throw error;
            return failure('outcome_unknown');
          }
        }
        return DiscussionCreateResultV1Schema.parse({ ...envelope, discussion: await projectSummary(value.discussion, key),
          firstMessage: projectMessage(key, value.discussion.id, value.firstMessage) });
      }
      if (actionId === 'discussion.read') {
        const args = DiscussionReadInputV1Schema.parse(actionInput);
        const boundedArgs = narrowRead(args);
        const cutoff = boundedArgs.throughSeq;
        const requestKeyContext = !ownKey && boundedArgs.messageId !== undefined && !taskThread && !signedBinding && !context.externalActionCredential;
        const preOpenedKey = requestKeyContext ? null : ownKey ?? await openKey(taskThread ?? await getSummary(args.discussionId));
        const first = DiscussionMessagesResponseV1Schema.parse(await request(bindDiscussionActionHttpRequestV1('discussion.read', boundedArgs),
          undefined, undefined, { stage: 'messages', ...(requestKeyContext ? { accept: DISCUSSION_EXACT_MESSAGE_KEY_CONTEXT_ACCEPT_V1 } : {}) }));
        if (cutoff !== undefined && (first.messageSeq > cutoff || first.messages.some(message => message.seq > cutoff))) {
          return failure('discussion_content_unavailable');
        }
        const value = args.askedRequestFields
          ? await collectDiscussionAskedRequestPagesV1(first, boundedArgs, async selection =>
            DiscussionMessagesResponseV1Schema.parse(await request(bindDiscussionActionHttpRequestV1('discussion.read', selection),
              undefined, undefined, { stage: 'messages' })))
          : first;
        if (!value) return failure('discussion_content_unavailable');
        // A returned key context, including a locked one, owns the key. Its item identity comes from the summary anchor.
        const key = preOpenedKey ?? (value.messages.length
          ? value.keyContext
            ? await openDiscussionKey({ ...value.keyContext, id: args.discussionId }, history, async () => (await getSummary(args.discussionId)).anchor)
            : await openKey(await getSummary(args.discussionId))
          : null);
        const messages = key ? value.messages.map(row => projectMessage(key, args.discussionId, row)) : [];
        if (ownKey && messages.length && messages.reduce((newest, row) => row.seq > newest.seq ? row : newest).content === null) {
          return { ...failure('encryption_material_unavailable'), error: SESSION_WITHOUT_DISCUSSION_KEY };
        }
        const result = DiscussionReadResultV1Schema.parse({ ...envelope, discussionId: args.discussionId, messages,
          hasMoreOlder: value.hasMoreOlder, messageSeq: value.messageSeq, incomplete: messages.some(row => row.content === null) });
        if (key) onReadEncryptionMode?.(key.mode);
        if (!args.askedRequestFields) return result;
        const accountId = own?.accountId ?? signedBinding?.accountId ?? readAccountIdFromToken(options.credentials.token);
        if (!accountId) return failure('discussion_content_unavailable');
        return { ...result, messages: [], askedRequests: projectDiscussionAskedRequestsV1(result, accountId, { ...boundedArgs, askedRequestFields: args.askedRequestFields }) };
      }
      if (actionId === 'discussion.attachment.read') {
        const args = narrowRead(DiscussionAttachmentReadInputV1Schema.parse(parsed.data));
        const summary = openedAttachment || ownKey ? null : await getSummary(args.discussionId);
        const key = openedAttachment?.key ?? ownKey ?? await openKey(summary!);
        let reference: BinaryBlobReferenceV1 | undefined;
        if (openedAttachment) {
          if (openedAttachment.discussionId !== args.discussionId || openedAttachment.messageId !== args.messageId
            || openedAttachment.reference.blobId !== args.blobId) throw new DiscussionRequestError('discussion_content_unavailable');
          reference = openedAttachment.reference;
        } else {
          const value = DiscussionMessagesResponseV1Schema.parse(await request(bindDiscussionActionHttpRequestV1('discussion.read', {
            discussionId: args.discussionId, messageId: args.messageId,
            ...(args.throughSeq === undefined ? {} : { throughSeq: args.throughSeq }),
          })));
          const row = value.messages.find(row => row.id === args.messageId && row.discussionId === args.discussionId
            && (args.throughSeq === undefined || row.seq <= args.throughSeq));
          const opened = row ? projectMessage(key, args.discussionId, row) : null;
          reference = opened?.content ? readDiscussionAttachmentReferencesV1(opened.content).find(file => file.blobId === args.blobId) : undefined;
        }
        if (!reference) throw new DiscussionRequestError('discussion_content_unavailable');
        const response = DiscussionAttachmentReadResponseV1Schema.parse(await request(bindDiscussionActionHttpRequestV1(actionId, args)));
        if (response.blobId !== reference.blobId) throw new DiscussionRequestError('discussion_content_unavailable');
        if ('removedByAccountId' in response) return response;
        let bytes: Uint8Array;
        try { bytes = await openResourceBinaryContent(key, reference, response.content); }
        catch { throw new DiscussionRequestError('discussion_content_unavailable'); }
        if (summary) {
          const current = await getSummary(args.discussionId);
          if (!current.keyReadiness || current.encryptionMode !== summary.encryptionMode || current.dataEncryptionKey !== summary.dataEncryptionKey) {
            throw new DiscussionRequestError('discussion_content_unavailable');
          }
        }
        signal?.throwIfAborted();
        return DiscussionAttachmentReadResultV1Schema.parse({ blobId: reference.blobId, bytesBase64: encodeBase64(bytes),
          mime: reference.mime, sizeBytes: reference.sizeBytes, sha256: reference.sha256 });
      }
      if (isPost) {
        const args = DiscussionPostInputV1Schema.parse(actionInput);
        if (args.returnedEdition) return failure('discussion_post_denied');
        const key = ownKey ?? await openKeyForWrite(taskThread ?? await getSummary(args.discussionId));
        const mentions = readDiscussionMentionedParticipantIdsV1(args.content);
        const intent = { content: args.content, mentionedAccountIds: args.mentionedAccountIds ?? mentions.mentionedAccountIds,
          mentionedSessionIds: args.mentionedSessionIds ?? mentions.mentionedSessionIds,
          ...buildDiscussionAttachmentBindingsV1(args.content, key.mode === 'plain' ? 'plain' : 'encrypted'),
          ...(args.replyTarget === undefined ? {} : { replyTarget: args.replyTarget }) };
        const postRequest = buildDiscussionMutationRequestBodyV1({
          kind: 'post', ...intent, localId: args.localId ?? omittedLocalId('post'), reviewedAudience: args.reviewedAudience,
          content: sealSessionStoredContent({ ...cryptoContext(key), payload: args.content }),
          authoredContent: args.content,
          ...(key.mode === 'e2ee' ? { requestEqualityEvidenceV1: { kind: 'e2eeTag',
            tag: deriveDiscussionMutationEqualityTagV1({ dataKey: key.dataKey,
              canonicalIntent: serializeDiscussionMutationEqualityIntentV1({ kind: 'post', ...intent }) }) } } : {}),
        });
        let value;
        if (options.postWorkflowMessage && workflowReturn) {
          if (readDiscussionAttachmentReferencesV1(args.content).length) return failure('discussion_attachment_source_unavailable');
          let response;
          try {
            const raw = await options.postWorkflowMessage({ discussionId: args.discussionId, request: postRequest },
              { context, content: args.content, ...(signal ? { signal } : {}) });
            const refusal = ActionExecuteFailureSchema.safeParse(raw);
            if (refusal.success) return failure(refusal.data.errorCode);
            response = DiscussionAgentPostResponseV1Schema.parse(raw);
          }
          catch (error) {
            if (error instanceof DiscussionRequestError || (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string')) throw error;
            return failure('outcome_unknown');
          }
          if (!response.ok) return failure(response.error);
          value = response.value;
        } else if (agentOrigin) {
          if (readDiscussionAttachmentReferencesV1(args.content).length && !args.attachmentSources) return failure('discussion_attachment_source_unavailable');
          if (!options.postAgentMessage) return failure('discussion_action_session_publisher_missing');
          if (!admittedSessionId) return failure('discussion_action_session_missing');
          const toolCallId = origin.success ? origin.data.toolCallId : context.actionRequestId;
          let response;
          try {
            response = DiscussionAgentPostResponseV1Schema.parse(await options.postAgentMessage(DiscussionAgentPostRequestV1Schema.parse({
              v: 1, sessionId: admittedSessionId, discussionId: args.discussionId, request: postRequest,
              ...(args.attachmentSources ? { attachmentSources: args.attachmentSources } : {}),
              ...(context.discussionReplyReturn ? { replyReturn: context.discussionReplyReturn } : {}),
              ...(context.runtimeRunId ? { runId: context.runtimeRunId } : {}), ...(toolCallId ? { toolCallId } : {}),
            }), { ...publicationOptions, ...(taskThread ? { taskThread: { id: taskThread.id, anchor: taskThread.anchor } } : {}) }));
          } catch (error) {
            if (error instanceof DiscussionRequestError || (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string')) throw error;
            return publicationFailure(error);
          }
          if (!response.ok) {
            const refusal = agentPublicationRefusal(response.error, 'message');
            return refusal.errorCode === 'discussion_audience_changed' ? { ...refusal, effectAttempted: false as const } : refusal;
          }
          value = response.value;
        } else value = DiscussionPostResponseV1Schema.parse(await writeMutation(bound,
          actionId === 'discussion.reply' ? 'reply' : 'post', postRequest, args.content, key, args.discussionId, args.attachmentSources));
        return DiscussionPostResultV1Schema.parse({ ...envelope, message: projectMessage(key, args.discussionId, value.message), encryptionMode: key.mode, messageSeq: value.messageSeq });
      }
      if (actionId === 'discussion.owner.transfer') {
        const args = DISCUSSION_ACTION_INPUT_SCHEMAS_V1[actionId].parse(parsed.data);
        const row = await getSummary(args.discussionId);
        if (row.encryptionMode !== 'e2ee' || row.access !== 'owner' || row.ownerAccountId === args.accountId) {
          return discussionActionOutputSchemaV1(actionId).parse(await request(bound, { accountId: args.accountId, e2ee: null }));
        }
        const ownerAccountId = context.externalActionExecutionAuthorization?.binding.accountId
          ?? readAccountIdFromToken(options.credentials.token);
        if (!ownerAccountId) return failure('recipient_key_unavailable');
        const key = await openKeyForWrite(row);
        if (key.mode !== 'e2ee') return failure('recipient_key_unavailable');
        const path = DISCUSSION_HTTP_PATHS_V1.recipientCensus.replace(':discussionId', encodeURIComponent(row.id));
        const census = DiscussionAccessRecipientCensusResponseV1AnswerSchema.parse(await request({ method: 'GET', path, body: undefined }));
        const body = await prepareDiscussionOwnerTransferRequestV1({ discussionId: row.id, ownerAccountId,
          accountId: args.accountId, homeId: options.serverIdentityId ?? await resolveServerProfileHomeIdentityId(serverId),
          openedKey: key, census, randomBytes: getRandomBytes,
          readOwnAccountXWingPublicKey: () => readOwnAccountXWingPublicKey(options.credentials) });
        return discussionActionOutputSchemaV1(actionId).parse(await request(bound, body));
      }
      if (actionId === 'discussion.rename') {
        const args = DiscussionRenameInputV1Schema.parse(parsed.data);
        const row = await getSummary(args.discussionId);
        const key = await openKeyForWrite(row);
        const current = openTitle(key, row);
        // The new title keeps the id that the old one was sealed with.
        if (key.mode === 'e2ee' && !current) return failure('discussion_content_unavailable');
        const value = DiscussionDetailsResponseV1Schema.parse(await request(bound, sealTitle(key, { v: 1, title: args.title,
          ...(current?.discussionId ? { discussionId: current.discussionId } : {}) })));
        return DiscussionDetailsResultV1Schema.parse({ ...envelope, discussion: await projectSummary(value.discussion) });
      }
      if (actionId === 'discussion.archive' || actionId === 'discussion.restore') {
        const value = DiscussionDetailsResponseV1Schema.parse(await request(bound));
        return DiscussionDetailsResultV1Schema.parse({ ...envelope, ...value, discussion: await projectSummary(value.discussion) });
      }
      if (actionId === 'discussion.read_state.set') {
        return DiscussionReadStateResultV1Schema.parse({ ...envelope, cursor: DiscussionReadResponseV1AnswerSchema.parse(await request(bound)) });
      }
      const needsPreparation = shares && (actionId === 'discussion.invite' || actionId === 'discussion.access.grants.set');
      // Grant admission does not depend on content-key availability. The
      // shared preparer preserves missing-key readiness without inventing an
      // envelope; content mutations still require a real opened resource key.
      const shared = needsPreparation && 'discussionId' in parsed.data && typeof parsed.data.discussionId === 'string'
        ? await openForShare(await getSummary(parsed.data.discussionId)) : null;
      let preparedInvite: z.infer<typeof DiscussionPreparedInviteResponseV1Schema> | undefined;
      if (actionId === 'discussion.invite') {
        const inviteInput = DISCUSSION_ACTION_INPUT_SCHEMAS_V1[actionId].parse(actionInput);
        const { discussionId, participant } = inviteInput;
        if (participant.kind === 'model') {
          const { participantSlotId, launch } = participant;
          const account = await readAccountStorage();
          if (account.mode === 'e2ee') {
            if (!account.material) return failure('discussion_participant_launch_unavailable');
            const roster = DiscussionStoredParticipantsListResponseV1AnswerSchema.parse(await request(
              bindDiscussionActionHttpRequestV1('discussion.participants.list', { discussionId })));
            if (roster.discussionId !== discussionId) return failure('discussion_not_found');
            const existing = roster.participants.find(slot => slot.participant.kind === 'model'
              && slot.participant.participantSlotId === participantSlotId);
            let prior: DiscussionParticipantLaunchReservationV1 | null = null;
            if (existing) {
              if (!('launch' in existing) || !isDiscussionSealedParticipantLaunch(existing.launch)) {
                return failure('discussion_participant_launch_unavailable');
              }
              prior = await openParticipantLaunch(discussionId, participantSlotId, existing.launch);
              if (!prior) return failure('discussion_participant_launch_unavailable');
            }
            const salt = prior?.salt ?? createDiscussionParticipantLaunchSaltV1();
            const { name, ...publicSelection } = projectDiscussionModelParticipantDisplayV1(launch);
            const row = name ? shared?.row ?? await getSummary(discussionId) : undefined;
            const nameKey = name && row ? await openKeyForWrite(row) : undefined;
            const nameContent = name && nameKey ? nameKey.mode === 'plain' ? { t: 'plain' as const, v: name }
              : sealSessionStoredContent({ ...cryptoContext(nameKey), payload: { discussionId, participantSlotId, name } })
              : undefined;
            const sealed = DiscussionSealedParticipantLaunchV1Schema.parse({
              kind: 'sealed', ...publicSelection, ...(nameContent ? { name: nameContent } : {}),
              ...(isDiscussionCrewParticipantLaunch(launch) ? { crewInvitation: true } : {}),
              launch: sealAccountScopedBlobCiphertext({ kind: 'discussion_participant_launch', material: account.material,
                writePolicy: account.admittedWritePolicy, randomBytes: getRandomBytes,
                payload: { discussionId, participantSlotId, salt, launch } }),
              tag: discussionParticipantLaunchTagV1(launch, salt),
            });
            const body = DiscussionStoredInviteRequestV1Schema.parse({
              participant: { kind: 'model', participantSlotId, launch: sealed },
              ...('answerPolicy' in inviteInput && inviteInput.answerPolicy ? { answerPolicy: inviteInput.answerPolicy } : {}),
            });
            const acceptedInvite = DiscussionInviteResponseV1Reader.safeParse(await request(bound, body));
            if (!acceptedInvite.success) return failure('discussion_invalid_content');
            const value = acceptedInvite.data;
            if (value.discussionId !== discussionId || value.modelParticipant?.participant.participantSlotId !== participantSlotId) {
              return failure('discussion_invalid_content');
            }
            if (!isDiscussionSealedParticipantLaunch(value.modelParticipant.launch)) {
              return failure('discussion_participant_launch_unavailable');
            }
            const accepted = DiscussionSealedParticipantLaunchV1Schema.safeParse(value.modelParticipant.launch);
            if (!accepted.success) return failure('discussion_invalid_content');
            const reservation = { reserved: accepted.data, salt, launch };
            if (!matchesDiscussionParticipantLaunchReservationV1(reservation, launch)
              || !sameStrictJsonValue(accepted.data, sealed) && !sameStrictJsonValue(accepted.data, prior?.reserved)) {
              return failure('discussion_participant_launch_unavailable');
            }
            preparedInvite = DiscussionPreparedInviteResponseV1Schema.parse({ ...value,
              modelParticipant: { ...value.modelParticipant, launch, launchReservation: reservation } });
          }
        }
      }
      const value = actionId === 'discussion.invite'
        ? preparedInvite ?? DiscussionInviteResponseV1Reader.parse(await request(bound))
        : discussionActionOutputSchemaV1(actionId).parse(await request(bound));
      if (shared) {
        try { await prepareRecipients(shared.row, shared.key, admitDiscussionRecipientsV1(shares, shared.title)); }
        catch (error) { return { ...failure(projectDiscussionGrantRecipientPreparationFailureV1(error)), effectAttempted: true }; }
      }
      return value;
    } catch (error) {
      return projectDiscussionActionFailure(error);
    }
  };
  const discussionAction = async (input: DiscussionInvocation, openedAttachment?: OpenedDiscussionAttachment): Promise<unknown> => {
    if (own) {
      const refused = refuseForSignedSession(input.actionId);
      if (refused) return refused;
      const asked: unknown = input.input;
      let ownKey: ResourceDataKey | null;
      try {
        ownKey = await readSignedSessionKey(own, asked !== null && typeof asked === 'object' && 'discussionId' in asked ? asked.discussionId : undefined, input.signal);
      } catch (error) { return projectDiscussionActionFailure(error); }
      return ownKey ? executeDiscussionAction(input, createTransport(input), openedAttachment, undefined, ownKey)
        : { ...failure('encryption_material_unavailable'), error: SESSION_WITHOUT_DISCUSSION_KEY };
    }
    const transport = createTransport(input);
    if (openedAttachment || getActionSpec(input.actionId).sideEffectClass !== 'read') {
      return executeDiscussionAction(input, transport, openedAttachment);
    }
    return withDiscussionReadHistory(transport, input.signal,
      history => executeDiscussionAction(input, transport, undefined, history)).catch(projectDiscussionActionFailure);
  };
  const preparedDiscussionAction = Object.assign(discussionAction, {
    prepareInput: async ({ actionId, input, context, readAnswerPolicy }: Parameters<NonNullable<NonNullable<ActionExecutorDeps['discussionAction']>['prepareInput']>>[0]) => {
      const bound = await bindDiscussionDraftReply({ actionId, input, context, serverId, serverIdentityId: options.serverIdentityId,
        discussionAction,
        // The participants list isn't among this Session's calls. The Home refuses a post that its person wants to see first.
        readAnswerPolicy: own ? async () => {
          const discussionId = SessionInputSourceSessionV1Schema.safeParse(context.sessionInputSource).data?.discussionAddressing?.discussionId;
          return discussionId === undefined ? null : { ok: true, discussionId, answerPolicy: 'when_addressed', informationalReturn: false };
        } : readAnswerPolicy, credentials: options.credentials, serverHttpBaseUrl: serverUrl });
      if ('failure' in bound) return bound.failure;
      if (bound.actionId !== 'discussion.post' && bound.actionId !== 'discussion.reply') return failure('invalid_parameters');
      return { actionId: bound.actionId, input: bound.input,
        ...(bound.context.actionRequestId ? { actionRequestId: bound.context.actionRequestId } : {}),
        ...(bound.context.discussionReplyReturn ? { discussionReplyReturn: bound.context.discussionReplyReturn } : {}) };
    },
  });
  return { discussionAction: preparedDiscussionAction, readAttachmentContext: async input => {
    if (own) {
      const ownKey = await readSignedSessionKey(own, input.discussionId, input.signal);
      if (!ownKey) throw new DiscussionRequestError('encryption_material_unavailable');
      return ownKey;
    }
    const transport = createTransport({ actionId: 'discussion.attachment.read',
      context: { surface: 'cli', authority: 'account_automation', serverId }, signal: input.signal });
    return await withDiscussionReadHistory(transport, input.signal,
      async history => openDiscussionKey(await transport.getSummary(input.discussionId), history));
  }, readOpenedAttachment: async input => await discussionAction({ actionId: 'discussion.attachment.read',
    input: { discussionId: input.discussionId, messageId: input.messageId, blobId: input.reference.blobId, throughSeq: input.throughSeq },
    context: { surface: 'cli', authority: 'account_automation', serverId }, signal: input.signal }, input) };
}
