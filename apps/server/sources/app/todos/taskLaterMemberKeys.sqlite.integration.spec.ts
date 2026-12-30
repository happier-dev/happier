import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import {
  decodeBase64,
  encodeBase64,
} from '@happier-dev/protocol/crypto/base64';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createTaskResourceClientV1, type TaskResourceClientOptionsV1 } from '@happier-dev/protocol/todos/taskResourceClientV1';
import {
  buildDiscussionMutationRequestBodyV1, DISCUSSION_EXACT_MESSAGE_KEY_CONTEXT_ACCEPT_V1, DISCUSSION_HTTP_PATHS_V1,
  DiscussionCreateResponseV1Schema, DiscussionMessagesResponseV1Schema,
} from '@happier-dev/protocol/discussions/api';
import { deriveDiscussionMutationEqualityTagV1, serializeDiscussionMutationEqualityIntentV1 } from '@happier-dev/protocol/discussions/equality';
import { openDiscussionTaskWrappedKeyV1, prepareTaskDiscussionKeyV1 } from '@happier-dev/protocol/discussions/taskKeys';
import { buildTaskAddressKeyV1, TaskOwedRecipientCensusPageV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { admitItemRecipientsV1, emptyItemSharesV1, setItemShareAudiencesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { observePrismaReads } from '@/testkit/observePrismaReads';
import { registerAccountProfileRoute } from '@/app/api/routes/account/registerAccountProfileRoute';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { kvRoutes } from '@/app/api/routes/kv/kvRoutes';
import { taskRoutes } from '@/app/api/routes/todos/taskRoutes';
import { admitTeamMemberInTx } from '@/app/teams/memberships/membershipService';
import { backgroundDeliveryAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { resolveTaskGrantAccessForAccountsInTx, resolveTaskAnchorInTx, resolveTaskAnchorsInTx } from './taskGrantStorageAdapter';
import { promoteTaskResourceInTx } from './taskAccessService';
import { lockTaskMutationInTx } from './taskResourceService';
import { readTaskAccountEncryptionInventoryInTx } from './accountEncryptionMigration';

// The real Task client drives the real Task routes; only HTTP transport and the
// platform cipher (a symmetric box standing in for the app's Account cipher) are adapters.
const noOwnerRefreshDue = () => { throw new Error('Every owner copy here is current'); };

describe('Task keys for later Team members', () => {
  let harness: LightSqliteHarness;
  let app: ReturnType<typeof createAuthenticatedTestApp>;
  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: 'happier-task-later-member-',
      initAuth: false,
      env: {
        HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        HAPPIER_FEATURE_SESSIONS__ENABLED: '1',
        HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
      },
    });
    app = createAuthenticatedTestApp();
    kvRoutes(app);
    taskRoutes(app);
    registerAccountProfileRoute(app);
    registerDiscussionRoutes(app);
    await app.ready();
  }, 180_000);
  afterAll(async () => {
    if (app) await app.close();
    if (harness) await harness.close();
  });

  async function e2eeAccount() {
    const { accountId, currentRecipient } = await createRotatedE2eeAccount();
    return { id: accountId, currentRecipient };
  }
  const admit = (teamId: string, accountId: string, role: 'owner' | 'member') =>
    inTx(async (tx) => {
      const admitted = await admitTeamMemberInTx(tx, {
        teamId,
        accountId,
        role,
        historyAccess: 'all_existing',
      });
      if (!admitted.ok) throw new Error('Team fixture admission failed');
    });
  const accountBoxKey = new Uint8Array(32).fill(5);
  const box = (value: unknown, key: Uint8Array) => {
    const nonce = tweetnacl.randomBytes(24);
    const sealed = tweetnacl.secretbox(
      new TextEncoder().encode(JSON.stringify(value)),
      nonce,
      key,
    );
    return encodeBase64(new Uint8Array([...nonce, ...sealed]));
  };
  const unbox = (ciphertext: string, key: Uint8Array) => {
    const bytes = decodeBase64(ciphertext);
    const opened = tweetnacl.secretbox.open(
      bytes.slice(24),
      bytes.slice(0, 24),
      key,
    );
    if (!opened) throw new Error('box_open_failed');
    return JSON.parse(new TextDecoder().decode(opened)) as unknown;
  };
  const clientOptions = (
    account: Awaited<ReturnType<typeof e2eeAccount>>,
    requests: string[] = [],
    predecessor?: typeof account.currentRecipient,
  ): TaskResourceClientOptionsV1 => ({
      accountId: account.id,
      readHomeId: getOrCreateServerIdentityId,
      requireCurrent: () => {},
      request: async ({ method, path, body }) => {
        requests.push(`${method} ${path}`);
        const response = await app.inject({
          method,
          url: path,
          headers: { 'x-test-user-id': account.id },
          ...(body === undefined ? {} : { payload: body as object }),
        });
        return {
          status: response.statusCode,
          body: response.json() as unknown,
        };
      },
      crypto: {
        randomBytes: tweetnacl.randomBytes,
        readOwnXWingPublicKey: async () => account.currentRecipient.publicKey,
        openAccount: async (ciphertext) => ({
          value: unbox(ciphertext, accountBoxKey),
        }),
        sealAccount: async (value) => box(value, accountBoxKey),
        openKey: async (envelope) => {
          const kem = await loadXWingDraft11();
          const open = (recipient: typeof account.currentRecipient) =>
            openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(envelope), recipient, purpose: 'task', kem });
          return open(account.currentRecipient) ?? (predecessor ? open(predecessor) : null);
        },
        open: async (ciphertext, key) => unbox(ciphertext, key),
        seal: async (value, key) => box(value, key),
      },
    });
  const client = (account: Awaited<ReturnType<typeof e2eeAccount>>, requests?: string[]) =>
    createTaskResourceClientV1(clientOptions(account, requests));

  it.each(['always private', 'private again'] as const)('repairs comments at sign-in for a Task that is %s', async visibility => {
    const taskId = crypto.randomUUID();
    const oldComment = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Before key replacement' }] };
    const newComment = { v: 1 as const, parts: [{ t: 'text' as const, text: 'After key replacement' }] };
    const equality = (dataKey: Uint8Array, intent: Parameters<typeof serializeDiscussionMutationEqualityIntentV1>[0]) => ({
      kind: 'e2eeTag' as const,
      tag: deriveDiscussionMutationEqualityTagV1({ dataKey, canonicalIntent: serializeDiscussionMutationEqualityIntentV1(intent) }),
    });
    let discussionId = '';
    let originalTaskKey: Uint8Array | null = null;
    let predecessor: Awaited<ReturnType<typeof e2eeAccount>>['currentRecipient'] | undefined;
    const owner = await createRotatedE2eeAccount({
      beforeRotation: async (accountId, _publicKey, currentRecipient) => {
        predecessor = currentRecipient;
        const author = { id: accountId, currentRecipient };
        const address = { ownerAccountId: accountId, taskId };
        const entry = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, accountId) };
        const anchor = { kind: 'task' as const, entry };
        const todo = { id: taskId, title: 'Private Task', done: false, createdAt: 1, updatedAt: 1 };
        await db.userKVStore.create({ data: { accountId, key: `todo.${taskId}`,
          value: new TextEncoder().encode(JSON.stringify({ t: 'encrypted', c: box(todo, accountBoxKey) })) } });
        const prepared = await prepareTaskDiscussionKeyV1(entry, clientOptions(author));
        if (prepared.mode !== 'e2ee') throw new Error('Expected Task-owned Discussion');
        const title = { v: 1 as const, title: 'Task comments' };
        const firstMessage = { localId: crypto.randomUUID(), content: oldComment, mentionedAccountIds: [] };
        const created = await app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.collection,
          headers: { 'x-test-user-id': accountId }, payload: buildDiscussionMutationRequestBodyV1({
            kind: 'create', creationLocalId: crypto.randomUUID(), anchor, taskKey: prepared.taskKey,
            titleContent: { t: 'encrypted', c: box(title, prepared.dataKey) },
            creationEqualityEvidenceV1: equality(prepared.dataKey, { kind: 'create', title, anchor, firstMessage }),
            firstMessage: { ...firstMessage, authoredContent: oldComment, content: { t: 'encrypted', c: box(oldComment, prepared.dataKey) },
              requestEqualityEvidenceV1: equality(prepared.dataKey, { ...firstMessage, kind: 'post' }) },
          }) });
        expect(created.statusCode, created.body).toBe(200);
        discussionId = DiscussionCreateResponseV1Schema.parse(created.json()).discussion.id;
        const ownerClient = client(author);
        originalTaskKey = (await ownerClient.read(address)).dataKey;
        if (visibility === 'private again') {
          const peer = await e2eeAccount();
          await makeShareEligibleForTest(accountId, [peer.id]);
          const principal = { kind: 'account' as const, accountId: peer.id };
          await ownerClient.share(address, principal, 'view', () => recipient => recipient === peer.id);
          expect((await client(peer).read(address)).todo).toEqual(todo);
          await ownerClient.unshare(address, principal);
          await expect(client(peer).read(address)).rejects.toThrow('task_not_found');
        }
      },
    });

    const headers = { 'x-test-user-id': owner.accountId, accept: DISCUSSION_EXACT_MESSAGE_KEY_CONTEXT_ACCEPT_V1 };
    const requests: string[] = [];
    const options = clientOptions({ id: owner.accountId, currentRecipient: owner.currentRecipient }, requests, predecessor);
    const ownerClient = createTaskResourceClientV1(options);
    const messagesUrl = `/v1/discussions/${discussionId}/messages`;
    const readComments = async () => {
      const response = await app.inject({ method: 'GET', url: messagesUrl, headers });
      expect(response.statusCode, response.body).toBe(200);
      const { messages, keyContext } = DiscussionMessagesResponseV1Schema.parse(response.json());
      const key = keyContext?.taskKey;
      if (!key) throw new Error('Expected Task key for Discussion');
      const taskKey = await options.crypto.openKey(key.encryptedTaskKey);
      if (!taskKey) throw new Error('Expected an openable Task key');
      const discussionKey = await openDiscussionTaskWrappedKeyV1(key.wrappedDiscussionKey, taskKey, options.crypto.open);
      if (!discussionKey) throw new Error('Expected an openable Discussion key');
      return { taskKey, discussionKey, comments: messages.map(message =>
        message.content.t === 'encrypted' ? unbox(message.content.c, discussionKey) : message.content.v) };
    };
    const historical = await readComments();
    expect(historical.comments).toEqual([oldComment]);
    expect(historical.taskKey).toEqual(originalTaskKey);

    const repairAtSignIn = async () => {
      const profile = await app.inject({ method: 'GET', url: '/v1/account/profile?includeRepairCandidates=1', headers });
      expect(profile.statusCode, profile.body).toBe(200);
      const candidate = profile.json().repairCandidates.tasks === true;
      if (candidate) await ownerClient.prepareOwed(async () => { throw new Error('Only the owner is owed'); }, noOwnerRefreshDue);
      return candidate;
    };
    expect.soft(await repairAtSignIn()).toBe(true);
    const postBody = { localId: crypto.randomUUID(), content: newComment, mentionedAccountIds: [] };
    const post = await app.inject({ method: 'POST', url: messagesUrl, headers, payload: buildDiscussionMutationRequestBodyV1({
      kind: 'post', ...postBody, authoredContent: newComment, content: { t: 'encrypted', c: box(newComment, historical.discussionKey) },
      requestEqualityEvidenceV1: equality(historical.discussionKey, { kind: 'post', ...postBody }),
    }) });
    expect(post.statusCode, post.body).toBe(200);
    const repaired = await readComments();
    expect(repaired.taskKey).toEqual(originalTaskKey);
    expect(repaired.comments).toEqual([oldComment, newComment]);
    expect(requests).toEqual([
      'GET /v1/tasks/recipients/owed',
      `GET /v1/tasks/${owner.accountId}/${taskId}`,
      `POST /v1/tasks/${owner.accountId}/${taskId}/recipients/commit`,
    ]);

    requests.length = 0;
    expect(await repairAtSignIn()).toBe(false);
    expect(requests).toEqual([]);
  });

  it('lets a rotated editor save a shared Task and post a comment while renewal is owed', async () => {
    const owner = await e2eeAccount();
    const viewer = await e2eeAccount();
    const taskId = crypto.randomUUID();
    const address = { ownerAccountId: owner.id, taskId };
    const entry = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) };
    const anchor = { kind: 'task' as const, entry };
    const todo = { id: taskId, title: 'Shared Task', done: false, createdAt: 1, updatedAt: 1 };
    await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${taskId}`,
      value: new TextEncoder().encode(JSON.stringify({ t: 'encrypted', c: box(todo, accountBoxKey) })) } });
    const ownerClient = client(owner);
    const prepared = await prepareTaskDiscussionKeyV1(entry, clientOptions(owner));
    if (prepared.mode !== 'e2ee') throw new Error('Expected Task-owned Discussion');
    const equality = (dataKey: Uint8Array, intent: Parameters<typeof serializeDiscussionMutationEqualityIntentV1>[0]) => ({
      kind: 'e2eeTag' as const,
      tag: deriveDiscussionMutationEqualityTagV1({ dataKey, canonicalIntent: serializeDiscussionMutationEqualityIntentV1(intent) }),
    });
    const title = { v: 1 as const, title: 'Task comments' };
    const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Task comment' }] };
    const firstMessage = { localId: crypto.randomUUID(), content, mentionedAccountIds: [] };
    const created = await app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.collection,
      headers: { 'x-test-user-id': owner.id }, payload: buildDiscussionMutationRequestBodyV1({
        kind: 'create', creationLocalId: crypto.randomUUID(), anchor, taskKey: prepared.taskKey,
        titleContent: { t: 'encrypted', c: box(title, prepared.dataKey) },
        creationEqualityEvidenceV1: equality(prepared.dataKey, { kind: 'create', title, anchor, firstMessage }),
        firstMessage: { ...firstMessage, authoredContent: content, content: { t: 'encrypted', c: box(content, prepared.dataKey) },
          requestEqualityEvidenceV1: equality(prepared.dataKey, { ...firstMessage, kind: 'post' }) },
      }) });
    expect(created.statusCode, created.body).toBe(200);
    const { discussion } = DiscussionCreateResponseV1Schema.parse(created.json());

    let predecessor: typeof viewer.currentRecipient | undefined;
    const editor = await createRotatedE2eeAccount({ beforeRotation: async (accountId, _publicKey, recipient) => {
      predecessor = recipient;
      await makeShareEligibleForTest(owner.id, [accountId, viewer.id]);
      for (const [id, level] of [[accountId, 'edit'], [viewer.id, 'view']] as const) {
        await ownerClient.share(address, { kind: 'account', accountId: id }, level, () => recipientId => recipientId === id);
      }
    } });
    const editorOptions = clientOptions({ id: editor.accountId, currentRecipient: editor.currentRecipient }, [], predecessor);
    const editorClient = createTaskResourceClientV1(editorOptions);
    const opened = await editorClient.read(address);
    await expect.soft(editorClient.save(opened, { ...opened.todo, done: true })).resolves.toMatchObject({ todo: { done: true } });

    const messagesUrl = `/v1/discussions/${discussion.id}/messages`;
    const served = await app.inject({ method: 'GET', url: messagesUrl,
      headers: { 'x-test-user-id': editor.accountId, accept: DISCUSSION_EXACT_MESSAGE_KEY_CONTEXT_ACCEPT_V1 } });
    expect(served.statusCode, served.body).toBe(200);
    const key = DiscussionMessagesResponseV1Schema.parse(served.json()).keyContext?.taskKey;
    if (!key) throw new Error('Expected Task key for Discussion');
    const taskKey = await editorOptions.crypto.openKey(key.encryptedTaskKey);
    if (!taskKey) throw new Error('Expected an openable Task key');
    const discussionKey = await openDiscussionTaskWrappedKeyV1(key.wrappedDiscussionKey, taskKey, editorOptions.crypto.open);
    if (!discussionKey) throw new Error('Expected an openable Discussion key');
    const post = (accountId: string) => {
      const intent = { kind: 'post' as const, localId: crypto.randomUUID(), content, mentionedAccountIds: [] };
      return app.inject({ method: 'POST', url: messagesUrl, headers: { 'x-test-user-id': accountId },
        payload: buildDiscussionMutationRequestBodyV1({ ...intent, authoredContent: content,
          content: { t: 'encrypted', c: box(content, discussionKey) }, requestEqualityEvidenceV1: equality(discussionKey, intent) }) });
    };
    const editorPost = await post(editor.accountId);
    expect.soft(editorPost.statusCode, editorPost.body).toBe(200);
    const viewerClient = client(viewer);
    const viewed = await viewerClient.read(address);
    await expect(viewerClient.save(viewed, { ...viewed.todo, done: false })).rejects.toThrow('task_not_found');
    expect((await post(viewer.id)).json()).toEqual({ error: 'discussion_publication_read_only' });

    const owed = await app.inject({ method: 'GET', url: '/v1/tasks/recipients/owed', headers: { 'x-test-user-id': owner.id } });
    expect(owed.statusCode, owed.body).toBe(200);
    const recipients = TaskOwedRecipientCensusPageV1Schema.parse(owed.json()).items.find(item => item.taskId === taskId)?.recipients;
    expect(recipients?.find(row => row.recipientAccountId === editor.accountId)).toMatchObject({ encryptedDataKey: null });
    expect(recipients?.map(row => row.recipientAccountId)).not.toContain(viewer.id);
  });

  it('admits only the exact live Task grant at the caller credential across Task and anchor reads', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const member = await db.account.create({ data: { encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: 'Restricted Task anchor', authenticationPolicy: {
      v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }],
    } } });
    await admit(team.id, owner.id, 'owner');
    await admit(team.id, member.id, 'member');
    const taskId = crypto.randomUUID();
    const rows = await Promise.all([owner, member].map(account => db.userKVStore.create({ data: {
      accountId: account.id, key: `todo.${taskId}`,
      value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: account.id, done: false } })),
    } })));
    const row = rows[0]!;
    await db.taskGrant.create({ data: { taskId: row.id, principalKind: 'team', teamId: team.id, accessLevel: 'admin', createdByAccountId: owner.id } });
    const ref = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) };
    const personal = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId) };
    const external = { ...ref, source: { ...ref.source, localId: 'external' } };
    const request = { actorAccountId: member.id, authentication: backgroundDeliveryAuthentication(), includeAudience: true, includeKey: true };
    const read = () => inTx(tx => resolveTaskAnchorsInTx(tx, { ...request, refs: [ref, personal, external] }));
    const before = await read();
    expect(before.get(ref)).toEqual({ ok: false, error: 'team_authentication_required' });
    expect(before.get(personal)).toMatchObject({ ok: true, value: { row: { id: rows[1]!.id }, access: { level: 'owner' }, key: { kind: 'plain' } } });
    expect(before.get(external)).toEqual({ ok: false, error: 'task_not_found' });
    const taskPath = `/v1/tasks/${owner.id}/${taskId}`;
    const headers = { 'x-test-user-id': member.id, 'x-test-auth-token-kind': 'terminal' };
    const denied = await app.inject({ method: 'GET', url: taskPath, headers });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({ error: 'team_authentication_required' });
    const deniedCensus = await app.inject({ method: 'POST', url: `${taskPath}/recipients/census`, headers, payload: {} });
    expect(deniedCensus.statusCode).toBe(403);
    expect(deniedCensus.json()).toEqual({ error: 'team_authentication_required' });
    const inventory = await app.inject({ method: 'GET', url: '/v1/tasks', headers });
    expect(inventory.json().tasks).toMatchObject([{ ownerAccountId: member.id, taskId }]);
    await inTx(async tx => {
      const observed = observePrismaReads(tx, ['userKVStore', 'taskKeyEnvelope']);
      const audience = await resolveTaskGrantAccessForAccountsInTx(observed.tx, { resourceIds: rows.map(task => task.id),
        accountIds: [owner.id, member.id], authentication: request.authentication });
      expect(audience.get(row.id)?.get(owner.id)).toMatchObject({ ok: true, value: { level: 'owner' } });
      expect(audience.get(row.id)?.get(member.id)).toEqual({ ok: false, error: 'team_authentication_required' });
      expect(audience.get(rows[1]!.id)?.get(member.id)).toMatchObject({ ok: true, value: { level: 'owner' } });
      expect(observed.reads).toEqual(['userKVStore.findMany']);
    });
    await db.taskGrant.create({ data: { taskId: row.id, principalKind: 'account', accountId: member.id, accessLevel: 'view', createdByAccountId: owner.id } });
    expect((await read()).get(ref)).toMatchObject({ ok: true, value: {
      row: { id: row.id }, access: { level: 'view' }, key: { kind: 'plain' },
      audienceAccountIds: [owner.id, member.id].sort(),
    } });
    const direct = await app.inject({ method: 'GET', url: taskPath, headers });
    expect(direct.statusCode).toBe(200);
    expect(direct.json()).toMatchObject({ ownerAccountId: owner.id, taskId, access: 'view' });
  });

  it('prepares an E2EE Task key through the real Task client and promotes without a grant inside the caller transaction', async () => {
    const owner = await e2eeAccount();
    const outsider = await e2eeAccount();
    const taskId = crypto.randomUUID();
    const todo = { id: taskId, title: 'Personal comment', done: false, createdAt: 1, updatedAt: 1 };
    const original = new TextEncoder().encode(JSON.stringify({ t: 'encrypted', c: box(todo, accountBoxKey) }));
    const row = await db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${taskId}`, value: original } });
    const ref = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, owner.id) };
    const address = { ownerAccountId: owner.id, taskId };
    const ownerClient = client(owner);
    const current = await ownerClient.read(address);
    const prepared = await ownerClient.preparePromotion(current);
    expect(await db.userKVStore.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
    const request = { ref, actorAccountId: owner.id, authentication: backgroundDeliveryAuthentication(), includeKey: true };
    const promote = async (rollback: boolean) => inTx(async tx => {
      expect(await lockTaskMutationInTx(tx, { ...address, actorAccountId: owner.id })).toBe(true);
      const admitted = await resolveTaskAnchorInTx(tx, request);
      expect(admitted).toMatchObject({ ok: true, value: { key: { kind: 'promotion_required' } } });
      if (!admitted.ok) throw new Error(admitted.error);
      expect(await promoteTaskResourceInTx(tx, admitted.value, prepared.promotion)).toEqual({ ok: true, value: true });
      if (rollback) throw new Error('discussion append failed');
    });
    await expect(promote(true)).rejects.toThrow('discussion append failed');
    expect(await db.userKVStore.findUniqueOrThrow({ where: { id: row.id } })).toEqual(row);
    expect(await db.taskKeyEnvelope.count({ where: { taskId: row.id } })).toBe(0);
    await promote(false);
    expect(await db.taskGrant.count({ where: { taskId: row.id } })).toBe(0);
    const after = await inTx(tx => resolveTaskAnchorInTx(tx, request));
    expect(after).toMatchObject({ ok: true, value: { key: { kind: 'task', encryptedDataKey: prepared.promotion.ownerKeyEnvelope.encryptedDataKey } } });
    expect(await inTx(tx => resolveTaskAnchorInTx(tx, { ...request, actorAccountId: outsider.id }))).toEqual({ ok: false, error: 'task_not_found' });
    expect(await ownerClient.read(address)).toMatchObject({ dataKey: prepared.dataKey, todo });
  });

  it('names the Teams, Groups and people of a Plain Account\'s Tasks for the record that starts when it turns encryption on', async () => {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const reader = await db.account.create({ data: { encryptionMode: 'plain' } });
    const team = await db.team.create({ data: { name: 'Plain Task audience' } });
    const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Reviewers' } });
    const task = (taskId: string) => db.userKVStore.create({ data: { accountId: owner.id, key: `todo.${taskId}`,
      value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: taskId, done: false } })) } });
    const [shared] = [await task('shared'), await task('private')];
    const grant = { taskId: shared.id, accessLevel: 'view' as const, createdByAccountId: owner.id };
    await db.taskGrant.createMany({ data: [{ ...grant, principalKind: 'team', teamId: team.id },
      { ...grant, principalKind: 'group', teamGroupId: group.id }, { ...grant, principalKind: 'account', accountId: reader.id }] });
    const read = async () => (await inTx(tx => readTaskAccountEncryptionInventoryInTx(tx, owner.id))).items.map(({ key, audience }) => ({ key, audience }));
    expect(await read()).toEqual([{ key: 'todo.private', audience: undefined },
      { key: 'todo.shared', audience: { accountIds: [reader.id], teamIds: [team.id], groupIds: [group.id] } }]);
  });

  it('persists and projects Task promotion for two rotated Accounts', async () => {
    const owner = await createRotatedE2eeAccount({ seed: 56 });
    const peer = await createRotatedE2eeAccount({ seed: 57 });
    await makeShareEligibleForTest(owner.accountId, [peer.accountId]);
    const taskId = crypto.randomUUID();
    const todo = { id: taskId, title: 'Shared after rotation', done: false, createdAt: 1, updatedAt: 1 };
    await db.userKVStore.create({ data: { accountId: owner.accountId, key: `todo.${taskId}`, version: 1,
      value: new TextEncoder().encode(JSON.stringify({ t: 'encrypted', c: box(todo, accountBoxKey) })) } });
    const dataKey = tweetnacl.randomBytes(32);
    const envelopeFor = async (accountId: string) => {
      const proof = await inReadSnapshot(tx => readCurrentAccountPqBindingInTx(tx, accountId));
      if (!proof) throw new Error('Expected the rotated Account current binding');
      return sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: projectVerifiedOtherResourceRecipientV1(proof.binding) },
        purpose: 'task', dataKey, randomBytes: tweetnacl.randomBytes });
    };
    const ownerKeyEnvelope = await envelopeFor(owner.accountId);
    const peerKeyEnvelope = await envelopeFor(peer.accountId);
    const url = `/v1/tasks/${owner.accountId}/${taskId}`;
    const promoted = await app.inject({ method: 'PUT', url: `${url}/grants`, headers: { 'x-test-user-id': owner.accountId },
      payload: { principal: { kind: 'account', accountId: peer.accountId }, accessLevel: 'view', promotion: {
        expectedVersion: 1, content: { t: 'encrypted', k: 'task', c: box(todo, dataKey) },
        ownerKeyEnvelope, recipientKeyEnvelopes: [peerKeyEnvelope],
      } } });
    expect(promoted.statusCode, promoted.body).toBe(200);
    const kem = await loadXWingDraft11();
    for (const account of [owner, peer]) {
      const response = await app.inject({ method: 'GET', url, headers: { 'x-test-user-id': account.accountId } });
      expect(response.statusCode, response.body).toBe(200);
      const task = response.json();
      const envelope = decodeBase64(task.encryptedDataKey);
      expect(openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: account.retiredContent.secretKey })).toBeNull();
      const opened = openEncryptedDataKeyEnvelopeV1({ envelope, recipient: account.currentRecipient, purpose: 'task', kem });
      expect(opened).toEqual(dataKey);
      expect(unbox(task.content.c, opened!)).toEqual(todo);
    }
  });

  it('seals an existing shared Task key for a later member, never for an outsider or a removed member', async () => {
    const owner = await e2eeAccount();
    const early = await e2eeAccount();
    const removed = await e2eeAccount();
    const later = await e2eeAccount();
    const outsider = await e2eeAccount();
    const team = await db.team.create({ data: { name: 'Task audience' } });
    await admit(team.id, owner.id, 'owner');
    await admit(team.id, early.id, 'member');
    await admit(team.id, removed.id, 'member');
    const taskId = crypto.randomUUID();
    const todo = {
      id: taskId,
      title: 'Shared before join',
      done: false,
      createdAt: 1,
      updatedAt: 1,
    };
    await db.userKVStore.create({
      data: {
        accountId: owner.id,
        key: `todo.${taskId}`,
        value: new TextEncoder().encode(
          JSON.stringify({ t: 'encrypted', c: box(todo, accountBoxKey) }),
        ),
      },
    });
    const row = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: owner.id, key: `todo.${taskId}` } }, select: { id: true } });
    const address = { ownerAccountId: owner.id, taskId };
    const ownerClient = client(owner);
    const record = setItemShareAudiencesV1(emptyItemSharesV1('task'), [{ id: buildTaskAddressKeyV1(address),
      audience: { accountIds: [], teamIds: [team.id], groupIds: [] } }]);
    const admissions = (id: string) => admitItemRecipientsV1(record, id);
    const readAdmissions = async () => admissions;
    await ownerClient.share(address, { kind: 'team', teamId: team.id }, 'view', admissions);
    expect((await client(early).read(address)).todo.title).toBe(
      'Shared before join',
    );

    await db.teamMembership.delete({
      where: { teamId_accountId: { teamId: team.id, accountId: removed.id } },
    });
    await admit(team.id, later.id, 'member');
    await expect(client(later).read(address)).rejects.toMatchObject({
      code: 'task_content_unavailable',
    });

    // The Home owes this member a key, but only the owner's own record can admit them.
    const unrecorded: string[] = [];
    await client(owner, unrecorded).prepareOwed(async () => id => admitItemRecipientsV1(null, id), noOwnerRefreshDue);
    expect(unrecorded).toEqual(['GET /v1/tasks/recipients/owed']);

    // The membership-change wake's repair: one owed census page, then one read and one fenced commit for the owed Task.
    const wake: string[] = [];
    await client(owner, wake).prepareOwed(readAdmissions, noOwnerRefreshDue);
    expect(wake).toEqual(['GET /v1/tasks/recipients/owed',
      `GET /v1/tasks/${owner.id}/${taskId}`,
      `POST /v1/tasks/${owner.id}/${taskId}/recipients/commit`]);

    expect((await client(later).read(address)).todo.title).toBe(
      'Shared before join',
    );
    await expect(client(outsider).read(address)).rejects.toMatchObject({
      code: 'task_not_found',
    });
    await expect(client(removed).read(address)).rejects.toMatchObject({
      code: 'task_not_found',
    });
    const recipients = (await db.taskKeyEnvelope.findMany({ where: { taskId: row.id }, select: { recipientAccountId: true } })).map(row => row.recipientAccountId).sort();
    // The removed member's earlier wrap is kept (no retraction); the outsider never gets one.
    expect(recipients).toEqual([early.id, later.id, owner.id, removed.id].sort());
    // Nothing owed: a second wake is exactly one request and commits nothing.
    const before = await db.taskKeyEnvelope.findMany({ where: { taskId: row.id }, orderBy: { recipientAccountId: 'asc' } });
    const idle: string[] = [];
    await client(owner, idle).prepareOwed(readAdmissions, noOwnerRefreshDue);
    expect(idle).toEqual(['GET /v1/tasks/recipients/owed']);
    expect(await db.taskKeyEnvelope.findMany({ where: { taskId: row.id }, orderBy: { recipientAccountId: 'asc' } })).toEqual(before);
    // The owed census is owner-only by query: a member's own wake sees nothing of the owner's Tasks.
    const memberWake: string[] = [];
    await client(later, memberWake).prepareOwed(readAdmissions, noOwnerRefreshDue);
    expect(memberWake).toEqual(['GET /v1/tasks/recipients/owed']);
  });
});
