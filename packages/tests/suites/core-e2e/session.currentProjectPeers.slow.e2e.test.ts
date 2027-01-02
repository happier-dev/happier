import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, it, onTestFailed, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { createRunDirs } from '../../src/testkit/runDir';
import { bindSessionMcpAgent, settleReviewedSessionMcpAction } from '../../src/testkit/sessionMcpAgent';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

type FixtureAccount = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
type FixtureMachine = Awaited<ReturnType<ProjectDaemonFixture['enrollDaemon']>>;

function accountId(account: FixtureAccount): string {
  const id = readAccountIdFromToken(account.credentials.token);
  if (!id) throw new Error('Fixture sign-in omitted the Account');
  return id;
}

it('finds Project peers as a guest, asks one, and lists the same peers after reopening', async () => {
  let stage = 'starting Home and Machines';
  onTestFailed(() => { console.info(`Project peer journey stopped while ${stage}`); });
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const testDir = createRunDirs({ runLabel: 'current-project-peers' }).testDir('home');
  const checkoutRoot = await createTempDirHandle({ prefix: 'current-project-peers-' });
  onTestFinished(() => checkoutRoot.cleanup());
  const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction', serverEnv: {
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
  } });
  onTestFinished(() => home.stop());
  const installed = await home.createAccount('installed', { encryptionMode: 'plain' });
  const requester = await home.createAccount('requester', { encryptionMode: 'plain' });
  await home.claimHomeOwner(installed);

  const team = TeamCreationResultV1Schema.parse(await accept(installed.executeAsPerson, 'teams.create', {
    v: 1, name: 'Shared computer', initialOwnerAccountId: accountId(installed), requestKey: randomUUID(),
  }));
  await accept(installed.executeAsPerson, 'teams.members.add', {
    v: 1, teamId: team.id, accountId: accountId(requester), role: 'member', historyAccess: 'all_existing',
  });

  const vendor = await createIsolatedFakeClaudeControlShim({ testDir, scenario: 'session-mcp-tool',
    captureEnvironmentKeys: [], logFullStdin: false });
  const env = { HAPPIER_CLAUDE_PATH: vendor.executablePath };
  const first = await home.enrollDaemon(installed, { env });
  const second = await home.enrollDaemon(requester, { env });
  expect(await accept(installed.executeAsPerson, 'machines.access.grant.set', {
    ...first.target, level: 'view', accessClass: 'full', principal: { kind: 'account', accountId: accountId(requester) },
  })).toMatchObject({ kind: 'saved' });

  const linked = join(checkoutRoot.path, 'linked');
  const clone = join(checkoutRoot.path, 'clone');
  const unrelated = join(checkoutRoot.path, 'unrelated');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', [
    '-c', 'user.name=Project Fixture', '-c', 'user.email=fixture@example.invalid', '-C', cwd, ...args,
  ], { stdio: 'pipe' });
  git(first.workspaceDir, 'init', '-q');
  git(first.workspaceDir, 'commit', '-qm', 'Project', '--allow-empty');
  const projectRemote = 'https://github.com/happier-e2e-fixtures/project-peers.git';
  git(first.workspaceDir, 'remote', 'add', 'origin', projectRemote);
  git(first.workspaceDir, 'worktree', 'add', '-q', '--detach', linked);
  git(second.workspaceDir, 'clone', '-q', '--local', first.workspaceDir, clone);
  git(clone, 'remote', 'set-url', 'origin', projectRemote);
  git(second.workspaceDir, 'init', '-q', unrelated);

  async function accept(execute: FixtureAccount['executeAsPerson'], actionId: Parameters<FixtureAccount['executeAsPerson']>[0], input: unknown) {
    const result = await execute(actionId, input);
    if (!result.ok) throw new Error(`${actionId} refused (${result.errorCode})`);
    return result.result;
  }

  async function open(execute: FixtureAccount['executeAsPerson'], machine: FixtureMachine, path: string) {
    const project = OpenProjectResultV1Schema.parse(await accept(execute, 'projects.open', { ...machine.target,
      source: { kind: 'folder', path }, materialization: { kind: 'attach' } }));
    if (project.kind !== 'opened' || !project.facts?.projectKey) throw new Error(`Project did not open (${project.kind})`);
    return project.facts.projectKey;
  }

  async function start(execute: FixtureAccount['executeAsPerson'], machine: FixtureMachine, path: string, permissionMode = 'read-only') {
    const result = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, await execute('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } }, permissionMode,
      approvalProfileId: null, connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
    }));
    const session = result.ok ? SessionSpawnNewActionResultV1Schema.parse(result.result) : undefined;
    if (session?.type !== 'success') throw new Error(`Session start did not settle (${result.ok ? session?.type : result.errorCode})`);
    return session.sessionId;
  }

  stage = 'opening Projects and starting Sessions';
  await open(installed.executeAsPerson, first, first.workspaceDir);
  const privatePeer = await start(installed.executeAsPerson, first, first.workspaceDir);
  await requester.withPersonActionClient(async execute => {
    const projectKey = await open(execute, first, first.workspaceDir);
    expect(await open(execute, first, linked)).toBe(projectKey);
    expect(await open(execute, second, clone)).toBe(projectKey);
    expect(await open(execute, second, unrelated)).not.toBe(projectKey);
    const caller = await start(execute, first, first.workspaceDir, 'default');
    const linkedPeer = await start(execute, first, linked);
    const clonedPeer = await start(execute, second, clone);
    await start(execute, second, unrelated);
    stage = 'warming the calling Session';
    const agent = await bindSessionMcpAgent({ sessionId: caller, executeAsPerson: execute, logPath: vendor.logPath });
    const list = async (cursor?: string) => {
      const result = await agent.execute('session.list', { project: 'current', limit: 1, ...(cursor ? { cursor } : {}) });
      expect(result).toMatchObject({ ok: true, result: { project: { serverId: home.serverId, projectKey } } });
      if (!result.ok) throw new Error(`Project peer list refused (${result.errorCode})`);
      return result.result as { sessions: { id: string }[]; nextCursor: string | null };
    };
    const walk = async () => {
      const page = await list();
      expect(page.sessions).toHaveLength(1);
      expect(page.nextCursor).toEqual(expect.any(String));
      const next = await list(page.nextCursor ?? undefined);
      expect([...page.sessions, ...next.sessions].map(row => row.id).sort()).toEqual([linkedPeer, clonedPeer].sort());
    };
    stage = 'listing the guest’s two pages';
    await walk();
    stage = 'reading peer recaps';
    expect(await agent.execute('session.activity.get', { sessionId: privatePeer, view: 'recap' }))
      .toMatchObject({ ok: false, errorCode: 'session_not_found' });
    expect(await agent.execute('session.activity.get', { sessionId: linkedPeer, view: 'recap' }))
      .toMatchObject({ ok: true, result: { sessionId: linkedPeer, view: 'recap' } });
    stage = 'asking the linked peer';
    const question = { sessionId: linkedPeer, message: 'What are you working on?', reply: 'wait' };
    const requested = await agent.execute('session.message.send', question);
    if (!requested.ok) throw new Error(`The Session could not ask its peer (${requested.errorCode})`);
    stage = 'waiting for the linked peer’s reply';
    const delivered = await settleReviewedSessionMcpAction(requested, { serverId: home.serverId,
      serverHttpBaseUrl: home.actionServerApiUrl, token: requester.credentials.token, execute: requester.execute,
      decide: artifactId => execute('approval.request.decide', { artifactId, decision: 'approve' }),
    });
    if (!delivered.ok) throw new Error(`The peer message could not settle (${delivered.errorCode})`);
    expect(SessionMessageSendResultV1Schema.parse(delivered.result))
      .toMatchObject({ status: 'replied', outcome: { kind: 'answer' } });
    stage = 'stopping the calling Session';
    await accept(execute, 'session.stop', { sessionId: caller });
    await waitFor(async () => !(await fetchSessionV2(home.actionServerApiUrl, requester.credentials.token, caller)).active,
      { timeoutMs: 90_000, context: 'the Home observes the calling Session stop' });
    stage = 'resuming the calling Session';
    await accept(execute, 'session.open', { sessionId: caller, intent: 'resume' });
    stage = 'listing the guest’s two pages after reopening';
    await walk();
  });
}, 900_000);
