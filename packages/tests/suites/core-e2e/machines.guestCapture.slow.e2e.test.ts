// @happier-test-required-tools docker
import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { TELEMETRY_ACCOUNT_EXECUTION } from '../../../plugins/telemetry/src/exceptions/sourceActions';
import { PLUGIN_MANIFEST } from '../../../plugins/telemetry/src/manifest';
import { installAppPluginAccountRuntime } from '../../src/testkit/appPluginAccountRuntime';
import { enrollAtAppSignIn } from '../../src/testkit/enrollAtAppSignIn';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { createRunDirs } from '../../src/testkit/runDir';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';

it('keeps the Capture choice of a guest with an encrypted Account on a computer shared with them', async () => {
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`guest-capture-${randomUUID()}`);
  const workspace = await createTempDirHandle({ prefix: 'guest-capture-' });
  onTestFinished(() => workspace.cleanup());
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  onTestFinished(await installAppPluginAccountRuntime({ manifest: PLUGIN_MANIFEST, target: TELEMETRY_ACCOUNT_EXECUTION.account,
    projectPath: 'packages/plugins/telemetry', entryPath: 'packages/plugins/telemetry/src/exceptions/accountRuntime.ts',
    packageName: '@happier-dev/plugins-telemetry' }));
  const fixture = await startTeamSetupFFixture({ testDir, dbProvider: 'sqlite',
    observeActionRequests: true, advertiseRequestObservationEndpoint: true, captureUpgradedMessages: true });
  onTestFinished(() => fixture.stop());

  type Person = Awaited<ReturnType<typeof fixture.createAccount>>;
  const settle = async (pending: ReturnType<Person['executeAsPerson']>, label: string) => {
    const settled = await pending;
    if (!settled.ok) throw new Error(`${label} refused: ${JSON.stringify(settled)}`);
    return settled.result;
  };
  const accountIdOf = (person: Person) => {
    const accountId = readAccountIdFromToken(person.credentials.token);
    if (!accountId) throw new Error('Fixture credential omitted its Account');
    return accountId;
  };
  const owner = await fixture.createAccount('owner');
  const guest = await fixture.createAccount('guest', { encryption: 'predecessor' });
  await enrollAtAppSignIn(fixture.server.baseUrl, guest);
  await fixture.claimHomeOwner(owner);
  const team = TeamSummaryV1Schema.parse(await settle(owner.executeAsPerson('teams.create', { v: 1, name: 'Shared computer',
    initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID() }), 'Team creation'));
  await settle(owner.executeAsPerson('teams.members.add', { v: 1, teamId: team.id,
    accountId: accountIdOf(guest), role: 'member', historyAccess: 'all_existing' }), 'Team join');
  const machine = await fixture.enrollDaemon(owner, { workspaceDir: workspace.path });
  await settle(owner.executeAsPerson('machines.access.grant.set', { ...machine.target,
    principal: { kind: 'account', accountId: accountIdOf(guest) }, level: 'admin', accessClass: 'full' }), 'Full share');
  await settle(owner.executeAsPerson('machines.access.prepareKeys', machine.target), 'Machine key delivery');

  const opened = OpenProjectResultV1Schema.parse(await settle(guest.executeAsPerson('projects.open', { ...machine.target,
    source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' } }), 'Project open'));
  if (opened.kind !== 'opened' || !opened.facts?.projectKey) throw new Error(`Project open: ${opened.kind}`);
  const project = { ...machine.target, projectId: opened.facts.projectKey };

  // Every press is a newly signed-in App with the Capture page open, so each one also shows what a reopened page gets.
  const press = (localId: string, input: unknown) => guest.pressInPluginPage('insights', input,
    { action: { pluginId: PLUGIN_MANIFEST.id, localId }, machineId: machine.target.machineId });
  const status = () => press('capture/status', { source: { kind: 'worktree', ...project, workspaceId: opened.workspace.workspaceId } });

  expect(await press('capture/configure', { project, enabled: true })).toMatchObject({ ok: true, enabled: true });
  expect(await status()).toMatchObject({ enabled: true });
  // The computer kept nothing of it: after a restart of Happier there it is still the guest's own saved choice.
  await machine.restart();
  expect(await status()).toMatchObject({ enabled: true });
  expect(await press('capture/configure', { project, enabled: false })).toMatchObject({ ok: true, enabled: false });
  expect(await status()).toMatchObject({ enabled: false });

  // The guest's Account key never crossed the Home readably.
  const crossed = fixture.requestProxy!.upgradedMessages().join('\n');
  for (const secret of [guest.auth.accountSigningSeed, deriveAccountContentRootV2(guest.auth.accountSigningSeed)]) {
    for (const encoding of ['base64', 'base64url', 'hex'] as const) expect(crossed).not.toContain(Buffer.from(secret).toString(encoding));
  }
});
