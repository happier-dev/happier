import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import {
  ENCRYPTED_DATA_KEY_LEGACY_TAG,
  ENCRYPTED_DATA_KEY_OTHER_TAG,
  readEncryptedDataKeyEnvelopeV1Base64Tag,
} from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { createAccountPqEnrollmentSigningInput, createAccountPqPossessionSigningInput } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { decodeDiscussionUploadMetadataV1, readBinaryUploadFrameV1, DISCUSSION_UPLOAD_PATH_V1,
  DISCUSSION_UPLOAD_CONTENT_TYPE_V1 } from '@happier-dev/transfers';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { openResourceBinaryContent } from '@/api/encryption/resourceBinaryContent';
import { deriveDiscussionMutationEqualityTagV1, serializeDiscussionMutationEqualityIntentV1 } from '@happier-dev/protocol/discussions/equality';
import tweetnacl from 'tweetnacl';
import { emptyItemSharesV1, setItemShareAudiencesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { editItemShares } from '@/api/client/readShareRecord';
import { createActionExecutor, FeaturesResponseSchema, accountSettingsParse, type ActionExecutorDeps } from '@happier-dev/protocol';
import { DISCUSSION_EXACT_MESSAGE_KEY_CONTEXT_ACCEPT_V1, DiscussionCreateRequestV1Schema, DiscussionMessagesResponseV1Schema, DiscussionPostRequestV1Schema, DiscussionAgentCreateRequestV1Schema, DiscussionAgentPostRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { DISCUSSION_DEFAULT_PAGE_SIZE_V1 } from '@happier-dev/protocol/discussions/query';
import { DiscussionSummaryV1Schema, type DiscussionMessageV1 } from '@happier-dev/protocol/discussions/models';
import { DiscussionRecipientKeyEnvelopeCommitInputV1Schema, type DiscussionRecipientKeyEnvelopeCommitInputV1 } from '@happier-dev/protocol/discussions/access';
import { DiscussionSecondOpinionPreviewV1Schema } from '@happier-dev/protocol/discussions/secondOpinion';
import { CoordinationMessageRefV1Schema } from '@happier-dev/protocol/discussions/messageRefs';
import { resolveVerifiedResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { ResourceCurrentAccountRecipientV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { computeAccountEncryptionMigrateKeyFingerprintV1, convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import type { Credentials } from '@/persistence';
import {
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  type ExternalActionExecutionAuthorizationV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import { markRpcRequestDisposition } from '@happier-dev/sync-client/rpc/rpcDisposition';

const { axiosRequest, axiosGet, axiosPost } = vi.hoisted(() => ({ axiosRequest: vi.fn(), axiosGet: vi.fn(), axiosPost: vi.fn() }));
// Keep Axios URL resolution real for the credential transport. Substitute the network calls.
vi.mock('axios', async importOriginal => {
  const { default: axios } = await importOriginal<typeof import('axios')>();
  return { default: {
    defaults: {}, getUri: axios.getUri.bind(axios), isAxiosError: axios.isAxiosError,
    interceptors: { request: { use: vi.fn() } },
    request: axiosRequest, get: axiosGet, post: axiosPost,
  } };
});

import { createDiscussionActionDeps, createDiscussionAutonomousCheckInReader } from './discussionActionDeps';
import { DiscussionAgentPublisherRequestV1Schema } from './discussionAgentPublisher';
import { createResourceDataKey, openResourceDataKey, openResourceDataKeyEnvelope, type ResourceDataKey } from '@/api/encryption/resourceDataKey';
import { decodeBase64, decryptWithDataKey, encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { createTwiceReplacedRecoveryAccount } from '@/testkit/auth/rotatedRecoveryAccount';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { openDiscussionArtifactWrappedKeyV1, openDiscussionTaskWrappedKeyV1, sealDiscussionArtifactWrappedKeyV1, sealDiscussionTaskWrappedKeyV1 } from '@happier-dev/protocol/discussions/taskKeys';
import { deriveDiscussionIdV1 } from '@happier-dev/protocol/discussions/sealedIdentityV1';
import { artifactReadResponse, storedDocumentHeaderRow } from '@/testkit/http/artifactHome';
import { deriveKey } from '@/utils/deriveKey';
import { openSessionStoredContent, sealSessionStoredContent, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionStoredContentCodec';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createAccountSealCurrentnessFixture, createCurrentSessionProjectionRecordFixture, createSessionReadBatchResponseFixture } from '@/testkit/backends/sessionFixtures';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { createDiscussionReplyReturnPublisher } from './discussionReplyReturnPublisher';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { projectWorkflowDiscussionResultContentV1 } from '@happier-dev/protocol/workflows/workflowDiscussionPublicationV1';
import { deriveWorkflowDiscussionReplyLocalIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { materializeWorkflowAcceptedSnapshotV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
  sealWorkflowCheckpointStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol';
import { createWorkflowRunStorageTestkit } from '@/daemon/workflows/workflowRunStorage.testkit';
import { createWorkflowRunRecoveryReader } from '@/daemon/workflows/recovery';
import { createWorkflowDiscussionResultPublisher } from '@/daemon/workflows/workflowDiscussionPublication';
import { resolveSessionTransportContext } from '@/session/services/resolveSessionTransportContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { logger } from '@/ui/logger';
import { DiscussionOwnerTransferRequestV1Schema, DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import * as sessionRpc from '@/session/transport/rpc/sessionRpc';
import { DiscussionMachinePublicationV2Schema, type DiscussionAgentPostPublicationV1,
  type DiscussionWorkflowPostPublicationV1 } from '@happier-dev/protocol/discussions/api';
import { SessionMessageReplyAccountMutationV1Schema, SessionMessageReplyReadResultV1Schema, deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createCliActionExecutorHarness } from '@/session/actions/createCliActionExecutorHarness';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decideApprovalRequestTransition } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { createDaemonApprovalExecutionOriginCurrentness, createDaemonExternalActionTargetResolver } from '@/daemon/externalActions/daemonExternalActionTargetResolver';
import { fetchAccountProfile } from '@/api/accountProfile';
import { AccountProfileSchema } from '@happier-dev/protocol';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { createTodoItemV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { deriveBoxPublicKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';

const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`, encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };
const keyless = { token: credentials.token, encryption: null };
const context = { serverId: 'server-1', surface: 'cli' as const, authority: 'present_user' as const };
const plain = { mode: 'plain' as const, ctx: null };
const features = { status: 'ready' as const, features: FeaturesResponseSchema.parse({
  features: { sessions: { enabled: true, conversations: { enabled: true } }, sharing: { enabled: true, session: { enabled: true } } }, capabilities: {},
}) };
const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Hello' }] };
const createInput = {
  creationLocalId: 'creation-1', title: 'Title',
  firstMessage: { localId: 'message-1', content },
};
/** The Home and the creator's device derive the same id. */
const discussionId = deriveDiscussionIdV1({ createdByAccountId: 'account-1', creationLocalId: createInput.creationLocalId })!;
let ownerFingerprint: string;
const currentness = (mode: 'plain' | 'e2ee') => ({
  mode, version: 1, signingKeyFingerprint: mode === 'e2ee' ? 'a'.repeat(64) : null,
  contentKeyFingerprint: mode === 'e2ee' ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(ownerFingerprint) : null, updatedAt: 1,
  recipientEnvelopeReadiness: mode === 'plain' ? { status: 'unavailable', reason: 'plain_account' } : { status: 'available' },
});

const discussionHomeId = 'srv_discussion_test';

function readDiscussionCurrentnessFixture(url: URL) {
  const path = url.pathname + url.search;
  return path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 || path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1;
}

async function enrolledDiscussionReader(homeId: string, accountId: string, contentRoot: Uint8Array) {
  const identity = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(52));
  const pqSeed = new Uint8Array(32).fill(53);
  const xWing = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot));
  const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
  const binding = { v: 1 as const, homeId, accountId, ed25519Pk: encode(identity.publicKey), predecessorInstallations: [],
    mlDsa65Pk: encode(await deriveAccountMlDsa65PublicKey(pqSeed)), xWingDraft11Pk: encode(xWing.publicKey) };
  const projection = { recipientEd25519Pk: binding.ed25519Pk, signedXWingRecipient: { binding,
    incumbentSignature: encode(tweetnacl.sign.detached(createAccountPqEnrollmentSigningInput(binding), identity.secretKey)),
    possessionSignature: encode(await signAccountMlDsa65(createAccountPqPossessionSigningInput(binding), pqSeed, tweetnacl.randomBytes)) } };
  const verified = await resolveVerifiedResourceRecipientV1({ ...projection, homeId, accountId });
  if (!verified) throw new Error('Expected a verified Discussion recipient fixture');
  return {
    projection,
    row: { ...projection, recipientAccountId: accountId,
      contentKey: { status: 'unavailable', reason: 'encryption_setup_required' } as const,
      contentPublicKeyFingerprint: verified.bindingFingerprint },
  };
}

async function discussionCreateFixture(mode: 'plain' | 'e2ee',
  contentRoot = deriveAccountContentRootV2(credentials.encryption.secret)) {
  const homeId = discussionHomeId;
  const accountId = 'account-1';
  const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  const caller = mode === 'plain' ? { ...keyless, token } : { ...credentials, token };
  const recipient = mode === 'e2ee' ? await enrolledDiscussionReader(homeId, accountId, contentRoot) : null;
  const currentnessResponse = AccountEncryptionCurrentnessResponseSchema.parse({ ...currentness(mode), ...recipient?.projection });
  return { caller, homeId, currentnessResponse, bindingFingerprint: recipient?.row.contentPublicKeyFingerprint };
}

/** What the sharing person's own record names for this Discussion. */
const sharedWith = (...accountIds: string[]) => setItemShareAudiencesV1(emptyItemSharesV1('discussion'), [{ id: discussionId, audience: { accountIds, teamIds: [], groupIds: [] } }]);

/** The Home serves a plain Document, or one whose encrypted header names its owner; the header's seal and reader stay real. */
async function serveCommentedDocument(artifactId: string, ownerAccountId: string, mode: 'plain' | 'e2ee' = 'e2ee') {
  const { row, dataKey } = await storedDocumentHeaderRow({ id: artifactId, ownerAccountId, mode, credentials });
  const postBefore = axiosPost.getMockImplementation();
  onTestFinished(() => { if (postBefore) axiosPost.mockImplementation(postBefore); else axiosPost.mockReset(); });
  axiosPost.mockImplementation(async (url: string, body: unknown) => {
    if (new URL(url).pathname !== '/v1/artifacts/read') throw new Error(`Unexpected request: ${url}`);
    return artifactReadResponse(body, id => id === artifactId ? row : null);
  });
  return dataKey;
}

/** The Home keeps the opaque record; its seal, version and reader stay real. */
async function keepShareRecord(...accountIds: string[]) {
  const kv = new Map<string, { key: string; value: string; version: number }>();
  const sealCurrentness = await createAccountSealCurrentnessFixture(credentials, discussionHomeId);
  const getBefore = axiosGet.getMockImplementation();
  const postBefore = axiosPost.getMockImplementation();
  onTestFinished(() => {
    if (getBefore) axiosGet.mockImplementation(getBefore); else axiosGet.mockReset();
    if (postBefore) axiosPost.mockImplementation(postBefore); else axiosPost.mockReset();
  });
  axiosGet.mockImplementation(async (url: string) => {
    const { pathname } = new URL(url);
    if (!pathname.startsWith('/v1/kv/')) return { status: 200, data: sealCurrentness };
    const row = kv.get(decodeURIComponent(pathname.slice('/v1/kv/'.length)));
    return row ? { status: 200, data: row } : { status: 404, data: { error: 'not_found' } };
  });
  axiosPost.mockImplementation(async (_url: string, body: { mutations: { key: string; value: string; version: number }[] }) => {
    for (const { key, value, version } of body.mutations) kv.set(key, { key, value, version: version + 1 });
    return { status: 200, data: { success: true, results: body.mutations.map(({ key, version }) => ({ key, version: version + 1 })) } };
  });
  await editItemShares({ credentials, serverBaseUrl: 'https://home.example.test' }, 'discussion', () => sharedWith(...accountIds));
}

function wireMessage(crypto: SessionStoredContentCryptoContext = plain) {
  return {
    id: 'message-1', discussionId, localId: 'message-1', seq: 1,
    authorAccountId: 'account-1', accountActor: { v: 1, accountId: 'account-1', profile: null },
    producerV1: null, content: sealSessionStoredContent({ ...crypto, payload: content }),
    mentionedAccountIds: [], createdAt: 1,
  } satisfies DiscussionMessageV1;
}

function wireSummary(crypto: SessionStoredContentCryptoContext = plain, envelope: string | null = null) {
  return DiscussionSummaryV1Schema.parse({
    id: discussionId, ownerAccountId: 'account-1', encryptionMode: crypto.mode,
    anchor: null, access: 'owner', keyReadiness: true, dataEncryptionKey: envelope,
    creationLocalId: 'creation-1', titleContent: sealSessionStoredContent({ ...crypto, payload: { v: 1, title: 'Title', ...(crypto.mode === 'e2ee' ? { discussionId } : {}) } }),
    latestMessage: { id: 'message-1', localId: 'message-1', seq: 1, authorAccountId: 'account-1',
      accountActor: { v: 1, accountId: 'account-1', profile: null }, producerV1: null, createdAt: 1 },
    messageSeq: 1, lastReadSeq: 0, unreadCount: 1, unreadMentionCount: 0, recentAuthorAccountIds: ['account-1'],
    archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true, restore: false,
      askAgent: true, sendToSession: true, manageAccess: true, leave: false },
  });
}

function action(options: Partial<Parameters<typeof createDiscussionActionDeps>[0]> = {}) {
  return createDiscussionActionDeps({
    credentials: keyless, serverId: 'server-1', serverHttpBaseUrl: 'https://home.example.test',
    resolveServerFeaturesSnapshot: () => features, ...options,
  }).discussionAction!;
}

it.each([
  ['session_missing', 'discussion_action_session_missing'],
  ['session_mismatch', 'discussion_action_session_mismatch'],
  ['origin_invalid', 'discussion_action_approval_origin_invalid'],
  ['origin_mismatch', 'discussion_action_approval_session_mismatch'],
  ['publisher_missing', 'discussion_action_session_publisher_missing'],
] as const)('reports adapter %s as %s before publication', async (branch, errorCode) => {
  axiosRequest.mockClear(); axiosPost.mockClear();
  const postAgentMessage = vi.fn<NonNullable<Parameters<typeof createDiscussionActionDeps>[0]['postAgentMessage']>>(
    async () => ({ v: 1, ok: false, error: 'discussions_unavailable' }));
  const sessionId = 'guard-session';
  const result = await action(branch === 'publisher_missing' ? {} : { postAgentMessage })({
    actionId: 'discussion.reply', input: { discussionId: 'd1', localId: 'guard-local', content,
      replyTarget: { kind: 'message', messageId: 'm1' } },
    context: { ...context, surface: 'agent',
      actionCaller: branch === 'session_missing' ? { kind: 'host' }
        : { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      ...(branch === 'session_missing' ? {} : { defaultSessionId: branch === 'session_mismatch' ? 'other-session' : sessionId }),
      ...(branch === 'origin_invalid' ? { approvalOrigin: { kind: 'transcript_tool_call', sessionId: '', toolCallId: 'guard-tool' } } : {}),
      ...(branch === 'origin_mismatch' ? { approvalOrigin: { kind: 'transcript_tool_call', sessionId: 'other-session', toolCallId: 'guard-tool' } } : {}),
    },
  });
  expect(result).toMatchObject({ ok: false, errorCode });
  expect(postAgentMessage).not.toHaveBeenCalled();
  expect(axiosRequest).not.toHaveBeenCalled();
  expect(axiosPost).not.toHaveBeenCalled();
});

function discussionExecutor(deps: Pick<ActionExecutorDeps, 'discussionAction'> & Partial<ActionExecutorDeps>,
  options: Pick<Parameters<typeof createCliActionDeps>[0], 'actionsSettingsProvider'> = {}) {
  return createActionExecutor({
    ...createCliActionDeps({ token: keyless.token, credentials: keyless, sessionId: 'cli-global',
      mode: 'plain', ctx: null, serverId: 'server-1', serverHttpBaseUrl: 'https://home.example.test',
      resolveServerFeaturesSnapshot: () => features, ...options }),
    ...deps,
  });
}

describe('Home Discussion resource transport', () => {
  it('returns a portable Discussion message reference when replying through a local Home profile', async () => {
    const result = await action({ serverIdentityId: 'srv_home' })({
      actionId: 'discussion.reply',
      input: { discussionId, content, replyTarget: { kind: 'message', messageId: 'parent' } },
      context,
    });
    expect(result).toMatchObject({ message: { content, messageRef: { discussion: { serverId: 'srv_home', discussionId } } } });
  });

  it('reads only the selected fields of the current person’s asked requests and reports coverage', async () => {
    const request = axiosRequest.getMockImplementation()!;
    const asked = (id: string, seq: number, recipient: string) => ({
      ...wireMessage(), id, localId: id, seq, createdAt: seq, authorAccountId: 'account-2',
      accountActor: { v: 1, accountId: 'account-2', profile: null },
      content: sealSessionStoredContent({ ...plain, payload: { v: 1, parts: [
        { t: 'mention', participant: { kind: 'account', accountId: recipient }, label: 'Someone' },
        { t: 'text', text: '\n' }, { t: 'text', text: `Question ${seq}` },
      ] } }),
    });
    const ownAnswer = {
      ...wireMessage(), id: 'my-answer', localId: 'my-answer', seq: 4, createdAt: 4,
      replyTarget: { kind: 'message', messageId: 'answered' },
    };
    const multipleQuestions = { ...asked('two-questions', 2, 'account-1'),
      content: sealSessionStoredContent({ ...plain, payload: { v: 1, parts: [
        { t: 'mention', participant: { kind: 'account', accountId: 'account-1' }, label: 'Someone' },
        { t: 'text', text: '\n1. ' }, { t: 'text', text: 'First question' },
        { t: 'text', text: '\n\n2. ' }, { t: 'text', text: 'Second question' },
      ] } }),
    };
    const unreadableReply = { ...ownAnswer, id: 'unreadable', localId: 'unreadable', seq: 5, createdAt: 5,
      content: sealSessionStoredContent({ ...plain, payload: null }),
      replyTarget: { kind: 'message', messageId: 'two-questions' },
    };
    let incomplete = false;
    axiosRequest.mockImplementation(async config => {
      const url = new URL(config.url);
      if (url.pathname === `/v1/discussions/${discussionId}`) return { status: 200, data: { discussion: wireSummary() } };
      if (url.pathname === `/v1/discussions/${discussionId}/messages`) {
        return { status: 200, data: { messageSeq: incomplete ? 5 : 4, hasMoreOlder: false, messages: [
          asked('answered', 1, 'account-1'),
          incomplete ? multipleQuestions : asked('unanswered', 2, 'account-1'),
          asked('other-person', 3, 'account-3'), ownAnswer,
          ...(incomplete ? [unreadableReply] : []),
        ] } };
      }
      return request(config);
    });
    const invocation = { actionId: 'discussion.read' as const, input: { discussionId, askedRequestFields: ['question'] }, context };
    expect(await action()(invocation)).toMatchObject({ discussionId, messages: [], askedRequests: {
      kind: 'list', complete: true, rows: [
        { id: 'answered', fields: { question: 'Question 1' }, answered: true },
        { id: 'unanswered', fields: { question: 'Question 2' }, answered: false },
      ],
    } });
    incomplete = true;
    expect(await action()(invocation)).toMatchObject({ discussionId, messages: [], incomplete: true, askedRequests: {
      kind: 'list', complete: false, rows: [
        { id: 'answered', fields: { question: 'Question 1' }, answered: true },
        { id: 'two-questions', fields: { question: 'First question\nSecond question' }, answered: null },
      ],
    } });
  });

  it.each([true, false])('pins the asked-request list when a post arrives between pages (Home clamps: %s)', async clamps => {
    const request = axiosRequest.getMockImplementation()!;
    const messageSeq = DISCUSSION_DEFAULT_PAGE_SIZE_V1 + 1;
    const asked = {
      ...wireMessage(), id: 'older-question', localId: 'older-question', seq: 1, createdAt: 1, authorAccountId: 'account-2',
      accountActor: { v: 1, accountId: 'account-2', profile: null },
      content: sealSessionStoredContent({ ...plain, payload: { v: 1, parts: [
        { t: 'mention', participant: { kind: 'account', accountId: 'account-1' }, label: 'Someone' },
        { t: 'text', text: '\n' }, { t: 'text', text: 'Older question' },
      ] } }),
    };
    const recent = Array.from({ length: DISCUSSION_DEFAULT_PAGE_SIZE_V1 }, (_, index) => {
      const seq = index + 2;
      return { ...wireMessage(), id: `recent-${seq}`, localId: `recent-${seq}`, seq, createdAt: seq };
    });
    const history = [asked, ...recent];
    axiosRequest.mockImplementation(async config => {
      const url = new URL(config.url);
      if (url.pathname === `/v1/discussions/${discussionId}`) return { status: 200, data: { discussion: wireSummary() } };
      if (url.pathname !== `/v1/discussions/${discussionId}/messages`) return request(config);
      const currentHead = history.at(-1)!.seq;
      const before = url.searchParams.get('beforeSeq');
      const through = url.searchParams.get('throughSeq');
      const visibleHead = !clamps || through === null ? currentHead : Math.min(currentHead, Number(through));
      const visible = history.filter(message => message.seq <= visibleHead && (before === null || message.seq < Number(before)));
      const page = { messages: visible.slice(-DISCUSSION_DEFAULT_PAGE_SIZE_V1), messageSeq: visibleHead,
        hasMoreOlder: visible.length > DISCUSSION_DEFAULT_PAGE_SIZE_V1 };
      if (before === null) history.push({ ...asked, seq: currentHead + 1, id: 'arrived-later', localId: 'arrived-later' });
      return { status: 200, data: page };
    });
    const result = await action()({ actionId: 'discussion.read', input: { discussionId, askedRequestFields: ['question'] }, context });
    if (!clamps) {
      expect(result).toMatchObject({ ok: false, errorCode: 'discussion_content_unavailable' });
      return;
    }
    expect(result).toMatchObject({ messageSeq, messages: [], hasMoreOlder: false, askedRequests: {
      kind: 'list', complete: true, rows: [{ id: 'older-question', fields: { question: 'Older question' }, answered: true }],
    } });
  });

  it('opens an agent history read by its full Task reference and refuses an ambiguous address', async () => {
    const anchorTask = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('todo-1', 'account-1') };
    const anchor = { kind: 'task', entry: anchorTask };
    const request = axiosRequest.getMockImplementation()!;
    axiosRequest.mockImplementation(async config => {
      const url = new URL(config.url);
      if (url.pathname === '/v1/discussions') {
        expect(JSON.parse(url.searchParams.get('anchorTask') ?? 'null')).toEqual(anchorTask);
        return { status: 200, data: { discussions: [{ ...wireSummary(), anchor }], nextCursor: null } };
      }
      if (url.pathname === `/v1/discussions/${discussionId}`) return { status: 200, data: { discussion: { ...wireSummary(), anchor } } };
      if (url.pathname === `/v1/discussions/${discussionId}/messages`) {
        expect(new Headers(config.headers).get('accept')).toBeNull();
        expect(Object.fromEntries(url.searchParams)).toEqual(url.searchParams.has('messageId')
          ? { messageId: 'message-1', throughSeq: '1' }
          : { afterSeq: '0', throughSeq: '1' });
        return { status: 200, data: { messages: [wireMessage()], messageSeq: 1, hasMoreOlder: false } };
      }
      return request(config);
    });
    const agentContext = { ...context, surface: 'agent' as const };
    expect(await action()({ actionId: 'discussion.read', input: { anchorTask, afterSeq: 0, throughSeq: 1 }, context: agentContext }))
      .toMatchObject({ discussionId, messages: [{ content }], incomplete: false });
    expect(await action()({ actionId: 'discussion.read', input: { anchorTask, messageId: 'message-1', throughSeq: 1 }, context: agentContext }))
      .toMatchObject({ discussionId, messages: [{ content }], incomplete: false });
    expect(await action()({ actionId: 'discussion.read', input: { anchorTask, discussionId: 'other' }, context: agentContext }))
      .toMatchObject({ ok: false, errorCode: 'discussion_invalid_content' });
  });

  it('posts the same first-comment identity to the canonical Task thread after concurrent creation', async () => {
    const anchorTask = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('todo-1', 'account-1') };
    const anchor = { kind: 'task', entry: anchorTask } as const;
    let committed = false;
    const request = axiosRequest.getMockImplementation()!;
    axiosRequest.mockImplementation(async config => {
      const url = new URL(config.url);
      if (url.pathname === '/v1/discussions') {
        const found = url.searchParams.has('anchorTask') && committed;
        return { status: 200, data: { discussions: found ? [{ ...wireSummary(), anchor }] : [], nextCursor: null } };
      }
      if (url.pathname === '/v1/tasks/account-1/todo-1') return { status: 200, data: {
        ownerAccountId: 'account-1', taskId: 'todo-1', version: 1, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null,
        content: { t: 'plain', v: createTodoItemV1({ id: 'todo-1', title: 'Private task' }, 1) },
      } };
      return request(config);
    });
    const localId = 'first-comment-racing';
    const postAgentMessage: NonNullable<Parameters<typeof createDiscussionActionDeps>[0]['postAgentMessage']> = async raw => {
      if ('operation' in raw) {
        const create = DiscussionAgentCreateRequestV1Schema.parse(raw);
        expect(create.request).toMatchObject({ anchor, firstMessage: { localId } });
        committed = true;
        return { v: 1, ok: false, error: 'discussion_task_thread_exists' };
      }
      const post = DiscussionAgentPostRequestV1Schema.parse(raw);
      expect(post).toMatchObject({ discussionId, request: { localId } });
      return { v: 1, ok: true, value: { message: { ...wireMessage(), localId, seq: 2 }, messageSeq: 2 } };
    };
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.fixture`;
    const agentContext = { ...context, surface: 'agent' as const, defaultSessionId: 'agent-session',
      actionCaller: { kind: 'session' as const, sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } };
    const result = await action({ credentials: { ...keyless, token }, postAgentMessage })({
      actionId: 'discussion.post', input: { anchorTask, localId, content }, context: agentContext,
    });
    expect(result).toMatchObject({ message: { localId, discussionId, content }, messageSeq: 2 });
  });

  it.each([undefined, 'reviewed-task-readers'])('starts a shared Task Discussion with the editor’s retained key (%s)', async reviewedAudience => {
    const homeId = 'srv_first_task_comment';
    const accountId = 'account-1';
    const ownerAccountId = 'task-owner';
    const taskId = 'todo-1';
    const serverHttpBaseUrl = 'https://first-task-comment.test';
    const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
    const caller = { ...credentials, encryption: { type: 'rotatedContent' as const, contentRoot: account.contentRoot,
      recoveryLocator: account.locator } };
    const recipient = await resolveVerifiedResourceRecipientV1({ ...account.originalCurrentness, homeId, accountId });
    if (!recipient) throw new Error('Expected the signed Task recipient');
    const dataKey = new Uint8Array(32).fill(53);
    const { encryptedDataKey } = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient },
      purpose: 'task', dataKey, randomBytes: tweetnacl.randomBytes });
    const anchor = { kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1,
      ...internalTaskLocalRefV1(taskId, ownerAccountId) } } as const;
    const id = 'task-discussion-todo-1';
    const featuresHome = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
    const getBefore = axiosGet.getMockImplementation();
    const postBefore = axiosPost.getMockImplementation();
    const requestBefore = axiosRequest.getMockImplementation();
    onTestFinished(() => {
      featuresHome.mockRestore();
      resetServerFeaturesClientForTests();
      if (getBefore) axiosGet.mockImplementation(getBefore);
      else axiosGet.mockReset();
      if (postBefore) axiosPost.mockImplementation(postBefore);
      else axiosPost.mockReset();
      if (requestBefore) axiosRequest.mockImplementation(requestBefore);
      else axiosRequest.mockReset();
    });
    axiosGet.mockResolvedValue({ status: 200, data: account.currentness });
    axiosPost.mockImplementation(async url => {
      expect(url).toBe(serverHttpBaseUrl + ACCOUNT_RECOVERY_HISTORY_PATH_V1);
      return { status: 200, data: account.history };
    });
    axiosRequest.mockImplementation(async request => {
      const path = new URL(request.url).pathname;
      if (path === '/v1/tasks/task-owner/todo-1') return { status: 200, data: {
        ownerAccountId, taskId, version: 1, access: 'edit', encryptionMode: 'e2ee', encryptedDataKey,
        content: { t: 'encrypted', k: 'task',
          c: encodeBase64(encryptWithDataKey(createTodoItemV1({ id: taskId, title: 'Shared Task' }, 1), dataKey)) },
      } };
      if (request.method === 'GET' && path === '/v1/discussions') return { status: 200, data: { discussions: [], nextCursor: null } };
      if (request.method === 'POST' && path === '/v1/discussions') {
        const create = DiscussionCreateRequestV1Schema.parse(JSON.parse(request.data));
        expect(create.firstMessage.reviewedAudience).toBe(reviewedAudience);
        if (!create.taskKey) throw new Error('Expected a key wrapped by the Task');
        const discussionKey = await openDiscussionTaskWrappedKeyV1(create.taskKey.wrappedDiscussionKey, dataKey,
          async (ciphertext, key) => decryptWithDataKey(decodeBase64(ciphertext), key));
        if (!discussionKey) throw new Error('Expected the retained Task key to open the Discussion key');
        const crypto = { mode: 'e2ee', ctx: { encryptionKey: discussionKey, encryptionVariant: 'dataKey' } } as const;
        return { status: 200, data: { discussion: { ...wireSummary(crypto), id, anchor, titleContent: create.titleContent,
          taskKey: { ...create.taskKey, encryptedTaskKey: encryptedDataKey } },
        firstMessage: { ...wireMessage(crypto), discussionId: id, localId: create.firstMessage.localId, content: create.firstMessage.content } } };
      }
      throw new Error(`Unexpected request: ${request.method} ${path}`);
    });
    const deps = action({ credentials: caller, serverHttpBaseUrl, serverIdentityId: homeId });
    if (reviewedAudience === undefined) {
      await expect(deps({ actionId: 'discussion.create', input: { ...createInput, anchor }, context }))
        .resolves.toMatchObject({ discussion: { id }, firstMessage: { content } });
    } else {
      await expect(deps({
        actionId: 'discussion.post', input: { anchorTask: anchor.entry, localId: 'message-1', content, reviewedAudience }, context,
      })).resolves.toMatchObject({ message: { content }, messageSeq: 1 });
    }
  });

  it('applies the existing Session answer policy to a Task-addressed post', async () => {
    const sessionId = 'policy-agent-session';
    const anchorTask = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('todo-1', 'account-1') };
    const summary = { ...wireSummary(), anchor: { kind: 'task', entry: anchorTask } };
    const fallback = axiosRequest.getMockImplementation()!;
    axiosRequest.mockImplementation(async request => {
      const path = new URL(request.url).pathname;
      if (path === '/v1/discussions') return { status: 200, data: { discussions: [summary], nextCursor: null } };
      if (path === `/v1/discussions/${discussionId}`) return { status: 200, data: { discussion: summary } };
      if (path === `/v1/discussions/${discussionId}/participants`) return { status: 200, data: {
        discussionId, ownerAccountId: 'account-1', access: 'owner', grants: [],
        participants: [{ participant: { kind: 'session', sessionId }, answerPolicy: 'reads_only', createdAt: 1 }],
      } };
      return fallback(request);
    });
    const postAgentMessage = vi.fn<NonNullable<Parameters<typeof createDiscussionActionDeps>[0]['postAgentMessage']>>(
      async () => ({ v: 1, ok: false, error: 'discussion_post_denied' }));
    const executor = createActionExecutor({ discussionAction: action({ postAgentMessage }) });
    const outcome = await executor.execute('discussion.post', { anchorTask, localId: 'policy-comment', content }, {
      ...context, surface: 'agent', authority: 'account_automation', defaultSessionId: sessionId,
      actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
    });
    expect(outcome).toMatchObject({ ok: false, errorCode: 'discussion_answer_policy_denied' });
    expect(postAgentMessage).not.toHaveBeenCalled();
  });

  it.each(['first', 'existing'] as const)('publishes a Task comment through its native Session custodian (%s thread)', async thread => {
    const { createDaemonSessionAccountActionExecutor } = await import('@/daemon/agentRuntime/createDaemonSessionAccountActionExecutor');
    const { createCliActionExecutor } = await import('@/session/actions/createCliActionExecutor');
    const sessionId = 'c123456789012345678901237';
    const featureHttp = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features.features));
    onTestFinished(() => { featureHttp.mockRestore(); resetServerFeaturesClientForTests(); });
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.fixture`;
    const credentials = { token, encryption: null };
    const localId = 'native-task-comment';
    const anchorTask = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('todo-1', 'account-1') };
    const summary = { ...wireSummary(), anchor: { kind: 'task' as const, entry: anchorTask } };
    axiosGet.mockImplementation(async (url: string) => {
      if (new URL(url).pathname === `/v2/sessions/${sessionId}`) return { status: 200, data: { session:
        createCurrentSessionProjectionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', share: null,
          effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } }) } };
      throw new Error(`Unexpected native Session read: ${url}`);
    });
    const fallback = axiosRequest.getMockImplementation()!;
    axiosRequest.mockImplementation(async request => {
      const url = new URL(request.url);
      if (url.pathname === '/v1/discussions' && url.searchParams.has('anchorTask')) {
        expect(JSON.parse(url.searchParams.get('anchorTask')!)).toEqual(anchorTask);
        return { status: 200, data: { discussions: thread === 'first' ? [] : [summary], nextCursor: null } };
      }
      if (url.pathname === `/v1/discussions/${discussionId}`) return { status: 200, data: { discussion: summary } };
      if (url.pathname === `/v1/discussions/${discussionId}/participants`) return { status: 200, data: {
        discussionId, ownerAccountId: 'account-1', access: 'owner', grants: [],
        participants: [{ participant: { kind: 'session', sessionId }, answerPolicy: 'watches_and_speaks_up', createdAt: 1 }],
      } };
      if (url.pathname === '/v1/tasks/account-1/todo-1') return { status: 200, data: {
        ownerAccountId: 'account-1', taskId: 'todo-1', version: 1, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null,
        content: { t: 'plain', v: createTodoItemV1({ id: 'todo-1', title: 'Private task' }, 1) },
      } };
      return fallback(request);
    });
    const postAgentDiscussionMessage = vi.fn<NonNullable<Parameters<typeof createDaemonSessionAccountActionExecutor>[0]['postAgentDiscussionMessage']>>(
      async request => {
        const message = { ...wireMessage(), localId };
        if (thread === 'first') {
          expect(DiscussionAgentCreateRequestV1Schema.parse(request)).toMatchObject({ sessionId, request: {
            anchor: summary.anchor, firstMessage: { localId },
          } });
          return { v: 1, ok: true, value: { discussion: summary, firstMessage: message } };
        }
        expect(DiscussionAgentPostRequestV1Schema.parse(request)).toMatchObject({ sessionId, discussionId: summary.id, request: { localId } });
        return { v: 1, ok: true, value: { message, messageSeq: 1 } };
      });
    const prepareExternalActionAuthorization = vi.fn(async () => null);
    const serverHttpBaseUrl = 'https://native-task-home.example.test';
    const resolveServerFeaturesSnapshot = () => features;
    const execute = createDaemonSessionAccountActionExecutor({ token, credentials, serverId: context.serverId,
      serverHttpBaseUrl, readAccountEncryptionMode: async () => 'plain', resolveServerFeaturesSnapshot,
      postAgentDiscussionMessage, prepareExternalActionAuthorization,
      createExecutor: (_depth, _current, publish) => createCliActionExecutor({ token, credentials, sessionId, mode: 'plain', ctx: null,
        serverId: context.serverId, serverHttpBaseUrl, resolveServerFeaturesSnapshot,
        postAgentDiscussionMessage: publish, pluginActionExecutionOwner: 'current_process',
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
          approvalWaivedSurfaces: { 'discussion.post': ['agent'] } }), getAccountSettings: () => accountSettingsParse({}) },
      }),
    });
    const outcome = await execute({ kind: 'action.execute', actionId: 'discussion.post', input: { anchorTask, localId, content },
      requestId: 'native-tool', witness: { turnId: 'turn', inputId: 'input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
        agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } } }, { sessionId, isCurrent: async () => true });
    expect(outcome, outcome.ok ? undefined : outcome.errorCode).toMatchObject({ ok: true, result: {
      message: { discussionId: summary.id, localId, content },
    } });
    expect(postAgentDiscussionMessage).toHaveBeenCalledTimes(1);
    expect(prepareExternalActionAuthorization).not.toHaveBeenCalled();
  });

  it('admits only the quoted Session source of the active Discussion after a fresh disclosure read', async () => {
    const participantSessionId = 'c123456789012345678901234';
    const sourceSessionId = 'c123456789012345678901235';
    const sourceMessageId = 'source-answer';
    const discussionAddressing = { discussionId, messageId: 'message-1', throughSeq: 1, participantSessionId };
    let sourceReadable = true;
    const resourceRequest = axiosRequest.getMockImplementation()!;
    axiosRequest.mockImplementation(async request => {
      const url = new URL(request.url);
      if (url.pathname === `/v1/discussions/${discussionId}`) return { status: 200, data: { discussion: {
        ...wireSummary(), anchor: { kind: 'session', sessionId: sourceSessionId, messageId: sourceMessageId },
      } } };
      if (url.pathname === `/v1/discussions/${discussionId}/messages`) {
        expect(url.searchParams.get('messageId')).toBe(discussionAddressing.messageId);
        expect(url.searchParams.get('throughSeq')).toBe('1');
        return sourceReadable ? { status: 200, data: { messages: [wireMessage()], messageSeq: 1, hasMoreOlder: false } }
          : { status: 403, data: { error: 'discussion_access_forbidden' } };
      }
      return resourceRequest(request);
    });
    const sourceReads: string[] = [];
    axiosGet.mockImplementation(async (url: string) => {
      const target = new URL(url);
      if (target.pathname === '/v1/account/encryption/currentness') return { status: 200, data: currentness('plain') };
      if (target.pathname === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
      if (target.pathname === `/v2/sessions/${participantSessionId}`) return { status: 200, data: { session:
        createCurrentSessionProjectionRecordFixture({ id: participantSessionId, encryptionMode: 'plain', metadata: '{}', share: null,
          effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } }) } };
      sourceReads.push(target.pathname);
      if (target.pathname === `/v2/sessions/${sourceSessionId}`) return { status: 200, data: { session:
        createCurrentSessionProjectionRecordFixture({ id: sourceSessionId, encryptionMode: 'plain', metadata: '{}', share: null,
          effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } }) } };
      if (target.pathname === `/v1/sessions/${sourceSessionId}/messages`) return { status: 200, data: {
        messages: [{ id: sourceMessageId, seq: 1, localId: null, sidechainId: null, createdAt: 1, updatedAt: 1,
          messageRole: 'user', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Exact source answer' } } } }],
        hasMore: false, nextBeforeSeq: null, nextAfterSeq: null,
      } };
      throw new Error(`Unexpected source read: ${target.pathname}`);
    });
    axiosPost.mockImplementation(async (url: string, request: unknown) => {
      expect(new URL(url).pathname).toBe('/v2/sessions/read-batch');
      expect(request).toMatchObject({ underSessionId: participantSessionId });
      return { status: 200, data: createSessionReadBatchResponseFixture({ request, sessions: [] }) };
    });
    const executor = discussionExecutor({}, { actionsSettingsProvider: {
      getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }), getAccountSettings: () => accountSettingsParse({}),
    } });
    const caller = { kind: 'session' as const, sessionId: participantSessionId, starterDepth: 0, turnDepth: 0 };
    const sourceContext = { serverId: 'server-1', surface: 'agent' as const, authority: 'account_automation' as const,
      defaultSessionId: participantSessionId, actionCaller: caller, sessionListAccess: 'current_session' as const,
      callerPermissionMode: 'read-only', agentStartContext: { caller, baseline: { machineId: 'machine', directory: '/workspace' },
        ledSubtreeSessionIds: [], roles: {}, callerPermissionCeiling: 'read-only' as const, workDepthLimit: 0 },
      sessionInputSource: { sourceSessionId: participantSessionId, sourceTurnId: 'turn', sourceInputId: 'input',
        via: 'action' as const, discussionAddressing } };
    const input = { sessionId: sourceSessionId, messageId: sourceMessageId };
    const read = () => runWithServerHttpBaseUrl('https://home.example.test', () => executor.execute('session.transcript.get', input, sourceContext));
    const exact = await read();
    expect(exact, exact.ok ? undefined : exact.errorCode).toMatchObject({ ok: true, result: { sessionId: sourceSessionId,
      items: [{ id: sourceMessageId, text: 'Exact source answer' }] } });
    expect(await runWithServerHttpBaseUrl('https://home.example.test', () => executor.execute('session.transcript.get',
      { sessionId: sourceSessionId, limit: 20 }, sourceContext))).toMatchObject({ ok: true });
    sourceReads.length = 0;
    sourceReadable = false;
    expect(await read()).toMatchObject({ ok: false });
    // Stored consents may be looked up; the quoted Session itself is not read.
    expect(sourceReads.filter(path => path !== '/v1/artifacts')).toEqual([]);
    expect(await runWithServerHttpBaseUrl('https://home.example.test', () => executor.execute('session.transcript.get',
      { ...input, sessionId: participantSessionId + '-other' }, sourceContext)))
      .toMatchObject({ ok: false, errorCode: 'unsupported_action', details: { cause: 'target_outside_led_subtree' } });
    expect(await runWithServerHttpBaseUrl('https://home.example.test', () => executor.execute('session.transcript.get',
      { sessionId: sourceSessionId }, sourceContext)))
      .toMatchObject({ ok: false, errorCode: 'unsupported_action', details: { cause: 'target_outside_led_subtree' } });
    expect(sourceReads.filter(path => path !== '/v1/artifacts')).toEqual([]);
  });

  it.each(['publish', 'disabled'] as const)('preserves the ordinary terminal-return Action outcome (%s)', async mode => {
    const sessionId = 'c123456789012345678901234';
    const addressing = { discussionId, messageId: 'question', throughSeq: 1, participantSessionId: sessionId };
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.fixture`;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ ...features.features,
      capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } } }));
    onTestFinished(() => fetch.mockRestore());
    axiosGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/features') return { status: 200, data: features.features };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness('plain') };
      if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session:
        createCurrentSessionProjectionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}', share: null,
          effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } }) } };
      if (path.endsWith('/by-local-id/original/reply')) return { status: 200, data: { v: 1, status: 'available', progress: {
        v: 1, mode: 'return', disposition: 'return_pending', acceptedTurnId: 'turn', discussion: addressing, outcome: { kind: 'pass' },
      } } };
      throw new Error(`Unexpected terminal-return read: ${path}`);
    });
    const http = axiosRequest.getMockImplementation()!;
    axiosRequest.mockImplementation(async request => request.url.endsWith('/participants')
      ? { status: 200, data: { discussionId, ownerAccountId: 'account-1', access: 'owner', grants: [],
        participants: [{ participant: { kind: 'session', sessionId }, answerPolicy: 'when_addressed', createdAt: 1 }] } }
      : http(request));
    const rpc = vi.spyOn(sessionRpc, 'callSessionRpc').mockResolvedValue({ v: 1, ok: true, value: {
      message: wireMessage(), messageSeq: 1,
    } });
    onTestFinished(() => rpc.mockRestore());
    const diagnostics = vi.spyOn(logger, 'warnLocalFile');
    onTestFinished(() => diagnostics.mockRestore());
    // No explicit Require leaves default Ask intact; publication here uses
    // the same deliberate persisted waiver as a person configuring this Action.
    const actionsSettings = setActionApprovalOverride({ actionId: 'discussion.reply', surface: 'agent', approvalRequired: false,
      settings: normalizeActionsSettingsV1({ v: 1, actions: { 'discussion.reply': { enabled: mode !== 'disabled' } } }) });
    const publish = createDiscussionReplyReturnPublisher({ credentials: { token, encryption: null }, machineId: 'machine',
      serverId: 'server-1', serverHttpBaseUrl: 'https://home.example.test', signal: new AbortController().signal,
      isCurrent: async () => true, actionsSettingsProvider: {
        getAccountSettings: () => accountSettingsParse({ actionsSettingsV1: actionsSettings }),
        getActionsSettings: () => actionsSettings } });
    const result = await publish({ serverId: 'server-1', requestSessionId: sessionId, requestLocalId: 'original',
      acceptedTurnId: 'turn', discussion: addressing, outcome: { kind: 'pass' }, message: 'Passed' });
    expect(result, JSON.stringify({ result, diagnostics: diagnostics.mock.calls,
      reads: axiosGet.mock.calls.map(([url]) => new URL(String(url)).pathname),
      requests: axiosRequest.mock.calls.map(([request]) => ({ path: new URL(request.url).pathname, method: request.method })) }))
      .toMatchObject(mode === 'publish' ? { ok: true } : { ok: false,
      failure: { code: 'action_disabled', phase: 'action_admission', retryable: false } });
    expect(rpc).toHaveBeenCalledTimes(mode === 'publish' ? 1 : 0);
    if (mode === 'disabled') expect(diagnostics).toHaveBeenCalledWith(
      '[Discussion reply return] Action has no publication receipt', expect.objectContaining({
        errorCode: 'action_disabled', phase: 'action_admission', retryable: false,
        discussionId: addressing.discussionId, addressingMessageId: addressing.messageId,
        requestSessionId: sessionId, requestLocalId: 'original',
      }));
    expect(JSON.stringify(diagnostics.mock.calls)).not.toContain('Passed');
  });

  it.each([
    ['unavailable', 'discussions_unavailable'],
    ['disabled', 'unsupported_action'],
    ['unsupported', 'unsupported_action'],
  ] as const)('distinguishes an unavailable feature probe from definitive feature refusal (%s)', async (scenario, errorCode) => {
    const serverUrl = `https://feature-${scenario}.example.test`;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      if (scenario === 'unavailable') return new Response(null, { status: 503 });
      if (scenario === 'unsupported') return new Response(null, { status: 404 });
      return Response.json({ ...features.features, features: { ...features.features.features,
        sessions: { ...features.features.features.sessions, conversations: { enabled: false } } } });
    });
    onTestFinished(() => fetch.mockRestore());
    const diagnostics = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    onTestFinished(() => diagnostics.mockRestore());
    const actionRequestId = '7fcb870f-523c-4dd8-9618-71f99ff2725b';

    expect(await action({ serverHttpBaseUrl: serverUrl, resolveServerFeaturesSnapshot: undefined })({
      actionId: 'discussion.list', input: {}, context: { ...context, actionRequestId },
    })).toMatchObject({ ok: false, errorCode });
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([`${serverUrl}/v1/features`]);
    expect(axiosRequest).not.toHaveBeenCalled();
    if (scenario === 'unavailable') expect(diagnostics).toHaveBeenCalledExactlyOnceWith(
      '[Discussion] Action unavailable', { actionId: 'discussion.list', actionRequestId,
        stage: 'feature', code: 'discussions_unavailable', blockerCode: 'probe_failed',
        probeStatus: 'error', probeReason: 'response_status', httpStatus: 503 });
    else expect(diagnostics).not.toHaveBeenCalled();
  });
  it.each(['discussion.create', 'discussion.post', 'discussion.reply'] as const)('carries workspace attachment sources through the admitted Agent publisher (%s)', async actionId => {
    const blobId = '7578de54-3f59-4d6d-8293-ff6e4682fd10';
    const attached = { v: 1 as const, parts: [{ t: 'attachment' as const, attachment: {
      kind: 'file' as const, id: blobId, name: 'evidence.txt', file: { blobId, mime: 'text/plain', sizeBytes: 5,
        sha256: createHash('sha256').update('bytes').digest('hex') },
    } }] };
    const attachmentSources = [{ blobId, path: '/workspace/evidence.txt' }];
    const publish = vi.fn<NonNullable<Parameters<typeof createDiscussionActionDeps>[0]['postAgentMessage']>>(async request => {
      return 'operation' in request ? { v: 1, ok: true, value: { discussion: wireSummary(),
        firstMessage: { ...wireMessage(), content: request.request.firstMessage.content } } }
        : { v: 1, ok: true, value: { message: { ...wireMessage(), content: request.request.content }, messageSeq: 1 } };
    });
    const target = { kind: 'session' as const, sessionId: 'agent-session' };
    const caller = { kind: 'session' as const, sessionId: target.sessionId, starterDepth: 0, turnDepth: 0 };
    const deps = action({ postAgentMessage: publish, serverIdentityId: 'server-1',
      externalActionMachineRequestPrivateKey: installationKeyPairFixture().secretKey, externalActionMachineInstallationId: 'installation-1' });
    const input = actionId === 'discussion.create'
      ? { ...createInput, attachmentSources, firstMessage: { ...createInput.firstMessage, content: attached } }
      : { discussionId, localId: 'message-1', content: attached, attachmentSources,
        ...(actionId === 'discussion.reply' ? { replyTarget: { kind: 'message' as const, messageId: 'parent' } } : {}) };
    const result = await deps({ actionId, input,
      context: { ...context, surface: 'agent', defaultSessionId: 'agent-session',
        actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } } });
    expect(result).toMatchObject(actionId === 'discussion.create' ? { firstMessage: { content: attached } } : { message: { content: attached } });
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: target.sessionId, attachmentSources }), {});
    const execution = { v: 1, token: 'external-proof', binding: {
      serverIdentityId: 'server-1', accountId: 'account-1', principalId: 'principal-1', credentialId: 'credential-1',
      grant: API_TOKEN_FULL_GRANT_V1, machineId: 'machine-1', actionId, requestId: 'request-1',
      custodianAccountId: 'account-1', installationId: 'installation-1', requestEnvelopeDigest: 'd'.repeat(43),
      target: { kind: 'session', sessionId: 'agent-session' },
    } } satisfies ExternalActionExecutionAuthorizationV1;
    for (const external of [
      { externalActionCredential: { accountId: 'account-1', principalId: 'principal-1', credentialId: 'credential-1', grant: API_TOKEN_FULL_GRANT_V1 } },
      { externalActionExecutionAuthorization: execution },
    ]) {
      expect(await deps({ actionId, input, context: { ...context, ...external, surface: 'agent',
        defaultSessionId: 'agent-session', actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } } }))
        .toMatchObject({ ok: false, errorCode: 'discussion_attachment_upload_authority_unavailable' });
    }
    expect(publish).toHaveBeenCalledTimes(1);
    const binding = {
      serverIdentityId: 'server-1', accountId: 'account-1', custodianAccountId: 'account-1', machineId: 'machine-1',
      installationId: 'installation-1', authentication: { kind: 'account', tokenEpoch: 0 },
      actionId, requestId: 'request-1', target: { kind: 'machine', machineId: 'machine-1' }, requestEnvelopeDigest: 'd'.repeat(43),
      sessionActionSource: { machineId: 'machine-1', installationId: 'installation-1' },
      sessionActionOrigin: { v: 1, caller, sourceTurnId: 'accepted-turn', callerPermissionMode: 'default', requestId: 'request-1' },
    } satisfies ExternalActionExecutionAuthorizationV1['binding'];
    const ownedSessionAuthorization = { ...execution, binding };
    const sessionContext = { ...context, surface: 'agent' as const, actionCaller: caller,
      defaultSessionId: target.sessionId, actionRequestId: 'request-1',
      externalActionTarget: ownedSessionAuthorization.binding.target,
    };
    const expected = actionId === 'discussion.create' ? { firstMessage: { content: attached } } : { message: { content: attached } };
    const replayContext: ActionExecutorContext = { ...sessionContext, authority: 'account_automation',
      externalActionExecutionAuthorization: ownedSessionAuthorization,
      approvedActionReplay: { artifactId: 'approved-file', origin: { authority: 'account_automation', surface: 'agent', caller } },
    };
    const replay = await deps({ actionId, input, context: replayContext });
    expect(replay).toMatchObject(expected);
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: target.sessionId, attachmentSources }),
      { approvedActionReplay: { artifactId: 'approved-file' } });
    const fullAccess = { ...ownedSessionAuthorization, binding: { ...binding,
      sessionActionOrigin: { ...binding.sessionActionOrigin, callerPermissionMode: 'yolo' as const },
    } };
    const direct = await deps({ actionId, input, context: { ...sessionContext, externalActionExecutionAuthorization: fullAccess } });
    expect(direct).toMatchObject(expected);
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: target.sessionId, attachmentSources }), {});

    const refusal = { ok: false, errorCode: 'discussion_attachment_upload_authority_unavailable' };
    const depsWithoutPublisher = action({ serverIdentityId: 'server-1' });
    expect(await depsWithoutPublisher({ actionId, input, context: replayContext })).toMatchObject(refusal);
    const externalAssistant = { ...ownedSessionAuthorization, binding: { ...binding,
      sessionActionOrigin: undefined, sessionActionSource: undefined,
    } };
    expect(await deps({ actionId, input, context: { ...sessionContext,
      externalActionExecutionAuthorization: externalAssistant,
    } })).toMatchObject(refusal);

    const otherMachineInput = { ...input, attachmentSources: [{ blobId, path: '/machine-owner/private/evidence.txt' }] };
    for (const mode of ['default', 'yolo'] as const) {
      const guestAuthorization = { ...ownedSessionAuthorization, binding: { ...binding, custodianAccountId: 'machine-owner',
        sessionActionOrigin: { ...binding.sessionActionOrigin, callerPermissionMode: mode },
      } };
      expect(await deps({ actionId, input: otherMachineInput, context: { ...sessionContext,
        externalActionExecutionAuthorization: guestAuthorization,
      } })).toMatchObject(refusal);
    }
    expect(publish).toHaveBeenCalledTimes(3);
    expect(axiosRequest.mock.calls.some(([request]) => request.method === 'POST' && request.url.endsWith('/upload'))).toBe(false);
  });
  it.each(['material_unavailable', 'session_not_found', 'identity_denied', 'retired_session', 'missing_machine_publisher', 'machine_unavailable', 'machine_ack_lost'] as const)(
    'retains terminal publication custody for unavailable Session material but settles proved refusal (%s)', async scenario => {
    const accountId = 'account-1';
    const machineId = 'machine-1';
    const runId = '7be4d65c-d3b7-4868-a416-b18d9ee29c1c';
    const sessionId = 'c123456789012345678901234';
    const recordId = 'invocation';
    const rootId = 'root';
    const workflow = { runId, invocationRecordId: recordId, invocationAttempt: '0' };
    const inputLocalId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId, invocationRecordId: recordId });
    const origin = { discussion: { serverId: 'server-1', discussionId }, messageId: 'message-1', throughSeq: 1 };
    const addressing = { discussionId, messageId: 'message-1', throughSeq: 1, participantSessionId: sessionId };
    const retiredSession = ['retired_session', 'missing_machine_publisher', 'machine_unavailable', 'machine_ack_lost'].includes(scenario);
    let machineAcknowledged = scenario !== 'machine_ack_lost';
    // A retired receiver has no RPC handler. The installed Machine remains the
    // transport owner for its already-accepted Workflow result.
    const retiredRpc = vi.spyOn(sessionRpc, 'callSessionRpc').mockRejectedValue(new Error('Session publisher retired'));
    onTestFinished(() => retiredRpc.mockRestore());
    const machinePackets: unknown[] = [];
    const accepted = await materializeWorkflowAcceptedSnapshotV1({ definition: { version: 1, inputs: [], defaults: {
      agentTarget: { kind: 'agent', identity: { pluginId: 'external.agent', localId: 'test' } },
    }, blocks: [{ kind: 'step', id: 'answer', document: { text: 'Answer', references: [], attachments: [] },
      input: [], result: { kind: 'text' } }] }, context: { source: { kind: 'inline' }, inputs: {}, machineId,
      executionTarget: { kind: 'session' }, workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct', discussion: origin }, resultDelivery: { kind: 'originating_discussion', ...origin },
      authorization: { principal: { kind: 'host' } } }, admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true } });
    if (!accepted.ok) throw new Error('Workflow fixture admission failed');
    const kit = createWorkflowRunStorageTestkit({ runId, accountId, machineId, origin: { kind: 'direct' },
      acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, acceptedSnapshot: accepted.snapshot })) });
    const checkpoint = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'checkpoint', accountId, runId }, checkpoint: { kind: 'happier.workflow-checkpoint.v1',
        rootRecordId: rootId, nextSequence: '2', frontier: { nextBlockOrdinal: 1, paused: false } } }));
    const seal = (root: boolean) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
      binding: { v: 1, purpose: 'invocation_progress', accountId, runId, recordId: root ? rootId : recordId,
        sequence: root ? '0' : '1', parentRecordId: root ? null : rootId, memberOrdinal: '0', attempt: '0' },
      progress: { kind: 'happier.workflow-progress.v1', blockKind: root ? 'root' : 'step',
        invocationPath: { blockId: root ? '$root' : 'answer', scope: [] }, attempt: '0', logicalInvocationRecordId: root ? rootId : recordId,
        ...(root ? {} : { result: 'Accepted answer', execution: { kind: 'session' as const, sessionId, localInputId: inputLocalId } }) } }));
    await kit.execute({ operation: 'initialize', runId, expectedRevision: 0, checkpointEnvelope: checkpoint,
      rootInvocation: { id: rootId, contentEnvelope: seal(true) } });
    await kit.execute({ operation: 'invocations.admit', runId, expectedRevision: 1, checkpointEnvelope: checkpoint,
      invocations: [{ id: recordId, sequence: '1', parentRecordId: rootId, memberOrdinal: '0', lifecycle: 'completed', contentEnvelope: seal(false) }] });
    kit.requestControl('cancelled');
    // Only the HTTP boundary reports absence; the canonical resolver must
    // prove it through the exact read and both accessible inventories.
    const refusalMutations: ReturnType<typeof SessionMessageReplyAccountMutationV1Schema.parse>[] = [];
    axiosPost.mockImplementation(async (url: string, body: unknown) => {
      if ((scenario === 'session_not_found' || scenario === 'identity_denied') && new URL(url, 'http://home.test').pathname.endsWith('/reply')) {
        const mutation = SessionMessageReplyAccountMutationV1Schema.parse(body);
        if (mutation.kind !== 'discussion_publication') throw new Error('Unexpected original return mutation');
        refusalMutations.push(mutation);
        const original = SessionMessageReplyReadResultV1Schema.parse((await axiosGet(url)).data);
        if (original.status !== 'available') throw new Error('Missing accepted original input');
        return { status: 200, data: { v: 1, ok: true, progress: { ...original.progress,
          disposition: 'released', returnPublication: mutation.publication } } };
      }
      return { status: 200, data: { sessions: [] } };
    });
    const session = createCurrentSessionProjectionRecordFixture({ id: sessionId, active: false, encryptionMode: retiredSession ? 'plain' : 'e2ee',
      metadata: 'unavailable', dataEncryptionKey: null, share: null,
      effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) } });
    axiosGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness(retiredSession ? 'plain' : 'e2ee') };
      if (path === `/v2/sessions/${sessionId}`) return scenario === 'session_not_found'
        ? { status: 404, data: { error: 'Session not found' } } : { status: 200, data: { session } };
      if (path === '/v2/sessions' || path === '/v2/sessions/archived') {
        return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
      }
      if (path.endsWith('/reply')) return { status: 200, data: { v: 1, status: 'available', progress: {
        v: 1, mode: 'wait', workflow: { purpose: 'invocation', runId, invocationRecordId: recordId },
        discussion: addressing, acceptedTurnId: 'turn', disposition: 'observing',
        outcome: { kind: 'answer', result: { sessionId, messageId: 'native-final' } },
      } } };
      return { status: 200, data: features.features };
    });
    const defaultRequest = axiosRequest.getMockImplementation()!;
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      if (request.url.endsWith('/participants')) return { status: 200, data: DiscussionParticipantsListResponseV1Schema.parse({
        discussionId, ownerAccountId: accountId, access: 'owner', grants: [],
        participants: [{ participant: { kind: 'session', sessionId }, answerPolicy: 'when_addressed', createdAt: 1 }],
      }) };
      return defaultRequest(request);
    });
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ ...features.features,
      capabilities: { serverIdentity: { serverIdentityId: 'srv_home' } } }), { status: 200 }));
    onTestFinished(() => fetch.mockRestore());
    await runWithServerHttpBaseUrl('https://home.example.test', async () => {
      expect(await resolveSessionTransportContext({ reason: 'session-control', credentials: keyless, idOrPrefix: sessionId }))
        .toMatchObject(retiredSession ? { ok: true, mode: 'plain' }
          : { ok: false, code: scenario === 'session_not_found' ? 'session_not_found' : 'encryption_material_unavailable' });
      axiosGet.mockClear();
      const diagnostics = vi.spyOn(logger, 'warnLocalFile');
      onTestFinished(() => diagnostics.mockRestore());
      const publish = createDiscussionReplyReturnPublisher({ credentials: keyless, machineId,
        serverId: 'server-1', serverHttpBaseUrl: 'https://home.example.test', signal: new AbortController().signal,
        workflowActionContext: buildWorkflowActionContext({ ...accepted.snapshot, runId }), isCurrent: async () => scenario !== 'identity_denied',
        ...(retiredSession && scenario !== 'missing_machine_publisher' ? { postWorkflowMessage: async (publication: DiscussionAgentPostPublicationV1 | DiscussionWorkflowPostPublicationV1) => {
          machinePackets.push({ v: 2, operation: 'terminal_return', machineId, publication });
          if (scenario === 'machine_unavailable') return { v: 1 as const, ok: false as const, error: 'discussions_unavailable' as const };
          if (!machineAcknowledged) throw new Error('Committed Machine return acknowledgement lost');
          return { v: 1 as const, ok: true as const, value: { messageSeq: 2, message: { ...wireMessage(),
            id: 'accepted-reply', localId: publication.request.localId, seq: 2,
            replyTarget: publication.request.replyTarget, content: publication.request.content } } };
        } } : {}),
        actionsSettingsProvider: { getAccountSettings: () => accountSettingsParse({}),
          getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }) } });
      const recover = createWorkflowRunRecoveryReader({ accountId, machineId, storage: { execute: async (operation, options) =>
        operation.operation === 'recovery.list' ? { candidates: [{ run: kit.run(), parentAttempt: 0 }] }
          : kit.execute(operation, options) },
        resolveAccountEncryption: async () => ({ kind: 'available', witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        reconcileInvocation: async () => { throw new Error('A terminal result must not execute again'); },
        onInvocationSettled: async ({ invocation }) => {
          await createWorkflowDiscussionResultPublisher({ credentials: keyless, origin,
            isCurrent: async () => true, publish })({ runId, invocation });
        } });
      await recover('startup');
      if (scenario === 'machine_ack_lost') {
        expect(kit.run().workflowCustodyState).toBe('pending');
        machineAcknowledged = true;
        await recover('reconnect');
      }
      expect(axiosGet.mock.calls.some(([url]) => new URL(String(url)).pathname === `/v2/sessions/${sessionId}`), JSON.stringify({
        reads: axiosGet.mock.calls.map(([url]) => new URL(String(url)).pathname),
        requests: axiosRequest.mock.calls.map(([request]) => ({ method: request.method, path: new URL(request.url).pathname })),
        diagnostics: diagnostics.mock.calls, custody: kit.run().workflowCustodyState,
      }))
        .toBe(scenario !== 'identity_denied');
      const pending = ['material_unavailable', 'missing_machine_publisher', 'machine_unavailable'].includes(scenario);
      expect(kit.run()).toMatchObject({ state: 'cancelled', workflowCustodyState: pending ? 'pending' : 'settled' });
      expect(kit.rowById(recordId)?.index.lifecycle).toBe('completed');
      if (scenario === 'session_not_found' || scenario === 'identity_denied') {
        expect(refusalMutations).toEqual([expect.objectContaining({ kind: 'discussion_publication',
          acceptedTurnId: 'turn', publication: { kind: 'failed', failure: expect.objectContaining({
            code: 'discussion_post_denied', retryable: false,
          }) } })]);
      }
      if (retiredSession) {
        expect(retiredRpc).not.toHaveBeenCalled();
        expect(machinePackets).toHaveLength(scenario === 'missing_machine_publisher' ? 0 : scenario === 'machine_ack_lost' ? 2 : 1);
        if (scenario === 'machine_ack_lost') expect(machinePackets[1]).toEqual(machinePackets[0]);
        for (const packet of machinePackets) expect(DiscussionMachinePublicationV2Schema.safeParse(packet).success).toBe(true);
        return;
      }
      const result = await publish({ serverId: 'server-1', requestSessionId: sessionId, requestLocalId: inputLocalId,
        acceptedTurnId: 'turn', workflow, discussion: addressing,
        outcome: { kind: 'answer', result: { sessionId, messageId: 'native-final' } }, message: 'Accepted answer' });
      expect(result).toMatchObject({ ok: false, error: scenario === 'material_unavailable' ? 'discussions_unavailable' : 'discussion_post_denied' });
      expect(axiosRequest.mock.calls.some(([request]) => request.method === 'POST')).toBe(false);
    });
  });
  it.each([
    { originHome: 'server-1', outcome: 'published' }, { originHome: 'srv_home', outcome: 'published' },
    { originHome: 'foreign-home', outcome: 'published' }, { originHome: 'server-1', outcome: 'post_denied' },
    { originHome: 'server-1', outcome: 'post_unavailable' }, { originHome: 'server-1', outcome: 'lost_ack' },
    { originHome: 'server-1', outcome: 'missing_publisher' }, { originHome: 'server-1', outcome: 'home_unavailable' },
    { originHome: 'server-1', outcome: 'action_disabled' },
  ] as const)('binds accepted Workflow custody through the real return publisher, Action policy and sole resource codec to the Machine transport ($originHome, $outcome)', async ({ originHome, outcome }) => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`;
    axiosGet.mockResolvedValue({ status: 200, data: features.features });
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ ...features.features,
      capabilities: { ...features.features.capabilities, serverIdentity: { serverIdentityId: 'srv_home' } } }), {
      status: outcome === 'home_unavailable' ? 503 : 200, headers: { 'content-type': 'application/json' },
    }));
    onTestFinished(() => fetch.mockRestore());
    const sent: import('@happier-dev/protocol/discussions/api').DiscussionWorkflowPostPublicationV1[] = [];
    const workflow = { runId: 'run', invocationRecordId: 'invocation', invocationAttempt: '0' };
    const typedContent = projectWorkflowDiscussionResultContentV1({ ...workflow, lifecycle: 'completed', result: { checked: true } });
    if (!typedContent) throw new Error('Expected completed Workflow content');
    const publication = createDiscussionReplyReturnPublisher({ credentials: { token, encryption: null }, machineId: 'machine',
      workflowActionContext: buildWorkflowActionContext({ runId: workflow.runId, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } }),
      serverId: 'server-1', serverHttpBaseUrl: 'https://home.example.test', signal: new AbortController().signal,
      isCurrent: async () => true, actionsSettingsProvider: { getAccountSettings: () => accountSettingsParse({}),
        getActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
          ...(outcome === 'action_disabled' ? { actions: { 'discussion.reply': { enabled: false } } } : {}) }) },
      ...(outcome === 'missing_publisher' ? {} : { postWorkflowMessage: async (publication: DiscussionAgentPostPublicationV1 | DiscussionWorkflowPostPublicationV1) => {
        if (!('producer' in publication)) throw new Error('Expected a non-Session Workflow result');
        if (outcome === 'post_denied') return { v: 1 as const, ok: false as const, error: 'discussion_post_denied' as const };
        if (outcome === 'post_unavailable') return { v: 1 as const, ok: false as const, error: 'discussions_unavailable' as const };
        if (outcome === 'lost_ack') throw new Error('committed_reply_ack_lost');
        sent.push(publication);
        return { v: 1 as const, ok: true as const, value: { message: { ...wireMessage(), localId: publication.request.localId,
          producerV1: publication.producer, content: publication.request.content, replyTarget: publication.request.replyTarget }, messageSeq: 1 } };
      } }),
    })({ kind: 'workflow_invocation', serverId: originHome, workflow,
      discussion: { discussion: { serverId: originHome, discussionId }, messageId: 'question', throughSeq: 1 },
      producer: { v: 1, kind: 'workflow', ...workflow, execution: { kind: 'action', actionId: 'plugin:external/check' }, outcome: 'answer' },
      content: typedContent });
    if (outcome === 'lost_ack') {
      await expect(publication).resolves.toMatchObject({ ok: false, failure: {
        code: 'outcome_unknown', phase: 'workflow_publication', retryable: true,
      } });
      expect(sent).toEqual([]);
      return;
    }
    const result = await publication;
    if (outcome !== 'published') {
      expect(result).toMatchObject({ ok: false, error: outcome === 'post_denied' || outcome === 'action_disabled'
        ? 'discussion_post_denied' : 'discussions_unavailable' });
      expect(sent).toEqual([]);
      return;
    }
    if (originHome === 'foreign-home') {
      expect(result).toMatchObject({ ok: false, error: 'discussion_post_denied' });
      expect(sent).toEqual([]);
      return;
    }
    expect(result, JSON.stringify({ reads: axiosRequest.mock.calls.map(([request]) => ({ method: request.method, path: new URL(request.url).pathname })), sent: sent.length })).toMatchObject({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.request).toMatchObject({ localId: deriveWorkflowDiscussionReplyLocalIdV1(workflow),
      replyTarget: { kind: 'message', messageId: 'question' }, content: { t: 'plain', v: typedContent } });
    expect(axiosRequest.mock.calls.some(([request]) => request.method === 'POST')).toBe(false);
  });
  it('refuses a readable encrypted invite launch and hides it in the roster', async () => {
    const participantSlotId = 'readable-launch-slot';
    const launch = { executionTarget: { serverId: 'server-1', machineId: 'other-machine' },
      directory: { kind: 'path' as const, path: '/other-folder' },
      agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
    const envelope = { discussionId, ownerAccountId: 'account-1', access: 'owner' as const, grants: [] };
    let stored: unknown;
    const paths: string[] = [];
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      const url = new URL(request.url);
      paths.push(`${request.method} ${url.pathname}`);
      if (readDiscussionCurrentnessFixture(url)) return { status: 200, data: currentness('e2ee') };
      if (url.pathname === `/v1/discussions/${discussionId}/participants` && request.method === 'GET') {
        return { status: 200, data: { ...envelope, participants: stored ? [stored] : [] } };
      }
      if (url.pathname === `/v1/discussions/${discussionId}/participants/invite`) {
        stored = { participant: { kind: 'model', participantSlotId }, launch,
          invitedByAccountId: 'account-1', sessionId: null, answerPolicy: 'when_addressed', createdAt: 1 };
        return { status: 200, data: { ...envelope, changed: true, modelParticipant: stored } };
      }
      throw new Error(`Unexpected Discussion request ${request.method} ${url.pathname}`);
    });
    const dispatch = action({ credentials });
    const invite = await dispatch({ actionId: 'discussion.invite', context,
      input: { discussionId, participant: { kind: 'model', participantSlotId, launch } } });
    expect(invite).toMatchObject({ ok: false, errorCode: 'discussion_participant_launch_unavailable' });
    expect(paths.some(path => path.includes('/sessions'))).toBe(false);
    const roster = await dispatch({ actionId: 'discussion.participants.list', input: { discussionId }, context });
    expect(roster).toMatchObject({ participants: [{ display: {
      agentIdentity: { pluginId: 'happier.agent.codex', localId: 'codex' },
    }, launchUnavailable: true }] });
    expect(roster).not.toHaveProperty('participants.0.launch');
  });
  it('keeps an encrypted inviter’s Crew references out of a plain Discussion owned by another Account and reuses the admitted identity on retry', async () => {
    const participantSlotId = 'crew-slot';
    const launch = { kind: 'crew_member' as const, crewId: 'private-crew', crewRowId: 'private-row',
      display: { name: 'Visible reviewer', agentIdentity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };
    const envelope = { discussionId, ownerAccountId: 'account-2', access: 'edit', grants: [] };
    const writes: unknown[] = [];
    let stored: unknown;
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      const url = new URL(request.url);
      if (readDiscussionCurrentnessFixture(url)) return { status: 200, data: currentness('e2ee') };
      if (url.pathname === `/v1/discussions/${discussionId}`) return { status: 200, data: { discussion: { ...wireSummary(), ownerAccountId: 'account-2', access: 'edit' } } };
      if (url.pathname === `/v1/discussions/${discussionId}/participants`) return { status: 200, data: {
        ...envelope, participants: stored ? [stored] : [],
      } };
      if (url.pathname !== `/v1/discussions/${discussionId}/participants/invite` || !request.data) {
        throw new Error(`Unexpected Discussion request ${request.method} ${url.pathname}`);
      }
      const body = JSON.parse(request.data);
      writes.push(body.participant.launch);
      stored ??= { participant: { kind: 'model', participantSlotId }, launch: body.participant.launch,
        invitedByAccountId: 'account-1', sessionId: null, answerPolicy: 'when_addressed', createdAt: 1 };
      return { status: 200, data: { ...envelope, changed: writes.length === 1, modelParticipant: stored } };
    });
    const dispatch = action({ credentials });
    const invite = () => dispatch({ actionId: 'discussion.invite', context,
      input: { discussionId, participant: { kind: 'model', participantSlotId, launch } } });
    const first = await invite();
    const retry = await invite();
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({ kind: 'sealed', crewInvitation: true,
      name: { t: 'plain', v: launch.display.name }, launch: expect.any(String), tag: expect.any(String) });
    expect(JSON.stringify(writes)).not.toContain(launch.crewId);
    expect(JSON.stringify(writes)).not.toContain(launch.crewRowId);
    expect(first).toMatchObject({ modelParticipant: { launch, launchReservation: { launch, reserved: writes[0] } } });
    expect(retry).toMatchObject({ modelParticipant: { launch, launchReservation: { launch, reserved: writes[0] } } });
    expect(writes[1]).toMatchObject({ tag: (writes[0] as { tag: string }).tag });

    stored = { participant: { kind: 'model', participantSlotId }, launch: writes[0],
      invitedByAccountId: 'account-1', sessionId: 'started-session', answerPolicy: 'when_addressed', createdAt: 1 };
    await expect(action({ credentials, projectParticipantRosterOnly: true })({
      actionId: 'discussion.participants.list', input: { discussionId }, context,
    })).resolves.toMatchObject({ participants: [{ sessionId: 'started-session', display: launch.display }] });

    // Home projects the label when an old reservation can no longer be started.
    stored = { participant: { kind: 'model', participantSlotId }, display: launch.display,
      invitedByAccountId: 'account-1', sessionId: null, answerPolicy: 'when_addressed', createdAt: 1 };
    await expect(invite()).resolves.toMatchObject({ ok: false, errorCode: 'discussion_participant_launch_unavailable' });
    expect(writes).toHaveLength(2);
    await expect(dispatch({ actionId: 'discussion.participants.list', input: { discussionId }, context }))
      .resolves.toMatchObject({ participants: [{ display: launch.display }] });
  });

  it('refuses a model invite when Home reports a plain Discussion owned by this Account while its keys are active', async () => {
    const participantSlotId = 'own-plain-slot';
    const launch = { kind: 'crew_member' as const, crewId: 'private-crew', crewRowId: 'private-row',
      display: { name: 'Visible reviewer', agentIdentity: { pluginId: 'happier.agent.claude', localId: 'claude' } } };
    const envelope = { discussionId, ownerAccountId: 'account-1', access: 'owner', grants: [] };
    const writes: unknown[] = [];
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      const url = new URL(request.url);
      if (readDiscussionCurrentnessFixture(url)) return { status: 200, data: currentness('e2ee') };
      if (url.pathname === `/v1/discussions/${discussionId}`) return { status: 200, data: { discussion: wireSummary() } };
      if (url.pathname === `/v1/discussions/${discussionId}/participants`) return { status: 200, data: {
        ...envelope, participants: [],
      } };
      if (url.pathname === `/v1/discussions/${discussionId}/participants/invite` && request.data) {
        writes.push(JSON.parse(request.data).participant.launch);
        return { status: 200, data: { ...envelope, changed: true } };
      }
      throw new Error(`Unexpected Discussion request ${request.method} ${url.pathname}`);
    });
    const result = await action({ credentials })({ actionId: 'discussion.invite', context,
      input: { discussionId, participant: { kind: 'model', participantSlotId, launch } } });
    expect(result).toMatchObject({ ok: false, errorCode: 'account_mode_downgrade_unverified' });
    expect(writes).toHaveLength(0);
  });

  it('preserves a definite present-user refusal instead of reporting unknown invitation outcome', async () => {
    axiosRequest.mockImplementation(async (request: { method: string }) => request.method === 'GET'
      ? { status: 200, data: { discussion: wireSummary() } }
      : { status: 403, data: { error: 'present_user_required' } });
    expect(await action()({ actionId: 'discussion.invite', input: {
      discussionId, participant: { kind: 'account', accountId: 'invited' },
    }, context: { ...context, authority: 'account_automation' } })).toMatchObject({
      ok: false, errorCode: 'present_user_required',
    });
  });

  it('reads the captured Home check-in override without keys and holds unavailable or mismatched results', async () => {
    const read = createDiscussionAutonomousCheckInReader({ credentials: keyless, serverId: 'server-1',
      serverHttpBaseUrl: 'https://home.example.test', resolveServerFeaturesSnapshot: () => features });
    const origin = { serverId: 'server-1', discussionId };
    for (const [settings, expected] of [
      [{}, undefined], [{ coordination: { autonomousCheckIn: { afterTurns: null } } }, { afterTurns: null }],
      [{ coordination: { autonomousCheckIn: { afterTurns: 8 } } }, { afterTurns: 8 }],
      [{ coordination: { autonomousCheckIn: { afterTurns: 0 } } }, null],
    ] as const) {
      axiosRequest.mockResolvedValueOnce({ status: 200, data: { discussionId: origin.discussionId, settings } });
      expect(await read(origin)).toEqual(expected);
    }
    const requestsBefore = axiosRequest.mock.calls.length;
    expect(await read({ ...origin, serverId: 'other-home' })).toBeNull();
    expect(axiosRequest.mock.calls).toHaveLength(requestsBefore);
    axiosRequest.mockResolvedValueOnce({ status: 200, data: { discussionId: 'other-discussion', settings: {} } });
    expect(await read(origin)).toBeNull();
    const aliasRead = createDiscussionAutonomousCheckInReader({ credentials: keyless, serverId: 'profile-1',
      capturedHomeIdentity: Promise.resolve('srv_home'), serverHttpBaseUrl: 'https://home.example.test',
      resolveServerFeaturesSnapshot: () => features });
    axiosRequest.mockResolvedValueOnce({ status: 200, data: { discussionId: origin.discussionId,
      settings: { coordination: { autonomousCheckIn: { afterTurns: null } } } } });
    expect(await aliasRead({ ...origin, serverId: 'srv_home' })).toEqual({ afterTurns: null });
    for (const status of [403, 404, 503]) {
      axiosRequest.mockResolvedValueOnce({ status, data: { error: 'discussion_not_found' } });
      expect(await read(origin)).toBeNull();
    }
    axiosRequest.mockRejectedValueOnce(new Error('Network unavailable'));
    expect(await read(origin)).toBeNull();
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    ownerFingerprint = computeContentPublicKeyFingerprint(deriveBoxPublicKeyFromSeed(
      await deriveKey(credentials.encryption.secret, 'Happy EnCoder', ['content']),
    ));
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      const path = new URL(request.url).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness('plain') };
      if (path === '/v1/discussions' && request.method === 'GET') {
        return { status: 200, data: { discussions: [], nextCursor: null } };
      }
      if (path === '/v1/discussions' && request.method === 'POST') {
        const body = DiscussionCreateRequestV1Schema.parse(JSON.parse(request.data!));
        return { status: 200, data: {
          discussion: { ...wireSummary(), titleContent: body.titleContent },
          firstMessage: { ...wireMessage(), content: body.firstMessage.content },
        } };
      }
      if (path === `/v1/discussions/${discussionId}`) return { status: 200, data: { discussion: wireSummary() } };
      if (path === `/v1/discussions/${discussionId}/messages` && request.method === 'GET') {
        return { status: 200, data: { messages: [wireMessage()], hasMoreOlder: false, messageSeq: 1 } };
      }
      if (path === `/v1/discussions/${discussionId}/messages` && request.method === 'POST') {
        const body = DiscussionPostRequestV1Schema.parse(JSON.parse(request.data!));
        return { status: 200, data: { message: { ...wireMessage(), content: body.content,
          mentionedAccountIds: body.mentionedAccountIds }, messageSeq: 1 } };
      }
      throw new Error('Unexpected request: ' + request.method + ' ' + path);
    });
  });

  it('names the canonical Home identity, never the local profile alias, on Discussion results', async () => {
    // W23-A: an SDK discussion.list returned the daemon's profile alias instead of srv_...
    vi.stubEnv('HAPPIER_BUILD_FEATURES_DENY', '');
    onTestFinished(() => { vi.unstubAllEnvs(); });
    axiosRequest.mockResolvedValueOnce({ status: 200, data: { discussions: [], nextCursor: null } });
    expect(await action({ serverIdentityId: 'srv_home' })({ actionId: 'discussion.list', input: {}, context }))
      .toMatchObject({ v: 1, serverId: 'srv_home', discussions: [] });
  });

  it.each(['snapshot', 'http'] as const)('keeps hosted Session discussion policy isolated with %s feature input', async source => {
    vi.stubEnv('HAPPIER_BUILD_FEATURES_DENY', '');
    const featureHttp = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(features.features));
    resetServerFeaturesClientForTests();
    onTestFinished(() => { featureHttp.mockRestore(); vi.unstubAllEnvs(); resetServerFeaturesClientForTests(); });
    const read = (deny: string) => runAddedHostedSession({
      environment: { HAPPIER_BUILD_FEATURES_DENY: deny }, workingDirectory: '/session', end: () => {},
    }, async () => {
      await Promise.resolve();
      return action(source === 'http' ? { resolveServerFeaturesSnapshot: undefined } : {})({
        actionId: 'discussion.list', input: {}, context,
      });
    });
    expect(await Promise.all([read('sessions.conversations'), read('')])).toMatchObject([
      { ok: false, errorCode: 'unsupported_action' }, { discussions: [] },
    ]);
  });

  it.each(['allowed', 'denied'] as const)('posts a channel message through the plugin Action and Discussion access owner (%s)', async access => {
    const ordinaryRequest = axiosRequest.getMockImplementation()!;
    const posted: unknown[] = [];
    const requestedPaths: string[] = [];
    axiosRequest.mockImplementation(async request => {
      const path = new URL(request.url).pathname;
      requestedPaths.push(`${request.method} ${path}`);
      if (path === `/v1/discussions/${discussionId}` && access === 'denied') {
        return { status: 403, data: { error: 'discussion_access_forbidden' } };
      }
      if (request.method === 'POST' && path.endsWith('/messages')) {
        posted.push(DiscussionPostRequestV1Schema.parse(JSON.parse(request.data)));
      }
      return ordinaryRequest(request);
    });
    const pluginId = 'happier.channels';
    const actionsSettings = setActionApprovalOverride({ actionId: 'discussion.post', surface: 'plugin', approvalRequired: false,
      settings: normalizeActionsSettingsV1({}) });
    const service = createPluginInvocationActionsService({
      seed: {
        plugin: { id: pluginId, version: '0.0.0' },
        contribution: { id: 'inbound', qualifiedId: `${pluginId}/actions/inbound` },
        occurrenceId: 'channels-discussion-test',
        sourceCustody: { kind: 'development', registeredRootId: 'channels-discussion-root' },
        resolveCurrentPluginMaterializationRef: createPluginActionCallerMaterializationFixture(pluginId).resolveCurrentPluginMaterializationRef,
        surface: 'background', signal: new AbortController().signal, isOccurrenceCurrent: () => true,
        approvalContext: { serverId: 'server-1', runtimeAccountId: 'account-1', expectedAccountId: 'account-1' },
      },
      actionExecutor: createCliActionExecutorHarness({
        token: keyless.token, credentials: keyless, sessionId: 'cli-global',
        mode: 'plain', ctx: null, serverId: 'server-1', serverHttpBaseUrl: 'https://home.example.test',
        resolveServerFeaturesSnapshot: () => features,
        actionsSettingsProvider: {
        getAccountSettings: () => accountSettingsParse({ actionsSettingsV1: actionsSettings }),
        getActionsSettings: () => actionsSettings,
      } }, { discussionAction: action() }).executor,
      invokeContributedAction: async () => { throw new Error('Discussion is a host Action'); },
    });
    const channelContent = { ...content, externalSource: { kind: 'channel' as const,
      providerPluginId: pluginId, conversationDisplayName: 'Support', senderDisplayName: 'Ada' } };
    const result = service.execute('discussion.post', { discussionId, localId: 'external-input-1', content: channelContent });
    if (access === 'allowed') {
      await expect(result, JSON.stringify(requestedPaths)).resolves.toMatchObject({ v: 1, message: { discussionId, content: channelContent } });
      expect(posted).toHaveLength(1);
    } else {
      await expect(result, JSON.stringify(requestedPaths)).rejects.toMatchObject({ code: 'discussion_access_forbidden' });
      expect(posted).toHaveLength(0);
    }
  });

  it('feeds admitted executable participants through the SessionTarget front door without starting model slots', async () => {
    // The complete CLI host resolves the bound source through its real reader;
    // only these authenticated Home HTTP responses are substituted.
    axiosGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness('plain') };
      if (path === '/v2/sessions/origin-session' || path === '/v2/sessions/participant-session') return { status: 200, data: {
        session: createCurrentSessionProjectionRecordFixture({ id: path.endsWith('/origin-session') ? 'origin-session' : 'participant-session',
          encryptionMode: 'plain', metadata: '{}', share: null,
          effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
        }),
      } };
      throw new Error('Unexpected source Session read: ' + path);
    });
    const requests: string[] = [];
    axiosRequest.mockImplementation(async (request: { url: string; method: string }) => {
      requests.push(request.url);
      return { status: 200, data: { discussionId, ownerAccountId: 'account-1', access: 'owner',
        grants: [], participants: [{ participant: { kind: 'session', sessionId: 'participant-session' },
          answerPolicy: 'when_addressed', createdAt: 1 }] } };
    });
    const received: string[] = [];
    const executor = discussionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"session.message.send": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), discussionAction: action(),
      sessionSendMessage: async ({ sessionId }) => { received.push(sessionId); return { status: 'accepted', localId: 'input-1' }; },

    });
    const sent = await executor.execute('session.message.send', { sessionId: { selector: 'discussion', discussionId },
      message: 'Question' }, { ...context, defaultSessionId: 'origin-session' });
    expect(sent, JSON.stringify(sent))
      .toMatchObject({ ok: true, result: { kind: 'fanout', results: [{ target: { serverId: 'server-1', sessionId: 'participant-session' },
        result: { ok: true, result: { status: 'accepted' } } }] } });
    expect(received).toEqual(['participant-session']);
    expect(requests).toEqual([`https://home.example.test/v1/discussions/${discussionId}/participants`]);
  });

  it('materializes create and invite selectors before the concrete captured-Home HTTP boundary', async () => {
    const original = axiosRequest.getMockImplementation()!;
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      const path = new URL(request.url).pathname;
      if (path === '/v1/discussions/source/participants') return { status: 200, data: {
        discussionId: 'source', ownerAccountId: 'account-1', access: 'owner', grants: [], participants: [
          { participant: { kind: 'session', sessionId: 'chosen' }, answerPolicy: 'when_addressed', createdAt: 1 },
        ],
      } };
      if (path === `/v1/discussions/${discussionId}/participants/invite`) return { status: 200, data: {
        discussionId, ownerAccountId: 'account-1', access: 'owner', grants: [], changed: true,
      } };
      return original(request);
    });
    // The person chose Ask, and this host has no approval transport: the real Action policy must refuse
    // until the caller supplies the persisted surface waiver below.
    const executor = discussionExecutor({ discussionAction: action(), approvalsCreate: undefined });
    const participant = { kind: 'session', sessionId: { selector: 'discussion', discussionId: 'source' } };
    expect(await executor.execute('discussion.create', { ...createInput, participants: [participant] }, { ...context,
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: { 'discussion.create': { approvalRequiredSurfaces: ['cli'] } } }) }))
      .toMatchObject({ ok: false, errorCode: 'approvals_not_supported' });
    expect(axiosRequest.mock.calls.some(([request]) => request.method === 'POST')).toBe(false);
    // This fixture tests concrete transport after the caller's persisted CLI
    // waiver; UI direct admission must not silently waive the CLI danger floor.
    const transportContext = { ...context, actionsSettings: normalizeActionsSettingsV1({ v: 1,
      approvalWaivedSurfaces: { 'discussion.create': ['cli'], 'discussion.invite': ['cli'] },
    }) };
    const created = await executor.execute('discussion.create', { ...createInput, participants: [participant] }, transportContext);
    expect(created.ok, JSON.stringify(created)).toBe(true);
    expect(created).toMatchObject({ ok: true, result: { discussion: { id: discussionId } } });
    expect(await executor.execute('discussion.invite', { discussionId, participant }, transportContext))
      .toMatchObject({ ok: true, result: { changed: true } });
    const writes = axiosRequest.mock.calls.map(([request]) => request)
      .filter(request => request.method === 'POST').map(request => ({ path: new URL(request.url).pathname, body: JSON.parse(request.data) }));
    expect(writes).toMatchObject([
      { path: '/v1/discussions', body: { participants: [{ kind: 'session', sessionId: 'chosen' }] } },
      { path: `/v1/discussions/${discussionId}/participants/invite`, body: { participant: { kind: 'session', sessionId: 'chosen' } } },
    ]);
  });

  it.each(['server-1', 'srv_home'])('runs the registered people candidate Action through captured Home %s and native pager', async requestedServerId => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`;
    const profiles = ['account-1', 'candidate'].map(id => ({ id, name: id, username: id, firstName: id,
      lastName: null, avatar: null, bio: null, badges: [], status: 'none', publicKey: null }));
    axiosRequest.mockResolvedValue({ status: 200, data: { users: profiles, nextCursor: 'next-people' } });
    const executor = discussionExecutor({ discussionAction: action({ credentials: { token, encryption: null }, serverIdentityId: 'srv_home' }) });
    expect(await executor.execute('discussion.candidates.list', { source: 'people', query: 'candidate', cursor: 'previous' }, { ...context, serverId: requestedServerId }))
      .toMatchObject({ ok: true, result: { source: 'people', serverId: 'server-1',
        candidates: [{ kind: 'account', participant: { kind: 'account', accountId: 'candidate' } }], nextCursor: 'next-people' } });
    expect(axiosRequest.mock.calls[0]?.[0]).toMatchObject({ method: 'GET',
      url: 'https://home.example.test/v1/user/search?query=candidate&purpose=collaboration&cursor=previous' });
    expect(await executor.execute('discussion.candidates.list', { source: 'people', query: 'candidate' },
      { ...context, serverId: 'other-home' })).toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(axiosRequest).toHaveBeenCalledTimes(1);
  });

  it('offers candidate model selections from either spelling of the captured Home', async () => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-1' })).toString('base64url')}.signature`;
    const executor = discussionExecutor({
      discussionAction: action({ credentials: { token, encryption: null }, serverIdentityId: 'srv_home' }),
    });
    const model = (serverId: string, label: string) => ({
      label,
      selection: { kind: 'model', launch: {
        executionTarget: { serverId, machineId: 'machine-1' }, directory: { kind: 'path', path: '/work' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      } },
    });
    const local = model('server-1', 'Local profile');
    const sameHome = model('srv_home', 'Advertised Home');
    const foreign = model('other-home', 'Different Home');
    const result = await executor.execute('discussion.candidates.list',
      { source: 'models', options: [local, sameHome, foreign] }, { ...context, serverId: 'srv_home' });
    expect(result).toMatchObject({ ok: true, result: { source: 'models', serverId: 'server-1', candidates: [
      { kind: 'model', ...local }, { kind: 'model', ...sameHome },
    ], nextCursor: null } });
    expect(axiosRequest).not.toHaveBeenCalled();
  });

  it.each(['session.status.get', 'session.targets.resolve'] as const)('signs selector participant and uncached feature reads with the original SessionTarget root (%s)', async rootActionId => {
    const keyPair = installationKeyPairFixture();
    const target = { kind: 'machine' as const, machineId: 'machine-1' };
    const authorization = { v: 1, token: 'selector-proof', binding: {
      serverIdentityId: 'server-1', accountId: 'account-1', principalId: 'principal-1', credentialId: 'credential-1',
      grant: API_TOKEN_FULL_GRANT_V1, machineId: 'machine-1', actionId: rootActionId, requestId: 'selector-request',
      custodianAccountId: 'account-1', installationId: 'installation-1', requestEnvelopeDigest: 'd'.repeat(43), target,
    } } satisfies ExternalActionExecutionAuthorizationV1;
    const proofs: { path: string; bearer: string | null; effectActionId: string | null; valid: boolean }[] = [];
    const verify = (headers: Headers, path: string) => {
      proofs.push({ path, bearer: headers.get('authorization'), effectActionId: headers.get(EXTERNAL_ACTION_EFFECT_ACTION_HEADER),
        valid: verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token,
        effectActionId: rootActionId, target, installationId: 'installation-1', requestId: 'selector-request',
        method: 'GET', path, publicKey: keyPair.publicKey,
        signature: headers.get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)! }) });
    };
    vi.stubGlobal('fetch', async (_url: string | URL | Request, init?: RequestInit) => {
      verify(new Headers(init?.headers), '/v1/features');
      return Response.json(features.features);
    });
    axiosRequest.mockImplementation(async (request: { url: string; headers: Record<string, string> }) => {
      verify(new Headers(request.headers), `/v1/discussions/${discussionId}/participants`);
      return { status: 200, data: { discussionId, ownerAccountId: 'account-1', access: 'owner',
        grants: [], participants: [] } };
    });
    try {
      expect(await action({ resolveServerFeaturesSnapshot: undefined,
        credentials: { token: 'daemon-token', encryption: null }, serverIdentityId: 'server-1',
        externalActionMachineRequestPrivateKey: keyPair.secretKey, externalActionMachineInstallationId: 'installation-1',
      })({ actionId: 'discussion.participants.list', input: { discussionId }, context: {
        serverId: 'server-1', surface: 'agent', authority: 'account_automation',
        externalActionCredential: { accountId: 'account-1', principalId: 'principal-1', credentialId: 'credential-1', grant: API_TOKEN_FULL_GRANT_V1 },
        externalActionExecutionAuthorization: authorization, externalActionTarget: target,
      } })).toMatchObject({ discussionId, participants: [] });
      expect(proofs).toEqual(['/v1/features', `/v1/discussions/${discussionId}/participants`].map(path => ({
        path, bearer: null, effectActionId: rootActionId, valid: true,
      })));
    } finally { vi.unstubAllGlobals(); }
  });

  it('uses the signed candidate root for an uncached feature read as well as its directory request', async () => {
    const keyPair = installationKeyPairFixture();
    const target = { kind: 'machine' as const, machineId: 'machine-1' };
    const authorization = { v: 1, token: 'candidate-proof', binding: {
      serverIdentityId: 'server-1', accountId: 'account-1', principalId: 'principal-1', credentialId: 'credential-1',
      grant: API_TOKEN_FULL_GRANT_V1, machineId: 'machine-1', actionId: 'discussion.candidates.list', requestId: 'candidate-request',
      custodianAccountId: 'account-1', installationId: 'installation-1', requestEnvelopeDigest: 'd'.repeat(43), target,
    } } satisfies ExternalActionExecutionAuthorizationV1;
    const featureRequests: string[] = [];
    vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
      featureRequests.push(String(url));
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toBeNull();
      expect(headers.get(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER)).toBe(authorization.token);
      expect(verifyExternalActionMachineRequestV1({ authorizationToken: authorization.token,
        effectActionId: 'discussion.candidates.list', target, installationId: 'installation-1',
        requestId: authorization.binding.requestId, method: 'GET', path: '/v1/features',
        publicKey: keyPair.publicKey, signature: headers.get(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER)! })).toBe(true);
      return Response.json(features.features);
    });
    axiosRequest.mockResolvedValue({ status: 200, data: { users: [], nextCursor: null } });
    try {
      expect(await action({ resolveServerFeaturesSnapshot: undefined,
        credentials: { token: 'daemon-token', encryption: null }, serverIdentityId: 'server-1',
        externalActionMachineRequestPrivateKey: keyPair.secretKey, externalActionMachineInstallationId: 'installation-1',
      })({ actionId: 'discussion.candidates.list', input: { source: 'people', query: 'bob' }, context: {
        serverId: 'server-1', surface: 'agent', authority: 'account_automation',
        externalActionCredential: { accountId: 'account-1', principalId: 'principal-1', credentialId: 'credential-1', grant: API_TOKEN_FULL_GRANT_V1 },
        externalActionExecutionAuthorization: authorization, externalActionTarget: target,
      } })).toMatchObject({ source: 'people', candidates: [], nextCursor: null });
      expect(featureRequests).toEqual(['https://home.example.test/v1/features']);
      const request = axiosRequest.mock.calls[0]?.[0];
      expect(request.headers.Authorization).toBeUndefined();
      expect(request.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe('discussion.candidates.list');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['plain', 'e2ee'] as const)('keeps channel provenance inside the ordinary Discussion %s content envelope', async mode => {
    const caller = mode === 'plain' ? keyless : credentials;
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials: caller, mode });
    const crypto: SessionStoredContentCryptoContext = key.mode === 'plain' ? plain
      : { mode: 'e2ee', ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' } };
    const channelContent = { ...content, externalSource: { kind: 'channel' as const,
      providerPluginId: 'happier.channel.telegram', conversationDisplayName: 'Private support channel', senderDisplayName: 'Private sender' } };
    const posted: unknown[] = [];
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/encryption/currentness')) return { status: 200, data: currentness(mode) };
      if (path === `/v1/discussions/${discussionId}`) return { status: 200, data: { discussion: wireSummary(crypto, key.dataEncryptionKey) } };
      if (path.endsWith('/messages') && request.method === 'POST') {
        const body = DiscussionPostRequestV1Schema.parse(JSON.parse(request.data!));
        posted.push(body);
        expect(openSessionStoredContent({ ...crypto, content: body.content })).toEqual(channelContent);
        if (mode === 'e2ee') {
          expect(request.data).not.toContain(channelContent.externalSource.conversationDisplayName);
          expect(request.data).not.toContain(channelContent.externalSource.senderDisplayName);
          expect(request.data).not.toContain(channelContent.externalSource.providerPluginId);
        }
        return { status: 200, data: { message: { ...wireMessage(crypto), localId: body.localId, content: body.content }, messageSeq: 1 } };
      }
      throw new Error('Unexpected channel provenance transport request');
    });
    const result = await action({ credentials: caller })({ actionId: 'discussion.post',
      input: { discussionId, localId: 'channel-provenance-1', content: channelContent }, context });
    expect(result).toMatchObject({ message: { content: channelContent } });
    expect(posted).toHaveLength(1);
  });

  it.each(['plain', 'e2ee'] as const)('opens the latest-message %s envelope through the same resource codec as its title', async mode => {
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials: mode === 'plain' ? keyless : credentials, mode });
    const crypto: SessionStoredContentCryptoContext = key.mode === 'plain' ? plain
      : { mode: 'e2ee', ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' } };
    const summary = wireSummary(crypto, key.dataEncryptionKey);
    const stored = DiscussionSummaryV1Schema.parse({ ...summary, latestMessage: {
      ...summary.latestMessage, content: sealSessionStoredContent({ ...crypto, payload: content }),
    } });
    axiosRequest.mockResolvedValue({ status: 200, data: { discussions: [stored], nextCursor: null } });
    const result = await action({ credentials: mode === 'plain' ? keyless : credentials })({ actionId: 'discussion.list', input: {}, context });
    expect(result).toMatchObject({ incomplete: false, discussions: [{ title: 'Title', latestMessage: { content } }] });
    expect(axiosRequest.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual(['/v1/discussions']);
  });

  it.each(['plain', 'e2ee'] as const)('opens filtered first-message %s envelopes with the summary key and no per-thread reads', async mode => {
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials: mode === 'plain' ? keyless : credentials, mode });
    const crypto: SessionStoredContentCryptoContext = key.mode === 'plain' ? plain
      : { mode: 'e2ee', ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' } };
    const summary = wireSummary(crypto, key.dataEncryptionKey);
    const stored = { ...summary, firstMessage: wireMessage(crypto) };
    const reader = action({ credentials: mode === 'plain' ? keyless : credentials });
    axiosRequest.mockResolvedValue({ status: 200, data: { discussions: [stored], nextCursor: null } });
    expect(await reader({ actionId: 'discussion.list', input: { state: 'active', anchorDocArtifactId: 'doc' }, context }))
      .toMatchObject({ discussions: [{ firstMessage: { content, messageRef: { discussion: { serverId: 'server-1', discussionId } } } }] });
    axiosRequest.mockResolvedValueOnce({ status: 200, data: { discussions: [{ ...summary, firstMessage: null }], nextCursor: null } });
    expect(await reader({ actionId: 'discussion.list', input: { state: 'active', anchorDocArtifactId: 'doc' }, context }))
      .toMatchObject({ discussions: [{ firstMessage: null }] });
    axiosRequest.mockResolvedValueOnce({ status: 200, data: { discussions: [summary], nextCursor: null } });
    expect(await reader({ actionId: 'discussion.list', input: {}, context })).not.toHaveProperty('discussions.0.firstMessage');
    expect(axiosRequest.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual(Array(3).fill('/v1/discussions'));
  });

  it('opens a canvas Discussion first message carrying an encrypted stored reaction', async () => {
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials, mode: 'e2ee' });
    const crypto: SessionStoredContentCryptoContext = { mode: 'e2ee', ctx: { encryptionKey: key.dataKey!, encryptionVariant: 'dataKey' } };
    const message = wireMessage(crypto);
    const reaction = { kind: 'unicode', emoji: '👍' } as const;
    const identity = { targetKind: 'discussion_message', targetId: message.id, actorId: 'account-1' } as const;
    const stored = { ...wireSummary(crypto, key.dataEncryptionKey), anchor: {
      kind: 'canvas', canvas: { ref: { serverId: 'server-1', artifactId: 'work' }, revision: { headerVersion: 1, bodyVersion: 1 } },
    }, firstMessage: { ...message, reactions: [{
      ...identity,
      equalityToken: deriveMessageReactionEqualityTokenV1(identity, reaction, key.dataKey),
      encryptedPayload: sealSessionStoredContent({ ...crypto, payload: reaction }),
    }] } };
    axiosRequest.mockResolvedValue({ status: 200, data: { discussions: [stored], nextCursor: null } });

    const result = await action({ credentials })({ actionId: 'discussion.list', input: { anchorCanvasArtifactId: 'work' }, context });

    expect(result).toMatchObject({ incomplete: false, discussions: [{ firstMessage: { id: message.id, content } }] });
    expect(result).not.toHaveProperty('discussions.0.firstMessage.reactions');
  });

  it('keeps unavailable latest content null and incomplete without treating older omitted content as a failure', async () => {
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials, mode: 'e2ee' });
    const crypto: SessionStoredContentCryptoContext = { mode: 'e2ee', ctx: { encryptionKey: key.dataKey!, encryptionVariant: 'dataKey' } };
    const summary = wireSummary();
    const mismatch = DiscussionSummaryV1Schema.parse({ ...summary, latestMessage: {
      ...summary.latestMessage, content: sealSessionStoredContent({ ...crypto, payload: content }),
    } });
    axiosRequest.mockResolvedValueOnce({ status: 200, data: { discussions: [mismatch], nextCursor: null } });
    expect(await action()({ actionId: 'discussion.list', input: {}, context }))
      .toMatchObject({ incomplete: true, discussions: [{ title: 'Title', latestMessage: { content: null } }] });
    axiosRequest.mockResolvedValueOnce({ status: 200, data: { discussions: [summary], nextCursor: null } });
    const legacy = await action()({ actionId: 'discussion.list', input: {}, context });
    expect(legacy).toMatchObject({ incomplete: false, discussions: [{ title: 'Title' }] });
    expect(legacy).not.toHaveProperty('discussions.0.latestMessage.content');
  });

  it.each(['plain', 'e2ee'] as const)('does not disclose newer latest-message %s content through an addressed Agent list or get', async mode => {
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials: mode === 'plain' ? keyless : credentials, mode });
    const crypto: SessionStoredContentCryptoContext = key.mode === 'plain' ? plain
      : { mode: 'e2ee', ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' } };
    const summary = wireSummary(crypto, key.dataEncryptionKey);
    const newer = DiscussionSummaryV1Schema.parse({ ...summary, messageSeq: 3, latestMessage: {
      ...summary.latestMessage, seq: 3, content: sealSessionStoredContent({ ...crypto, payload: content }),
    } });
    const reader = action({ credentials: mode === 'plain' ? keyless : credentials });
    const protectedContext = { ...context, surface: 'mcp' as const,
      actionCaller: { kind: 'session' as const, sessionId: 'receiver', starterDepth: 0, turnDepth: 0 }, defaultSessionId: 'receiver',
      sessionInputSource: { sourceSessionId: 'receiver', sourceTurnId: 'turn', sourceInputId: 'input', via: 'action' as const,
        discussionAddressing: { discussionId, messageId: 'message-1', throughSeq: 2, participantSessionId: 'receiver' } },
    };
    for (const actionId of ['discussion.list', 'discussion.get'] as const) {
      const input = actionId === 'discussion.list' ? {} : { discussionId };
      const response = actionId === 'discussion.list' ? { discussions: [newer], nextCursor: null } : { discussion: newer };
      axiosRequest.mockResolvedValueOnce({ status: 200, data: response });
      const result = await reader({ actionId, input, context: protectedContext });
      expect(result).toMatchObject(actionId === 'discussion.list'
        ? { incomplete: true, discussions: [{ title: 'Title', latestMessage: { seq: 3, content: null } }] }
        : { discussion: { title: 'Title', latestMessage: { seq: 3, content: null } } });
      expect(JSON.stringify(result)).not.toContain('Hello');
      axiosRequest.mockResolvedValueOnce({ status: 200, data: response });
      expect(await reader({ actionId, input, context })).toMatchObject(actionId === 'discussion.list'
        ? { incomplete: false, discussions: [{ latestMessage: { content } }] }
        : { discussion: { latestMessage: { content } } });
      axiosRequest.mockResolvedValueOnce({ status: 200, data: response });
      expect(await reader({ actionId, input, context: { ...protectedContext, sessionInputSource: undefined } })).toMatchObject(actionId === 'discussion.list'
        ? { incomplete: false, discussions: [{ latestMessage: { content } }] }
        : { discussion: { latestMessage: { content } } });
    }
    const paths = axiosRequest.mock.calls.map(([request]) => new URL(request.url).pathname);
    expect(paths.filter(path => path === '/v1/discussions' || path === `/v1/discussions/${discussionId}`)).toHaveLength(6);
    expect(paths.filter(path => path.endsWith('/data-key/recipients'))).toHaveLength(0);
    expect(paths.filter(path => path.endsWith('/data-key/envelopes'))).toHaveLength(0);
  });

  // The comment is stored like its Document, also when the writer's Account is encrypted.
  it.each([['plain', 'plain'], ['e2ee', 'e2ee'], ['plain', 'e2ee']] as const)('composes %s Doc comments and proposals from a %s Account and rejoins an uncertain root', async (mode, accountMode) => {
    const { caller, homeId, currentnessResponse } = await discussionCreateFixture(accountMode);
    await serveCommentedDocument('doc-1', 'doc-owner', mode);
    const passage = { ref: { kind: 'doc' as const, serverId: 'server-1', artifactId: 'doc-1' },
      revision: { headerVersion: 1, bodyVersion: 1 }, range: { start: 0, end: 6 }, quote: 'Secret' };
    const comment = { kind: 'doc_passage_comment', passage, content };
    let saved: { discussion: ReturnType<typeof wireSummary>; firstMessage: ReturnType<typeof wireMessage> } | undefined;
    let creationRequest: ReturnType<typeof DiscussionCreateRequestV1Schema.parse> | undefined;
    const creationIds: string[] = [];
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      const path = new URL(request.url).pathname;
      if (readDiscussionCurrentnessFixture(new URL(request.url))) return { status: 200, data: currentnessResponse };
      if (path === '/v1/discussions' && request.method === 'GET') return { status: 200,
        data: { discussions: saved ? [saved.discussion] : [], nextCursor: null } };
      if (path === '/v1/discussions' && request.method === 'POST') {
        const body = DiscussionCreateRequestV1Schema.parse(JSON.parse(request.data!));
        creationIds.push(body.creationLocalId!);
        if (saved && creationRequest) {
          expect(body.creationLocalId).toBe(creationRequest.creationLocalId);
          expect(body.creationEqualityEvidenceV1).toEqual(creationRequest.creationEqualityEvidenceV1);
          expect(body.firstMessage.localId).toBe(creationRequest.firstMessage.localId);
          expect(body.firstMessage.requestEqualityEvidenceV1).toEqual(creationRequest.firstMessage.requestEqualityEvidenceV1);
          expect(body.dataEncryptionKey).toBeUndefined();
          return { status: 200, data: saved };
        }
        const key = await openResourceDataKey({ credentials: caller, mode, purpose: 'discussion',
          dataEncryptionKey: body.dataEncryptionKey ?? null });
        const crypto: SessionStoredContentCryptoContext = key.mode === 'plain' ? plain
          : { mode: 'e2ee', ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' } };
        expect(openSessionStoredContent({ ...crypto, content: body.firstMessage.content })).toEqual(comment);
        expect(body.firstMessage.replyTarget).toEqual({ kind: 'doc_passage', doc: { ref: passage.ref, revision: passage.revision } });
        if (mode === 'e2ee') expect(request.data).not.toContain('Secret');
        creationRequest = body;
        const id = deriveDiscussionIdV1({ createdByAccountId: 'account-1', creationLocalId: body.creationLocalId!, anchor: body.anchor })!;
        saved = { discussion: { ...wireSummary(crypto, key.dataEncryptionKey), id, anchor: body.anchor ?? null,
          creationLocalId: body.creationLocalId!, titleContent: body.titleContent },
          firstMessage: { ...wireMessage(crypto), discussionId: id, localId: body.firstMessage.localId!, content: body.firstMessage.content,
            ...('replyTarget' in body.firstMessage ? { replyTarget: body.firstMessage.replyTarget } : {}) } };
        throw new Error('Response lost after commit');
      }
      if (path === `/v1/discussions/${saved?.discussion.id}`) return { status: 200, data: { discussion: saved!.discussion } };
      if (path === `/v1/discussions/${saved?.discussion.id}/data-key/recipients`) return { status: 200, data: { discussionId: saved!.discussion.id,
        ownerAccountId: 'account-1', encryptionMode: mode, access: 'owner', dataEncryptionKey: saved!.discussion.dataEncryptionKey,
        callerDataEncryptionKey: saved!.discussion.dataEncryptionKey, recipients: [] } };
      if (path === `/v1/discussions/${saved?.discussion.id}/messages` && request.method === 'GET') return { status: 200,
        data: { messages: [saved!.firstMessage], hasMoreOlder: false, messageSeq: 1 } };
      if (path === `/v1/discussions/${saved?.discussion.id}/messages` && request.method === 'POST') {
        const body = DiscussionPostRequestV1Schema.parse(JSON.parse(request.data!));
        expect(body.replyTarget).toEqual({ kind: 'message', messageId: 'message-1' });
        expect(body).toMatchObject({ docEditProposal: true });
        if (mode === 'e2ee') expect(request.data).not.toContain('Secret');
        return { status: 200, data: { message: { ...saved!.firstMessage, id: 'proposal-1', seq: 2,
          localId: body.localId, content: body.content, replyTarget: body.replyTarget,
          docEditProposalDispositionV1: { state: 'open' } }, messageSeq: 2 } };
      }
      throw new Error('Unexpected Doc transport request');
    });
    const executor = discussionExecutor({ discussionAction: action({ credentials: caller, serverIdentityId: homeId }) });
    const docContext = { ...context, serverIdentityId: homeId, actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
      'doc.comment.reply': ['cli'], 'doc.edit.propose': ['cli'],
    } }) };
    const input = { target: passage, localId: 'doc-root-retry', content };
    expect(await executor.execute('doc.comment.reply', input, docContext)).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
    const result = await executor.execute('doc.comment.reply', input, docContext);
    expect(result).toMatchObject({ ok: true, result: { message: { localId: input.localId, content: comment,
      messageRef: { kind: 'discussion', discussion: { serverId: homeId, discussionId: saved!.discussion.id }, messageId: 'message-1' } } } });
    expect(new Set(creationIds).size).toBe(1);
    const proposalInput = { discussionRef: { serverId: 'server-1', discussionId: saved!.discussion.id }, target: passage,
      replyTo: { kind: 'discussion', discussion: { serverId: 'server-1', discussionId: saved!.discussion.id }, messageId: 'message-1' },
      localId: 'doc-proposal-retry', baseRevision: passage.revision, before: 'Secret', after: 'Clear', reason: 'Clarify' };
    expect(await executor.execute('doc.edit.propose', proposalInput, docContext)).toMatchObject({ ok: true,
      result: { message: { docEditProposalDispositionV1: { state: 'open' }, content: { kind: 'doc_edit_proposal', proposal: {
        target: passage, baseRevision: passage.revision, before: 'Secret', after: 'Clear', reason: 'Clarify',
      } }, messageRef: { messageId: 'proposal-1' } } } });
    const postAgentMessage: NonNullable<Parameters<typeof createDiscussionActionDeps>[0]['postAgentMessage']> = async raw => {
      const posted = DiscussionAgentPostRequestV1Schema.parse(raw);
      expect(posted).toMatchObject({ sessionId: 'agent-session', discussionId: saved!.discussion.id, request: {
        localId: 'agent-proposal', replyTarget: { kind: 'message', messageId: 'message-1' }, docEditProposal: true,
      } });
      return { v: 1, ok: true, value: { message: { ...saved!.firstMessage, id: 'agent-proposal', seq: 3,
        localId: posted.request.localId!, content: posted.request.content, replyTarget: posted.request.replyTarget,
        docEditProposalDispositionV1: { state: 'open' },
        producerV1: { v: 1, kind: 'agent', sessionId: 'agent-session' } }, messageSeq: 3 } };
    };
    const agent = discussionExecutor({ discussionAction: action({ credentials: caller, serverIdentityId: homeId, postAgentMessage }) });
    expect(await agent.execute('doc.edit.propose', { ...proposalInput, localId: 'agent-proposal' }, {
      ...context, serverIdentityId: homeId, surface: 'agent', authority: 'account_automation', defaultSessionId: 'agent-session',
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'doc.edit.propose': ['agent'] } }),
    })).toMatchObject({ ok: true, result: { message: { docEditProposalDispositionV1: { state: 'open' }, content: { kind: 'doc_edit_proposal' },
      producerV1: { kind: 'agent', sessionId: 'agent-session' } } } });
  });

  it('clamps an Agent read to its protected question cutoff while ordinary user reads stay current', async () => {
    const reader = action();
    const discussionAddressing = { discussionId, messageId: 'message-1', throughSeq: 2, participantSessionId: 'receiver' };
    const agentContext = { ...context, surface: 'agent' as const, defaultSessionId: 'receiver',
      sessionInputSource: { sourceSessionId: 'receiver', sourceTurnId: 'turn', sourceInputId: 'input', via: 'action' as const, discussionAddressing } };
    await reader({ actionId: 'discussion.read', input: { discussionId, messageId: 'message-1', throughSeq: 99 }, context: agentContext });
    const agentRead = axiosRequest.mock.calls.find(([request]) => new URL(request.url).pathname.endsWith('/messages'))![0];
    expect(new URL(agentRead.url).searchParams.get('throughSeq')).toBe('2');
    expect(new URL(agentRead.url).searchParams.get('messageId')).toBe('message-1');
    axiosRequest.mockClear();
    await reader({ actionId: 'discussion.read', input: { discussionId }, context });
    const humanRead = axiosRequest.mock.calls.find(([request]) => new URL(request.url).pathname.endsWith('/messages'))![0];
    expect(new URL(humanRead.url).searchParams.has('throughSeq')).toBe(false);
    expect(await reader({ actionId: 'discussion.read', input: { discussionId, askedRequestFields: ['question'] }, context: agentContext }))
      .toMatchObject({ askedRequests: { kind: 'list', complete: false } });
  });

  it.each(['locked', 'refused', 'past_cutoff'] as const)('preserves the typed exact parent failure for %s content', async scenario => {
    const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: new Uint8Array(32).fill(3), encryptionVariant: 'dataKey' as const } };
    axiosRequest.mockImplementation(async ({ url, headers }: { url: string; headers: Record<string, string> }) => {
      expect(new URL(url).pathname).toBe(`/v1/discussions/${discussionId}/messages`);
      expect(new Headers(headers).get('accept')).toBe(DISCUSSION_EXACT_MESSAGE_KEY_CONTEXT_ACCEPT_V1);
      if (scenario === 'refused') return { status: 404, data: { error: 'discussion_not_found' } };
      return { status: 200, data: DiscussionMessagesResponseV1Schema.parse({
        messages: [{ ...wireMessage(crypto), seq: scenario === 'past_cutoff' ? 3 : 1 }],
        hasMoreOlder: false, messageSeq: 2,
        keyContext: { encryptionMode: 'e2ee', keyReadiness: false, dataEncryptionKey: null },
      }) };
    });
    expect(await action()({ actionId: 'discussion.read', input: { discussionId, messageId: 'message-1', throughSeq: 2 }, context }))
      .toMatchObject({ ok: false, errorCode: {
        locked: 'encryption_material_unavailable', refused: 'discussion_not_found', past_cutoff: 'discussion_content_unavailable',
      }[scenario] });
    expect(axiosRequest).toHaveBeenCalledTimes(1);
  });

  it('reads retained Task Discussions and keeps historical standalone opens read-only', async () => {
    const homeId = 'srv_discussion_recovery';
    const accountId = 'account-1';
    const serverUrl = 'https://discussion-recovery.test';
    const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;
    const caller = { token, encryption: { type: 'rotatedContent', contentRoot: account.contentRoot,
      recoveryLocator: account.locator } } as const satisfies Credentials;
    const predecessor = { token, encryption: { type: 'legacy', secret: account.original } } as const;
    const oldRecipient = await resolveVerifiedResourceRecipientV1({ ...account.originalCurrentness, homeId, accountId });
    if (!oldRecipient) throw new Error('Expected the signed retained Task recipient');
    const taskDataKey = new Uint8Array(32).fill(53);
    const task = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: oldRecipient },
      purpose: 'task', dataKey: taskDataKey, randomBytes: tweetnacl.randomBytes });
    const standalone = await createResourceDataKey({ credentials: predecessor, mode: 'e2ee', suite: 'legacy', purpose: 'discussion' });
    if (standalone.mode !== 'e2ee') throw new Error('Expected retained BOX Discussion key');
    const discussionDataKey = new Uint8Array(32).fill(54);
    const taskKey = { encryptedTaskKey: task.encryptedDataKey,
      wrappedDiscussionKey: await sealDiscussionTaskWrappedKeyV1(discussionDataKey, taskDataKey,
        async (value, key) => encodeBase64(encryptWithDataKey(value, key))) };
    const crypto = { mode: 'e2ee', ctx: { encryptionKey: discussionDataKey, encryptionVariant: 'dataKey' } } as const;
    const anchor = { kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task-1', accountId) } };
    const summary = DiscussionSummaryV1Schema.parse({ ...wireSummary(crypto), id: 'task-discussion-task-todo-1',
      titleContent: sealSessionStoredContent({ ...crypto, payload: { v: 1, title: 'Title' } }),
      anchor, taskKey, recipientKeyPreparationRequired: false });
    const standaloneSummary = DiscussionSummaryV1Schema.parse({
      ...wireSummary({ ...crypto, ctx: { ...crypto.ctx, encryptionKey: standalone.dataKey } }, standalone.dataEncryptionKey),
      recipientKeyPreparationRequired: true,
    });
    const taskPath = `/v1/discussions/${summary.id}`;
    const standalonePath = `/v1/discussions/${standaloneSummary.id}`;
    const exactPage = DiscussionMessagesResponseV1Schema.parse({ messages: [{ ...wireMessage(crypto), discussionId: summary.id }],
      hasMoreOlder: false, messageSeq: 1, keyContext: { encryptionMode: 'e2ee', dataEncryptionKey: null, keyReadiness: true, taskKey } });
    const getBefore = axiosGet.getMockImplementation();
    const postBefore = axiosPost.getMockImplementation();
    onTestFinished(() => {
      if (getBefore) axiosGet.mockImplementation(getBefore);
      else axiosGet.mockReset();
      if (postBefore) axiosPost.mockImplementation(postBefore);
      else axiosPost.mockReset();
    });
    axiosGet.mockImplementation(async url => {
      expect(url).toBe(serverUrl + ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1);
      return { status: 200, data: account.currentness };
    });
    axiosPost.mockImplementation(async (url, body) => {
      expect(url).toBe(serverUrl + ACCOUNT_RECOVERY_HISTORY_PATH_V1);
      expect(body).toEqual({ homeId, accountId, locator: account.history.binding.ed25519Pk });
      return { status: 200, data: account.history };
    });
    const authenticatedHome = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      expect(String(url)).toBe(serverUrl + '/v1/features/authenticated');
      expect(new Headers(options?.headers).get('authorization')).toBe(`Bearer ${token}`);
      return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } });
    });
    onTestFinished(() => authenticatedHome.mockRestore());
    axiosRequest.mockImplementation(async ({ url }) => {
      switch (new URL(url).pathname) {
        case taskPath: return { status: 200, data: { discussion: summary } };
        case `${taskPath}/messages`: return { status: 200, data: exactPage };
        case standalonePath: return { status: 200, data: { discussion: standaloneSummary } };
        case '/v1/discussions': return { status: 200, data: { discussions: [summary, standaloneSummary], nextCursor: null } };
        default: throw new Error('Unexpected Discussion route');
      }
    });
    const opening = action({ credentials: caller, serverHttpBaseUrl: serverUrl, serverIdentityId: homeId });
    const getInput = { discussionId: summary.id };
    const readInput = { ...getInput, messageId: exactPage.messages[0]!.id };
    expect(await opening({ actionId: 'discussion.read', input: readInput, context }))
      .toMatchObject({ messages: [{ content }], incomplete: false });
    expect(await opening({ actionId: 'discussion.get', input: getInput, context }))
      .toMatchObject({ discussion: { title: 'Title' } });
    expect(await opening({ actionId: 'discussion.get', input: { discussionId: standaloneSummary.id }, context }))
      .toMatchObject({ discussion: { title: 'Title' } });
    expect(await opening({ actionId: 'discussion.list', input: {}, context }))
      .toMatchObject({ discussions: [{ title: 'Title' }, { title: 'Title' }], incomplete: false });
    expect(axiosPost).toHaveBeenCalledTimes(4);
    const scoped = action({ credentials: { ...caller, credentialProvenance: 'api_token' }, serverHttpBaseUrl: serverUrl, serverIdentityId: homeId });
    expect(await scoped({ actionId: 'discussion.read', input: readInput, context }))
      .toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable' });
    expect(axiosPost).toHaveBeenCalledTimes(4);
    expect(axiosRequest.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual([
      `${taskPath}/messages`, taskPath, standalonePath, '/v1/discussions', `${taskPath}/messages`,
    ]);

    for (const [actionId, input] of [
      ['discussion.list', {}], ['discussion.get', getInput], ['discussion.read', readInput],
      ['discussion.attachment.read', { ...readInput, blobId: '8578de54-3f59-4d6d-8293-ff6e4682fd10' }],
    ] as const) {
      const controller = new AbortController();
      const awaitingHistory = Promise.withResolvers<void>();
      axiosPost.mockImplementationOnce(async (_url, _body, options) => {
        if (options?.signal !== controller.signal) throw new Error('Expected the read signal on the history request');
        return await new Promise<never>((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
          awaitingHistory.resolve();
        });
      });
      const outcome = opening({ actionId, input, context, signal: controller.signal });
      await Promise.race([awaitingHistory.promise, outcome.then(() => {
        throw new Error('The Discussion finished before requesting its retained history');
      })]);
      controller.abort();
      await expect.soft(outcome, `${actionId} cancelled during retained history`)
        .resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
    }
  });

  it('opens encrypted exact content from its authorized key context and accepts an earlier Home response', async () => {
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials, mode: 'e2ee' });
    if (key.mode !== 'e2ee') throw new Error('Expected encrypted Discussion key');
    const crypto = { mode: key.mode, ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' as const } };
    const summary = wireSummary(crypto, key.dataEncryptionKey);
    const page = { messages: [wireMessage(crypto)], hasMoreOlder: false, messageSeq: 1 };
    const args = { actionId: 'discussion.read' as const,
      input: { discussionId, messageId: 'message-1', throughSeq: 1 }, context };
    axiosRequest.mockResolvedValueOnce({ status: 200, data: DiscussionMessagesResponseV1Schema.parse({ ...page,
      keyContext: { encryptionMode: key.mode, keyReadiness: true, dataEncryptionKey: key.dataEncryptionKey },
    }) });
    const read = action({ credentials });
    expect(await read(args)).toMatchObject({ messages: [{ content }], incomplete: false });
    expect(axiosRequest.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual([`/v1/discussions/${discussionId}/messages`]);

    axiosRequest.mockClear();
    axiosRequest.mockResolvedValueOnce({ status: 200, data: DiscussionMessagesResponseV1Schema.parse(page) });
    axiosRequest.mockResolvedValueOnce({ status: 200, data: { discussion: summary } });
    expect(await read(args)).toMatchObject({ messages: [{ content }], incomplete: false });
    expect(axiosRequest.mock.calls.map(([request]) => new URL(request.url).pathname))
      .toEqual([`/v1/discussions/${discussionId}/messages`, `/v1/discussions/${discussionId}`]);
  });

  it('opens an exact prompt comment using the returned key context and the stored anchor', async () => {
    const artifactId = 'commented-prompt';
    const item = await createResourceDataKey({ suite: 'self', purpose: 'library-item', artifactId, credentials, mode: 'e2ee' });
    if (item.mode !== 'e2ee') throw new Error('Expected encrypted item key');
    const discussionDataKey = new Uint8Array(32).fill(17);
    const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: discussionDataKey, encryptionVariant: 'dataKey' as const } };
    const wrappedDiscussionKey = await sealDiscussionArtifactWrappedKeyV1(discussionId, discussionDataKey, item.dataKey,
      async (value, key) => encodeBase64(encryptWithDataKey(value, key)));
    const page = DiscussionMessagesResponseV1Schema.parse({
      messages: [wireMessage(crypto)], hasMoreOlder: false, messageSeq: 1,
      keyContext: { encryptionMode: 'e2ee', keyReadiness: true, dataEncryptionKey: null,
        artifactKey: { wrappedDiscussionKey, encryptedArtifactKey: item.dataEncryptionKey } },
    });
    const summary = DiscussionSummaryV1Schema.parse({ ...wireSummary(crypto), keyReadiness: false,
      anchor: { kind: 'doc', doc: { ref: { kind: 'doc', artifactId, serverId: 'server-1' }, revision: { headerVersion: 1, bodyVersion: 1 } } },
    });
    axiosRequest.mockImplementation(async ({ url }) => {
      const path = new URL(url).pathname;
      if (path === `/v1/discussions/${discussionId}/messages`) return { status: 200, data: page };
      if (path === `/v1/discussions/${discussionId}`) return { status: 200, data: { discussion: summary } };
      throw new Error(`Unexpected request: ${path}`);
    });

    await expect(action({ credentials })({ actionId: 'discussion.read',
      input: { discussionId, messageId: 'message-1', throughSeq: 1 }, context }))
      .resolves.toMatchObject({ messages: [{ content }], incomplete: false });
  });

  it('intersects exact attachment reads with the protected original cutoff', async () => {
    const blobId = '8578de54-3f59-4d6d-8293-ff6e4682fd10';
    const reference = { blobId, mime: 'text/plain', sizeBytes: 5, sha256: createHash('sha256').update('bytes').digest('hex') };
    axiosRequest.mockImplementation(async request => new URL(request.url).pathname.includes('/attachments/')
      ? { status: 200, data: { blobId, content: { t: 'plain', v: 'Ynl0ZXM=' } } }
      : new URL(request.url).pathname.endsWith('/messages') ? { status: 200, data: {
        messages: [{ ...wireMessage(), id: 'ancestor', content: { t: 'plain', v: { v: 1, parts: [
          { t: 'attachment', attachment: { kind: 'file', id: blobId, name: 'notes.txt', file: reference } },
        ] } } }], messageSeq: 2, hasMoreOlder: false,
      } }
      : { status: 200, data: { discussion: wireSummary() } });
    const discussionAddressing = { discussionId, messageId: 'message-1', throughSeq: 2, participantSessionId: 'receiver' };
    const result = await action()({ actionId: 'discussion.attachment.read',
      input: { discussionId, messageId: 'ancestor', blobId, throughSeq: 99 },
      context: { ...context, surface: 'agent', defaultSessionId: 'receiver',
        sessionInputSource: { sourceSessionId: 'receiver', sourceTurnId: 'turn', sourceInputId: 'input', via: 'action', discussionAddressing } } });
    expect(result).toMatchObject({ ...reference, bytesBase64: 'Ynl0ZXM=' });
    const request = axiosRequest.mock.calls.find(([request]) => new URL(request.url).pathname.includes('/attachments/'))![0];
    expect(new URL(request.url).searchParams.get('throughSeq')).toBe('2');
  });

  it('preserves owned Session archive operands when opening the archived Discussion', async () => {
    const ownedSessions = [{ discussionId, participantSlotId: 'model-slot', sessionId: 'owned-reviewer' }];
    axiosRequest.mockResolvedValueOnce({ status: 200, data: {
      discussion: { ...wireSummary(), archivedAt: 2 }, ownedSessions,
    } });
    const result = await action()({ actionId: 'discussion.archive', input: { discussionId }, context });
    expect(result).toMatchObject({ discussion: { id: discussionId, title: 'Title', archivedAt: 2 }, ownedSessions });
    expect(axiosRequest.mock.calls[0]?.[0]).toMatchObject({ method: 'POST', url: `https://home.example.test/v1/discussions/${discussionId}/archive` });
  });

  it('creates a keyless Home discussion without selecting or fetching a Session', async () => {
    const result = await action()({ actionId: 'discussion.create', input: createInput, context });
    expect(result).toMatchObject({ discussion: { title: 'Title', encryptionMode: 'plain' },
      firstMessage: { content, messageRef: { kind: 'discussion', discussion: { serverId: 'server-1', discussionId }, messageId: 'message-1' } } });
    expect(result).not.toHaveProperty('sessionId');
    const write = axiosRequest.mock.calls.find(([request]) => request.method === 'POST')![0];
    expect(write.url).toBe('https://home.example.test/v1/discussions');
    expect(DiscussionCreateRequestV1Schema.parse(JSON.parse(write.data))).toMatchObject({
      creationLocalId: 'creation-1', titleContent: { t: 'plain' }, firstMessage: { localId: 'message-1', content: { t: 'plain' } },
    });
    expect(axiosRequest.mock.calls.some(([request]) => request.url.includes('/sessions/'))).toBe(false);
  });

  it.each(['plain', 'e2ee'] as const)('composes captured %s file bytes with the original atomic create', async mode => {
    const bytes = Buffer.from([0, 255, 1, 0, 128]);
    const reference = { blobId: '7578de54-3f59-4d6d-8293-ff6e4682fd10', mime: 'application/octet-stream', sizeBytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex') };
    const attached = { v: 1 as const, parts: [{ t: 'attachment' as const,
      attachment: { kind: 'file' as const, id: reference.blobId, name: 'evidence.bin', file: reference } }] };
    const captured: { key: ResourceDataKey | null; bytes: Uint8Array[] } = { key: null, bytes: [] };
    const written: string[] = [];
    const { caller, homeId, currentnessResponse } = await discussionCreateFixture(mode);
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: unknown; headers?: Record<string, string> }) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/encryption/currentness')) return { status: 200, data: currentnessResponse };
      if (request.method === 'GET') return { status: 200, data: { discussions: [], nextCursor: null } };
      expect(path).toBe(DISCUSSION_UPLOAD_PATH_V1);
      expect(request.headers?.['Content-Type']).toBe(DISCUSSION_UPLOAD_CONTENT_TYPE_V1);
      if (!request.data || typeof request.data !== 'object' || !(Symbol.asyncIterator in request.data)) throw new Error('Expected streamed mutation');
      // Axios stream is the external HTTP boundary; all framing and crypto stay real.
      const metadata = await readBinaryUploadFrameV1(request.data as AsyncIterable<Uint8Array>, {
        metadataMaxBytes: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1, decodeMetadata: decodeDiscussionUploadMetadataV1,
        onMetadata: async metadata => {
          if (metadata.operation !== 'create') throw new Error('Expected create');
          if (metadata.input.dataEncryptionKey) written.push(metadata.input.dataEncryptionKey);
          captured.key = await openResourceDataKey({ credentials: caller, mode, dataEncryptionKey: metadata.input.dataEncryptionKey ?? null, purpose: 'discussion' });
          if (captured.key.mode === 'e2ee') {
            const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: captured.key.dataKey, encryptionVariant: 'dataKey' as const } };
            const opened = openSessionStoredContent({ ...crypto, content: metadata.input.firstMessage.content });
            expect(metadata.input.firstMessage.requestEqualityEvidenceV1).toEqual({ kind: 'e2eeTag',
              tag: deriveDiscussionMutationEqualityTagV1({ dataKey: captured.key.dataKey,
                canonicalIntent: serializeDiscussionMutationEqualityIntentV1({ kind: 'post', content: opened as typeof attached,
                  mentionedAccountIds: metadata.input.firstMessage.mentionedAccountIds,
                  mentionedSessionIds: metadata.input.firstMessage.mentionedSessionIds,
                  attachments: metadata.input.firstMessage.attachments }) }) });
          }
          return metadata.attachments;
        },
        onSegment: async (_index, chunks) => {
          const parts: Uint8Array[] = [];
          for await (const chunk of chunks) parts.push(chunk);
          if (!captured.key) throw new Error('Missing resource key');
          const stored = Buffer.concat(parts);
          captured.bytes.push(await openResourceBinaryContent(captured.key, reference, mode === 'plain'
            ? { t: 'plain', v: stored.toString('base64') } : { t: 'encrypted', c: stored.toString('base64') }));
        },
      });
      if (metadata.operation !== 'create' || !captured.key) throw new Error('Expected admitted create');
      const crypto: SessionStoredContentCryptoContext = captured.key.mode === 'plain' ? plain
        : { mode: 'e2ee', ctx: { encryptionKey: captured.key.dataKey, encryptionVariant: 'dataKey' } };
      return { status: 200, data: {
        discussion: { ...wireSummary(crypto, captured.key.dataEncryptionKey), titleContent: metadata.input.titleContent },
        firstMessage: { ...wireMessage(crypto), content: metadata.input.firstMessage.content },
      } };
    });
    const result = await action({ credentials: caller, serverIdentityId: homeId, readAttachmentSource: async blobId => {
      expect(blobId).toBe(reference.blobId); return bytes;
    } })({ actionId: 'discussion.create', input: { ...createInput, firstMessage: { ...createInput.firstMessage, content: attached } }, context });
    expect(result).toMatchObject({ firstMessage: { content: attached } });
    expect(captured.bytes.map(file => Buffer.from(file))).toEqual([bytes]);
    expect(axiosRequest.mock.calls.filter(([request]) => request.method === 'POST')).toHaveLength(1);
    if (mode === 'e2ee') {
      expect(written.map(readEncryptedDataKeyEnvelopeV1Base64Tag)).toEqual([
        ENCRYPTED_DATA_KEY_OTHER_TAG,
      ]);
    }
  });

  it('previews only source routing and actual audiences without sending quote or question plaintext', async () => {
    const source = { kind: 'doc_passage' as const, passage: {
      ref: { kind: 'doc' as const, serverId: 'server-1', artifactId: 'doc-1' },
      revision: { headerVersion: 1, bodyVersion: 1 }, range: { start: 0, end: 6 }, quote: 'Secret',
    } };
    const preview = DiscussionSecondOpinionPreviewV1Schema.parse({ source: { kind: 'doc_passage', doc: { ref: source.passage.ref, revision: source.passage.revision } },
      sourceAudienceAccountIds: ['account-1'], sourceContentReady: true, discussionAudienceAccountIds: ['account-1'],
      missingDiscussionSourceAccountIds: [], discussionDisclosure: { ok: true }, canGrantSource: false, reviewers: [] });
    axiosRequest.mockResolvedValueOnce({ status: 200, data: { ok: true, value: preview } });
    const result = await action()({ actionId: 'discussion.second_opinion.start', input: {
      intent: 'preview', source, title: 'Private title', question: 'Private question', reviewers: [],
      retry: { creationLocalId: 'creation', quoteLocalId: 'quote', questionLocalId: 'question' },
    }, context });
    expect(axiosRequest.mock.calls).toHaveLength(1);
    expect(result).toEqual({ ok: true, value: preview });
    const request = axiosRequest.mock.calls[0]![0];
    expect(request).toMatchObject({ method: 'POST', url: 'https://home.example.test/v1/discussions/second-opinion/preview' });
    expect(JSON.parse(request.data)).toEqual({ source: preview.source, reviewers: [] });
    expect(request.data).not.toMatch(/Secret|Private/);
  });

  it.each(['legacy', 'dataKey'] as const)('creates with live Account currentness and reopens an independent Discussion key (%s)', async variant => {
    const keyPair = tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(9));
    const contentRoot = deriveAccountContentRootV2(credentials.encryption.secret);
    const fixture = await discussionCreateFixture('e2ee', contentRoot);
    if (!fixture.caller.encryption) throw new Error('Expected keyed Discussion credentials');
    const caller: Credentials = variant === 'legacy' ? fixture.caller : { token: fixture.caller.token,
      encryption: { type: 'dataKey', publicKey: keyPair.publicKey, machineKey: keyPair.secretKey, contentRoot } };
    const publicKey = variant === 'legacy' ? deriveBoxPublicKeyFromSeed(
      await deriveKey(credentials.encryption.secret, 'Happy EnCoder', ['content']),
    ) : keyPair.publicKey;
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      if (readDiscussionCurrentnessFixture(new URL(request.url))) return { status: 200, data: {
        ...fixture.currentnessResponse, contentKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(publicKey),
      } };
      if (request.method === 'GET') return { status: 200, data: { discussions: [], nextCursor: null } };
      const body = DiscussionCreateRequestV1Schema.parse(JSON.parse(request.data!));
      // The server's recipient admission consumes the resource fingerprint, not Account currentness's encoding.
      expect(body.expectedOwnerContentPublicKeyFingerprint).toBe(fixture.bindingFingerprint);
      const resource = await openResourceDataKey({ credentials: caller, mode: 'e2ee', purpose: 'discussion', dataEncryptionKey: body.dataEncryptionKey! });
      if (resource.mode !== 'e2ee') throw new Error('Expected encrypted resource');
      const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: resource.dataKey, encryptionVariant: 'dataKey' as const } };
      expect(resource.dataKey).not.toEqual(credentials.encryption.secret);
      expect(openSessionStoredContent({ ...crypto, content: body.firstMessage.content })).toEqual(content);
      return { status: 200, data: { discussion: { ...wireSummary(crypto, body.dataEncryptionKey!), titleContent: body.titleContent },
        firstMessage: { ...wireMessage(crypto), content: body.firstMessage.content } } };
    });
    const result = await action({ credentials: caller, serverIdentityId: fixture.homeId })({ actionId: 'discussion.create', input: createInput, context });
    expect(result).toMatchObject({ discussion: { title: 'Title' }, firstMessage: { content } });
  });

  it.each([
    { name: 'its Session has no running host', error: () => new RpcError('RPC method not available', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE), errorCode: 'session_not_running' },
    { name: 'the request never left', error: () => markRpcRequestDisposition(new Error('connect failed'), 'notSent'), errorCode: 'discussions_unavailable' },
    { name: 'the answer was lost', error: () => markRpcRequestDisposition(new RpcError('RPC call timeout', RPC_ERROR_CODES.OUTCOME_UNKNOWN), 'outcomeUnknown'), errorCode: 'outcome_unknown' },
  ])('says whether an Agent’s new Discussion can exist when $name', async ({ error, errorCode }) => {
    const postAgentMessage = vi.fn<NonNullable<Parameters<typeof createDiscussionActionDeps>[0]['postAgentMessage']>>().mockRejectedValue(error());
    const { caller, homeId, currentnessResponse } = await discussionCreateFixture('plain');
    axiosRequest.mockImplementation(async (request: { url: string }) => readDiscussionCurrentnessFixture(new URL(request.url))
      ? { status: 200, data: currentnessResponse } : { status: 200, data: { discussions: [], nextCursor: null } });
    expect(await action({ credentials: caller, serverIdentityId: homeId, postAgentMessage })({ actionId: 'discussion.create', input: createInput,
      context: { ...context, surface: 'agent', defaultSessionId: 'agent-session',
        actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } } })).toMatchObject({ ok: false, errorCode });
    expect(postAgentMessage).toHaveBeenCalledTimes(1);
  });

  it('tells an Agent whose Session may not start a Discussion what the person can do, and keeps other refusals', async () => {
    const { caller, homeId, currentnessResponse } = await discussionCreateFixture('plain');
    axiosRequest.mockImplementation(async (request: { url: string }) => readDiscussionCurrentnessFixture(new URL(request.url))
      ? { status: 200, data: currentnessResponse } : { status: 200, data: { discussions: [], nextCursor: null } });
    const createRefusedWith = (error: 'discussion_publication_context_unavailable' | 'discussion_access_forbidden') => action({
      credentials: caller, serverIdentityId: homeId, postAgentMessage: async () => ({ v: 1, ok: false, error }) })({
      actionId: 'discussion.create', input: createInput, context: { ...context, surface: 'agent', defaultSessionId: 'agent-session',
        actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } } });
    expect(await createRefusedWith('discussion_publication_context_unavailable')).toMatchObject({ ok: false,
      errorCode: 'discussion_publication_context_unavailable', error: expect.stringContaining('in a new Session here') });
    // A quoted Doc or another Session that may not be shown there has nothing to do with this Session.
    expect(await createRefusedWith('discussion_access_forbidden')).toMatchObject({ ok: false,
      errorCode: 'discussion_access_forbidden', error: 'discussion_access_forbidden' });
  });

  it('keeps native approved creation closed when fresh Account currentness is unavailable', async () => {
    axiosRequest.mockResolvedValue({ status: 503, data: { error: 'unavailable' } });
    const postAgentMessage = vi.fn<NonNullable<Parameters<typeof createDiscussionActionDeps>[0]['postAgentMessage']>>();
    expect(await action({ credentials, postAgentMessage })({ actionId: 'discussion.create', input: createInput,
      context: { ...context, surface: 'agent', authority: 'present_user', defaultSessionId: 'participant-session',
        actionCaller: { kind: 'session', sessionId: 'participant-session', starterDepth: 0, turnDepth: 0 },
        approvedActionReplay: { artifactId: 'reviewed-native-create' } },
    })).toMatchObject({ ok: false, errorCode: 'account_encryption_currentness_unavailable' });
    expect(postAgentMessage).not.toHaveBeenCalled();
    expect(axiosRequest.mock.calls.some(([request]) => request.method === 'POST')).toBe(false);
  });

  it.each(['keyless', 'stale'] as const)('refuses encrypted creation before publication with %s Account material', async state => {
    const { caller, homeId, currentnessResponse } = await discussionCreateFixture('e2ee');
    const staleCredentials = { ...caller, encryption: { ...credentials.encryption, secret: new Uint8Array(32).fill(8) } };
    axiosRequest.mockImplementation(async (request: { url: string; method: string }) => {
      if (readDiscussionCurrentnessFixture(new URL(request.url))) return { status: 200, data: currentnessResponse };
      return { status: 200, data: { discussions: [], nextCursor: null } };
    });
    expect(await action({ serverIdentityId: homeId, credentials: state === 'keyless' ? { ...keyless, token: caller.token } : staleCredentials })({
      actionId: 'discussion.create', input: createInput, context,
    })).toMatchObject({ ok: false, errorCode: 'recipient_key_unavailable' });
    expect(axiosRequest.mock.calls.some(([request]) => request.method === 'POST')).toBe(false);
  });

  it('repeats an encrypted own create with the same key before any committed row can be read', async () => {
    const { caller, homeId, currentnessResponse } = await discussionCreateFixture('e2ee');
    const material: Uint8Array[] = [];
    let listReads = 0;
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      const url = new URL(request.url);
      if (readDiscussionCurrentnessFixture(url)) return { status: 200, data: currentnessResponse };
      if (request.method === 'GET') {
        listReads++;
        return { status: 200, data: { discussions: [], nextCursor: null } };
      }
      const body = DiscussionCreateRequestV1Schema.parse(JSON.parse(request.data!));
      const key = await openResourceDataKey({ credentials: caller, mode: 'e2ee', purpose: 'discussion',
        dataEncryptionKey: body.dataEncryptionKey ?? null });
      if (key.mode !== 'e2ee') throw new Error('Expected encrypted Discussion');
      material.push(key.dataKey);
      const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' as const } };
      return { status: 200, data: { discussion: wireSummary(crypto, key.dataEncryptionKey), firstMessage: wireMessage(crypto) } };
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await action({ credentials: caller, serverIdentityId: homeId })({
        actionId: 'discussion.create', input: createInput, context,
      })).toMatchObject({ discussion: { id: discussionId, title: 'Title' } });
    }
    expect(material).toHaveLength(2);
    expect(material[0]?.every((byte, index) => byte === material[1]?.[index])).toBe(true);
    expect(listReads).toBe(0);
  });

  it.each(['active', 'archived'])('recovers a shared Discussion create key through authorized %s pages after a lost response', async state => {
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials, mode: 'e2ee' });
    if (resource.mode !== 'e2ee') throw new Error('Expected encrypted resource');
    const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: resource.dataKey, encryptionVariant: 'dataKey' as const } };
    let submitted: unknown;
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/encryption/currentness')) return { status: 200, data: currentness('e2ee') };
      if (url.pathname.endsWith('/data-key/recipients')) {
        return { status: 200, data: { discussionId, ownerAccountId: 'account-1', encryptionMode: 'e2ee', access: 'owner',
          dataEncryptionKey: resource.dataEncryptionKey, callerDataEncryptionKey: resource.dataEncryptionKey, recipients: [] } };
      }
      if (request.method === 'GET') {
        expect(url.searchParams.get('creationLocalId')).toBe('creation-1');
        if (url.searchParams.get('state') !== state) return { status: 200, data: { discussions: [], nextCursor: null } };
        if (!url.searchParams.has('cursor')) return { status: 200, data: { discussions: [], nextCursor: 'next' } };
        return { status: 200, data: { discussions: [wireSummary(crypto, resource.dataEncryptionKey)], nextCursor: null } };
      }
      const body = DiscussionCreateRequestV1Schema.parse(JSON.parse(request.data!));
      submitted = body;
      expect(body.dataEncryptionKey).toBeUndefined();
      expect(openSessionStoredContent({ ...crypto, content: body.firstMessage.content })).toEqual(content);
      return { status: 200, data: { discussion: wireSummary(crypto, resource.dataEncryptionKey), firstMessage: wireMessage(crypto) } };
    });
    expect(await action({ credentials, serverIdentityId: discussionHomeId })({ actionId: 'discussion.create',
      input: { ...createInput, participants: [{ kind: 'account', accountId: 'invited' }] }, context,
    })).toMatchObject({ discussion: { id: discussionId } });
    expect(submitted).toMatchObject({ creationLocalId: 'creation-1', firstMessage: { localId: 'message-1' } });
    expect(axiosRequest.mock.calls.some(([request]) => request.url.includes('cursor=next'))).toBe(true);
  });

  it('opens each list row with its own resource mode/key and keeps locked rows incomplete', async () => {
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials, mode: 'e2ee' });
    if (resource.mode !== 'e2ee') throw new Error('Expected encrypted resource');
    const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: resource.dataKey, encryptionVariant: 'dataKey' as const } };
    axiosRequest.mockResolvedValueOnce({ status: 200, data: {
      discussions: [wireSummary(), { ...wireSummary(crypto, resource.dataEncryptionKey), id: 'locked', keyReadiness: false, dataEncryptionKey: null }], nextCursor: null,
    } });
    expect(await action()({ actionId: 'discussion.list', input: {}, context })).toMatchObject({
      incomplete: true, discussions: [{ title: 'Title' }, { id: 'locked', title: null }],
    });
  });

  it.each([
    ['an invited Account', { participants: [{ kind: 'account' as const, accountId: 'invited' }] }],
    ['a Doc whose owner is not the commenter', { firstMessage: { ...createInput.firstMessage, replyTarget: { kind: 'doc_passage' as const,
      doc: { ref: { kind: 'doc' as const, serverId: 'server-1', artifactId: 'doc-1' }, revision: { headerVersion: 1, bodyVersion: 1 } } } } }],
  ])('creates, then delivers the same resource key through the admitted census to %s', async (_label, shared) => {
    const { caller, homeId, currentnessResponse } = await discussionCreateFixture('e2ee');
    const recipientCredentials = { ...credentials, encryption: { ...credentials.encryption, secret: new Uint8Array(32).fill(18) } };
    const recipient = await enrolledDiscussionReader(homeId, 'invited', deriveAccountContentRootV2(recipientCredentials.encryption.secret));
    const documentKey = 'firstMessage' in shared ? await serveCommentedDocument('doc-1', 'invited') : null;
    let resourceKey: Uint8Array | null = null;
    let ownerEnvelope = '';
    const steps: string[] = [];
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      const url = new URL(request.url);
      if (readDiscussionCurrentnessFixture(url)) return { status: 200, data: currentnessResponse };
      if (url.pathname === '/v1/discussions' && request.method === 'GET') return { status: 200, data: { discussions: [], nextCursor: null } };
      if (url.pathname === '/v1/discussions' && request.method === 'POST') {
        steps.push('create');
        const body = DiscussionCreateRequestV1Schema.parse(JSON.parse(request.data!));
        if ('participants' in shared) expect(body.participants).toEqual(shared.participants);
        else expect(body.firstMessage).toMatchObject({ replyTarget: shared.firstMessage.replyTarget });
        ownerEnvelope = body.dataEncryptionKey!;
        const key = await openResourceDataKey({ credentials: caller, mode: 'e2ee', purpose: 'discussion', dataEncryptionKey: ownerEnvelope });
        if (key.mode !== 'e2ee') throw new Error('Expected encrypted resource');
        resourceKey = key.dataKey;
        // Every other reader of the Document opens the thread with the Document's key.
        expect(documentKey && await openDiscussionArtifactWrappedKeyV1(discussionId, body.artifactWrappedKey!, documentKey,
          async (sealed, dataKey) => decryptWithDataKey(decodeBase64(sealed), dataKey))).toEqual(documentKey && resourceKey);
        const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' as const } };
        return { status: 200, data: { discussion: wireSummary(crypto, ownerEnvelope), firstMessage: wireMessage(crypto) } };
      }
      if (url.pathname.endsWith('/data-key/recipients')) {
        steps.push('census');
        return { status: 200, data: { discussionId, ownerAccountId: 'account-1', encryptionMode: 'e2ee', access: 'owner',
          dataEncryptionKey: ownerEnvelope, callerDataEncryptionKey: ownerEnvelope, recipients: ['invited', 'added-by-home'].map(recipientAccountId => ({
            ...recipient.row, recipientAccountId, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null,
          })) } };
      }
      if (url.pathname.endsWith('/data-key/envelopes')) {
        steps.push('commit');
        const body = DiscussionRecipientKeyEnvelopeCommitInputV1Schema.parse(JSON.parse(request.data!));
        expect(body.recipientKeyEnvelopes.map(row => row.recipientAccountId)).toEqual(['invited']);
        expect(body.expectedDataEncryptionKey).toBe(ownerEnvelope);
        expect(await openResourceDataKeyEnvelope({ credentials: recipientCredentials, purpose: 'discussion',
          dataEncryptionKey: body.recipientKeyEnvelopes[0]!.encryptedDataKey })).toEqual(resourceKey);
        return { status: 200, data: { appliedRecipientAccountIds: ['invited'], skippedRecipientAccountIds: [] } };
      }
      throw new Error('Unexpected request');
    });
    const result = await action({ credentials: caller, serverIdentityId: homeId })({ actionId: 'discussion.create',
      input: { ...createInput, ...shared }, context });
    expect(result).toMatchObject({ discussion: { title: 'Title' } });
    expect(steps).toEqual(['create', 'census', 'commit']);
  });

  it.each([
    { state: 'missing tuple', storedEnvelope: false, storedFingerprint: null, chosen: 'account-b', expectedCensusReads: 1, expectedCommits: 1 },
    { state: 'missing tuple nobody here chose', storedEnvelope: false, storedFingerprint: null, chosen: 'account-c', expectedCensusReads: 1, expectedCommits: 0 },
    { state: 'missing tuple without a record', storedEnvelope: false, storedFingerprint: null, chosen: null, expectedCensusReads: 0, expectedCommits: 0 },
    { state: 'rotated binding', storedEnvelope: true, storedFingerprint: 'stale', chosen: 'account-b', expectedCensusReads: 1, expectedCommits: 1 },
    { state: 'current tuple', storedEnvelope: true, storedFingerprint: 'current', chosen: 'account-b', expectedCensusReads: 0, expectedCommits: 0 },
  ] as const)('answers a $state only when the person who shared opens the Discussion', async testCase => {
    if (testCase.chosen) await keepShareRecord(testCase.chosen);
    const resource = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials, mode: 'e2ee' });
    if (resource.mode !== 'e2ee') throw new Error('Expected encrypted resource');
    const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: resource.dataKey, encryptionVariant: 'dataKey' as const } };
    const recipientCredentials = { ...credentials, encryption: { ...credentials.encryption, secret: new Uint8Array(32).fill(19) } };
    const recipient = await enrolledDiscussionReader(discussionHomeId, 'account-b', deriveAccountContentRootV2(recipientCredentials.encryption.secret));
    const fingerprint = recipient.row.contentPublicKeyFingerprint;
    let recipientEnvelope: string | null = testCase.storedEnvelope ? resource.dataEncryptionKey : null;
    let recipientFingerprint: string | null = testCase.storedFingerprint === 'current' ? fingerprint
      : testCase.storedFingerprint === 'stale'
        ? (await enrolledDiscussionReader(discussionHomeId, 'account-b', deriveAccountContentRootV2(new Uint8Array(32).fill(20)))).row.contentPublicKeyFingerprint : null;
    let censusReads = 0;
    const commits: DiscussionRecipientKeyEnvelopeCommitInputV1[] = [];
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      const url = new URL(request.url);
      if (url.pathname === '/v1/discussions') return { status: 200, data: { discussions: [wireSummary(crypto, resource.dataEncryptionKey)], nextCursor: null } };
      if (url.pathname === `/v1/discussions/${discussionId}`) return { status: 200, data: { discussion: {
        ...wireSummary(crypto, resource.dataEncryptionKey),
        recipientKeyPreparationRequired: recipientEnvelope === null || recipientFingerprint !== fingerprint,
      } } };
      if (url.pathname.endsWith('/data-key/recipients')) {
        censusReads++;
        return { status: 200, data: { discussionId, ownerAccountId: 'account-1', encryptionMode: 'e2ee', access: 'owner',
          dataEncryptionKey: resource.dataEncryptionKey, callerDataEncryptionKey: resource.dataEncryptionKey, recipients: [{
            ...recipient.row, encryptedDataKey: recipientEnvelope, recipientContentPublicKeyFingerprint: recipientFingerprint,
          }] } };
      }
      if (url.pathname.endsWith('/data-key/envelopes')) {
        const commit = DiscussionRecipientKeyEnvelopeCommitInputV1Schema.parse(JSON.parse(request.data!));
        commits.push(commit);
        recipientEnvelope = commit.recipientKeyEnvelopes[0]!.encryptedDataKey;
        recipientFingerprint = commit.recipientKeyEnvelopes[0]!.recipientContentPublicKeyFingerprint;
        return { status: 200, data: { appliedRecipientAccountIds: ['account-b'], skippedRecipientAccountIds: [] } };
      }
      throw new Error(`Unexpected request: ${request.method} ${url.pathname}`);
    });

    expect(await action({ credentials, serverIdentityId: discussionHomeId })({ actionId: 'discussion.list', input: {}, context }))
      .toMatchObject({ discussions: [{ title: 'Title' }] });
    expect(censusReads).toBe(0);
    expect(await action({ credentials, serverIdentityId: discussionHomeId })({ actionId: 'discussion.get', input: { discussionId }, context }))
      .toMatchObject({ discussion: { title: 'Title' } });
    expect(censusReads).toBe(testCase.expectedCensusReads);
    expect(commits).toHaveLength(testCase.expectedCommits);
    if (testCase.expectedCommits === 1) {
      expect(await openResourceDataKeyEnvelope({ credentials: recipientCredentials, purpose: 'discussion',
        dataEncryptionKey: recipientEnvelope! })).toEqual(resource.dataKey);
    }
    expect(await action({ credentials, serverIdentityId: discussionHomeId })({ actionId: 'discussion.get', input: { discussionId }, context }))
      .toMatchObject({ discussion: { title: 'Title' } });
    // Somebody who still waits is looked at again; nobody else is.
    expect(censusReads).toBe(testCase.expectedCensusReads * (testCase.expectedCommits ? 1 : 2));
    expect(commits).toHaveLength(testCase.expectedCommits);
  });

  it('keeps an accepted encrypted create uncertain when post-commit key delivery cannot be confirmed', async () => {
    const { caller, homeId, currentnessResponse } = await discussionCreateFixture('e2ee');
    axiosRequest.mockImplementation(async request => {
      if (readDiscussionCurrentnessFixture(new URL(request.url))) return { status: 200, data: currentnessResponse };
      if (request.method === 'GET') return { status: 200, data: { discussions: [], nextCursor: null } };
      const body = DiscussionCreateRequestV1Schema.parse(JSON.parse(request.data!));
      const key = await openResourceDataKey({ credentials: caller, mode: 'e2ee', purpose: 'discussion', dataEncryptionKey: body.dataEncryptionKey! });
      if (key.mode !== 'e2ee') throw new Error('Expected encrypted resource');
      const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' as const } };
      return { status: 200, data: { discussion: wireSummary(crypto, key.dataEncryptionKey), firstMessage: wireMessage(crypto) } };
    });
    const result = await action({ credentials: caller, serverIdentityId: homeId })({ actionId: 'discussion.create',
      input: { ...createInput, participants: [{ kind: 'account', accountId: 'invited' }] }, context });
    expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
    expect(axiosRequest.mock.calls.some(([request]) => request.method === 'POST')).toBe(true);
  });

  it('uses the resource metadata before reading and produces the exact committed Home reference', async () => {
    const result = await action()({ actionId: 'discussion.read', input: { discussionId }, context });
    expect(result).toMatchObject({ messages: [{ content }] });
    const parsed = result as { messages: Array<{ messageRef: unknown }> };
    expect(CoordinationMessageRefV1Schema.parse(parsed.messages[0]!.messageRef)).toEqual({
      kind: 'discussion', discussion: { serverId: 'server-1', discussionId }, messageId: 'message-1',
    });
  });

  it('mutates plain resource grants through the canonical management transport without Account keys', async () => {
    let granted = false;
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      if (request.url.endsWith('/access/grants') && request.method === 'PUT') {
        const body = JSON.parse(request.data!);
        expect(body).toEqual({ principal: { kind: 'account', accountId: 'invited' }, accessLevel: 'edit' });
        granted = true;
        return { status: 200, data: { discussionId, ownerAccountId: 'account-1', access: 'owner', changed: true,
          grants: [{ ...body, createdByAccountId: 'account-1', createdAt: 1, display: { name: null } }] } };
      }
      return { status: 200, data: { discussion: wireSummary() } };
    });
    const result = await action()({ actionId: 'discussion.access.grants.set',
      input: { discussionId, principal: { kind: 'account', accountId: 'invited' }, accessLevel: 'edit' }, context });
    expect(granted).toBe(true);
    expect(result).toMatchObject({ changed: true, grants: [{ principal: { kind: 'account', accountId: 'invited' } }] });
    expect(result).not.toHaveProperty('cursor');
  });

  it('sends an ordinary outgoing-owner envelope when transferring an encrypted Discussion', async () => {
    const owner = await discussionCreateFixture('e2ee');
    const successor = await enrolledDiscussionReader(owner.homeId, 'successor',
      deriveAccountContentRootV2(new Uint8Array(32).fill(8)));
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials: owner.caller, mode: 'e2ee' });
    if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Discussion');
    const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' as const } };
    const censusRow = async (projection: ResourceCurrentAccountRecipientV1, accountId: string) => {
      const verified = await resolveVerifiedResourceRecipientV1({ ...projection, accountId, homeId: owner.homeId });
      if (!verified) throw new Error('Expected the signed recipient');
      const envelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: verified },
        purpose: 'discussion', dataKey: key.dataKey, randomBytes: tweetnacl.randomBytes });
      return { ...envelope, ...projection, contentPublicKeyFingerprint: verified.bindingFingerprint,
        contentKey: { status: 'unavailable', reason: 'encryption_setup_required' } };
    };
    const { signedXWingRecipient, recipientEd25519Pk } = owner.currentnessResponse;
    if (!signedXWingRecipient || !recipientEd25519Pk) throw new Error('Expected the signed owner');
    const recipients = await Promise.all([
      censusRow({ signedXWingRecipient, recipientEd25519Pk }, 'account-1'),
      censusRow(successor.projection, 'successor'),
    ]);
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      if (request.url.endsWith('/data-key/recipients')) return { status: 200, data: {
        discussionId, ownerAccountId: 'account-1', encryptionMode: 'e2ee', access: 'owner',
        dataEncryptionKey: key.dataEncryptionKey, callerDataEncryptionKey: key.dataEncryptionKey, recipients,
      } };
      if (request.method === 'GET') return { status: 200, data: { discussion: wireSummary(crypto, key.dataEncryptionKey) } };
      expect(new URL(request.url).pathname).toBe(`/v1/discussions/${discussionId}/owner`);
      const sent = DiscussionOwnerTransferRequestV1Schema.parse(JSON.parse(request.data ?? 'null'));
      expect(sent.accountId).toBe('successor');
      const outgoing = sent.e2ee?.outgoingOwnerEnvelope;
      expect(outgoing).toMatchObject({ recipientAccountId: 'account-1' });
      if (!outgoing) throw new Error('Expected a new outgoing-owner envelope');
      expect(outgoing.encryptedDataKey).not.toBe(key.dataEncryptionKey);
      expect(readEncryptedDataKeyEnvelopeV1Base64Tag(outgoing.encryptedDataKey)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
      expect(await openResourceDataKeyEnvelope({ credentials: owner.caller, dataEncryptionKey: outgoing.encryptedDataKey,
        purpose: 'discussion' })).toEqual(key.dataKey);
      return { status: 200, data: { discussionId, ownerAccountId: 'successor', access: 'admin', changed: true, grants: [] } };
    });
    expect(await action({ credentials: owner.caller, serverIdentityId: owner.homeId })({
      actionId: 'discussion.owner.transfer', input: { discussionId, accountId: 'successor' }, context,
    })).toMatchObject({ ownerAccountId: 'successor', changed: true });
  });

  it('does not require a removed caller to reopen content for an idempotent leave', async () => {
    axiosRequest.mockResolvedValue({ status: 200, data: { discussionId, access: null, changed: false } });
    expect(await action()({ actionId: 'discussion.leave', input: { discussionId }, context }))
      .toEqual({ discussionId, access: null, changed: false });
    expect(axiosRequest.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual([`/v1/discussions/${discussionId}/leave`]);
  });

  it.each(['discussion.invite', 'discussion.access.grants.set'] as const)(
    'preserves server-admitted %s when only local decryption material is unavailable', async actionId => {
      const key = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials, mode: 'e2ee' });
      if (key.mode !== 'e2ee') throw new Error('Expected encrypted resource');
      const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' as const } };
      const locked = wireSummary(crypto, key.dataEncryptionKey);
      const effects: string[] = [];
      axiosRequest.mockImplementation(async (request: { url: string; method: string }) => {
        const path = new URL(request.url).pathname;
        if (path === `/v1/discussions/${discussionId}` && request.method === 'GET') return { status: 200, data: { discussion: locked } };
        if (path.endsWith('/data-key/recipients')) return { status: 200, data: {
          discussionId, ownerAccountId: 'account-1', encryptionMode: 'e2ee', access: 'owner',
          dataEncryptionKey: key.dataEncryptionKey, callerDataEncryptionKey: key.dataEncryptionKey, recipients: [],
        } };
        effects.push(request.method + ' ' + path);
        return { status: 200, data: { discussionId, ownerAccountId: 'account-1', access: 'owner', changed: true,
          grants: [{ principal: { kind: 'account', accountId: 'invited' }, accessLevel: 'edit',
            createdByAccountId: 'account-1', createdAt: 1, display: { name: null } }] } };
      });
      const input = actionId === 'discussion.invite'
        ? { discussionId, participant: { kind: 'account', accountId: 'invited' } }
        : { discussionId, principal: { kind: 'account', accountId: 'invited' }, accessLevel: 'edit' };
      expect(await action()({ actionId, input, context })).toMatchObject({ changed: true, grants: [{ principal: { accountId: 'invited' } }] });
      expect(effects).toEqual([actionId === 'discussion.invite'
        ? `POST /v1/discussions/${discussionId}/participants/invite` : `PUT /v1/discussions/${discussionId}/access/grants`]);
      // Server readiness is distinct from this client's absent private key.
      expect(await action()({ actionId: 'discussion.get', input: { discussionId }, context }))
        .toMatchObject({ discussion: { keyReadiness: true, dataEncryptionKey: key.dataEncryptionKey, title: null } });
    },
  );

  it.each([
    { title: 'without an id', sealedId: undefined, reached: ['invited'], renamed: [discussionId, discussionId] },
    { title: 'of another Discussion', sealedId: 'discussion-other', reached: [], renamed: [] },
  ])('shares and renames an encrypted Discussion whose title is $title', async ({ sealedId, reached, renamed }) => {
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials, mode: 'e2ee' });
    if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Discussion');
    const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' as const } };
    const invited = await enrolledDiscussionReader(discussionHomeId, 'invited', deriveAccountContentRootV2(new Uint8Array(32).fill(8)));
    let titleContent = sealSessionStoredContent({ ...crypto, payload: { v: 1, title: 'Title', ...(sealedId ? { discussionId: sealedId } : {}) } });
    const titles: unknown[] = [];
    const sent: string[] = [];
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      const path = new URL(request.url).pathname;
      if (path.endsWith('/data-key/recipients')) return { status: 200, data: {
        discussionId, ownerAccountId: 'account-1', encryptionMode: 'e2ee', access: 'owner',
        dataEncryptionKey: key.dataEncryptionKey, callerDataEncryptionKey: key.dataEncryptionKey,
        recipients: [{ ...invited.row, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }],
      } };
      if (path.endsWith('/data-key/envelopes')) {
        const ids = DiscussionRecipientKeyEnvelopeCommitInputV1Schema.parse(JSON.parse(request.data!)).recipientKeyEnvelopes.map(row => row.recipientAccountId);
        sent.push(...ids);
        return { status: 200, data: { appliedRecipientAccountIds: ids, skippedRecipientAccountIds: [] } };
      }
      if (path.endsWith('/participants/invite')) return { status: 200, data: { discussionId, ownerAccountId: 'account-1', access: 'owner', changed: true, grants: [] } };
      if (request.method === 'PATCH') {
        titleContent = JSON.parse(request.data!).titleContent;
        titles.push((openSessionStoredContent({ ...crypto, content: titleContent }) as { discussionId?: string }).discussionId);
      }
      return { status: 200, data: { discussion: { ...wireSummary(crypto, key.dataEncryptionKey), titleContent } } };
    });
    const run = action({ credentials, serverIdentityId: discussionHomeId });
    await run({ actionId: 'discussion.invite', input: { discussionId, participant: { kind: 'account', accountId: 'invited' } }, context, shares: sharedWith('invited') });
    await run({ actionId: 'discussion.rename', input: { discussionId, title: 'New' }, context });
    expect(sent).toEqual(reached);
    expect(titles).toEqual(renamed);
  });

  it.each([
    { reviewId: discussionId, refused: true },
    { reviewId: `task-discussion-external-${'a'.repeat(64)}`, refused: true },
    { reviewId: 'task-discussion-task-cm0cqktrl000108l87z45fbpg', refused: true },
    { reviewId: 'home-review-1', refused: false },
  ])('admits a plain review according to its Discussion identity ($reviewId)', async ({ reviewId, refused }) => {
    const discussion = DiscussionSummaryV1Schema.parse({ ...wireSummary(), id: reviewId,
      publicReviewLinkV1: { artifactId: 'document-1', shareId: 'share-1', everyoneSeesComments: true } });
    const writes: unknown[] = [];
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      if (request.method === 'GET') return { status: 200, data: { discussion } };
      const body = DiscussionPostRequestV1Schema.parse(JSON.parse(request.data!));
      writes.push(body);
      return { status: 200, data: { message: { ...wireMessage(), discussionId: reviewId,
        localId: body.localId, seq: 2, content: body.content }, messageSeq: 2 } };
    });

    const result = await action({ credentials })({
      actionId: 'discussion.post', input: { discussionId: reviewId, localId: 'reply', content }, context,
    });

    if (refused) {
      expect(result).toMatchObject({ ok: false, errorCode: 'account_mode_downgrade_unverified' });
      expect(writes).toHaveLength(0);
    } else {
      expect(result).toMatchObject({ message: { content } });
      expect(writes).toHaveLength(1);
    }
  });

  it('refuses a plain row when retrying creation of a shared encrypted Discussion', async () => {
    const { caller, homeId, currentnessResponse } = await discussionCreateFixture('e2ee');
    const writes: unknown[] = [];
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      if (readDiscussionCurrentnessFixture(new URL(request.url))) return { status: 200, data: currentnessResponse };
      if (request.method === 'GET') return { status: 200, data: { discussions: [wireSummary()], nextCursor: null } };
      writes.push(request.data);
      return { status: 200, data: { discussion: wireSummary(), firstMessage: wireMessage() } };
    });
    const result = await action({ credentials: caller, serverIdentityId: homeId })({
      actionId: 'discussion.create', input: { ...createInput, participants: [{ kind: 'account', accountId: 'invited' }] }, context,
    });
    expect(writes).toEqual([]);
    expect(result).toMatchObject({ ok: false, errorCode: 'account_mode_downgrade_unverified' });
  });

  it('refuses a new encrypted Discussion that the Home gave another id', async () => {
    const { caller, homeId, currentnessResponse } = await discussionCreateFixture('e2ee');
    const paths: string[] = [];
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      if (readDiscussionCurrentnessFixture(new URL(request.url))) return { status: 200, data: currentnessResponse };
      if (request.method === 'GET') return { status: 200, data: { discussions: [], nextCursor: null } };
      paths.push(new URL(request.url).pathname);
      const body = DiscussionCreateRequestV1Schema.parse(JSON.parse(request.data!));
      const key = await openResourceDataKey({ credentials: caller, mode: 'e2ee', purpose: 'discussion', dataEncryptionKey: body.dataEncryptionKey! });
      if (key.mode !== 'e2ee') throw new Error('Expected encrypted resource');
      const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' as const } };
      return { status: 200, data: { discussion: { ...wireSummary(crypto, key.dataEncryptionKey), id: 'discussion-other', titleContent: body.titleContent },
        firstMessage: { ...wireMessage(crypto), discussionId: 'discussion-other' } } };
    });
    expect(await action({ credentials: caller, serverIdentityId: homeId })({ actionId: 'discussion.create',
      input: { ...createInput, participants: [{ kind: 'account', accountId: 'invited' }] }, context })).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
    expect(paths).toEqual(['/v1/discussions']);
  });

  it('reports a share as failed when the new person is owed a key this device cannot open', async () => {
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials, mode: 'e2ee' });
    if (key.mode !== 'e2ee') throw new Error('Expected an encrypted Discussion');
    const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' as const } };
    const invited = await enrolledDiscussionReader(discussionHomeId, 'invited', deriveAccountContentRootV2(new Uint8Array(32).fill(8)));
    axiosRequest.mockImplementation(async (request: { url: string; method: string }) => {
      if (request.url.endsWith('/data-key/recipients')) return { status: 200, data: {
        discussionId, ownerAccountId: 'account-1', encryptionMode: 'e2ee', access: 'owner',
        dataEncryptionKey: key.dataEncryptionKey, callerDataEncryptionKey: key.dataEncryptionKey,
        recipients: [{ ...invited.row, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }],
      } };
      if (request.method === 'GET') return { status: 200, data: { discussion: wireSummary(crypto, key.dataEncryptionKey) } };
      return { status: 200, data: { discussionId, ownerAccountId: 'account-1', access: 'owner', changed: true, grants: [] } };
    });
    // The default action holds no Account key.
    expect(await action()({ actionId: 'discussion.access.grants.set', input: {
      discussionId, principal: { kind: 'account', accountId: 'invited' }, accessLevel: 'edit',
    }, context, shares: sharedWith('invited') })).toMatchObject({ ok: false, errorCode: 'encryption_material_unavailable' });
  });

  it.each([
    { census: 'recipient', expected: 'recipient_key_unavailable' },
    { census: 'transport', expected: 'outcome_unknown' },
  ] as const)('reports $expected for a $census census failure after a grant is accepted', async ({ census, expected }) => {
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials, mode: 'e2ee' });
    if (key.mode !== 'e2ee') throw new Error('Expected encrypted resource');
    const crypto = { mode: 'e2ee' as const, ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' as const } };
    let changed = false;
    axiosRequest.mockImplementation(async (request: { url: string; method: string }) => {
      if (request.url.endsWith('/data-key/recipients')) {
        if (census === 'transport') throw new Error('Census connection lost');
        return { status: 409, data: { error: 'recipient_key_unavailable' } };
      }
      if (request.method === 'GET') return { status: 200, data: {
        discussion: { ...wireSummary(crypto, key.dataEncryptionKey), keyReadiness: false, dataEncryptionKey: null },
      } };
      changed = true;
      return { status: 200, data: { discussionId, ownerAccountId: 'account-1', access: 'owner', changed: true, grants: [] } };
    });
    expect(await action()({ actionId: 'discussion.access.grants.set', input: {
      discussionId, principal: { kind: 'account', accountId: 'invited' }, accessLevel: 'edit',
    }, context, shares: sharedWith('invited') })).toMatchObject({ ok: false, errorCode: expected });
    expect(changed).toBe(true);
  });

  it('refreshes the owner\'s key copy on the first post or share after a recovery-key replacement', async () => {
    const homeId = 'srv_discussion_refresh';
    const accountId = 'account-1';
    const serverUrl = 'https://discussion-refresh.test';
    const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`;
    const caller = { token, encryption: { type: 'rotatedContent', contentRoot: account.contentRoot,
      recoveryLocator: account.locator } } as const satisfies Credentials;
    const oldRecipient = await resolveVerifiedResourceRecipientV1({ ...account.originalCurrentness, homeId, accountId });
    if (!oldRecipient) throw new Error('Expected the signed owner from before the replacements');
    const sealOld = async (dataKey: Uint8Array) => (await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: oldRecipient },
      purpose: 'discussion', dataKey, randomBytes: tweetnacl.randomBytes })).encryptedDataKey;
    const dataKey = new Uint8Array(32).fill(61);
    const crypto = { mode: 'e2ee', ctx: { encryptionKey: dataKey, encryptionVariant: 'dataKey' } } as const;
    const invitedRoot = deriveAccountContentRootV2(new Uint8Array(32).fill(8));
    const invited = await enrolledDiscussionReader(homeId, 'invited', invitedRoot);
    const stored = { envelope: await sealOld(dataKey), invited: null as string | null, granted: false, writes: [] as string[] };

    const getBefore = axiosGet.getMockImplementation();
    const postBefore = axiosPost.getMockImplementation();
    onTestFinished(() => {
      if (getBefore) axiosGet.mockImplementation(getBefore); else axiosGet.mockReset();
      if (postBefore) axiosPost.mockImplementation(postBefore); else axiosPost.mockReset();
    });
    axiosGet.mockImplementation(async () => ({ status: 200, data: account.currentness }));
    axiosPost.mockImplementation(async (url) => {
      expect(url).toBe(serverUrl + ACCOUNT_RECOVERY_HISTORY_PATH_V1);
      return { status: 200, data: account.history };
    });
    const authenticatedHome = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
    onTestFinished(() => authenticatedHome.mockRestore());
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      const path = new URL(request.url).pathname;
      if (request.method !== 'GET') stored.writes.push(`${request.method} ${path}`);
      const body = request.data === undefined ? undefined : JSON.parse(request.data);
      if (path.endsWith('/data-key/recipients')) return { status: 200, data: { discussionId, ownerAccountId: accountId,
        encryptionMode: 'e2ee', access: 'owner', dataEncryptionKey: stored.envelope, callerDataEncryptionKey: stored.envelope,
        recipients: stored.granted ? [{ ...invited.row, encryptedDataKey: stored.invited, recipientContentPublicKeyFingerprint: null }] : [] } };
      if (path.endsWith('/data-key/envelopes')) {
        // The Home's rule: a copy is only replaced while the stored one is still the copy that was opened.
        if (body.expectedDataEncryptionKey !== stored.envelope) return { status: 409, data: { error: 'discussion_data_key_changed' } };
        for (const envelope of body.recipientKeyEnvelopes) {
          if (envelope.recipientAccountId === accountId) stored.envelope = envelope.encryptedDataKey;
          else stored.invited = envelope.encryptedDataKey;
        }
        return { status: 200, data: { appliedRecipientAccountIds: body.recipientKeyEnvelopes.map((row: { recipientAccountId: string }) => row.recipientAccountId),
          skippedRecipientAccountIds: [] } };
      }
      if (path.endsWith('/access/grants')) {
        stored.granted = true;
        return { status: 200, data: { discussionId, ownerAccountId: accountId, access: 'owner', changed: true, grants: [] } };
      }
      if (request.method === 'POST') return { status: 200, data: { message: { ...wireMessage(crypto), localId: body.localId, content: body.content }, messageSeq: 2 } };
      return { status: 200, data: { discussion: wireSummary(crypto, stored.envelope) } };
    });
    const run = action({ credentials: caller, serverIdentityId: homeId, serverHttpBaseUrl: serverUrl });
    const before = stored.envelope;

    // Reading changes nothing.
    expect(await run({ actionId: 'discussion.get', input: { discussionId }, context })).toMatchObject({ discussion: { title: 'Title' } });
    expect(stored.envelope === before).toBe(true);
    expect(stored.writes).toEqual([]);

    expect(await run({ actionId: 'discussion.post', input: { discussionId, localId: 'post-1', content }, context }))
      .toMatchObject({ message: { content } });
    expect(stored.envelope === before).toBe(false);
    const currentKey = await openResourceDataKeyEnvelope({ credentials: caller, dataEncryptionKey: stored.envelope, purpose: 'discussion' });
    expect(currentKey !== null && Buffer.from(currentKey).equals(dataKey)).toBe(true);

    const grant = { actionId: 'discussion.access.grants.set' as const, context, shares: sharedWith('invited'), input: { discussionId,
      principal: { kind: 'account' as const, accountId: 'invited' }, accessLevel: 'edit' as const } };
    // Sharing alone refreshes too.
    stored.envelope = await sealOld(dataKey);
    expect(await run(grant)).toMatchObject({ changed: true });
    const invitedKey = await openResourceDataKeyEnvelope({ credentials: { encryption: { type: 'rotatedContent', contentRoot: invitedRoot, recoveryLocator: account.locator } },
      dataEncryptionKey: stored.invited!, purpose: 'discussion' });
    expect(invitedKey !== null && Buffer.from(invitedKey).equals(dataKey)).toBe(true);

  });

  it('rejects another Home before reading or writing', async () => {
    expect(await action()({ actionId: 'discussion.create', input: createInput, context: { ...context, serverId: 'other-home' } }))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(axiosRequest).not.toHaveBeenCalled();
  });

  it('projects typed Account and Session mentions into the same stored post', async () => {
    const addressed = { v: 1 as const, parts: [
      { t: 'mention' as const, participant: { kind: 'account' as const, accountId: 'account-b' } },
      { t: 'mention' as const, participant: { kind: 'session' as const, sessionId: 'participant-session' } },
    ] };
    const result = await action()({ actionId: 'discussion.post', input: { discussionId, content: addressed }, context });
    expect(result).toMatchObject({ message: { content: addressed, mentionedAccountIds: ['account-b'] } });
    const write = axiosRequest.mock.calls.find(([request]) => request.method === 'POST')![0];
    expect(DiscussionPostRequestV1Schema.parse(JSON.parse(write.data))).toMatchObject({
      mentionedAccountIds: ['account-b'], mentionedSessionIds: ['participant-session'],
    });
  });

  it.each([false, true])('uses the admitted execution proof and preserves a Home refusal (%s)', async refused => {
    const keyPair = installationKeyPairFixture();
    const target = { kind: 'session' as const, sessionId: 'executor-session' };
    const authorization = {
      v: 1, token: 'execution-proof', binding: {
        serverIdentityId: 'server-1', accountId: 'account-1', principalId: 'principal-1', credentialId: 'credential-1',
        grant: API_TOKEN_FULL_GRANT_V1, machineId: 'machine-1', actionId: 'discussion.list', requestId: 'request-1',
        custodianAccountId: 'account-1', installationId: 'installation-1', requestEnvelopeDigest: 'd'.repeat(43), target,
      },
    } satisfies ExternalActionExecutionAuthorizationV1;
    if (refused) {
      axiosRequest.mockResolvedValueOnce({ status: 403,
        data: { error: 'action_forbidden', authorizationRefusal: 'verification_purpose' } });
    }
    const result = await action({
      credentials: { token: 'daemon-token', encryption: null }, serverIdentityId: 'server-1',
      externalActionMachineRequestPrivateKey: keyPair.secretKey, externalActionMachineInstallationId: 'installation-1',
    })({ actionId: 'discussion.list', input: {}, context: {
      serverId: 'server-1', surface: 'cli', authority: 'account_automation',
      externalActionCredential: { accountId: 'account-1', principalId: 'principal-1', credentialId: 'credential-1', grant: authorization.binding.grant },
      externalActionExecutionAuthorization: authorization, externalActionTarget: target,
    } });
    expect(result).toMatchObject(refused ? { ok: false, errorCode: 'action_forbidden',
      details: { requiredFact: 'verification_purpose' }, failureCause: { httpStatus: 403 },
    } : { discussions: [] });
    const request = axiosRequest.mock.calls[0]![0];
    expect(request.headers.Authorization).toBeUndefined();
    expect(request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe('execution-proof');
    expect(request.headers[EXTERNAL_ACTION_EFFECT_ACTION_HEADER]).toBe('discussion.list');
    expect(verifyExternalActionMachineRequestV1({
      authorizationToken: authorization.token, effectActionId: 'discussion.list', target, installationId: 'installation-1',
      requestId: authorization.binding.requestId, method: 'GET', path: '/v1/discussions', publicKey: keyPair.publicKey,
      signature: String(request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]),
    })).toBe(true);
  });

  it('sends a Doc comment signed for somebody else without opening the Doc as this computer\'s owner', async () => {
    const keyPair = installationKeyPairFixture();
    const target = { kind: 'session' as const, sessionId: 'executor-session' };
    const authorization = { v: 1, token: 'execution-proof', binding: {
      serverIdentityId: 'server-1', accountId: 'requester', principalId: 'principal-1', credentialId: 'credential-1',
      grant: API_TOKEN_FULL_GRANT_V1, machineId: 'machine-1', actionId: 'discussion.create', requestId: 'request-1',
      custodianAccountId: 'custodian', installationId: 'installation-1', requestEnvelopeDigest: 'd'.repeat(43), target,
    } } satisfies ExternalActionExecutionAuthorizationV1;
    const doc = { ref: { kind: 'doc' as const, serverId: 'server-1', artifactId: 'doc-1' }, revision: { headerVersion: 1, bodyVersion: 1 } };
    const created: unknown[] = [];
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: unknown }) => {
      if (readDiscussionCurrentnessFixture(new URL(request.url))) return { status: 200, data: currentness('plain') };
      if (request.method === 'POST') created.push(DiscussionCreateRequestV1Schema.parse(request.data));
      return { status: 403, data: { error: 'discussion_post_denied' } };
    });
    const custodian = `header.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`;
    expect(await action({ credentials: { token: custodian, encryption: null }, serverIdentityId: 'server-1',
      externalActionMachineRequestPrivateKey: keyPair.secretKey, externalActionMachineInstallationId: 'installation-1',
    })({ actionId: 'discussion.create', input: { ...createInput, firstMessage: { ...createInput.firstMessage, replyTarget: { kind: 'doc_passage', doc } } },
      context: { serverId: 'server-1', surface: 'cli', authority: 'account_automation',
        externalActionCredential: { accountId: 'requester', principalId: 'principal-1', credentialId: 'credential-1', grant: authorization.binding.grant },
        externalActionExecutionAuthorization: authorization, externalActionTarget: target } }))
      .toMatchObject({ ok: false, errorCode: 'discussion_post_denied' });
    expect(created).toMatchObject([{ firstMessage: { content: { t: 'plain' } } }]);
    expect(axiosPost).not.toHaveBeenCalled();
  });

  it.each(['discussion.post', 'discussion.reply'] as const)(
    'uses the admitted account for a Workflow %s without a Session, including a Home refusal', async actionId => {
      const workflowContext = { ...context, ...buildWorkflowActionContext({
        runId: 'workflow-run', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
        origin: { kind: 'direct', actionPolicy: { surface: 'ui', authority: 'present_user' },
          authenticatedStarterV1: { requestRef: 'run-now', requester: { serverId: context.serverId, accountId: 'account-1' } } },
      }) };
      const input = {
        discussionId, localId: 'workflow-message', content,
        ...(actionId === 'discussion.reply' ? { replyTarget: { kind: 'message', messageId: 'message-1' } } : {}),
      };
      const publish = action();
      await expect(publish({ actionId, input, context: workflowContext })).resolves.toMatchObject({ message: { content } });

      const ordinaryRequest = axiosRequest.getMockImplementation()!;
      axiosRequest.mockImplementation(async request => request.method === 'POST'
        ? { status: 403, data: { error: 'discussion_post_denied' } } : ordinaryRequest(request));
      await expect(publish({ actionId, input, context: workflowContext }))
        .resolves.toMatchObject({ ok: false, errorCode: 'discussion_post_denied' });
    },
  );

  it('never publishes an Agent result through a human HTTP fallback', async () => {
    const result = await action()({ actionId: 'discussion.post',
      input: { discussionId, localId: 'post-1', content },
      context: { serverId: 'server-1', surface: 'agent', authority: 'account_automation', defaultSessionId: 'participant-session' } });
    expect(result).toMatchObject({ ok: false, errorCode: 'discussion_action_session_publisher_missing' });
    expect(axiosRequest).not.toHaveBeenCalled();
  });

  it('uses trusted Session caller custody rather than the presentation surface for Agent publication', async () => {
    const result = await action()({ actionId: 'discussion.post', input: { discussionId, content },
      context: { ...context, surface: 'mcp', authority: 'present_user', defaultSessionId: 'participant-session',
        actionCaller: { kind: 'session', sessionId: 'participant-session', starterDepth: 0, turnDepth: 0 } } });
    expect(result).toMatchObject({ ok: false, errorCode: 'discussion_action_session_publisher_missing' });
    expect(axiosRequest).not.toHaveBeenCalled();
  });

  const discussionAgentCaller = { kind: 'session' as const, sessionId: 'participant-session', starterDepth: 0, turnDepth: 0 };
  const nestedDiscussionAgentCaller = { kind: 'plugin' as const, pluginId: 'happier.design', originSurface: 'agent' as const,
    initiatingCaller: discussionAgentCaller };

  it.each([discussionAgentCaller, nestedDiscussionAgentCaller])('refuses an Agent create from $kind without the trusted publisher', async actionCaller => {
    const result = await action()({ actionId: 'discussion.create', input: createInput,
      context: { ...context, surface: 'mcp', authority: 'present_user', defaultSessionId: 'participant-session',
        actionCaller } });
    expect(result).toMatchObject({ ok: false, errorCode: 'discussion_action_session_publisher_missing' });
    expect(axiosRequest).not.toHaveBeenCalled();
  });

  it.each([
    { mode: 'plain', surface: 'mcp', actionCaller: discussionAgentCaller },
    { mode: 'e2ee', surface: 'mcp', actionCaller: discussionAgentCaller },
    { mode: 'e2ee', surface: 'plugin', actionCaller: nestedDiscussionAgentCaller },
  ] as const)('atomically seals an admitted $surface Agent publication through its sole trusted $mode publisher', async ({ mode, surface, actionCaller }) => {
    const { caller, homeId, currentnessResponse } = await discussionCreateFixture(mode);
    axiosRequest.mockImplementation(async (request: { url: string; method: string }) => {
      if (request.url.endsWith('/encryption/currentness')) return { status: 200, data: currentnessResponse };
      if (request.method === 'GET') return { status: 200, data: { discussions: [], nextCursor: null } };
      throw new Error('An Agent create must never fall back to human HTTP');
    });
    const postAgentMessage = vi.fn<NonNullable<Parameters<typeof createDiscussionActionDeps>[0]['postAgentMessage']>>(async raw => {
      const request = DiscussionAgentCreateRequestV1Schema.parse(raw);
      expect(request).toMatchObject({ operation: 'create', sessionId: 'participant-session', toolCallId: 'create-tool',
        request: { creationLocalId: createInput.creationLocalId, firstMessage: { localId: createInput.firstMessage.localId } } });
      const key = await openResourceDataKey({ credentials: caller, mode, purpose: 'discussion',
        dataEncryptionKey: request.request.dataEncryptionKey ?? null });
      const crypto: SessionStoredContentCryptoContext = key.mode === 'plain' ? plain
        : { mode: 'e2ee', ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' } };
      expect(openSessionStoredContent({ ...crypto, content: request.request.firstMessage.content })).toEqual(content);
      return { v: 1, ok: true, value: { discussion: { ...wireSummary(crypto, key.dataEncryptionKey), titleContent: request.request.titleContent },
        firstMessage: { ...wireMessage(crypto), content: request.request.firstMessage.content,
          producerV1: { v: 1, kind: 'agent', sessionId: request.sessionId, toolCallId: request.toolCallId } } } };
    });
    const result = await action({ credentials: caller, serverIdentityId: homeId, postAgentMessage })({
      actionId: 'discussion.create', input: createInput, context: { ...context, surface, authority: 'present_user',
        ...(actionCaller.kind === 'session' ? { defaultSessionId: 'participant-session' } : {}),
        actionRequestId: 'create-tool', actionCaller },
    });
    expect(result).toMatchObject({ discussion: { title: 'Title' }, firstMessage: { content,
      producerV1: { sessionId: 'participant-session' }, messageRef: { kind: 'discussion', messageId: 'message-1' } } });
    expect(postAgentMessage).toHaveBeenCalledOnce();
    expect(axiosRequest.mock.calls.some(([request]) => request.method === 'POST')).toBe(false);
  });

  it('uses admitted participant provenance when its Session is different from the optional anchor', async () => {
    const postAgentMessage = vi.fn<NonNullable<Parameters<typeof createDiscussionActionDeps>[0]['postAgentMessage']>>(async (request) => ({ v: 1 as const, ok: true as const, value: {
      message: { ...wireMessage(), content: DiscussionAgentPostRequestV1Schema.parse(request).request.content,
        producerV1: { v: 1 as const, kind: 'agent' as const, sessionId: 'participant-session', runId: 'run-1', toolCallId: 'tool-1' } }, messageSeq: 1,
    } }));
    const result = await action({ postAgentMessage })({ actionId: 'discussion.post',
      input: { discussionId, localId: 'post-1', content },
      context: { serverId: 'server-1', surface: 'agent', authority: 'account_automation', defaultSessionId: 'participant-session',
        runtimeRunId: 'run-1', approvalOrigin: { kind: 'transcript_tool_call', sessionId: 'participant-session', toolCallId: 'tool-1' } } });
    expect(result).toMatchObject({ message: { content, producerV1: { sessionId: 'participant-session', runId: 'run-1', toolCallId: 'tool-1' } } });
    expect(postAgentMessage.mock.calls[0]?.[0]).toMatchObject({ sessionId: 'participant-session', discussionId });
    expect(axiosRequest.mock.calls.some(([request]) => request.method === 'POST')).toBe(false);
  });

  it('tells an Agent that its Session posts only where it takes part, and keeps other refusals', async () => {
    const postRefusedWith = (error: 'discussion_publication_context_unavailable' | 'discussion_access_forbidden') => action({
      postAgentMessage: async () => ({ v: 1, ok: false, error }) })({ actionId: 'discussion.post',
      input: { discussionId, localId: 'post-1', content },
      context: { serverId: 'server-1', surface: 'agent', authority: 'account_automation', defaultSessionId: 'agent-session',
        actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } } });
    expect(await postRefusedWith('discussion_publication_context_unavailable')).toMatchObject({ ok: false,
      errorCode: 'discussion_publication_context_unavailable', error: expect.stringContaining('only post in its own Discussion') });
    expect(await postRefusedWith('discussion_access_forbidden')).toMatchObject({ ok: false,
      errorCode: 'discussion_access_forbidden', error: 'discussion_access_forbidden' });
  });

  it.each((['plain', 'e2ee'] as const).flatMap(mode => [
    { mode, foreignOrigin: false }, { mode, foreignOrigin: true },
  ]))('settles a second-opinion private draft through the real $mode approval decision (foreign origin: $foreignOrigin)', async ({ mode, foreignOrigin }) => {
    let stored: ApprovalRequestV2 | null = null;
    const homeId = 'srv_home';
    const acceptedTurnId = 'question-turn';
    const sourceInputId = 'question-input';
    const discussionAddressing = { discussionId, messageId: 'question-message', throughSeq: 1,
      participantSessionId: 'participant-session' };
    const accountCredentials = mode === 'plain' ? keyless : credentials;
    const key = await createResourceDataKey({ suite: 'legacy', purpose: 'discussion', credentials: accountCredentials, mode });
    const crypto: SessionStoredContentCryptoContext = key.mode === 'plain' ? plain
      : { mode: 'e2ee', ctx: { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' } };
    const transport = axiosRequest.getMockImplementation()!;
    axiosRequest.mockImplementation(async request => {
      if (request.url.endsWith('/encryption/currentness')) return { status: 200, data: currentness(mode) };
      if (request.url.endsWith(`/discussions/${discussionId}`)) return { status: 200,
        data: { discussion: wireSummary(crypto, key.dataEncryptionKey) } };
      if (request.url.endsWith('/participants')) return { status: 200, data: DiscussionParticipantsListResponseV1Schema.parse({
        discussionId, ownerAccountId: 'account-1', access: 'owner', grants: [],
        participants: [{ participant: { kind: 'session', sessionId: 'participant-session' },
          answerPolicy: 'drafts_for_approval', createdAt: 1 }],
      }) };
      return transport(request);
    });
    axiosGet.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === `/v2/sessions/${discussionAddressing.participantSessionId}/messages/by-local-id/${sourceInputId}/reply`) {
        return { status: 200, data: SessionMessageReplyReadResultV1Schema.parse({ v: 1, status: 'available',
          progress: { v: 1, mode: 'return', disposition: 'observing', acceptedTurnId, discussion: discussionAddressing } }) };
      }
      if (path === '/v1/account/profile') return { status: 200, data: AccountProfileSchema.parse({ id: 'account-1' }) };
      throw new Error(`Unexpected second-opinion read: ${path}`);
    });
    // Replace HTTP, persistence, host identity and Session publication boundaries;
    // Action admission, origin currentness, transitions and replay stay real.
    const postAgentMessage = vi.fn<NonNullable<Parameters<typeof createDiscussionActionDeps>[0]['postAgentMessage']>>(async raw => {
      const request = DiscussionAgentPostRequestV1Schema.parse(raw);
      return { v: 1, ok: true, value: { message: { ...wireMessage(crypto), content: request.request.content,
        replyTarget: request.request.replyTarget, producerV1: { v: 1, kind: 'agent', sessionId: request.sessionId } }, messageSeq: 1 } };
    });
    const executor = createActionExecutor({ discussionAction: action({ credentials: accountCredentials, serverIdentityId: homeId, postAgentMessage }),
      sessionSendMessage: async ({ localId }) => ({ status: 'accepted', localId }),
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'private-draft' }; },
      approvalsGet: async () => stored,
      approvalsUpdate: async ({ request }) => {
        if (!stored) throw new Error('Missing draft');
        const transition = decideApprovalRequestTransition(stored, request);
        if (!transition.ok) return transition;
        stored = ApprovalRequestV2Schema.parse(request);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: createDaemonApprovalExecutionOriginCurrentness({
        accountId: 'account-1', machineId: 'machine-1', serverId: 'server-1',
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId: 'machine-1' }),
        resolveTarget: createDaemonExternalActionTargetResolver({ credentials: accountCredentials }),
        isAccountCurrent: async () => (await fetchAccountProfile({ token: accountCredentials.token })).id === 'account-1',
        listAccountApiTokens: async () => ({ tokens: [] }),
        resolveCurrentSessionAgentSpawnPolicyV1: async () => accountSettingsParse({}).sessionAgentSpawnPolicyV1,
      }),
    });
    const draft = { discussionId, localId: deriveSessionMessageReplyReturnLocalIdV1({
      sessionId: discussionAddressing.participantSessionId, localId: sourceInputId, acceptedTurnId }),
      content: { v: 1, parts: [{ t: 'text', text: 'OPINION_READY' }] },
      replyTarget: { kind: 'message', messageId: 'question-message' } };
    const prepared = await executor.execute('discussion.reply', draft, { serverId: 'server-1', serverIdentityId: homeId,
      runtimeAccountId: 'account-1', surface: 'agent', authority: 'account_automation', actionRequestId: draft.localId,
      defaultSessionId: 'participant-session', defaultSessionMachineId: 'machine-1',
      externalActionTarget: { kind: 'machine', machineId: 'machine-1' },
      sessionInputSource: { sourceSessionId: discussionAddressing.participantSessionId, sourceInputId,
        sourceTurnId: acceptedTurnId, via: 'action', discussionAddressing },
      actionCaller: { kind: 'session', sessionId: 'participant-session', starterDepth: 0, turnDepth: 0 } });
    expect(prepared, prepared.ok ? undefined : JSON.stringify(prepared)).toMatchObject({
      ok: true, result: { kind: 'approval_request_created' },
    });
    expect(stored).toMatchObject({ status: 'open', discussionDraftReview: true });
    expect(postAgentMessage).not.toHaveBeenCalled();
    if (foreignOrigin) {
      const original = ApprovalRequestV2Schema.parse(stored);
      stored = ApprovalRequestV2Schema.parse({ ...original, executionOriginV1: { ...original.executionOriginV1, accountId: 'foreign-account' } });
    }
    const decision = await executor.execute('approval.request.decide', { artifactId: 'private-draft', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', serverId: 'server-1', serverIdentityId: homeId, runtimeAccountId: 'account-1' });
    if (foreignOrigin) {
      expect(decision).toMatchObject({ ok: false, errorCode: 'approval_stale' });
      expect(postAgentMessage).not.toHaveBeenCalled();
      return;
    }
    expect(decision, JSON.stringify(decision))
      .toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(stored).toMatchObject({ status: 'executed', execution: { ok: true } });
    expect(postAgentMessage.mock.calls[0]?.[0]).toMatchObject({ sessionId: 'participant-session', discussionId: draft.discussionId,
      request: { localId: draft.localId, replyTarget: draft.replyTarget } });
    expect(axiosRequest.mock.calls.some(([request]) => request.method === 'POST')).toBe(false);
  });

  it.each([undefined, 'approval'])('publishes a reviewed Discussion with optional Artifact %s', async artifactId => {
    let transportIssues: readonly Readonly<{ code: string; path: readonly PropertyKey[] }>[] = [];
    const postAgentMessage: NonNullable<Parameters<typeof createDiscussionActionDeps>[0]['postAgentMessage']> = async (request, options) => {
      if (artifactId) {
        const wire = DiscussionAgentPublisherRequestV1Schema.safeParse({ request, approvedActionReplay: options?.approvedActionReplay });
        if (!wire.success) { transportIssues = wire.error.issues.map(({ code, path }) => ({ code, path })); throw new Error('Invalid private publication'); }
      } else {
        // Native confirmation keeps the actual Session publisher and its live
        // turn custody; it has no persisted approval to reopen over RPC.
        expect(options?.approvedActionReplay).toBeUndefined();
      }
      return { v: 1, ok: true, value: { message: { ...wireMessage(), content: DiscussionAgentPostRequestV1Schema.parse(request).request.content,
        producerV1: { v: 1, kind: 'agent', sessionId: 'participant-session', runId: 'run-1', toolCallId: 'tool-1' } }, messageSeq: 1 } };
    };
    const result = await action({ postAgentMessage })({ actionId: 'discussion.post',
      input: { discussionId, localId: 'post-1', content },
      context: { serverId: 'server-1', surface: 'agent', authority: 'account_automation', defaultSessionId: 'participant-session',
        approvalOrigin: null,
        approvedActionReplay: { ...(artifactId ? { artifactId } : {}), origin: { authority: 'account_automation', surface: 'agent',
          caller: { kind: 'session', sessionId: 'participant-session', starterDepth: 0, turnDepth: 0 } } } } });
    expect(transportIssues).toEqual([]);
    expect(result).toMatchObject({ message: { content } });
  });

  it('keys approved retries by the operation rather than an optional Artifact', async () => {
    const localIds: string[] = [];
    axiosRequest.mockImplementation(async request => {
      const path = new URL(request.url).pathname;
      if (path === `/v1/discussions/${discussionId}`) return { status: 200, data: { discussion: wireSummary() } };
      if (path === `/v1/discussions/${discussionId}/messages` && request.method === 'POST') {
        const body = DiscussionPostRequestV1Schema.parse(JSON.parse(request.data));
        localIds.push(body.localId!);
        return { status: 200, data: { message: { ...wireMessage(), localId: body.localId!, content: body.content }, messageSeq: 1 } };
      }
      throw new Error('Unexpected retry request');
    });
    const execute = action();
    for (const [actionRequestId, artifactId] of [['operation-1', undefined], ['operation-1', 'artifact-1'],
      ['operation-2', undefined], ['operation-2', 'artifact-2']] as const) {
      expect(await execute({ actionId: 'discussion.post', input: { discussionId, content },
        context: { ...context, actionRequestId, approvedActionReplay: artifactId ? { artifactId } : {} } }))
        .toMatchObject({ message: { content } });
    }
    expect(localIds[0]).toBe(localIds[1]);
    expect(localIds[2]).toBe(localIds[3]);
    expect(localIds[0]).not.toBe(localIds[2]);
  });

  it('publishes an explicit MCP reply through the admitted participant transport with its exact parent', async () => {
    const replyTarget = { kind: 'message' as const, messageId: 'original-question' };
    const postAgentMessage = vi.fn<NonNullable<Parameters<typeof createDiscussionActionDeps>[0]['postAgentMessage']>>(
      async request => ({ v: 1, ok: true, value: {
        message: { ...wireMessage(), content: DiscussionAgentPostRequestV1Schema.parse(request).request.content, replyTarget,
          producerV1: { v: 1, kind: 'agent', sessionId: 'participant-session' } },
        messageSeq: 1,
      } }),
    );
    const result = await action({ postAgentMessage })({ actionId: 'discussion.reply',
      input: { discussionId, localId: 'explicit-reply', content, replyTarget },
      context: { serverId: 'server-1', surface: 'mcp', authority: 'account_automation',
        actionCaller: { kind: 'session', sessionId: 'participant-session', starterDepth: 0, turnDepth: 0 },
        defaultSessionId: 'participant-session' } });
    expect(result).toMatchObject({ message: { content, replyTarget,
      producerV1: { sessionId: 'participant-session' } } });
    expect(postAgentMessage.mock.calls[0]?.[0]).toMatchObject({
      sessionId: 'participant-session', discussionId,
      request: expect.objectContaining({ localId: 'explicit-reply', replyTarget }),
    });
    expect(axiosRequest.mock.calls.some(([request]) => request.method === 'POST')).toBe(false);
  });

  it.each([
    ['summary', 'request_failed'],
    ['summary', 'timeout'],
    ['messages', 'http'],
    ['messages', 'domain'],
  ] as const)('diagnoses unavailable %s reads (%s) without disclosing request or transport data', async (stage, cause) => {
    const diagnostics = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
    onTestFinished(() => diagnostics.mockRestore());
    const actionRequestId = '7fcb870f-523c-4dd8-9618-71f99ff2725b';
    if (stage === 'messages') axiosRequest.mockResolvedValueOnce({ status: 200, data: { discussion: wireSummary() } });
    if (cause === 'http' || cause === 'domain') axiosRequest.mockResolvedValueOnce({ status: 503,
      data: cause === 'domain' ? { error: 'discussions_unavailable' } : { error: 'Private response body' } });
    else axiosRequest.mockRejectedValueOnce(Object.assign(new Error('Private transport error'), {
      code: cause === 'timeout' ? 'ECONNABORTED' : 'PRIVATE_CODE',
      config: { url: 'https://private.example.test', headers: { Authorization: 'private-token' } },
    }));
    expect(await action()({ actionId: 'discussion.read', input: { discussionId },
      context: { ...context, actionRequestId } })).toEqual({ ok: false,
      errorCode: 'discussions_unavailable', error: 'discussions_unavailable' });
    expect(diagnostics).toHaveBeenCalledExactlyOnceWith('[Discussion] Action unavailable', {
      actionId: 'discussion.read', actionRequestId, stage, code: 'discussions_unavailable',
      ...(cause === 'http' || cause === 'domain' ? { httpStatus: 503 } : { transport: cause }),
    });
    diagnostics.mockClear();
    axiosRequest.mockRejectedValueOnce(new Error('Private transport error'));
    await action()({ actionId: 'discussion.read', input: { discussionId },
      context: { ...context, actionRequestId: 'Private non-UUID correlation' } });
    expect(diagnostics).toHaveBeenCalledExactlyOnceWith('[Discussion] Action unavailable', {
      actionId: 'discussion.read', stage: 'summary', code: 'discussions_unavailable', transport: 'request_failed',
    });
  });

  it('distinguishes preparation read failure and cancellation from an unknown in-flight write', async () => {
    const controller = new AbortController(); controller.abort();
    expect(await action()({ actionId: 'discussion.list', input: {}, context, signal: controller.signal }))
      .toMatchObject({ ok: false, errorCode: 'cancelled' });
    expect(axiosRequest).not.toHaveBeenCalled();
    const original = axiosRequest.getMockImplementation()!;
    axiosRequest.mockRejectedValueOnce(new Error('Disconnected'));
    expect(await action()({ actionId: 'discussion.post', input: { discussionId, localId: 'retry', content }, context }))
      .toMatchObject({ ok: false, errorCode: 'discussions_unavailable' });
    expect(axiosRequest.mock.calls.some(([request]) => request.method === 'POST')).toBe(false);
    axiosRequest.mockResolvedValueOnce({ status: 500, data: { error: 'Internal server error' } });
    expect(await action()({ actionId: 'discussion.post', input: { discussionId, localId: 'retry', content }, context }))
      .toMatchObject({ ok: false, errorCode: 'discussions_unavailable' });
    const duringRead = new AbortController();
    axiosRequest.mockImplementationOnce(async () => { duringRead.abort(); throw new Error('Read cancelled'); });
    expect(await action()({ actionId: 'discussion.post', input: { discussionId, localId: 'retry', content },
      context, signal: duringRead.signal })).toMatchObject({ ok: false, errorCode: 'cancelled' });
    axiosRequest.mockImplementation(async (request: { url: string; method: string; data?: string }) => {
      if (request.method === 'POST') throw new Error('Response lost after dispatch');
      return original(request);
    });
    expect(await action()({ actionId: 'discussion.post', input: { discussionId, localId: 'retry', content }, context }))
      .toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
  });
});
