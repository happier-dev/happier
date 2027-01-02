import { afterAll, describe, expect, it } from 'vitest';
import {
  AutomationDefinitionListResponseSchema,
  AutomationV3RunListResponseSchema,
  AutomationV3RunMutationResponseSchema,
} from '@happier-dev/protocol/automations/automationApiV3';

import { createScheduledAutomationV3, registerAutomationWorkerV3, requestAutomationV3 } from '../../src/testkit/automationV3';
import { fetchChanges, fetchCursor } from '../../src/testkit/changes';
import { createTestAuth } from '../../src/testkit/auth';
import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';

const run = createRunDirs({ runLabel: 'core' });
const serverEnv = { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only' };

describe('core e2e: automations lifecycle', () => {
  let server: StartedServer | null = null;

  afterAll(async () => {
    await server?.stop();
  });

  it('creates, runs, and surfaces automation changes', async () => {
    const testDir = run.testDir('automations-lifecycle');
    server = await startServerLight({ testDir, dbProvider: 'sqlite', extraEnv: serverEnv });
    const { token } = await createTestAuth(server.baseUrl, { allowPlain: true });
    const home = { baseUrl: server.baseUrl, token };
    const cursor0 = await fetchCursor(server.baseUrl, token);

    const machineId = 'machine-run-now-lifecycle';
    await registerAutomationWorkerV3(home, machineId);
    const created = await createScheduledAutomationV3(home, 'E2E automation', [{ machineId, enabled: true, priority: 1 }]);
    expect(created.id).toBeTruthy();
    expect(created.enabled).toBe(true);
    expect(created.triggers).toEqual([expect.objectContaining({ kind: 'schedule', schedule: expect.objectContaining({ kind: 'interval' }) })]);
    const path = `/v3/automations/${encodeURIComponent(created.id)}`;

    const listed = AutomationDefinitionListResponseSchema.parse(await requestAutomationV3(home, '/v3/automations'));
    expect(listed.automations.some((entry) => entry.id === created.id)).toBe(true);

    await expect(requestAutomationV3(home, `${path}/run-now`, { method: 'POST', body: {} }))
      .rejects.toThrow(`(400) ${path}/run-now: invalid-params`);
    const runNow = AutomationV3RunMutationResponseSchema.parse(await requestAutomationV3(home, `${path}/run-now`, { method: 'POST' }));
    expect(runNow.run.automationId).toBe(created.id);
    expect(runNow.run.state).toBe('queued');

    const runs = AutomationV3RunListResponseSchema.parse(await requestAutomationV3(home, `${path}/runs`));
    expect(runs.runs.some((entry) => entry.id === runNow.run.id)).toBe(true);

    const changes = await fetchChanges(server.baseUrl, token, { after: cursor0.cursor });
    expect(changes.changes.some((entry) => entry.kind === 'automation' && entry.entityId === created.id)).toBe(true);
  }, 120_000);
});
