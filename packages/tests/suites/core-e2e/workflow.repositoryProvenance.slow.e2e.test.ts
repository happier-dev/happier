import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';

import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { readReviewedWorkflowFilesV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { WorkflowRepositoryDefinitionUpdateResultV1Schema, WorkflowRunListResultV1Schema, WorkflowRunStartResultV1Schema, WorkflowRunSummariesResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { prepareRepositoryWorkflowRunSummariesV1, type RepositoryWorkflowLookupSourceV1 } from '@happier-dev/protocol/workflows/repositoryWorkflowLookupV1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { serializeWorkflowDocumentYamlV1 } from '@happier-dev/protocol/workflows/workflowDocumentV1';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

const dirs = createRunDirs({ runLabel: 'repository-run-provenance' });
const features = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };
const path = '.happier/workflows/check.yaml';
const workflow = `repo:${path}`;

function result(outcome: ActionExecuteResult) {
  if (!outcome.ok) throw new Error(JSON.stringify(outcome));
  return outcome.result;
}

it.each(['plain', 'e2ee'] as const)('retains the repository file, branch and checkout and selects the newest settled Run per repository file for a %s Account', async mode => {
  const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  onTestFinished(postgres.stop);
  const home = await startProjectDaemonFixture({
    testDir: dirs.testDir(mode), dbProvider: 'postgres', personActionSurface: 'coreAction',
    ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}),
    serverEnv: { ...features, DATABASE_URL: postgres.homeDatabaseUrl, HAPPIER_API_RATE_LIMITS_ENABLED: '0',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: mode === 'plain' ? 'plaintext_only' : 'required_e2ee' },
  });
  onTestFinished(home.stop);
  const owner = await home.createAccount('Workflow author', mode === 'plain' ? { encryptionMode: 'plain' } : {});
  await home.claimHomeOwner(owner);
  const computer = await home.enrollDaemon(owner, { env: features });
  const machineId = computer.target.machineId;
  const target = { kind: 'machine', machineId } as const;
  const expected = new Map<string, unknown>();
  const sources: RepositoryWorkflowLookupSourceV1[] = [];
  const settledIds: string[] = [];
  const detachedIds: string[] = [];
  const scheduledIds: string[] = [];
  const accountId = readAccountIdFromToken(owner.credentials.token);
  if (!accountId) throw new Error('Missing author Account identity');
  const contentRoot = mode === 'e2ee' ? resolveCliAccountScopedCryptoMaterial(owner.credentials, 'exclude')?.contentRoot : undefined;
  if (mode === 'e2ee' && !contentRoot) throw new Error('Missing author content root');
  const readSummaries = (input: unknown) => {
    const parsed = WorkflowRunSummariesResultV1Schema.parse(input);
    if (!('repositorySummaries' in parsed)) throw new Error('Expected repository Workflow summaries');
    return parsed.repositorySummaries;
  };

  await owner.withPersonActionClient(async act => {
    for (const project of ['first', 'second']) {
      const directory = join(computer.workspaceDir, project);
      await initGitRepo({ repoDir: directory });
      await mkdir(join(directory, '.happier/workflows'), { recursive: true });
      const opened = OpenProjectResultV1Schema.parse(result(await act('projects.open', { ...computer.target,
        source: { kind: 'folder', path: directory }, materialization: { kind: 'attach' } },
      { externalActionTarget: target })));
      if (opened.kind !== 'opened') throw new Error(`Project did not open: ${opened.kind}`);
      const { workspaceId: workspaceRefId } = opened.workspace;
      const checkout = { workspace: opened.workspace, projectKey: opened.facts?.projectKey ?? workspaceRefId };
      const context = { externalActionTarget: { ...target, project: { machineId, directory, workspaceRefId } } };
      for (const branch of ['qa-source-first', 'qa-source-second', null]) {
        if (branch) execGit(directory, ['switch', '-c', branch]);
        else execGit(directory, ['switch', '--detach', 'HEAD']);
        const yaml = await serializeWorkflowDocumentYamlV1({ kind: 'happier.workflow', version: 1,
          title: `${project} ${branch}`, definition: { version: 1, blocks: [{ kind: 'wait', id: 'check',
            document: { text: 'Ready to check', references: [], attachments: [] } }] } });
        await writeFile(join(directory, path), yaml);
        const digest = createHash('sha256').update(yaml).digest('hex');
        result(await act('workflow.definition.update', { workflow, yaml, expectedHash: digest }, context));
        execGit(directory, ['add', path]);
        execGit(directory, ['commit', '-m', 'Save the check']);
        const start = async () => {
          const { run } = WorkflowRunStartResultV1Schema.parse(result(await act('workflow.run.start', {
            runId: randomUUID(), source: { kind: 'repo', workflow },
          }, context)));
          expected.set(run.id, { workflow, path, digest, branch, checkout });
          return run.id;
        };
        if (branch) {
          const completedRun = await start();
          const waiting = WorkflowRunWaitResultV1Schema.parse(result(await act('workflow.run.wait', {
            runId: completedRun, conditions: ['attention'],
          }, context)));
          expect(waiting.observation).toBe('needs_attention');
          result(await act('workflow.run.cancel', { runId: completedRun, expectedRevision: waiting.run.revision }, context));
          const settled = WorkflowRunWaitResultV1Schema.parse(result(await act('workflow.run.wait', {
            runId: completedRun, conditions: ['terminal'],
          }, context)));
          expect(settled.run.state).toBe('cancelled');
          settledIds.push(completedRun);
          sources.push({ projectIdentity: checkout.projectKey, branch, normalizedRef: workflow });
          const newerRun = await start();
          expect(WorkflowRunWaitResultV1Schema.parse(result(await act('workflow.run.wait', {
            runId: newerRun, conditions: ['attention'],
          }, context))).observation).toBe('needs_attention');
          if (sources.length === 1) {
            const { triggerId, set: { automationId } } = WorkflowTriggerWriteResultV1Schema.parse(result(await act('workflow.trigger.add', {
              workflow, project: { machineId, directory, workspaceRefId },
              trigger: { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 30_000 } },
            })));
            if (!triggerId) throw new Error('Expected the saved schedule trigger');
            let scheduledRunId: string | undefined;
            await waitFor(async () => {
              const history = WorkflowRunListResultV1Schema.parse(result(await act('workflow.run.list', { automationId, triggerId })));
              const accepted = history.runs.find(row => row.sourceWorkflow || row.errorCode);
              if (accepted?.errorCode) throw new Error(`Scheduled Run ${accepted.id} failed: ${accepted.errorCode}`);
              scheduledRunId = accepted?.id;
              return scheduledRunId !== undefined;
            }, { timeoutMs: 120_000, intervalMs: 1_000, context: 'the Machine accepts the scheduled repository Run', failFast: true });
            if (!scheduledRunId) throw new Error('Scheduled repository Run unavailable');
            const scheduled = WorkflowRunWaitResultV1Schema.parse(result(await act('workflow.run.wait', {
              runId: scheduledRunId, conditions: ['attention', 'terminal'], timeoutSeconds: 120,
            })));
            expect(scheduled).toMatchObject({ observation: 'needs_attention', run: {
              origin: { kind: 'automation', automationId, cause: { kind: 'trigger', triggerKind: 'schedule', triggerId } },
            } });
            scheduledIds.push(scheduledRunId);
            expected.set(scheduledRunId, { workflow, path, digest, branch, checkout });
          }
        } else detachedIds.push(await start());
      }
    }

    const listed = WorkflowRunListResultV1Schema.parse(result(await act('workflow.run.list', {}, { externalActionTarget: target })));
    expect(listed.runs).toHaveLength(expected.size);
    for (const row of listed.runs) expect(row).toMatchObject({ sourceWorkflow: expected.get(row.id) });
  });

  const selection = await prepareRepositoryWorkflowRunSummariesV1({ accountId, homeId: home.serverId }, sources,
    mode === 'plain' ? { mode } : { mode, contentRoot });
  expect(new Set(selection.repositoryWorkflowLookupKeys).size).toBe(4);
  const ownSummaries = await owner.withPersonActionClient(async act =>
    readSummaries(result(await act('workflow.run.summaries', selection))));
  expect(ownSummaries.map(row => row.lastRun?.runId)).toEqual(settledIds);

  const other = await home.createAccount('Another person', mode === 'plain' ? { encryptionMode: 'plain' } : {});
  const otherSummaries = await other.withPersonActionClient(async act =>
    readSummaries(result(await act('workflow.run.summaries', selection))));
  expect(otherSummaries).toEqual(selection.repositoryWorkflowLookupKeys.map(repositoryWorkflowLookupKey => ({
    repositoryWorkflowLookupKey, lastRun: null,
  })));

  const rows = await postgres.sql(new URL(postgres.homeDatabaseUrl).pathname.slice(1),
    `SELECT row_to_json(run) FROM "AutomationRun" run WHERE id IN (${[...expected.keys()].map(id => `'${id}'`).join(',')});`);
  const stored = rows.split('\n').map(line => JSON.parse(line) as { id: string; repositoryWorkflowLookupKey: string | null });
  expect(stored).toHaveLength(expected.size);
  expect(stored.filter(row => row.repositoryWorkflowLookupKey === null).map(row => row.id).sort()).toEqual(detachedIds.sort());
  selection.repositoryWorkflowLookupKeys.forEach((key, index) => {
    expect(stored.filter(row => row.repositoryWorkflowLookupKey === key)).toHaveLength(index === 0 ? 3 : 2);
  });
  expect(stored.find(row => row.id === scheduledIds[0])?.repositoryWorkflowLookupKey)
    .toBe(selection.repositoryWorkflowLookupKeys[0]);
  if (mode === 'plain') {
    expect(rows).toContain(path);
    expect(rows).toContain('qa-source-first');
  } else {
    expect(rows).not.toContain(path);
    expect(rows).not.toContain('qa-source-first');
    expect(rows).not.toContain('qa-source-second');
  }
});

async function enrollPlainRepositoryOwner(label: string) {
  let databaseUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
  if (!databaseUrl) {
    const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
    onTestFinished(postgres.stop);
    databaseUrl = postgres.homeDatabaseUrl;
  }
  const testDir = dirs.testDir(label);
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'postgres', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
    serverEnv: { ...features, DATABASE_URL: databaseUrl, HAPPIER_API_RATE_LIMITS_ENABLED: '0',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only' },
  });
  onTestFinished(home.stop);
  const owner = await home.createAccount('Repository owner', { encryptionMode: 'plain' });
  await home.claimHomeOwner(owner);
  const machine = await home.enrollDaemon(owner, { env: features });
  await initGitRepo({ repoDir: machine.workspaceDir });
  await mkdir(join(machine.workspaceDir, '.happier/workflows'), { recursive: true });
  return { home, machine, owner, testDir };
}

it('runs both repository commands with one CLI yes on a plain Account', async () => {
  const { home, machine, owner, testDir } = await enrollPlainRepositoryOwner('plain-cli-start');
  await writeFile(join(machine.workspaceDir, path), await serializeWorkflowDocumentYamlV1({
    kind: 'happier.workflow', version: 1, definition: { version: 1, blocks: ['first', 'second'].map(id => ({
      kind: 'action', id, actionId: 'machines.command.run',
      input: { command: { kind: 'literal', value: `echo ${id} > ${id}.txt` } },
    })) },
  }));
  const opened = OpenProjectResultV1Schema.parse(result(await owner.withPersonActionClient(act => act('projects.open', {
    ...machine.target, source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' },
  }, { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId } }))));
  if (opened.kind !== 'opened') throw new Error(`Project did not open: ${opened.kind}`);
  const runId = randomUUID();
  const notices: string[] = [];
  const cli = await runCliJson({
    testDir, cliHomeDir: machine.homeDir, serverUrl: home.actionServerApiUrl, webappUrl: home.actionServerApiUrl,
    env: { ...process.env, NODE_OPTIONS: home.sourceOptions }, label: 'plain-repository-start',
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
    args: ['actions', 'invoke', 'workflow.run.start', '--server-id', machine.cliServerId,
      '--machine-id', machine.target.machineId, '--project-directory', machine.workspaceDir,
      '--workspace-ref-id', opened.workspace.workspaceId, '--input-json', JSON.stringify({ runId, source: { kind: 'repo', workflow } }), '--yes', '--json'],
    echoStderrLine: line => {
      if (line.includes('"kind":"approval_request_created"')) notices.push(line);
      return false;
    },
  });
  expect(cli.ok, JSON.stringify(cli)).toBe(true);
  if (!cli.ok) throw new Error('The plain CLI did not start the Workflow');
  expect(WorkflowRunStartResultV1Schema.parse(cli.data).run.id).toBe(runId);
  expect(notices.map(line => JSON.parse(line).data)).toEqual([
    expect.objectContaining({ actionId: 'workflow.run.start' }),
  ]);
  expect(result(await owner.executeAsPerson('workflow.run.wait', { runId, conditions: ['attention', 'terminal'] })))
    .toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
  for (const id of ['first', 'second']) expect((await readFile(join(machine.workspaceDir, `${id}.txt`), 'utf8')).trim()).toBe(id);
}, 600_000);

it('asks a guest to start a repository version approved only by the computer owner', async () => {
  const { home, machine, owner } = await enrollPlainRepositoryOwner('guest-start');
  const guest = await home.createAccount('Repository guest', { encryptionMode: 'plain' });
  const ownerId = readAccountIdFromToken(owner.credentials.token);
  const guestId = readAccountIdFromToken(guest.credentials.token);
  if (!ownerId || !guestId) throw new Error('Expected the owner and guest Account IDs');
  await setUsername(home.server.baseUrl, owner.credentials.token, 'repository_owner');
  await setUsername(home.server.baseUrl, guest.credentials.token, 'repository_guest');
  await addFriend(home.server.baseUrl, owner.credentials.token, guestId);
  await addFriend(home.server.baseUrl, guest.credentials.token, ownerId);
  const principal = { kind: 'account', accountId: guestId } as const;
  expect(result(await owner.executeAsPerson('machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'full', principal,
  }))).toMatchObject({ kind: 'saved', readiness: 'ready', grant: { principal, level: 'view', accessClass: 'full' } });
  const yaml = await serializeWorkflowDocumentYamlV1({ kind: 'happier.workflow', version: 1,
    definition: { version: 1, blocks: [{ kind: 'wait', id: 'check',
      document: { text: 'Owner approved these bytes', references: [], attachments: [] } }] } });
  await writeFile(join(machine.workspaceDir, path), yaml);
  const digest = createHash('sha256').update(yaml).digest('hex');
  const target = { kind: 'machine', machineId: machine.target.machineId } as const;
  const projectInput = { ...machine.target, source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' } };
  const projectContext = (workspaceRefId: string) => ({
    externalActionTarget: { ...target, project: { machineId: target.machineId, directory: machine.workspaceDir, workspaceRefId } },
  });
  const start = () => ({ runId: randomUUID(), source: { kind: 'repo', workflow } });
  await owner.withPersonActionClient(async act => {
    const opened = OpenProjectResultV1Schema.parse(result(await act('projects.open', projectInput, { externalActionTarget: target })));
    if (opened.kind !== 'opened') throw new Error(`The owner could not open the Project (${opened.kind})`);
    const context = projectContext(opened.workspace.workspaceId);
    expect(WorkflowRepositoryDefinitionUpdateResultV1Schema.parse(result(await act('workflow.definition.update', {
      workflow, expectedHash: digest, yaml,
    }, context)))).toMatchObject({ consent: 'trusted', digest });
    expect(WorkflowRunStartResultV1Schema.parse(result(await act('workflow.run.start', start(), context))))
      .toMatchObject({ admission: 'created' });
  });
  await guest.withPersonActionClient(async act => {
    const opened = OpenProjectResultV1Schema.parse(result(await act('projects.open', projectInput, { externalActionTarget: target })));
    if (opened.kind !== 'opened') throw new Error(`The guest could not open the Project (${opened.kind})`);
    const { createFrontDoorActionExecute } = await import('@happier-tests/ui-action-client');
    const reviewedFiles: Readonly<Record<string, string>>[] = [];
    const press = createFrontDoorActionExecute(undefined, {
      presentUserActionConfirmation: async ({ preview }) => {
        const files = readReviewedWorkflowFilesV1({
          ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
          details: { review: { preview } },
        });
        // Allow the requester's sign-in review, then decline the repository file review.
        if (!files) return true;
        reviewedFiles.push(files);
        return false;
      },
    });
    const held = await press('workflow.run.start', start(), {
      ...projectContext(opened.workspace.workspaceId), surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, serverIdentityId: home.serverId, actionRequestId: randomUUID(),
    });
    expect(held).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
    expect(reviewedFiles).toEqual([{ [path]: digest }]);
  });
}, 600_000);
