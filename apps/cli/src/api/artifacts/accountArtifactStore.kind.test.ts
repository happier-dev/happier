import { randomBytes } from 'node:crypto';
import { x25519 } from '@noble/curves/ed25519';
import { encodeBase64, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { encryptWithDataKey } from '@/api/encryption';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { decodeArtifactUploadMetadataV1 } from '@happier-dev/transfers';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, ArtifactKindCoverageV1Schema, decodeArtifactKindV1, deriveArtifactStoredKindV1, DESIGN_WORK_ARTIFACT_KIND_V1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { REPORT_SNAPSHOT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { createAccountArtifactStore, encodeAccountArtifactListCursor } from './accountArtifactStore';

const { get, post } = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('@/api/client/credentialAxios', () => ({ default: { get, post } }));

const skillHeader = { v: 1, kind: 'prompt_bundle.v2', bundleSchemaId: 'skills.skill_md_v1', title: 'Skill' };
const skillBody = JSON.stringify({ v: 1, entries: [{ path: 'SKILL.md', contentKind: 'utf8',
  contentBase64: Buffer.from('---\nname: sample\ndescription: useful\n---\nInstructions').toString('base64') }], createdAtMs: 1, updatedAtMs: 1 });
const artifactId = '11111111-1111-4111-8111-111111111111';
function row(id: string, header: Readonly<Record<string, unknown>>, updatedAt: number) {
  return { id, ownerAccountId: 'owner', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(header),
    body: encodePlainArtifactStoredContent({ body: 'original' }), headerVersion: 1, bodyVersion: 1,
    seq: updatedAt, createdAt: updatedAt, updatedAt };
}
function store(supported = true) {
  const input = { credentials: { token: 'synthetic-token', encryption: null },
    getAccountEncryptionMode: async () => 'plain' as const,
    resolveServerFeaturesSnapshot: () => ({ status: 'ready' as const, features: FeaturesResponseSchema.parse({
      features: { artifacts: { queryHints: { enabled: supported } } }, capabilities: {},
    }) }) };
  return createAccountArtifactStore(input);
}
describe('Account Artifact coarse kind transport', () => {
  beforeEach(() => { get.mockReset(); post.mockReset(); });

  it('supplies the snapshot kind required by signed Digest publication without optional index hints', async () => {
    const header = { kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1, v: 1, title: 'Board digest' };
    const artifacts = createAccountArtifactStore({
      accountContent: { accountId: 'owner', encryption: null },
      getAccountEncryptionMode: async () => 'plain',
    });
    post.mockImplementation(async (_url: string, input: { id: string; kind?: string }) => {
      if (input.kind !== deriveArtifactStoredKindV1(header)) return { status: 403, data: { error: 'action_forbidden' } };
      return { status: 200, data: { id: input.id, success: true, headerVersion: 1, bodyVersion: 1 } };
    });
    const authorizationHeaders = vi.fn(async () => ({ 'x-happier-action-execution-authorization': 'signed-fixture' }));

    await expect(artifacts.create({ header, body: 'snapshot', creationSource: 'reports.board.digest/request', authorizationHeaders }))
      .resolves.toMatchObject({ artifactId: expect.any(String) });
    expect(authorizationHeaders).toHaveBeenCalledWith({ method: 'POST', path: '/v1/artifacts',
      body: expect.objectContaining({ kind: deriveArtifactStoredKindV1(header) }) });
  });

  it('publishes the admitted private Environment candidate when optional Artifact query hints are unavailable', async () => {
    const header = { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Private Environment' };
    const artifacts = store(false);
    post.mockImplementation(async (_url: string, input: { id: string; kind?: string }) => {
      if (input.id !== artifactId || input.kind !== DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1) {
        return { status: 401, data: { error: 'invalid_token', authorizationRefusal: 'verification_purpose' } };
      }
      return { status: 200, data: { id: input.id, headerVersion: 1, bodyVersion: 1 } };
    });
    const authorizationHeaders = async () => ({ authorization: 'Bearer synthetic-token', 'x-happier-action-execution-authorization': 'signed-environment-update' });

    await expect(artifacts.create({ artifactId, header, body: 'private configuration', authorizationHeaders }))
      .resolves.toMatchObject({ artifactId, revision: { headerVersion: 1, bodyVersion: 1 } });
  });

  it('pages an admitted locked Team row without opening Account content material', async () => {
    const getAccountEncryptionMode = vi.fn(async () => 'e2ee' as const);
    const artifacts = createAccountArtifactStore({ credentials: { token: 'synthetic-token', encryption: null },
      getAccountEncryptionMode });
    get.mockResolvedValue({ status: 200, data: { items: [{ id: artifactId, ownerAccountId: 'another-owner',
      access: 'view', publicAudience: 'none', encryptionMode: 'e2ee', kind: null, sharedWithTeamScope: 'group',
      availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }],
      hasUnclassified: false, coverage: { status: 'complete', unclassifiedCount: 0 } } });
    const page = await artifacts.list({ sharedWithTeamId: 'team-a', teamResourceKind: 'otherArtifacts', limit: 1 });
    expect(page.items).toEqual([expect.objectContaining({ artifactId, header: {}, sharedWithTeamScope: 'group',
      availability: { kind: 'locked', reason: 'encryption_material_unavailable' } })]);
    expect(page.nextCursor).toBeDefined();
    expect(page.coverage).toBe('partial');
    expect(getAccountEncryptionMode).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(1);
    const query = new URL(get.mock.calls[0]![0]).searchParams;
    expect(Object.fromEntries(query)).toMatchObject({ sharedWithTeamId: 'team-a', teamResourceKind: 'otherArtifacts', limit: '1' });
    expect(query.has('includeBody')).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it('preserves the Team bucket owner unavailable refusal at the CLI receiver', async () => {
    get.mockResolvedValue({ status: 503, data: { error: 'artifact_content_unavailable' } });
    await expect(store().list({ sharedWithTeamId: 'team-a', teamResourceKind: 'projectDocuments' }))
      .rejects.toMatchObject({ code: 'artifact_content_unavailable', status: 503 });
  });

  it('rejects an unscoped legacy Home response for a shared Folder list', async () => {
    const options = { sharedFolderId: 'launch', kinds: ['design_work.v1'], limit: 1 };
    const page = { items: [row(artifactId, { kind: 'design_work.v1', title: 'Launch', v: 1 }, 1)],
      hasUnclassified: false, coverage: { status: 'complete', unclassifiedCount: 0 } };
    get.mockResolvedValueOnce({ status: 200, data: page });
    await expect(store().list(options)).rejects.toMatchObject({ code: 'artifact_content_unavailable' });
    get.mockResolvedValueOnce({ status: 200, data: { ...page, sharedFolderId: 'launch' } });
    const exact = await store().list(options);
    expect(exact.items).toMatchObject([{ artifactId }]);
    expect(new URL(get.mock.calls.at(-1)![0]).searchParams.get('sharedFolderId')).toBe('launch');
  });
  it('reads a filtered page with additive coverage fields', async () => {
    const coverage = { status: 'complete', unclassifiedCount: 0 };
    get.mockResolvedValue({ status: 200, data: {
      items: [row(artifactId, { kind: 'design_work.v1', title: 'Launch', v: 1 }, 1)],
      hasUnclassified: false, coverage: { ...coverage, futureField: true },
    } });

    const page = await store().list({ kinds: ['design_work.v1'], limit: 1 });

    expect(page.items).toMatchObject([{ artifactId }]);
    expect(page.kindCoverage).toEqual(coverage);
  });

  it('reads received templates as one header page without legacy or body demand', async () => {
    const selected = { ...row(artifactId, { kind: 'bot_template.v1', title: 'Received' }, 1), access: 'view' };
    const header = { ...selected };
    Reflect.deleteProperty(header, 'body');
    get.mockResolvedValue({ status: 200, data: { items: [header], hasUnclassified: true,
      coverage: { status: 'partial', unclassifiedCount: 1, reason: 'unclassified_legacy_rows' } } });
    const options = { audience: 'received' as const, kinds: ['bot_template.v1'], limit: 1 };
    const page = await store().list(options);
    expect(page.items.map(item => item.artifactId)).toEqual([artifactId]);
    expect(page.coverage).toBe('partial');
    expect(get).toHaveBeenCalledTimes(1);
    const query = new URL(get.mock.calls[0]![0]).searchParams;
    expect(query.get('audience')).toBe('received');
    expect(query.get('limit')).toBe('1');
    expect(query.has('includeBody')).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it('retains admitted Team audience through list, selected header and exact body reads', async () => {
    const shared = { ...row(artifactId, { kind: 'workflow-definition.v1', title: 'Review' }, 1), sharedTeamIds: ['team-a'] };
    const header = { ...shared };
    Reflect.deleteProperty(header, 'body');
    get.mockImplementation(async (url: string) => ({ status: 200, data: new URL(url).pathname === '/v1/artifacts' ? [shared] : shared }));
    post.mockResolvedValue({ status: 200, data: { projection: 'headers', items: [{ artifactId, ok: true, artifact: header }] } });
    const artifacts = store();
    expect((await artifacts.list({})).items[0]).toMatchObject({ artifactId, sharedTeamIds: ['team-a'] });
    expect(await artifacts.readHeader(artifactId)).toMatchObject({ artifactId, sharedTeamIds: ['team-a'] });
    expect(await artifacts.read(artifactId)).toMatchObject({ artifactId, sharedTeamIds: ['team-a'] });
  });

  it('commits approval state and Session identity with each header transition', async () => {
    const open = { kind: 'approval_request.v1', title: 'Private review', approvalStatus: 'open', sessionId: 'session-1' };
    get.mockResolvedValue({ status: 200, data: row(artifactId, open, 1) });
    post.mockResolvedValue({ status: 200, data: { id: artifactId, success: true, headerVersion: 2, bodyVersion: 2 } });
    const artifacts = store();
    await artifacts.create({ artifactId, header: open, body: 'private open request' });
    await artifacts.update({ artifactId, header: { ...open, approvalStatus: 'executed' }, body: 'private receipt',
      expectedRevision: { headerVersion: 1, bodyVersion: 1 } });
    expect(post.mock.calls.map(([, wire]) => ({ approvalState: wire.approvalState, approvalSessionId: wire.approvalSessionId })))
      .toEqual([{ approvalState: 'open', approvalSessionId: 'session-1' }, { approvalState: 'executed', approvalSessionId: 'session-1' }]);
  });

  it('sends classification for create, update, binary upload and restore', async () => {
    const current = { ...row(artifactId, skillHeader, 1), body: encodePlainArtifactStoredContent({ body: skillBody }) };
    get.mockImplementation(async (url: string) => ({ status: 200, data: new URL(url).pathname.endsWith('/revisions/1')
      ? { bodyVersion: 1, body: current.body, createdAt: 1, sizeBytes: 8 }
      : current }));
    post.mockImplementation(async (_url: string, input: unknown) => {
      const wire = Buffer.isBuffer(input)
        ? decodeArtifactUploadMetadataV1(input.subarray(0, input.indexOf(10)))
        : input;
      expect(wire).toEqual(expect.objectContaining(Buffer.isBuffer(input)
        ? { artifactKind: 'v1:other:ordinary.v1' } : { kind: 'v1:skill:prompt_bundle.v2' }));
      return { status: 200, data: { id: artifactId, success: true, headerVersion: 2, bodyVersion: 2 } };
    });
    const artifacts = store();
    await artifacts.create({ artifactId, header: skillHeader, body: skillBody });
    await artifacts.update({ artifactId, header: skillHeader, body: skillBody, expectedRevision: { headerVersion: 1, bodyVersion: 1 } });
    await artifacts.create({ artifactId, header: { kind: 'ordinary.v1' }, binary: { bytes: new Uint8Array([1, 2]), mime: 'application/octet-stream' } });
    await artifacts.update({ artifactId, header: { kind: 'ordinary.v1' }, binary: { bytes: new Uint8Array([3, 4]), mime: 'application/octet-stream' },
      expectedRevision: { headerVersion: 1, bodyVersion: 1 } });
    await expect(artifacts.revisions.restore({ artifactId, bodyVersion: 1, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }))
      .resolves.toMatchObject({ ok: true });
    expect(post).toHaveBeenCalledTimes(5);
  });

  it('classifies Workflow publication copies even when optional query hints are unavailable', async () => {
    const header = { kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, publication: true, definitionId: artifactId,
      revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Review workflow' } };
    const body = JSON.stringify({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
      definition: { version: 1, inputs: [], defaults: {}, blocks: [
        { kind: 'step', id: 'step-1', document: { text: 'Review the draft', references: [], attachments: [] },
          input: [], result: { kind: 'text' } },
      ] } });
    get.mockResolvedValue({ status: 200, data: { ...row(artifactId, header, 1), body: encodePlainArtifactStoredContent({ body }) } });
    post.mockImplementation(async (_url: string, input: { kind?: string }) => {
      expect(decodeArtifactKindV1(input.kind)).toMatchObject({ classified: true, kindHint: 'workflow-publication.v1' });
      return { status: 200, data: { id: artifactId, success: true, headerVersion: 2, bodyVersion: 2 } };
    });
    const artifacts = store(false);
    await artifacts.create({ artifactId, header, body });
    await expect(artifacts.update({ artifactId, header, body, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }))
      .resolves.toMatchObject({ ok: true });
  });

  it.each([APPROVAL_PROFILE_ARTIFACT_KIND_V1, REPORT_SNAPSHOT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1])(
    'keeps the %s kind Home reads on create, update and restore when query hints are unavailable', async kind => {
    const header = { kind, title: 'Private' };
    const current = row(artifactId, header, 1);
    get.mockImplementation(async (url: string) => ({ status: 200, data: new URL(url).pathname.endsWith('/revisions/1')
      ? { bodyVersion: 1, body: current.body, createdAt: 1, sizeBytes: 8 } : current }));
    const sent: unknown[] = [];
    post.mockImplementation(async (_url: string, input: { kind?: string }) => {
      sent.push(input.kind);
      return { status: 200, data: { id: artifactId, success: true, headerVersion: 2, bodyVersion: 2 } };
    });
    const artifacts = store(false);
    const expectedRevision = { headerVersion: 1, bodyVersion: 1 };
    await artifacts.create({ artifactId, header, body: 'original' });
    await artifacts.update({ artifactId, header, body: 'edited', expectedRevision });
    await artifacts.revisions.restore({ artifactId, bodyVersion: 1, expectedRevision });
    const stored = deriveArtifactStoredKindV1(header);
    expect(sent).toEqual([stored, stored, stored]);
  });

  it('keeps the existing encrypted Design kind on signed update and restore without a features snapshot', async () => {
    const machineKey = randomBytes(32);
    const publicKey = x25519.getPublicKey(machineKey);
    const dataKey = randomBytes(32);
    const dataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'artifact', suite: 'legacy', dataKey, recipientPublicKey: publicKey, randomBytes,
    }));
    const header = { v: 1, title: 'Pinned Design', kind: DESIGN_WORK_ARTIFACT_KIND_V1 };
    const kind = deriveArtifactStoredKindV1(header);
    const encode = (value: unknown) => encodeBase64(encryptWithDataKey(value, dataKey));
    const current = { ...row(artifactId, header, 1), encryptionMode: 'e2ee', dataEncryptionKey,
      kind: 'other', kindHint: header.kind, header: encode(header), body: encode({ body: 'original' }) };
    get.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      if (path === `/v1/artifacts/${artifactId}/revisions/1`) {
        return { status: 200, data: { bodyVersion: 1, body: current.body, createdAt: 1, sizeBytes: 8 } };
      }
      if (path === `/v1/artifacts/${artifactId}/access/recipients`) {
        return { status: 200, data: { artifactId, ownerAccountId: 'owner', access: 'owner', encryptionMode: 'e2ee',
          dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey, recipients: [] } };
      }
      if (path !== `/v1/artifacts/${artifactId}`) throw new Error(`Unexpected Artifact read: ${path}`);
      return { status: 200, data: current };
    });
    post.mockImplementation(async (_url: string, wire: { kind?: string; expectedHeaderVersion?: number; expectedBodyVersion?: number }) =>
      wire.kind === kind && wire.expectedHeaderVersion === 1 && wire.expectedBodyVersion === 1
        ? { status: 200, data: { id: artifactId, success: true, headerVersion: 2, bodyVersion: 2 } }
        : { status: 400, data: { error: 'Invalid parameters' } });
    const artifacts = createAccountArtifactStore({ credentials: { token: 'synthetic-token',
      encryption: { type: 'dataKey', publicKey, machineKey } }, serverIdentityId: 'kind-write-home',
      getAccountEncryptionMode: async () => 'e2ee' });
    const authorizationHeaders = async () => ({ authorization: 'Bearer synthetic-token',
      'x-happier-action-execution-authorization': 'signed-fixture' });
    const expectedRevision = { headerVersion: 1, bodyVersion: 1 };
    const updated = await artifacts.update({ artifactId, header, body: 'updated Design', authorizationHeaders, expectedRevision });
    const restored = await artifacts.revisions.restore({ artifactId, bodyVersion: 1, expectedRevision });
    const advanced = { ok: true, revision: { headerVersion: 2, bodyVersion: 2 } };
    expect({ updated, restored }).toMatchObject({ updated: advanced, restored: advanced });
  });

  it('omits unsupported optional hints on normal create, update, binary upload and restore without refusing content', async () => {
    const current = { ...row(artifactId, skillHeader, 1), body: encodePlainArtifactStoredContent({ body: skillBody }) };
    get.mockImplementation(async (url: string) => ({ status: 200, data: new URL(url).pathname.endsWith('/revisions/1')
      ? { bodyVersion: 1, body: current.body, createdAt: 1, sizeBytes: 8 } : current }));
    post.mockImplementation(async (_url: string, input: unknown) => {
      const upload = Buffer.isBuffer(input);
      const wire = upload ? decodeArtifactUploadMetadataV1(input.subarray(0, input.indexOf(10))) : input;
      expect(wire).not.toHaveProperty(upload ? 'artifactKind' : 'kind');
      return { status: 200, data: { id: artifactId, success: true, headerVersion: 2, bodyVersion: 2 } };
    });
    const artifacts = store(false);
    await artifacts.create({ artifactId, header: skillHeader, body: skillBody });
    await expect(artifacts.update({ artifactId, header: skillHeader, body: skillBody, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }))
      .resolves.toMatchObject({ ok: true });
    await artifacts.create({ artifactId, header: { kind: 'ordinary.v1' }, binary: { bytes: new Uint8Array([1, 2]), mime: 'application/octet-stream' } });
    await expect(artifacts.update({ artifactId, header: { kind: 'ordinary.v1' }, binary: { bytes: new Uint8Array([3, 4]), mime: 'application/octet-stream' },
      expectedRevision: { headerVersion: 1, bodyVersion: 1 } })).resolves.toMatchObject({ ok: true });
    await expect(artifacts.revisions.restore({ artifactId, bodyVersion: 1, expectedRevision: { headerVersion: 1, bodyVersion: 1 } }))
      .resolves.toMatchObject({ ok: true });
    expect(post).toHaveBeenCalledTimes(5);
  });

  it('preserves private content when a supported optional discriminator cannot fit its metadata column', async () => {
    const header = { kind: 'x'.repeat(192), title: 'Private content remains valid' };
    const current = row(artifactId, header, 1);
    get.mockResolvedValue({ status: 200, data: current });
    post.mockImplementation(async (_url: string, wire: unknown) => {
      expect(wire).not.toHaveProperty('kind');
      return { status: 200, data: { id: artifactId, success: true, headerVersion: 2, bodyVersion: 2 } };
    });
    const artifacts = store();
    await expect(artifacts.create({ artifactId, header, body: 'Private body' })).resolves.toMatchObject({ artifactId });
    await expect(artifacts.update({ artifactId, header, body: 'Private body', expectedRevision: { headerVersion: 1, bodyVersion: 1 } }))
      .resolves.toMatchObject({ ok: true });
  });

  it('reads only classified skill pages and retains filtered pagination', async () => {
    const rows = Array.from({ length: 501 }, (_, i) => row(`skill-${i}`, skillHeader, 501 - i));
    const queries: URLSearchParams[] = [];
    get.mockImplementation(async (url: string) => {
      const query = new URL(url).searchParams;
      queries.push(query);
      if (query.has('unclassified')) return { status: 200, data: { items: [], hasUnclassified: false } };
      expect(query.get('kind')).toBe('skill');
      return { status: 200, data: { items: query.has('cursor') ? rows.slice(500) : rows.slice(0, 500), hasUnclassified: false } };
    });
    const page = await store().list({ coarseKind: 'skill', limit: 1 });
    expect(page.items.map(item => item.artifactId)).toEqual(['skill-0']);
    expect(page.coverage).toBe('complete');
    expect(page.nextCursor).toBe(encodeAccountArtifactListCursor({ artifactId: 'skill-0', updatedAt: 501 }));
    expect(queries).toHaveLength(1);
  });

  it('merges readable legacy skill headers before paging without metadata writes or an inventory fallback', async () => {
    const known = row('known', skillHeader, 1);
    const newerLegacy = row('unclassified', skillHeader, 502);
    const kinds: Array<string | null> = [];
    get.mockImplementation(async (url: string) => {
      const query = new URL(url).searchParams;
      kinds.push(query.get('kind') ?? query.get('unclassified'));
      expect(query.has('kind') || query.has('unclassified')).toBe(true);
      expect(query.has('includeBody')).toBe(false);
      return { status: 200, data: { items: query.has('unclassified') ? [newerLegacy] : [known], hasUnclassified: true,
        coverage: ArtifactKindCoverageV1Schema.parse({ status: 'partial', unclassifiedCount: 1, reason: 'unclassified_legacy_rows' }) } };
    });
    post.mockResolvedValue({ status: 409, data: { success: false, error: 'version-mismatch' } });
    const artifacts = store();
    const first = await artifacts.list({ coarseKind: 'skill', limit: 1 });
    expect(first.items.map(item => item.artifactId)).toEqual(['unclassified']);
    expect(first.items[0]).not.toHaveProperty('body');
    expect(first.nextCursor).toBe(encodeAccountArtifactListCursor({ artifactId: 'unclassified', updatedAt: 502 }));
    expect(first.coverage).toBe('complete');
    expect(first.kindCoverage?.status).toBe('partial');
    expect(kinds).toEqual(['skill', 'coarse']);
    expect(post).not.toHaveBeenCalled();
  });

  it('refuses a filtered response that omits its completeness witness', async () => {
    get.mockResolvedValue({ status: 200, data: { items: [] } });
    await expect(store().list({ coarseKind: 'skill', limit: 1 })).rejects.toMatchObject({ code: 'list_failed' });
  });

  it('refuses an unfiltered response missing authenticated Artifact authority', async () => {
    // Retained ciphertext from server-v0.2.16-preview.1
    // (22ac8263cfdbcdb845441b9044ff18199cf7652e) is valid stored data.
    // Missing current Home authority must still be refused before opening it.
    get.mockImplementation(async (url: string) => {
      expect(new URL(url).searchParams.has('kind')).toBe(false);
      return { status: 200, data: [{ id: 'retained-0.2',
        header: 'AAEBAQEBAQEBAQEBAQ3D1uj43px+uLGuchVFGVDEkm6RfN1IfDZnIg4T0WCK4Ih8wul2qaIqCzhu40TM8/10hyBxnIk+zjfCKuxZp+HAkzJVLPYUHU1qOQ7EUGS6LvI+dmsnbtYcvYynDW3Ibd9W',
        dataEncryptionKey: 'AKwBsiCehjVPuFMje13g9PqxPH/L9DOmHAGTaWF/7PELBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEFp2vL9F4qtFp456Ip/CLBk3sduq0hPJdydpvcpyDvxcC/u5pBQ8RJx6w/6IzrX2B',
        headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }] };
    });
    await expect(store().list({ limit: 1 }))
      .rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
  });
});
