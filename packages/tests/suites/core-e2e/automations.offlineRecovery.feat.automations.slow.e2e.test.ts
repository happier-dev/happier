import { join } from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';
import {
  AutomationDefinitionDetailSchema,
  AutomationV3RunListResponseSchema,
  AutomationV3RunMutationResponseSchema,
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fakeClaudeFixturePath, waitForFakeClaudeInvocation } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';
import { readWorkflowChildSession } from '../../src/testkit/workflowChildSession';

const run = createRunDirs({ runLabel: 'core' });

async function requestJson<T>(params: {
  baseUrl: string;
  token: string;
  path: string;
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
}): Promise<T> {
  const hasBody = params.body !== undefined;
  const response = await fetch(`${params.baseUrl}${params.path}`, {
    method: params.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${params.token}`,
      ...buildAccountStoredContentCompatibilityHttpHeadersV1(
        CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
      ),
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(hasBody ? { body: JSON.stringify(params.body) } : {}),
  });

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(`Request failed (${response.status}) ${params.path}: ${JSON.stringify(payload)}`);
  }
  return payload as T;
}

describe('core e2e: automation daemon restart recovery', () => {
  it('recovers a queued run through a real daemon after it comes back online', async () => {
    const testDir = run.testDir('automations-offline-recovery');
    const features = {
      HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
      HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
    };
    const fixture = await startProjectDaemonFixture({
      testDir,
      dbProvider: 'sqlite',
      daemonAuthentication: 'existing-terminal',
      serverEnv: features,
      daemonEnv: features,
    });
    onTestFinished(() => fixture.stop());
    const serverBaseUrl = fixture.server.baseUrl;
    const owner = await fixture.createAccount('offline-recovery-owner', { encryptionMode: 'plain' });
    const fakeLogPath = join(testDir, 'fake-claude.jsonl');
    const machine = await fixture.enrollDaemon(owner, {
      env: {
        HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
        HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeLogPath,
      },
    });

    const automationId = 'e2e-v3-triggerless-manual-offline-recovery';
    const blockId = 'recover';
    const prompt = 'AUTOMATION_V3_OFFLINE_RECOVERY';
    const initialDaemonPid = machine.daemon.state.pid;
    let queuedRunId: string | undefined;
    await machine.restart(async () => {
      const automation = AutomationDefinitionDetailSchema.parse(await requestJson<unknown>({
        baseUrl: serverBaseUrl,
        token: owner.auth.token,
        path: '/v3/automations',
        method: 'POST',
        body: {
          automationId,
          name: 'Offline recovery automation',
          enabled: true,
          // A triggerless Automation remains runnable manually. This is the
          // current V3 shape: manual invocation is a Run cause, never a fake
          // persisted trigger.
          triggers: [],
          executionRecipe: {
            v: 2,
            templateVersion: 1,
            workflow: {
              t: 'plain',
              v: {
                workspace: { directory: machine.workspaceDir },
                executionTarget: { kind: 'session' },
                inlineDefinition: {
                  version: 1,
                  inputs: [],
                  defaults: {
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                  },
                  blocks: [{
                    id: blockId,
                    kind: 'step',
                    document: { text: prompt, references: [], attachments: [] },
                    input: [],
                    result: { kind: 'text' },
                  }],
                },
              },
            },
            triggerEvidence: null,
          },
          assignments: [{ machineId: machine.target.machineId, enabled: true, priority: 1 }],
        },
      }));
      expect(automation.id).toBe(automationId);
      expect(automation.triggers).toEqual([]);

      const { run: queued } = AutomationV3RunMutationResponseSchema.parse(await requestJson<unknown>({
        baseUrl: serverBaseUrl,
        token: owner.auth.token,
        path: `/v3/automations/${encodeURIComponent(automation.id)}/run-now`,
        method: 'POST',
      }));
      expect(queued.state).toBe('queued');
      expect(queued.cause.kind).toBe('manual');
      queuedRunId = queued.id;
    });
    expect(machine.daemon.state.pid).not.toBe(initialDaemonPid);
    if (!queuedRunId) throw new Error('Expected the manual Run to queue before restart');

    await waitForFakeClaudeInvocation(
      fakeLogPath,
      (invocation) => invocation.mode === 'sdk',
      { timeoutMs: 60_000 },
    );
    await waitFor(async () => {
      const history = AutomationV3RunListResponseSchema.parse(await requestJson<unknown>({
        baseUrl: serverBaseUrl,
        token: owner.auth.token,
        path: `/v3/automations/${encodeURIComponent(automation.id)}/runs?limit=20`,
      }));
      const recoveredRun = history.runs.find((entry) => entry.id === queuedRunId);
      expect(recoveredRun?.state).toBe('succeeded');
      expect(recoveredRun?.claimedByMachineId).toBe(machine.target.machineId);
      expect(recoveredRun?.cause).toMatchObject({ kind: 'manual' });
      return true;
    }, { timeoutMs: 120_000, context: 'automation daemon restart recovery' });
    const session = await readWorkflowChildSession({
      execute: owner.execute,
      serverBaseUrl,
      token: owner.auth.token,
      runId: queuedRunId,
      blockId,
    });
    expect(session?.id).toBeTruthy();
  }, 240_000);
});
