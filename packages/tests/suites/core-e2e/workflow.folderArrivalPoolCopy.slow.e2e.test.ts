import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowEventsListOutputV1Schema } from '@happier-dev/protocol/actions/specs/workflowEvents';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { isFolderFileArrivedEventRefV1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { WorkflowRunGetResultV1Schema, WorkflowRunListResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerListResultV1Schema, WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const features = {
  HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
  HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
  HAPPIER_FEATURE_MACHINES_TRANSFER_DIRECT_PEER__ENABLED: '1',
  HAPPIER_FEATURE_MACHINES_RPC_DIRECT_PEER__ENABLED: '1',
  HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
};
const dirs = createRunDirs({ runLabel: 'folder-arrival-pool-copy' });

it.each(['plain', 'e2ee'] as const)('copies the saved Project to the receiving Pool computer on one %s Folder Watch arrival', async mode => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const home = await startProjectDaemonFixture({
    testDir: dirs.testDir(mode), dbProvider: 'sqlite', personActionSurface: 'coreAction',
    ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}),
    serverEnv: { ...features, HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
  });
  onTestFinished(() => home.stop());

  const admin = await home.createAccount('Home owner');
  await home.claimHomeOwner(admin);
  if (mode === 'plain') {
    const current = await admin.executeAsPerson('home.governance.get', {});
    if (!current.ok) throw new Error(current.errorCode);
    const governance = HomeGovernanceProjectionV1Schema.parse(current.result);
    const policy = await admin.executeAsPerson('home.policy.set', {
      expectedRevision: governance.policy.revision, confirmWidening: true,
      authenticationPolicy: { v: 1, permittedAccountModes: ['e2ee', 'plain'], recommendedProvisioningMode: 'plain' },
    });
    if (!policy.ok) throw new Error(policy.errorCode);
  }
  const owner = mode === 'plain' ? await home.createAccount('Project owner', { encryptionMode: 'plain' }) : admin;
  const source = await home.enrollDaemon(owner, { env: features });
  const receiver = await home.enrollDaemon({ ...owner, name: 'Pool receiver' }, { env: features });
  expect(source.target.machineId).not.toBe(receiver.target.machineId);
  const act = async (id: ActionId, input: unknown): Promise<unknown> => {
    const result = await owner.executeAsPerson(id, input);
    if (!result.ok) throw new Error(`${id} refused: ${result.errorCode}`);
    return result.result;
  };

  const marker = 'project-marker.txt';
  const git = (...args: string[]) => execFileSync('git', args, { cwd: source.workspaceDir, encoding: 'utf8' });
  git('init', '--initial-branch=main');
  await writeFile(join(source.workspaceDir, marker), 'committed bytes');
  git('add', marker);
  git('-c', 'user.name=Copy Test', '-c', 'user.email=copy@example.com', 'commit', '-m', 'Initial checkout');
  await writeFile(join(source.workspaceDir, marker), 'current Project bytes');
  const requestedInbox = join(source.workspaceDir, 'inbox');
  await mkdir(requestedInbox);
  const inbox = await realpath(requestedInbox);

  const poolId = randomUUID();
  await act('machines.pools.create', { poolId, name: 'Workflow Pool', members: [
    { machineId: receiver.target.machineId, priorityTier: 0, enabled: true },
    { machineId: source.target.machineId, priorityTier: 1, enabled: true },
  ] });
  const catalog = await owner.execute('workflow.events.list', source.target);
  if (!catalog.ok) throw new Error(catalog.errorCode);
  const event = WorkflowEventsListOutputV1Schema.parse(catalog.result).events.find(
    row => isFolderFileArrivedEventRefV1(row.event.identity));
  if (!event?.observationBinding) throw new Error('Folder Watch was not offered by the source computer');
  const { execute } = await owner.actionsFromEnrolledCli(source);
  const setup = await execute('action.invoke', {
    action: event.setupAction.identity, expectedContributorOccurrenceId: event.setupAction.occurrenceId,
    input: { v: 1, machineId: source.target.machineId, directoryPath: inbox },
  }, {
    externalActionTarget: { kind: 'machine', machineId: source.target.machineId,
      project: { machineId: source.target.machineId, directory: source.workspaceDir } },
    presentUserConfirmation: { actionId: 'action.invoke' },
  });
  if (!setup.ok) throw new Error(setup.errorCode);
  const watch = PluginEventAutomationSetupResultV1Schema.parse(setup.result);
  const saved = WorkflowTriggerWriteResultV1Schema.parse(await act('workflow.trigger.add', {
    project: { directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, sessionPlacement: {
      kind: 'pool', homeId: home.serverId, poolId, projectFiles: { kind: 'copy_once' },
      projectFilesSource: { target: source.target, directory: source.workspaceDir },
    } },
    target: { kind: 'inline', definition: { version: 1, blocks: [{
      kind: 'action', id: 'check-received-checkout', actionId: 'machines.command.run',
      input: { command: { kind: 'literal', value: 'test -f project-marker.txt && cat project-marker.txt > step-result.txt' } },
    }] } },
    trigger: { kind: 'pluginEvent', enabled: true, eventRef: event.event.identity,
      sourceInstanceId: watch.sourceInstanceId, sourceContractVersion: watch.sourceContractVersion,
      sourceConfig: watch.sourceConfig, displayLabel: watch.displayLabel,
      observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: event.observationBinding.materializationRef },
      filter: null, maximumObservationAgeMs: null },
  }));
  const { triggerId } = saved;
  if (!triggerId) throw new Error('Save did not return the Folder Watch trigger identity');
  const { automationId } = saved.set;
  await waitFor(async () => {
    const status = WorkflowTriggerListResultV1Schema.parse(await act('workflow.trigger.list', { automationId, triggerId }));
    const trigger = status.sets.flatMap(set => set.triggers).find(trigger => trigger.id === triggerId);
    return trigger?.kind === 'pluginEvent' && trigger.sourceStatus?.state === 'observing';
  }, { context: 'Folder Watch observes the inbox' });

  const history = async () => WorkflowRunListResultV1Schema.parse(await act('workflow.run.list', { automationId, triggerId }));
  expect((await history()).runs).toEqual([]);
  await writeFile(join(inbox, 'arrival.txt'), 'one arrival');
  let runId: string | undefined;
  await waitFor(async () => {
    runId = (await history()).runs[0]?.id;
    return runId !== undefined;
  }, { context: 'Home admits a Run for the arrival' });
  if (!runId) throw new Error('Expected the Folder Watch Run');
  const settled = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
    runId, conditions: ['terminal', 'attention'], timeoutSeconds: 120,
  }));
  expect(settled, JSON.stringify(settled.run)).toMatchObject({
    observation: 'terminal', run: { id: runId, machineId: receiver.target.machineId, state: 'succeeded',
      origin: { kind: 'automation', automationId, cause: { kind: 'trigger', triggerId, triggerKind: 'pluginEvent' } } },
  });
  expect((await history()).runs.map(run => run.id)).toEqual([runId]);
  const retained = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }));
  const { workspaceTarget } = retained.acceptedContext;
  if (!workspaceTarget) throw new Error('Expected the Folder Watch Run to retain the copied Project workspace target');
  const { directory } = workspaceTarget.project;
  expect(directory).not.toBe(source.workspaceDir);
  expect(directory).not.toBe(inbox);
  expect(await readFile(join(directory, 'step-result.txt'), 'utf8')).toBe('current Project bytes');
}, 600_000);
