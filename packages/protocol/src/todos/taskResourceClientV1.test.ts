import { describe, expect, it } from 'vitest';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createAccountKvCipher, openAccountKvJsonRow, type AccountKvEncodedSnapshot } from '../crypto/accountKvCipher.js';
import { admitAccountWritePolicy } from '../crypto/accountScopedCipher.js';
import { ed25519, x25519 } from '@noble/curves/ed25519';
import { bytesToHex } from '@noble/hashes/utils.js';
import { createTaskResourceClientV1, createTaskResourceSessionLinkPortV1, executeInternalTaskAction, executeInternalTaskReorder, type AccountJsonKvCollectionPort, type TaskResourceClientOptionsV1 } from './todoActionOperationsV1.js';
import { TaskResourceMutateRequestV1Schema, TaskResourceV1Schema, TaskAccessGrantSetRequestV1Schema, TaskAccessRecipientCensusResponseV1Schema, TaskRecipientKeyEnvelopeCommitInputV1Schema, buildTaskAddressKeyV1, TaskResourceDeleteRequestV1Schema, TaskResourceContentV1Schema, type TaskResourceV1 } from './taskResourceV1.js';
import { signAccountContentKeyBindingV1 } from '../crypto/accountContentKeyBindingV1.js';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '../crypto/accountPqEnrollment.js';
import { createAccountPqCurrentBindingSigningInput } from '../crypto/accountPqCurrentBinding.js';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '../crypto/keyDerivation.js';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '../crypto/xWingDraft11.js';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { packSessionDataKeyBundle, readSessionDataKeyBundleV0 } from '../crypto/sessionDataKeyBundleV0.js';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { computeContentPublicKeyFingerprint } from '../machines/identity/contentPublicKeyFingerprint.js';
import { applyTodoSessionLinkV1, createTodoItemV1, makeTodoGiveBackTakeKeyV1, updateTodoItemV1, transitionTodoItemV1 } from './todoSessionLinkV1.js';
import { InternalTaskEditInputSchema, InternalTaskListOutputSchema, InternalTaskReadOutputSchema } from '../actions/internalTaskActions.js';
import { createActionExecutor, type ActionExecutorDeps } from '../actions/actionExecutor.js';
import { listOwedResourceRecipientsV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import { ResourceAccessGrantRowV1Schema } from '../teams/resourceGrantAccessV1.js';
import { admitItemRecipientsV1, emptyItemSharesV1, setItemShareAudiencesV1, type ItemShareAudienceV1 } from '../teams/itemShareRecordV1.js';
import { TODO_LABEL_CATALOG_KEY_V1 } from './todoLabelColoursV1.js';
import { projectTaskResourceAskEventV1 } from './taskResourceClientV1.js';

const homeId = 'srv_task-resource';
async function recipient(accountId: string) {
  const recoverySecret = randomBytes(32), signingPublic = ed25519.getPublicKey(recoverySecret);
  const contentPublic = x25519.getPublicKey(randomBytes(32));
  const proof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ accountId, homeId, recoverySecret, randomBytes });
  const row = { recipientAccountId: accountId, signedXWingRecipient: proof, recipientEd25519Pk: proof.binding.ed25519Pk,
    contentKey: { status: 'available' as const, accountSigningPublicKey: bytesToHex(signingPublic),
      contentPublicKey: encodeBase64(contentPublic), contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
        accountSigningSecretKey: new Uint8Array([...recoverySecret, ...signingPublic]), contentPublicKey: contentPublic })) },
    contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(createAccountPqCurrentBindingSigningInput(proof.binding)),
    encryptedDataKey: null, recipientContentPublicKeyFingerprint: null };
  const { signedXWingRecipient: _proof, recipientEd25519Pk: _locator, ...predecessor } = row;
  return { row, predecessor: { ...predecessor, contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(contentPublic) },
    recipient: await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret))) };
}
async function seal(value: unknown, key: Uint8Array): Promise<string> {
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce);
  return encodeBase64(packSessionDataKeyBundle({ version: 0, nonce, ciphertext: Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]), authTag: cipher.getAuthTag() }));
}
async function open(ciphertext: string, key: Uint8Array): Promise<unknown> {
  const parsed = readSessionDataKeyBundleV0(decodeBase64(ciphertext));
  if (parsed.status !== 'ready') throw new Error('Invalid AES bundle');
  const cipher = createDecipheriv('aes-256-gcm', key, parsed.nonce); cipher.setAuthTag(parsed.authTag);
  return JSON.parse(Buffer.concat([cipher.update(parsed.ciphertext), cipher.final()]).toString());
}
function fixture(mode: 'plain' | 'e2ee', enrollment: 'current' | 'predecessor' = 'current', storedExtensions?: object, listExtensions = false) {
  const accounts = mode === 'e2ee' ? Promise.all([recipient('owner'), recipient('peer'), recipient('listed')]) : null;
  const accountKey = randomBytes(32);
  const todo = createTodoItemV1({ id: 'task', title: 'Original', notes: 'Private notes', links: [{ url: 'https://example.com' }] }, 1);
  const storedTodo = { ...todo, ...storedExtensions };
  const writes: { method: string; body: unknown }[] = [];
  const requests: string[] = [];
  const envelopes = new Map<string, string>();
  let row: TaskResourceV1, revoked = false;
  const initialized = (async () => { row = TaskResourceV1Schema.parse({ ownerAccountId: 'owner', taskId: 'task', version: 1,
    content: mode === 'plain' ? { t: 'plain', v: storedTodo } : { t: 'encrypted', c: await seal(storedTodo, accountKey) },
    access: 'owner', encryptionMode: mode, encryptedDataKey: null }); })();
  const options = (accountId: 'owner' | 'peer'): TaskResourceClientOptionsV1 => ({ accountId, readHomeId: () => homeId, requireCurrent: () => {},
    crypto: { randomBytes, seal, open, readOwnXWingPublicKey: async () => (await accounts!)[accountId === 'owner' ? 0 : 1].recipient.publicKey,
      openAccount: async ciphertext => ({ value: await open(ciphertext, accountKey) }), sealAccount: value => seal(value, accountKey),
      openKey: async envelope => openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(envelope), purpose: 'task', kem: await loadXWingDraft11(),
        recipient: (await accounts!)[accountId === 'owner' ? 0 : 1].recipient }) },
    request: async request => {
      await initialized;
      requests.push(`${request.method} ${request.path}`);
      if (accountId === 'peer' && revoked) return { status: 404, body: { error: 'task_not_found' } };
      if (request.path.endsWith('/recipients/commit')) {
        const { recipientKeyEnvelopes } = TaskRecipientKeyEnvelopeCommitInputV1Schema.parse(request.body);
        for (const envelope of recipientKeyEnvelopes) envelopes.set(envelope.recipientAccountId, envelope.encryptedDataKey);
        return { status: 200, body: { appliedRecipientAccountIds: recipientKeyEnvelopes.map(item => item.recipientAccountId), skippedRecipientAccountIds: [] } };
      }
      const census = async () => TaskAccessRecipientCensusResponseV1Schema.parse({
        ownerAccountId: 'owner', taskId: 'task', access: 'owner', encryptionMode: mode,
        dataEncryptionKey: envelopes.get('owner') ?? null, callerDataEncryptionKey: envelopes.get(accountId) ?? null,
        recipients: (await accounts ?? []).map(account => enrollment === 'current' ? account.row : account.predecessor).map(item => ({ ...item, encryptedDataKey: envelopes.get(item.recipientAccountId) ?? null,
          recipientContentPublicKeyFingerprint: envelopes.has(item.recipientAccountId) ? item.contentPublicKeyFingerprint : null })),
      });
      if (request.path.endsWith('/recipients/census')) return { status: 200, body: await census() };
      if (request.path === '/v1/tasks/recipients/owed') {
        const current = await census();
        const recipients = listOwedResourceRecipientsV1(current, { includeOwnerRefresh: true });
        return { status: 200, body: { items: recipients.length ? [{ ...current, recipients }] : [], nextCursor: null } };
      }
      if (request.method === 'PUT' && request.path.endsWith('/grants')) {
        writes.push({ method: request.method, body: request.body });
        const body = TaskAccessGrantSetRequestV1Schema.parse(request.body);
        if (body.promotion) {
          row = { ...row, content: body.promotion.content, version: row.version + 1 };
          for (const envelope of [body.promotion.ownerKeyEnvelope, ...body.promotion.recipientKeyEnvelopes]) envelopes.set(envelope.recipientAccountId, envelope.encryptedDataKey);
        }
        return { status: 200, body: { changed: true } };
      }
      if (request.method === 'DELETE') { revoked = true; return { status: 200, body: { changed: true } }; }
      if (request.method === 'PUT') {
        writes.push({ method: request.method, body: request.body });
        const body = request.body as { expectedVersion: number; content: TaskResourceV1['content'] };
        if (body.expectedVersion !== row.version) return { status: 409, body: { error: 'task_version_conflict' } };
        row = TaskResourceV1Schema.parse({ ...row, version: row.version + 1, content: body.content });
      }
      if (request.path === '/v1/tasks') {
        const task = TaskResourceV1Schema.parse({ ...row, access: accountId === 'owner' ? 'owner' : 'edit',
          encryptedDataKey: envelopes.get(accountId) ?? null });
        const extension = listExtensions ? { displayHint: 'inbox' } : {};
        return { status: 200, body: { ...extension, tasks: [{ ...task, ...extension }] } };
      }
      return { status: 200, body: TaskResourceV1Schema.parse({ ...row, access: accountId === 'owner' ? 'owner' : 'edit', encryptedDataKey: envelopes.get(accountId) ?? null }) };
    },
  });
  return { options, writes, requests, envelopes, todo, getRow: async () => { await initialized; return row; } };
}

it('opens Inbox Tasks when the list and its rows contain extra fields', async () => {
  const { options, todo } = fixture('plain', 'current', undefined, true);
  await expect(createTaskResourceClientV1(options('owner')).list()).resolves.toMatchObject({
    tasks: [{ todo, resource: { taskId: 'task' } }], unavailableTasks: [],
  });
});

const nobody: ItemShareAudienceV1 = { accountIds: [], teamIds: [], groupIds: [] };
/** What the owner recorded for one Task, as the press step and the App's repair hand it over. */
const chosen = (audience: Partial<ItemShareAudienceV1> = { accountIds: ['peer'] }, address = { ownerAccountId: 'owner', taskId: 'task' }) => {
  const record = setItemShareAudiencesV1(emptyItemSharesV1('task'), [{ id: buildTaskAddressKeyV1(address), audience: { ...nobody, ...audience } }]);
  return (id: string) => admitItemRecipientsV1(record, id);
};

const newerFields = {
  futureTask: { by: 'newer App' },
  links: [{ url: 'https://example.com', futureLabel: 'newer reference' }],
};

async function exerciseStoredTaskEdits(
  mutate: (actionId: 'tasks.internal.edit' | 'tasks.internal.transition', input: object) => ReturnType<typeof executeInternalTaskAction>,
  readStored: () => Promise<unknown>,
) {
  const expectStored = async (changed: object) => {
    const value = await readStored();
    expect(value).toMatchObject({ ...newerFields, ...changed });
    expect(value).not.toHaveProperty('notes');
    return value;
  };
  const title = 'Edited by older App';
  const edited = await mutate('tasks.internal.edit', { fields: { title, notes: null } });
  expect(edited).toMatchObject({ status: 'applied', todo: { title, links: [{ url: 'https://example.com' }] } });
  expect(edited).not.toHaveProperty('todo.futureTask');
  expect(edited).not.toHaveProperty('todo.links.0.futureLabel');
  await expectStored({ title });

  for (const state of ['completed', 'unstarted'] as const) {
    expect(await mutate('tasks.internal.transition', { state })).toMatchObject({ status: 'applied', todo: { state } });
    await expectStored({ state, done: state === 'completed' });
  }

  const attemptBinding = { sessionId: 'worker' };
  const takeKey = makeTodoGiveBackTakeKeyV1('test-press');
  const taken = await mutate('tasks.internal.transition', { state: 'started', claim: { kind: 'take', attemptBinding, takeKey } });
  expect(taken).toMatchObject({ status: 'applied', beforeTake: { takeKey, state: 'unstarted' }, todo: { state: 'started' } });
  if (!('beforeTake' in taken)) throw new Error('Take did not return the give-back facts');
  await expectStored({ state: 'started', attemptBinding });

  expect(await mutate('tasks.internal.transition', { state: 'unstarted', claim: {
    kind: 'release', attemptBinding, beforeTake: taken.beforeTake,
  } })).toMatchObject({ status: 'applied', todo: { state: 'unstarted' } });
  const returned = await expectStored({ state: 'unstarted' });
  expect(returned).not.toHaveProperty('attemptBinding');
  expect(returned).not.toHaveProperty('takeReceipt');
}

describe('resource-aware task operations', () => {
  it('names the superseded recipient only when the moved Ask carries a Review', () => {
    expect(projectTaskResourceAskEventV1(
      { to: 'old-recipient', by: 'owner', at: 1 },
      { to: 'new-recipient', by: 'owner', at: 2 },
    )).toEqual({ kind: 'asked', accountId: 'new-recipient' });
    expect(projectTaskResourceAskEventV1(
      { to: 'old-recipient', by: 'owner', at: 1 },
      { to: 'new-recipient', by: 'owner', at: 2,
        reviewHandover: { reviewId: 'review-1', roundOrdinal: 1 } },
    )).toEqual({ kind: 'asked', accountId: 'new-recipient', reviewId: 'review-1', replacesAccountId: 'old-recipient' });
  });
  it.each(['plain', 'e2ee'] as const)('preserves stored fields and redacts inherited pauses when deleting a %s phase', async mode => {
    const ownerAccountId = 'owner';
    const [owner, peer] = await Promise.all([recipient(ownerAccountId), recipient('peer')]);
    const kem = await loadXWingDraft11();
    const accountKey = randomBytes(32);
    const childKey = randomBytes(32);
    const wrap = (recipientPublicKey: Uint8Array) => encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'task', suite: 'other', kem, dataKey: childKey, recipientPublicKey, randomBytes,
    }));
    const peerEnvelope = wrap(peer.recipient.publicKey);
    const hold = { at: 1, by: { kind: 'session' as const, sessionId: 'private-session' }, reason: 'Private reason' };
    const task = (id: string, parentId?: string) => createTodoItemV1({ id, title: id, parentId }, 1);
    const ownExtension = { futureField: { label: 'Owner only' } };
    const sharedExtension = { futureField: { label: 'Visible to peer' } };
    const rows = new Map<string, TaskResourceV1>();
    for (const [id, todo] of [['phase', { ...task('phase'), hold, blockedBy: ['private-blocker'], group: true }],
      ['private-blocker', task('private-blocker')], ['child', { ...task('child', 'phase'), ...sharedExtension }],
      ['own-child', { ...task('own-child', 'phase'), ...ownExtension }]] as const) {
      rows.set(id, { taskId: id, ownerAccountId, version: 0, encryptionMode: mode, access: 'owner',
        encryptedDataKey: mode === 'e2ee' && id === 'child' ? wrap(owner.recipient.publicKey) : null,
        content: mode === 'plain' ? { t: 'plain', v: todo }
          : id === 'child' ? { t: 'encrypted', k: 'task', c: await seal(todo, childKey) }
            : { t: 'encrypted', c: await seal(todo, accountKey) } });
    }
    const run = (isOwner: boolean, actionId: Parameters<typeof executeInternalTaskAction>[0]['actionId'], input: unknown,
      claimant?: { sessionId: string }) => {
      const accountId = isOwner ? ownerAccountId : 'peer';
      const visible = (row: TaskResourceV1) => isOwner ? row
        : { ...row, access: 'view' as const, encryptedDataKey: mode === 'e2ee' ? peerEnvelope : null };
      return executeInternalTaskAction({
        actionId, input, claimant, scope: { serverId: homeId, accountId }, requireCurrent() {}, createId: () => 'unused',
        port: { read: async () => ({ value: null, version: -1 }), async list() { throw new Error('Unexpected KV list'); },
          async mutate() { throw new Error('Unexpected KV mutation'); } },
        resources: { accountId, requireCurrent() {}, crypto: {
          randomBytes, seal, open,
          openAccount: async c => ({ value: await open(c, isOwner ? accountKey : randomBytes(32)) }),
          sealAccount: value => seal(value, accountKey),
          openKey: async envelope => openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(envelope), purpose: 'task', kem,
            recipient: (isOwner ? owner : peer).recipient }),
        }, request: async request => {
          if (isOwner && request.method === 'DELETE') {
            for (const change of TaskResourceDeleteRequestV1Schema.parse(request.body).changes) {
              const row = rows.get(change.taskId)!;
              rows.set(change.taskId, { ...row, version: row.version + 1, content: change.content });
            }
            rows.delete('phase');
            return { status: 200, body: { deleted: true } };
          }
          if (request.path.startsWith('/v1/tasks?') || request.path === '/v1/tasks') {
            const query = new URL(request.path, 'https://tasks.example').searchParams.get('selection');
            const selection: { tasks?: { taskId: string }[] } = query ? JSON.parse(query) : {};
            const tasks = [...rows.values()].filter(row => (isOwner || row.taskId === 'child')
              && (!selection.tasks || selection.tasks.some(address => address.taskId === row.taskId))).map(visible);
            return { status: 200, body: { tasks, selectionApplied: true } };
          }
          const id = request.path.split('/').at(-1)!;
          const row = rows.get(id);
          if (!row || (!isOwner && id !== 'child')) return { status: 404, body: { error: 'task_not_found' } };
          if (request.method === 'PUT') {
            const content = TaskResourceContentV1Schema.parse((request.body as { content: unknown }).content);
            const saved = { ...row, version: row.version + 1, content };
            rows.set(id, saved);
            return { status: 200, body: saved };
          }
          return { status: 200, body: visible(row) };
        } },
      });
    };
    const readChild = () => run(false, 'tasks.internal.read', { ownerAccountId, taskId: 'child' });
    const peerKey = await openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(peerEnvelope), purpose: 'task', kem,
      recipient: peer.recipient });
    const absent = await run(false, 'tasks.internal.read', { ownerAccountId, taskId: 'missing' });
    expect(absent).toEqual({ status: 'refused', reason: 'task_not_found' });
    expect(await run(false, 'tasks.internal.read', { ownerAccountId, taskId: 'phase' })).toEqual(absent);
    expect(await run(false, 'tasks.internal.read', {
      ownerAccountId, taskId: 'phase', preview: { kind: 'delete' },
    })).toEqual(absent);
    expect(await run(true, 'tasks.internal.delete', { taskId: 'phase' }, { sessionId: hold.by.sessionId }))
      .toMatchObject({ status: 'deleted' });
    expect(await readChild()).toMatchObject({ status: 'applied', todo: { readiness: { reason: 'on_hold', taskId: 'child' } } });
    expect(await run(true, 'tasks.internal.read', { taskId: 'own-child' })).toMatchObject({
      status: 'applied', todo: { readiness: { reason: 'on_hold', taskId: 'own-child' } },
    });
    if (!peerKey) throw new Error('Invalid child recipient key');
    const reopenStored = async (id: string, key: Uint8Array) => {
      const content = rows.get(id)!.content;
      return content.t === 'plain' ? content.v : await open(content.c, key);
    };
    const inherited = { at: expect.any(Number), by: { kind: 'person', accountId: ownerAccountId } };
    const reopened = [await reopenStored('own-child', accountKey), await reopenStored('child', peerKey)];
    for (const stored of reopened) {
      expect(stored).not.toHaveProperty('parentId');
      expect.soft(stored).toHaveProperty('hold', inherited);
      expect(stored).not.toHaveProperty('hold.at', hold.at);
    }
    expect.soft(reopened).toMatchObject([ownExtension, sharedExtension]);
    expect(await run(true, 'tasks.internal.edit', { taskId: 'child', expectedVersion: 1, fields: { hold: null } })).toMatchObject({ status: 'applied' });
    expect(await readChild()).toMatchObject({ status: 'applied', todo: { readiness: { ready: false, reason: 'blocker_unreadable' } } });
  });

  it('reports an admitted encrypted row without its content only on the exact read', async () => {
    const state = fixture('e2ee');
    const address = { ownerAccountId: 'owner', taskId: 'task' };
    const options = state.options('owner');
    const exactOptions: TaskResourceClientOptionsV1 = { ...options, contentKeyWithheld: true, crypto: {
      ...options.crypto, openAccount: async () => { throw Object.assign(new Error('No local key'), { code: 'resource_encryption_material_unavailable' }); },
    } };
    const withoutKey = createTaskResourceClientV1(exactOptions);
    await expect(withoutKey.readExact(address)).resolves.toEqual({
      kind: 'present_content_withheld', address, reason: 'resource_encryption_material_unavailable',
    });
    await expect(withoutKey.list()).resolves.toMatchObject({
      tasks: [], unavailableTasks: [{ ...address, reason: 'resource_encryption_material_unavailable' }],
    });
    await expect(withoutKey.readExact({ ...address, taskId: 'another-task' })).rejects.toMatchObject({ code: 'task_content_invalid' });
    for (const [status, error] of [[404, 'task_not_found'], [403, 'task_access_forbidden']] as const) {
      const refusal = createTaskResourceClientV1({ ...exactOptions, request: async () => ({ status, body: { error } }) });
      await expect(refusal.readExact(address)).rejects.toMatchObject({ code: error });
    }
  });

  it('gives a Task key to the people the owner chose, not to an Account that only the Home lists', async () => {
    const state = fixture('e2ee'), owner = createTaskResourceClientV1(state.options('owner'));
    const address = { ownerAccountId: 'owner', taskId: 'task' };
    const pass = async (admissions: ReturnType<typeof chosen>) => {
      const from = state.requests.length;
      let recordReads = 0;
      await owner.prepareOwed(async () => { recordReads++; return admissions; }, () => { throw new Error('No owner refresh is due'); });
      return { requests: state.requests.slice(from), recordReads };
    };
    await owner.share(address, { kind: 'account', accountId: 'peer' }, 'view', chosen());
    expect([...state.envelopes.keys()].sort()).toEqual(['owner', 'peer']);
    await owner.share(address, { kind: 'account', accountId: 'peer' }, 'edit', chosen());
    await owner.prepare(address, chosen());
    // Somebody waits whom nobody chose: the record says so before the Task is opened.
    expect(await pass(chosen())).toEqual({ requests: ['GET /v1/tasks/recipients/owed'], recordReads: 1 });
    // The same Task id with another owner is another Task.
    expect(await pass(chosen({ teamIds: ['team'] }, { ownerAccountId: 'peer', taskId: 'task' }))).toMatchObject({ requests: ['GET /v1/tasks/recipients/owed'] });
    expect([...state.envelopes.keys()].sort()).toEqual(['owner', 'peer']);
    // A named Team brings whoever the Home counts among its members.
    expect(await pass(chosen({ teamIds: ['team'] }))).toEqual({ recordReads: 1,
      requests: ['GET /v1/tasks/recipients/owed', 'GET /v1/tasks/owner/task', 'POST /v1/tasks/owner/task/recipients/commit'] });
    expect([...state.envelopes.keys()].sort()).toEqual(['listed', 'owner', 'peer']);
    expect(await pass(chosen())).toEqual({ requests: ['GET /v1/tasks/recipients/owed'], recordReads: 0 });
  });

  it('delivers no key of a Task that the Home put in the place of another one', async () => {
    const state = fixture('e2ee'), options = state.options('owner');
    const address = { ownerAccountId: 'owner', taskId: 'task' };
    await createTaskResourceClientV1(options).share(address, { kind: 'account', accountId: 'peer' }, 'view', chosen());
    const row = await state.getRow();
    if (row.content.t !== 'encrypted') throw new Error('Expected the promoted Task');
    const dataKey = (await options.crypto.openKey(state.envelopes.get('owner')!))!;
    const other = await seal({ ...state.todo, id: 'private-task' }, dataKey);
    const client = createTaskResourceClientV1({ ...options, request: async request => {
      const response = await options.request(request);
      return request.method === 'GET' && request.path === '/v1/tasks/owner/task'
        ? { status: 200, body: { ...row, encryptedDataKey: state.envelopes.get('owner'), content: { t: 'encrypted', k: 'task', c: other } } } : response;
    } });
    const team = chosen({ teamIds: ['team'] });
    await expect(client.prepareOwed(async () => team, () => {})).rejects.toMatchObject({ code: 'task_content_invalid' });
    await expect(client.prepare(address, team)).rejects.toMatchObject({ code: 'task_content_invalid' });
    await expect(client.share(address, { kind: 'team', teamId: 'team' }, 'view', team)).rejects.toMatchObject({ code: 'task_content_invalid' });
    expect([...state.envelopes.keys()].sort()).toEqual(['owner', 'peer']);
  });

  it('keeps newer content when preparing a Task for a comment thread without granting another Account a key', async () => {
    const extension = { futureDiscussion: { id: 'thread-newer' } };
    const state = fixture('e2ee', 'current', extension);
    const options = state.options('owner');
    const owner = createTaskResourceClientV1(options);
    const { promotion } = await owner.preparePromotion(await owner.read({ ownerAccountId: 'owner', taskId: 'task' }));
    expect(promotion.ownerKeyEnvelope.recipientAccountId).toBe('owner');
    expect(promotion.recipientKeyEnvelopes).toEqual([]);
    const taskKey = await options.crypto.openKey(promotion.ownerKeyEnvelope.encryptedDataKey);
    if (!taskKey) throw new Error('Expected the owner to open the promoted Task');
    expect(await options.crypto.open(promotion.content.c, taskKey)).toMatchObject(extension);
  });

  it('seals and sends nothing when the Home names a key for the owner that this device does not hold', async () => {
    const state = fixture('e2ee'), options = state.options('owner'), other = await recipient('owner');
    const client = createTaskResourceClientV1({ ...options, request: async request => {
      const response = await options.request(request);
      if (!request.path.endsWith('/recipients/census')) return response;
      const census = TaskAccessRecipientCensusResponseV1Schema.parse(response.body);
      return { ...response, body: { ...census, recipients: census.recipients.map(row => row.recipientAccountId === 'owner' ? other.row : row) } };
    } });
    const address = { ownerAccountId: 'owner', taskId: 'task' };
    await expect(client.share(address, { kind: 'account', accountId: 'peer' }, 'view', chosen()))
      .rejects.toMatchObject({ code: 'recipient_key_unavailable', outcome: 'refused' });
    expect(state.writes).toEqual([]);
    await expect(client.preparePromotion(await client.read(address))).rejects.toMatchObject({ code: 'recipient_key_unavailable' });
  });

  it('refuses Task promotion when the owner census only has a predecessor recipient', async () => {
    const state = fixture('e2ee', 'predecessor');
    const client = createTaskResourceClientV1(state.options('owner'));
    const address = { ownerAccountId: 'owner', taskId: 'task' };
    await expect(client.read(address)).resolves.toMatchObject({ todo: state.todo, dataKey: null });
    await expect(client.share(address, { kind: 'account', accountId: 'peer' }, 'view', chosen()))
      .rejects.toMatchObject({ code: 'recipient_key_unavailable', outcome: 'refused' });
    expect(state.writes).toEqual([]);
  });

  it.each([false, true])('preserves Task grant readiness and owner display through one HTTP read and the real Action (metadata=%s)', async metadata => {
    const state = fixture('plain'), requests: { method: string; path: string }[] = [];
    const readiness = { readyCount: 2, pendingCount: 1,
      unavailableCounts: { plain_account: 1, encryption_setup_required: 1, encryption_inconsistent: 1 } };
    const grant = { principal: { kind: 'team', teamId: 'team' }, accessLevel: 'edit',
      createdByAccountId: 'owner', createdAt: 1, display: { name: 'Current team' }, ...(metadata ? { readiness } : {}) };
    const roster = { ownerAccountId: 'owner', taskId: 'task', access: 'admin', grants: [grant],
      ...(metadata ? { ownerDisplayName: 'Current owner' } : {}) };
    expect(ResourceAccessGrantRowV1Schema.parse(grant)).toEqual(grant);
    const deps = { internalTaskAction: async ({ actionId, input }) => executeInternalTaskAction({
      actionId, input, scope: { serverId: 'home', accountId: 'peer' }, requireCurrent: () => {}, createId: () => 'unused',
      resources: { ...state.options('peer'), request: async request => {
        requests.push({ method: request.method, path: request.path });
        return { status: 200, body: roster };
      } }, port: {
        read: async () => { throw new Error('Grant roster cannot open Task content'); },
        list: async () => { throw new Error('Grant roster cannot open an inventory'); },
        mutate: async () => { throw new Error('Grant roster cannot mutate'); },
      },
    }) } satisfies Partial<ActionExecutorDeps>;
    const result = await createActionExecutor(deps as ActionExecutorDeps).execute('tasks.internal.grants',
      { ownerAccountId: 'owner', taskId: 'task' }, { surface: 'agent', authority: 'account_automation', serverId: 'home' });
    expect(result).toEqual({ ok: true, result: { status: 'access', ...roster } });
    expect(requests).toEqual([{ method: 'GET', path: '/v1/tasks/owner/task/grants' }]);
  });
  it.each([undefined, null, 'Current owner'])('projects only observed Task owner display without storing it (display=%s)', async ownerDisplayName => {
    const state = fixture('plain'), row = await state.getRow();
    const requests: string[] = [];
    const result = await executeInternalTaskAction({ actionId: 'tasks.internal.read', input: { ownerAccountId: 'owner', taskId: 'task' },
      scope: { serverId: 'home', accountId: 'peer' }, requireCurrent: () => {}, createId: () => 'unused',
      resources: { ...state.options('peer'), request: async request => {
        requests.push(request.path);
        return { status: 200, body: { ...row, access: 'view', sharedByName: true,
          content: { t: 'plain', v: { ...state.todo, ownerDisplayName: 'Forged content owner' } },
          ...(ownerDisplayName === undefined ? {} : { ownerDisplayName }) } };
      } }, port: {
        read: async key => {
          if (key === TODO_LABEL_CATALOG_KEY_V1) return { value: null, version: -1 };
          throw new Error('Shared read cannot open private task rows');
        }, list: async () => [],
        mutate: async () => { throw new Error('Read cannot write'); },
      } });
    const { creationIntent: _ownersOnly, ...visible } = state.todo;
    expect(InternalTaskReadOutputSchema.parse(result)).toEqual({ status: 'applied', scope: { serverId: 'home', accountId: 'peer' }, todo: {
      ...visible, version: row.version, state: 'unstarted', ownerAccountId: 'owner', access: 'view', sharedByName: true, labelColors: [], readiness: { ready: true },
      ...(ownerDisplayName === undefined ? {} : { ownerDisplayName }),
    } });
    expect(requests).toEqual(['/v1/tasks/owner/task']);
    expect(state.todo).not.toHaveProperty('ownerDisplayName');
  });
  it.each([undefined, 'backlog', 'unstarted', 'started', 'completed', 'canceled'] as const)('preserves initial state, creation attribution and owner-relative parents in one create (%s)', async state => {
    const scope = { serverId: 'home', accountId: 'viewer' };
    const source = { pluginId: 'happier.triage', localId: 'internal' };
    const parent = { source, kindId: 'task', collisionScope: 'account:viewer', entryId: 'parent' };
    const rows = new Map<string, { value: unknown; version: number }>();
    let creating = true;
    const port = { read: async (key: string) => rows.get(key) ?? { value: null, version: -1 },
      list: async () => {
        if (creating) throw new Error('A new Task cannot open unrelated Task bodies');
        return [...rows].map(([key, row]) => ({ key, ...row }));
      },
      mutate: async (mutations: readonly { key: string; value: unknown; version: number }[]) => {
        for (const row of mutations) rows.set(row.key, { value: row.value, version: row.version + 1 });
        return { success: true as const, results: mutations.map(row => ({ key: row.key, version: row.version + 1 })) };
      } };
    const host = { scope, port, requireCurrent: () => {}, createId: () => 'created' };
    const done = state === 'completed' || state === 'canceled';
    expect(await executeInternalTaskAction({ ...host, actionId: 'tasks.internal.create', input: {
      fields: { title: 'Explicit author', owner: 'peer', createdBy: 'original-author', parentId: parent, ...(state === undefined ? {} : { state }) },
    } })).toMatchObject({ status: 'applied', scope, todo: { createdBy: 'original-author', parentId: 'parent', state: state ?? 'unstarted', done,
      ...(done ? { completedAt: expect.any(Number) } : {}) } });
    expect(rows.get('todo.created')?.value).toMatchObject({ owner: 'peer' });
    expect(rows.get('todo.created')?.value).not.toHaveProperty('ask');
    expect(rows.get('todo.index')?.value).toEqual({ undoneOrder: done ? [] : ['created'], completedOrder: done ? ['created'] : [] });
    creating = false;
    const stored = rows.get('todo.created');
    const edited = await executeInternalTaskAction({ ...host, actionId: 'tasks.internal.edit', input: {
      ownerAccountId: scope.accountId, taskId: 'created', fields: { parentId: { ...parent, collisionScope: 'personal' }, blockedBy: [parent] },
    } });
    if (done || state === 'started') {
      // Work that has begun takes no new condition.
      expect(edited).toEqual({ status: 'refused', reason: 'task_blocker_added_after_start' });
      expect(rows.get('todo.created')).toEqual(stored);
      return;
    }
    expect(edited).toMatchObject({ status: 'applied', scope, todo: { createdBy: 'original-author', parentId: 'parent', blockedBy: ['parent'] } });
    expect(rows.get('todo.created')?.value).toMatchObject({ parentId: 'parent', blockedBy: ['parent'], createdBy: 'original-author' });
  });
  it('uses authenticated write scope and normalizes owner-relative relations without opening an inventory', async () => {
    const state = fixture('plain'), scope = { serverId: 'home', accountId: 'peer' };
    const source = { pluginId: 'happier.triage', localId: 'internal' };
    const ref = (collisionScope: string, entryId: string) => ({ source, kindId: 'task', collisionScope, entryId });
    const run = (input: unknown) => executeInternalTaskAction({ actionId: 'tasks.internal.edit', input, scope,
      resources: state.options('peer'), requireCurrent: () => {}, createId: () => 'new', port: {
        read: async () => { throw new Error('A shared edit cannot open private Account rows'); },
        list: async () => { throw new Error('An addressed write cannot open an inventory'); },
        mutate: async () => { throw new Error('A shared edit cannot write the viewer Account'); },
      } });
    const edited = await run({ ownerAccountId: 'owner', taskId: 'task', fields: { title: 'Shared edit',
      parentId: ref('account:owner', 'parent'), blockedBy: [ref('personal', 'mine'), ref('account:owner', 'peer')] } });
    const saved = { title: 'Shared edit', blockedBy: [ref('account:peer', 'mine'), 'peer'] };
    expect(edited).toMatchObject({ status: 'applied', scope, todo: { ownerAccountId: 'owner', ...saved } });
    // The peer can't open the parent, so the answer leaves it out; the Task itself keeps it.
    expect(edited).not.toHaveProperty('todo.parentId');
    expect(state.writes[0]?.body).toMatchObject({ content: { t: 'plain', v: { ...saved, parentId: 'parent' } } });
    expect(await run({ ownerAccountId: 'owner', taskId: 'task', fields: { parentId: ref('personal', 'mine') } }))
      .toEqual({ status: 'refused', reason: 'unsupportedField' });
    expect(await run({ scope: { ...scope, accountId: 'other' }, ownerAccountId: 'owner', taskId: 'task', fields: { title: 'Wrong Account' } }))
      .toEqual({ status: 'refused', reason: 'task_scope_mismatch' });
    expect(state.writes).toHaveLength(1);
  });
  it('isolates unreadable shared E2EE content without swallowing Account withdrawal', async () => {
    const state = fixture('e2ee'), options = state.options('owner');
    const owner = createTaskResourceClientV1(options);
    await owner.share({ ownerAccountId: 'owner', taskId: 'task' }, { kind: 'account', accountId: 'peer' }, 'edit', chosen());
    const good = await owner.read({ ownerAccountId: 'owner', taskId: 'task' });
    const bad = TaskResourceV1Schema.parse({ ...good.resource, ownerAccountId: 'foreign', taskId: 'bad', access: 'view',
      content: { t: 'encrypted', k: 'task', c: 'unreadable-ciphertext' } });
    let current = true, withdrawOnOpen = false;
    const client = createTaskResourceClientV1({ ...options,
      requireCurrent: () => { if (!current) throw new Error('account_currentness_unavailable'); },
      request: async () => ({ status: 200, body: { tasks: [good.resource, bad], unavailableTasks: [
        { ownerAccountId: 'team-owner', taskId: 'pending', error: 'task_content_unavailable', reason: 'recipient_key_pending' },
      ] } }),
      crypto: { ...options.crypto, open: async (ciphertext, key) => {
        try { return await options.crypto.open(ciphertext, key); }
        finally { if (withdrawOnOpen) current = false; }
      } },
    });
    expect(await client.list()).toEqual({ tasks: [good], unavailableTasks: [
      { ownerAccountId: 'team-owner', taskId: 'pending', error: 'task_content_unavailable', reason: 'recipient_key_pending' },
      { ownerAccountId: 'foreign', taskId: 'bad', error: 'task_content_unavailable', reason: 'task_content_invalid' },
    ] });
    withdrawOnOpen = true;
    await expect(client.list()).rejects.toThrow('account_currentness_unavailable');
  });

  it.each(['plain', 'e2ee'] as const)('stores and clears how to test a %s Task through the existing edit grant', async mode => {
    const state = fixture(mode);
    const address = { ownerAccountId: 'owner', taskId: 'task' };
    const owner = createTaskResourceClientV1(state.options('owner'));
    await owner.share(address, { kind: 'account', accountId: 'peer' }, 'edit', chosen());
    const resources = state.options('peer');
    const edit = async (howTested: string) => executeInternalTaskAction({
      actionId: 'tasks.internal.edit',
      input: { ...address, expectedVersion: (await owner.read(address)).resource.version, fields: { howTested } },
      scope: { serverId: 'home', accountId: 'peer' }, resources, requireCurrent: () => {}, createId: () => 'unused',
      port: { read: async () => ({ value: null, version: -1 }), list: async () => [],
        mutate: async () => { throw new Error('Versioned edits use the resource'); } },
    });
    const check = 'Pay with a test card and open the resulting order.';
    expect(await edit(`  ${check}  `)).toMatchObject({ status: 'applied' });
    expect((await owner.read(address)).todo).toMatchObject({ notes: 'Private notes', howTested: check });
    if (mode === 'e2ee') {
      expect((await state.getRow()).content).toMatchObject({ t: 'encrypted' });
      expect(JSON.stringify(state.writes)).not.toContain(check);
    } else {
      expect((await state.getRow()).content).toMatchObject({ t: 'plain', v: { howTested: check } });
    }
    expect(await edit(' \n ')).toMatchObject({ status: 'applied' });
    const reopened = await owner.read(address);
    expect(reopened.todo).toMatchObject({ notes: 'Private notes' });
    expect(reopened.storedTodo).not.toHaveProperty('howTested');
  });

  it.each(['plain', 'e2ee'] as const)('keeps newer fields through real edits of a shared %s Task', async mode => {
    const state = fixture(mode, 'current', newerFields);
    const resources = state.options('peer');
    const address = { ownerAccountId: 'owner', taskId: 'task' };
    const owner = createTaskResourceClientV1(state.options('owner'));
    const peer = createTaskResourceClientV1(resources);
    await owner.share(address, { kind: 'account', accountId: 'peer' }, 'edit', chosen());
    const readStored = async () => {
      const current = await peer.read(address);
      const content = current.resource.content;
      if (mode === 'plain' && content.t === 'plain') return content.v;
      if (mode === 'e2ee' && content.t === 'encrypted' && 'k' in content && current.dataKey) {
        expect(Object.keys(content).sort()).toEqual(['c', 'k', 't']);
        return resources.crypto.open(content.c, current.dataKey);
      }
      throw new Error('Expected the shared Task in its stored encryption mode');
    };
    expect(await readStored()).toMatchObject(newerFields);
    const ownerScope = { serverId: homeId, accountId: 'owner' };
    await applyTodoSessionLinkV1({ taskId: 'task', scope: ownerScope, session: { ...ownerScope, sessionId: 'link' } },
      createTaskResourceSessionLinkPortV1(owner, address), { requireCurrent: () => {} });
    expect(await readStored()).toMatchObject({ ...newerFields, linkedSessions: expect.any(Object) });

    await exerciseStoredTaskEdits(async (actionId, input) => executeInternalTaskAction({
      actionId, input: { ...address, ...input, expectedVersion: (await peer.read(address)).resource.version },
      scope: { serverId: homeId, accountId: 'peer' }, resources, requireCurrent: () => {}, createId: () => 'unused',
      port: { read: async () => ({ value: null, version: -1 }), list: async () => [],
        mutate: async () => { throw new Error('Peer edits use the resource'); } },
    }), readStored);
    if (mode === 'e2ee') expect(JSON.stringify(state.writes)).not.toContain('futureTask');
  });

  it.each(['plain', 'e2ee'] as const)('keeps newer fields through real edits of a personal %s Task and index', async mode => {
    const cipher = createAccountKvCipher({
      mode, material: mode === 'e2ee' ? { type: 'contentRoot', contentRoot: randomBytes(32) } : null,
      writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: 1 }),
      dataKeyCipher: () => { throw new Error('This fixture uses current Account KV bytes'); },
    });
    const futureIndex = { privateIndexNote: 'newer ordering metadata' };
    const rows = new Map<string, AccountKvEncodedSnapshot>([
      ['todo.task', { version: 0, value: await cipher.seal({
        ...createTodoItemV1({ id: 'task', title: 'Original', notes: 'Clear these notes' }, 1), ...newerFields,
      }) }],
      ['todo.index', { version: 0, value: await cipher.seal({ undoneOrder: ['task'], completedOrder: [], futureIndex }) }],
    ]);
    const requireCurrent = () => {};
    const read = (key: string) => openAccountKvJsonRow({
      row: rows.get(key) ?? { value: null, version: -1 }, cipher, requireCurrent,
    });
    const port: AccountJsonKvCollectionPort = {
      read,
      list: async () => Promise.all([...rows.keys()].map(async key => ({ key, ...await read(key) }))),
      mutate: async mutations => {
        const stale = mutations.filter(({ key, version }) => (rows.get(key)?.version ?? -1) !== version);
        if (stale.length) return { success: false, errors: await Promise.all(stale.map(async ({ key }) => ({ key, ...await read(key) }))) };
        const results = [];
        for (const { key, version, value } of mutations) {
          rows.set(key, { value: await cipher.seal(value), version: version + 1 });
          results.push({ key, version: version + 1 });
        }
        return { success: true, results };
      },
    };
    await exerciseStoredTaskEdits((actionId, input) => executeInternalTaskAction({
      actionId, input: { taskId: 'task', ...input, expectedVersion: rows.get('todo.task')!.version },
      scope: { serverId: homeId, accountId: 'owner' }, port, requireCurrent, createId: () => 'unused',
    }), async () => (await read('todo.task')).value);
    expect(await read('todo.index')).toMatchObject({
      version: 2, value: { undoneOrder: ['task'], completedOrder: [], futureIndex },
    });
    if (mode === 'e2ee') {
      for (const [key, row] of rows) {
        const envelope: unknown = JSON.parse(new TextDecoder().decode(decodeBase64(row.value!)));
        expect(envelope).toEqual({ t: 'encrypted', c: expect.any(String) });
        expect(JSON.stringify(envelope)).not.toContain(key === 'todo.task' ? 'futureTask' : 'futureIndex');
      }
    }
  });

  const linkA = { url: 'https://example.com' };
  const linkB = { url: 'https://example.org' };
  const newerA = { ...linkA, futureLabel: 'first' };
  const newerB = { ...linkB, futureLabel: 'second' };
  const duplicateA = { ...linkA, futureLabel: 'duplicate' };
  const editedA = { ...linkA, title: 'Edited title' };
  it.each([
    { edit: 'appends a link', stored: [newerA], edited: [linkA, linkB], saved: [newerA, linkB] },
    { edit: 'removes a link', stored: [newerA, newerB], edited: [linkB], saved: [newerB] },
    { edit: 'reorders links', stored: [newerA, newerB], edited: [linkB, linkA], saved: [newerB, newerA] },
    { edit: 'keeps equal links', stored: [newerA, newerB, duplicateA], edited: [linkA, linkA, linkA], saved: [newerA, duplicateA, linkA] },
    { edit: 'changes one link', stored: [newerA, newerB], edited: [editedA, linkB], saved: [editedA, newerB] },
  ])('keeps extensions on matching links when an older editor $edit', async ({ stored, edited, saved }) => {
    const state = fixture('plain', 'current', { links: stored });
    const address = { ownerAccountId: 'owner', taskId: 'task' };
    const options = state.options('owner');
    const result = await executeInternalTaskAction({ actionId: 'tasks.internal.edit',
      input: { taskId: 'task', expectedVersion: 1, fields: { links: edited } },
      scope: { serverId: 'home', accountId: 'owner' }, resources: options, requireCurrent: () => {}, createId: () => 'unused',
      port: { read: async () => ({ value: null, version: -1 }), list: async () => [],
        mutate: async () => { throw new Error('Versioned edits use the resource'); } } });
    expect(result).toMatchObject({ status: 'applied', todo: { links: edited } });
    const reopened = await createTaskResourceClientV1(options).read(address);
    expect(reopened.resource.content).toMatchObject({ t: 'plain' });
    if (reopened.resource.content.t !== 'plain') throw new Error('Expected the Plain Task');
    expect(reopened.storedTodo).toHaveProperty('links', saved);
  });

  it('merges a Session link after a CAS conflict against the newer raw Task', async () => {
    const state = fixture('plain', 'current', { futureDiscussion: { id: 'old-thread' } });
    const address = { ownerAccountId: 'owner', taskId: 'task' };
    const options = state.options('owner');
    let inserted = false;
    const client = createTaskResourceClientV1({ ...options, request: async request => {
      if (request.method === 'PUT' && !inserted) {
        inserted = true;
        await options.request({ ...request, body: { expectedVersion: 1, content: {
          t: 'plain', v: { ...state.todo, title: 'Concurrent title', futureDiscussion: { id: 'new-thread' } },
        } } });
      }
      return options.request(request);
    } });
    const scope = { serverId: 'home', accountId: 'owner' };
    const session = { ...scope, sessionId: 'worker' };
    await applyTodoSessionLinkV1({ taskId: 'task', scope, session },
      createTaskResourceSessionLinkPortV1(client, address), { requireCurrent: () => {} });
    const reopened = await client.read(address);
    expect(reopened.resource.content).toMatchObject({ t: 'plain', v: {
      title: 'Concurrent title', futureDiscussion: { id: 'new-thread' },
    } });
    expect(Object.values(reopened.todo.linkedSessions ?? {})).toMatchObject([{ session }]);
  });

  it('derives title-free Inbox events from ordinary edits and answers, and keeps unrelated edits quiet', async () => {
    const state = fixture('plain');
    const address = { ownerAccountId: 'owner', taskId: 'task' };
    const seen: unknown[] = [];
    const run = (accountId: 'owner' | 'peer', input: unknown) => {
      const options = state.options(accountId);
      return executeInternalTaskAction({ actionId: 'tasks.internal.edit', input,
        scope: { serverId: 'home', accountId }, requireCurrent: () => {}, createId: () => 'unused',
        port: { read: async () => { throw new Error('Inbox changes must use the Task resource'); }, list: async () => [],
          mutate: async () => { throw new Error('Inbox changes must use the Task resource'); } },
        resources: { ...options, request: async request => {
          if (request.method === 'PUT') {
            const ask = (request.body as { ask?: unknown }).ask;
            seen.push(ask);
          }
          return options.request(request);
        } },
      });
    };
    expect(await run('owner', { ...address, fields: { owner: 'peer' } }))
      .toMatchObject({ status: 'applied', todo: { version: 2 } });
    expect(await run('peer', { ...address, expectedVersion: 2, fields: { title: 'Edited' } }))
      .toMatchObject({ status: 'applied', todo: { version: 3 } });
    expect(await run('peer', { ...address, expectedVersion: 3, ask: 'not_now' }))
      .toMatchObject({ status: 'applied', todo: { version: 4, owner: 'owner' } });
    expect(seen).toEqual([{ kind: 'asked', accountId: 'peer' },
      undefined, { kind: 'not_now', accountId: 'owner' }]);
  });

  it('does not replay a write whose server response cannot establish acceptance', async () => {
    const state = fixture('plain'), options = state.options('peer');
    const result = await executeInternalTaskAction({ actionId: 'tasks.internal.edit',
      input: { scope: { serverId: 'home', accountId: 'peer' }, ownerAccountId: 'owner', taskId: 'task', fields: { title: 'Accepted before failure' } },
      scope: { serverId: 'home', accountId: 'peer' }, requireCurrent: () => {}, createId: () => 'new',
      resources: { ...options, request: async request => {
        const response = await options.request(request);
        return request.method === 'PUT' ? { status: 500, body: { error: 'internal_error' } } : response;
      } },
      port: { read: async () => { throw new Error('No Account fallback'); }, list: async () => [], mutate: async () => { throw new Error('No Account fallback'); } },
    });
    expect(result).toEqual({ status: 'uncertain', reason: 'task_storage_unavailable' });
    expect(state.writes).toHaveLength(1);
    expect((await createTaskResourceClientV1(state.options('owner')).read({ ownerAccountId: 'owner', taskId: 'task' })).todo.title).toBe('Accepted before failure');
  });
  it('projects an own resource completion through the private order without moving another owner index', async () => {
    const state = fixture('plain'), client = createTaskResourceClientV1(state.options('owner'));
    const task = await client.read({ ownerAccountId: 'owner', taskId: 'task' });
    await client.save(task, transitionTodoItemV1(task.todo, 'completed', 10));
    const result = await executeInternalTaskAction({ actionId: 'tasks.internal.list', input: {}, scope: { serverId: 'home', accountId: 'owner' },
      requireCurrent: () => {}, createId: () => 'new', resources: state.options('owner'), port: {
        read: async key => key === TODO_LABEL_CATALOG_KEY_V1 ? { value: null, version: -1 }
          : { value: { undoneOrder: ['task'], completedOrder: [] }, version: 1 },
        list: async () => { throw new Error('raw list not used'); }, mutate: async () => { throw new Error('read only'); },
      } });
    expect(result).toMatchObject({ status: 'ok', undoneOrder: [], completedOrder: ['task'], todos: [{ done: true, completedAt: 10 }] });
  });

  it('reorders own resource tasks through the same personal index owner without raw reads of managed rows', async () => {
    const state = fixture('plain'), writes: unknown[] = [];
    const args = { input: { scope: { serverId: 'home', accountId: 'owner' }, sourceId: 'task', position: { anchorId: null, placement: 'before' } },
      scope: { serverId: 'home', accountId: 'owner' }, requireCurrent: () => {}, resources: state.options('owner'), port: {
        read: async (key: string) => { if (key !== 'todo.index') throw new Error('Managed task raw read refused'); return { value: { undoneOrder: ['other', 'task'], completedOrder: [] }, version: 1 }; },
        list: async () => [], mutate: async (mutations: readonly unknown[]) => { writes.push(...mutations); return { success: true as const, results: [{ key: 'todo.index', version: 2 }] }; },
      } };
    expect(await executeInternalTaskReorder(args)).toEqual({ status: 'applied' });
    expect(writes).toEqual([{ key: 'todo.index', version: 1, value: { undoneOrder: ['task', 'other'], completedOrder: [] } }]);
  });

  it('moves a Task a collaborator reopened, or another beside it, from the order the owner sees', async () => {
    const scope = { serverId: 'home', accountId: 'owner' };
    const run = async (sourceId: string, position: { anchorId: string | null; placement: 'before' | 'after' }, finishDuringDrag = false) => {
      const state = fixture('plain');
      const others = ['a', 'b', 'late'].map((id, order) => TaskResourceV1Schema.parse({ ownerAccountId: 'owner', taskId: id, version: 1,
        content: { t: 'plain', v: createTodoItemV1({ id, title: id }, order + 1) }, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null }));
      const optionsFor = (accountId: 'owner' | 'peer'): TaskResourceClientOptionsV1 => {
        const options = state.options(accountId);
        return { ...options, request: async request => {
          const other = others.find(task => request.path.endsWith(`/owner/${task.taskId}`));
          if (other) { state.requests.push(`${request.method} ${request.path}`); return { status: 200, body: other }; }
          const response = await options.request(request);
          return request.path === '/v1/tasks' ? { status: 200, body: { tasks: [...(response.body as { tasks: TaskResourceV1[] }).tasks, ...others] } } : response;
        } };
      };
      let stored = { value: { undoneOrder: ['a', 'b'], completedOrder: ['task', 'older'] } as unknown, version: 3 };
      let writes = 0;
      const port = { read: async (key: string) => key === 'todo.index' ? stored : { value: null, version: -1 },
        list: async () => { throw new Error('Managed tasks have no raw list'); },
        mutate: async (mutations: readonly { key: string; value: unknown; version: number }[]) => {
          expect(mutations).toMatchObject([{ key: 'todo.index', version: stored.version }]);
          writes += 1; stored = { value: mutations[0]!.value, version: stored.version + 1 };
          return { success: true as const, results: [{ key: 'todo.index', version: stored.version }] };
        } };
      const owner = createTaskResourceClientV1(optionsFor('owner'));
      const finished = await owner.read({ ownerAccountId: 'owner', taskId: 'task' });
      await owner.save(finished, transitionTodoItemV1(finished.todo, 'completed', 10));
      const byPeer = (next: 'unstarted' | 'completed') => executeInternalTaskAction({ actionId: 'tasks.internal.transition',
        input: { scope: { ...scope, accountId: 'peer' }, ownerAccountId: 'owner', taskId: 'task', state: next }, scope: { ...scope, accountId: 'peer' },
        requireCurrent: () => {}, createId: () => 'new', resources: optionsFor('peer'), port });
      expect(await byPeer('unstarted')).toMatchObject({ status: 'applied', todo: { done: false } });
      const seen = async () => {
        const list = await executeInternalTaskAction({ actionId: 'tasks.internal.list', input: {}, scope, requireCurrent: () => {}, createId: () => 'new', resources: optionsFor('owner'), port });
        return 'undoneOrder' in list ? list.undoneOrder : list;
      };
      expect(await seen()).toEqual(['a', 'b', 'task', 'late']);
      if (finishDuringDrag) await byPeer('completed');
      const from = state.requests.length;
      const outcome = await executeInternalTaskReorder({ input: { scope, sourceId, position }, scope, requireCurrent: () => {}, resources: optionsFor('owner'), port });
      return { outcome, requests: state.requests.slice(from), seen: await seen(), stored: stored.value, writes };
    };
    expect(await run('task', { anchorId: 'b', placement: 'before' })).toEqual({ outcome: { status: 'applied' }, requests: ['GET /v1/tasks'], writes: 1,
      seen: ['a', 'task', 'b', 'late'], stored: { undoneOrder: ['a', 'task', 'b', 'late'], completedOrder: ['older'] } });
    // A Task moved behind a later reopened one must not push the earlier one aside.
    expect(await run('a', { anchorId: 'late', placement: 'after' })).toMatchObject({ outcome: { status: 'applied' }, seen: ['b', 'task', 'late', 'a'] });
    expect(await run('a', { anchorId: null, placement: 'after' })).toMatchObject({ outcome: { status: 'applied' }, requests: ['GET /v1/tasks'], seen: ['b', 'task', 'late', 'a'] });
    expect(await run('task', { anchorId: 'b', placement: 'before' }, true)).toMatchObject({ outcome: { status: 'refused', reason: 'todo_reorder_stale' },
      writes: 0, stored: { undoneOrder: ['a', 'b'], completedOrder: ['task', 'older'] } });
  });

  it.each(['unknown-route', 'denied', 'malformed-404'] as const)('uses personal compatibility fallback only for exact %s', async kind => {
    const state = fixture('plain'); let rawReads = 0;
    const resourceOptions = state.options('owner');
    const result = await executeInternalTaskAction({ actionId: 'tasks.internal.list', input: {}, scope: { serverId: 'home', accountId: 'owner' },
      requireCurrent: () => {}, createId: () => 'new', resources: { ...resourceOptions, request: async () => ({ status: 404,
        body: kind === 'unknown-route' ? { statusCode: 404, error: 'Not Found', message: 'Route GET:/v1/tasks not found' }
          : kind === 'denied' ? { error: 'task_not_found' } : { error: 'not_found' } }) }, port: {
        read: async key => {
          if (key === TODO_LABEL_CATALOG_KEY_V1) return { value: null, version: -1 };
          throw new Error('fallback list owns index');
        },
        list: async () => { rawReads += 1; return [{ key: 'todo.task', value: state.todo, version: 1 }]; },
        mutate: async () => { throw new Error('read only'); },
      } });
    expect(result.status).toBe(kind === 'unknown-route' ? 'ok' : kind === 'denied' ? 'refused' : 'failed');
    expect(rawReads).toBe(kind === 'unknown-route' ? 1 : 0);
  });
  it('shares Plain content by grants only and never asks for encryption material', async () => {
    const state = fixture('plain'), options = state.options('owner');
    const crypto: TaskResourceClientOptionsV1['crypto'] = { ...options.crypto,
      openAccount: async () => { throw new Error('Plain cannot open Account content'); },
      openKey: async () => { throw new Error('Plain cannot open keys'); },
      seal: async () => { throw new Error('Plain cannot seal content'); } };
    const client = createTaskResourceClientV1({ ...options, crypto });
    const result = await client.share({ ownerAccountId: 'owner', taskId: 'task' }, { kind: 'account', accountId: 'peer' }, 'edit', chosen());
    expect(result.todo).toEqual(state.todo);
    expect(state.writes).toEqual([{ method: 'PUT', body: { principal: { kind: 'account', accountId: 'peer' }, accessLevel: 'edit' } }]);
    expect((await state.getRow()).version).toBe(1);
  });

  it('promotes one E2EE row with verified recipient envelopes then both clients edit that same row', async () => {
    const state = fixture('e2ee');
    const owner = createTaskResourceClientV1(state.options('owner')), peer = createTaskResourceClientV1(state.options('peer'));
    const address = { ownerAccountId: 'owner', taskId: 'task' };
    await owner.share(address, { kind: 'account', accountId: 'peer' }, 'edit', chosen());
    const shared = await peer.read(address);
    expect(shared.todo).toEqual(state.todo);
    await peer.save(shared, updateTodoItemV1(shared.todo, { title: 'Peer edit' }, 2));
    expect((await owner.read(address)).todo.title).toBe('Peer edit');
    await owner.share(address, { kind: 'account', accountId: 'peer' }, 'view', chosen());
    expect(state.writes.filter(write => TaskAccessGrantSetRequestV1Schema.safeParse(write.body).success && 'promotion' in (write.body as object))).toHaveLength(1);
    expect((await state.getRow()).content).toMatchObject({ t: 'encrypted', k: 'task' });
  });

  it('never treats absent E2EE recipient material as Plain content', async () => {
    const state = fixture('e2ee'), owner = createTaskResourceClientV1(state.options('owner'));
    const address = { ownerAccountId: 'owner', taskId: 'task' };
    await owner.share(address, { kind: 'account', accountId: 'peer' }, 'edit', chosen());
    const options = state.options('peer');
    const peer = createTaskResourceClientV1({ ...options, crypto: { ...options.crypto, openKey: async () => null } });
    await expect(peer.read(address)).rejects.toMatchObject({ code: 'resource_encryption_material_unavailable' });
    expect((await state.getRow()).content.t).toBe('encrypted');
    expect(state.writes).toHaveLength(1);
  });

  it('surfaces a revoked next read/write as denial without falling back to Account KV', async () => {
    const state = fixture('plain'), owner = createTaskResourceClientV1(state.options('owner')), peer = createTaskResourceClientV1(state.options('peer'));
    const address = { ownerAccountId: 'owner', taskId: 'task' }, retained = await peer.read(address);
    // The next HTTP boundary is denied even when a previously opened value remains in memory.
    await state.options('owner').request({ method: 'DELETE', path: '/v1/tasks/owner/task/grants', body: { principal: { kind: 'account', accountId: 'peer' } } });
    await expect(peer.read(address)).rejects.toMatchObject({ code: 'task_not_found' });
    await expect(peer.save(retained, updateTodoItemV1(retained.todo, { title: 'Rejected edit' }, 2))).rejects.toMatchObject({ code: 'task_not_found' });
    expect((await owner.read(address)).todo.title).toBe('Original');
    expect(state.writes).toHaveLength(0);
  });
  it('lists good owner-qualified tasks and reports a malformed shared row without failing the list', async () => {
    const calls: string[] = [];
    const own = { id: 'same', title: 'Mine', done: false, createdAt: 1, updatedAt: 1 };
    const shared = { ...own, title: 'Shared' };
    const args = {
      actionId: 'tasks.internal.list' as const, input: {}, scope: { serverId: 'home', accountId: 'viewer' },
      requireCurrent: () => {}, createId: () => 'new',
      port: {
        read: async (key: string) => {
          calls.push(key);
          return key === TODO_LABEL_CATALOG_KEY_V1 ? { value: null, version: -1 }
            : { value: { undoneOrder: ['same'], completedOrder: [] }, version: 2 };
        },
        list: async () => { throw Object.assign(new Error('raw collection refuses managed content'), { code: 'raw_kv_refused' }); },
        mutate: async () => { throw new Error('read only'); },
      },
      resources: {
        accountId: 'viewer', requireCurrent: () => {},
        request: async (request: { path: string }) => {
          calls.push(request.path);
          return { status: 200, body: { tasks: [
            { ownerAccountId: 'viewer', taskId: 'same', version: 1, content: { t: 'plain', v: own }, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null },
            { ownerAccountId: 'owner', taskId: 'same', version: 1, content: { t: 'plain', v: shared }, access: 'edit', encryptionMode: 'plain', encryptedDataKey: null },
            { ownerAccountId: 'bad-owner', taskId: 'same', version: 1, content: { t: 'plain', v: { invalid: true } }, access: 'view', encryptionMode: 'plain', encryptedDataKey: null },
          ] } };
        },
        crypto: {
          randomBytes: (length: number) => new Uint8Array(length),
          openAccount: async () => { throw new Error('Plain does not use Account keys'); },
          sealAccount: async () => { throw new Error('read only'); },
          openKey: async () => null,
          open: async () => { throw new Error('Plain does not decrypt'); },
          seal: async () => { throw new Error('read only'); },
        },
      },
    };
    const result = await executeInternalTaskAction(args);
    expect(result).toMatchObject({ status: 'ok', todos: [
      { ...own, ownerAccountId: 'viewer', access: 'owner' }, { ...shared, ownerAccountId: 'owner', access: 'edit' },
    ], unavailableTasks: [{ ownerAccountId: 'bad-owner', taskId: 'same', error: 'task_content_unavailable', reason: 'task_content_invalid' }] });
    expect(InternalTaskListOutputSchema.parse(result)).toEqual(result);
    expect(calls).toEqual([TODO_LABEL_CATALOG_KEY_V1, '/v1/tasks', 'todo.index']);
  });
});

it('retains the Ask through an encrypted exact resource edit', async () => {
    const ask = { to: 'peer', by: 'owner', at: 20 };
    const f = fixture('e2ee', 'current', { owner: 'peer', ask });
    const client = createTaskResourceClientV1(f.options('owner'));
    const current = await client.read({ ownerAccountId: 'owner', taskId: 'task' });
    expect(current.todo.ask).toEqual(ask);
    await client.save(current, { ...current.todo, title: 'Edited' });
    expect((await client.read({ ownerAccountId: 'owner', taskId: 'task' })).todo).toMatchObject({
        owner: 'peer', title: 'Edited', ask,
    });
});

it('gives a Task to a viewer without an Ask and refuses an explicit Ask at the same revision', async () => {
  const f = fixture('plain');
  const options = f.options('owner');
  const puts: ReturnType<typeof TaskResourceMutateRequestV1Schema.parse>[] = [];
  const edit = (input: Pick<Exclude<ReturnType<typeof InternalTaskEditInputSchema.parse>, { expectedLeadSessionId: string }>, 'fields' | 'ask'>) =>
    executeInternalTaskAction({ actionId: 'tasks.internal.edit', input: { taskId: 'task', expectedVersion: 1, ...input },
      scope: { serverId: 'home', accountId: 'owner' }, requireCurrent() {}, createId: () => 'unused',
      resources: { ...options, request: async request => {
        if (request.method === 'PUT') {
          const body = TaskResourceMutateRequestV1Schema.parse(request.body);
          puts.push(body);
          if (body.ask?.kind === 'asked') return { status: 409, body: { error: 'task_share_required' } };
        }
        return options.request(request);
      } },
      port: {
        read: async () => { throw new Error('addressed resource owns the read'); },
        list: async () => { throw new Error('no inventory'); },
        mutate: async () => { throw new Error('addressed resource owns the write'); },
      },
    });

  expect(await edit({ ask: { ask: 'peer' } })).toEqual({ status: 'refused', reason: 'task_share_required' });
  expect(await f.getRow()).toMatchObject({ version: 1 });
  expect(f.writes).toHaveLength(0);
  expect(await edit({ fields: { owner: 'peer', title: 'Still edited' } })).toMatchObject({
    status: 'applied', todo: { owner: 'peer', title: 'Still edited', version: 2 },
  });
  expect(await f.getRow()).toMatchObject({ version: 2, content: { t: 'plain', v: { owner: 'peer', title: 'Still edited' } } });
  expect((await createTaskResourceClientV1(options).read({ ownerAccountId: 'owner', taskId: 'task' })).todo.ask).toBeUndefined();
  expect(puts.map(({ expectedVersion, ask }) => [expectedVersion, ask?.kind])).toEqual([[1, 'asked'], [1, 'asked'], [1, undefined]]);
});

it.each(['take', 'not_now'] as const)('checks the revision before settling %s after take_back, without writing other fields', async answer => {
  const f = fixture('plain', 'current', { owner: 'peer', ask: { to: 'peer', by: 'owner', at: 1 } });
  const edit = (accountId: 'owner' | 'peer', expectedVersion: number, ask: string, fields?: { title: string }) =>
    executeInternalTaskAction({ actionId: 'tasks.internal.edit', input: {
      ownerAccountId: 'owner', taskId: 'task', expectedVersion, ask, ...(fields && { fields }),
    }, scope: { serverId: 'home', accountId }, resources: f.options(accountId), requireCurrent() {}, createId: () => 'unused',
    port: {
      read: async () => { throw new Error('addressed resource owns the read'); },
      list: async () => { throw new Error('no inventory'); },
      mutate: async () => { throw new Error('addressed resource owns the write'); },
    } });
  expect(await edit('owner', 1, 'take_back')).toMatchObject({ status: 'applied', todo: { owner: 'owner', version: 2 } });
  expect(await edit('peer', 1, answer, { title: 'Do not write' })).toMatchObject({ status: 'refused', reason: 'task_version_conflict' });
  expect(await edit('peer', 2, answer, { title: 'Do not write' })).toEqual({ status: 'refused', reason: 'task_ask_not_open' });
  const saved = await createTaskResourceClientV1(f.options('owner')).read({ ownerAccountId: 'owner', taskId: 'task' });
  expect(saved).toMatchObject({ resource: { version: 2 }, todo: { owner: 'owner', title: 'Original' } });
  expect(saved.todo.ask).toBeUndefined();
});

it('answers an encrypted Ask in a single guarded edit and returns the new revision', async () => {
  const f = fixture('e2ee', 'current', { owner: 'owner', ask: { to: 'owner', by: 'peer', at: 1 } });
  const result = await executeInternalTaskAction({ actionId: 'tasks.internal.edit',
    input: { taskId: 'task', expectedVersion: 1, ask: 'take' },
    scope: { serverId: 'home', accountId: 'owner' }, resources: f.options('owner'), requireCurrent() {}, createId: () => 'unused',
    port: {
      read: async () => { throw new Error('addressed resource owns the read'); },
      list: async () => { throw new Error('no inventory'); },
      mutate: async () => { throw new Error('addressed resource owns the write'); },
    },
  });
  expect(result).toMatchObject({ status: 'applied', todo: {
    owner: 'owner', state: 'started', version: 2, ask: { to: 'owner', by: 'peer', at: 1, answer: 'taken' },
  } });
  expect(f.writes).toHaveLength(1);
});

it.each(['started', 'ready_for_review', 'completed'] as const)('settles an unanswered Ask when its recipient moves the Task to %s', async state => {
  const accountId = 'owner';
  const ask = { to: accountId, by: 'peer', at: 1 };
  const f = fixture('plain', 'current', { owner: 'peer', ask, state: 'unstarted' });
  const result = await executeInternalTaskAction({ actionId: 'tasks.internal.transition',
    input: { taskId: 'task', expectedVersion: 1, state },
    scope: { serverId: 'home', accountId }, resources: f.options(accountId), requireCurrent() {}, createId: () => 'unused',
    port: {
      read: async () => { throw new Error('addressed resource owns the read'); },
      list: async () => { throw new Error('no inventory'); },
      mutate: async () => { throw new Error('addressed resource owns the write'); },
    },
  });
  expect(result).toMatchObject({ status: 'applied', todo: {
    owner: accountId, state, version: 2, ask: { ...ask, answer: 'taken' },
  } });
  expect(f.writes).toMatchObject([{ method: 'PUT', body: { expectedVersion: 1, ask: { kind: 'taken', accountId: 'peer' } } }]);
});
