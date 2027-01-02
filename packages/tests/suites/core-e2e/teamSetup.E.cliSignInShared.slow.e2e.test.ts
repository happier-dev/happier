import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import {
  CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED,
  CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE,
} from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { afterAll, expect, it } from 'vitest';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createRunDirs } from '../../src/testkit/runDir';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';

let fixture: TeamSetupFFixture | undefined;

afterAll(async () => { await fixture?.stop(); });

it('TS.E.S4 reads shared Agent status with Use and starts native sign-in only with Manage', async () => {
  const testDir = createRunDirs({ runLabel: 'core' }).testDir('team-setup-e-cli-shared');
  const nativeConfig = join(testDir, 'gh-config');
  const nativeHome = join(testDir, 'native-home');
  const nativeGitGlobal = join(testDir, 'git-global');
  const nativeGitSystem = join(testDir, 'git-system');
  await Promise.all([mkdir(nativeConfig, { recursive: true }), mkdir(nativeHome, { recursive: true }),
    writeFile(nativeGitGlobal, ''), writeFile(nativeGitSystem, '')]);
  fixture = await startTeamSetupFFixture({ testDir });
  const owner = await fixture.createAccount('native-owner');
  const member = await fixture.createAccount('native-member');
  const outsider = await fixture.createAccount('native-outsider');
  const machine = await fixture.enrollDaemon(owner, { env: {
    GH_CONFIG_DIR: nativeConfig, HOME: nativeHome, USERPROFILE: nativeHome,
    GIT_CONFIG_GLOBAL: nativeGitGlobal, GIT_CONFIG_SYSTEM: nativeGitSystem,
    GH_TOKEN: undefined, GITHUB_TOKEN: undefined, GH_ENTERPRISE_TOKEN: undefined, GITHUB_ENTERPRISE_TOKEN: undefined,
  } });
  await fixture.assertKnownGoodSessionControl(owner, machine);
  const machineId = machine.target.machineId;
  const statusRequest = { machineId, agentId: 'claude' };
  const readStatus = (person: typeof owner) => person.withPersonActionClient(
    execute => execute('machines.agents.signIn.status', statusRequest), { confirmation: 'direct' },
  );

  expect(await readStatus(owner)).toMatchObject({ ok: true, result: { nativeLogin: 'login_terminal' } });
  expect((await fixture.claimHomeOwner(owner)).result.status).toBe('claimed');
  const ownerId = readAccountIdFromToken(owner.credentials.token);
  const memberId = readAccountIdFromToken(member.credentials.token);
  if (!ownerId || !memberId) throw new Error('Requester account identity unavailable');
  const created = await owner.executeAsPerson('teams.create', {
    v: 1, name: 'Sign-in status sharing', initialOwnerAccountId: ownerId, requestKey: randomUUID(),
  });
  if (!created.ok) throw new Error(`Team create: ${created.errorCode}`);
  const team = TeamCreationResultV1Schema.parse(created.result);
  expect(await owner.executeAsPerson('teams.members.add', {
    v: 1, teamId: team.id, accountId: memberId, role: 'member', historyAccess: 'all_existing',
  })).toMatchObject({ ok: true, result: { teamId: team.id, accountId: memberId, role: 'member', status: 'active' } });

  const principal = { kind: 'account' as const, accountId: memberId };
  expect(await owner.executeAsPerson('machines.access.grant.set', {
    ...machine.target, principal, level: 'view',
  })).toMatchObject({ ok: true, result: { kind: 'saved', grant: { machineId, principal, level: 'view' } } });
  expect(await member.execute('machines.access.grants.list', machine.target))
    .toMatchObject({ ok: true, result: { access: { role: 'use', accessState: 'ready' } } });

  const shared = await readStatus(member);
  expect(shared).toMatchObject({ ok: true, result: { nativeLogin: 'login_terminal' } });
  if (shared.ok) expect(shared.result).not.toHaveProperty('accountLabel');
  expect(await readStatus(outsider)).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });

  // Direct native login on the shared OS uses the Machine's terminal admission.
  const request = { machineId, agentId: 'happier.scm.forge.github/gh', method: 'native' };
  const confirmation = { presentUserConfirmation: { actionId: 'machines.agents.signIn.start' as const } };
  expect(await member.execute('machines.agents.signIn.start', request, confirmation))
    .toMatchObject({ ok: false, errorCode: 'machine_manage_required' });

  expect(await owner.executeAsPerson('machines.access.grant.set', {
    ...machine.target, principal, level: 'admin',
  })).toMatchObject({ ok: true, result: { kind: 'saved', grant: { machineId, principal, level: 'admin' } } });
  expect(await member.execute('machines.access.grants.list', machine.target))
    .toMatchObject({ ok: true, result: { access: { role: 'manage', accessState: 'ready' } } });

  const claude = { ...statusRequest, method: 'native' };
  const expectedRefusal = { ok: false, errorCode: CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED,
    error: CONNECTED_ACCOUNT_OWN_MACHINE_REQUIRED_MESSAGE };
  expect(await member.execute('machines.agents.signIn.start', claude, confirmation)).toMatchObject(expectedRefusal);
  expect(await member.withPersonActionClient(
    execute => execute('machines.agents.signIn.start', claude, { reviewNativeSignInLaunch: async () => true }),
    { confirmation: 'direct' },
  )).toMatchObject(expectedRefusal);

  const opened = await member.execute('machines.agents.signIn.start', request, confirmation);
  expect(opened).toMatchObject({ ok: true, result: { terminalId: expect.any(String) } });
  if (!opened.ok || !opened.result || typeof opened.result !== 'object'
    || !('terminalId' in opened.result) || typeof opened.result.terminalId !== 'string')
    throw new Error('Manage native sign-in refused');
  const restarted = await member.execute('machines.agents.signIn.restart', {
    machineId, agentId: request.agentId, terminalId: opened.result.terminalId,
  }, { presentUserConfirmation: { actionId: 'machines.agents.signIn.restart' } });
  expect(restarted).toMatchObject({ ok: true, result: { terminalId: expect.any(String) } });
  if (!restarted.ok || !restarted.result || typeof restarted.result !== 'object'
    || !('terminalId' in restarted.result) || typeof restarted.result.terminalId !== 'string')
    throw new Error('Manage native sign-in restart refused');
  expect(restarted.result.terminalId).not.toBe(opened.result.terminalId);
  expect(await member.execute('machines.agents.signIn.cancel', {
    machineId, agentId: request.agentId, terminalId: restarted.result.terminalId,
  }, { presentUserConfirmation: { actionId: 'machines.agents.signIn.cancel' } }))
    .toMatchObject({ ok: true, result: { ok: true } });
});
