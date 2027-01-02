
import { randomUUID } from 'node:crypto';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';
import { bindSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;

async function accept(person: Person, actionId: Parameters<Person['executeAsPerson']>[0], input: unknown) {
  const settled = await person.executeAsPerson(actionId, input);
  if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
  return settled.result;
}

function accountIdOf(person: Person) {
  const accountId = readAccountIdFromToken(person.credentials.token);
  if (!accountId) throw new Error('Fixture credential omitted its Account');
  return accountId;
}

it("lets a guest's Agent read the guest's other Session on somebody else's computer, and not the owner's", async () => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`guest-agent-reads-${randomUUID()}`);
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', serverEnv: {
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('owner', { encryptionMode: 'plain' });
  const guest = await fixture.createAccount('guest', { encryptionMode: 'plain' });
  await fixture.claimHomeOwner(owner);
  const team = TeamCreationResultV1Schema.parse(await accept(owner, 'teams.create', { v: 1, name: 'Shared computer',
    initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID() }));
  await accept(owner, 'teams.members.add', { v: 1, teamId: team.id, accountId: accountIdOf(guest), role: 'member', historyAccess: 'all_existing' });
  const agent = await createIsolatedFakeClaudeControlShim({ testDir, captureEnvironmentKeys: [], logFullStdin: false, scenario: 'session-mcp-tool' });
  const machine = await fixture.enrollDaemon(owner, { env: { HAPPIER_CLAUDE_PATH: agent.executablePath } });
  expect(await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full',
    principal: { kind: 'account', accountId: accountIdOf(guest) } })).toMatchObject({ kind: 'saved' });

  /** The person starts a Session on that computer and sends one message. */
  const start = (person: Person, message: string) => person.withPersonActionClient(async execute => {
    const started = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, agentTarget, permissionMode: 'read-only',
      approvalProfileId: null, connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' } }));
    const session = started.ok ? SessionSpawnNewActionResultV1Schema.parse(started.result) : undefined;
    if (session?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
    const sent = await execute('session.message.send', { sessionId: session.sessionId, message, reply: 'wait' });
    expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
    return session.sessionId;
  });
  const guestMessage = `guest-message-${randomUUID()}`;
  const ownerMessage = `owner-message-${randomUUID()}`;
  const readerId = await start(guest, 'Get ready.');
  const guestOtherId = await start(guest, guestMessage);
  const ownerId = await start(owner, ownerMessage);

  await guest.withPersonActionClient(async execute => {
    const reader = await bindSessionMcpAgent({ sessionId: readerId, executeAsPerson: execute, logPath: agent.logPath });
    for (const actionId of ['session.transcript.get', 'session.messages.recent.get'] as const) {
      const read = await reader.execute(actionId, { sessionId: guestOtherId });
      expect(read, `${actionId} ${JSON.stringify(read)}`).toMatchObject({ ok: true });
      expect(JSON.stringify(read)).toContain(guestMessage);
      const refused = await reader.execute(actionId, { sessionId: ownerId });
      expect(refused, `${actionId} ${JSON.stringify(refused)}`).toMatchObject({ ok: false, errorCode: 'session_not_found' });
      expect(JSON.stringify(refused)).not.toContain(ownerMessage);
    }
  });
}, 600_000);
