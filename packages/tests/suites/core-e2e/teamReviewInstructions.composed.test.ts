// @happier-test-preparation host-native
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, onTestFailed, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { REVIEW_INSTRUCTIONS_PROJECT_CONTEXT_ENTRY_ID_V1 } from '@happier-dev/protocol/projects/projectContextV1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { GITHUB_SCM_HOSTING_PROVIDER_ID } from '../../../plugins/scm-github/src/adapter';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';

type Account = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
const testDir = createRunDirs({ runLabel: 'team-review-instructions' }).testDir('team-review-instructions');
let fixture: ProjectDaemonFixture;

beforeAll(async () => {
  fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    daemonAuthentication: 'existing-terminal', serverEnv: { HAPPIER_API_RATE_LIMITS_ENABLED: '0' } });
});

afterAll(async () => fixture?.stop());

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

it('starts a Session with Review instructions saved by another Team member', async () => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFailed(() => { console.info(`Team Review instructions journey stopped while ${stage}`); });
  let stage = 'creating the team and its reader';
  const manager = await fixture.createAccount('review-instructions-author');
  const member = await fixture.createAccount('review-instructions-reader');
  await fixture.claimHomeOwner(manager);
  const teamId = TeamCreationResultV1Schema.parse(await invoke(manager, 'teams.create', {
    v: 1, name: 'Team Review instructions', requestKey: randomUUID(), initialOwnerAccountId: accountId(manager),
  })).id;
  await invoke(manager, 'teams.members.add', { v: 1, teamId, role: 'member', accountId: accountId(member), historyAccess: 'all_existing' });
  stage = 'saving and opening the Team document';
  const owner = { kind: 'team', teamId } as const;
  const cloneUrl = 'https://github.com/happier-e2e-fixtures/team-review-instructions.git';
  const repository = {
    provider: { id: GITHUB_SCM_HOSTING_PROVIDER_ID, kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'happier-e2e-fixtures/team-review-instructions', cloneUrl }, protocol: 'https',
  } as const;
  const created = ProjectSourcesReadOutputV1Schema.parse(await invoke(manager, 'projects.sources.create', {
    serverId: fixture.serverId, requestKey: randomUUID(), name: 'Team review project', owner, repository,
  }));
  if (!created.ok) throw new Error(`Team Source create refused: ${created.error}`);
  const { source } = created;
  const markdown = 'Leave findings like “Mixed spelling in internal notes”.';
  const document = await invoke(manager, 'prompt_doc.create', { title: 'Review instructions', markdown, owner });
  if (!isRecord(document) || typeof document.artifactId !== 'string') throw new Error('Instructions creation omitted the document');
  const { artifactId } = document;
  const attachment = { purpose: 'context', entry: {
    id: REVIEW_INSTRUCTIONS_PROJECT_CONTEXT_ENTRY_ID_V1, ref: { kind: 'doc', artifactId }, enabled: true, placement: 'system_append',
  } };
  const sourceRef = { serverId: fixture.serverId, sourceId: source.id };
  expect(await invoke(manager, 'projects.sources.update', {
    ...sourceRef, expectedRevision: source.revision, patch: { attachment: { kind: 'attach', attachment } },
  })).toMatchObject({ ok: true, source: { attachments: [attachment] } });
  const openedSource = ProjectSourcesReadOutputV1Schema.parse(await invoke(member, 'projects.sources.read', sourceRef));
  if (!openedSource.ok) throw new Error(`Member Source read refused: ${openedSource.error}`);
  expect(openedSource).toMatchObject({ canManage: false, source: { owner, attachments: [attachment] } });
  expect(ArtifactActionOutputSchemasV1['artifact.get'].parse(await invoke(member, 'artifact.get', { artifactId })))
    .toMatchObject({ artifact: { owner, body: expect.stringContaining(markdown) } });

  stage = 'opening the member’s Team checkout';
  const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'team-review-instructions-native'),
    captureEnvironmentKeys: [], captureStartupInstructions: true, logFullStdin: true });
  const machine = await fixture.enrollDaemon(member, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
  execFileSync('git', ['init', '--quiet'], { cwd: machine.workspaceDir });
  execFileSync('git', ['remote', 'add', 'origin', cloneUrl], { cwd: machine.workspaceDir });
  const opened = OpenProjectResultV1Schema.parse(await invoke(member, 'projects.open', {
    ...machine.target, source: { kind: 'source', id: source.id, revision: openedSource.source.revision,
      selector: repository, checkoutPath: machine.workspaceDir }, materialization: { kind: 'attach' },
  }));
  if (opened.kind !== 'opened' || !opened.facts?.projectKey) throw new Error(`Team Source checkout settled ${opened.kind}`);
  expect(opened.facts.source).toMatchObject({ sourceId: source.id });
  const projectRef = { serverId: opened.workspace.serverId, projectKey: opened.facts.projectKey };
  stage = 'starting the native Review session';
  const started = await member.executeAsPerson('session.spawn_new', { executionTarget: machine.target,
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    directory: { kind: 'path', path: opened.directory }, terminal: { mode: 'plain' }, projectContext: { sourceRef, projectRef },
  });
  if (!started.ok) throw new Error(`Team Source start refused: ${started.errorCode}`);
  const session = SessionSpawnNewActionResultV1Schema.parse(started.result);
  if (session.type !== 'success') throw new Error(`Team Source start settled ${session.type}`);
  expect(await member.readSessionMetadata(session.sessionId)).toMatchObject({
    projectId: projectRef.projectKey, workspaceId: opened.workspace.workspaceId, projectSourceId: source.id,
  });
  const execute = await fixture.resolveSessionControlExecute(member, machine);
  const message = 'Review the Team checkout.';
  expect(await execute('session.message.send', { sessionId: session.sessionId, message, reply: 'none' }))
    .toMatchObject({ ok: true, result: { status: 'accepted' } });
  await waitForFakeClaudeUserText(native.logPath, text => text.includes(message));
  expect(await readFakeClaudeLogEvents(native.logPath)).toContainEqual(
    expect.objectContaining({ type: 'startup_instructions', text: expect.stringContaining(markdown) }),
  );
});
