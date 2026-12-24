import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareCanvasDiscussionMutationV1, prepareDocDiscussionMutationV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import type { ArtifactSealedForV1 } from '@happier-dev/protocol/artifacts/artifactSealedForV1';
import { workflowDefinitionArtifactSharingAdapterV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { DiscussionCreateRequestV1Schema, DiscussionCreateResponseV1Schema, type DiscussionCreateResponseV1 } from '@happier-dev/protocol/discussions/api';
import { deriveDiscussionIdV1 } from '@happier-dev/protocol/discussions/sealedIdentityV1';
import { editItemShareV1, editSharedFolderV1, type ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { standardCleanup } from '@/dev/testkit';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { createServedHomeAccountToken, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createArtifactShareHome } from '@/dev/testkit/harness/artifactShareHome';
import { encodeBase64 } from '@/encryption/base64';
import { openSealedArtifactHeader, sealArtifactHeader } from '@/sync/domains/artifacts/artifactSealedHeader';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { openItemShareRecord } from '@/sync/ops/teams/shareRecordTransport';
import { executeDiscussionActionInAccountContext } from '@/sync/api/discussions/discussionActions';
import { placeArtifactInSharedFolder, previewArtifactSharedFolderPlacement, reparentArtifactSharedFolder, setArtifactSharedFolderGrant } from './apiArtifactSharedFolders';

const accountId = 'owner';
const homeId = 'srv_artifact_folder_shares';
const header = { kind: 'example.note.v1', title: 'Plan' };
const audience = (...accountIds: string[]) => ({ accountIds, teamIds: [], groupIds: [] });
const definition = createWorkflowDefinitionFixture({ defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } });
let served: Awaited<ReturnType<typeof serveActionHomes>> | null = null;

afterEach(async () => {
  await served?.dispose();
  served = null;
  await standardCleanup();
});

/** HTTP is the boundary: the executor, the codecs and the owner's encrypted record stay real. */
async function fixture() {
  const secret = new Uint8Array(32).fill(23);
  const credentials = { token: createServedHomeAccountToken(accountId, true), secret: encodeBase64(secret, 'base64url') };
  const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId, homeId, secret });
  const home = await createArtifactShareHome({ homeId, ownerAccountId: accountId, currentness });
  const encryption = await createEncryptionFromAuthCredentials(credentials);
  const kv = createAccountKvHttpFixture();
  const threads = new Map<string, DiscussionCreateResponseV1>();
  /** The keys of comments that went out, as `thread person`. */
  const commentKeys: string[] = [];
  /** The Home's Discussions, as storage. It names everybody it lists as a reader of the commented item. */
  const discussions = async (path: string, query: URLSearchParams, method: string, body: unknown) => {
    if (path === '/v1/discussions' && method === 'POST') {
      const made = DiscussionCreateRequestV1Schema.parse(body);
      const id = deriveDiscussionIdV1({ createdByAccountId: accountId, creationLocalId: made.creationLocalId, anchor: made.anchor })!;
      const root = { id: `${id}-root`, localId: made.firstMessage.localId, seq: 1, authorAccountId: accountId,
        accountActor: { v: 1, accountId, profile: null }, producerV1: null, createdAt: 1 };
      threads.set(id, DiscussionCreateResponseV1Schema.parse({ firstMessage: { ...root, discussionId: id, content: made.firstMessage.content,
        mentionedAccountIds: [], replyTarget: made.firstMessage.replyTarget },
        discussion: { id, ownerAccountId: accountId, encryptionMode: 'e2ee', anchor: made.anchor ?? null, access: 'owner', keyReadiness: true,
          dataEncryptionKey: made.dataEncryptionKey, creationLocalId: made.creationLocalId, titleContent: made.titleContent,
          latestMessage: { ...root, content: made.firstMessage.content }, messageSeq: 1, lastReadSeq: 1, unreadCount: 0, unreadMentionCount: 0,
          recentAuthorAccountIds: [accountId], archivedAt: null, capabilities: { postMessages: true, rename: true, archive: true, restore: false,
            askAgent: true, sendToSession: true, manageAccess: true, leave: false } } }));
      return Response.json(threads.get(id));
    }
    if (path === '/v1/discussions') {
      const doc = query.get('anchorDocArtifactId');
      const canvas = query.get('anchorCanvasArtifactId');
      return Response.json({ nextCursor: null, discussions: [...threads.values()].filter(({ firstMessage: { replyTarget } }) =>
        replyTarget?.kind === 'doc_passage' ? replyTarget.doc.ref.artifactId === doc : replyTarget?.kind === 'canvas_node' && replyTarget.canvas.ref.artifactId === canvas)
        .map(({ discussion, firstMessage }) => {
          const { content: _content, ...latestMessage } = discussion.latestMessage;
          return { ...discussion, latestMessage, firstMessage, recipientKeyPreparationRequired: true };
        }) });
    }
    const { discussion, firstMessage } = threads.get(path.split('/')[3]!)!;
    if (path.endsWith('/data-key/envelopes')) {
      const sent = (body as { recipientKeyEnvelopes: { recipientAccountId: string }[] }).recipientKeyEnvelopes.map(row => row.recipientAccountId);
      commentKeys.push(...sent.map(person => `${firstMessage.localId} ${person}`));
      return Response.json({ appliedRecipientAccountIds: sent, skippedRecipientAccountIds: [] });
    }
    const { recipients } = await (await home.request('/v1/artifacts/plan/access/recipients')).json() as { recipients: { encryptedProvenanceDataKey: unknown }[] };
    return Response.json({ discussionId: discussion.id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee',
      dataEncryptionKey: discussion.dataEncryptionKey, callerDataEncryptionKey: discussion.dataEncryptionKey,
      recipients: recipients.map(({ encryptedProvenanceDataKey: _provenance, ...row }) => ({ ...row, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null })) });
  };
  /** Whom the Home names as new for the next folder change, and for which items. */
  const next: { gained: string[]; items: string[]; insideOthersFolder?: true } = { gained: [], items: [] };
  const folder = { id: 'folder', name: 'Designs', parentId: null, projectKey: null, ownerAccountId: accountId, access: 'owner' };
  const named = (gained: readonly string[]) => ({ accessGained: gained.map(person => ({ accountId: person, displayName: person })),
    ...(next.insideOthersFolder ? { insideOthersFolder: true } : {}) });
  const change = (gained: readonly string[]) => {
    for (const person of gained) home.grants.add(person);
    return { prepare: next.items.map(artifactId => ({ artifactId, recipientAccountIds: gained })), ...named(gained) };
  };
  served = await serveActionHomes({
    homes: [{ key: 'home', serverUrl: 'https://home.example.test', accountId, currentAccount: true, serverIdentityId: homeId,
      accountMode: 'e2ee', encryptionCurrentness: () => currentness, credentials }],
    route: async request => {
      const init = { method: request.method, ...(request.body == null ? {} : { body: JSON.stringify(request.body) }) };
      if (request.path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({ features: { automations: { enabled: true }, workflows: { enabled: true } } }));
      if (request.path.startsWith('/v1/kv')) return await kv.handleFetch(request.url, init) ?? undefined;
      if (request.path.startsWith('/v1/discussions')) return await discussions(new URL(request.url).pathname, new URL(request.url).searchParams, request.method, request.body);
      if (/^\/v1\/artifacts\/[^/]+\/folder\/preview/u.test(request.path)) return Response.json({ currentFolderId: null, accessLost: [], ...named(next.gained) });
      if (/^\/v1\/artifacts\/[^/]+\/folder$/u.test(request.path)) return Response.json({ folder, ...change(next.gained) });
      if (request.path.endsWith('/parent')) return Response.json({ folder, ...change(next.gained) });
      if (request.path === '/v1/artifact-folders/folder/access/grants') {
        const { accessGained: _gained, ...result } = change([(request.body as { principal: { accountId: string } }).principal.accountId]);
        return Response.json({ folder, grants: [], ...result });
      }
      if (/^\/v1\/artifacts\/[^/]+\/access\/grants$/u.test(request.path) && request.method === 'PUT') {
        home.grants.add((request.body as { principal: { accountId: string } }).principal.accountId);
        return Response.json({ artifactId: request.path.split('/')[3], ownerAccountId: accountId, access: 'owner', grants: [], changed: true });
      }
      return request.path.startsWith('/v1/artifacts') ? home.request(request.path, init) : undefined;
    },
  });
  const scope = { serverId: served.homes.home!.id, accountId };
  const keys = new Map<string, Uint8Array>();
  const withRecord = async <T>(use: (store: Extract<Awaited<ReturnType<typeof openItemShareRecord>>, { mode: 'e2ee' }>['store']) => Promise<T>) => {
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    try {
      const record = await openItemShareRecord(account, 'artifact');
      if (record.mode !== 'e2ee') throw new Error('Expected the record of shared items');
      return await use(record.store);
    } finally { account.dispose(); }
  };
  return { home, scope, next, commentKeys,
    comment: async (kind: 'doc' | 'canvas', artifactId: string, localId: string) => {
      const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
      const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Clearer?' }] };
      const revision = { headerVersion: 1, bodyVersion: 1 };
      try {
        return await executeDiscussionActionInAccountContext(account, 'available', { context: { surface: 'ui' }, ...(kind === 'doc'
          ? prepareDocDiscussionMutationV1('doc.comment.reply', { localId, content, target: { ref: { kind: 'doc', serverId: scope.serverId, artifactId }, revision, range: { start: 0, end: 4 }, quote: 'Plan' } }, scope.serverId)
          : prepareCanvasDiscussionMutationV1({ localId, content, target: { v: 1, ref: { serverId: scope.serverId, artifactId }, baseRevision: revision, frameId: 'frame', frameRevision: 1, nodeId: 'node' } }, scope.serverId)) });
      } finally { account.dispose(); }
    },
    /** An item sealed to this Account. Without `sealedFor`, its header is one of an earlier version. */
    add: async (id: string, sealedFor?: Partial<ArtifactSealedForV1>, row: object = {}, content: Readonly<{ header: Record<string, unknown>; body: string }> = { header, body: 'Plan' }) => {
      const dataKey = new Uint8Array(32).fill(keys.size + 60);
      const codec = new ArtifactEncryption(dataKey);
      keys.set(id, dataKey);
      home.rows.set(id, { id, kind: 'other', ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
        header: sealedFor ? await sealArtifactHeader(codec, id, content.header, sealedFor) : await codec.encryptHeader(content.header), body: await codec.encryptBody({ body: content.body }),
        dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }), 'base64'),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, ...row });
    },
    opened: async (id: string) => openSealedArtifactHeader(new ArtifactEncryption(keys.get(id)!), id, String(home.rows.get(id)!.header)),
    sealedFor: async (id: string) => (await openSealedArtifactHeader(new ArtifactEncryption(keys.get(id)!), id, String(home.rows.get(id)!.header)))?.sealedFor,
    record: (edit: (shares: ItemSharesV1) => ItemSharesV1) => withRecord(store => store.edit(edit)),
    recorded: () => withRecord(store => store.read()),
    grantFolder: (person: string) => setArtifactSharedFolderGrant(scope, 'folder', { principal: { kind: 'account', accountId: person }, accessLevel: 'view' }) };
}

describe('sharing Artifacts and folders from the App with the owner\'s own record', () => {
  it('delivers a folder share for the item that was placed there, and for no other item the Home serves under its id', async () => {
    const f = await fixture();
    await f.add('placed', { ownerAccountId: accountId });
    await f.add('other', { ownerAccountId: accountId });
    await f.record(shares => editItemShareV1(shares, 'placed', entry => ({ ...entry, folderId: 'folder' })));
    f.next.items = ['placed'];
    const own = f.home.rows.get('placed')!;
    f.home.rows.set('placed', { ...f.home.rows.get('other')!, id: 'placed' });
    await expect(f.grantFolder('carol')).resolves.toMatchObject({ ok: true, value: { keyPreparation: { preparedPairs: 0 } } });
    expect(f.home.holders('placed')).toEqual([]);

    f.home.rows.set('placed', own);
    await expect(f.grantFolder('carol')).resolves.toMatchObject({ ok: true, value: { keyPreparation: { preparedPairs: 1, failedArtifactIds: [] } } });
    expect(f.home.holders('placed')).toEqual(['carol']);
  });

  it('counts an item as somebody else\'s only when its own header says so, whatever owner the Home names', async () => {
    const f = await fixture();
    const listedAsTheirs = { ownerAccountId: 'dave', access: 'edit' };
    await f.add('own', { ownerAccountId: accountId }, listedAsTheirs);
    await f.add('unsaid', {}, listedAsTheirs);
    await f.add('theirs', { ownerAccountId: 'dave' }, listedAsTheirs);
    f.next.items = ['own', 'unsaid', 'theirs'];
    await expect(f.grantFolder('carol')).resolves.toMatchObject({ ok: true, value: { keyPreparation: { preparedPairs: 1, failedArtifactIds: [], waitingArtifactIds: ['own', 'unsaid'] } } });
    expect(['own', 'unsaid', 'theirs'].map(f.home.holders)).toEqual([[], [], ['carol']]);
  });

  it('records and delivers a placement for exactly the people the preview named, and names an earlier item first', async () => {
    const f = await fixture();
    await f.add('plan');
    const folders = [{ id: 'folder', audience: audience('zoe') }];
    await f.record(shares => editSharedFolderV1(shares, 'folder', entry => ({ ...entry, audience: audience('zoe') })));
    f.next.items = ['plan'];
    // The Home names somebody more than its preview did.
    f.next.gained = ['carol', 'dave'];
    f.next.insideOthersFolder = true;
    await expect(placeArtifactInSharedFolder(f.scope, 'plan', 'folder', { shownAccountIds: ['carol'] })).resolves.toMatchObject({ ok: true,
      value: { accessGained: [{ accountId: 'carol' }], keyPreparation: { preparedPairs: 1, failedArtifactIds: [], waitingArtifactIds: ['plan'] } } });
    expect(await f.sealedFor('plan')).toEqual({ artifactId: 'plan', ownerAccountId: accountId });
    expect(f.home.holders('plan')).toEqual(['carol']);
    expect(await f.recorded()).toMatchObject({ folders, items: [{ id: 'plan', folderId: 'folder', shown: ['carol'], audience: audience() }] });
  });

  it('records a folder move with the people its result names', async () => {
    const f = await fixture();
    await f.add('plan', { ownerAccountId: accountId });
    await f.record(shares => editItemShareV1(shares, 'plan', entry => ({ ...entry, folderId: 'folder' })));
    f.next.items = ['plan'];
    f.next.gained = ['carol'];
    f.next.insideOthersFolder = true;
    await expect(reparentArtifactSharedFolder(f.scope, 'folder', 'parent')).resolves.toMatchObject({ ok: true, value: { accessGained: [{ accountId: 'carol', displayName: 'carol' }] } });
    expect(f.home.holders('plan')).toEqual(['carol']);
    expect(await f.recorded()).toMatchObject({ folders: [{ id: 'folder', parentId: 'parent', shown: ['carol'], audience: audience() }] });
  });

  it('gives an item in the owner\'s own folder only to people their record names, and names the others as waiting until the owner shares with them', async () => {
    const f = await fixture();
    await f.add('plan', { ownerAccountId: accountId });
    await f.record(shares => editSharedFolderV1(shares, 'folder', entry => ({ ...entry, audience: audience('dave') })));
    f.next.items = ['plan'];
    f.next.gained = ['carol', 'dave'];
    const people = { accessGained: [{ accountId: 'dave', displayName: 'dave' }], accessWaiting: [{ accountId: 'carol', displayName: 'carol' }] };
    await expect(previewArtifactSharedFolderPlacement(f.scope, 'plan', 'folder')).resolves.toEqual({ ok: true, value: { currentFolderId: null, accessLost: [], ...people } });
    expect((await f.recorded()).items).toEqual([]);
    await expect(placeArtifactInSharedFolder(f.scope, 'plan', 'folder', { shownAccountIds: ['dave'] })).resolves.toMatchObject({ ok: true,
      value: { ...people, keyPreparation: { preparedPairs: 1, failedArtifactIds: [], waitingArtifactIds: ['plan'] } } });
    await expect(reparentArtifactSharedFolder(f.scope, 'folder', 'parent')).resolves.toMatchObject({ ok: true, value: people });
    expect(f.home.holders('plan')).toEqual(['dave']);
    expect(JSON.stringify(await f.recorded())).not.toContain('carol');

    // Sharing the folder records them although the Home already lists them.
    f.next.items = [];
    await expect(f.grantFolder('carol')).resolves.toMatchObject({ ok: true });
    expect(await f.recorded()).toMatchObject({ folders: [{ id: 'folder', parentId: 'parent', audience: audience('carol', 'dave') }] });
  });

  it('names an item of an earlier version when it is shared, and delivers to the person chosen now', async () => {
    const f = await fixture();
    await f.add('plan');
    f.home.grants.add('dave');
    const shared = await createDefaultActionExecutor().execute('artifact.access.grants.set',
      { artifactId: 'plan', principal: { kind: 'account', accountId: 'carol' }, accessLevel: 'view' },
      { surface: 'ui', authority: 'present_user', serverId: f.scope.serverId, expectedAccountId: accountId, actionRequestId: 'share' });
    if (!shared.ok) throw new Error(`Share refused: ${JSON.stringify(shared)}`);
    expect(await f.sealedFor('plan')).toEqual({ artifactId: 'plan', ownerAccountId: accountId });
    expect(f.home.holders('plan')).toEqual(['carol']);
  });

  it('passes the earlier comments on a Document and a Design on to the person a share names, and to nobody the Home adds', async () => {
    const f = await fixture();
    for (const id of ['plan', 'design']) await f.add(id, { ownerAccountId: accountId });
    expect(await f.comment('doc', 'plan', 'on-plan')).toMatchObject({ firstMessage: { localId: 'on-plan' } });
    expect(await f.comment('canvas', 'design', 'on-design')).toMatchObject({ firstMessage: { localId: 'on-design' } });
    f.home.grants.add('dave');
    for (const [artifactId, sent] of [['plan', ['on-plan carol']], ['design', ['on-plan carol', 'on-design carol']]] as const) {
      expect(await createDefaultActionExecutor().execute('artifact.access.grants.set',
        { artifactId, principal: { kind: 'account', accountId: 'carol' }, accessLevel: 'view' },
        { surface: 'ui', authority: 'present_user', serverId: f.scope.serverId, expectedAccountId: accountId, actionRequestId: `share-${artifactId}` })).toMatchObject({ ok: true });
      await vi.waitFor(() => expect(f.commentKeys).toEqual(sent));
    }
  });

  it.each(['share', 'placement'] as const)('keeps a Workflow of an earlier version usable after the %s that names it', async road => {
    const f = await fixture();
    const definitionId = '11111111-1111-4111-8111-111111111111';
    const execute = async (actionId: Parameters<ReturnType<typeof createDefaultActionExecutor>['execute']>[0], input: unknown) => {
      const result = await createDefaultActionExecutor().execute(actionId, input, { surface: 'ui', authority: 'present_user', serverId: f.scope.serverId, expectedAccountId: accountId, actionRequestId: actionId });
      if (!result.ok) throw new Error(`${actionId}: ${JSON.stringify(result)}`);
      return result.result;
    };
    await f.add(definitionId, undefined, {}, { header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Nightly' } },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) });
    if (road === 'share') await execute('artifact.access.grants.set', { artifactId: definitionId, principal: { kind: 'account', accountId: 'carol' }, accessLevel: 'view' });
    else {
      await f.record(shares => editSharedFolderV1(shares, 'folder', entry => ({ ...entry, audience: audience('carol') })));
      Object.assign(f.next, { items: [definitionId], gained: ['carol'] });
      await expect(placeArtifactInSharedFolder(f.scope, definitionId, 'folder', { shownAccountIds: ['carol'] })).resolves.toMatchObject({ ok: true });
    }
    const revision = { headerVersion: 2, bodyVersion: 1 };
    expect(f.home.rows.get(definitionId)).toMatchObject(revision);
    expect(f.home.holders(definitionId)).toEqual(['carol']);
    // What everybody with the key opens states the revision it really has.
    const opened = (await f.opened(definitionId))!;
    expect(opened.sealedFor).toEqual({ artifactId: definitionId, ownerAccountId: accountId });
    expect(workflowDefinitionArtifactSharingAdapterV1.canShare({ artifactId: definitionId, header: opened.header, revision })).toBe(true);
    expect(await execute('workflow.definition.get', { definitionId })).toMatchObject({ revision, metadata: { title: 'Nightly' } });
  });

  it('names a new Workflow when it is created, so sharing it saves nothing of it again', async () => {
    const f = await fixture();
    const definitionId = '11111111-1111-4111-8111-111111111111';
    const target = { surface: 'ui' as const, authority: 'present_user' as const, serverId: f.scope.serverId, expectedAccountId: accountId };
    const created = await createDefaultActionExecutor().execute('workflow.definition.create', { definitionId, definition, metadata: { title: 'Nightly' } }, { ...target, actionRequestId: 'create' });
    expect(created, JSON.stringify(created)).toMatchObject({ ok: true });
    const stored = f.home.rows.get(definitionId)!.header;
    const shared = await createDefaultActionExecutor().execute('artifact.access.grants.set', { artifactId: definitionId, principal: { kind: 'account', accountId: 'carol' }, accessLevel: 'view' }, { ...target, actionRequestId: 'share' });
    expect(shared, JSON.stringify(shared)).toMatchObject({ ok: true });
    expect(f.home.holders(definitionId)).toEqual(['carol']);
    expect(f.home.rows.get(definitionId)).toMatchObject({ header: stored, headerVersion: 1, bodyVersion: 1 });
  });
});
