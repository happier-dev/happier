import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createDeferred } from '@/testkit/async/deferred';
import axios from 'axios';

import { randomBytes } from 'node:crypto';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { encodeBase64, encryptLegacy, encryptWithDataKey } from '@/api/encryption';
import * as encryptionApi from '@/api/encryption';
import { createSessionListResponseFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { evaluateFollowRulePreviewV1, type FollowRulePreviewCandidateV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRulePreviewV1';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS } from '@happier-dev/protocol/sessions/organization/constants';
import { SESSION_LIST_PAGE_MAX_LIMIT } from '@happier-dev/protocol/sessions/listing/query';
import { SESSION_LIST_PREVIEW_MESSAGE_ROLES } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';
import { deriveBoxPublicKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';
import { readCliSessionListOrganizationAssignmentsV1 } from '@/cli/output/session/sessionListFilterFacts';
import { createReplayMessagesPage } from '@/session/replay/replayMessagesFixture.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import {
  accountSettingsParse,
  createActionExecutor,
  SessionAwarenessListResultV1Schema,
  encodeV2SessionListCursorV1,
  parseSessionListQueryActionResultV1,
  type SessionListQueryV1,
} from '@happier-dev/protocol';

const { bootstrapAccountSettingsContext, fetchAccountEncryptionCurrentness, fetchSessionById, fetchSessionRecordsBatch, fetchSessionsPage, fetchSessionsQueryPage } = vi.hoisted(() => ({
  bootstrapAccountSettingsContext: vi.fn(),
  fetchAccountEncryptionCurrentness: vi.fn(),
  fetchSessionById: vi.fn(),
  fetchSessionRecordsBatch: vi.fn(),
  fetchSessionsPage: vi.fn(),
  fetchSessionsQueryPage: vi.fn(),
}));

vi.mock('@/settings/accountSettings/bootstrapAccountSettingsContext', () => ({
  bootstrapAccountSettingsContext,
}));

vi.mock('@/api/client/connectedServiceCredentialApi', () => ({
  fetchAccountEncryptionCurrentness,
}));

vi.mock('@/api/client/accountEncryptionCurrentness', async (importActual) => ({
  ...await importActual<typeof import('@/api/client/accountEncryptionCurrentness')>(),
  fetchAccountEncryptionCurrentnessFromServer: fetchAccountEncryptionCurrentness,
}));

// Only the two HTTP fetchers are substituted; the module's pure readers stay real so the page
// shape this service consumes is still interpreted by its canonical owner.
vi.mock('@/session/transport/http/sessionsHttp', async (importActual) => ({
  ...await importActual<typeof import('@/session/transport/http/sessionsHttp')>(),
  fetchSessionById,
  fetchSessionRecordsBatch,
  fetchSessionsPage,
  fetchSessionsQueryPage,
}));

function observeSessionMessageRequests() {
  const get = vi.spyOn(axios, 'get').mockResolvedValue({
    status: 200,
    data: createReplayMessagesPage({ messages: [], hasMore: false }),
  });
  onTestFinished(() => { get.mockRestore(); });
  return () => get.mock.calls.map(([url]) => new URL(String(url)));
}

describe('listSessions', () => {
  it('refuses Account-owned folder and Project query arms for an admitted one-Session corpus', async () => {
    const { resolveAdmittedSessionListQueryAdmission } = await import('./listSessions');
    const query = { v: 1 as const, storage: 'active' as const, includeInactive: true,
      scope: 'all_accessible' as const, attention: 'any' as const, audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] } };
    for (const [arm, selection] of [
      ['folderIds', { folderIds: ['folder'] }],
      ['projectKeys', { projectKeys: { include: ['project'], exclude: [] } }],
      ['audiences', { audiences: { include: [], exclude: [{ kind: 'team' as const, teamId: 'team' }] } }],
      ['tagIds', { tagIds: { include: [], exclude: ['tag'] } }],
    ] as const) expect(resolveAdmittedSessionListQueryAdmission({ ...query, ...selection }, { active: true }))
      .toEqual({ kind: 'unsupported', arms: [arm] });
    expect(resolveAdmittedSessionListQueryAdmission({ ...query, folderIds: [], projectKeys: { include: [], exclude: [] } },
      { active: true })).toEqual({ kind: 'match' });
  });

  const credentials = {
    token: 'token',
    encryption: {
      type: 'legacy',
      secret: new Uint8Array(32).fill(5),
    },
  } as const;

  function encryptedMetadata(value: Record<string, unknown>): string {
    return encodeBase64(encryptLegacy(value, credentials.encryption.secret));
  }

  beforeEach(() => {
    bootstrapAccountSettingsContext.mockResolvedValue({ settings: null });
    fetchAccountEncryptionCurrentness.mockResolvedValue({
      mode: 'e2ee',
      version: 1,
      signingKeyFingerprint: null,
      contentKeyFingerprint: null,
      updatedAt: 1,
    });
    fetchSessionById.mockReset();
    fetchSessionRecordsBatch.mockReset();
    fetchSessionsPage.mockReset();
    fetchSessionsQueryPage.mockReset();
  });

  it('keeps a finite list fallback on its own Home and stops its Settings read on cancellation', async () => {
    const actual = await vi.importActual<typeof import('@/settings/accountSettings/bootstrapAccountSettingsContext')>(
      '@/settings/accountSettings/bootstrapAccountSettingsContext',
    );
    bootstrapAccountSettingsContext.mockImplementationOnce(actual.bootstrapAccountSettingsContext);
    fetchSessionsPage.mockResolvedValue({ sessions: [], nextCursor: null, hasNext: false });
    const requesting = { token: 'list-requester', encryption: null };
    const focused = { token: 'foreground-list-settings', encryption: null };
    const cancellation = new AbortController();
    const readStarted = createDeferred<{ url: string; signal?: Pick<AbortSignal, 'aborted'> }>();
    const response = createDeferred<{ status: number; data: unknown }>();
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      readStarted.resolve({ url: String(url), signal: config?.signal });
      return response.promise;
    });
    const { listSessions } = await import('./listSessions');
    await runWithServerHttpBaseUrl('https://list-home.test', async () => {
      setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
        loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(focused) });
      const incumbent = getActiveAccountSettingsSnapshot();
      const outcome = listSessions({ credentials: requesting, signal: cancellation.signal, includeSystem: false,
        resumableOnly: false }).catch((error: unknown) => error);
      try {
        const read = await readStarted.promise;
        expect(read.url).toBe('https://list-home.test/v2/account/settings');
        cancellation.abort();
        response.resolve({ status: 200, data: { version: 2, content: null } });
        expect(await outcome).toMatchObject({ name: 'AbortError' });
        expect(read.signal?.aborted).toBe(true);
        expect(getActiveAccountSettingsSnapshot()).toBe(incumbent);
      } finally {
        response.resolve({ status: 200, data: { version: 2, content: null } });
        await outcome;
        get.mockRestore();
        resetActiveAccountSettingsSnapshotForTests();
      }
    });
  });

  it('lists readable Sessions beside ones sealed to an Account content root this Machine never received', async () => {
    const machineKey = new Uint8Array(32).fill(7);
    const paired = { token: 'paired-before-content-root',
      encryption: { type: 'dataKey' as const, publicKey: deriveBoxPublicKeyFromSeed(machineKey), machineKey } };
    const dataKey = new Uint8Array(32).fill(9);
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(11));
    const boxEnvelope = sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'session', dataKey, randomBytes,
      recipientPublicKey: paired.encryption.publicKey });
    const otherEnvelope = sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose: 'session', dataKey, randomBytes,
      recipientPublicKey: recipient.publicKey, kem: await loadXWingDraft11() });
    const selfEnvelope = sealEncryptedDataKeyEnvelopeV1({ suite: 'self', purpose: 'session', dataKey, randomBytes,
      contentRoot: new Uint8Array(32).fill(13) });
    const row = (id: string, envelope: Uint8Array) => createSessionRecordFixture({ id, encryptionMode: 'e2ee',
      dataEncryptionKey: encodeBase64(envelope),
      metadata: encodeBase64(encryptWithDataKey({ path: `/work/${id}` }, dataKey)) });
    fetchSessionsPage.mockResolvedValue({ sessions: [row('box', boxEnvelope), row('managed', otherEnvelope),
      row('own', selfEnvelope)], nextCursor: null, hasNext: false });

    const { listSessions } = await import('./listSessions');
    const { rows } = await listSessions({ credentials: paired, accountSettings: null, includeSystem: true,
      resumableOnly: false, includeRows: true });

    expect(rows?.map(({ id, path }) => ({ id, path }))).toEqual([
      { id: 'box', path: '/work/box' },
      { id: 'managed', path: null },
      { id: 'own', path: null },
    ]);
  });

  it('opens no metadata for proven provenance misses while previewing a thousand encrypted Sessions', async () => {
    const unrelated = encryptedMetadata({ path: '/private-unrelated', projectId: 'payments' });
    const matching = encryptedMetadata({ path: '/private-match', projectId: 'payments' });
    const rows = [
      ...Array.from({ length: 1_000 }, (_, index) => createSessionRecordFixture({ id: `automation-${index}`,
        ownerAccountId: 'owner', origin: { kind: 'run_step', runId: 'workflow' }, metadata: unrelated })),
      createSessionRecordFixture({ id: 'foreign', ownerAccountId: 'other', origin: { kind: 'none' }, metadata: unrelated,
        share: { accessLevel: 'view', canApprovePermissions: false } }),
      createSessionRecordFixture({ id: 'matching', ownerAccountId: 'owner', origin: { kind: 'none' }, metadata: matching, projectKey: 'payments' }),
      createSessionRecordFixture({ id: 'unknown', ownerAccountId: 'owner', origin: undefined, metadata: matching, projectKey: 'payments' }),
    ];
    for (let offset = 0; offset < rows.length; offset += SESSION_LIST_PAGE_MAX_LIMIT) {
      const end = offset + SESSION_LIST_PAGE_MAX_LIMIT;
      fetchSessionsPage.mockResolvedValueOnce({ sessions: rows.slice(offset, end),
        nextCursor: end < rows.length ? encodeV2SessionListCursorV1(`offset-${end}`) : null, hasNext: end < rows.length });
    }
    const filter = normalizeSessionListFilterV1({ show: ['sessions'], scope: 'all_accessible', homeServerIds: ['home'],
      startedBy: ['you'], projects: { include: [{ serverId: 'home', projectKey: 'payments' }], exclude: [] } });
    const candidates: FollowRulePreviewCandidateV1[] = [];
    // Instrument the real crypto boundary without replacing opening or internal projection logic.
    const decrypts = vi.spyOn(encryptionApi, 'decryptResult');
    try {
      const { listSessions } = await import('./listSessions');
      await listSessions({ credentials, accountSettings: null, includeSystem: false, resumableOnly: false,
        filterCandidates: { serverId: 'home', viewerAccountId: 'owner', filters: [filter],
          collect: candidate => candidates.push(candidate) } });
      expect(evaluateFollowRulePreviewV1({ filter, candidates, coverage: 'complete' })).toMatchObject({
        coverage: 'partial', matchCount: 1, matches: [{ source: { kind: 'session', sessionId: 'matching' } }],
        unavailable: [{ source: { kind: 'session', sessionId: 'unknown' } }],
      });
      expect(decrypts.mock.calls.filter(([, , bytes]) => encodeBase64(bytes) === unrelated).length).toBe(0);
      expect(decrypts.mock.calls.filter(([, , bytes]) => encodeBase64(bytes) === matching).length).toBeGreaterThan(0);
      expect(fetchSessionsPage).toHaveBeenCalledTimes(Math.ceil(rows.length / SESSION_LIST_PAGE_MAX_LIMIT));
    } finally { decrypts.mockRestore(); }
  });

  it('projects authorized preview candidates from real opened owner metadata and preserves locked facts as unavailable', async () => {
    fetchSessionsPage.mockResolvedValue({ sessions: [
      createSessionRecordFixture({ id: 'matching', ownerAccountId: 'owner', origin: { kind: 'none' }, metadata: encryptedMetadata({ workspaceId: 'accepted' }) }),
      createSessionRecordFixture({ id: 'locked', origin: { kind: 'none' }, metadata: 'unreadable-ciphertext' }),
      createSessionRecordFixture({ id: 'recipient', origin: { kind: 'none' }, share: { accessLevel: 'view', canApprovePermissions: false },
        metadata: encryptedMetadata({ projectId: 'payments' }) }),
    ], nextCursor: null, hasNext: false });
    const candidates: FollowRulePreviewCandidateV1[] = [];
    const { listSessions } = await import('./listSessions');
    await listSessions({ credentials, accountSettings: null, includeSystem: true, resumableOnly: false,
      workspaceRefs: [{ id: 'accepted', serverId: 'home', projectKey: 'payments', machineId: 'machine', rootPath: '/repo', createdAtMs: 1 }],
      filterCandidates: { serverId: 'home', viewerAccountId: 'owner', collect: candidate => candidates.push(candidate) },
    });
    expect(candidates).toHaveLength(3);
    const preview = evaluateFollowRulePreviewV1({ candidates, coverage: 'complete', filter: normalizeSessionListFilterV1({
      homeServerIds: ['home'], show: ['sessions'], scope: 'all_accessible',
      projects: { include: [{ serverId: 'home', projectKey: 'payments' }], exclude: [] },
    }) });
    expect(preview).toMatchObject({ coverage: 'partial', matchCount: 1, matches: [{ serverId: 'home', source: { kind: 'session', sessionId: 'matching' } }] });
    expect(preview.unavailable).toEqual(expect.arrayContaining([{ serverId: 'home', source: { kind: 'session', sessionId: 'locked' } },
      { serverId: 'home', source: { kind: 'session', sessionId: 'recipient' } }]));
  });

  it.each([200, 403])('loads demanded current tag assignments once for the preview corpus, preserving denied evidence (%s)', async status => {
    fetchSessionsPage.mockResolvedValue({ sessions: ['one', 'two'].map(id => createSessionRecordFixture({ id,
      ownerAccountId: 'owner', origin: { kind: 'none' }, metadata: encryptedMetadata({}) })), nextCursor: null, hasNext: false });
    const candidates: FollowRulePreviewCandidateV1[] = [];
    const filter = normalizeSessionListFilterV1({ homeServerIds: ['home'], startedBy: ['you', 'other_account', 'triggers', 'agents'],
      tagIds: { include: [{ serverId: 'home', tagId: 'current-tag' }], exclude: [] } });
    // Only HTTP is substituted; scoped request construction, assignment decoding
    // and canonical preview matching remain real.
    const get = vi.spyOn(axios, 'get').mockImplementation(async (_url, config) => {
      expect(config?.headers?.Authorization).toBeUndefined();
      expect(config?.headers?.['signed-assignment']).toBe('requester');
      return { status, data: status === 200 ? { snapshot: { schemaVersion: 1, version: 2,
        pins: [], folders: [], folderAssignments: [], tags: [], labels: [], orderEntries: [],
        tagAssignments: [{ sessionId: 'one', tagIds: ['current-tag'] }] } } : { error: 'forbidden' } } as never;
    });
    try {
      const { listSessions } = await import('./listSessions');
      const projection = { serverId: 'home', viewerAccountId: 'owner', filters: [filter],
        collect: (candidate: FollowRulePreviewCandidateV1) => candidates.push(candidate) };
      await listSessions({ credentials, accountSettings: null, includeSystem: true, resumableOnly: false,
        filterCandidates: projection, resolveAuthorizationHeaders: () => ({ 'signed-assignment': 'requester' }) });
      const preview = evaluateFollowRulePreviewV1({ filter, candidates, coverage: 'complete' });
      expect(preview).toMatchObject(status === 200 ? { coverage: 'complete', matchCount: 1,
        matches: [{ serverId: 'home', source: { kind: 'session', sessionId: 'one' } }] }
        : { coverage: 'partial', matchCount: 0 });
      expect(get).toHaveBeenCalledTimes(1);
      expect(new URL(String(get.mock.calls[0]?.[0])).searchParams.get('assignmentSessionIds')).toBe('one,two');
    } finally { get.mockRestore(); }
  });

  it('keeps known-empty tag facts from a successful batch while another batch is unavailable', async () => {
    const sessionIds = Array.from({ length: SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS + 1 }, (_, index) => `session-${index}`);
    const get = vi.spyOn(axios, 'get').mockResolvedValueOnce({ status: 200, data: { snapshot: {
      schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [], tags: [], tagAssignments: [], orderEntries: [], labels: [],
    } } } as never).mockResolvedValueOnce({ status: 403, data: { error: 'forbidden' } } as never);
    try {
      const assignments = await readCliSessionListOrganizationAssignmentsV1({ credentials, serverId: 'home', sessionIds,
        filters: [normalizeSessionListFilterV1({ tagIds: { include: [{ serverId: 'home', tagId: 'tag-1' }], exclude: [] } })],
        resolveAuthorizationHeaders: () => ({ 'signed-assignment': 'requester' }),
      });
      expect(assignments?.get('session-0')).toEqual({ folderId: null, tagIds: [] });
      expect(assignments?.has(sessionIds.at(-1)!)).toBe(false);
      expect(assignments?.size).toBe(SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS);
    } finally { get.mockRestore(); }
  });

  it('lists peers across accepted checkouts and pins the selection on the continuation', async () => {
    const caller = createSessionRecordFixture({ id: 'caller', projectKey: 'checkout-a' });
    const first = createSessionRecordFixture({ id: 'peer-a', projectKey: 'project' });
    const second = createSessionRecordFixture({ id: 'peer-b', projectKey: 'checkout-b' });
    const elsewhere = createSessionRecordFixture({ id: 'elsewhere', projectKey: 'other' });
    const unknown = createSessionRecordFixture({ id: 'locked', metadata: 'unreadable-ciphertext' });
    const cursor = encodeV2SessionListCursorV1('peer-a');
    fetchSessionRecordsBatch.mockResolvedValueOnce(new Map([[caller.id, caller]]));
    fetchSessionsPage.mockResolvedValueOnce({ sessions: [caller, first, unknown, elsewhere], nextCursor: cursor, hasNext: true });
    fetchSessionsPage.mockResolvedValueOnce({ sessions: [second, elsewhere], nextCursor: null, hasNext: false });
    const { listSessions } = await import('./listSessions');
    const input = { credentials, accountSettings: null, includeSystem: true, resumableOnly: false,
      currentProject: { serverId: 'home-a', sessionId: caller.id },
      workspaceRefs: ['checkout-a', 'checkout-b'].map((id) => ({ id, serverId: 'home-a', projectKey: 'project',
        machineId: id, rootPath: `/repos/${id}`, createdAtMs: 1 })) };
    const page = await listSessions(input);
    expect(page).toMatchObject({ sessions: [{ id: first.id }], projectFilterUnavailableCount: 1, hasNext: true });
    expect(page.nextCursor).toEqual(expect.any(String));
    const next = await listSessions({ ...input, cursor: page.nextCursor! });
    expect(next).toMatchObject({ sessions: [{ id: second.id }], project: { serverId: 'home-a', projectKey: 'project' }, hasNext: false });
    expect(fetchSessionsPage.mock.calls[1]?.[0]).toMatchObject({ cursor });
    await expect(listSessions({ ...input, cursor: page.nextCursor!,
      currentProject: { ...input.currentProject, sessionId: 'another-caller' } }))
      .rejects.toMatchObject({ code: 'invalid_parameters' });
    expect(fetchSessionRecordsBatch).toHaveBeenCalledTimes(1);
  });

  it('returns typed Project refusals through the Action before listing any peer', async () => {
    const row = createSessionRecordFixture({ id: 'caller', metadata: 'unreadable-ciphertext' });
    const { createSessionListActionDeps } = await import('../actions/sessionListActionDependency');
    const executor = createActionExecutor(createSessionListActionDeps({ credentials, serverId: 'home-a',
      readWorkspaceRefs: async () => [] }));
    const context = { surface: 'agent', serverId: 'home-a', defaultSessionId: row.id,
      actionCaller: { kind: 'session', sessionId: row.id, starterDepth: 0, turnDepth: 0 } } as const;
    const list = (cursor?: string) => executor.execute('session.list', { project: 'current', ...(cursor ? { cursor } : {}) }, context);
    fetchSessionRecordsBatch.mockResolvedValueOnce(new Map([[row.id, { ...row, projectKeyNone: true }]]));
    await expect(list()).resolves.toMatchObject({ ok: false, errorCode: 'session_list_project_missing' });
    fetchSessionRecordsBatch.mockResolvedValueOnce(new Map([[row.id, row]]));
    await expect(list()).resolves.toMatchObject({ ok: false, errorCode: 'session_list_project_unresolved' });
    fetchSessionRecordsBatch.mockResolvedValueOnce(new Map());
    await expect(list()).resolves.toMatchObject({ ok: false, errorCode: 'session_unavailable' });
    await expect(list(encodeV2SessionListCursorV1('peer'))).resolves.toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(fetchSessionsPage).not.toHaveBeenCalled();
  });

  it('finds a granted peer with a distinct Account Project key in the current shared Source Project', async () => {
    const project = { serverId: 'home-a', projectKey: 'asker-project' };
    const sourceId = 'shared-source';
    const historical = createSessionRecordFixture({ id: 'own-old-session', projectKey: project.projectKey });
    // The transport supplies the Session key and shared ciphertext already granted to the requester.
    const machineKey = new Uint8Array(32).fill(7);
    const requester = { token: 'requester',
      encryption: { type: 'dataKey' as const, publicKey: deriveBoxPublicKeyFromSeed(machineKey), machineKey } };
    const dataKey = new Uint8Array(32).fill(9);
    const recipientKey = sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'session', dataKey, randomBytes,
      recipientPublicKey: requester.encryption.publicKey });
    // A Session can start before its checkout scalar is published. The existing
    // owner document already carries the exact checkout.
    const caller = createSessionRecordFixture({ id: 'caller', projectKey: project.projectKey,
      encryptionMode: 'e2ee', dataEncryptionKey: encodeBase64(recipientKey),
      metadata: encodeBase64(encryptWithDataKey({ workspaceId: 'asker-workspace' }, dataKey)) });
    const grantedPeer = (id: string, projectSourceId: string) => createSessionRecordFixture({ id, projectKey: 'colleague-project',
      share: { accessLevel: 'edit', canApprovePermissions: false }, encryptionMode: 'e2ee', metadataLayoutVersion: 1,
      dataEncryptionKey: encodeBase64(recipientKey),
      metadata: encodeBase64(encryptWithDataKey({ v: 1, projectSourceId }, dataKey)) });
    const peer = grantedPeer('granted-peer', sourceId);
    const siblingPeer = grantedPeer('granted-sibling-peer', 'sibling-source');
    fetchSessionsPage.mockResolvedValueOnce({ sessions: [caller, historical, peer, siblingPeer], nextCursor: null, hasNext: false });
    const cursor = encodeV2SessionListCursorV1(historical.id);
    fetchSessionsPage.mockResolvedValueOnce({ sessions: [caller, historical], nextCursor: cursor, hasNext: true });
    fetchSessionsPage.mockResolvedValueOnce({ sessions: [peer, siblingPeer], nextCursor: null, hasNext: false });
    fetchSessionRecordsBatch.mockResolvedValueOnce(new Map([[caller.id, caller]]));
    const { listSessions } = await import('./listSessions');
    const input = { credentials: requester, accountSettings: null, view: 'awareness' as const,
      includeSystem: true, resumableOnly: false,
      workspaceRefs: [{ id: 'asker-workspace', ...project, machineId: 'asker-machine',
        rootPath: '/asker/checkout', createdAtMs: 1, source: { sourceId, revision: 1 } },
      { id: 'sibling-workspace', ...project, machineId: 'asker-machine',
        rootPath: '/asker/sibling', createdAtMs: 2, source: { sourceId: 'sibling-source', revision: 1 } }] };
    const unfiltered = await listSessions(input);
    expect(unfiltered.sessions.find(row => row.sessionId === peer.id)).toMatchObject({ encryption: 'ready' });

    const filtered = await listSessions({ ...input, currentProject: { serverId: project.serverId, sessionId: caller.id } });
    expect(filtered.sessions.map(row => row.sessionId)).toEqual([historical.id]);
    expect(filtered).toMatchObject({ project, nextCursor: expect.any(String), hasNext: true });
    const next = await listSessions({ ...input, currentProject: { serverId: project.serverId, sessionId: caller.id },
      cursor: filtered.nextCursor! });
    expect(next.sessions.map(row => row.sessionId)).toEqual([peer.id]);
    expect(fetchSessionRecordsBatch).toHaveBeenCalledTimes(1);
  });

  it.each(['summary', 'awareness'] as const)('narrows Project %s from real opened owner metadata, not recipient or path guesses', async view => {
    const project = { serverId: 'home-a', projectKey: 'anchor' };
    fetchSessionsPage.mockResolvedValue({ sessions: [
      createSessionRecordFixture({ id: 'own', projectKey: 'anchor', metadata: encryptedMetadata({ path: '/repo', projectId: 'anchor' }) }),
      createSessionRecordFixture({ id: 'other', projectKey: 'other', metadata: encryptedMetadata({ path: '/repo', projectId: 'other' }) }),
      createSessionRecordFixture({ id: 'locked', metadata: 'unreadable-ciphertext' }),
      createSessionRecordFixture({ id: 'checkout', metadata: encryptedMetadata({ path: '/repo', workspaceId: 'accepted' }) }),
      createSessionRecordFixture({ id: 'recipient', share: { accessLevel: 'view', canApprovePermissions: false },
        metadata: encryptedMetadata({ path: '/repo', projectId: 'anchor' }) }),
      // Stamped with checkout `accepted`'s own key before it joined the Project.
      createSessionRecordFixture({ id: 'joined', projectKey: 'accepted', metadata: encryptedMetadata({ path: '/repo' }) }),
    ], nextCursor: 'next', hasNext: true });
    const { listSessions } = await import('./listSessions');
    const result = await listSessions({ credentials, project, view, includeSystem: true, resumableOnly: false,
      workspaceRefs: [{ id: 'accepted', serverId: 'home-a', projectKey: 'anchor', machineId: 'machine', rootPath: '/repo', createdAtMs: 1 }] });
    expect(result.sessions.map(row => 'sessionId' in row ? row.sessionId : row.id)).toEqual(['own', 'checkout', 'joined']);
    expect(result).toMatchObject({ project, projectFilterUnavailableCount: 1, hasNext: true, nextCursor: 'next' });
  });

  it('discovers a Project across Machines and checkout paths with work and lifecycle awareness', async () => {
    const now = Date.now();
    const project = { serverId: 'home-a', projectKey: 'anchor' };
    fetchSessionsPage.mockResolvedValue({ sessions: [
      createSessionRecordFixture({
        id: 'implementer', projectKey: 'anchor', active: true, activeAt: now, updatedAt: now,
        latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: now,
        metadata: encryptedMetadata({ path: '/developer/repo', machineId: 'machine-a',
          work: { statusReason: 'Implement API', statusReasonSetAt: now } }),
      }),
      createSessionRecordFixture({
        id: 'reviewer', active: false, activeAt: now, updatedAt: now,
        metadata: encryptedMetadata({ path: '/review/worktree', machineId: 'machine-b',
          workspaceId: 'checkout-b', lifecycleState: 'stopped',
          work: { statusReason: 'Review API', statusReasonSetAt: now } }),
      }),
      createSessionRecordFixture({ id: 'unrelated', projectKey: 'other',
        metadata: encryptedMetadata({ path: '/developer/repo', machineId: 'machine-a' }) }),
    ], nextCursor: null, hasNext: false });
    const { listSessions } = await import('./listSessions');
    const result = await listSessions({ credentials, project, view: 'awareness', includeSystem: true, resumableOnly: false,
      workspaceRefs: [{ id: 'checkout-b', serverId: 'home-a', projectKey: 'anchor',
        machineId: 'machine-b', rootPath: '/review/worktree', createdAtMs: 1 }] });
    expect(result.sessions).toMatchObject([
      { sessionId: 'implementer', workspace: { machineId: 'machine-a', path: '/developer/repo' },
        nowLine: 'Implement API', nowLineKind: 'note', operational: { primary: 'working' } },
      { sessionId: 'reviewer', workspace: { machineId: 'machine-b', path: '/review/worktree' },
        nowLine: 'Review API', nowLineKind: 'note', processTerminalState: 'stopped' },
    ]);
  });

  it.each([
    { strict: false, match: true, attention: false }, { strict: false, match: false, attention: false },
    { strict: true, match: true, attention: false }, { strict: true, match: false, attention: false },
    { strict: true, match: true, attention: true }, { strict: true, match: false, attention: true },
  ])('advances empty Project pages to a match or exhaustion ($strict, $match, $attention)', async ({ strict, match, attention }) => {
    const project = { serverId: 'home-a', projectKey: 'anchor' };
    const query: SessionListQueryV1 = {
      v: 1, storage: 'active', includeInactive: true, scope: 'my_work', attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
    };
    const fetchPage = strict ? fetchSessionsQueryPage : fetchSessionsPage;
    const nextCursor = encodeV2SessionListCursorV1('other');
    const nextAttentionCursor = encodeV2SessionListCursorV1('attention-other');
    const continuation = strict ? { attentionNextCursor: null, attentionHasNext: false } : {};
    fetchPage.mockResolvedValueOnce({ sessions: [createSessionRecordFixture({ id: 'other',
      projectKey: 'other',
      metadata: encryptedMetadata({ path: '/repo', projectId: 'other' }) })],
      nextCursor: attention ? null : nextCursor, hasNext: !attention, ...continuation,
      ...(attention ? { attentionNextCursor: nextAttentionCursor, attentionHasNext: true } : {}) });
    fetchPage.mockResolvedValueOnce({ sessions: [createSessionRecordFixture({ id: 'later',
      projectKey: match ? 'anchor' : 'other',
      metadata: encryptedMetadata({ path: '/repo', projectId: match ? 'anchor' : 'other' }) })],
      nextCursor: null, hasNext: false, ...continuation });
    const { listSessions } = await import('./listSessions');
    const result = await listSessions({ credentials, accountSettings: null, project, view: 'awareness',
      ...(strict ? { query } : {}), includeSystem: true, resumableOnly: false });
    expect(SessionAwarenessListResultV1Schema.parse(result)).toMatchObject({
      project, sessions: match ? [{ sessionId: 'later' }] : [], nextCursor: null, hasNext: false,
      ...(strict ? { attentionNextCursor: null, attentionHasNext: false } : {}),
    });
    expect(result.sessions).toHaveLength(match ? 1 : 0);
  });

  it.each(['summary', 'awareness'] as const)('filters %s using authorized Bot metadata and preserves incomplete page coverage', async (view) => {
    const query: SessionListQueryV1 = {
      v: 1, storage: 'active', includeInactive: true, scope: 'my_work', attention: 'any',
      audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, bot: 'bot',
    };
    fetchSessionsQueryPage.mockResolvedValue({
      sessions: [
        createSessionRecordFixture({ id: 'bot', metadata: encryptedMetadata({ path: '/repo', bot: { kind: 'bot' } }) }),
        createSessionRecordFixture({ id: 'ordinary', metadata: encryptedMetadata({ path: '/repo', tag: 'bot', summary: { text: 'Bot' } }) }),
        createSessionRecordFixture({ id: 'locked', metadata: 'unreadable-ciphertext' }),
      ],
      nextCursor: 'cursor_v1_candidates', hasNext: true,
      attentionNextCursor: 'cursor_v1_attention', attentionHasNext: true,
    });
    const { listSessions } = await import('./listSessions');
    const result = await listSessions({ credentials, accountSettings: null, query, view, includeSystem: true, resumableOnly: false });
    expect(result.sessions.map((session) => 'sessionId' in session ? session.sessionId : session.id)).toEqual(['bot']);
    expect(result).toMatchObject({
      nextCursor: 'cursor_v1_candidates', hasNext: true,
      attentionNextCursor: 'cursor_v1_attention', attentionHasNext: true,
      botFilterUnavailableCount: 1,
    });
    const ordinary = await listSessions({ credentials, accountSettings: null, query: { ...query, bot: 'ordinary' }, view,
      includeSystem: true, resumableOnly: false });
    expect(ordinary.sessions.map((session) => 'sessionId' in session ? session.sessionId : session.id)).toEqual(['ordinary']);
    expect(ordinary).toMatchObject({ botFilterUnavailableCount: 1 });
  });

  it('uses the strict query transport and preserves its ordinary and attention continuations', async () => {
    const query = {
      v: 1 as const,
      storage: 'active' as const,
      includeInactive: false,
      scope: 'assigned_to_me' as const,
      attention: 'needs_my_attention' as const,
      audiences: { include: [{ kind: 'team' as const, teamId: 'team-1' }], exclude: [] },
      tagIds: { include: ['tag-1'], exclude: [] },
      limit: 10,
    };
    const signal = new AbortController().signal;
    fetchSessionsQueryPage.mockResolvedValueOnce({
      sessions: [],
      nextCursor: 'cursor_v1_ordinary',
      hasNext: true,
      attentionNextCursor: 'cursor_v1_attention',
      attentionHasNext: true,
    });

    const { listSessions } = await import('./listSessions');
    await expect(listSessions({
      credentials,
      query,
      includeSystem: false,
      resumableOnly: false,
      signal,
    })).resolves.toEqual({
      sessions: [],
      nextCursor: 'cursor_v1_ordinary',
      hasNext: true,
      attentionNextCursor: 'cursor_v1_attention',
      attentionHasNext: true,
      queryVersion: 1,
    });

    expect(fetchSessionsQueryPage).toHaveBeenCalledWith({
      token: credentials.token,
      query,
      signal,
    });
    expect(fetchSessionsPage).not.toHaveBeenCalled();
  });

  it('reads a host-admitted Session exactly instead of paging the Account corpus', async () => {
    fetchSessionById.mockResolvedValue(createSessionRecordFixture({
      id: 'admitted-session',
      metadata: encryptedMetadata({ summary: { text: 'Admitted' }, path: '/repo/admitted' }),
    }));
    const messageRequests = observeSessionMessageRequests();

    const { listSessions } = await import('./listSessions');
    const result = await listSessions({
      credentials,
      includeSystem: true,
      resumableOnly: false,
      includeRows: true,
      includeLastMessagePreview: true,
      allowedSessionIds: ['admitted-session'],
    });

    // A Session-bound principal is served by one exact read, never by an
    // Account-wide list client walking pages until its row shows up.
    expect(fetchSessionsPage).not.toHaveBeenCalled();
    expect(fetchSessionsQueryPage).not.toHaveBeenCalled();
    expect(fetchSessionById).toHaveBeenCalledTimes(1);
    expect(fetchSessionById).toHaveBeenCalledWith({
      reason: 'session-query',
      token: credentials.token,
      sessionId: 'admitted-session',
    });
    expect(result.sessions.map((session) => session.id)).toEqual(['admitted-session']);
    expect(result.rows?.map((row) => row.id)).toEqual(['admitted-session']);
    expect(result.nextCursor).toBeNull();
    expect(result.hasNext).toBe(false);
    const requests = messageRequests();
    expect(requests.map(url => url.pathname)).toEqual(['/v1/sessions/admitted-session/messages']);
    expect(Object.fromEntries(requests[0]!.searchParams)).toEqual({
      limit: '1', scope: 'main', roles: SESSION_LIST_PREVIEW_MESSAGE_ROLES.join(','),
    });
  });

  it('cancels the optional message read with the list operation', async () => {
    const id = 'c0000000000000000000000001';
    const row = createSessionRecordFixture({ id, metadata: encryptedMetadata({ summary: { text: 'Admitted' } }) });
    fetchSessionById.mockResolvedValue(row);
    const controller = new AbortController();
    const reason = new DOMException('Session list cancelled', 'AbortError');
    const get = vi.spyOn(axios, 'get').mockImplementationOnce(async (_url, config) => {
      controller.abort(reason);
      expect.soft(config?.signal?.aborted).toBe(true);
      return { status: 200, data: createReplayMessagesPage({ messages: [], hasMore: false }) };
    });
    onTestFinished(() => { get.mockRestore(); });

    const { listSessions } = await import('./listSessions');
    await expect(listSessions({ credentials, includeSystem: true, resumableOnly: false,
      includeLastMessagePreview: true, allowedSessionIds: [id], signal: controller.signal,
    })).rejects.toBe(reason);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('answers a strict query for an admitted Session from the row facts it can prove and refuses the rest', async () => {
    const baseQuery: SessionListQueryV1 = {
      v: 1,
      storage: 'active',
      includeInactive: true,
      scope: 'all_accessible',
      attention: 'any',
      audiences: { include: [], exclude: [] },
      tagIds: { include: [], exclude: [] },
    };
    const { listSessions, SessionListAdmittedQueryUnsupportedError } = await import('./listSessions');
    const list = (query: SessionListQueryV1 & Record<string, unknown>) => listSessions({
      credentials,
      query,
      includeSystem: true,
      resumableOnly: false,
      allowedSessionIds: ['admitted-session'],
    });

    fetchSessionById.mockResolvedValue(createSessionRecordFixture({
      id: 'admitted-session',
      active: true,
      metadata: encryptedMetadata({ summary: { text: 'Admitted' }, path: '/repo/admitted' }),
    }));
    const matched = await list(baseQuery);
    expect(fetchSessionsQueryPage).not.toHaveBeenCalled();
    expect(matched).toMatchObject({
      sessions: [{ id: 'admitted-session' }],
      nextCursor: null,
      hasNext: false,
      attentionNextCursor: null,
      attentionHasNext: false,
      queryVersion: 1,
    });
    expect(parseSessionListQueryActionResultV1(matched)).toEqual(matched);

    // Storage and an active row are facts the detail row proves by itself.
    expect((await list({ ...baseQuery, storage: 'archived' })).sessions).toEqual([]);
    expect((await list({ ...baseQuery, includeInactive: false })).sessions.map((session) => session.id))
      .toEqual(['admitted-session']);

    // An Account-corpus continuation is already past the one admitted row.
    expect((await list({ ...baseQuery, cursor: 'caller-account-cursor' })).sessions).toEqual([]);

    // Scope, attention, audiences and tags are the server's meaning; one row
    // cannot re-derive them, and a silently empty page would be a wrong answer.
    await expect(list({ ...baseQuery, scope: 'my_work' })).rejects.toBeInstanceOf(SessionListAdmittedQueryUnsupportedError);
    await expect(list({ ...baseQuery, attention: 'needs_my_attention' })).rejects.toMatchObject({ arms: ['attention'] });
    await expect(list({ ...baseQuery, tagIds: { include: ['tag'], exclude: [] } })).rejects.toMatchObject({ arms: ['tagIds'] });
    await expect(list({ ...baseQuery, coordinator: 'coordinator' })).rejects.toMatchObject({ arms: ['coordinator'] });

    // `includeInactive:false` keeps an inactive row only when it needs attention,
    // which is the same server-owned meaning.
    fetchSessionById.mockResolvedValue(createSessionRecordFixture({
      id: 'admitted-session',
      active: false,
      metadata: encryptedMetadata({ summary: { text: 'Admitted' }, path: '/repo/admitted' }),
    }));
    await expect(list({ ...baseQuery, includeInactive: false })).rejects.toMatchObject({ arms: ['includeInactive'] });
  });

  it('projects an admitted awareness page without any Account continuation', async () => {
    const query = {
      v: 1 as const,
      storage: 'active' as const,
      includeInactive: true,
      scope: 'all_accessible' as const,
      attention: 'any' as const,
      includeAttention: true,
      audiences: { include: [], exclude: [] },
      tagIds: { include: [], exclude: [] },
    };
    fetchSessionById.mockResolvedValue(createSessionRecordFixture({
      id: 'admitted-session',
      metadata: encryptedMetadata({ summary: { text: 'Admitted' }, path: '/repo/admitted' }),
    }));

    const { listSessions } = await import('./listSessions');
    const result = await listSessions({
      credentials,
      query,
      view: 'awareness',
      includeSystem: true,
      resumableOnly: false,
      allowedSessionIds: ['admitted-session'],
    });

    expect(fetchSessionsQueryPage).not.toHaveBeenCalled();
    expect(result.sessions.map((session) => session.sessionId)).toEqual(['admitted-session']);
    expect(result.nextCursor).toBeNull();
    expect(result.hasNext).toBe(false);
    expect(result).toMatchObject({ attentionNextCursor: null, attentionHasNext: false });
    expect(SessionAwarenessListResultV1Schema.parse(result)).toEqual(result);
    expect(parseSessionListQueryActionResultV1(result)).toEqual(result);
  });

  it('returns a marked transcript-free awareness page through the Action listing owner', async () => {
    const query = {
      v: 1 as const,
      storage: 'active' as const,
      includeInactive: false,
      scope: 'my_work' as const,
      attention: 'needs_my_attention' as const,
      includeAttention: true,
      audiences: { include: [], exclude: [] },
      tagIds: { include: [], exclude: [] },
    };
    fetchSessionsQueryPage.mockResolvedValue({
      ...createSessionListResponseFixture([
        createSessionRecordFixture({
          id: 'sess-working',
          active: true,
          activeAt: Date.now(),
          latestTurnStatus: 'in_progress',
          metadata: encryptedMetadata({ summary: { text: 'Working session' } }),
        }),
      ], { nextCursor: null, hasNext: false }),
      attentionNextCursor: 'cursor-attention-next',
      attentionHasNext: true,
    });

    const { createSessionListActionDeps } = await import('../actions/sessionListActionDependency');
    const { sessionList: list } = createSessionListActionDeps({ credentials });
    const messageRequests = observeSessionMessageRequests();
    const result = await list({
      context: { surface: 'cli', authority: 'present_user' },
      view: 'awareness',
      query,
      includeSystem: true,
    });
    expect(result).toMatchObject({
      view: 'awareness', projectionVersion: 1,
      sessions: [{ sessionId: 'sess-working', lifecycle: 'active', operational: { primary: 'working' } }],
      nextCursor: null, hasNext: false,
      attentionNextCursor: 'cursor-attention-next', attentionHasNext: true,
    });
    expect(SessionAwarenessListResultV1Schema.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
    expect(fetchSessionsQueryPage).toHaveBeenCalledWith(expect.objectContaining({
      token: credentials.token,
      query,
    }));
    expect(fetchSessionsPage).not.toHaveBeenCalled();
    expect(messageRequests()).toEqual([]);
  });

  it('fills the requested visible limit from the page after an all-system page', async () => {
    fetchSessionsPage
      .mockResolvedValueOnce(createSessionListResponseFixture([
        createSessionRecordFixture({
          id: 'sess-system',
          metadata: encryptedMetadata({
            systemSessionV1: { v: 1, key: 'voice_carrier', hidden: true },
          }),
        }),
      ], { nextCursor: 'cursor-after-system', hasNext: true }))
      .mockResolvedValueOnce(createSessionListResponseFixture([
        createSessionRecordFixture({
          id: 'sess-visible',
          metadata: encryptedMetadata({ summary: { text: 'Visible session' }, path: '/repo/visible' }),
        }),
      ], { nextCursor: 'cursor-after-visible', hasNext: true }));
    const messageRequests = observeSessionMessageRequests();

    const { listSessions } = await import('./listSessions');
    const result = await listSessions({
      credentials,
      activeOnly: false,
      archivedOnly: false,
      includeSystem: false,
      resumableOnly: false,
      includeRows: true,
      includeLastMessagePreview: true,
      limit: 1,
    });

    expect(fetchSessionsPage).toHaveBeenNthCalledWith(1, expect.objectContaining({ limit: 1 }));
    expect(fetchSessionsPage).toHaveBeenNthCalledWith(2, expect.objectContaining({
      cursor: 'cursor-after-system',
      limit: 1,
    }));
    expect(result.sessions.map((session) => session.id)).toEqual(['sess-visible']);
    expect(result.rows?.map((row) => row.id)).toEqual(['sess-visible']);
    expect(result.nextCursor).toBe('cursor-after-visible');
    expect(result.hasNext).toBe(true);
    expect(messageRequests().map(url => url.pathname)).toEqual(['/v1/sessions/sess-visible/messages']);
  });

  it('caps sessions and rows to the requested limit after server initial-page expansion', async () => {
    fetchSessionsPage.mockResolvedValue(createSessionListResponseFixture([
      createSessionRecordFixture({
        id: 'sess-1',
        metadata: encryptedMetadata({ summary: { text: 'Session one' }, path: '/repo/one' }),
      }),
      createSessionRecordFixture({
        id: 'sess-2',
        metadata: encryptedMetadata({ summary: { text: 'Session two' }, path: '/repo/two' }),
      }),
      createSessionRecordFixture({
        id: 'sess-3',
        metadata: encryptedMetadata({ summary: { text: 'Session three' }, path: '/repo/three' }),
      }),
      createSessionRecordFixture({
        id: 'sess-4',
        metadata: encryptedMetadata({ summary: { text: 'Session four' }, path: '/repo/four' }),
      }),
    ], { nextCursor: 'cursor-2', hasNext: true }));
    const messageRequests = observeSessionMessageRequests();

    const { listSessions } = await import('./listSessions');
    const result = await listSessions({
      credentials,
      activeOnly: false,
      archivedOnly: false,
      includeSystem: false,
      resumableOnly: false,
      includeRows: true,
      includeLastMessagePreview: true,
      limit: 2,
    });

    expect(fetchSessionsPage).toHaveBeenCalledWith(expect.objectContaining({ limit: 2 }));
    expect(result.sessions.map((session) => session.id)).toEqual(['sess-1', 'sess-2']);
    expect(result.rows?.map((row) => row.id)).toEqual(['sess-1', 'sess-2']);
    expect(result.nextCursor).toBe('cursor-2');
    expect(result.hasNext).toBe(true);
    expect(messageRequests().map(url => url.pathname).sort()).toEqual([
      '/v1/sessions/sess-1/messages', '/v1/sessions/sess-2/messages',
    ]);
  });

  it('fills the requested visible limit after the resumable filter removes an initial page', async () => {
    const resumableMetadata = encryptedMetadata({
      summary: { text: 'Resumable session' },
      path: '/repo',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'claude',
        agent: {},
      },
      claudeSessionId: 'vendor-resume',
      claudeTranscriptPath: '/repo/vendor-resume.jsonl',
    });
    fetchSessionsPage
      .mockResolvedValueOnce(createSessionListResponseFixture([
        createSessionRecordFixture({
          id: 'sess-not-resumable',
          metadata: encryptedMetadata({ summary: { text: 'Not resumable' }, path: '/repo' }),
        }),
      ], { nextCursor: 'cursor-after-not-resumable', hasNext: true }))
      .mockResolvedValueOnce(createSessionListResponseFixture([
        createSessionRecordFixture({
          id: 'sess-resumable',
          metadata: resumableMetadata,
        }),
      ], { nextCursor: 'cursor-after-resumable', hasNext: true }));

    const { listSessions } = await import('./listSessions');
    const result = await listSessions({
      credentials,
      activeOnly: false,
      archivedOnly: false,
      includeSystem: true,
      resumableOnly: true,
      limit: 1,
    });

    expect(fetchSessionsPage).toHaveBeenNthCalledWith(2, expect.objectContaining({
      cursor: 'cursor-after-not-resumable',
      limit: 1,
    }));
    expect(result.sessions.map((session) => session.id)).toEqual(['sess-resumable']);
    expect(result.nextCursor).toBe('cursor-after-resumable');
    expect(result.hasNext).toBe(true);
  });

  it('continues through more than 200 hidden rows without skipping a later visible session', async () => {
    const hiddenMetadata = encryptedMetadata({
      systemSessionV1: { v: 1, key: 'voice_carrier', hidden: true },
    });
    const hiddenPages = Array.from({ length: 201 }, (_value, index) =>
      createSessionListResponseFixture([
        createSessionRecordFixture({ id: `sess-hidden-${index}`, metadata: hiddenMetadata }),
      ], { nextCursor: `cursor-after-hidden-${index}`, hasNext: true }));
    const visiblePage = createSessionListResponseFixture([
      createSessionRecordFixture({
        id: 'sess-visible-after-hidden-pages',
        metadata: encryptedMetadata({ summary: { text: 'Visible session' }, path: '/repo/visible' }),
      }),
    ], { nextCursor: 'cursor-after-visible', hasNext: true });
    fetchSessionsPage.mockResolvedValueOnce(hiddenPages[0]);
    for (const page of hiddenPages.slice(1)) fetchSessionsPage.mockResolvedValueOnce(page);
    fetchSessionsPage.mockResolvedValueOnce(visiblePage);

    const { listSessions } = await import('./listSessions');
    const result = await listSessions({
      credentials,
      activeOnly: false,
      archivedOnly: false,
      includeSystem: false,
      resumableOnly: false,
      limit: 1,
    });

    expect(fetchSessionsPage).toHaveBeenCalledTimes(202);
    expect(fetchSessionsPage).toHaveBeenLastCalledWith(expect.objectContaining({
      cursor: 'cursor-after-hidden-200',
      limit: 1,
    }));
    expect(result.sessions.map((session) => session.id)).toEqual(['sess-visible-after-hidden-pages']);
    expect(result.nextCursor).toBe('cursor-after-visible');
    expect(result.hasNext).toBe(true);
  });

  it('stops when a filtering continuation repeats its cursor', async () => {
    const hiddenMetadata = encryptedMetadata({
      systemSessionV1: { v: 1, key: 'voice_carrier', hidden: true },
    });
    fetchSessionsPage
      .mockResolvedValueOnce(createSessionListResponseFixture([
        createSessionRecordFixture({ id: 'sess-hidden-initial', metadata: hiddenMetadata }),
      ], { nextCursor: 'cursor-repeated', hasNext: true }))
      .mockResolvedValueOnce(createSessionListResponseFixture([
        createSessionRecordFixture({ id: 'sess-hidden-repeated', metadata: hiddenMetadata }),
      ], { nextCursor: 'cursor-repeated', hasNext: true }));

    const { listSessions } = await import('./listSessions');
    const result = await listSessions({
      credentials,
      activeOnly: false,
      archivedOnly: false,
      includeSystem: false,
      resumableOnly: false,
      limit: 1,
    });

    expect(fetchSessionsPage).toHaveBeenCalledTimes(2);
    expect(result.sessions).toEqual([]);
    expect(result.nextCursor).toBe('cursor-repeated');
    expect(result.hasNext).toBe(true);
  });

  it('keeps fresh resumable page rows ahead of older pinned expansion rows before applying the limit', async () => {
    const resumableMetadata = (title: string, vendorId: string) => encryptedMetadata({
      summary: { text: title },
      path: '/repo',
      runtimeDescriptorV1: {
        v: 1,
        agentId: 'claude',
        agent: {},
      },
      claudeSessionId: vendorId,
      claudeTranscriptPath: `/repo/${vendorId}.jsonl`,
    });
    fetchSessionsPage.mockResolvedValue(createSessionListResponseFixture([
      createSessionRecordFixture({
        id: 'pinned-oldest',
        active: false,
        encryptionMode: 'e2ee',
        updatedAt: 100,
        meaningfulActivityAt: 100,
        metadata: resumableMetadata('Pinned oldest', 'vendor-oldest'),
      }),
      createSessionRecordFixture({
        id: 'pinned-older',
        active: false,
        encryptionMode: 'e2ee',
        updatedAt: 200,
        meaningfulActivityAt: 200,
        metadata: resumableMetadata('Pinned older', 'vendor-older'),
      }),
      createSessionRecordFixture({
        id: 'fresh-page-row',
        active: false,
        encryptionMode: 'e2ee',
        updatedAt: 300,
        meaningfulActivityAt: 300,
        metadata: resumableMetadata('Fresh page row', 'vendor-fresh'),
      }),
    ], { nextCursor: 'cursor-after-fresh-page', hasNext: true }));

    const { listSessions } = await import('./listSessions');
    const result = await listSessions({
      credentials,
      activeOnly: false,
      archivedOnly: false,
      includeSystem: false,
      resumableOnly: true,
      includeRows: true,
      limit: 2,
    });

    expect(result.sessions.map((session) => session.id)).toEqual(['fresh-page-row', 'pinned-older']);
    expect(result.rows?.map((row) => row.id)).toEqual(['fresh-page-row', 'pinned-older']);
    expect(result.nextCursor).toBe('cursor-after-fresh-page');
    expect(result.hasNext).toBe(true);
  });

  it('keeps fresh ordinary page rows ahead of older pinned expansion rows before applying the limit and opts out of pinned expansion', async () => {
    const titled = (title: string) => encryptedMetadata({ summary: { text: title }, path: '/repo' });
    fetchSessionsPage.mockResolvedValue(createSessionListResponseFixture([
      createSessionRecordFixture({
        id: 'pinned-oldest',
        active: false,
        encryptionMode: 'e2ee',
        updatedAt: 100,
        meaningfulActivityAt: 100,
        metadata: titled('Pinned oldest'),
      }),
      createSessionRecordFixture({
        id: 'pinned-older',
        active: false,
        encryptionMode: 'e2ee',
        updatedAt: 200,
        meaningfulActivityAt: 200,
        metadata: titled('Pinned older'),
      }),
      createSessionRecordFixture({
        id: 'fresh-newest',
        active: true,
        encryptionMode: 'e2ee',
        updatedAt: 400,
        meaningfulActivityAt: 400,
        metadata: titled('Fresh newest'),
      }),
      createSessionRecordFixture({
        id: 'fresh-second',
        active: true,
        encryptionMode: 'e2ee',
        updatedAt: 300,
        meaningfulActivityAt: 300,
        metadata: titled('Fresh second'),
      }),
    ], { nextCursor: 'cursor-after-fresh-second', hasNext: true }));

    const currentnessGet = vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (String(url).includes('/v1/account/encryption/currentness')) {
        return { status: 200, data: { mode: 'e2ee', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      }
      throw new Error(`Unexpected GET ${String(url)}`);
    });
    const { listSessions } = await import('./listSessions');
    try {
      const result = await listSessions({
        credentials,
        activeOnly: false,
        archivedOnly: false,
        includeSystem: false,
        resumableOnly: false,
        includeRows: true,
        limit: 2,
      });

      expect(fetchSessionsPage).toHaveBeenCalledWith(expect.objectContaining({ limit: 2, includePinned: false }));
      expect(result.sessions.map((session) => session.id)).toEqual(['fresh-newest', 'fresh-second']);
      expect(result.rows?.map((row) => row.id)).toEqual(['fresh-newest', 'fresh-second']);
      expect(result.nextCursor).toBe('cursor-after-fresh-second');
      expect(result.hasNext).toBe(true);
    } finally {
      currentnessGet.mockRestore();
    }
  });
});
