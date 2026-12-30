import { afterEach, describe, expect, it } from 'vitest';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  AutomationDefinitionDetailSchema,
  AutomationV3RunListResponseSchema,
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
  type AutomationV3RunListItem,
} from '@happier-dev/protocol';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { WorkflowInvocationListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';

import { createAutomationWorkflowRecipeFixture } from '../../../../apps/server/sources/testkit/automationWorkflowRecipe';
import { createRunDirs } from '../../src/testkit/runDir';
import { createTestAuth } from '../../src/testkit/auth';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { fakeClaudeFixturePath, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'core' });

function requirePollResult<T>(value: T | null, message: string): T {
  if (value === null) {
    throw new Error(message);
  }
  return value;
}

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

describe('core e2e: schedule trigger fan-out through the loaded server and daemon', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;

  afterEach(async () => {
    await daemon?.stop().catch(() => {});
    daemon = null;
    await server?.stop().catch(() => {});
    server = null;
  });

  it('fires two authored schedule triggers independently and executes each through the daemon into Session custody', async () => {
    const testDir = run.testDir('automations-schedule-triggers-daemon-custody');
    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
      },
    });
    const auth = await createTestAuth(server.baseUrl);

    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const workspaceDir = resolve(join(testDir, 'workspace'));
    await mkdir(daemonHomeDir, { recursive: true });
    await mkdir(workspaceDir, { recursive: true });

    const daemonAuth = await seedCliAuthForTestAccount({
      cliHome: daemonHomeDir,
      serverUrl: server.baseUrl,
      auth,
      mode: 'tokenOnly',
    });
    const fakeClaudePath = fakeClaudeFixturePath();
    const fakeClaudeLogPath = resolve(join(testDir, 'fake-claude.jsonl'));

    daemon = await startTestDaemon({
      testDir,
      happyHomeDir: daemonHomeDir,
      // Materialize an isolated snapshot from the canonical dist built for
      // this moving-byte run. The shared snapshot may belong to another
      // concurrently moving lane and is intentionally not overwritten here.
      snapshotDir: resolve(join(testDir, 'cli-dist')),
      env: {
        ...process.env,
        CI: '1',
        HAPPIER_VARIANT: 'dev',
        HAPPIER_DISABLE_CAFFEINATE: '1',
        HAPPIER_HOME_DIR: daemonHomeDir,
        HAPPIER_SERVER_URL: server.baseUrl,
        HAPPIER_WEBAPP_URL: server.baseUrl,
        HAPPIER_CLAUDE_PATH: fakeClaudePath,
        HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLogPath,
        HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
        HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
        HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
      },
    });

    await waitFor(async () => {
      const response = await requestJson<{ machine: { id: string } }>({
        baseUrl: server!.baseUrl,
        token: auth.token,
        path: `/v1/machines/${encodeURIComponent(daemonAuth.machineId)}`,
      });
      return response.machine.id === daemonAuth.machineId;
    }, { timeoutMs: 60_000, intervalMs: 100, context: 'Automation daemon machine registration' });

    // One Automation, three authored schedule triggers: two independently
    // enabled intervals and one disabled sibling that must never fire.
    const prompt = 'E2E_SCHEDULE_TRIGGER_FANOUT_PROMPT';
    const fastTriggerId = 'e2e-schedule-fanout-fast';
    const slowTriggerId = 'e2e-schedule-fanout-slow';
    const disabledTriggerId = 'e2e-schedule-fanout-disabled';
    const automationId = 'e2e-schedule-trigger-fanout';
    const created = AutomationDefinitionDetailSchema.parse(await requestJson<unknown>({
      baseUrl: server.baseUrl,
      token: auth.token,
      path: '/v3/automations',
      method: 'POST',
      body: {
        automationId,
        name: 'Schedule trigger fan-out',
        enabled: true,
        triggers: [
          {
            triggerId: fastTriggerId,
            trigger: {
              kind: 'schedule',
              enabled: true,
              schedule: { kind: 'interval', scheduleExpr: null, everyMs: 10_000, timezone: null },
            },
          },
          {
            triggerId: slowTriggerId,
            trigger: {
              kind: 'schedule',
              enabled: true,
              schedule: { kind: 'interval', scheduleExpr: null, everyMs: 12_000, timezone: null },
            },
          },
          {
            triggerId: disabledTriggerId,
            trigger: {
              kind: 'schedule',
              enabled: false,
              schedule: { kind: 'interval', scheduleExpr: null, everyMs: 10_000, timezone: null },
            },
          },
        ],
        executionRecipe: createAutomationWorkflowRecipeFixture({
          templateVersion: 1,
          directory: workspaceDir,
          prompt,
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        }),
        assignments: [{ machineId: daemonAuth.machineId, enabled: true, priority: 1 }],
      },
    }));
    expect(created.id).toBe(automationId);
    expect(created.triggers.map((trigger) => trigger.id).sort()).toEqual(
      [fastTriggerId, slowTriggerId, disabledTriggerId].sort(),
    );

    // The loaded server's own schedule worker admits each due trigger; the
    // loaded daemon claims each Run and the Workflow target gives each Run
    // its own produced Session.
    type SettledRuns = Readonly<{ fast: AutomationV3RunListItem; slow: AutomationV3RunListItem }>;
    let settled: SettledRuns | null = null;
    const byRunId = (a: AutomationV3RunListItem, b: AutomationV3RunListItem): number =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    await waitFor(async () => {
      const page = AutomationV3RunListResponseSchema.parse(await requestJson<unknown>({
        baseUrl: server!.baseUrl,
        token: auth.token,
        path: `/v3/automations/${encodeURIComponent(automationId)}/runs?limit=50`,
      }));
      // Explicit succeeded rows selected by stable Run identity, never the
      // API-order row that a newer queued occurrence could overwrite.
      const fast = page.runs
        .filter((runItem) => runItem.triggerId === fastTriggerId && runItem.state === 'succeeded')
        .sort(byRunId)[0];
      const slow = page.runs
        .filter((runItem) => runItem.triggerId === slowTriggerId && runItem.state === 'succeeded')
        .sort(byRunId)[0];
      if (
        fast === undefined
        || slow === undefined
        || fast.id === slow.id
      ) {
        return false;
      }
      // Recurring intervals: pause promptly inside the detection pass so
      // later occurrences cannot race the custody assertions below.
      AutomationDefinitionDetailSchema.parse(await requestJson<unknown>({
        baseUrl: server!.baseUrl,
        token: auth.token,
        path: `/v3/automations/${encodeURIComponent(automationId)}/pause`,
        method: 'POST',
      }));
      settled = { fast, slow };
      return true;
    }, { timeoutMs: 180_000, intervalMs: 250, context: 'Both schedule trigger Runs settled' });

    expect(settled).not.toBeNull();
    const { fast: fastRun, slow: slowRun } = requirePollResult<SettledRuns>(
      settled,
      'Schedule trigger Runs did not settle',
    );
    expect(fastRun.id).not.toBe(slowRun.id);
    for (const [runItem, expectedTriggerId] of [
      [fastRun, fastTriggerId],
      [slowRun, slowTriggerId],
    ] as const) {
      expect(runItem.triggerId).toBe(expectedTriggerId);
      expect(runItem.cause).toMatchObject({
        kind: 'trigger',
        triggerId: expectedTriggerId,
        triggerKind: 'schedule',
      });
      expect(runItem.errorCode).toBeNull();
    }

    // The disabled sibling admitted nothing, and both enabled triggers own
    // the succeeded Runs selected above. Overfired extra occurrences after
    // the pause decision are deliberately not asserted either way.
    const finalPage = AutomationV3RunListResponseSchema.parse(await requestJson<unknown>({
      baseUrl: server.baseUrl,
      token: auth.token,
      path: `/v3/automations/${encodeURIComponent(automationId)}/runs?limit=50`,
    }));
    expect(finalPage.runs.every((runItem) => runItem.triggerId !== disabledTriggerId)).toBe(true);
    expect(finalPage.runs.some((runItem) => runItem.id === fastRun.id && runItem.state === 'succeeded')).toBe(true);
    expect(finalPage.runs.some((runItem) => runItem.id === slowRun.id && runItem.state === 'succeeded')).toBe(true);

    // Result custody: each Run's deterministic input reached its produced
    // Session under that Run's identity. The fake-agent log is supplemental
    // execution evidence; the per-Run custody assertions below are decisive.
    await waitForFakeClaudeUserText(
      fakeClaudeLogPath,
      (text) => text.includes(prompt),
      { timeoutMs: 90_000, pollMs: 100 },
    );
    const readAction = async (actionId: 'workflow.run.invocations.list' | 'session.transcript.get', input: unknown, label: string) => {
      const result = await runCliJson({
        testDir, cliHomeDir: daemonHomeDir, serverUrl: server!.baseUrl, webappUrl: server!.baseUrl,
        env: process.env, launchOptions: { skipSharedDepsBuild: true }, label, acceptedExitCodes: [1],
        args: ['actions', 'invoke', actionId, '--server-id', daemonAuth.serverId,
          '--json', '--input-json', JSON.stringify(input)],
      });
      if (!result.ok) throw new Error(`Automation fixture could not read ${actionId}`);
      return result.data;
    };
    const sessionIds = new Set<string>();
    for (const runItem of [fastRun, slowRun]) {
      const steps = WorkflowInvocationListResultV1Schema.parse(await readAction(
        'workflow.run.invocations.list', { runId: runItem.id, includeContent: true }, `schedule-trigger-steps-${runItem.id}`,
      )).invocationDetails;
      const execution = steps?.find(row => row.progress.blockKind === 'step')?.progress.execution;
      if (execution?.kind !== 'session' && execution?.kind !== 'session_ready') {
        throw new Error(`Missing produced Session for Automation Run ${runItem.id}`);
      }
      sessionIds.add(execution.sessionId);

      const transcript = SessionTranscriptGetSemanticSuccessSchema.parse(await readAction(
        'session.transcript.get', { sessionId: execution.sessionId, roles: ['user'] }, `schedule-trigger-transcript-${runItem.id}`,
      ));
      expect(transcript.items.filter(item => item.role === 'user' && item.text?.includes(prompt))).toHaveLength(1);
    }
    expect(sessionIds.size).toBe(2);
  }, 600_000);
});
