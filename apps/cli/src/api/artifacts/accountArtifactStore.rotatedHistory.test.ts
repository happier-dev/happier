import { afterEach, describe, expect, it, vi } from 'vitest';
import { SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1 } from '@happier-dev/protocol/prompts/library/artifactFolderActionIdsV1';
import { ACCOUNT_RECOVERY_HISTORY_PATH_V1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';

import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { createTwiceReplacedRecoveryAccount } from '@/testkit/auth/rotatedRecoveryAccount';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { resolveVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { ArtifactRecipientKeyEnvelopeCommitInputV1Schema, type ArtifactRecipientKeyEnvelopeInputV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { createArtifactOwnerRecipientFixture, readCarrierMutation } from './accountArtifactStore.testkit';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_API_TOKEN']);
afterEach(() => { env.restore(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules(); });

const origin = 'https://rotated-home.test';
const homeId = 'srv_12345678901234567890123456789012';
const accountId = 'rotated-owner';
const token = (sid: string) => `e30.${Buffer.from(JSON.stringify({ sub: accountId, sid,
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.sig`;
const request = Object.assign(new Error('artifact request reached'), { code: 'test_artifact_request' });
const created = Object.assign(new Error('artifact create posted'), { code: 'test_artifact_created' });
const subjects = [{ kind: 'platformTarget', environmentId: 'env-api', targetLinkId: 'link-api' },
  { kind: 'platformTarget', environmentId: 'env-worker', targetLinkId: 'link-worker' }] as const;
const resolvedNotice = { accountId, source: { kind: 'plugin', pluginId: 'happier.triage', itemId: 'item-1' },
  title: 'Service recovered', type: 'decision', resolved: true } as const;
const openNotice = { ...resolvedNotice, source: { ...resolvedNotice.source, itemId: 'item-2' }, title: 'Service down', resolved: false } as const;

/** The Home's own storage rules: the owner's copies live on the item, others get their own, and a replaced copy is compared first. */
function keepingHome(readers: Record<string, Awaited<ReturnType<typeof enrolledReader>>>) {
  const rows = new Map<string, Record<string, unknown>>();
  const grants = new Set<string>();
  const envelopes = new Map<string, ArtifactRecipientKeyEnvelopeInputV1>();
  const keyCommits: ArtifactRecipientKeyEnvelopeInputV1[][] = [];
  const writes: string[] = [];
  const json = (status: number, data: unknown) => ({ status, data });
  return { rows, envelopes, keyCommits, writes,
    handle(method: string, pathname: string, body: unknown, config?: { headers?: unknown }) {
      const bearer = String((config?.headers as Record<string, unknown> | undefined)?.Authorization ?? '').slice('Bearer '.length);
      const caller = (JSON.parse(Buffer.from(bearer.split('.')[1]!, 'base64url').toString()) as { sub: string }).sub;
      const mutation = body === undefined ? {} : readCarrierMutation(body);
      const serve = (id: string): Record<string, unknown> => {
        const row = rows.get(id)!;
        const own = envelopes.get(`${id}:${caller}`);
        return caller === accountId ? row : { ...row, access: 'view', dataEncryptionKey: own?.encryptedDataKey,
          provenanceDataEncryptionKey: own?.encryptedProvenanceDataKey ?? null };
      };
      if (method === 'POST' && pathname === '/v1/artifacts/read') return artifactReadResponse(body, id => rows.has(id) ? serve(id) as { id: string } : null);
      if (method !== 'GET') writes.push(`${method} ${pathname}`);
      if (method === 'POST' && pathname === '/v1/artifacts') {
        const id = String(mutation.id);
        rows.set(id, { ...mutation, id, kindHint: null, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
          headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
        return json(200, rows.get(id));
      }
      if (method === 'PUT' && pathname === '/v1/artifact-folders/retained/access/grants') {
        const { principal } = mutation as { principal: { accountId: string } };
        grants.add(principal.accountId);
        return json(200, { folder: null, grants: [], prepare: [...rows.keys()].map(artifactId => ({
          artifactId, recipientAccountIds: [principal.accountId],
        })) });
      }
      const [, , , id, , leaf] = pathname.split('/') as string[];
      const row = rows.get(id!);
      if (!row) return json(404, { error: 'artifact_not_found' });
      if (method === 'GET' && leaf === undefined) return json(200, serve(id!));
      if (method === 'PUT' && leaf === 'grants') {
        const { principal } = mutation as { principal: { accountId: string } };
        grants.add(principal.accountId);
        return json(200, { artifactId: id, ownerAccountId: accountId, access: 'owner', grants: [], changed: true });
      }
      if (leaf === 'grants') return json(200, { artifactId: id, ownerAccountId: accountId, access: 'owner', grants: [] });
      if (leaf === 'recipients') return json(200, { artifactId: id, ownerAccountId: accountId, access: serve(id!).access, encryptionMode: 'e2ee',
        dataEncryptionKey: row.dataEncryptionKey, callerDataEncryptionKey: serve(id!).dataEncryptionKey,
        provenanceDataEncryptionKey: row.provenanceDataEncryptionKey ?? null, callerProvenanceDataEncryptionKey: serve(id!).provenanceDataEncryptionKey ?? null,
        recipients: [...grants].map(recipient => {
          const held = envelopes.get(`${id}:${recipient}`);
          return { ...readers[recipient]!.row, encryptedDataKey: held?.encryptedDataKey ?? null,
            encryptedProvenanceDataKey: held?.encryptedProvenanceDataKey ?? null,
            recipientContentPublicKeyFingerprint: held?.recipientContentPublicKeyFingerprint ?? null };
        }) });
      if (leaf === 'key-envelopes') {
        const input = ArtifactRecipientKeyEnvelopeCommitInputV1Schema.parse(body);
        if (input.expectedDataEncryptionKey !== row.dataEncryptionKey
          || (input.expectedProvenanceDataEncryptionKey ?? null) !== (row.provenanceDataEncryptionKey ?? null)) return json(409, { error: 'artifact_data_key_changed' });
        keyCommits.push([...input.recipientKeyEnvelopes]);
        for (const envelope of input.recipientKeyEnvelopes) {
          if (envelope.recipientAccountId !== accountId) envelopes.set(`${id}:${envelope.recipientAccountId}`, envelope);
          else rows.set(id!, { ...row, dataEncryptionKey: envelope.encryptedDataKey, provenanceDataEncryptionKey: envelope.encryptedProvenanceDataKey ?? null });
        }
        return json(200, { appliedRecipientAccountIds: input.recipientKeyEnvelopes.map(envelope => envelope.recipientAccountId), skippedRecipientAccountIds: [] });
      }
      const version = Number(row.bodyVersion) + 1;
      rows.set(id!, { ...row, ...mutation, id, headerVersion: version, bodyVersion: version, seq: version, updatedAt: version });
      return json(200, { success: true, headerVersion: version, bodyVersion: version });
    } };
}

/** Another person with their own current key. */
async function enrolledReader(readerId: string, secret: Uint8Array) {
  const projection = await createArtifactOwnerRecipientFixture({ homeId, accountId: readerId, accountSecret: secret });
  const verified = await resolveVerifiedResourceRecipientV1({ ...projection, homeId, accountId: readerId });
  if (!verified) throw new Error('Expected the signed reader');
  return { row: { ...projection, recipientAccountId: readerId, contentPublicKeyFingerprint: verified.bindingFingerprint,
    contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const } },
    credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: readerId })).toString('base64url')}.sig`, encryption: { type: 'legacy' as const, secret } } };
}

/** A terminal re-paired after the replacements, with real enrollment persistence, against one Home boundary. */
async function pairedHome(home: string) {
  env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: origin, HAPPIER_API_TOKEN: undefined });
  vi.resetModules();
  const account = await createTwiceReplacedRecoveryAccount({ homeId, accountId });
  const { default: axios } = await import('axios');
  const { persistTerminalEnrollmentCredential } = await import('@/auth/persistTerminalEnrollmentCredential');
  const { readStoredCredentialsForServerId } = await import('@/persistence');
  const { configuration } = await import('@/configuration');
  const { createAccountArtifactStore } = await import('./accountArtifactStore');

  const boundary = {
    servedHome: homeId,
    historyStatus: 200,
    historyReads: 0,
    artifactIds: [] as string[][],
    /** Artifact row reads answer from here; unset ids throw the request sentinel. */
    rowReads: null as null | ((artifactId: string) => { status: number; data: unknown }),
    createdIds: [] as string[],
    /** What the Home serves for the Account's encryption state; the original one is from before the replacements. */
    currentness: account.currentness as unknown,
    /** A Home that keeps Artifacts; without one, writes end at the sentinels. */
    artifacts: null as null | ReturnType<typeof keepingHome>,
  };
  vi.stubGlobal('fetch', vi.fn(async (input: Parameters<typeof fetch>[0]) => {
    expect(new URL(String(input)).pathname).toBe('/v1/features/authenticated');
    return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: boundary.servedHome } } });
  }));
  vi.spyOn(axios, 'get').mockImplementation(async (url: string, config) => {
    const { pathname } = new URL(url);
    if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: boundary.currentness };
    if (pathname === '/v1/artifacts' && boundary.rowReads) return { status: 200, data: artifactListResponse(url, []) };
    if (boundary.artifacts) return boundary.artifacts.handle('GET', pathname, undefined, config);
    const artifactId = pathname.split('/').at(-1)!;
    boundary.artifactIds.push([artifactId]);
    if (boundary.rowReads) return boundary.rowReads(artifactId);
    throw request;
  });
  vi.spyOn(axios, 'put').mockImplementation(async (url: string, body: unknown, config) => {
    if (!boundary.artifacts) throw request;
    return boundary.artifacts.handle('PUT', new URL(url).pathname, body, config);
  });
  vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown, config) => {
    const { pathname } = new URL(url);
    if (pathname === ACCOUNT_RECOVERY_HISTORY_PATH_V1) {
      boundary.historyReads += 1;
      if (boundary.historyStatus !== 200 || (body as { homeId?: string }).homeId !== homeId) return { status: 404, data: {} };
      return { status: 200, data: account.history };
    }
    if (boundary.artifacts) return boundary.artifacts.handle('POST', pathname, body, config);
    if (boundary.rowReads && pathname.startsWith('/v1/artifacts')) {
      boundary.createdIds.push(String(readCarrierMutation(body).id));
      throw created;
    }
    const ids = (body as { artifactIds?: string[] }).artifactIds;
    if (ids) boundary.artifactIds.push(ids);
    throw request;
  });

  await persistTerminalEnrollmentCredential({ token: token('paired'), runtimeOrigin: origin,
    opened: { type: 'rotatedContent', contentRoot: account.contentRoot, recoveryLocator: account.locator, authenticated: true } });
  const restored = await readStoredCredentialsForServerId(configuration.activeServerId);
  expect(restored?.encryption?.type).toBe('rotatedContent');
  // Pairing read the history once, to keep the original key; every case counts its own reads.
  expect(boundary.historyReads).toBe(1);
  boundary.historyReads = 0;
  const store = (credentials: NonNullable<typeof restored>) => createAccountArtifactStore({
    credentials, serverIdentityId: homeId, getAccountEncryptionMode: async () => 'e2ee' });
  if (restored?.encryption?.type !== 'rotatedContent') throw new Error('Expected the current root');
  // Pairing went on without the history, so this sign-in holds only the current root.
  const { legacyContentKey: _original, ...currentRoot } = restored.encryption;
  const withoutOriginal = { ...restored, encryption: currentRoot };
  return { account, boundary, restored, withoutOriginal, store,
    originalStore: store({ token: token('original'), encryption: { type: 'legacy', secret: account.original } }),
    pairedStore: store(restored!) };
}

describe('accountArtifactStore writes to an Artifact encrypted before a recovery-key replacement', () => {
  const header = { kind: 'prompt_doc.v2', title: 'Before' };
  const savedBy = { kind: 'person' as const, accountId };

  /** Created by the original key's own store, then opened by a terminal that only has the current key. */
  async function retained(home: string) {
    const carol = await enrolledReader('carol', new Uint8Array(32).fill(91));
    const f = await pairedHome(home);
    const artifacts = keepingHome({ carol });
    f.boundary.artifacts = artifacts;
    f.boundary.currentness = f.account.originalCurrentness;
    const create = async (title: string) => (await f.originalStore.create({ header: { ...header, title }, body: title, savedBy })).artifactId;
    const artifactId = await create('Before');
    const otherId = await create('Other');
    f.boundary.currentness = f.account.currentness;
    artifacts.writes.length = 0;
    const openAs = async (credentials: Parameters<typeof import('@/api/encryption/resourceDataKey').openResourceDataKeyEnvelope>[0]['credentials'], envelope: unknown,
      purpose: 'artifact' | 'artifact-provenance' = 'artifact') => {
      const { openResourceDataKeyEnvelope } = await import('@/api/encryption/resourceDataKey');
      return openResourceDataKeyEnvelope({ credentials, dataEncryptionKey: String(envelope), purpose });
    };
    return { ...f, artifacts, artifactId, otherId, carol, openAs, original: { encryption: { type: 'legacy' as const, secret: f.account.original } } };
  }

  it('refreshes the owner\'s copies on the first edit, keeps the same keys, and lets a new person read after a share', async () => {
    await withTempDir('rotated-artifact-write-', async home => {
      const f = await retained(home);
      const before = f.artifacts.rows.get(f.artifactId)!;
      expect(before.provenanceDataEncryptionKey).toEqual(expect.any(String));
      const read = await f.pairedStore.read(f.artifactId);
      expect(read).toMatchObject({ body: 'Before' });
      expect(f.artifacts.writes).toEqual([]);

      expect(await f.pairedStore.update({ artifactId: f.artifactId, expectedRevision: read!.revision, header, body: 'After', savedBy }))
        .toMatchObject({ ok: true });
      const after = f.artifacts.rows.get(f.artifactId)!;
      for (const [field, purpose] of [['dataEncryptionKey', 'artifact'], ['provenanceDataEncryptionKey', 'artifact-provenance']] as const) {
        const key = await f.openAs(f.restored, after[field], purpose);
        expect(key).not.toBeNull();
        expect(key).toEqual(await f.openAs(f.original, before[field], purpose));
      }
      expect(f.artifacts.keyCommits.map(commit => commit.map(envelope => envelope.recipientAccountId))).toEqual([[accountId]]);

      await expect(f.pairedStore.accessGrants.set({ artifactId: f.artifactId, principal: { kind: 'account', accountId: 'carol' }, accessLevel: 'view' }))
        .resolves.not.toHaveProperty('preparation');
      expect(await f.store(f.carol.credentials).read(f.artifactId, { includeSharedAudience: false })).toMatchObject({ body: 'After', access: 'view' });
      expect(f.artifacts.keyCommits.slice(1).map(commit => commit.map(envelope => envelope.recipientAccountId))).toEqual([['carol']]);
    });
  });

  it('shares an older Artifact before any edit', async () => {
    await withTempDir('rotated-artifact-share-', async home => {
      const f = await retained(home);
      await f.pairedStore.accessGrants.set({ artifactId: f.otherId, principal: { kind: 'account', accountId: 'carol' }, accessLevel: 'view' });
      expect(await f.store(f.carol.credentials).read(f.otherId, { includeSharedAudience: false })).toMatchObject({ body: 'Other' });
    });
  });
  it('shares an older Artifact through its folder before any edit', async () => {
    await withTempDir('rotated-folder-share-', async home => {
      const f = await retained(home);
      const result = await f.pairedStore.executeSharedFolderAction(SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1.setGrant,
        { folderId: 'retained', principal: { kind: 'account', accountId: 'carol' }, accessLevel: 'view' }, { keyholder: true });
      expect(result).toHaveProperty('keyPreparation', { preparedPairs: 2, skippedPlain: 0, failedArtifactIds: [] });
      expect(await f.store(f.carol.credentials).read(f.otherId, { includeSharedAudience: false })).toMatchObject({ body: 'Other' });
    });
  });
});

describe('accountArtifactStore private source ids through the Home recovery history', () => {
  it('reaches the original Artifacts from a re-paired terminal after two replacements, with one history read per operation', async () => {
    await withTempDir('rotated-source-ids-', async home => {
      const { boundary, withoutOriginal, store, originalStore, pairedStore } = await pairedHome(home);

      // Each operation derives its ids once; a sign-in that holds the original key needs no history.
      const ids = async (target: ReturnType<typeof store>) => {
        boundary.artifactIds.length = 0;
        const sourceId = await target.resolvePrivateSourceId('approval-occurrence');
        await expect(target.writeNotice(resolvedNotice)).rejects.toBe(request);
        await target.readOpenServiceHealthNoticeKeys({ accountId, subjects: [...subjects] });
        return { sourceId, requests: boundary.artifactIds.map(batch => [...batch]) };
      };
      const before = await ids(originalStore);
      expect(boundary.historyReads).toBe(0);
      expect(before.requests.at(-1)).toHaveLength(2);
      await expect(ids(pairedStore)).resolves.toEqual(before);
      expect(boundary.historyReads).toBe(0);
      await expect(ids(store(withoutOriginal))).resolves.toEqual(before);
      expect(boundary.historyReads).toBe(3);

      // No authorized original history: the typed cause, and no Artifact request.
      const refusals: Array<[string, () => void, typeof withoutOriginal]> = [
        ['missing history', () => { boundary.historyStatus = 404; }, withoutOriginal],
        ['another Home', () => { boundary.historyStatus = 200; boundary.servedHome = 'srv_00000000000000000000000000000000'; }, withoutOriginal],
        ['an API token', () => { boundary.servedHome = homeId; }, Object.defineProperty({ ...withoutOriginal }, 'credentialProvenance', { value: 'api_token' })],
      ];
      for (const [, arrange, credentials] of refusals) {
        arrange();
        boundary.artifactIds.length = 0;
        await expect(store(credentials).writeNotice(resolvedNotice)).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
        expect(boundary.artifactIds).toEqual([]);
      }
      expect(boundary.historyReads).toBe(5);
    });
  });

  it('creates an absent notice under the original id after a creation conflict, on one history read', async () => {
    await withTempDir('rotated-notice-create-', async home => {
      const { boundary, store, withoutOriginal, originalStore } = await pairedHome(home);
      await expect(originalStore.writeNotice(openNotice)).rejects.toBe(request);
      const [[originalId]] = boundary.artifactIds;

      // Absent when the operation reads it, present when creation checks it once, then absent again.
      const reads = new Map<string, number>();
      boundary.rowReads = artifactId => {
        const read = (reads.get(artifactId) ?? 0) + 1;
        reads.set(artifactId, read);
        return read === 2
          ? { status: 200, data: { id: artifactId, header: 'sealed', body: 'sealed', dataEncryptionKey: 'sealed',
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, publicAudience: 'none',
            ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee' } }
          : { status: 404, data: {} };
      };
      boundary.artifactIds.length = 0;
      await expect(store(withoutOriginal).writeNotice(openNotice)).rejects.toBe(created);
      expect(reads.get(originalId!)).toBe(4);
      expect(new Set(boundary.artifactIds.flat())).toEqual(new Set([originalId]));
      expect(boundary.createdIds).toEqual([originalId]);
      expect(boundary.historyReads).toBe(1);
    });
  });
});
