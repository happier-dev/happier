import { expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, type DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';

import { abortAutomationRunForAuthoritativeCancellation } from '@/daemon/automation/automationRunCancellation';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createCommittedContributedActionInvoker, listRuntimeContributedActionDefinitions } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { bigQueryEngine } from '../../../../../packages/plugins/database-bigquery/src/connection';
import { createDatabaseActions } from '../../../../../packages/plugins/database-workbench/src/actions';
import { createDatabaseRuntime } from '../../../../../packages/plugins/database-workbench/src/runtime';
import { createCliActionExecutor } from './createCliActionExecutor';

it('returns the provider receipt for a committed Workflow Action after Stop cancels its first results read', async () => {
  const ownerAccountId = 'sql-requester';
  const machineId = 'sql-machine';
  const installationId = 'sql-installation';
  const serverId = 'sql-home';
  const connectionRef = { ownerAccountId, connectionId: 'approved-connection' };
  const descriptor: DatabaseDescriptorV1 = { label: 'Fixture data', engine: 'bigquery', origin: { label: 'Fixture' },
    target: { kind: 'connection', ...connectionRef }, capabilities: bigQueryEngine.declaration.capabilities,
    placement: { accountId: ownerAccountId, serverId, machineId, installationId } };
  const native = bigQueryEngine.runtime;
  const runtime = createDatabaseRuntime({
    async admit() { throw new Error('The saved query does not use a held Console demand'); },
    async resolveSavedStatement() { return { connectionRef, statement: { sql: 'SELECT 42', parameters: [] }, status: 'verified' }; },
    async resolve({ access, context }) {
      const connection = await native.open({ connectionString: 'bigquery://fixture-token@sql-fixture?location=EU',
        access, signal: context.signal });
      return { descriptor, connection: { engine: descriptor.engine,
        execute: (operation, signal) => native.execute(connection, operation, signal), close: () => native.close(connection) } };
    },
  });
  const localId = databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1);
  const action = createDatabaseActions(runtime)[localId];
  if (!action) throw new Error('The Statement Action must have a registration');
  const plugin = definePlugin({ id: 'happier.database', version: '1.0.0', entrypoints: { daemon: './daemon.mjs' }, actions: { [localId]: action } });
  const settings = normalizeActionsSettingsV1(undefined);
  const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: plugin.manifest,
    files: { 'daemon.mjs': 'export function activate() {}' }, instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
    runtimeOptions: { resolveCurrentMachineId: () => machineId,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: serverId }),
      scopedActionRuntime: { credentials: null, actionsSettingsProvider: { getActionsSettings: () => settings } } },
  });
  const reachedFirstResults = Promise.withResolvers<string>();
  const providerCancelArrived = Promise.withResolvers<void>();
  const finishProviderCancel = Promise.withResolvers<void>();
  const stop = new AbortController();
  let submissions = 0;
  const cancelledJobs: string[] = [];
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async (raw, request) => {
    const url = new URL(String(raw));
    expect(url.origin).toBe('https://bigquery.googleapis.com');
    expect(new Headers(request?.headers).get('authorization')).toBe('Bearer fixture-token');
    if (url.pathname.endsWith('/jobs') && request?.method === 'POST') {
      const payload = JSON.parse(String(request.body));
      if (payload.configuration.dryRun) return Response.json({ statistics: { query: {
        statementType: 'SELECT', totalBytesProcessed: '17179869184', totalBytesProcessedAccuracy: 'PRECISE',
      } } });
      submissions++;
      return Response.json({ jobReference: payload.jobReference });
    }
    if (url.pathname.endsWith('/cancel') && request?.method === 'POST') {
      const job = url.pathname.split('/').at(-2)!;
      cancelledJobs.push(job);
      providerCancelArrived.resolve();
      await finishProviderCancel.promise;
      return Response.json({ job: { jobReference: { projectId: 'sql-fixture', jobId: job, location: 'EU' } } });
    }
    expect(url.pathname).toContain('/queries/');
    const signal = request?.signal;
    if (!signal) throw new Error('First results must receive the invocation cancellation');
    return new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      reachedFirstResults.resolve(url.pathname.split('/').at(-1)!);
    });
  });
  try {
    const executor = createCliActionExecutor({ token: 'fixture-token', sessionId: 'cli-global', mode: 'plain', ctx: null,
      pluginActionExecutionOwner: 'current_process', accountPluginActions: true,
      actionsSettingsProvider: { getActionsSettings: () => settings },
      listContributedActionDefinitions: selection => listRuntimeContributedActionDefinitions(fixture.registry, selection),
      invokeContributedAction: createCommittedContributedActionInvoker({ acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry() }),
    });
    const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'schedule', triggerId: 'sql-schedule',
      triggerRevision: 1, occurredAt: 1, occurrenceKey: 'A'.repeat(43), evidence: { scheduledFor: 1 } });
    const context = { ...buildWorkflowActionContext({
      runId: 'sql-run', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' },
      source: { kind: 'automation', automationId: 'sql-automation' }, automationCause: cause, signal: stop.signal,
    }), serverId, serverIdentityId: serverId, runtimeAccountId: ownerAccountId };
    const prepared = await executor.prepare(ACTION_INVOKE_ACTION_ID_V1, { action: { pluginId: plugin.manifest.id, localId }, input: {
      operation: 'statement.run', mode: 'read', savedQuery: { ownerAccountId, rowId: 'approved-query', revision: 1 }, parameters: [],
    } }, context);
    expect(prepared.kind).toBe('ready');
    if (prepared.kind !== 'ready') throw new Error('The Workflow Action must be prepared');
    const pending = prepared.invocation.run();
    const acceptedJob = await Promise.race([reachedFirstResults.promise,
      pending.then(result => { throw new Error(`Action settled before first results: ${result.ok ? 'ok' : result.errorCode}`); })]);
    abortAutomationRunForAuthoritativeCancellation(stop);
    await providerCancelArrived.promise;
    finishProviderCancel.resolve();
    expect(await pending).toMatchObject({ ok: true, result: { ok: false, status: 'cancelled', code: 'database_cancelled',
      cost: { billingPending: { id: `bigquery:${acceptedJob}`, cursor: expect.any(String) } } } });
    expect(submissions).toBe(1);
    expect(cancelledJobs).toEqual([acceptedJob]);
  } finally {
    abortAutomationRunForAuthoritativeCancellation(stop);
    finishProviderCancel.resolve();
    await fixture.dispose();
    network.mockRestore();
  }
});
