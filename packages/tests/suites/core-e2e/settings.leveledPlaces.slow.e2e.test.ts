import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ApprovalRequestDecideInputSchema } from '@happier-dev/protocol/actions/specs/approvals';
import { PROJECT_SOURCE_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { SettingsDeclarationActionOutputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { ProjectSessionDefaultsGetOutputV1Schema } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import { ProjectSourcesReadOutputV1Schema, ProjectSourcesUpdateOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import {
  TEAM_CREATE_ACTION_ID_V1,
  TEAM_GROUP_CREATE_ACTION_ID_V1,
  TEAM_MEMBER_ADD_ACTION_ID_V1,
  TEAM_POLICY_SET_ACTION_ID_V1,
} from '@happier-dev/protocol/teams/actionIdsV1';
import { TeamGroupV1Schema } from '@happier-dev/protocol/teams/group';
import { TeamMemberMutationResultV1Schema } from '@happier-dev/protocol/teams/membership';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'leveled-settings' });
const anchor = 'coordination.helperQuietReport';

type Account = Awaited<ReturnType<Awaited<ReturnType<typeof startProjectDaemonFixture>>['createAccount']>>;

async function startSettingsHome(label: string) {
  const home = await startProjectDaemonFixture({ testDir: run.testDir(label), dbProvider: 'sqlite', personActionSurface: 'coreAction' });
  onTestFinished(() => home.stop());
  const owner = await home.createAccount(`quiet-report-${label}-owner`);
  expect((await home.claimHomeOwner(owner)).result.status).toBe('claimed');
  return { home, owner };
}

function accountId(account: Account) {
  const id = readAccountIdFromToken(account.credentials.token);
  if (!id) throw new Error('Settings fixture Account token omitted its id');
  return id;
}

async function createTeam(owner: Account, name: string) {
  const created = await owner.executeAsPerson(TEAM_CREATE_ACTION_ID_V1, {
    v: 1, name, requestKey: randomUUID(), initialOwnerAccountId: accountId(owner),
  });
  if (!created.ok) throw new Error(`Team creation refused (${created.errorCode})`);
  return TeamSummaryV1Schema.parse(created.result).id;
}

async function addTeamMember(owner: Account, teamId: string, account: Account, role: 'admin' | 'member') {
  const id = accountId(account);
  const added = await owner.executeAsPerson(TEAM_MEMBER_ADD_ACTION_ID_V1, {
    v: 1, teamId, accountId: id, role, historyAccess: 'all_existing',
  });
  if (!added.ok) throw new Error(`Team membership refused (${added.errorCode})`);
  expect(TeamMemberMutationResultV1Schema.parse(added.result)).toMatchObject({ accountId: id, role, status: 'active' });
}

async function allowCliPolicyWriter(account: Account, actionId: ActionId) {
  expect(await account.executeAsPerson('actions.policy.set', { actionId, audience: 'cli', mode: 'allowed' }))
    .toMatchObject({ ok: true, result: { mode: 'allowed' } });
}

function savedSettingRevision(result: Awaited<ReturnType<Account['executeAsPerson']>>) {
  if (!result.ok) throw new Error(`Settings edit refused (${result.errorCode})`);
  const saved = SettingsDeclarationActionOutputSchemasV1['settings.set'].parse(result.result);
  if (!('revision' in saved) || typeof saved.revision !== 'number') {
    throw new Error('Settings edit did not return a revision for Undo');
  }
  return saved.revision;
}

it('changes Home defaults through Settings and preserves revision, Account overrides, and Home authority', async () => {
  const { home, owner } = await startSettingsHome('home');
  const member = await home.createAccount('quiet-report-home-member');

  await allowCliPolicyWriter(owner, 'home.policy.set');
  await allowCliPolicyWriter(member, 'home.policy.set');
  const target = { kind: 'home', serverId: home.serverId };
  const input = { anchor, target };
  const revision = await owner.withPersonActionClient(async execute => {
    expect(await execute('settings.get', input)).toMatchObject({ ok: true, result: { unset: true } });
    const first = await owner.execute('settings.set', { ...input, value: { afterMinutes: 9 } });
    const firstRevision = savedSettingRevision(first);
    const second = await owner.execute('settings.set', { ...input, value: { afterMinutes: 7 } });
    expect(second).toMatchObject({ ok: true,
      result: { value: { afterMinutes: 7 }, revision: firstRevision + 1, effective: { source: 'home' } } });
    expect(await execute('settings.reset', { ...input, expectedRevision: firstRevision })).toMatchObject({
      ok: false, errorCode: 'home_policy_revision_conflict',
    });
    return savedSettingRevision(second);
  });
  await member.withPersonActionClient(async execute => {
    expect(await execute('settings.get', { anchor })).toMatchObject({ ok: true,
      result: { unset: true, effective: { source: 'home', value: { afterMinutes: 7 } } } });
    expect(await execute('settings.set', { anchor, value: { afterMinutes: null } })).toMatchObject({ ok: true });
    expect(await member.execute('settings.set', { ...input, value: { afterMinutes: 5 } })).toMatchObject({
      ok: false, errorCode: 'home_governance_forbidden',
    });
    expect(await execute('settings.get', { anchor })).toMatchObject({ ok: true,
      result: { value: { afterMinutes: null }, effective: { source: 'member' } } });
    expect(await execute('settings.get', input)).toMatchObject({ ok: true,
      result: { value: { afterMinutes: 7 }, effective: { source: 'member', value: { afterMinutes: null } } } });
  });
  await owner.withPersonActionClient(async execute => {
    expect(await execute('settings.reset', { ...input, expectedRevision: revision })).toMatchObject({ ok: true,
      result: { unset: true, revision: revision + 1, effective: { source: 'default' } } });
    expect(await execute('settings.reset', input)).toMatchObject({ ok: true, result: { unset: true, revision: revision + 1 } });
    const read = await execute('home.governance.get', {});
    if (!read.ok) throw new Error(read.errorCode);
    expect(HomeGovernanceProjectionV1Schema.parse(read.result).policy.sessionDefaults?.settings).toEqual({});
  });
});

it('edits private and shared Project defaults independently at the owning writers', async () => {
  const { home, owner } = await startSettingsHome('projects');
  const reader = await home.createAccount('quiet-report-project-reader');
  const teamId = await createTeam(owner, 'Project readers');
  await addTeamMember(owner, teamId, reader, 'member');

  const createSource = async (name: string, share = false) => {
    const result = await owner.executeAsPerson('projects.sources.create', {
      serverId: home.serverId, name, requestKey: randomUUID(),
      ...(share ? { audience: [{ principal: { kind: 'team', teamId }, level: 'view' }] } : {}),
    });
    if (!result.ok) throw new Error(result.errorCode);
    const parsed = ProjectSourcesReadOutputV1Schema.parse(result.result);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.source.id;
  };
  const [first, second] = [await createSource('One Project', true), await createSource('Another Project')];
  const target = (scope: 'personal' | 'shared', projectKey: string, sourceId: string) => ({
    kind: 'project', serverId: home.serverId, scope, projectKey, sourceId,
  });
  const mine = { anchor, target: target('personal', 'quiet-first', first) };
  const shared = { anchor, target: target('shared', 'quiet-first', first) };
  const other = { anchor, target: target('shared', 'quiet-second', second) };
  const sharedRevision = await owner.withPersonActionClient(async execute => {
    expect(await owner.execute('settings.set', { ...other, value: { afterMinutes: null } })).toMatchObject({ ok: true });
    const sharedSave = await owner.execute('settings.set', { ...shared, value: { afterMinutes: 10 } });
    expect(sharedSave).toMatchObject({ ok: true,
      result: { value: { afterMinutes: 10 }, effective: { source: 'project' } } });
    const personalSave = await owner.execute('settings.set', { ...mine, value: { afterMinutes: 4 } });
    expect(personalSave).toMatchObject({ ok: true,
      result: { value: { afterMinutes: 4 }, effective: { source: 'personal-project' } } });
    expect(await execute('settings.get', mine)).toMatchObject({ ok: true,
      result: { value: { afterMinutes: 4 }, effective: { source: 'personal-project' } } });
    expect(await execute('settings.get', shared)).toMatchObject({ ok: true,
      result: { value: { afterMinutes: 10 }, effective: { source: 'personal-project', value: { afterMinutes: 4 } } } });
    expect(await execute('settings.get', other)).toMatchObject({ ok: true,
      result: { value: { afterMinutes: null }, effective: { source: 'project' } } });
    const personalRevision = savedSettingRevision(personalSave);
    expect(await execute('settings.reset', { ...mine, expectedRevision: personalRevision })).toMatchObject({ ok: true,
      result: { unset: true, effective: { source: 'project', value: { afterMinutes: 10 } } } });
    return savedSettingRevision(sharedSave);
  });
  await reader.withPersonActionClient(async execute => {
    expect(await execute('settings.get', shared)).toMatchObject({ ok: true, result: { value: { afterMinutes: 10 } } });
    expect(await reader.execute('settings.set', { ...shared, value: { afterMinutes: 6 } })).toMatchObject({
      ok: false, errorCode: 'source_access_denied',
    });
  });
  const actionPolicy = await owner.executeAsPerson('actions.policy.set', {
    actionId: PROJECT_SOURCE_UPDATE_ACTION_ID_V1, audience: 'cli', mode: 'ask_first',
  });
  expect(actionPolicy).toMatchObject({ ok: true, result: { mode: 'ask_first' } });
  const approvals = new Set<string>();
  const reviewed = await owner.executeReviewed('settings.reset', { ...shared, expectedRevision: sharedRevision }, {},
    async (actionId, input, context) => {
      expect(actionId).toBe('approval.request.decide');
      const decision = ApprovalRequestDecideInputSchema.parse(input);
      approvals.add(decision.artifactId);
      return await owner.executeAsPerson(actionId, input, context);
    });
  expect(approvals.size).toBe(1);
  const [artifactId] = approvals;
  if (!reviewed.ok) throw new Error(`Approved Project reset refused (${reviewed.errorCode})`);
  const written = ProjectSourcesUpdateOutputV1Schema.parse(reviewed.result);
  if (!written.ok) throw new Error(`Project Source writer refused the approved reset (${written.error})`);
  expect(written.source.id).toBe(first);
  expect(written.sessionDefaults).toMatchObject({ revision: sharedRevision + 1 });
  expect(written.sessionDefaults?.defaults?.settings).toEqual({});
  await owner.withPersonActionClient(async execute => {
    const receipt = await execute('approval.request.get', { artifactId });
    if (!receipt.ok) throw new Error(`Approved Project receipt unavailable (${receipt.errorCode})`);
    const { request } = ApprovalRequestGetResultV1Schema.parse(receipt.result);
    expect(request).toMatchObject({ actionId: PROJECT_SOURCE_UPDATE_ACTION_ID_V1,
      execution: { ok: true, result: written } });
    const read = await execute('projects.sessionDefaults.get', {
      projectRef: { serverId: home.serverId, projectKey: shared.target.projectKey },
      sourceRef: { serverId: home.serverId, sourceId: first },
    });
    if (!read.ok) throw new Error(read.errorCode);
    const { personalDefaultsRow, sourceDefaultsRow } = ProjectSessionDefaultsGetOutputV1Schema.parse(read.result);
    expect(personalDefaultsRow?.defaults?.settings).toEqual({});
    expect(sourceDefaultsRow?.revision).toBe(sharedRevision + 1);
    expect(sourceDefaultsRow?.defaults?.settings).toEqual({});
    expect(await execute('settings.get', other)).toMatchObject({ ok: true,
      result: { value: { afterMinutes: null }, effective: { source: 'project' } } });
  });
});

it('commits the Project quiet interval at managed Session start and inherits after reset', async () => {
  const { home, owner } = await startSettingsHome('managed-start');
  const machine = await home.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath() } });
  const lead = await home.assertKnownGoodSessionControl(owner, machine);
  const cli = await owner.actionsFromEnrolledCli(machine);
  const created = await owner.executeAsPerson('projects.sources.create', {
    serverId: home.serverId, name: 'Helper Project', requestKey: randomUUID(),
  });
  if (!created.ok) throw new Error(created.errorCode);
  const source = ProjectSourcesReadOutputV1Schema.parse(created.result);
  if (!source.ok) throw new Error(source.error);

  const projectRef = { serverId: home.serverId, projectKey: 'quiet-helper' };
  const sourceRef = { serverId: home.serverId, sourceId: source.source.id };
  const target = { kind: 'project', ...projectRef, sourceId: sourceRef.sourceId };
  const shared = { anchor, target: { ...target, scope: 'shared' } };
  const personal = { anchor, target: { ...target, scope: 'personal' } };
  expect(await cli.execute('settings.set', { ...shared, value: { afterMinutes: 6 } })).toMatchObject({ ok: true });
  const revision = savedSettingRevision(await cli.execute('settings.set', { ...personal, value: { afterMinutes: 4 } }));

  async function startHelper() {
    const started = await cli.executeReviewed('session.spawn_new', {
      executionTarget: machine.target,
      projectContext: { projectRef, sourceRef },
      directory: { kind: 'path', path: machine.workspaceDir },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      manager: { sessionId: lead.sessionId },
      terminal: { mode: 'plain' },
    });
    const joined = await joinSessionStart({ executeAsPerson: cli.execute }, home.serverId, started);
    if (!joined.ok) throw new Error(joined.errorCode);
    const result = SessionSpawnNewActionResultV1Schema.parse(joined.result);
    if (result.type !== 'success') throw new Error(`Helper did not start (${result.type})`);
    const session = await owner.readSessionCrypto(result.sessionId);
    expect(session.sessionBefore).toMatchObject({ manager: { sessionId: lead.sessionId } });
    return { sessionId: result.sessionId, metadata: session.metadata };
  }

  const before = await startHelper();
  expect(before.metadata).toMatchObject({ tellLeadWhenQuietAfterMs: 4 * 60_000 });
  expect(await cli.execute('settings.reset', { ...personal, expectedRevision: revision })).toMatchObject({
    ok: true, result: { unset: true, effective: { source: 'project', value: { afterMinutes: 6 } } },
  });
  const after = await startHelper();
  expect(after.sessionId).not.toBe(before.sessionId);
  expect(after.metadata).toMatchObject({ tellLeadWhenQuietAfterMs: 6 * 60_000 });
  expect(await owner.readSessionMetadata(before.sessionId)).toMatchObject({ tellLeadWhenQuietAfterMs: 4 * 60_000 });
});

it('preserves a CLI Team choice through a predecessor save and a refused member edit', async () => {
  const { home, owner } = await startSettingsHome('team');
  const member = await home.createAccount('quiet-report-team-member');
  const teamId = await createTeam(owner, 'Tell the lead if a helper goes quiet');
  await addTeamMember(owner, teamId, member, 'member');
  await allowCliPolicyWriter(owner, TEAM_POLICY_SET_ACTION_ID_V1);
  await allowCliPolicyWriter(member, TEAM_POLICY_SET_ACTION_ID_V1);
  const input = { anchor, target: { kind: 'team', serverId: home.serverId, teamId } };
  const futureSettings = { futureQuietReportRecipient: { recipient: 'coordinator' } };

  const revision = await owner.withPersonActionClient(async execute => {
    const seed = await execute(TEAM_POLICY_SET_ACTION_ID_V1, { v: 1, teamId, managedTeamDefaults: { settings: futureSettings } });
    if (!seed.ok) throw new Error(`Team settings seed refused (${seed.errorCode})`);
    expect(await execute('settings.get', input)).toMatchObject({ ok: true, result: { unset: true } });
    const first = await owner.execute('settings.set', { ...input, value: { afterMinutes: 7 } });
    const firstRevision = savedSettingRevision(first);
    const saved = await owner.execute('settings.set', { ...input, value: { afterMinutes: 8 } });
    expect(saved).toMatchObject({ ok: true, result: { value: { afterMinutes: 8 }, effective: { source: 'team' } } });
    expect(await execute('settings.reset', { ...input, expectedRevision: firstRevision })).toMatchObject({
      ok: false, errorCode: 'team_conflict',
    });
    return savedSettingRevision(saved);
  });
  expect(await member.execute('settings.set', { ...input, value: { afterMinutes: 4 } })).toMatchObject({
    ok: false, errorCode: 'team_forbidden',
  });
  expect(await owner.execute('settings.get', input)).toMatchObject({ ok: true,
    result: { value: { afterMinutes: 8 }, revision, effective: { source: 'team' } } });

  // Predecessor clients use the legacy wire shape for both read and save.
  const legacyRequest = async (path: string, patch: Record<string, unknown> = {}) => fetchJson<unknown>(
    new URL(path, home.server.baseUrl).href, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.auth.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ v: 1, teamId, ...patch }),
    },
  );
  const previous = await legacyRequest('/v1/teams/get');
  expect(previous.status).toBe(200);
  expect(TeamSummaryV1Schema.parse(previous.data).policy.managedDefaults?.team).toEqual({});
  const legacyDefaults = { approvalProfileId: 'legacy-profile' };
  const replaced = await legacyRequest('/v1/teams/policy/set', { managedTeamDefaults: legacyDefaults });
  expect(replaced.status).toBe(200);
  expect(TeamSummaryV1Schema.parse(replaced.data).policy.managedDefaults?.team).toEqual(legacyDefaults);
  const afterLegacy = revision + 1;
  expect(await owner.execute('settings.get', input)).toMatchObject({ ok: true,
    result: { value: { afterMinutes: 8 }, revision: afterLegacy, effective: { source: 'team' } } });
  await owner.withPersonActionClient(async execute => {
    expect(await execute('settings.reset', { ...input, expectedRevision: afterLegacy })).toMatchObject({ ok: true,
      result: { unset: true, revision: afterLegacy + 1, effective: { source: 'default' } } });
    expect(await execute('settings.reset', input)).toMatchObject({ ok: true,
      result: { unset: true, revision: afterLegacy + 1 } });
    const read = await execute('teams.get', { v: 1, teamId, includeManagedDefaultsRevision: true });
    if (!read.ok) throw new Error(read.errorCode);
    expect(TeamSummaryV1Schema.parse(read.result).policy.managedDefaults?.team).toEqual({ ...legacyDefaults, settings: futureSettings });
  });
});

it('edits Group defaults as a Team manager and resets to the Team value', async () => {
  const { home, owner } = await startSettingsHome('group');
  const manager = await home.createAccount('quiet-report-group-manager');
  const member = await home.createAccount('quiet-report-group-team-member');
  const teamId = await createTeam(owner, 'Quiet report groups');
  await addTeamMember(owner, teamId, manager, 'admin');
  await addTeamMember(owner, teamId, member, 'member');
  const groupId = await manager.withPersonActionClient(async execute => {
    const created = await execute(TEAM_GROUP_CREATE_ACTION_ID_V1, {
      v: 1, teamId, groupId: randomUUID(), name: 'Report sooner', requestKey: randomUUID(),
    });
    if (!created.ok) throw new Error(`Group creation refused (${created.errorCode})`);
    return TeamGroupV1Schema.parse(created.result).id;
  });
  await allowCliPolicyWriter(manager, TEAM_POLICY_SET_ACTION_ID_V1);
  await allowCliPolicyWriter(member, TEAM_POLICY_SET_ACTION_ID_V1);
  const input = { anchor, target: { kind: 'group', serverId: home.serverId, teamId, groupId } };
  const seed = await owner.executeAsPerson(TEAM_POLICY_SET_ACTION_ID_V1, {
    v: 1, teamId, managedTeamDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 9 } } },
  });
  if (!seed.ok) throw new Error(`Team settings seed refused (${seed.errorCode})`);

  const revision = await manager.withPersonActionClient(async execute => {
    expect(await execute('settings.get', input)).toMatchObject({ ok: true,
      result: { unset: true, effective: { source: 'team', value: { afterMinutes: 9 } } } });
    const saved = await manager.execute('settings.set', { ...input, value: { afterMinutes: 3 } });
    expect(saved).toMatchObject({ ok: true,
      result: { value: { afterMinutes: 3 }, effective: { source: 'group' } } });
    return savedSettingRevision(saved);
  });
  await member.withPersonActionClient(async execute => {
    expect(await execute('settings.get', input)).toMatchObject({ ok: true,
      result: { unreadable: true, effective: { source: 'group', status: 'unavailable',
        failure: { errorCode: 'setting_value_unavailable' } } } });
    expect(await member.execute('settings.set', { ...input, value: { afterMinutes: 5 } })).toMatchObject({
      ok: false, errorCode: 'team_forbidden',
    });
  });
  await manager.withPersonActionClient(async execute => {
    expect(await execute('settings.get', input)).toMatchObject({ ok: true,
      result: { value: { afterMinutes: 3 }, effective: { source: 'group' } } });
    expect(await execute('settings.reset', { ...input, expectedRevision: revision })).toMatchObject({ ok: true,
      result: { unset: true, effective: { source: 'team', value: { afterMinutes: 9 } } } });
    const read = await execute('teams.get', { v: 1, teamId, includeManagedDefaultsRevision: true });
    if (!read.ok) throw new Error(read.errorCode);
    const { managedDefaults } = TeamSummaryV1Schema.parse(read.result).policy;
    expect(managedDefaults?.groups[groupId]?.settings).toEqual({});
    expect(managedDefaults?.team.settings).toEqual({ coordinationHelperQuietReport: { afterMinutes: 9 } });
  });
});
