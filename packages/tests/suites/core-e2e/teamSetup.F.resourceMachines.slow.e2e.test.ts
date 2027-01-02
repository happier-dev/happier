import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { teamGroupLabelBinding } from '@happier-dev/protocol/teams/groupLabel';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ManagedMachinePresetRecipientCensusResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import type { SessionAudienceContextV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { readOwnAccountXWingPublicKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { prepareCliPrivateLabels } from '../../../../apps/cli/src/api/privateLabels';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { createServerLightDatabaseClient } from '../../src/testkit/process/serverLightDatabase';
import { encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';

describe('Team setup F: Machine resource owner filters', () => {
  const dbProvider = process.env.HAPPIER_E2E_DB_PROVIDER === 'sqlite' ? 'sqlite' : 'postgres';
  let fixture: TeamSetupFFixture;
  let owner: Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
  let machine: Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;
  let teamId: string;
  let otherTeamId: string;
  let poolId: string;
  let presetId: string;
  let groupId: string;

  const runningSessionIds: string[] = [];
  const startControlSession = async () => {
    runningSessionIds.push((await fixture.assertKnownGoodSessionControl(owner, machine)).sessionId);
  };

  beforeAll(async () => {
    fixture = await startTeamSetupFFixture({ testDir: await mkdtemp(join(tmpdir(), 'team-setup-f-resource-machines-')),
      dbProvider, observeActionRequests: true });
    owner = await fixture.createAccount('resource-machines-owner');
    machine = await fixture.enrollDaemon(owner);
    await Promise.all([startControlSession(), createTeamResources()]);
  }, 0);
  async function createTeamResources() {
    expect((await fixture.claimHomeOwner(owner)).result.status).toBe('claimed');
    const createTeam = async (name: string) => {
      const result = await owner.executeReviewed('teams.create', { v: 1, name, requestKey: randomUUID(),
        initialOwnerAccountId: readAccountIdFromToken(owner.credentials.token) });
      if (!result.ok) throw new Error(`Team fixture refused (${result.errorCode})`);
      expect(result.ok).toBe(true);
      return TeamCreationResultV1Schema.parse(result.result).id;
    };
    teamId = await createTeam('Selected Machine resources');
    otherTeamId = await createTeam('Other Machine resources');
    groupId = randomUUID();
    const accountId = readAccountIdFromToken(owner.credentials.token);
    if (!accountId) throw new Error('Machine fixture requires an Account ID');
    const labelActor = {
      endpoint: fixture.server.baseUrl, token: owner.credentials.token, accountMode: 'e2ee',
      accountId, homeId: fixture.serverId,
      readXWingPublicKey: () => readOwnAccountXWingPublicKey(owner.credentials),
      recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
    } satisfies Omit<Parameters<typeof prepareCliPrivateLabels>[0], 'labels' | 'owner'>;
    const [groupName] = await prepareCliPrivateLabels({ ...labelActor, owner: { kind: 'team', teamId },
      labels: [{ binding: teamGroupLabelBinding(groupId, 'name'), value: 'Machine readers' }] });
    expect(await owner.executeReviewed('teams.groups.create', { v: 1, teamId, groupId, name: groupName, requestKey: randomUUID() }))
      .toMatchObject({ ok: true });
    expect(await owner.executeReviewed('teams.groups.members.add', { v: 1, teamId, groupId,
      accountId: readAccountIdFromToken(owner.credentials.token), historyAccess: 'all_existing' }))
      .toMatchObject({ ok: true });
    const grant = await owner.executeAsPerson('machines.access.grant.set', { ...machine.target,
      principal: { kind: 'group', teamId, groupId }, level: 'view' });
    expect(grant).toMatchObject({ ok: true, result: { kind: 'saved' } });
    await Promise.all([teamId, otherTeamId].map(async selectedTeamId => {
      const id = randomUUID();
      const [name] = await prepareCliPrivateLabels({ ...labelActor, owner: { kind: 'team', teamId: selectedTeamId },
        labels: [{ binding: { entity: 'machine_pool', field: 'name', id }, value: 'Team pool' }] });
      expect(await owner.executeReviewed('machines.pools.create', { poolId: id, name,
        audience: { kind: 'team', teamId: selectedTeamId }, members: [] })).toMatchObject({ ok: true });
      if (selectedTeamId === teamId) poolId = id;
      const presetOwner = { kind: 'team' as const, teamId: selectedTeamId };
      const censusResponse = await fetch(`${fixture.server.baseUrl}/v1/machines/presets/recipient-census`, {
        method: 'POST', headers: { Authorization: `Bearer ${owner.credentials.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ homeId: fixture.serverId, owner: presetOwner }),
      });
      expect(censusResponse.status).toBe(200);
      const census = ManagedMachinePresetRecipientCensusResultV1Schema.parse(await censusResponse.json());
      if (census.kind !== 'ready') throw new Error(`Preset census refused (${census.code})`);
      const preset = randomUUID();
      const sealed = await sealManagedMachinePresetContentV1({
        presetId: preset, homeId: fixture.serverId, actor: labelActor, mode: 'e2ee',
        content: { v: 1, name: 'Team preset', setup: { scripts: [{ body: 'true', affects: 'none' }] } },
        recipientCensus: census.recipients, randomBytes: length => new Uint8Array(randomBytes(length)),
      });
      expect(await owner.executeReviewed('machines.presets.create', { id: preset, homeId: fixture.serverId,
        owner: presetOwner, contentEncryptionMode: 'e2ee', ...sealed })).toMatchObject({ ok: true, result: { kind: 'saved' } });
      if (selectedTeamId === teamId) presetId = preset;
    }));
    // Retained records of the viewer's own: Team scoping must exclude them before content opening or pagination.
    const { encryption } = owner.credentials;
    if (encryption?.type !== 'dataKey' || !encryption.contentRoot) throw new Error('Machine fixture requires an enrolled Account');
    const { databaseUrl } = fixture.server;
    if (!databaseUrl) throw new Error('Machine fixture requires its own database');
    const { contentRoot } = encryption;
    const dataKey = new Uint8Array(randomBytes(32));
    const wrap = (purpose: 'machine' | 'session') => sealOwnResourceDataKeyEnvelopeV1({ purpose, dataKey, contentRoot,
      randomBytes: length => new Uint8Array(randomBytes(length)) });
    const machineKey = wrap('machine');
    const machines = Array.from({ length: 100 }, (_, index) => ({ id: randomUUID(), accountId, dataEncryptionKey: machineKey,
      metadata: encryptDataKeyBase64({ host: `unrelated-${index}`, platform: 'linux', homeDir: '/home/test',
        happyHomeDir: '/home/test/.happier', happyCliVersion: 'test' }, dataKey) }));
    const sessions = Array.from({ length: 1_000 }, (_, index) => ({ id: randomUUID(), accountId, tag: randomUUID(),
      metadata: encryptDataKeyBase64({ path: `/home/test/unrelated-${index}`, machineId: machines[index % machines.length]!.id,
        host: 'unrelated', flavor: 'claude' }, dataKey),
      agentState: encryptDataKeyBase64({ requests: {}, completedRequests: {} }, dataKey) }));
    const sessionKey = wrap('session');
    const db = await createServerLightDatabaseClient(dbProvider, databaseUrl);
    try {
      await db.$transaction(async tx => {
        expect(await tx.machine.createMany({ data: machines })).toEqual({ count: machines.length });
        expect(await tx.session.createMany({ data: sessions })).toEqual({ count: sessions.length });
        expect(await tx.sessionDataKeyEnvelope.createMany({ data: sessions.map(({ id }) => ({
          sessionId: id, recipientAccountId: accountId, encryptedDataKey: sessionKey,
        })) })).toEqual({ count: sessions.length });
      });
    } finally { await db.$disconnect(); }
  }
  afterAll(async () => { await fixture?.stop(); });

  async function spawnSession(extra: Readonly<Record<string, unknown>> = {}) {
    const result = await owner.executeReviewed('session.spawn_new', { executionTarget: machine.target,
      directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      terminal: { mode: 'plain' }, ...extra });
    if (!result.ok) throw new Error(`Machine use refused (${result.errorCode})`);
    expect(result.ok).toBe(true);
    const launched = SessionSpawnNewActionResultV1Schema.parse(result.result);
    expect(launched.type).toBe('success');
    if (launched.type !== 'success') throw new Error(`Machine launch failed (${launched.type === 'error' ? launched.code : launched.outcome})`);
    runningSessionIds.push(launched.sessionId);
    expect(await owner.readSessionMetadata(launched.sessionId)).toBeTruthy();
    return launched.sessionId;
  }

  async function useSelectedMachine() { await spawnSession(); }

  it('TS.F.kindPaging machines uses the selected Team grant and keeps its existing use path', async () => {
    await startControlSession();
    expect(await owner.execute('machines.list', { serverId: fixture.serverId, sharedWithTeamId: otherTeamId }))
      .toMatchObject({ ok: true, result: { items: [] } });
    expect(await owner.execute('machines.list', { serverId: fixture.serverId, sharedWithTeamId: teamId }))
      .toMatchObject({ ok: true, result: { items: [{ machineId: machine.target.machineId, sharedWithTeamScope: 'group' }] } });
    const ordinary = await owner.execute('machines.list', { serverId: fixture.serverId });
    expect(ordinary.ok).toBe(true);
    if (ordinary.ok) for (const row of (ordinary.result as { items: Record<string, unknown>[] }).items)
      expect(row).not.toHaveProperty('sharedWithTeamScope');
    await useSelectedMachine();
  });

  it('TS.F.kindPaging pools excludes another Team pool before projecting members', async () => {
    await startControlSession();
    const listed = await owner.execute('machines.pools.list', { sharedWithTeamId: teamId });
    expect(listed).toMatchObject({ ok: true, result: { pools: [{ pool: { id: poolId }, sharedWithTeamScope: 'team' }] } });
    if (listed.ok) expect((listed.result as { pools: unknown[] }).pools).toHaveLength(1);
    await useSelectedMachine();
  });

  it('TS.F.kindPaging presets excludes another Team preset and preserves archived selection', async () => {
    await startControlSession();
    const listed = await owner.execute('machines.presets.list', { homeId: fixture.serverId,
      sharedWithTeamId: teamId, includeArchived: true });
    expect(listed).toMatchObject({ ok: true, result: { kind: 'listed', presets: [{ id: presetId, sharedWithTeamScope: 'team' }] } });
    if (listed.ok) expect((listed.result as { presets: unknown[] }).presets).toHaveLength(1);
    const archived = await owner.executeReviewed('machines.presets.archive', { homeId: fixture.serverId,
      id: presetId, expectedRevision: 0 });
    expect(archived).toMatchObject({ ok: true, result: { kind: 'saved', preset: { archivedAt: expect.any(Number) } } });
    expect(await owner.execute('machines.presets.list', { homeId: fixture.serverId, sharedWithTeamId: teamId }))
      .toMatchObject({ ok: true, result: { kind: 'listed', presets: [] } });
    expect(await owner.execute('machines.presets.list', { homeId: fixture.serverId,
      sharedWithTeamId: teamId, includeArchived: true }))
      .toMatchObject({ ok: true, result: { kind: 'listed', presets: [{ id: presetId, archivedAt: expect.any(Number) }] } });
    if (!archived.ok) throw new Error(`Preset archive refused (${archived.errorCode})`);
    const archivedRevision = (archived.result as { preset: { revision: number } }).preset.revision;
    expect(await owner.executeReviewed('machines.presets.restore', { homeId: fixture.serverId,
      id: presetId, expectedRevision: archivedRevision })).toMatchObject({ ok: true, result: { kind: 'saved' } });
    await useSelectedMachine();
  });

  it('TS.F.summaryDemand counts the same selected Team Machine resources', async () => {
    await startControlSession();
    fixture.takeRequestObservations();
    const summary = await owner.execute('teams.sharedResources.summary' as ActionId, { v: 1, teamId });
    expect(summary).toMatchObject({ ok: true, result: { teamId, kinds: expect.arrayContaining([
      { kind: 'machines', status: 'available', count: 1 },
      { kind: 'machinePools', status: 'available', count: 1 },
      { kind: 'machinePresets', status: 'available', count: 1 },
      { kind: 'sessions', status: 'available', count: 0 },
    ]) } });
    // Sessions this file started keep running and report for themselves; this read must open nothing else.
    const requests = fixture.takeRequestObservations()
      .filter(row => !runningSessionIds.some(id => row.path.includes(`/sessions/${id}`)));
    expect(requests.filter(row => row.path === getActionSpec('teams.sharedResources.summary' as ActionId).serverTransport?.path)).toHaveLength(1);
    expect(requests.filter(row => /\/(?:machines|sessions)(?:\/|$)/.test(row.path))).toEqual([]);
    await useSelectedMachine();
  });

  it('TS.F.kindPaging excludes a Group outsider admin and applies withdrawal on the next read', async () => {
    await startControlSession();
    const viewer = await fixture.createAccount('resources-machine-admin');
    const accountId = readAccountIdFromToken(viewer.credentials.token);
    expect(await owner.executeReviewed('teams.members.add', { v: 1, teamId, accountId,
      role: 'admin', historyAccess: 'all_existing' })).toMatchObject({ ok: true });
    for (const state of ['outside', 'joined', 'revoked'] as const) {
      if (state === 'joined') expect(await owner.executeReviewed('teams.groups.members.add', {
        v: 1, teamId, groupId, accountId, historyAccess: 'all_existing' })).toMatchObject({ ok: true });
      if (state === 'revoked') expect(await owner.executeReviewed('teams.groups.members.remove', {
        v: 1, teamId, groupId, accountId })).toMatchObject({ ok: true });
      const listed = await viewer.execute('machines.list', { serverId: fixture.serverId, sharedWithTeamId: teamId });
      expect(listed).toMatchObject({ ok: true, result: { items: state === 'joined'
        ? [{ machineId: machine.target.machineId, sharedWithTeamScope: 'group' }] : [] } });
      expect(await viewer.execute('teams.sharedResources.summary' as ActionId, { v: 1, teamId }))
        .toMatchObject({ ok: true, result: { kinds: expect.arrayContaining([
          { kind: 'machines', status: 'available', count: state === 'joined' ? 1 : 0 },
        ]) } });
    }
    // A Team grant admits this admin without disclosing a private Group arm.
    // Joining that Group adds exactly its provenance; another Team never does.
    for (const selectedTeamId of [teamId, otherTeamId]) expect(await owner.executeAsPerson('machines.access.grant.set', {
      ...machine.target, principal: { kind: 'team', teamId: selectedTeamId }, level: 'view',
    })).toMatchObject({ ok: true, result: { kind: 'saved' } });
    for (const state of ['outside', 'joined', 'revoked'] as const) {
      if (state === 'joined') expect(await owner.executeReviewed('teams.groups.members.add', {
        v: 1, teamId, groupId, accountId, historyAccess: 'all_existing' })).toMatchObject({ ok: true });
      if (state === 'revoked') expect(await owner.executeReviewed('teams.groups.members.remove', {
        v: 1, teamId, groupId, accountId })).toMatchObject({ ok: true });
      expect(await viewer.execute('machines.list', { serverId: fixture.serverId, sharedWithTeamId: teamId }))
        .toMatchObject({ ok: true, result: { items: [{ machineId: machine.target.machineId,
          sharedWithTeamScope: state === 'joined' ? 'team_and_group' : 'team' }] } });
    }
    expect(await owner.execute('machines.list', { serverId: fixture.serverId, sharedWithTeamId: otherTeamId }))
      .toMatchObject({ ok: true, result: { items: [{ machineId: machine.target.machineId, sharedWithTeamScope: 'team' }] } });
    for (const selectedTeamId of [teamId, otherTeamId]) expect(await owner.executeAsPerson('machines.access.grant.remove', {
      ...machine.target, principal: { kind: 'team', teamId: selectedTeamId },
    })).toMatchObject({ ok: true });
    await useSelectedMachine();
  });

  it('TS.F.summaryDemand preserves Session audience, recording privacy and membership history', async () => {
    await startControlSession();
    const grant = { subject: { kind: 'team', teamId }, accessLevel: 'view', canApprovePermissions: false };
    const historical = await spawnSession({ primaryTeamId: teamId, initialAccess: { grants: [grant] } });
    const viewer = await fixture.createAccount('resources-session-viewer');
    expect(await owner.executeReviewed('teams.members.add', { v: 1, teamId,
      accountId: readAccountIdFromToken(viewer.credentials.token), role: 'member', historyAccess: 'from_membership' }))
      .toMatchObject({ ok: true });
    const groupGrant = { subject: { kind: 'group', teamId, groupId }, accessLevel: 'view', canApprovePermissions: false };
    const current = await spawnSession({ primaryTeamId: teamId, initialAccess: { grants: [grant, groupGrant] } });
    const privateRecording = await spawnSession({ primaryTeamId: teamId, transcriptStorage: 'direct' });
    const unrelated = await spawnSession({ primaryTeamId: otherTeamId });
    const listed = await viewer.execute('session.list', { query: { v: 1, storage: 'active', includeInactive: true,
      scope: 'all_accessible', attention: 'any', audiences: { include: [{ kind: 'team', teamId }], exclude: [] }, tagIds: { include: [], exclude: [] } } });
    if (!listed.ok) throw new Error(`Session list refused (${listed.errorCode})`);
    expect(listed.ok).toBe(true);
    // A Session's row names the Team and Groups it is shared with; the other kinds sum that up as `sharedWithTeamScope`.
    type SessionRow = { id: string; effectiveAccess?: { audienceContext?: SessionAudienceContextV1 | null } };
    const sharedThrough = (sessions: readonly SessionRow[], id: string) => {
      const audience = sessions.find(session => session.id === id)?.effectiveAccess?.audienceContext;
      return audience ? [audience, ...audience.others ?? []].map(({ kind }) => kind).sort() : [];
    };
    const rows = (listed.result as { sessions: SessionRow[] }).sessions;
    const sessionIds = rows.map(session => session.id);
    expect(sessionIds).toContain(current);
    expect(sharedThrough(rows, current)).toEqual(['team']);
    for (const hidden of [historical, privateRecording, unrelated]) expect(sessionIds).not.toContain(hidden);
    expect(await viewer.execute('teams.sharedResources.summary' as ActionId, { v: 1, teamId }))
      .toMatchObject({ ok: true, result: { kinds: expect.arrayContaining([
        { kind: 'sessions', status: 'available', count: 1 },
      ]) } });
    const accountId = readAccountIdFromToken(viewer.credentials.token);
    expect(await owner.executeReviewed('teams.groups.members.add', { v: 1, teamId, groupId, accountId,
      historyAccess: 'all_existing' })).toMatchObject({ ok: true });
    const groupOnly = await spawnSession({ primaryTeamId: teamId, initialAccess: { grants: [groupGrant] } });
    for (const joined of [true, false]) {
      if (!joined) expect(await owner.executeReviewed('teams.groups.members.remove', { v: 1, teamId, groupId, accountId }))
        .toMatchObject({ ok: true });
      const scoped = await viewer.execute('session.list', { query: { v: 1, storage: 'active', includeInactive: true,
        scope: 'all_accessible', attention: 'any', audiences: { include: [{ kind: 'team', teamId }], exclude: [] }, tagIds: { include: [], exclude: [] } } });
      if (!scoped.ok) throw new Error(`Session list refused (${scoped.errorCode})`);
      expect(scoped.ok).toBe(true);
      const scopedRows = (scoped.result as { sessions: SessionRow[] }).sessions;
      expect(sharedThrough(scopedRows, current)).toEqual(joined ? ['group', 'team'] : ['team']);
      if (joined) expect(sharedThrough(scopedRows, groupOnly)).toEqual(['group']);
      else expect(scopedRows.map(row => row.id)).not.toContain(groupOnly);
    }
    await useSelectedMachine();
  });
});
