import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_PRISMA_SQLITE_BUSY_TIMEOUT_MS } from '@happier-dev/cli-common/firstPartyRuntime';
import {
  AutomationDefinitionDetailAnswerSchema,
  AutomationV3RunListResponseSchema,
  AutomationV3RunMutationResponseSchema,
} from '@happier-dev/protocol/automations/automationApiV3';

import { createScheduledAutomationV3, registerAutomationWorkerV3, requestAutomationV3 } from '../../src/testkit/automationV3';
import { createTestAuth, createTestTerminalAuth } from '../../src/testkit/auth';
import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';

const run = createRunDirs({ runLabel: 'core' });
const serverEnv = { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only' };

describe('core e2e: automation actions', () => {
  let server: StartedServer | null = null;

  beforeAll(async () => {
    const testDir = run.testDir('automations-actions-suite');
    server = await startServerLight({ testDir, dbProvider: 'sqlite', extraEnv: serverEnv });
  });

  afterAll(async () => {
    await server?.stop().catch(() => {});
    server = null;
  });

  it('pauses/resumes automation and supports run-now POST without body', async () => {
    if (!server) throw new Error('Server not started');
    const { token } = await createTestAuth(server.baseUrl, { allowPlain: true });
    const home = { baseUrl: server.baseUrl, token };
    const machineId = 'machine-pause-resume';
    await registerAutomationWorkerV3(home, machineId);
    const created = await createScheduledAutomationV3(home, 'PauseResume', [{ machineId, enabled: true, priority: 1 }]);
    expect(created.id).toBeTruthy();
    expect(created.enabled).toBe(true);
    const path = `/v3/automations/${encodeURIComponent(created.id)}`;

    const paused = AutomationDefinitionDetailAnswerSchema.parse(await requestAutomationV3(home, `${path}/pause`, { method: 'POST' }));
    expect(paused.enabled).toBe(false);

    const resumed = AutomationDefinitionDetailAnswerSchema.parse(await requestAutomationV3(home, `${path}/resume`, { method: 'POST' }));
    expect(resumed.enabled).toBe(true);

    const runNow = AutomationV3RunMutationResponseSchema.parse(await requestAutomationV3(home, `${path}/run-now`, { method: 'POST' }));
    expect(runNow.run.state).toBe('queued');
  }, 60_000);

  it('allows only one machine to claim the same queued run', async () => {
    if (!server) throw new Error('Server not started');
    const auth = await createTestAuth(server.baseUrl, { allowPlain: true });
    const home = { baseUrl: server.baseUrl, token: auth.token };
    const secondSignIn = await createTestTerminalAuth(server.baseUrl, auth);
    const m1 = 'machine-claim-1';
    const m2 = 'machine-claim-2';
    const workerOne = await registerAutomationWorkerV3(home, m1);
    const workerTwo = await registerAutomationWorkerV3({ ...home, token: secondSignIn.token }, m2);

    const created = await createScheduledAutomationV3(home, 'ClaimExclusivity', [
      { machineId: m1, enabled: true, priority: 100 },
    ]);

    // V3 authoring is single-project. A Home can still have multiple retained 0.2 assignments.
    const sqlite = new DatabaseSync(join(server.dataDir, 'happier-server-light.sqlite'));
    try {
      sqlite.exec(`PRAGMA busy_timeout = ${DEFAULT_PRISMA_SQLITE_BUSY_TIMEOUT_MS}`);
      const now = Date.now();
      sqlite.prepare(`INSERT INTO "AutomationAssignment" ("id","automationId","machineId","enabled","priority","createdAt","updatedAt")
        VALUES (?,?,?,1,100,?,?)`).run(randomUUID(), created.id, m2, now, now);
    } finally {
      sqlite.close();
    }

    const path = `/v3/automations/${encodeURIComponent(created.id)}`;
    const runNow = AutomationV3RunMutationResponseSchema.parse(await requestAutomationV3(home, `${path}/run-now`, { method: 'POST' }));
    expect(runNow.run.id).toBeTruthy();

    const claim1 = await workerOne.claim();
    expect(claim1.run?.id).toBe(runNow.run.id);

    const claim2 = await workerTwo.claim();
    expect(claim2.run).toBeNull();

    const history = AutomationV3RunListResponseSchema.parse(await requestAutomationV3(home, `${path}/runs`));
    expect(history.runs.find((run) => run.id === runNow.run.id)?.claimedByMachineId).toBe(m1);

    // The second Machine was eligible too. Give it first claim on another Run.
    const next = AutomationV3RunMutationResponseSchema.parse(await requestAutomationV3(home, `${path}/run-now`, { method: 'POST' }));
    expect((await workerTwo.claim()).run?.id).toBe(next.run.id);
    expect((await workerOne.claim()).run).toBeNull();
  }, 60_000);
});
