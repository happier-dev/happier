import { afterEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import {
  AutomationDefinitionDetailSchema,
  AutomationV3RunMutationResponseSchema,
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
  deriveWorkflowSessionInputLocalIdV2,
  AutomationV3RunDetailSchema,
} from '@happier-dev/protocol';
import { WorkflowInvocationListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { createAutomationWorkflowRecipeFixture } from '../../../../apps/server/sources/testkit/automationWorkflowRecipe';

import { createRunDirs } from '../../src/testkit/runDir';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fakeClaudeFixturePath, waitForFakeClaudeInvocation, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { waitForApi } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });

type SessionMessagesResponse = Readonly<{
  messages: ReadonlyArray<Readonly<{
    localId: string | null;
    content: unknown;
  }>>;
}>;

async function requestJson<T>(params: {
  baseUrl: string;
  token: string;
  path: string;
  method?: 'GET' | 'POST';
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

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(`Request failed (${response.status}) ${params.path}: ${JSON.stringify(payload)}`);
  }
  return payload as T;
}

describe('core e2e: existing_session automation target', () => {
  let fixture: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
  afterEach(async () => { await fixture?.stop(); fixture = undefined; });

  it('admits the Run-owned prompt through the daemon into an existing Session', async () => {
    const testDir = run.testDir('automations-existing-session-pending-bridge');
    const features = {
      HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
      HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
    };
    fixture = await startProjectDaemonFixture({
      testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal',
      serverEnv: features, daemonEnv: features,
    });
    const owner = await fixture.createAccount('pending-bridge-owner', { encryptionMode: 'plain' });
    const { auth } = owner;
    const server = fixture.server;
    const fakeClaudeLogPath = join(testDir, 'fake-claude.jsonl');
    const machine = await fixture.enrollDaemon(owner, { env: {
      HAPPIER_CLAUDE_PATH: fakeClaudeFixturePath(),
      HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLogPath,
      HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
    } });
    const { workspaceDir, target: { machineId } } = machine;
    const registered = await requestJson<{ machine: { id: string } }>({
      baseUrl: server.baseUrl, token: auth.token, path: `/v1/machines/${encodeURIComponent(machineId)}`,
    });
    expect(registered.machine.id).toBe(machineId);
    const { sessionId } = await fixture.assertKnownGoodSessionControl(owner, machine, { permissionMode: 'default' });

    await waitForFakeClaudeInvocation(
      fakeClaudeLogPath,
      (invocation) => invocation.mode === 'sdk',
      { timeoutMs: 60_000, pollMs: 100 },
    );

    const prompt = 'E2E_AUTOMATION_EXISTING_SESSION_PENDING_BRIDGE';
    const automationId = 'e2e-existing-session-pending-bridge';
    const triggerId = 'e2e-existing-session-pending-bridge-schedule';
    const created = AutomationDefinitionDetailSchema.parse(await requestJson<unknown>({
      baseUrl: server.baseUrl,
      token: auth.token,
      path: '/v3/automations',
      method: 'POST',
      body: {
        automationId,
        name: 'Existing-session pending bridge',
        enabled: true,
        triggers: [{
          triggerId,
          trigger: {
            kind: 'schedule',
            enabled: true,
            schedule: {
              kind: 'interval',
              scheduleExpr: null,
              everyMs: 86_400_000,
              timezone: null,
            },
          },
        }],
        executionRecipe: createAutomationWorkflowRecipeFixture({
          templateVersion: 1,
          directory: workspaceDir,
          prompt,
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
          conversation: { kind: 'existing_session', sessionId, machineId },
        }),
        assignments: [{ machineId, enabled: true, priority: 1 }],
      },
    }));
    expect(created.id).toBe(automationId);

    const runNow = AutomationV3RunMutationResponseSchema.parse(await requestJson<unknown>({
      baseUrl: server.baseUrl,
      token: auth.token,
      path: `/v3/automations/${encodeURIComponent(created.id)}/run-now`,
      method: 'POST',
    }));
    expect(runNow.workflowRun).toEqual({ recipeKind: 'workflow-v2', workflowRunId: runNow.run.id });

    await waitForApi(async () => {
      const current = AutomationV3RunDetailSchema.parse(await requestJson<unknown>({
        baseUrl: server.baseUrl,
        token: auth.token,
        path: `/v3/automations/${encodeURIComponent(created.id)}/runs/${encodeURIComponent(runNow.run.id)}`,
      }));
      if (current.state !== 'succeeded' && current.state !== 'failed' && current.state !== 'cancelled') {
        return false;
      }
      return true;
    }, { timeoutMs: 90_000, context: 'Automation Run terminal settlement' });

    const terminal = AutomationV3RunDetailSchema.parse(await requestJson<unknown>({
      baseUrl: server.baseUrl,
      token: auth.token,
      path: `/v3/automations/${encodeURIComponent(created.id)}/runs/${encodeURIComponent(runNow.run.id)}`,
    }));
    expect(terminal).toMatchObject({ state: 'succeeded', errorCode: null });

    const listed = await owner.execute('workflow.run.invocations.list', { runId: runNow.run.id, includeContent: true });
    if (!listed.ok) throw new Error(`Pending bridge Workflow invocations: ${listed.errorCode}`);
    const { invocationDetails } = WorkflowInvocationListResultV1Schema.parse(listed.result);
    const step = invocationDetails?.find((entry) => entry.progress.blockKind === 'step');
    if (!step) throw new Error('Pending bridge Workflow has no step invocation');
    expect(step.progress.execution).toMatchObject({ sessionId });

    await waitForFakeClaudeUserText(
      fakeClaudeLogPath,
      (text) => text.includes(prompt),
      { timeoutMs: 90_000, pollMs: 100 },
    );

    const expectedLocalId = deriveWorkflowSessionInputLocalIdV2({
      purpose: 'invocation', runId: runNow.run.id, invocationRecordId: step.index.id,
    });
    await waitForApi(async () => {
      const messages = await requestJson<SessionMessagesResponse>({
        baseUrl: server.baseUrl,
        token: auth.token,
        path: `/v1/sessions/${encodeURIComponent(sessionId)}/messages?limit=100`,
      });
      return messages.messages.some((message) => message.localId === expectedLocalId);
    }, { timeoutMs: 90_000, context: 'Automation Session input materialization' });

    const messages = await requestJson<SessionMessagesResponse>({
      baseUrl: server.baseUrl,
      token: auth.token,
      path: `/v1/sessions/${encodeURIComponent(sessionId)}/messages?limit=100`,
    });
    const automationInput = messages.messages.find((message) => message.localId === expectedLocalId);
    expect(automationInput).toBeDefined();
    if (!automationInput) throw new Error('Missing Automation Session input');
    expect(automationInput.content).toEqual(
      expect.objectContaining({
        t: 'plain',
        v: expect.objectContaining({
          role: 'user',
          // The stored record contains the Workflow-rendered prompt.
          content: expect.objectContaining({ type: 'text', text: expect.stringContaining(prompt) }),
        }),
      }),
    );
  }, 240_000);
});
