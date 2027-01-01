import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';
import {
  AutomationDefinitionDetailSchema,
  AutomationV3RunListResponseSchema,
  AutomationV3RunMutationResponseSchema,
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol';

import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { readArtifactReturnedV1, readReturnedBodyVersionV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { createCredentialedAccountArtifactStore } from '../../../../apps/cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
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
  idempotencyKey?: string;
}): Promise<T> {
  const hasBody = params.body !== undefined;
  const response = await fetch(`${params.baseUrl}${params.path}`, {
    method: params.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${params.token}`,
      ...buildAccountStoredContentCompatibilityHttpHeadersV1(
        CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
      ),
      ...(params.idempotencyKey ? { 'idempotency-key': params.idempotencyKey } : {}),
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
  it.each([
    { name: 'recovers a queued run through a real daemon after it comes back online', returnsFile: false },
    { name: 'keeps the run-now report after the computer and working copy are gone', returnsFile: true },
  ])('$name', async ({ returnsFile }) => {
    const testDir = run.testDir('automations-offline-recovery');
    const features = {
      HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
      HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
    };
    const database = returnsFile ? await startDatabaseWorkbenchPostgres({ preloadStatistics: false }) : undefined;
    if (database) onTestFinished(() => database.stop());
    const fixture = await startProjectDaemonFixture({
      testDir,
      dbProvider: database ? 'postgres' : 'sqlite',
      ...(returnsFile ? { personActionSurface: 'coreAction' } : {}),
      daemonAuthentication: 'existing-terminal',
      serverEnv: { ...features, ...(database ? { DATABASE_URL: database.homeDatabaseUrl, SERVER_ROLE: 'api' } : {}) },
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
    const prompt = returnsFile ? 'AUTOMATION_V3_STOCK_LIST' : 'AUTOMATION_V3_OFFLINE_RECOVERY';
    const page = '<!doctype html><h1>Stock list</h1>';
    const path = join(machine.workspaceDir, 'stock-list.html');
    const resultRef = { kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path: [] };
    const requestKey = randomUUID();
    const runNow = () => requestJson<unknown>({
      baseUrl: serverBaseUrl, token: owner.auth.token, method: 'POST',
      path: `/v3/automations/${encodeURIComponent(automationId)}/run-now`,
      idempotencyKey: requestKey,
    });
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
                  }, ...(returnsFile ? [{
                    kind: 'finish', id: 'check-report', outcome: 'source_unavailable',
                    onlyWhen: { kind: 'not', condition: { kind: 'exists', value: resultRef } },
                  }] : [])],
                  ...(returnsFile ? { finalOutput: resultRef } : {}),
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

      const { run: queued } = AutomationV3RunMutationResponseSchema.parse(await runNow());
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
        path: `/v3/automations/${encodeURIComponent(automationId)}/runs?limit=20`,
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
    if (!returnsFile) return;

    const history = await owner.execute('workflow.run.invocations.list', { runId: queuedRunId, includeContent: true });
    if (!history.ok) throw new Error(history.errorCode);
    const { invocationDetails } = WorkflowInvocationListResultV1Schema.parse(history.result);
    expect(invocationDetails?.find(row => row.progress.invocationPath.blockId === 'check-report'))
      .toMatchObject({ index: { lifecycle: 'skipped' }, progress: { reason: { code: 'condition_false' } } });
    const reopenedRun = await owner.execute('workflow.run.get', { runId: queuedRunId });
    if (!reopenedRun.ok) throw new Error(reopenedRun.errorCode);
    const { result } = WorkflowRunGetResultV1Schema.parse(reopenedRun.result);
    expect(result).toEqual(expect.stringContaining('Stock list ready\nStock list, version '));
    expect(await readFile(path, 'utf8')).toBe(page);

    const { run: repeated } = AutomationV3RunMutationResponseSchema.parse(await runNow());
    expect(repeated).toMatchObject({ id: queuedRunId, state: 'succeeded' });
    await machine.daemon.stop();
    await rm(path);

    await runWithServerHttpBaseUrl(serverBaseUrl, async () => {
      const store = createCredentialedAccountArtifactStore(owner.credentials);
      const { items } = await store.list();
      const outputs = items.filter(item => {
        const by = readArtifactReturnedV1(item.provenance)?.by;
        return by?.kind === 'workflow_run' && by.id === queuedRunId;
      });
      expect(outputs, 'the completed Workflow kept exactly one returned stock list').toHaveLength(1);
      const output = outputs[0]!;
      const returned = readArtifactReturnedV1(output.provenance)!;
      const bodyVersion = readReturnedBodyVersionV1(returned);
      expect(result).toBe(`Stock list ready\nStock list, version ${bodyVersion} (Artifact ${output.artifactId})`);
      expect(returned.by).toMatchObject({ sessionId: session?.id });
      const opened = await store.readRevisionContent(output.artifactId, { bodyVersion });
      const body = opened?.bytes ?? opened?.artifact.body;
      const mime = opened?.artifact.header.mime;
      if ((typeof body !== 'string' && !(body instanceof Uint8Array)) || typeof mime !== 'string') {
        throw new Error('Kept stock list has no page bytes or MIME');
      }
      const bundle = artifactHtmlBundleFromBodyV1(body, mime, 'stored');
      const entry = bundle.files[bundle.entrypoint]!;
      expect(Buffer.from(entry.contentBase64, 'base64').subarray(0, 15).toString('utf8')).toBe('<!doctype html>');
    });
  }, 600_000);
});
