import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it, onTestFinished } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionProjectFilesV1 } from '@happier-dev/protocol/sessions/creation/sessionPlacementSelectionV1';
import { WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID } from '@happier-dev/protocol/actions/workflowTriggerActionIds';
import { AutomationV3RunMutationResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { MachinePoolResolveResultV1Schema } from '@happier-dev/protocol/machines/pools';
import { WorkflowRunGetResultV1Schema, WorkflowRunStartResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, placeWorkflowPoolRunV1, type WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';

import { resolveCliHomeStoragePaths } from '../../../../apps/cli/src/configuration/homeStoragePaths';
import { GITHUB_SCM_HOSTING_PROVIDER_ID } from '../../../plugins/scm-github/src/adapter';
import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { repoRootDir } from '../../src/testkit/paths';
import { startConnectedAccountTlsRecordingProxy } from '../../src/testkit/providers/connectedAccountTlsRecordingProxy';
import { createRunDirs } from '../../src/testkit/runDir';
import { initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

const run = createRunDirs({ runLabel: 'manual-pool-repository' });

it.skipIf(process.platform === 'win32')('Run now can retry after cloning and opens the saved branch on the Pool computer', async () => {
  const testDir = run.testDir('run-now');
  const source = join(testDir, 'source');
  const homeFolder = join(testDir, 'computer-home');
  const gitConfig = join(testDir, 'gitconfig');
  const repository = 'pool-fixture/workflow';
  const webUrl = `https://github.com/${repository}`;
  const cloneUrl = `${webUrl}.git`;
  const branch = 'selected';
  await mkdir(source, { recursive: true });
  await mkdir(homeFolder);
  await initGitRepo({ repoDir: source });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: source, stdio: 'pipe' });
  await writeFile(join(source, 'sentinel.txt'), 'default branch\n');
  git('add', 'sentinel.txt');
  git('commit', '-m', 'Default marker');
  const defaultBranch = git('branch', '--show-current').toString().trim();
  git('switch', '-c', branch);
  await writeFile(join(source, 'sentinel.txt'), 'selected branch\n');
  git('commit', '-am', 'Selected marker');
  git('switch', defaultBranch);
  await writeFile(gitConfig, `[url "${pathToFileURL(source).href}"]\n\tinsteadOf = ${cloneUrl}\n`);

  // The forge metadata is external. Git opens the isolated repository and checks out the saved branch.
  const forge = await startConnectedAccountTlsRecordingProxy({ additionalDnsNames: ['api.github.com'],
    responseForRequest: request => request.method === 'GET' && request.path === `/repos/${repository}`
      ? { statusCode: 200, body: { id: 1, full_name: repository, html_url: webUrl, clone_url: cloneUrl,
        default_branch: defaultBranch, visibility: 'public', private: false } }
      : { statusCode: 404, body: { message: 'Not Found' } } });
  onTestFinished(forge.stop);
  const features = { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1' };
  let interruptAdmissionIn: string | undefined;
  let interruptedCheckout: string | undefined;
  const home = await startFinJourneyFixture({ testDir, serverEnv: features, requestObservation: {
    async onRequestStart(request) {
      if (!interruptAdmissionIn || request.method !== 'POST' || request.path !== WORKFLOW_RUN_STORAGE_HTTP_PATH) return;
      const allocations = await readdir(interruptAdmissionIn).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      for (const allocation of allocations) {
        const directory = join(interruptAdmissionIn, allocation, 'repository');
        const marker = await readFile(join(directory, 'sentinel.txt'), 'utf8').catch(error => {
          if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
          throw error;
        });
        if (marker !== 'selected branch\n') continue;
        interruptedCheckout = directory;
        interruptAdmissionIn = undefined;
        throw new Error('Interrupt the first Run admission after Project Open');
      }
    },
  } });
  onTestFinished(home.stop);
  const actor = await home.createAccount('workflow-owner');
  const offline = await home.enrollDaemon({ ...actor, name: 'first-computer' },
    { env: features, recoverMachineContentRoot: true });
  await offline.daemon.stop();
  const preload = pathToFileURL(join(repoRootDir(), 'packages/tests/suites/core-e2e/triage.runtime.github.preload.mjs')).href;
  const machine = await home.enrollDaemon(actor, { env: { ...features, HOME: homeFolder, GIT_CONFIG_GLOBAL: gitConfig,
    NODE_OPTIONS: `${home.sourceOptions} --import ${preload}`,
    HAPPIER_E2E_TRIAGE_GITHUB_PROXY: forge.url, HAPPIER_E2E_TRIAGE_GITHUB_CA: forge.caCertPath,
    GH_CONFIG_DIR: join(testDir, 'gh-home'), GH_TOKEN: '', GITHUB_TOKEN: '', GH_ENTERPRISE_TOKEN: '' } });
  const ui = await connectUiPersonActionClient({ serverUrl: home.actionServerApiUrl, accountSecret: actor.auth.accountSigningSeed });
  onTestFinished(ui.close);
  const act = async (actionId: ActionId, input: unknown, project?: WorkflowProjectTargetV1) => {
    const outcome = await ui.executeConfirmed(actionId, input, { surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, serverId: ui.serverId, serverIdentityId: home.serverId, actionRequestId: randomUUID(),
      ...(project ? { externalActionTarget: { kind: 'machine', machineId: project.machineId, project } } : {}) });
    if (!outcome.ok) throw createActionExecuteFailureError(outcome);
    return outcome.result;
  };

  const poolId = randomUUID();
  await act('machines.pools.create', { poolId, name: 'Workflow Pool',
    members: [
      { machineId: offline.target.machineId, priorityTier: 0, enabled: true },
      { machineId: machine.target.machineId, priorityTier: 1, enabled: true },
    ] });
  const checkout = { kind: 'git_clone', branch, source: {
    provider: { id: GITHUB_SCM_HOSTING_PROVIDER_ID, kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: repository, webUrl, cloneUrl, defaultBranch, visibility: 'public' }, protocol: 'https',
  } } satisfies SessionProjectFilesV1;

  const definition = { version: 1, blocks: [
    { kind: 'code', id: 'read-marker', input: [], code: `
      const { copyFile } = await import('node:fs/promises');
      await copyFile('sentinel.txt', 'first-step.txt');
      return { outcome: 'continue' };
    ` },
    { kind: 'code', id: 'same-folder', input: [], code: `
      const { copyFile } = await import('node:fs/promises');
      await copyFile('first-step.txt', 'second-step.txt');
      return { outcome: 'continue' };
    ` },
  ] };
  // The editor resolves Run now with the pressed purpose and sends the selected computer the authored files.
  const runId = randomUUID();
  const placement = MachinePoolResolveResultV1Schema.parse(await act('machines.pools.resolve',
    { poolId, requestKey: runId, purpose: 'workflow' }));
  expect(placement).toMatchObject({ kind: 'resolved', machineId: machine.target.machineId, priorityTier: 1 });
  if (placement.kind !== 'resolved') throw new Error('Expected the available Pool computer');
  const project = placeWorkflowPoolRunV1({ serverId: ui.serverId, machineId: placement.machineId }, { projectFiles: checkout });
  const start = () => act('workflow.run.start', { runId, source: { kind: 'inline', definition } }, project);
  interruptAdmissionIn = join(resolveCliHomeStoragePaths(machine.homeDir).serversDir, machine.cliServerId, 'session-directories');
  await expect(start()).rejects.toThrow();
  if (!interruptedCheckout) throw new Error('Expected to interrupt admission after the repository was cloned');
  expect(git('-C', interruptedCheckout, 'branch', '--show-current').toString().trim()).toBe(branch);
  const direct = WorkflowRunStartResultV1Schema.parse(await start());
  expect(direct).toMatchObject({ admission: 'created', run: { machineId: machine.target.machineId } });
  const completed = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', { runId, conditions: ['terminal'] }));
  expect(completed, JSON.stringify(completed)).toMatchObject({
    observation: 'terminal', run: { state: 'succeeded', machineId: machine.target.machineId },
  });
  const directRun = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }));
  const directWorkspace = directRun.acceptedContext.workspaceTarget;
  if (!directWorkspace) throw new Error('Expected the direct Run workspace');
  expect(directWorkspace.project.directory).not.toBe(interruptedCheckout);
  expect(await readFile(join(directWorkspace.project.directory, 'second-step.txt'), 'utf8')).toBe('selected branch\n');
  expect(WorkflowRunStartResultV1Schema.parse(await start())).toMatchObject({ admission: 'existing', run: { id: runId } });
  const rejoined = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }));
  expect(rejoined.acceptedContext.workspaceTarget?.project.directory).toBe(directWorkspace.project.directory);

  await writeFile(join(homeFolder, 'sentinel.txt'), 'home folder\n');
  for (const [projectFiles, marker] of [[undefined, 'home folder\n'], [checkout, 'selected branch\n']] as const) {
    const { set } = WorkflowTriggerWriteResultV1Schema.parse(await act('workflow.trigger.add', {
      project: { directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1,
        sessionPlacement: { kind: 'pool', homeId: home.serverId, poolId, ...(projectFiles ? { projectFiles } : {}) } },
      target: { kind: 'inline', definition },
      trigger: { kind: 'schedule', enabled: true,
        schedule: { kind: 'cron', scheduleExpr: '0 0 1 1 *', everyMs: null, timezone: 'UTC' } },
    }));
    const { run: pressed } = AutomationV3RunMutationResponseSchema.parse(await act(WORKFLOW_TRIGGER_RUN_NOW_ACTION_ID,
      { automationId: set.automationId }));
    const settled = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', { runId: pressed.id, conditions: ['terminal'] }));
    expect(settled, JSON.stringify(settled)).toMatchObject({
      observation: 'terminal', run: { state: 'succeeded', machineId: machine.target.machineId,
        origin: { kind: 'automation', automationId: set.automationId, cause: { kind: 'manual' } } },
    });
    const retained = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId: pressed.id }));
    const workspaceTarget = retained.acceptedContext.workspaceTarget;
    if (!workspaceTarget) throw new Error('Expected the retained Pool workspace');
    const directory = workspaceTarget.project.directory;
    expect(await readFile(join(directory, 'second-step.txt'), 'utf8')).toBe(marker);
  }
});
