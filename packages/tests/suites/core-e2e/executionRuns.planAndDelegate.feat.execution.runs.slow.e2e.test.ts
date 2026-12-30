import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import {
  ExecutionRunGetResponseSchema,
  ExecutionRunStartResponseSchema,
  ExecutionRunWaitResultSchema,
} from '@happier-dev/protocol';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { fakeClaudeFixturePath } from '../../src/testkit/fakeClaude';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: execution runs (plan/delegate) produce structured meta', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;

  afterAll(async () => {
    await daemon?.stop().catch(() => {});
    await server?.stop();
  }, 60_000);

  async function runStructuredExecutionIntent(params: {
    intent: 'plan' | 'delegate';
    expectedKind: 'plan_output.v1' | 'delegate_output.v1';
  }): Promise<void> {
    let ui: Awaited<ReturnType<typeof connectUiPersonActionClient>> | null = null;
    let localServer: StartedServer | null = null;
    let localDaemon: StartedDaemon | null = null;
    const testDir = run.testDir(`execution-runs-plan-delegate-${randomUUID()}`);
    try {
      localServer = await startServerLight({ testDir });
      server = localServer;
      const serverBaseUrl = localServer.baseUrl;
      const auth = await createTestAuth(serverBaseUrl);

      const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
      const workspaceDir = resolve(join(testDir, 'workspace'));
      await mkdir(daemonHomeDir, { recursive: true });
      await mkdir(workspaceDir, { recursive: true });

      await seedCliAuthForTestAccount({ cliHome: daemonHomeDir, serverUrl: serverBaseUrl, auth, mode: 'legacy' });

      const fakeClaudePath = fakeClaudeFixturePath();
      const fakeClaudeLog = resolve(join(testDir, 'fake-claude.jsonl'));

      localDaemon = await startTestDaemon({
        testDir,
        happyHomeDir: daemonHomeDir,
        env: {
          ...process.env,
          CI: '1',
          HAPPIER_VARIANT: 'dev',
          HAPPIER_DISABLE_CAFFEINATE: '1',
          HAPPIER_HOME_DIR: daemonHomeDir,
          HAPPIER_SERVER_URL: serverBaseUrl,
          HAPPIER_WEBAPP_URL: serverBaseUrl,
          HAPPIER_CLAUDE_PATH: fakeClaudePath,
          HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLog,
        },
      });
      daemon = localDaemon;
      const { controlToken } = localDaemon.state;
      const actions = await connectUiPersonActionClient({ serverUrl: serverBaseUrl, accountSecret: auth.accountSigningSeed });
      ui = actions;

      const spawnSession = async (scenario: 'plan-json' | 'delegate-json'): Promise<string> => {
        const spawnRes = await daemonControlPostJson<{ success: boolean; sessionId?: string }>({
          port: localDaemon!.state.httpPort,
          path: '/spawn-session',
          controlToken,
          body: {
            directory: workspaceDir,
            terminal: { mode: 'plain' },
            environmentVariables: {
              HAPPIER_HOME_DIR: daemonHomeDir,
              HAPPIER_SERVER_URL: serverBaseUrl,
              HAPPIER_WEBAPP_URL: serverBaseUrl,
              HAPPIER_VARIANT: 'dev',
              HAPPIER_DISABLE_CAFFEINATE: '1',
              HAPPIER_CLAUDE_PATH: fakeClaudePath,
              HAPPIER_E2E_FAKE_CLAUDE_LOG: fakeClaudeLog,
              HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: scenario,
            },
          },
        });
        expect(spawnRes.status).toBe(200);
        expect(spawnRes.data.success).toBe(true);
        const sessionId = spawnRes.data.sessionId;
        expect(typeof sessionId).toBe('string');
        if (typeof sessionId !== 'string' || sessionId.length === 0) throw new Error('Missing sessionId from daemon spawn-session');
        return sessionId;
      };

      const runIntentAndAssertStructured = async (params: {
        sessionId: string;
        intent: 'plan' | 'delegate';
        expectedKind: 'plan_output.v1' | 'delegate_output.v1';
      }): Promise<void> => {
        const { sessionId } = params;
        const execute = async (
          actionId: 'execution.run.start' | 'execution.run.wait' | 'execution.run.get',
          input: unknown,
        ) => {
          const outcome = await actions.execute(actionId, input, { defaultSessionId: sessionId });
          if (!outcome.ok) throw new Error(`${actionId} refused: ${outcome.errorCode}`);
          return outcome.result;
        };
        const { runId } = ExecutionRunStartResponseSchema.parse(await execute('execution.run.start', {
          sessionId,
          intent: params.intent,
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
          instructions: `Run ${params.intent}.`,
          permissionMode: 'read_only',
          retentionPolicy: 'ephemeral',
          runClass: 'bounded',
          ioMode: 'request_response',
        }));
        const settled = ExecutionRunWaitResultSchema.parse(await execute('execution.run.wait', {
          sessionId, runId, condition: 'terminal', timeoutSeconds: 60,
        }));
        expect(settled).toMatchObject({ ok: true, status: 'succeeded' });

        const finished = ExecutionRunGetResponseSchema.parse(await execute('execution.run.get', {
          sessionId, runId, includeStructured: true,
        }));
        expect(finished.run.status).toBe('succeeded');
        expect(finished.structuredMeta?.kind).toBe(params.expectedKind);
      };

      const sessionId = await spawnSession(`${params.intent}-json`);
      await runIntentAndAssertStructured({
        sessionId,
        intent: params.intent,
        expectedKind: params.expectedKind,
      });
    } finally {
      await ui?.close();
      await localDaemon?.stop().catch(() => {});
      await localServer?.stop().catch(() => {});
      if (daemon === localDaemon) daemon = null;
      if (server === localServer) server = null;
    }
  }

  it('runs plan intent end-to-end with fake Claude JSON outputs', async () => {
    await runStructuredExecutionIntent({ intent: 'plan', expectedKind: 'plan_output.v1' });
  }, 360_000);

  it('runs delegate intent end-to-end with fake Claude JSON outputs', async () => {
    await runStructuredExecutionIntent({ intent: 'delegate', expectedKind: 'delegate_output.v1' });
  }, 360_000);
});
