import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionListQueryV1, SessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { SessionMetadataOwnerPatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import type { Metadata } from '@/api/types';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { createMachineSessionProjectReclassification } from './reclassifyMachineSessionProjects';

afterEach(() => vi.restoreAllMocks());

const HOME = 'srv_home';
const credentials = { token: 'owner-token', encryption: null } as const;
const ref = (id: string, rootPath: string, machineId = 'machine-a'): WorkspaceRefV1 => ({ id, serverId: HOME, machineId, rootPath, createdAtMs: 1 });

type Row = { id: string; metadata: Metadata; projectKey: string | null; none: boolean; owner: boolean };

/** The Home is the network boundary: it stores rows and applies the published selector semantics. */
function createHome(rows: Row[]) {
  const queries: SessionListQueryV1[] = [];
  const patches: Array<{ sessionId: string; projectKey: string | null | undefined }> = [];
  const ownerMetadata = new Map<string, SessionOwnerMetadataEnvelopeV1>();
  const sharedMetadata = new Map<string, string>();
  const raw = (row: Row): RawSessionRecord => {
    const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain',
      metadata: row.metadata, agentState: null });
    return createSessionRecordFixture({ id: row.id, encryptionMode: 'plain', metadataVersion: 0, agentStateVersion: 0,
      metadataLayoutVersion: 1, metadata: sharedMetadata.get(row.id) ?? fields.sharedMetadata.ciphertext,
      ownerMetadata: ownerMetadata.get(row.id) ?? fields.ownerMetadata,
      projectKey: row.projectKey, ...(row.none ? { projectKeyNone: true as const } : {}),
      ...(row.owner ? { share: null } : { share: { accessLevel: 'edit', canApprovePermissions: false } }) }) as RawSessionRecord;
  };
  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: { mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 0,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } };
    throw new Error(`unexpected GET ${String(url)}`);
  });
  vi.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
    const patch = SessionMetadataOwnerPatchV1Schema.parse(body);
    const sessionId = String(url).split('/').pop()!;
    patches.push({ sessionId, projectKey: patch.projectKey });
    const row = rows.find(candidate => candidate.id === sessionId)!;
    ownerMetadata.set(sessionId, patch.ownerMetadata);
    sharedMetadata.set(sessionId, patch.sharedMetadata.ciphertext);
    if (patch.projectKey !== undefined) { row.projectKey = patch.projectKey; row.none = patch.projectKey === null; }
    return { status: 200, data: { success: true, metadataLayoutVersion: 1,
      sharedMetadata: { version: patch.sharedMetadata.expectedVersion + 1 }, agentState: { version: patch.agentState.expectedVersion + 1 } } };
  });
  const readCandidates = async (query: SessionListQueryV1) => {
    queries.push(query);
    const selection = query.projectKeys!;
    const selected = rows.filter(row => selection.none ? row.projectKey === null && row.none
      : row.projectKey === null ? !row.none : selection.include.includes(row.projectKey));
    return { sessions: query.storage === 'active' ? selected.map(raw) : [], hasNext: false, nextCursor: null };
  };
  return { queries, patches, readCandidates, sharedMetadata };
}

describe('machine Session Project reclassification', () => {
  it('joins this Machine\'s no-Project Sessions at an exact new root, and downgrades them when that checkout is forgotten', async () => {
    const at = (path: string, extra: Partial<Metadata> = {}) => createTestMetadata({ path, machineId: 'machine-a', ...extra });
    const rows: Row[] = [
      { id: 'exact', metadata: at('/work/app'), projectKey: null, none: true, owner: true },
      { id: 'sibling-prefix', metadata: at('/work/app-2'), projectKey: null, none: true, owner: true },
      { id: 'subfolder', metadata: at('/work/app/sub'), projectKey: null, none: true, owner: true },
      { id: 'other-machine', metadata: createTestMetadata({ path: '/work/app', machineId: 'machine-b' }), projectKey: null, none: true, owner: true },
      { id: 'managed', metadata: at('/work/app', { sessionDirectoryV1: { v: 1, kind: 'managed' } } as Partial<Metadata>), projectKey: null, none: true, owner: true },
      { id: 'shared', metadata: at('/work/app'), projectKey: null, none: true, owner: false },
      { id: 'windows', metadata: at('c:/work/App'), projectKey: null, none: true, owner: true },
      { id: 'unclassified', metadata: at('/work/app'), projectKey: null, none: false, owner: true },
    ];
    const home = createHome(rows);
    const reclassify = createMachineSessionProjectReclassification({ credentials, machineId: 'machine-a',
      resolveHomeServerId: async () => HOME, readCandidates: home.readCandidates });
    const unrelated = ref('elsewhere', '/elsewhere', 'machine-b');
    const before = { scopeKey: 'scope', workspaceRefs: [unrelated] };
    const opened = { scopeKey: 'scope', workspaceRefs: [unrelated, ref('app', '/work/app'), ref('win', 'C:\\Work\\App')] };

    await reclassify(before, opened);
    expect(home.patches).toEqual([{ sessionId: 'exact', projectKey: 'app' }, { sessionId: 'windows', projectKey: 'win' }]);
    // Only owner-published no-Project rows are read, once per storage.
    expect(home.queries.map(query => [query.storage, query.projectKeys])).toEqual([
      ['active', { include: [], exclude: [], none: true }], ['archived', { include: [], exclude: [], none: true }]]);

    // A republished census without a change on this Machine reads and writes nothing.
    await reclassify(opened, { scopeKey: 'scope', workspaceRefs: [...opened.workspaceRefs, ref('remote', '/work/app', 'machine-b')] });
    expect(home.queries).toHaveLength(2);
    expect(home.patches).toHaveLength(2);

    // Forgetting the checkout returns its Sessions on this Machine to "no Project"; the other checkout keeps its own.
    rows.push({ id: 'other-machine-keyed', metadata: createTestMetadata({ path: '/work/app', machineId: 'machine-b',
      workspaceId: 'app', projectId: 'app' } as Partial<Metadata>), projectKey: 'app', none: false, owner: true });
    await reclassify(opened, { scopeKey: 'scope', workspaceRefs: [unrelated, ref('win', 'C:\\Work\\App')] });
    expect(home.patches.slice(2)).toEqual([{ sessionId: 'exact', projectKey: null }]);
    expect(home.queries.slice(2).map(query => query.projectKeys)).toEqual([{ include: ['app'], exclude: [] }, { include: ['app'], exclude: [] }]);

    // Reopening the folder joins it again through the same owner.
    await reclassify({ scopeKey: 'scope', workspaceRefs: [unrelated, ref('win', 'C:\\Work\\App')] }, opened);
    expect(home.patches.slice(3)).toEqual([{ sessionId: 'exact', projectKey: 'app' }]);
  });

  it('clears both historic and current Project stamps for a forgotten grouped checkout and rejoins it under its new ID', async () => {
    const rows: Row[] = [
      { id: 'anchor', metadata: createTestMetadata({ path: '/work/anchor', machineId: 'machine-a' }), projectKey: null, none: true, owner: true },
      { id: 'historic-member', metadata: createTestMetadata({ path: '/work/member', machineId: 'machine-a' }), projectKey: null, none: true, owner: true },
    ];
    const home = createHome(rows);
    const reclassify = createMachineSessionProjectReclassification({ credentials, machineId: 'machine-a',
      resolveHomeServerId: async () => HOME, readCandidates: home.readCandidates });
    const census = (...workspaceRefs: WorkspaceRefV1[]) => ({ scopeKey: 'scope', workspaceRefs });
    const anchor = ref('anchor', '/work/anchor');
    const member = ref('member', '/work/member');
    const grouped = { ...member, projectKey: anchor.id };

    await reclassify(census(), census(anchor, member));
    expect(rows.map(row => row.projectKey)).toEqual(['anchor', 'member']);
    await reclassify(census(anchor, member), census(anchor, grouped));
    // A Session classified after grouping carries the anchor key but names the same checkout.
    rows.push({ id: 'current-member', metadata: createTestMetadata({ path: '/work/member', machineId: 'machine-a',
      workspaceId: member.id, projectId: anchor.id }), projectKey: anchor.id, none: false, owner: true });

    await reclassify(census(anchor, grouped), census(anchor));
    expect(rows.map(row => row.projectKey)).toEqual(['anchor', null, null]);
    expect(home.patches.filter(patch => patch.sessionId === 'anchor')).toEqual([{ sessionId: 'anchor', projectKey: 'anchor' }]);

    await reclassify(census(anchor), census(anchor, ref('reopened', '/work/member')));
    expect(rows.map(row => row.projectKey)).toEqual(['anchor', 'reopened', 'reopened']);
  });

  it('replaces a Source stamp when the checkout changes and clears it when the checkout is forgotten', async () => {
    const home = createHome([{ id: 'session', metadata: createTestMetadata({ path: '/work/app', machineId: 'machine-a' }),
      projectKey: null, none: true, owner: true }]);
    const features = FeaturesResponseSchema.parse({ features: {}, capabilities: { session: { projectSourceId: true } } });
    const reclassify = createMachineSessionProjectReclassification({ credentials, machineId: 'machine-a',
      resolveHomeServerId: async () => HOME, resolveServerFeaturesSnapshot: () => features, readCandidates: home.readCandidates });
    const census = (...workspaceRefs: WorkspaceRefV1[]) => ({ scopeKey: 'scope', workspaceRefs });
    const first = { ...ref('first', '/work/app'), source: { sourceId: 'first-source', revision: 1 } };
    const second = { ...ref('second', '/work/app'), source: { sourceId: 'second-source', revision: 2 } };
    const readShared = () => JSON.parse(home.sharedMetadata.get('session') ?? 'null');

    await reclassify(census(), census(first));
    expect(readShared()).toMatchObject({ projectSourceId: 'first-source' });
    await reclassify(census(first), census(second));
    expect(readShared()).toMatchObject({ projectSourceId: 'second-source' });
    await reclassify(census(second), census());
    expect(readShared()).not.toHaveProperty('projectSourceId');
  });

  it('leaves controller Sessions alone when a guest opens the same path', async () => {
    const home = createHome([{ id: 'controller', metadata: createTestMetadata({ path: '/work/app', machineId: 'machine-a' }),
      projectKey: null, none: true, owner: true }]);
    const reclassify = createMachineSessionProjectReclassification({ credentials, machineId: 'machine-a',
      resolveHomeServerId: async () => HOME, readCandidates: home.readCandidates });
    const before = { scopeKey: 'scope', workspaceRefs: [] };
    const opened = { scopeKey: 'scope', workspaceRefs: [{ v: 2, kind: 'managed', id: 'guest-checkout', serverId: HOME,
      managedId: 'guest', controller: { machineId: 'machine-a', installationId: 'installation-a' },
      rootPath: '/work/app', createdAtMs: 1 }] } satisfies Parameters<typeof reclassify>[1];

    await reclassify(before, opened);
    await reclassify(opened, before);
    expect(home.queries).toEqual([]);
    expect(home.patches).toEqual([]);
  });
});
