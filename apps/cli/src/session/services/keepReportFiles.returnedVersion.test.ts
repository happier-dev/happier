import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArtifactReturnedV1, ReturnedCheckV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { createWorkflowDefinitionActions } from '@happier-dev/protocol/actions/executor/workflowDefinitions';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { SessionUpdatePostInputV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { ARTIFACT_UPLOAD_PATH_V1 } from '@happier-dev/transfers';

import { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createKeepingArtifactHome, readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createEnrolledAccountFixture } from '@/testkit/auth/enrolledAccount';
import { createAccountEncryptionCurrentnessRequestFixture, createAccountSealCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const accountId = 'installed-owner';
const homeId = 'srv_returned_version_home';
const machineId = 'report-machine';
const sessionId = 'first-worker';
const token = `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
const legacyReturn = { v: 1, at: 1, by: { kind: 'session', id: 'previous-worker' }, forSessionId: 'previous-lead' } as const;

describe('existing entries listed in a worker report', () => {
  let enrolled: Awaited<ReturnType<typeof createEnrolledAccountFixture>>;
  let seal: Awaited<ReturnType<typeof createAccountSealCurrentnessFixture>>;
  let directory: string;
  let mode: 'plain' | 'e2ee';
  let home: ReturnType<typeof createKeepingArtifactHome>;
  let attempted: Record<string, unknown>[];
  let entryReads: string[];
  let beforeWrite: (() => Promise<void>) | undefined;
  let refuseWrite: boolean;
  let hidden: Set<string>;
  const credentials = () => ({ token, encryption: mode === 'plain' ? null : enrolled.encryption });
  const store = () => createAccountArtifactStore({
    credentials: credentials(), serverIdentityId: homeId, getAccountEncryptionMode: async () => mode,
  });
  const reopen = (id: string) => store().read(id, { includeSharedAudience: false, prepareRecipients: false });

  beforeAll(async () => {
    enrolled = await createEnrolledAccountFixture({ homeId, accountId, recoverySecret: new Uint8Array(32).fill(17) });
    seal = await createAccountSealCurrentnessFixture({ token, encryption: enrolled.encryption }, homeId);
  });

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'report-artifact-version-'));
    mode = 'plain';
    home = createKeepingArtifactHome(accountId, {});
    attempted = [];
    entryReads = [];
    beforeWrite = undefined;
    refuseWrite = false;
    hidden = new Set();
    await updateMachineRegistration(() => ({ machineId, accountId }));
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.startsWith('/v2/sessions/')) {
        const id = pathname.split('/').at(-1)!;
        const record = createSessionRecordFixture({ id, encryptionMode: 'plain', metadata: JSON.stringify({ machineId, path: directory }) });
        return { status: 200, data: { session: { ...record, manager: { sessionId: `${id}-lead` } } } };
      }
      if (pathname === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
      if (pathname === '/v1/account/encryption/currentness') {
        return searchParams.get('recipient') === 'seal' || new URLSearchParams(Object(config?.params)).get('recipient') === 'seal'
          ? { status: 200, data: seal }
          : createAccountEncryptionCurrentnessRequestFixture(credentials())();
      }
      if (pathname.startsWith('/v1/artifacts/')) entryReads.push(pathname);
      // The Home answers a document this Account may not read like an id nobody has.
      if (hidden.has(pathname.split('/')[3]!)) return { status: 404, data: { error: 'artifact_not_found' } };
      return home.handle('GET', pathname, undefined, config);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, input, config) => {
      const { pathname } = new URL(url);
      if (pathname === '/v1/artifacts' || pathname === ARTIFACT_UPLOAD_PATH_V1) {
        const response = home.handle('POST', '/v1/artifacts', input, config);
        const row = home.rows.get(String(readCarrierMutation(input).id))!;
        row.encryptionMode = mode;
        return response;
      }
      const id = pathname.split('/')[3]!;
      const wire = readCarrierMutation(input);
      if (home.rows.has(id)) {
        attempted.push(wire);
        const change = beforeWrite;
        beforeWrite = undefined;
        await change?.();
        if (refuseWrite) return { status: 500, data: { error: 'unavailable' } };
        const row = home.rows.get(id)!;
        const expected = wire.expectedMetadataRevision ?? wire;
        if (!expected || typeof expected !== 'object') throw new Error('Artifact update needs an expected revision');
        const header = Reflect.get(expected, 'headerVersion') ?? Reflect.get(expected, 'expectedHeaderVersion');
        const body = Reflect.get(expected, 'bodyVersion') ?? Reflect.get(expected, 'expectedBodyVersion');
        if (header !== row.headerVersion || body !== row.bodyVersion) {
          return { status: 200, data: { success: false, error: 'version-mismatch', currentHeaderVersion: row.headerVersion, currentBodyVersion: row.bodyVersion } };
        }
      }
      return home.handle('POST', pathname, input, config);
    });
  });
  afterEach(async () => { vi.restoreAllMocks(); await rm(directory, { recursive: true, force: true }); });

  const publish = async ({ latest = 2, returned = true, projectKey = 'shop', savedBy }: {
    savedBy?: { kind: 'person'; accountId: string }; latest?: number; returned?: boolean; projectKey?: string | null;
  } = {}) => {
    const owner = store();
    const header = { title: 'Person’s title', note: { source: 'workspace' } };
    const created = await owner.create({ header, ...(projectKey ? { filing: { projectKey } } : {}), ...(returned ? { returned: legacyReturn } : {}), body: 'version 1', savedBy });
    const id = created.artifactId;
    for (let version = 2; version <= latest; version++) {
      const previous = await reopen(id);
      if (!previous?.header) throw new Error('Test setup could not open the entry');
      expect(await owner.update({ artifactId: id, header: previous.header, body: `version ${version}`, savedBy,
        expectedRevision: previous.revision })).toMatchObject({ ok: true });
    }
    const original = await reopen(id);
    if (!original?.header) throw new Error('Test setup could not reopen the entry');
    attempted.length = entryReads.length = 0;
    return { id, original };
  };

  const post = async (id: string, version?: number, { worker = sessionId, requester = accountId, sessionProject, signal, checks, refused }: {
    /** The code the published report names when the return couldn’t be recorded. */ refused?: string;
    checks?: ReturnedCheckV1[]; worker?: string; requester?: string; sessionProject?: string; signal?: AbortSignal;
  } = {}) => {
    const item = { kind: 'artifact' as const, artifactId: id, ...(version === undefined ? {} : { bodyVersion: version }),
      title: 'Report title', mime: 'text/plain', sourcePath: 'notes.txt', ...(checks ? { checks } : {}) };
    const committed: SessionUpdatePostInputV1[] = [];
    const deps = createCliActionDeps({
      token, credentials: credentials(), sessionId: worker, mode: 'plain', ctx: null,
      admittedAccountEncryptionMode: mode, serverId: 'home', serverIdentityId: homeId, serverHttpBaseUrl: 'https://report-home.test',
      getCurrentSessionMetadata: () => ({ machineId, path: directory }),
      getCurrentSessionProjectKey: () => sessionProject,
      postSessionUpdate: async report => { committed.push(report); return { persisted: true, localId: 'report' }; },
    });
    const outcome = deps.sessionUpdatePost!({ summary: 'Returned a result', deliverables: [item],
      context: { surface: 'agent', defaultSessionId: worker, actionRequestId: 'return-message', ...(signal ? { signal } : {}),
        actionCaller: { kind: 'session', sessionId: worker, starterDepth: 0, turnDepth: 0 },
        actionRequestAttributionV1: { requestRef: 'requester-input', requester: { serverId: 'home', accountId: requester },
          persona: { serverId: 'home', sessionId: worker }, origin: null } },
    });
    if (signal) {
      const rejection = await outcome.then(() => undefined, error => error);
      expect(signal.aborted).toBe(true);
      expect(rejection).toBe(signal.reason);
      expect(committed).toEqual([]);
      return;
    }
    await expect(outcome).resolves.toMatchObject({ persisted: true });
    expect(committed).toEqual([{ summary: 'Returned a result', deliverables: [refused ? { ...item, notKept: { code: refused } } : item] }]);
  };

  it.each(['plain', 'e2ee'] as const)('records the new version and attribution together in %s, then ignores forwards, repeats and older versions', async encryption => {
    mode = encryption;
    const { id, original } = await publish();
    const before = Date.now();
    await post(id, 2);
    expect(entryReads).toEqual([`/v1/artifacts/${id}`]);
    expect(attempted).toHaveLength(1);
    expect(attempted[0]).not.toHaveProperty('body');
    const opened = await reopen(id);
    const returned = opened?.provenance?.returned;
    expect(returned).toEqual({ v: 1, at: expect.any(Number), by: { kind: 'session', id: sessionId },
      forSessionId: `${sessionId}-lead`, bodyVersion: 2 });
    expect(returned!.at).toBeGreaterThanOrEqual(before);
    expect(returned!.at).toBeLessThanOrEqual(Date.now());
    expect(opened).toMatchObject({ provenance: { returned }, body: 'version 2', revision: { bodyVersion: 2 } });
    expect(opened?.header).toEqual(original.header);

    await post(id, 2, { worker: 'forwarding-worker' });
    await post(id, 2);
    await post(id, 1, { worker: 'late-worker' });
    expect(attempted).toHaveLength(1);
    expect((await reopen(id))?.provenance).toEqual(opened?.provenance);
  });

  const links = { name: 'Every link opens', outcome: 'failed' } as const;
  const phone = { name: 'Opened on a phone', outcome: 'passed' } as const;
  const savedBy = { kind: 'person', accountId } as const;

  it.each(['plain', 'e2ee'] as const)('keeps what a report says was checked with that %s version alone, and the newest report wins', async encryption => {
    mode = encryption;
    const { id, original } = await publish({ latest: 1, savedBy });
    await post(id, 1, { checks: [links] });
    await post(id, 1, { checks: [phone] });
    const checked = await reopen(id);
    expect(checked?.revision.bodyVersion).toBe(1);
    // The rest of what is known about the version stays as it was.
    expect(checked?.provenance).toEqual({ ...original.provenance,
      checks: { by: { kind: 'agent', accountId, sessionId }, at: expect.any(Number), items: [phone] } });
    // Whoever opens the document by a link gets its header: nothing of it says what was checked.
    expect(JSON.stringify(checked?.header)).not.toContain(phone.name);

    const next = await store().update({ artifactId: id, header: checked!.header!, body: 'version 2', savedBy, expectedRevision: checked!.revision });
    expect(next).toMatchObject({ ok: true });
    expect((await reopen(id))?.provenance).not.toHaveProperty('checks');
  });

  it.each(['plain', 'e2ee'] as const)('reports a first return and the same report’s replay as recorded in %s', async encryption => {
    mode = encryption;
    const { id, original } = await publish({ latest: 1, returned: false });
    expect(original.provenance?.returned).toBeUndefined();
    const owner = store();
    const returned: ArtifactReturnedV1 = { v: 1, at: 2, by: { kind: 'workflow_run', id: 'report-run' }, forSessionId: 'report-session' };
    const record = (marker: ArtifactReturnedV1) => owner.recordReturn({ artifactId: id, bodyVersion: 1, returned: marker });

    await expect(record(returned)).resolves.toEqual({ ok: true, recorded: true });
    expect((await reopen(id))?.provenance?.returned).toEqual({ ...returned, bodyVersion: 1 });
    await expect(record({ ...returned, at: 3 })).resolves.toEqual({ ok: true, recorded: true });
    await expect(record({ ...returned, by: { kind: 'workflow_run', id: 'report-run', sessionId: 'step-session' } }))
      .resolves.toEqual({ ok: true, recorded: false });
    expect(attempted).toHaveLength(1);
  });

  it.each(['plain', 'e2ee'] as const)('reports checks-only and older returns as unrecorded in %s', async encryption => {
    mode = encryption;
    const { id, original } = await publish({ latest: 1, savedBy });
    const owner = store();
    const returned: ArtifactReturnedV1 = { v: 1, at: 2, by: { kind: 'workflow_run', id: 'report-run' }, forSessionId: 'report-session' };
    const checkedOnly = await owner.recordReturn({ artifactId: id, bodyVersion: 1, returned, checks: [phone], savedBy });
    const checked = await reopen(id);
    expect(checkedOnly).toEqual({ ok: true, recorded: false });
    expect(checked?.provenance?.checks?.items).toEqual([phone]);
    expect(checked?.provenance?.returned).toEqual(original.provenance?.returned);
    expect(await owner.update({ artifactId: id, header: checked!.header!, body: 'version 2', savedBy,
      expectedRevision: checked!.revision })).toMatchObject({ ok: true });
    await expect(owner.recordReturn({ artifactId: id, bodyVersion: 2, returned })).resolves.toEqual({ ok: true, recorded: true });
    await expect(owner.recordReturn({ artifactId: id, bodyVersion: 1, returned })).resolves.toEqual({ ok: true, recorded: false });
    expect((await reopen(id))?.provenance?.returned).toEqual({ ...returned, bodyVersion: 2 });
  });

  it('does not attach checks to the newer version when a report races with a save', async () => {
    const { id, original } = await publish({ savedBy });
    beforeWrite = async () => {
      expect(await store().update({ artifactId: id, header: original.header!, body: 'version 3', savedBy,
        expectedRevision: original.revision })).toMatchObject({ ok: true });
    };
    await post(id, 2, { checks: [links] });
    const opened = await reopen(id);
    expect(opened).toMatchObject({ body: 'version 3', revision: { bodyVersion: 3 } });
    expect(opened?.provenance).not.toHaveProperty('checks');
    expect(opened?.provenance?.returned?.bodyVersion).toBe(2);
  });

  it('leaves a colleague’s document and a foreign requester’s checks alone', async () => {
    const { id } = await publish();
    const before = home.rows.get(id);
    await post(id, 2, { requester: 'different-account', checks: [links], refused: 'permission_denied' });
    expect(home.rows.get(id)).toEqual(before);
    expect(attempted).toEqual([]);
  });

  it('keeps version five as the latest return after a later save and still opens version three', async () => {
    const { id } = await publish({ latest: 3, returned: false });
    await post(id, 3);
    expect((await reopen(id))?.provenance?.returned?.bodyVersion).toBe(3);
    for (const version of [4, 5, 6]) {
      const current = (await reopen(id))!;
      expect(await store().update({ artifactId: id, header: current.header!, expectedRevision: current.revision,
        body: `version ${version}` })).toMatchObject({ ok: true });
      if (version === 5) await post(id, 5);
    }
    const newest = await reopen(id);
    expect(newest).toMatchObject({ revision: { bodyVersion: 6 }, provenance: { returned: { bodyVersion: 5 } } });
    expect(newest?.header).not.toHaveProperty('returned');
    expect((await store().revisions.list({ artifactId: id })).revisions)
      .toContainEqual(expect.objectContaining({ bodyVersion: 3, body: 'version 3', provenance: expect.objectContaining({ returned: expect.objectContaining({ bodyVersion: 3 }) }) }));
  });

  it('creates a record for an entry that has never been returned', async () => {
    const { id } = await publish({ returned: false });
    await post(id, 2);
    expect((await reopen(id))?.provenance?.returned).toMatchObject({ bodyVersion: 2, by: { id: sessionId } });
  });

  it('records an older edition newer than the marker using only the ordinary entry read', async () => {
    const { id } = await publish({ latest: 3 });
    await post(id, 2);
    expect(entryReads).toEqual([`/v1/artifacts/${id}`]);
    const opened = await reopen(id);
    expect(opened?.provenance?.returned).toMatchObject({ bodyVersion: 2 });
    expect(opened).toMatchObject({ revision: { bodyVersion: 3 }, body: 'version 3' });
  });

  it('keeps the report but never writes an edition higher than current', async () => {
    const { id, original } = await publish({ latest: 3 });
    await post(id, 4, { refused: 'not_found' });
    expect(entryReads).toEqual([`/v1/artifacts/${id}`]);
    expect(attempted).toEqual([]);
    expect((await reopen(id))?.header).toEqual(original.header);
  });

  it('keeps unversioned, colleague-owned and foreign-requester references without writing a marker', async () => {
    const { id } = await publish();
    await post(id);
    expect(entryReads).toEqual([]);
    await post(id, 2, { requester: 'different-account', refused: 'permission_denied' });
    expect(entryReads).toEqual([]);
    const owned = home.rows.get(id)!;
    const shared = { ...owned, ownerAccountId: 'colleague', access: 'edit' };
    home.rows.set(id, shared);
    await post(id, 2, { refused: 'artifact_owner_mismatch' });
    expect(home.rows.get(id)).toEqual(shared);
    expect(attempted).toEqual([]);
  });

  it('names another owner only for a document this Account can read, and answers a hidden one like one that doesn’t exist', async () => {
    const { id } = await publish();
    const { ownerAccountId: _own, ...stored } = home.rows.get(id)!;
    const team = { ...stored, owner: { kind: 'team', teamId: 'team-1' }, access: 'view', canManageGrants: false, canDelete: false };
    home.rows.set(id, team);
    await post(id, 2, { refused: 'artifact_owner_mismatch' });
    expect(home.rows.get(id)).toEqual(team);

    hidden.add(id);
    await post(id, 2, { refused: 'not_found' });
    await post('3f0c2a43-6b7e-4c55-9d0c-6f3f1b2e9a10', 2, { refused: 'not_found' });
    expect(attempted).toEqual([]);
  });

  it('keeps the person’s title when the header changes between reading and writing', async () => {
    const { id, original } = await publish();
    beforeWrite = async () => {
      expect(await store().update({ artifactId: id, header: { ...original.header, title: 'Person’s new title' },
        expectedRevision: original.revision })).toMatchObject({ ok: true });
    };
    await post(id, 2);
    expect(entryReads).toEqual(Array(3).fill(`/v1/artifacts/${id}`)); // Writer, person’s edit, writer’s re-read.
    expect(attempted).toHaveLength(3);
    expect(await reopen(id)).toMatchObject({
      header: { ...original.header, title: 'Person’s new title' },
      provenance: { returned: { v: 1, at: expect.any(Number), by: { kind: 'session', id: sessionId },
        forSessionId: `${sessionId}-lead`, bodyVersion: 2 } },
    });
  });

  it('leaves the report and header intact after an unsuccessful write', async () => {
    const { id, original } = await publish();
    refuseWrite = true;
    await post(id, 2, { refused: 'update_failed' });
    expect(attempted.length).toBeGreaterThan(0);
    expect((await reopen(id))?.header).toEqual(original.header);
  });

  it.each(['plain', 'e2ee'] as const)('leaves a saved %s Workflow readable at its original header revision', async encryption => {
    mode = encryption;
    const artifactId = 'c134aaf0-9825-4afe-b211-61af2f86772f';
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const definition = { version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ kind: 'step', id: 'check', document: { text: 'Check the report', references: [], attachments: [] },
        input: [], result: { kind: 'text' } }] };
    await store().create({ artifactId, header: { kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, definitionId: artifactId,
      revision, metadata: { title: 'Saved workflow' } }, body: JSON.stringify({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1, definition }) });
    const readWorkflow = () => createWorkflowDefinitionActions({ artifactStore: store(), encodeListCursor: row => row.artifactId })
      .read({ definitionId: artifactId });
    const before = await readWorkflow();
    expect(before).toMatchObject({ definitionId: artifactId, revision, metadata: { title: 'Saved workflow' } });
    const storedBefore = home.rows.get(artifactId)!;

    await post(artifactId, 1);

    await expect(readWorkflow()).resolves.toEqual(before);
    expect(home.rows.get(artifactId)).toMatchObject({ header: storedBefore.header, headerVersion: storedBefore.headerVersion });
    expect(attempted).toEqual([]);
  });

  it('leaves a Review unchanged when the report lists it', async () => {
    const artifactId = 'bd970d2c-4c62-43ae-95df-cb9f4a11e539';
    await store().create({ artifactId, header: { kind: REVIEW_ARTIFACT_KIND_V1, v: 1,
      reviewId: artifactId, title: 'A private review' }, body: '{}' });
    const before = home.rows.get(artifactId);

    await post(artifactId, 1);

    expect(home.rows.get(artifactId)).toEqual(before);
    expect(attempted).toEqual([]);
  });

  it.each(['plain', 'e2ee'] as const)('leaves unfiled %s documents unfiled when returned from a Session', async encryption => {
    mode = encryption;
    const { id } = await publish({ projectKey: null });

    await post(id, 2, { sessionProject: 'session-project' });

    expect(attempted).toHaveLength(1);
    const opened = await reopen(id);
    expect(opened?.provenance?.returned).toMatchObject({ bodyVersion: 2 });
    expect(opened?.provenance).not.toHaveProperty('projectKey');
  });

  it('keeps the existing entry project across a return', async () => {
    const original = await publish({ projectKey: 'entry-project' });
    await post(original.id, 2, { sessionProject: 'session-project' });
    expect((await reopen(original.id))?.provenance).toMatchObject({ projectKey: 'entry-project', returned: { bodyVersion: 2 } });

    const noProject = await publish({ projectKey: null });
    await post(noProject.id, 2);
    const opened = await reopen(noProject.id);
    expect(opened?.provenance).toMatchObject({ returned: { bodyVersion: 2 } });
    expect(opened?.provenance).not.toHaveProperty('projectKey');
  });

  it('does not fill a missing project for a version already returned', async () => {
    const { id, original } = await publish({ projectKey: null });
    await post(id, 1, { sessionProject: 'session-project' });
    expect(attempted).toEqual([]);
    expect((await reopen(id))?.header).toEqual(original.header);
  });

  it('stops the report if the caller cancels during the marker write', async () => {
    const controller = new AbortController();
    const reason = new Error('Requester cancelled');
    const { id, original } = await publish();
    beforeWrite = async () => { controller.abort(reason); };
    refuseWrite = true;

    await post(id, 2, { signal: controller.signal });

    expect(controller.signal.reason).toBe(reason);
    expect((await reopen(id))?.header).toEqual(original.header);
  });
});
