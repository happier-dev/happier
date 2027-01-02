import { afterAll, describe, expect, it } from 'vitest';
import {
  AutomationDefinitionDetailAnswerSchema,
  AutomationDefinitionListResponseSchema,
  AutomationV3RunListResponseSchema,
  AutomationV3RunMutationResponseSchema,
  AutomationV3WorkerStartResponseSchema,
} from '@happier-dev/protocol/automations/automationApiV3';

import { automationInterval, createScheduledAutomationV3, registerAutomationWorkerV3, requestAutomationV3 } from '../../src/testkit/automationV3';
import { createTestAuth } from '../../src/testkit/auth';
import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';

const run = createRunDirs({ runLabel: 'core' });
const serverEnv = { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only' };

describe('core e2e: automation CRUD + run history', () => {
  let server: StartedServer | null = null;

  afterAll(async () => {
    await server?.stop();
  });

  it('supports create/edit/delete and reflects run state in automation history', async () => {
    const testDir = run.testDir('automations-crud');
    server = await startServerLight({ testDir, dbProvider: 'sqlite', extraEnv: serverEnv });
    const { token } = await createTestAuth(server.baseUrl, { allowPlain: true });
    const home = { baseUrl: server.baseUrl, token };
    const machineId = 'machine-crud-1';
    const worker = await registerAutomationWorkerV3(home, machineId);

    const created = await createScheduledAutomationV3(home, 'CRUD automation', [{ machineId, enabled: true, priority: 1 }]);
    expect(created.name).toBe('CRUD automation');
    expect(created.enabled).toBe(true);
    const path = `/v3/automations/${encodeURIComponent(created.id)}`;

    const patched = AutomationDefinitionDetailAnswerSchema.parse(await requestAutomationV3(home, path, {
      method: 'PATCH',
      body: { expectedTemplateVersion: created.templateVersion, name: 'CRUD automation updated', description: 'updated' },
    }));
    expect(patched.id).toBe(created.id);
    expect(patched.name).toBe('CRUD automation updated');
    expect(patched.description).toBe('updated');

    const trigger = patched.triggers[0];
    if (!trigger || trigger.kind !== 'schedule') throw new Error('Expected the interval trigger');
    const interval = automationInterval(120_000);
    const rescheduled = AutomationDefinitionDetailAnswerSchema.parse(await requestAutomationV3(home, `${path}/triggers`, {
      method: 'PATCH',
      body: { triggerId: trigger.id, expectedRevision: trigger.revision, trigger: { kind: 'schedule', schedule: interval } },
    }));
    expect(rescheduled.triggers).toEqual([expect.objectContaining({ id: trigger.id, schedule: interval })]);

    const runNow = AutomationV3RunMutationResponseSchema.parse(await requestAutomationV3(home, `${path}/run-now`, { method: 'POST' }));
    expect(runNow.run.state).toBe('queued');

    const claim = await worker.claim();
    expect(claim.run?.id).toBe(runNow.run.id);
    if (!claim.run || !claim.accountCurrentness) throw new Error('Expected an admitted Automation run');
    const workerRun = `/v3/automations/runs/${encodeURIComponent(claim.run.id)}`;
    const attempt = { machineId, attempt: claim.run.attempt };

    const started = AutomationV3WorkerStartResponseSchema.parse(await worker.post(`${workerRun}/start`, {
      ...attempt, accountCurrentness: claim.accountCurrentness,
    }));
    expect(started.run.state).toBe('running');

    const succeeded = AutomationV3RunMutationResponseSchema.parse(await worker.post(`${workerRun}/succeed`, {
      ...attempt, accountCurrentness: started.accountCurrentness,
    }));
    expect(succeeded.run.state).toBe('succeeded');
    expect(succeeded.run.producedSessionId).toBeNull();

    const history = AutomationV3RunListResponseSchema.parse(await requestAutomationV3(home, `${path}/runs`));
    const finishedRun = history.runs.find((entry) => entry.id === runNow.run.id);
    expect(finishedRun?.state).toBe('succeeded');
    expect(finishedRun?.producedSessionId).toBeNull();

    await requestAutomationV3(home, path, { method: 'DELETE' });

    const listAfterDelete = AutomationDefinitionListResponseSchema.parse(await requestAutomationV3(home, '/v3/automations'));
    expect(listAfterDelete.automations.some((entry) => entry.id === created.id)).toBe(false);
  });
});
