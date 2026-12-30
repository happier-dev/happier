import { readFile } from 'node:fs/promises';
import fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { SavedDatabaseQueryRevisionContentV1Schema } from '@happier-dev/plugin-sdk/database';
import { compilePluginJsonSchema } from '@happier-dev/plugin-sdk/manifest';
import { encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { normalizePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1 } from '../../../../../packages/plugins/database-workbench/src/actionIdsSavedQueries';
import { listSavedDatabaseQueriesAction, savedDatabaseQueries } from '../../../../../packages/plugins/database-workbench/src/savedQueries';
import { databaseAccountStorageAccess } from '../../../../../packages/plugins/database-workbench/src/storageAccess';
import { definePlugin, PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1, type DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';

import type { WorkflowPaidWorkSourceV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { projectPluginResourceRequesterContext } from '@/plugins/runtime/invocation/services/resourceRequesterContext';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { abortAutomationRunForAuthoritativeCancellation } from '@/daemon/automation/automationRunCancellation';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createCommittedContributedActionInvoker, listRuntimeContributedActionDefinitions } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createAuthoredAdmittedPluginRuntimeFixture, requireDaemonEntrypoint } from '@/plugins/testkit/admittedRuntime';
import { readBundledPluginAvailabilityHttpFixture } from '@/plugins/testkit/bundledPluginAvailabilityHttpFixture';
import { ANALYTICS_VIEW_ACTION_IDS } from '../../../../../packages/plugins/analytics-views/src/actionIds';
import { plugin as analyticsViewsPlugin } from '../../../../../packages/plugins/analytics-views/src/manifest';
import { bigQueryEngine } from '../../../../../packages/plugins/database-bigquery/src/connection';
import { createDatabaseActions } from '../../../../../packages/plugins/database-workbench/src/actions';
import { createDatabaseRuntime } from '../../../../../packages/plugins/database-workbench/src/runtime';
import { savedQueryInputTypes, savedQueryOptionResources } from '../../../../../packages/plugins/database-workbench/src/savedCatalogue';
import * as persistence from '@/persistence';
import { createCliActionExecutor } from './createCliActionExecutor';
import { registerAccountHomeHttp } from './widgetApproval.testkit';

it.each(['Statement', 'View', 'Board'] as const)('returns the provider receipt for a committed Workflow %s after Stop cancels its first results read', async (entry) => {
  const ownerAccountId = 'sql-requester';
  const machineId = 'sql-machine';
  const installationId = 'sql-installation';
  const serverId = 'srv_sql_fixture';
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
  const plugin = definePlugin({ id: 'happier.database', version: '1.0.0', entrypoints: { daemon: './daemon.mjs' },
    hostAccess: databaseAccountStorageAccess,
    accountCollections: { [savedDatabaseQueries.id]: savedDatabaseQueries },
    actions: { [localId]: action, [SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1]: listSavedDatabaseQueriesAction },
    inputTypes: savedQueryInputTypes, resources: savedQueryOptionResources });
  const settings = normalizeActionsSettingsV1(undefined);
  const savedQuery = { ownerAccountId, rowId: 'approved-query', revision: 1 };
  const contribution = plugin.manifest.contributes.accountCollections?.find(value => value.id === savedDatabaseQueries.id);
  if (!contribution) throw new Error('The saved query must have a Collection declaration');
  const contract = normalizePluginAccountCollectionContractV1({ pluginId: plugin.manifest.id, contribution });
  const retained = encodePluginCollectionLogicalValueV1({
    contract, isValidLogicalValue: compilePluginJsonSchema(contract.schema), encryptionMode: 'plain',
    material: null, writePolicy: null, randomBytes: length => new Uint8Array(length),
    value: { rowId: savedQuery.rowId, connectionOwnerAccountId: ownerAccountId, connectionId: connectionRef.connectionId,
      body: SavedDatabaseQueryRevisionContentV1Schema.parse({ ...savedQuery, queryId: 'approved', label: 'Approved query',
        connectionRef, sql: 'SELECT 42', parameters: [], visibility: 'private' }), events: [] },
  });
  if (retained.status !== 'encoded') throw new Error('The saved query could not be stored');
  const storedRow = { rowId: retained.rowId, revision: 1, content: retained.content, projection: retained.projection };
  const statementInput = { operation: 'statement.run', mode: 'read', savedQuery, parameters: [] };
  const viewRead = { action: { pluginId: analyticsViewsPlugin.manifest.id, localId: ANALYTICS_VIEW_ACTION_IDS.read }, input: {
    definition: { title: 'Saved View', source: { kind: 'database-query', savedQuery }, presentation: { kind: 'table' } },
  } satisfies JsonValue };
  // A Board digest reads its Widgets through their Resources, which read the View.
  const widget = definePlugin({ id: 'acme.board-widget', version: '1.0.0', entrypoints: { daemon: './daemon.mjs' }, resources: {
    view: { source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'surface', runtime: {
      async read({ readAction, signal }) {
        const outcome = await readAction(viewRead.action, viewRead.input, { signal });
        if (!outcome.ok) throw new PluginError({ code: outcome.errorCode });
        return JSON.stringify(outcome.result);
      },
      observe: () => ({ dispose() {} }),
    } },
  } });
  // Runtime admission checks the packaged files the real manifest declares.
  const viewAssets = Object.fromEntries(await Promise.all((analyticsViewsPlugin.manifest.contributes.resources ?? []).flatMap(
    resource => 'path' in resource && typeof resource.path === 'string' ? [resource.path] : [],
  ).map(async path => [path, await readFile(new URL(`../../../../../packages/plugins/analytics-views/${path}`, import.meta.url), 'utf8')] as const)));
  const token = `fixture.${Buffer.from(JSON.stringify({ sub: ownerAccountId })).toString('base64url')}.fixture`;
  const home = fastify();
  registerAccountHomeHttp(home, { accountId: ownerAccountId, serverId });
  home.all('/*', async (request, reply) => {
    const availability = readBundledPluginAvailabilityHttpFixture(request.url, request.body);
    if (availability !== undefined) {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      return reply.send(availability);
    }
    return reply.code(503).send({ error: 'unsupported_fixture_transport' });
  });
  const origin = 'http://workflow-plugin-stop.test';
  const restoreTransport = installAxiosFastifyAdapter({ app: home, origin });
  const signIn = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({ token, encryption: null });
  const fixture = await runWithServerHttpBaseUrl(origin, () => createAuthoredAdmittedPluginRuntimeFixture({ plugins: [{ manifest: plugin.manifest, replaceExisting: true,
    files: { 'daemon.mjs': 'export function activate() {}' }, instantiateCommittedModule: () => ({ activate: plugin.activate }) },
    ...(entry === 'Board' ? [{ manifest: widget.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
      instantiateCommittedModule: () => ({ activate: widget.activate }) }] : []),
    ...(entry !== 'Statement' ? [{ manifest: analyticsViewsPlugin.manifest, replaceExisting: true,
      files: { ...viewAssets, [requireDaemonEntrypoint(analyticsViewsPlugin.manifest)]: 'export function activate() {}' },
      instantiateCommittedModule: () => ({ activate: analyticsViewsPlugin.activate }) }] : [])],
    runtimeOptions: { resolveCurrentMachineId: () => machineId,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId, serverIdentityId: serverId }),
      accountStorageDependencies: {
        readCredentials: async () => ({ token, encryption: null }),
        resolveBaseUrl: () => origin,
        resolveAccountScopeKey: () => ownerAccountId,
        isCurrentAccount: () => true,
        resolveAccountEncryptionCurrentness: async () => ({ mode: 'plain', version: 1, updatedAt: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null }),
        http: {
          async get(url) { throw new Error(`Unexpected fixture Account Data GET: ${url}`); },
          async post(url, _body, config) {
            expect(config.headers).toMatchObject({ Authorization: `Bearer ${token}` });
            if (url.endsWith('/v1/plugins/data/query')) return { status: 200, data: { rows: [storedRow], changeCursor: 1 } };
            if (url.endsWith('/claim')) return { status: 200, data: {} };
            throw new Error(`Unexpected fixture Account Data POST: ${url}`);
          },
        },
      },
    },
  })).catch(async (error) => {
    signIn.mockRestore();
    restoreTransport();
    await home.close();
    throw error;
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
    const executor = createCliActionExecutor({ token, sessionId: 'cli-global', mode: 'plain', ctx: null,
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
    const input = entry === 'Statement' ? { action: { pluginId: plugin.manifest.id, localId }, input: statementInput } : viewRead;
    const stoppedBeforeAdmission = new AbortController();
    abortAutomationRunForAuthoritativeCancellation(stoppedBeforeAdmission);
    const refused = await runWithServerHttpBaseUrl(origin, () => executor.prepare(ACTION_INVOKE_ACTION_ID_V1, input,
      { ...context, signal: stoppedBeforeAdmission.signal }));
    const refusedOutcome = refused.kind === 'ready'
      ? await runWithServerHttpBaseUrl(origin, () => refused.invocation.run())
      : refused.result;
    expect(refusedOutcome).toMatchObject({ ok: false, errorCode: 'cancelled' });
    expect(submissions).toBe(0);
    expect(cancelledJobs).toEqual([]);

    const receipts: Promise<WorkflowPaidWorkSourceV1 | undefined>[] = [];
    const start = async () => {
      if (entry === 'Board') {
        const digest = { ...context, retainBoardDigestSourceUsage: (usage: typeof receipts[number]) => { receipts.push(usage); } };
        const read = await fixture.registry.readUiResource!({ requesterAccountId: ownerAccountId,
          requesterContext: projectPluginResourceRequesterContext(digest, digest),
          callerPluginId: widget.manifest.id, resourceId: 'view',
          expectedCallerOccurrenceId: fixture.registry.readPluginOccurrenceId!(widget.manifest.id)!,
          context: { kind: 'surface', mountInstanceKey: 'reports.board.digest:fixture', launchInput: {} }, signal: stop.signal });
        return { ok: true as const, result: read };
      }
      const prepared = await executor.prepare(ACTION_INVOKE_ACTION_ID_V1, input, context);
      expect(prepared.kind).toBe('ready');
      if (prepared.kind !== 'ready') throw new Error('The Workflow Action must be prepared');
      return await prepared.invocation.run();
    };
    const pending = runWithServerHttpBaseUrl(origin, start);
    const acceptedJob = await Promise.race([reachedFirstResults.promise,
      pending.then(result => { throw new Error(`Action settled before first results: ${JSON.stringify(result)}`); })]);
    abortAutomationRunForAuthoritativeCancellation(stop);
    await providerCancelArrived.promise;
    finishProviderCancel.resolve();
    if (entry === 'Board') {
      await expect(pending).rejects.toMatchObject({ code: 'plugin_resource_aborted' });
      expect(await Promise.all(receipts)).toEqual([expect.objectContaining({ id: `bigquery:${acceptedJob}`,
        cursor: expect.any(String), statementInput })]);
    } else {
      const settled = await pending;
      expect(settled, JSON.stringify(settled)).toMatchObject({ ok: true, result: { ok: false, status: 'cancelled', code: 'database_cancelled',
        cost: { billingPending: { id: `bigquery:${acceptedJob}`, cursor: expect.any(String) } },
        ...(entry === 'View' ? { sourceBillingOperand: statementInput } : {}) } });
    }
    expect(submissions).toBe(1);
    expect(cancelledJobs).toEqual([acceptedJob]);
  } finally {
    abortAutomationRunForAuthoritativeCancellation(stop);
    finishProviderCancel.resolve();
    await fixture.dispose();
    network.mockRestore();
    signIn.mockRestore();
    restoreTransport();
    await home.close();
  }
});
