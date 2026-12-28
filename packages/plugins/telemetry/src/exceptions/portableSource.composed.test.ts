import { createHash } from 'node:crypto';
import {
  databaseActionLocalIdV1,
  TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1,
  TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1,
  TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1,
  TELEMETRY_METRICS_READ_ACTION_ID_V1,
} from '@happier-dev/database-protocol';
import { PluginError, type JsonValue, type PluginServices } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/events';
import type { DaemonDatabaseService } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { resolveDeploymentTelemetryCapabilitiesV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { TriageGetResultV1Schema, TriageListInstancesResultV1Schema, TriageScanResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { expect, it, vi } from 'vitest';

import { activate, PLUGIN_MANIFEST } from '../manifest.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';
import { runTelemetryCollector } from '../telemetry/runner.js';
import { readExceptionIssueWriter } from './collectorIssues.js';
import type { ExceptionIssueRow } from './issueWriter.js';
import { activate as activateAccount } from './accountRuntime.js';
import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1, type ExceptionIssueRecord } from './issueRecord.js';
import { exceptionLocalRefV1, TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1, TELEMETRY_EXCEPTION_SOURCE_V1 } from './source.js';

it('retains explicit personal issue sharing in the portable runtime without using a reader Machine', async () => {
  const source = PLUGIN_MANIFEST.contributes.targetedPluginContributions.find(
    contribution => contribution.id === TELEMETRY_EXCEPTION_SOURCE_V1.localId,
  );
  const { listInstances, scan, get } = source?.operations ?? {};
  if (!listInstances || !scan || !get) throw new Error('Expected the declared Triage source Actions');
  for (const actionId of [scan, get, listInstances]) {
    expect(PLUGIN_MANIFEST.contributes.actions.find(action => action.id === actionId)?.execution.target, actionId)
      .toBe('account');
  }

  const collectionDefinition = {
    definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1,
    pluginId: PLUGIN_MANIFEST.id,
  };
  const member = createInMemoryAccountCollection(collectionDefinition).collection;
  const owner = createInMemoryAccountCollection(collectionDefinition);
  const nativeEnvironment = 'production';
  const shared = {
    rowId: 'shared-issue',
    ownerAccountId: 'owner-account',
    revision: 1,
    access: 'view' as const,
    value: {
      id: 'shared-issue', environmentId: '', fingerprint: 'collector-only',
      title: 'Test exception', status: 'resolved', serviceName: 'api', count: 1, firstSeenAtMs: 1, lastSeenAtMs: 1,
      asOfMs: 1, createdAtMs: 1, updatedAtMs: 1,
      resolution: { atMs: 2, version: 'v2', priorVersions: ['v1'] },
    } satisfies ExceptionIssueRecord,
  };
  owner.control.seed(shared.value);
  let granted = true;
  const memberCollection: typeof member = {
    ...member,
    sharing: {
      ...member.sharing,
      async sharedWithMe() { return { rows: granted ? [shared] : [] }; },
      async get({ rowId, ownerAccountId }) {
        if (granted && shared.rowId === rowId && shared.ownerAccountId === ownerAccountId) return shared;
        throw new PluginError({ code: 'collection_unavailable' });
      },
    },
  };
  // The fixture models this plugin's only Collection at the authenticated storage boundary.
  const accountStorage = (collection: typeof member) =>
    ({ account: { collection: () => collection } }) as unknown as PluginServices['storage'];
  const unexpectedAction = async () => { throw new Error('Unexpected transport operation'); };
  const execute = async (action: string | { pluginId: string; localId: string }) => {
    if (action === 'deployments.environments.list') return { ok: true, items: [], nextCursor: null };
    return unexpectedAction();
  };
  const actions = {
    execute: execute as ActionsService['execute'], observe: unexpectedAction, executeWithExecutionOrigin: unexpectedAction,
    executeAdmittedTargetedOperation: unexpectedAction, observeAdmittedTargetedOperation: unexpectedAction,
    executeAdmittedTargetedOperationWithExecutionOrigin: unexpectedAction,
  } satisfies ActionsService;
  const runtime = await createPluginTestkit({
    manifest: PLUGIN_MANIFEST, module: { activate, activateAccount },
    services: { storage: accountStorage(memberCollection), actions },
  });
  try {
    const { sourceInstanceId, draft } = TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1.accountDataInstance!;
    const instance = { v: 1, instance: { source: TELEMETRY_EXCEPTION_SOURCE_V1, sourceInstanceId },
      localInstanceKey: draft.localInstanceKey, configuration: draft.configuration, binding: draft.binding } as const;
    const options = { surface: 'plugin', accountScope: { serverId: 'home', accountId: 'member-account' } } as const;
    const localRef = exceptionLocalRefV1(shared.rowId, shared.ownerAccountId);
    const scanResult = (): Promise<unknown> => runtime.invokeAction(scan, { v: 1, instance, page: { kind: 'initial', limit: 10 } }, options);
    const exact = (): Promise<unknown> => runtime.invokeAction(get, { v: 1, instance, localRef }, options);
    expect(TriageListInstancesResultV1Schema.parse(await runtime.invokeAction(listInstances, { v: 1 }, options)))
      .toMatchObject({ kind: 'complete', candidates: [draft] });
    expect(TriageScanResultV1Schema.parse(await scanResult())).toMatchObject({
      kind: 'complete', observations: [{ kind: 'present', localRef }],
    });
    const detail = TriageGetResultV1Schema.parse(await exact());
    expect(detail).toMatchObject({ kind: 'present', localRef, detailData: { environmentId: '',
      fixVerification: { status: 'inconclusive', reason: 'history_unavailable' } } });
    expect(JSON.stringify(detail)).not.toContain('collector-only');
    const detached = await runtime.invokeAction(get, { v: 1, instance, localRef }, { ...options, surface: 'agent' });
    expect(TriageGetResultV1Schema.parse(detached)).toEqual(detail);

    granted = false;
    expect(TriageScanResultV1Schema.parse(await scanResult())).toMatchObject({ kind: 'complete', observations: [] });
    expect(TriageGetResultV1Schema.parse(await exact())).toEqual({ kind: 'absent', localRef });
    const ownerDetail = await runtime.invokeAction(get, {
      v: 1, instance, localRef: exceptionLocalRefV1(shared.rowId),
    }, { ...options, accountScope: { ...options.accountScope, accountId: shared.ownerAccountId },
      services: { storage: accountStorage(owner.collection) } });
    expect(TriageGetResultV1Schema.parse(ownerDetail)).toMatchObject({
      kind: 'present', detailData: { fingerprint: shared.value.fingerprint, status: 'resolved' },
    });

    const environment = { serverId: options.accountScope.serverId, environmentId: nativeEnvironment };
    const collectorActions = [
      [TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1, { ...environment, fingerprint: shared.value.fingerprint, page: { limit: 1 } }],
      [TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1, { ...environment, issueId: shared.rowId, action: 'resolve' }],
      [TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1, { ...environment, issueId: shared.rowId }],
    ] as const;
    for (const [action, input] of collectorActions) {
      await expect(runtime.invokeAction(databaseActionLocalIdV1(action), input, options))
        .rejects.toMatchObject({ code: 'deployment_target_role_unavailable' });
    }
  } finally {
    await runtime.dispose();
  }
});

it.each([1_797_435_880_266, 1_797_435_880_270])('distinguishes sampled traffic, complete coverage and a retained exception at %i', async (since) => {
  const { sourceInstanceId, draft } = TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1.accountDataInstance!;
  const instance = { v: 1, instance: { source: TELEMETRY_EXCEPTION_SOURCE_V1, sourceInstanceId },
    localInstanceKey: draft.localInstanceKey, configuration: draft.configuration, binding: draft.binding } as const;
  const accountScope = { serverId: 'home', accountId: 'owner-account' };
  const address = { serverId: accountScope.serverId, environmentId: 'production' };
  const machine = { machineId: 'collector', installationId: 'telemetry-installation' };
  // Exercise each direction of indexed timestamp rounding at the observed epoch.
  const until = since + 1_000;
  const token = 'collector-exporter-fixture';
  const nanoseconds = (milliseconds: number) => String(BigInt(milliseconds) * 1_000_000n);
  const capabilities = resolveDeploymentTelemetryCapabilitiesV1({ metrics: true, exceptions: true });
  const account = createInMemoryAccountCollection({ definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1, pluginId: PLUGIN_MANIFEST.id });
  let refuseReopen = false;
  const collection: typeof account.collection = {
    ...account.collection,
    async put(value, options) {
      if (refuseReopen && value.regressed === true) throw new PluginError({ code: 'collection_unavailable' });
      return account.collection.put(value, options);
    },
  };
  const fixture = createCaptureSqliteFixture();
  const lifetime = new AbortController();
  const published = Promise.withResolvers<string>();
  const firstIssue = Promise.withResolvers<ExceptionIssueRow>();
  const reopened = Promise.withResolvers<ExceptionIssueRow>();
  let initialized = false;
  const daemon: DaemonDatabaseService = { async database(_name, options) {
    if (!initialized) {
      for (const migration of options.migrations ?? []) await migration.up(fixture.db);
      initialized = true;
    }
    return fixture.db;
  } };
  // The host fixture exposes the exercised Capture database and Account collection surfaces.
  const storage = { account: { collection: () => collection }, daemon } as unknown as PluginServices['storage'];
  const notPartOfRead = async () => { throw new Error('Unexpected transport operation'); };
  const deploymentDatabases = {
    admit: notPartOfRead, listTargets: notPartOfRead, resolve: notPartOfRead,
    async admitTelemetryRead(request: typeof address) {
      expect(request).toEqual(address);
      return { environment: { ...address, revision: 1 }, collectorMachineId: machine.machineId, capabilities };
    },
  } satisfies NonNullable<PluginServices['deploymentDatabases']>;
  const host = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate, activateAccount },
    services: { storage, deploymentDatabases } });
  const invokeCollector = (id: string, input: JsonValue, signal?: AbortSignal) =>
    host.invokeAction(id, input, { accountScope, chosenMachine: machine, signal });
  const metricsId = databaseActionLocalIdV1(TELEMETRY_METRICS_READ_ACTION_ID_V1);
  // Model only the delivery boundary. The registered read Action evaluates its own collector admission.
  const execute = async (action: string | { pluginId: string; localId: string }, input: JsonValue,
    options?: { machineId?: string; signal?: AbortSignal }): Promise<unknown> => {
    if (action === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1) {
      expect(input).toEqual(address);
      return { ok: true, environment: { serverId: address.serverId, telemetryMachineId: machine.machineId } };
    }
    expect(options?.machineId).toBe(machine.machineId);
    if (typeof action !== 'string' && action.localId === metricsId) return invokeCollector(metricsId, input, options?.signal);
    const occurrencesId = databaseActionLocalIdV1(TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1);
    expect(action).toEqual({ pluginId: PLUGIN_MANIFEST.id, localId: occurrencesId });
    return invokeCollector(occurrencesId, input, options?.signal);
  };
  const actions = {
    execute: execute as ActionsService['execute'], observe: notPartOfRead, executeWithExecutionOrigin: notPartOfRead,
    executeAdmittedTargetedOperation: notPartOfRead, observeAdmittedTargetedOperation: notPartOfRead,
    executeAdmittedTargetedOperationWithExecutionOrigin: notPartOfRead,
  } satisfies ActionsService;
  const read = (issueId: string) => host.invokeAction('exceptions/get-v1',
    { v: 1, instance, localRef: exceptionLocalRefV1(issueId) }, { accountScope, surface: 'agent', services: { actions } });
  const attribute = (key: string, stringValue: string) => ({ key, value: { stringValue } });
  const resource = (version: string, serviceName = 'api') => ({ attributes: [
    attribute('service.name', serviceName), attribute('service.version', version), attribute('service.instance.id', 'instance'),
  ] });
  let sequence = 0;
  let running: Promise<void> | undefined;
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(since);
    running = runTelemetryCollector({
      signal: lifetime.signal,
      services: { storage, deploymentTelemetry: {
        async readAssignments() {
          return [{ environmentId: address.environmentId, capabilities, tokenHash: createHash('sha256').update(token).digest('hex') }];
        },
        subscribeAssignmentsChanged() { return () => {}; },
        exposeEndpoint(readEndpoint) {
          const endpoint = readEndpoint();
          if (endpoint) published.resolve(endpoint);
          return () => {};
        },
      } },
      issues: { account: storage.account, publicationBatch: () => async transition => {
        if (transition.phase === 'open') (transition.regressed ? reopened : firstIssue).resolve(transition.row);
      } },
    });
    const endpoint = await Promise.race([
      published.promise,
      running.then(() => { throw new Error('Collector exited before publishing its endpoint'); }),
    ]);
    const send = async (signal: 'traces' | 'metrics', payload: JsonValue) => {
      const response = await fetch(endpoint + '/v1/' + signal, { method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(payload) });
      expect(response.status).toBe(200);
    };
    const trace = async (at: number, version: string, failed: boolean, serviceName?: string) => {
      const id = (++sequence).toString(16);
      await send('traces', { resourceSpans: [{ resource: resource(version, serviceName), scopeSpans: [{ spans: [{
        traceId: id.padStart(32, '0'), spanId: id.padStart(16, '0'), name: 'GET /orders', kind: 2,
        startTimeUnixNano: nanoseconds(at), endTimeUnixNano: nanoseconds(at + 1), status: { code: failed ? 2 : 1 },
        attributes: [attribute('http.request.method', 'GET'), attribute('http.route', '/orders')],
        ...(failed ? { events: [{ name: 'exception', timeUnixNano: nanoseconds(at), attributes: [
          attribute('exception.type', 'OrderError'), attribute('exception.message', 'Order failed'),
        ] }] } : {}),
      }] }] }] });
    };

    await trace(since - 100, 'v1', true);
    const opened = await firstIssue.promise;
    const issueId = opened.rowId;
    expect(await invokeCollector(databaseActionLocalIdV1(TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1),
      { ...address, issueId, action: 'resolve', version: 'v2' }))
      .toMatchObject({ status: 'applied', issue: { status: 'resolved' } });

    vi.setSystemTime(until);
    await trace(since - 50, 'v2', false);
    await trace(since + 100, 'v1', true);
    await trace(since + 150, 'v2', false, 'proxy');
    expect(await read(issueId)).toMatchObject({ detailData: { fixVerification: { status: 'inconclusive', reason: 'no_traffic' } } });

    await trace(since + 300, 'v2', false);
    expect.soft(await read(issueId)).toMatchObject({ detailData: {
      fixVerification: { status: 'inconclusive', reason: 'history_unavailable' },
      fixVerificationCoverage: { completeness: 'partial', reasons: ['sampled_traffic'], requestCount: 1, window: { since, until } },
    } });

    await send('metrics', { resourceMetrics: [{ resource: resource('v2'), scopeMetrics: [{ metrics: [{
      name: 'http.server.request.duration', unit: 's',
      histogram: { aggregationTemporality: 1, dataPoints: [{
        startTimeUnixNano: nanoseconds(since), timeUnixNano: nanoseconds(until), count: '4', sum: 0.4,
        explicitBounds: [0.2], bucketCounts: ['4', '0'],
      }] },
    }] }] }] });
    expect.soft(await read(issueId)).toMatchObject({ detailData: { fixVerification: {
      status: 'verified', requestCount: 4, window: { since, until },
    } } });

    refuseReopen = true;
    await trace(since + 500, 'v2', true);
    await vi.waitFor(() => expect(readExceptionIssueWriter()?.status())
      .toMatchObject({ state: 'unavailable', code: 'collection_unavailable' }));
    expect(await collection.get(issueId)).toMatchObject({ value: { status: 'resolved' } });
    expect(await invokeCollector(databaseActionLocalIdV1(TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1),
      { ...address, issueId, page: { limit: 2 } }))
      .toMatchObject({ status: 'ok', items: [{ serviceVersion: 'v2' }, { serviceVersion: 'v1' }] });
    expect.soft(await read(issueId)).toMatchObject({ detailData: { fixVerification: { status: 'recurred' } } });

    refuseReopen = false;
    await trace(since + 600, 'v2', true);
    expect(await reopened.promise).toMatchObject({ rowId: issueId, value: { status: 'open', regressed: true } });
    lifetime.abort();
    await running;
    expect(await read(issueId)).toMatchObject({ detailData: { status: 'open', fixVerification: { status: 'recurred' } } });
  } finally {
    lifetime.abort();
    try { await running; }
    finally {
      try { await host.dispose(); }
      finally { fixture.close(); vi.useRealTimers(); }
    }
  }
});
