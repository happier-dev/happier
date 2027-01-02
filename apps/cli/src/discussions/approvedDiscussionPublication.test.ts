import { createServer } from 'node:http';
import { expect, it, onTestFinished } from 'vitest';
import { decodeEncryptedDataKeyEnvelopeV1Base64, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import type { StoredCredentials } from '@/persistence';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { createAccountSealCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { artifactReadResponse, storedDocumentHeaderRow } from '@/testkit/http/artifactHome';
import { createDiscussionActionDeps } from './discussionActionDeps';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { buildDiscussionMutationRequestBodyV1, DiscussionAgentCreateRequestV1Schema, DiscussionAgentPostRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { DiscussionCreateInputV1Schema, DiscussionPostActionInputV1Schema, DiscussionReplyInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { prepareAnchoredDiscussionCreateV1, prepareSecondOpinionQuestionV1 } from '@happier-dev/protocol/actions/executor/discussionSecondOpinion';
import { DiscussionSecondOpinionPreviewV1Schema } from '@happier-dev/protocol/discussions/secondOpinion';
import { prepareCanvasDiscussionMutationV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { readApprovedDiscussionPublication } from './approvedDiscussionPublication';
import { createDiscussionAgentPublisher } from './discussionAgentPublisher';
import { deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { projectDiscussionTaskFirstPostV1 } from '@happier-dev/protocol/actions/discussionActionFamily';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';

it.each(['ordinary', 'pending', 'workflow'] as const)('publishes an approved Discussion reply with its retained %s intent', async kind => {
  const accountId = 'account';
  const serverId = 'local-profile';
  const serverIdentityId = 'srv_discussion_home';
  const sessionId = 'session';
  const artifactId = 'approval';
  const runId = 'workflow-run';
  const sourceSession = { sourceSessionId: sessionId, sourceInputId: 'original-input', sourceTurnId: 'original-turn', via: 'action',
    discussionAddressing: { discussionId: 'discussion', messageId: 'question', throughSeq: 1, participantSessionId: sessionId } };
  const localId = kind === 'ordinary' ? 'answer'
    : deriveSessionMessageReplyReturnLocalIdV1({ sessionId, localId: sourceSession.sourceInputId, acceptedTurnId: sourceSession.sourceTurnId });
  const actionArgs = DiscussionReplyInputV1Schema.parse({ discussionId: 'discussion', localId,
    content: { v: 1, parts: [{ t: 'text', text: 'Workflow answer' }] }, replyTarget: { kind: 'message', messageId: 'question' } });
  const replyReturn = kind === 'ordinary' ? undefined : { serverId: serverIdentityId, requestLocalId: sourceSession.sourceInputId,
    acceptedTurnId: sourceSession.sourceTurnId, ...(kind === 'workflow' ? { workflow: { runId, invocationRecordId: 'leaf', invocationAttempt: '0' } } : {}) };
  const approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
    createdBy: { surface: 'agent' }, actionId: 'discussion.reply', actionArgs, summary: 'Post the Workflow answer',
    decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 }, discussionDraftReview: true,
    executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId, serverIdentityId,
      accountId, sessionId, machineId: 'machine', actionId: 'discussion.reply', requestId: 'request', ...(replyReturn ? { discussionReplyReturn: replyReturn } : {}),
      sessionInputSource: sourceSession,
      caller: kind !== 'workflow' ? { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } : { kind: 'workflowRun', runId, authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
        authenticatedStarterV1: { requestRef: runId, requester: { accountId, serverId: serverIdentityId } } } } });
  const request = DiscussionAgentPostRequestV1Schema.parse({ v: 1, sessionId, discussionId: actionArgs.discussionId, replyReturn,
    request: { localId: actionArgs.localId, content: { t: 'plain', v: actionArgs.content }, mentionedAccountIds: [],
      replyTarget: actionArgs.replyTarget } });
  const contacts: string[] = [];
  const home = createServer((req, res) => {
    const path = req.url?.split('?')[0] ?? '';
    contacts.push(path);
    res.setHeader('content-type', 'application/json');
    res.setHeader('connection', 'close');
    const reply = (value: unknown, status = 200) => { res.statusCode = status; res.end(JSON.stringify(value)); };
    if (path === '/v1/account/encryption') return reply({ mode: 'plain', updatedAt: 1 });
    if (path === '/v1/features') return reply({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } });
    if (path === `/v1/artifacts/${artifactId}`) return reply({ id: artifactId, ownerAccountId: accountId, access: 'owner',
      encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2,
      header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(approval)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(approval) }) });
    if (path === '/v1/discussions/discussion') return reply({ discussion: { id: 'discussion', ownerAccountId: accountId,
      encryptionMode: 'plain', anchor: null, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
      creationLocalId: 'create', titleContent: { t: 'plain', v: { v: 1, title: 'Question' } },
      latestMessage: { id: 'question', localId: 'question', seq: 1, authorAccountId: accountId,
        accountActor: { v: 1, accountId, profile: null }, producerV1: null, createdAt: 1 },
      messageSeq: 1, lastReadSeq: 0, unreadCount: 1, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt: null,
      capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false } } });
    return reply({ error: 'not_found' }, 404);
  });
  await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve())));
  const address = home.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture Home address');
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`;
  const verify = (callerAuthority: 'present_user' | 'account_automation') => readApprovedDiscussionPublication({ artifactId,
    request, credentials: { token, encryption: null }, sessionId, serverId, serverUrl: `http://127.0.0.1:${address.port}`,
    callerAuthority, isApprovalExecutionOriginCurrent: async ({ origin }) => origin.serverIdentityId === serverIdentityId });
  const admitted = await verify('present_user');
  expect(contacts).toContain('/v1/discussions/discussion');
  expect(admitted).toMatchObject({ serverIdentityId, draftReview: { artifactId, decidingAccountId: accountId } });
  expect(await verify('account_automation')).toBeNull();
  if (kind === 'workflow') {
    expect(admitted).toMatchObject({ terminalReturn: true });
    return;
  }
  const posts: unknown[] = [];
  const postAgentDiscussionMessage: NonNullable<ApiSessionClient['postAgentDiscussionMessage']> = async post => {
    posts.push(post);
    return { v: 1, ok: false, error: 'discussion_post_denied' };
  };
  const publish = createDiscussionAgentPublisher({ serverId, serverUrl: `http://127.0.0.1:${address.port}`,
    readOwnerAccountCredentials: async () => ({ token, encryption: null }),
    isApprovalExecutionOriginCurrent: async ({ origin }) => origin.serverIdentityId === serverIdentityId,
    session: { sessionId, postAgentDiscussionMessage },
  });
  await publish({ request, approvedActionReplay: { artifactId } },
    { callerAuthority: 'present_user', signal: new AbortController().signal });
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ sourceSession, request: { localId, replyTarget: actionArgs.replyTarget } });
  if (replyReturn) expect(posts[0]).toMatchObject({ replyReturn });
  else expect(posts[0]).not.toHaveProperty('replyReturn');
  expect(contacts.filter(path => path.endsWith('/reply'))).toEqual([]);
});

it.each([
  { of: 'encrypted Discussion', mode: 'e2ee' as const, itemId: '', started: 'a message', input: { sourceInputId: 'original-input' }, about: {} },
  { of: 'encrypted Discussion', mode: 'e2ee' as const, itemId: '', started: 'no message', input: {}, about: {} },
  // The request names the Design it belongs to; the approved input says so only in its reply target.
  { of: 'encrypted Design comment', mode: 'e2ee' as const, itemId: 'design', started: 'a message', input: { sourceInputId: 'original-input' }, about: { replyTarget: { kind: 'canvas_node' as const,
    canvas: { ref: { artifactId: 'design', serverId: 'srv_synthetic_discussion' }, revision: { headerVersion: 1, bodyVersion: 1 } } } } },
  { of: 'plaintext Design comment', mode: 'plain' as const, itemId: 'design', started: 'a message', input: { sourceInputId: 'original-input' },
    about: { replyTarget: { kind: 'canvas_node' as const, canvas: { ref: { artifactId: 'design', serverId: 'srv_synthetic_discussion' },
      revision: { headerVersion: 1, bodyVersion: 1 } } } } },
  { of: 'plaintext Document comment', mode: 'plain' as const, itemId: 'doc', started: 'a message', input: { sourceInputId: 'original-input' },
    about: { replyTarget: { kind: 'doc_passage' as const, doc: { ref: { kind: 'doc' as const, artifactId: 'doc', serverId: 'srv_synthetic_discussion' },
      revision: { headerVersion: 1, bodyVersion: 1 } } } } },
])('replays an approved $of creation from a turn that $started started, with its content mode', async ({ input, about, mode, itemId }) => {
  const accountId = 'synthetic-owner';
  const serverId = 'synthetic-profile';
  const serverIdentityId = 'srv_synthetic_discussion';
  const sessionId = 'cmv3discussionparticipant';
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`;
  const credentials: StoredCredentials = { token, encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) } };
  const currentness = await createAccountSealCurrentnessFixture(credentials, serverIdentityId);
  const sessionInputSource = { sourceSessionId: sessionId, sourceTurnId: 'original-turn', ...input, via: 'action' as const };
  const caller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
  const actionArgs = DiscussionCreateInputV1Schema.parse({ title: 'Synthetic Discussion', creationLocalId: 'create',
    firstMessage: { localId: 'first-message', content: { v: 1, parts: [{ t: 'text', text: 'Approved first message' }] }, ...about } });
  const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
    createdBy: { surface: 'agent', sessionId }, actionId: 'discussion.create', actionArgs, summary: 'Create a synthetic Discussion',
    decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 }, executionOriginV1: {
      v: 1, authority: 'account_automation', surface: 'agent', caller, serverId, serverIdentityId, accountId, sessionId,
      machineId: 'synthetic-machine', actionId: 'discussion.create', requestId: 'approved-create', sessionInputSource,
    } });
  const artifacts = new Map<string, { id: string } & Record<string, unknown>>();
  if (itemId) artifacts.set(itemId, (await storedDocumentHeaderRow({ id: itemId, ownerAccountId: accountId, mode, credentials })).row);
  const home = createServer(async (req, res) => {
    const path = req.url?.split('?')[0] ?? '';
    res.setHeader('content-type', 'application/json');
    res.setHeader('connection', 'close');
    const reply = (value: unknown, status = 200) => { res.statusCode = status; res.end(JSON.stringify(value)); };
    if (path === '/v1/account/encryption') return reply({ mode: 'e2ee', updatedAt: 1 });
    if (path === '/v1/account/encryption/currentness') return reply(currentness);
    if (path === '/v1/features') return reply({ features: { sessions: { enabled: true, conversations: { enabled: true } }, sharing: { enabled: true, session: { enabled: true } } }, capabilities: { serverIdentity: { serverIdentityId } } });
    if (path === '/v1/discussions' && req.method === 'GET') return reply({ discussions: [], nextCursor: null });
    if (path === '/v1/artifacts/read' && req.method === 'POST') {
      let serialized = '';
      for await (const chunk of req) serialized += String(chunk);
      const result = artifactReadResponse(JSON.parse(serialized), id => artifacts.get(id) ?? null);
      return reply(result.data, result.status);
    }
    if (path === '/v1/artifacts' && req.method === 'POST') {
      let serialized = '';
      for await (const chunk of req) serialized += String(chunk);
      const { idScope: _idScope, ...body } = JSON.parse(serialized) as Record<string, unknown>;
      if (typeof body.id !== 'string') return reply({ error: 'invalid_request' }, 400);
      const row = { ...body, id: body.id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
      artifacts.set(body.id, row);
      return reply(row);
    }
    if (req.method === 'GET' && path.startsWith('/v1/artifacts/')) {
      const row = artifacts.get(path.slice('/v1/artifacts/'.length));
      if (row) return reply(row);
    }
    return reply({ error: 'not_found' }, 404);
  });
  await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve())));
  const address = home.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture Home address');
  const serverUrl = `http://127.0.0.1:${address.port}`;
  const approvals = createCliApprovalsArtifactStore({ credentials, serverId, serverIdentityId, serverHttpBaseUrl: serverUrl });
  const artifactId = await runWithServerHttpBaseUrl(serverUrl, async () => {
    const created = await approvals.approvalsCreate({ request, serverId });
    expect(await approvals.approvalsGet({ artifactId: created.artifactId, serverId })).toMatchObject({ status: 'executing' });
    return created.artifactId;
  });

  let captured: unknown;
  const producer = createDiscussionActionDeps({ credentials, serverId, serverIdentityId, serverHttpBaseUrl: serverUrl,
    postAgentMessage: async publication => { captured = publication; return { v: 1, ok: false, error: 'discussion_post_denied' }; },
  }).discussionAction!;
  expect(await producer({ actionId: 'discussion.create', input: actionArgs, context: { serverId, surface: 'agent',
    authority: 'present_user', defaultSessionId: sessionId, actionCaller: caller, approvedActionReplay: { artifactId },
  } })).toMatchObject({ ok: false, errorCode: 'discussion_post_denied' });
  const publication = DiscussionAgentCreateRequestV1Schema.parse(captured);
  expect(publication.request.titleContent.t).toBe(mode === 'plain' ? 'plain' : 'encrypted');
  if (mode === 'plain') {
    expect(publication.request.dataEncryptionKey === undefined).toBe(true);
  } else {
    const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(publication.request.dataEncryptionKey ?? '');
    expect(envelope && readEncryptedDataKeyEnvelopeV1Tag(envelope)).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
  }

  await expect(readApprovedDiscussionPublication({ artifactId, request: publication, credentials, sessionId, serverId, serverUrl,
    callerAuthority: 'present_user', isApprovalExecutionOriginCurrent: async ({ origin }) => origin.serverIdentityId === serverIdentityId,
  })).resolves.toMatchObject({ serverIdentityId, sourceSession: sessionInputSource, toolCallId: 'approved-create' });
});

it('replays the exact reviewed audience of an approved first Task comment', async () => {
  const accountId = 'account', serverId = 'local-profile', serverIdentityId = 'srv_discussion_home';
  const sessionId = 'cmv3discussionparticipant', artifactId = 'approval', localId = 'approved-first-comment';
  const sourceSession = { sourceSessionId: sessionId, sourceInputId: 'original-input', sourceTurnId: 'original-turn', via: 'action' };
  const reviewedAudience = 'reviewed-task-readers';
  const actionArgs = DiscussionPostActionInputV1Schema.parse({
    anchorTask: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task', accountId) },
    localId, reviewedAudience, content: { v: 1, parts: [{ t: 'text', text: 'Approved first comment' }] },
  });
  const approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
    createdBy: { surface: 'agent', sessionId }, actionId: 'discussion.post', actionArgs, summary: 'Post the first Task comment',
    decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 },
    executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId, serverIdentityId, accountId,
      sessionId, machineId: 'machine', actionId: 'discussion.post', requestId: localId, sessionInputSource: sourceSession,
      caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } } });
  const home = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.setHeader('connection', 'close');
    const reply = (value: unknown, status = 200) => { res.statusCode = status; res.end(JSON.stringify(value)); };
    if (req.url === '/v1/account/encryption') return reply({ mode: 'plain', updatedAt: 1 });
    if (req.url === '/v1/features') return reply({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } });
    if (req.url === `/v1/artifacts/${artifactId}`) return reply({ id: artifactId, ownerAccountId: accountId, access: 'owner',
      encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1,
      seq: 1, createdAt: 1, updatedAt: 2, header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(approval)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(approval) }) });
    return reply({ error: 'not_found' }, 404);
  });
  await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve())));
  const address = home.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture Home address');
  const port = address.port;
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`;
  const create = projectDiscussionTaskFirstPostV1(actionArgs, localId);
  const post = create.firstMessage;
  const publication = DiscussionAgentCreateRequestV1Schema.parse({ v: 1, operation: 'create', sessionId,
    request: buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: create.creationLocalId!, anchor: create.anchor,
      titleContent: { t: 'plain', v: { v: 1, title: create.title } },
      firstMessage: { ...post, localId, content: { t: 'plain', v: post.content }, authoredContent: post.content, mentionedAccountIds: [] },
    }) });
  async function verify(request: typeof publication) {
    return await readApprovedDiscussionPublication({
      artifactId, request, credentials: { token, encryption: null }, sessionId, serverId, serverUrl: `http://127.0.0.1:${port}`,
      callerAuthority: 'present_user', isApprovalExecutionOriginCurrent: async ({ origin }) => origin.serverIdentityId === serverIdentityId,
    });
  }
  await expect(verify(publication)).resolves.toMatchObject({ serverIdentityId, sourceSession });
  for (const reviewedAudience of [undefined, 'substituted-task-readers']) {
    await expect(verify({ ...publication, request: { ...publication.request,
      firstMessage: { ...publication.request.firstMessage, reviewedAudience } },
    })).resolves.toBeNull();
  }
});

it('posts an approved second opinion question only to the reviewers the person approved', async () => {
  const accountId = 'account', serverId = 'local-profile', serverIdentityId = 'srv_discussion_home', machineId = 'machine';
  const sessionId = 'cmv3discussionparticipant', reviewerSessionId = 'cmv3addedreviewer', participantSlotId = 'reviewer-slot', artifactId = 'approval';
  const accountActor = { v: 1 as const, accountId, profile: null };
  const source = { kind: 'session' as const, message: { kind: 'session' as const, session: { serverId, sessionId }, messageId: 'source-answer' } };
  const retry = { creationLocalId: 'opinion-create', quoteLocalId: 'opinion-quote', questionLocalId: 'opinion-question' };
  const selectedQuote = '```\n  alder,\n    birch,\n```';
  const created = prepareAnchoredDiscussionCreateV1({ source, title: 'Second look', quote: selectedQuote, ...retry });
  const askedOf = (sessionIds: readonly string[]) => prepareSecondOpinionQuestionV1({ discussionId: 'discussion', sessionIds, independentOpinion: true, question: 'Check this answer',
    questionLocalId: retry.questionLocalId, quoteMessageId: 'quote' });
  const placement = { executionTarget: { serverId, machineId }, directory: { kind: 'path' as const, path: '/work' } };
  const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'acme.agents', localId: 'reviewer' } };
  const readOnly = { ...placement, agentTarget, permissionMode: 'read-only' as const };
  const latest = { id: 'quote', localId: retry.quoteLocalId, seq: 1, authorAccountId: accountId, accountActor,
    producerV1: { v: 1, kind: 'agent', sessionId }, createdAt: 1 };
  const discussion = { id: 'discussion', ownerAccountId: accountId, encryptionMode: 'plain', anchor: created.anchor, access: 'owner',
    keyReadiness: true, dataEncryptionKey: null, creationLocalId: retry.creationLocalId, titleContent: { t: 'plain', v: { v: 1, title: 'Second look' } },
    latestMessage: latest, messageSeq: 1, lastReadSeq: 0, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt: null,
    capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false } };
  let approval: ReturnType<typeof ApprovalRequestV2Schema.parse> | undefined;
  let stored: Record<string, unknown> = readOnly;
  const home = createServer((req, res) => {
    const path = req.url?.split('?')[0] ?? '';
    res.setHeader('content-type', 'application/json');
    res.setHeader('connection', 'close');
    const reply = (value: unknown, status = 200) => { res.statusCode = status; res.end(JSON.stringify(value)); };
    if (path === '/v1/account/encryption') return reply({ mode: 'plain', updatedAt: 1 });
    if (path === '/v1/account/encryption/currentness') return reply({
      mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    });
    if (path === '/v1/features') return reply({ features: { sessions: { enabled: true, conversations: { enabled: true } }, sharing: { enabled: true, session: { enabled: true } } },
      capabilities: { serverIdentity: { serverIdentityId } } });
    if (path === `/v1/artifacts/${artifactId}` && approval) return reply({ id: artifactId, ownerAccountId: accountId, access: 'owner',
      encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2,
      header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(approval)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(approval) }) });
    if (path === '/v1/discussions/discussion') return reply({ discussion });
    if (path === '/v1/discussions/discussion/messages') return reply({ hasMoreOlder: false, messageSeq: 1,
      messages: [{ ...latest, discussionId: 'discussion', content: { t: 'plain', v: created.firstMessage.content }, mentionedAccountIds: [] }] });
    if (path === '/v1/discussions/discussion/participants') return reply({ discussionId: 'discussion', ownerAccountId: accountId, access: 'owner', grants: [],
      participants: [{ participant: { kind: 'model', participantSlotId }, launch: stored, sessionId: reviewerSessionId, answerPolicy: 'when_addressed', createdAt: 1 }] });
    return reply({ error: 'not_found' }, 404);
  });
  await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve())));
  const address = home.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture Home address');
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`;
  const sessionInputSource = { sourceSessionId: sessionId, sourceTurnId: 'original-turn', sourceInputId: 'original-input', via: 'action' as const };
  const askingRequest = (sessionIds: readonly string[]) => {
    const question = askedOf(sessionIds);
    return DiscussionAgentPostRequestV1Schema.parse({ v: 1, sessionId, discussionId: 'discussion', request: { localId: question.localId,
      content: { t: 'plain', v: question.content }, mentionedAccountIds: [], mentionedSessionIds: sessionIds, replyTarget: question.replyTarget } });
  };
  const request = askingRequest([reviewerSessionId]);
  const verify = (launch: Record<string, unknown>, publication: typeof request | ReturnType<typeof DiscussionAgentCreateRequestV1Schema.parse> = request) => {
    stored = launch;
    return readApprovedDiscussionPublication({ artifactId, request: publication, credentials: { token, encryption: null }, sessionId, serverId,
      serverUrl: `http://127.0.0.1:${address.port}`, callerAuthority: 'present_user', isApprovalExecutionOriginCurrent: async () => true,
      executeSourceAction: async () => ({ ok: true, result: { ok: true, sessionId, items: [{ id: 'source-answer', seq: 1, createdAt: 1, role: 'assistant',
        semanticRole: 'assistant', kind: 'text', text: 'Source answer', truncated: false }], hasMore: false, nextCursor: null,
        diagnostics: { rawRowsScanned: 1, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 } } }) });
  };
  for (const [name, selection, launch, secondSessionId, project] of [
    ['two reviewers', { kind: 'model' as const, launch: { ...placement, agentTarget } }, readOnly, 'cmv3secondreviewer'],
    ['two reviewers in a Workflow', { kind: 'model' as const, launch: { ...placement, agentTarget } }, readOnly, 'cmv3secondreviewer', { machineId, directory: '/work' }],
    ['no permission named', { kind: 'model' as const, launch: { ...placement, agentTarget } }, readOnly],
    ['a Preset', { kind: 'model' as const, launch: { ...placement, agentTarget, profileId: 'reader' } }, { ...readOnly, profileId: 'reader', roleId: 'release-reader' }],
    ['a saved choice', { kind: 'agent' as const, choice: { kind: 'preset' as const, presetId: 'reader', presetName: 'Reader' }, placement }, { ...readOnly, profileId: 'reader' }],
  ] as readonly (readonly [string, object, Record<string, unknown>, string?, object?])[]) {
    const reviewers = [{ selection, participantSlotId },
      ...(secondSessionId ? [{ selection: { kind: 'session' as const, session: { serverId, sessionId: secondSessionId } } }] : [])];
    const confirmedPreview = DiscussionSecondOpinionPreviewV1Schema.parse({ source, sourceAudienceAccountIds: [accountId, 'added-reader'], sourceContentReady: true,
      discussionAudienceAccountIds: [accountId, 'added-reader'], additionalDiscussionAccountIds: ['added-reader'],
      missingDiscussionSourceAccountIds: [], discussionDisclosure: { ok: true }, canGrantSource: true,
      reviewers: reviewers.map(reviewer => ({ ...reviewer, sourceAccess: 'read', runtimeAccountId: accountId, audienceAccountIds: [accountId], missingSourceAccountIds: [], canGrantSource: true, disclosure: { ok: true } })) });
    approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'agent', sessionId },
      actionId: 'discussion.second_opinion.start', summary: 'Ask for a second opinion', decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 },
      actionArgs: { intent: 'ask', source, title: 'Second look', question: 'Check this answer', selectedQuote,
        reviewers, publisherSessionId: sessionId, retry, confirmedPreview, ...(project ? { project } : {}) },
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId, serverIdentityId, accountId, sessionId, machineId,
        caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 }, actionId: 'discussion.second_opinion.start', requestId: 'request', sessionInputSource } });
    const publication = DiscussionAgentCreateRequestV1Schema.parse({ v: 1, operation: 'create', sessionId,
      request: { creationLocalId: retry.creationLocalId, anchor: created.anchor, titleContent: discussion.titleContent,
        participants: [{ kind: 'account', accountId: 'added-reader' }], firstMessage: { localId: retry.quoteLocalId,
          content: { t: 'plain', v: created.firstMessage.content }, mentionedAccountIds: [] } } });
    expect.soft(await verify(launch, publication), name).toMatchObject({ serverIdentityId, sourceSession: sessionInputSource });
    expect(await verify(launch, { ...publication, request: { ...publication.request, firstMessage: {
      ...publication.request.firstMessage, content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Source answer' }] } },
    } } })).toBeNull();
    expect(await verify(launch, { ...publication, request: { ...publication.request,
      participants: [{ kind: 'account', accountId: 'other-reader' }] } })).toBeNull();
    // A Workflow asks its reviewers itself, so there the question names none of them.
    const asked = project ? [] : [reviewerSessionId, ...(secondSessionId ? [secondSessionId] : [])];
    expect(await verify(launch, askingRequest(asked)), name).toMatchObject({ serverIdentityId, sourceSession: sessionInputSource });
    if (secondSessionId) expect(await verify(launch, askingRequest([reviewerSessionId])), `${name}, one left out`).toBeNull();
    if (!project) expect(await verify({ ...launch, permissionMode: 'yolo' }, askingRequest(asked)), `${name}, stored with a wider permission`).toBeNull();
  }
});

it.each(['create', 'reply'] as const)('verifies an approved Canvas proposal through %s and rejects a different target', async operation => {
  const accountId = 'account', sessionId = 'session', serverId = 'srv_design_home', artifactId = 'approval';
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`;
  const target = { v: 1, ref: { serverId, artifactId: 'design' }, baseRevision: { headerVersion: 1, bodyVersion: 2 },
    frameId: 'frame', frameRevision: 1, nodeId: 'caption' };
  const mutation = prepareCanvasDiscussionMutationV1({ target, localId: 'proposal',
    operations: [{ op: 'set_text', nodeId: 'caption', text: 'Updated caption' }],
    ...(operation === 'reply' ? { parentMessageRef: { kind: 'discussion', discussion: { serverId, discussionId: 'thread' }, messageId: 'parent' } } : {}),
  }, serverId);
  const sourceSession = { sourceSessionId: sessionId, sourceTurnId: 'turn', sourceInputId: 'input', via: 'action' as const };
  const approval = ApprovalRequestV2Schema.parse({ v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2, createdBy: { surface: 'agent', sessionId },
    actionId: mutation.actionId, actionArgs: mutation.input, summary: 'Update the Canvas caption',
    decision: { kind: 'approve', authority: 'present_user', decidedAtMs: 2 },
    executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId, serverIdentityId: serverId,
      accountId, sessionId, machineId: 'machine', caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
      actionId: mutation.actionId, requestId: 'request', sessionInputSource: sourceSession } });
  const titleContent = { t: 'plain' as const, v: { v: 1, title: 'Design proposal' } };
  const home = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.setHeader('connection', 'close');
    const reply = (value: unknown) => res.end(JSON.stringify(value));
    if (req.url === '/v1/account/encryption') return reply({ mode: 'plain', updatedAt: 1 });
    if (req.url === '/v1/account/encryption/currentness') return reply({ mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    if (req.url === `/v1/artifacts/${artifactId}`) return reply({ id: artifactId, ownerAccountId: accountId, access: 'owner',
      encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 2,
      header: encodePlainArtifactStoredContent(buildApprovalRequestArtifactHeaderV1(approval)), body: encodePlainArtifactStoredContent({ body: JSON.stringify(approval) }) });
    if (req.url === '/v1/discussions/thread') return reply({ discussion: { id: 'thread', ownerAccountId: accountId,
      encryptionMode: 'plain', anchor: null, access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: 'create',
      titleContent, latestMessage: { id: 'parent', localId: 'parent', seq: 1, authorAccountId: accountId,
        accountActor: { v: 1, accountId, profile: null }, producerV1: null, createdAt: 1 }, messageSeq: 1, lastReadSeq: 0, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt: null,
      capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false } } });
    res.statusCode = 404;
    return reply({ error: 'not_found' });
  });
  await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve())));
  const address = home.address();
  if (!address || typeof address === 'string') throw new Error('Missing fixture Home address');
  const authored = mutation.actionId === 'discussion.create' ? mutation.input.firstMessage : mutation.input;
  const content = authored.content;
  const post = { localId: 'proposal', content: { t: 'plain' as const, v: content }, authoredContent: content,
    mentionedAccountIds: [], replyTarget: authored.replyTarget };
  const publication = mutation.actionId === 'discussion.create'
    ? DiscussionAgentCreateRequestV1Schema.parse({ v: 1, operation, sessionId,
      request: buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: mutation.input.creationLocalId!, titleContent,
        anchor: mutation.input.anchor, firstMessage: post }) })
    : DiscussionAgentPostRequestV1Schema.parse({ v: 1, sessionId, discussionId: mutation.input.discussionId,
      request: buildDiscussionMutationRequestBodyV1({ kind: 'post', ...post }) });
  const verify = (request: typeof publication) => readApprovedDiscussionPublication({ artifactId, request,
    credentials: { token, encryption: null }, sessionId, serverId, serverUrl: `http://127.0.0.1:${address.port}`, callerAuthority: 'present_user',
    isApprovalExecutionOriginCurrent: async () => true });
  await expect(verify(publication)).resolves.toMatchObject({ serverIdentityId: serverId, sourceSession });
  if ('operation' in publication) {
    await expect(verify({ ...publication, request: { ...publication.request, firstMessage: { ...publication.request.firstMessage,
      replyTarget: { kind: 'canvas_node', canvas: { ref: { serverId, artifactId: 'other-design' }, revision: target.baseRevision } } } } })).resolves.toBeNull();
  } else {
    await expect(verify({ ...publication, request: { ...publication.request,
      replyTarget: { kind: 'message', messageId: 'other-parent' } } })).resolves.toBeNull();
  }
});
