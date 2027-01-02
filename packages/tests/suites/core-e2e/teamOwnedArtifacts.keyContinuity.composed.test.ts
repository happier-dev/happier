import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamMemberAddResultV1Schema } from '@happier-dev/protocol/teams/membership';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';

type Account = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
const run = createRunDirs({ runLabel: 'team-owned-artifacts-key-continuity' });
const header = { v: 1, kind: 'prompt_doc.v2', title: 'Release checklist' };
const body = (markdown: string) => JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 2 });

function accountId(account: Account): string {
  const id = readAccountIdFromToken(account.credentials.token);
  if (!id) throw new Error('Signed fixture Account has no identity');
  return id;
}

async function invoke(account: Account, actionId: ActionId, input: unknown) {
  const response = await account.executeReviewed(actionId, input);
  if (!response.ok) throw new Error(`${actionId} refused: ${response.errorCode}`);
  return response.result;
}

describe('Team Artifact key custody through Team membership and Account erasure', () => {
  let fixture: TeamSetupFFixture;
  let homeAdmin: Account;
  const testDir = run.testDir('team-key-continuity');

  beforeAll(async () => {
    fixture = await startTeamSetupFFixture({
      testDir,
      dbProvider: 'sqlite',
      personActionSurface: 'coreAction',
      observeActionRequests: true,
    });
    homeAdmin = await fixture.createAccount('erasure-administrator');
    expect((await fixture.claimHomeOwner(homeAdmin)).result.status).toBe('claimed');
  });

  afterAll(async () => fixture?.stop());

  function erase(account: Account) {
    return homeAdmin.execute('home.accounts.delete', { accountId: accountId(account) }, {
      presentUserConfirmation: { actionId: 'home.accounts.delete' },
    });
  }

  async function createTeam(name: string) {
    return TeamCreationResultV1Schema.parse(await invoke(homeAdmin, 'teams.create', {
      v: 1, name, requestKey: randomUUID(), initialOwnerAccountId: accountId(homeAdmin),
    })).id;
  }

  async function add(teamId: string, account: Account, role: 'admin' | 'member') {
    const membership = TeamMemberAddResultV1Schema.parse(await invoke(homeAdmin, 'teams.members.add', {
      v: 1, teamId, role, accountId: accountId(account), historyAccess: 'all_existing',
    }));
    if (!('id' in membership)) throw new Error('The fixture requires an active Team membership');
    return membership.id;
  }

  async function create(creator: Account, teamId?: string) {
    const result = await invoke(creator, 'artifact.create', {
      header, body: body('Original checklist'), ...(teamId ? { owner: { kind: 'team', teamId } } : {}),
    });
    return ArtifactActionOutputSchemasV1['artifact.create'].parse(result).artifactId;
  }

  async function open(account: Account, artifactId: string) {
    const { artifact } = ArtifactActionOutputSchemasV1['artifact.get'].parse(await invoke(account, 'artifact.get', { artifactId }));
    if (!artifact) throw new Error('Expected the signed recipient to open the Artifact');
    return artifact;
  }

  function keyCommits() {
    return fixture.takeRequestObservations().filter(({ method, path }) =>
      method === 'POST' && path.endsWith('/access/key-envelopes'));
  }

  it('creates and decrypts personal content with the signed Account, then erases its creator', async () => {
    const creator = await fixture.createAccount('personal-erasure-control');
    const artifactId = await create(creator);
    expect((await open(creator, artifactId)).body).toBe(body('Original checklist'));
    expect(await erase(creator)).toMatchObject({ ok: true, result: { status: 'deleted' } });
  });

  it.fails('retains content after the creator leaves and erases, and repairs a later member once (Team U1/U2)', async () => {
    const teamId = await createTeam('Independent keyholders');
    const [creator, survivor, laterMember, outsider] = await Promise.all([
      fixture.createAccount('sealed-artifact-creator'),
      fixture.createAccount('surviving-keyholder'),
      fixture.createAccount('later-team-member'),
      fixture.createAccount('unrelated-account'),
    ]);
    const creatorMembership = await add(teamId, creator, 'admin');
    await add(teamId, survivor, 'admin');
    const artifactId = await create(creator, teamId);
    expect((await open(survivor, artifactId)).body).toBe(body('Original checklist'));
    expect(await invoke(outsider, 'artifact.get', { artifactId })).toEqual({ artifact: null });
    expect(await invoke(homeAdmin, 'teams.members.remove', { v: 1, teamId, membershipId: creatorMembership }))
      .toMatchObject({ status: 'removed' });
    expect(await invoke(creator, 'artifact.get', { artifactId })).toEqual({ artifact: null });
    expect(await erase(creator)).toMatchObject({ ok: true, result: { status: 'deleted' } });
    const before = await open(survivor, artifactId);
    expect(before.body).toBe(body('Original checklist'));
    await invoke(survivor, 'artifact.update', {
      artifactId, expectedRevision: before.revision, header: before.header, body: body('Surviving admin edit'),
    });
    await add(teamId, laterMember, 'member');
    expect(await laterMember.executeReviewed('artifact.get', { artifactId })).toMatchObject({
      ok: false, errorCode: 'artifact_encryption_material_unavailable',
    });
    keyCommits();
    expect((await open(survivor, artifactId)).body).toBe(body('Surviving admin edit'));
    expect(keyCommits()).toHaveLength(1);
    expect((await open(laterMember, artifactId)).body).toBe(body('Surviving admin edit'));
    expect((await open(survivor, artifactId)).body).toBe(body('Surviving admin edit'));
    expect(keyCommits()).toEqual([]);

    const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'separate-machine-custody'),
      captureEnvironmentKeys: [], logFullStdin: false });
    const machine = await fixture.enrollDaemon(outsider, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    expect(await outsider.executeAsPerson('machines.access.grant.set', {
      ...machine.target, principal: { kind: 'account', accountId: accountId(laterMember) }, level: 'view',
    })).toMatchObject({ ok: true, result: { kind: 'saved' } });
    const readGrant = () => laterMember.execute('machines.access.grants.list', machine.target);
    const access = await readGrant();
    if (access.ok && MachineAccessGrantsListResponseV1Schema.parse(access.result).access?.accessState === 'key_pending') {
      await outsider.executeAsPerson('machines.access.prepareKeys', machine.target);
    }
    expect(await readGrant()).toMatchObject({ ok: true, result: { access: { accessState: 'ready' } } });
    const opened = await laterMember.executeAsPerson('session.spawn_new', { executionTarget: machine.target,
      directory: { kind: 'path', path: machine.workspaceDir }, terminal: { mode: 'plain' } });
    if (!opened.ok) throw new Error(`The later member's Session refused: ${opened.errorCode}`);
    const session = SessionSpawnNewActionResultV1Schema.parse(opened.result);
    if (session.type !== 'success') throw new Error(`The later member's Session settled ${session.type}`);
    const result = await fixture.executeSessionMcpAction(laterMember, { sessionId: session.sessionId, logPath: native.logPath },
      'artifact.get', { artifactId }, { sendPrompt: laterMember.executeAsPerson });
    expect(result).toMatchObject({ ok: true, result: { artifact: { body: body('Surviving admin edit') } } });
    expect(await invoke(outsider, 'artifact.get', { artifactId })).toEqual({ artifact: null });
  });

  it.fails('refuses the last usable keyholder’s removal until a qualified successor can independently open (Team U2)', async () => {
    const [creator, successor] = await Promise.all([
      fixture.createAccount('sole-initial-keyholder'),
      fixture.createAccount('qualified-successor'),
    ]);
    const teamId = TeamCreationResultV1Schema.parse(await invoke(homeAdmin, 'teams.create', {
      v: 1, name: 'Key handoff', requestKey: randomUUID(), initialOwnerAccountId: accountId(creator),
    })).id;
    const artifactId = await create(creator, teamId);
    expect((await open(creator, artifactId)).body).toBe(body('Original checklist'));
    const successorMembership = TeamMemberAddResultV1Schema.parse(await invoke(creator, 'teams.members.add', {
      v: 1, teamId, role: 'admin', accountId: accountId(successor), historyAccess: 'all_existing',
    }));
    if (!('id' in successorMembership)) throw new Error('The successor requires an active Team membership');
    await invoke(creator, 'teams.members.role.set', { v: 1, teamId, membershipId: successorMembership.id, role: 'owner' });
    expect(await creator.executeReviewed('teams.members.leave', { v: 1, teamId })).toMatchObject({
      ok: false, errorCode: 'artifact_key_handoff_required',
    });
    expect((await open(creator, artifactId)).body).toBe(body('Original checklist'));
    expect((await open(successor, artifactId)).body).toBe(body('Original checklist'));
    expect(await invoke(creator, 'teams.members.leave', { v: 1, teamId })).toMatchObject({ status: 'removed' });
  });
});
