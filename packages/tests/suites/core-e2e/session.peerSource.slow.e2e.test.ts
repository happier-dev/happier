import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, it, onTestFailed, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { parseSessionAwarenessListResultV1 } from '@happier-dev/protocol/sessions/awareness/action';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { bindSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';
import { createTempDirHandle } from '../../src/testkit/fs/tempDir';
import { addFriend, fetchAccountId, setUsername } from '../../src/testkit/socialFriends';

type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
type Machine = Awaited<ReturnType<ProjectDaemonFixture['enrollDaemon']>>;

async function action(person: Person, id: Parameters<Person['executeAsPerson']>[0], input: unknown) {
  const result = await person.executeAsPerson(id, input);
  if (!result.ok) throw new Error(`${id} refused (${result.errorCode})`);
  return result.result;
}

it('finds only granted Sessions from the same shared Source across two Accounts', async () => {
  let stage = 'starting Home';
  onTestFailed(() => { console.info(`Shared Source journey stopped while ${stage}`); });
  onTestFinished(installPersonFirstUseAnswerBoundary());
  const run = await createTempDirHandle({ prefix: 'peersource-home-' });
  let home: ProjectDaemonFixture;
  try {
    home = await startProjectDaemonFixture({ testDir: run.path, dbProvider: 'sqlite', personActionSurface: 'coreAction' });
  } catch (error) {
    await run.cleanup();
    throw error;
  }
  onTestFinished(async () => {
    try { await home.stop(); } finally {
      // The daemon freezes its skill cache. Make this test’s private tree removable after shutdown.
      if (process.platform !== 'win32') execFileSync('chmod', ['-R', 'u+w', run.path]);
      await run.cleanup();
    }
  });
  const testDir = run.path;
  stage = 'opening the same Team Source independently';
  const asker = await home.createAccount('asker');
  const colleague = await home.createAccount('colleague');
  await home.claimHomeOwner(asker);
  const baseUrl = home.server.baseUrl;
  const askerId = await fetchAccountId(baseUrl, asker.auth.token);
  const colleagueId = await fetchAccountId(baseUrl, colleague.auth.token);
  await setUsername(baseUrl, asker.auth.token, 'project_peers_asker');
  await setUsername(baseUrl, colleague.auth.token, 'project_peers_colleague');
  await addFriend(baseUrl, asker.auth.token, colleagueId);
  await addFriend(baseUrl, colleague.auth.token, askerId);

  const vendor = await createIsolatedFakeClaudeControlShim({ testDir, scenario: 'echo-user-text-with-session-mcp',
    captureEnvironmentKeys: [], logFullStdin: false });
  const env = { HAPPIER_CLAUDE_PATH: vendor.executablePath };
  const askerMachine = await home.enrollDaemon(asker, { env });
  const colleagueMachine = await home.enrollDaemon(colleague, { env });
  const team = TeamCreationResultV1Schema.parse(await action(asker, 'teams.create', {
    v: 1, initialOwnerAccountId: askerId, name: 'Checkout Team', requestKey: randomUUID(),
  }));
  await action(asker, 'teams.members.add', {
    v: 1, teamId: team.id, accountId: colleagueId, role: 'member', historyAccess: 'all_existing',
  });
  const repository = {
    provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'happier-e2e-fixtures/project-peers', cloneUrl: 'https://github.com/happier-e2e-fixtures/project-peers.git' },
    protocol: 'https',
  } as const;
  const created = ProjectSourcesReadOutputV1Schema.parse(await action(asker, 'projects.sources.create', {
    serverId: home.serverId, requestKey: randomUUID(), name: 'Shared checkout', repository,
    owner: { kind: 'team', teamId: team.id },
  }));
  if (!created.ok) throw new Error(`Team Source creation refused (${created.error})`);
  const sourceId = created.source.id;

  const enter = async (person: Person, machine: Machine) => {
    const read = ProjectSourcesReadOutputV1Schema.parse(await action(person, 'projects.sources.read', { serverId: home.serverId, sourceId }));
    if (!read.ok) throw new Error(`Team Source read refused (${read.error})`);
    expect(read.source).toMatchObject({ id: sourceId, repository });
    execFileSync('git', ['init', '--quiet', machine.workspaceDir]);
    execFileSync('git', ['-C', machine.workspaceDir, 'remote', 'add', 'origin', repository.repository.cloneUrl]);
    const opened = OpenProjectResultV1Schema.parse(await action(person, 'projects.open', {
      ...machine.target, source: { kind: 'source', id: sourceId, revision: read.source.revision, selector: repository, checkoutPath: machine.workspaceDir },
      materialization: { kind: 'attach' },
    }));
    expect(opened).toMatchObject({ kind: 'opened', directory: machine.workspaceDir, facts: { source: { sourceId } } });
    if (opened.kind !== 'opened' || !opened.facts?.projectKey) throw new Error(`Project attach failed (${opened.kind})`);
    return { workspaceId: opened.workspace.workspaceId, projectKey: opened.facts.projectKey };
  };
  const askerProject = await enter(asker, askerMachine);
  const colleagueProject = await enter(colleague, colleagueMachine);
  const start = async (person: Person, machine: Machine, project: Awaited<ReturnType<typeof enter>>) => {
    const session = await home.assertKnownGoodSessionControl(person, machine, { surface: 'person', permissionMode: 'default' });
    expect(session.metadata).toMatchObject({ machineId: machine.target.machineId, workspaceId: project.workspaceId,
      projectId: project.projectKey, projectSourceId: sourceId });
    return session.sessionId;
  };
  expect(askerProject.projectKey).not.toBe(colleagueProject.projectKey);
  stage = 'starting both Sessions and granting access';
  const source = await start(asker, askerMachine, askerProject);
  const peer = await start(colleague, colleagueMachine, colleagueProject);
  await action(colleague, 'session.access.grant.set', {
    sessionId: peer, subject: { kind: 'account', accountId: askerId }, accessLevel: 'edit', canApprovePermissions: false,
  });
  const agent = await bindSessionMcpAgent({ sessionId: source, executeAsPerson: asker.executeAsPerson, logPath: vendor.logPath });
  const unfiltered = await agent.execute('session.list', { view: 'awareness' });
  expect(unfiltered).toMatchObject({ ok: true, result: { sessions: expect.arrayContaining([expect.objectContaining({
    sessionId: peer, encryption: 'ready',
  })]) } });
  const qualified = { serverId: home.serverId, projectKey: askerProject.projectKey };
  const peerList = async (project: typeof qualified | 'current') => {
    const read = await agent.execute('session.list', { project, view: 'awareness' });
    if (!read.ok) throw new Error(`Project peer list refused (${read.errorCode})`);
    const page = parseSessionAwarenessListResultV1(read.result);
    if (!page) throw new Error('Project peer list returned an invalid response');
    expect(page).toMatchObject({ project: qualified, nextCursor: null, hasNext: false });
    return page;
  };

  stage = 'listing the granted peer by shared Source';
  const before = await peerList('current');
  expect.soft(before.sessions.map(row => row.sessionId)).toEqual([peer]);
  expect.soft((await peerList(qualified)).sessions.map(row => row.sessionId).sort()).toEqual([source, peer].sort());

  stage = 'listing again with an ungranted colleague Session';
  const hidden = await start(colleague, colleagueMachine, colleagueProject);
  const after = await peerList('current');
  expect(after.sessions.map(row => row.sessionId)).toEqual(before.sessions.map(row => row.sessionId));
  expect(after.sessions.map(row => row.sessionId)).not.toContain(hidden);
  expect(after.projectFilterUnavailableCount).toBe(before.projectFilterUnavailableCount);
  expect(after.metadataUpgradeRequiredCount).toBe(before.metadataUpgradeRequiredCount);
  expect(after.attentionHasNext).toBe(before.attentionHasNext);

  const cli = await asker.actionsFromEnrolledCli(askerMachine);
  const readFromCli = async (project: typeof qualified) => {
    const read = await cli.execute('session.list', { project, view: 'awareness' });
    if (!read.ok) throw new Error(`CLI Project peer list refused (${read.errorCode})`);
    const page = parseSessionAwarenessListResultV1(read.result);
    if (!page) throw new Error('CLI Project peer list returned an invalid response');
    return page.sessions.map(row => row.sessionId);
  };
  expect.soft((await readFromCli(qualified)).sort()).toEqual([source, peer].sort());
}, 600_000);
