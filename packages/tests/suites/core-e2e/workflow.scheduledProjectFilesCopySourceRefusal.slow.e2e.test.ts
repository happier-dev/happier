// @happier-test-preparation host-native

import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowRunListResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const features = {
  HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
  HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
  HAPPIER_FEATURE_MACHINES_TRANSFER_DIRECT_PEER__ENABLED: '1',
  HAPPIER_FEATURE_MACHINES_RPC_DIRECT_PEER__ENABLED: '1',
};
const dirs = createRunDirs({ runLabel: 'scheduled-project-files-source-refusal' });

it('records the source refusal on Home when a scheduled encrypted copy loses its folder', async () => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const fixture = await startProjectDaemonFixture({
    testDir: dirs.testDir(randomUUID()), dbProvider: 'sqlite', personActionSurface: 'coreAction',
    serverEnv: { ...features, HAPPIER_API_RATE_LIMITS_ENABLED: '0' },
  });
  onTestFinished(() => fixture.stop());
  const owner = await fixture.createAccount('Project owner');
  await fixture.claimHomeOwner(owner);
  const source = await fixture.enrollDaemon(owner, { env: features });
  const receiver = await fixture.enrollDaemon({ ...owner, name: 'Project receiver' }, { env: features });
  const act = async (id: ActionId, input: unknown): Promise<unknown> => {
    const result = await owner.executeAsPerson(id, input);
    if (!result.ok) throw new Error(`${id} refused: ${result.errorCode}`);
    return result.result;
  };

  await writeFile(join(source.workspaceDir, 'project.txt'), 'Human-edited project files');
  const marker = join(receiver.workspaceDir, 'copy-command-ran');
  const markerPath = "'" + marker.replaceAll("'", "'\\''") + "'";
  const { triggerId, set: { automationId } } = WorkflowTriggerWriteResultV1Schema.parse(await act('workflow.trigger.add', {
    project: { machineId: source.target.machineId, directory: source.workspaceDir, sessionPlacement: {
      kind: 'machine', target: receiver.target, projectFiles: { kind: 'copy_once' },
      projectFilesSource: { target: source.target, directory: source.workspaceDir },
    } },
    target: { kind: 'inline', definition: { version: 1, blocks: [{
      kind: 'action', id: 'check-received-checkout', actionId: 'machines.command.run',
      input: { command: { kind: 'literal', value: `pwd > ${markerPath}` } },
    }] } },
    trigger: { kind: 'schedule', enabled: true,
      schedule: { kind: 'interval', scheduleExpr: null, everyMs: 30_000, timezone: null } },
  }));
  if (!triggerId) throw new Error('Save did not return the schedule trigger identity');
  await rename(source.workspaceDir, `${source.workspaceDir}-moved`);

  let runId: string | undefined;
  await waitFor(async () => {
    const list = WorkflowRunListResultV1Schema.parse(await act('workflow.run.list', { automationId, triggerId }));
    runId = list.runs[0]?.id;
    return runId !== undefined;
  }, { timeoutMs: 120_000, intervalMs: 1_000, context: 'the Home admits the scheduled occurrence', failFast: true });
  if (!runId) throw new Error('Scheduled Run unavailable');

  const settled = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
    runId, conditions: ['terminal'], timeoutSeconds: 120,
  }));
  expect(settled, JSON.stringify(settled.run)).toMatchObject({
    observation: 'terminal', run: { id: runId, state: 'failed', errorCode: 'project_files_copy_source_unreadable' },
  });
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
}, 300_000);
