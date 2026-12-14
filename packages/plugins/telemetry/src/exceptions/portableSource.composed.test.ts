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
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { resolveDeploymentTelemetryCapabilitiesV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';
import { TriageGetResultV1Schema, TriageListInstancesResultV1Schema, TriageScanResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { expect, it } from 'vitest';

import { localCaptureBackground } from '../background.js';
import { activate, PLUGIN_MANIFEST } from '../manifest.js';
import { captureMigrations } from '../store/capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';
import { activate as activateAccount } from './accountRuntime.js';
import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1, type ExceptionIssueRecord } from './issueRecord.js';
import { exceptionLocalRefV1, TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1, TELEMETRY_EXCEPTION_SOURCE_V1 } from './source.js';

it('reads a Team-shared native issue through the portable runtime without the collector or a reader Machine', async () => {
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
  const shared = {
    rowId: 'shared-issue',
    ownerAccountId: 'owner-account',
    revision: 1,
    access: 'view' as const,
    value: {
      id: 'shared-issue', environmentId: 'production', fingerprint: 'collector-only',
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
  const runtime = await createPluginTestkit({
    manifest: PLUGIN_MANIFEST, module: { activate, activateAccount },
    services: { storage: accountStorage(memberCollection) },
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
    expect(detail).toMatchObject({ kind: 'present', localRef, detailData: { environmentId: 'production',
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

    const environment = { serverId: options.accountScope.serverId, environmentId: shared.value.environmentId };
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

it('derives verification from exact post-resolution traffic and the writer’s recurrence result', async () => {
  const { sourceInstanceId, draft } = TELEMETRY_EXCEPTION_SOURCE_DESCRIPTOR_V1.accountDataInstance!;
  const instance = { v: 1, instance: { source: TELEMETRY_EXCEPTION_SOURCE_V1, sourceInstanceId },
    localInstanceKey: draft.localInstanceKey, configuration: draft.configuration, binding: draft.binding } as const;
  const accountScope = { serverId: 'home', accountId: 'owner-account' };
  const address = { serverId: accountScope.serverId, environmentId: 'production' };
  const machine = { machineId: 'collector', installationId: 'telemetry-installation' };
  const since = Date.now() - 60_000;
  const record = {
    id: 'issue', environmentId: address.environmentId, fingerprint: 'collector-only', title: 'Test exception',
    status: 'resolved', serviceName: 'api', count: 1, firstSeenAtMs: since - 1, lastSeenAtMs: since - 1,
    asOfMs: since - 1, createdAtMs: since - 1, updatedAtMs: since,
    resolution: { atMs: since, version: 'v2', priorVersions: ['v1'] },
  } satisfies ExceptionIssueRecord;
  const account = createInMemoryAccountCollection({ definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1, pluginId: PLUGIN_MANIFEST.id });
  account.control.seed(record);
  const fixture = createCaptureSqliteFixture();
  const storage = {
    account: { collection: () => account.collection }, daemon: { database: async () => fixture.db },
  } as unknown as PluginServices['storage'];
  const notPartOfRead = async () => { throw new Error('Unexpected transport operation'); };
  const deploymentDatabases = {
    admit: notPartOfRead, listTargets: notPartOfRead, resolve: notPartOfRead,
    async admitTelemetryRead(request: typeof address) {
      expect(request).toEqual(address);
      return { environment: { ...address, revision: 1 }, collectorMachineId: machine.machineId,
        capabilities: resolveDeploymentTelemetryCapabilitiesV1({ metrics: true }) };
    },
  } satisfies NonNullable<PluginServices['deploymentDatabases']>;
  const host = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate, activateAccount },
    services: { storage, deploymentDatabases } });
  const metricsId = databaseActionLocalIdV1(TELEMETRY_METRICS_READ_ACTION_ID_V1);
  // The host transport projects this Environment's admitted placement and delivers the contributed read to that collector.
  const execute = async (action: string | { pluginId: string; localId: string }, input: JsonValue,
    options?: { machineId?: string; signal?: AbortSignal }): Promise<unknown> => {
    if (action === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1) {
      expect(input).toEqual(address);
      return { ok: true, environment: { telemetryMachineId: machine.machineId } };
    }
    expect(action).toEqual({ pluginId: PLUGIN_MANIFEST.id, localId: metricsId });
    expect(options?.machineId).toBe(machine.machineId);
    expect(input).toMatchObject({ ...address, serviceName: 'api', serviceVersion: 'v2', since, measure: { kind: 'http', statistic: 'requests' } });
    return host.invokeAction(metricsId, input, { accountScope, chosenMachine: machine, signal: options?.signal });
  };
  const actions = {
    execute: execute as ActionsService['execute'], observe: notPartOfRead, executeWithExecutionOrigin: notPartOfRead,
    executeAdmittedTargetedOperation: notPartOfRead, observeAdmittedTargetedOperation: notPartOfRead,
    executeAdmittedTargetedOperationWithExecutionOrigin: notPartOfRead,
  } satisfies ActionsService;
  const read = () => host.invokeAction('exceptions/get-v1', { v: 1, instance, localRef: exceptionLocalRefV1(record.id) },
    { accountScope, surface: 'agent', services: { actions } });
  let lease: Awaited<ReturnType<typeof localCaptureBackground.acquireRuntime>> | undefined;
  try {
    for (const migration of captureMigrations) await migration.up(fixture.db);
    lease = await localCaptureBackground.acquireRuntime({ signal: new AbortController().signal, services: { storage } });
    const request = { worktree: 'environment:production', kind: 'span', source: 'otlp', spanKind: 2, durationMs: 30,
      serviceName: 'api', serviceVersion: 'v2' } as const;
    await lease.runtime.store.write([
      { ...request, id: 'before-resolution', at: since - 10 },
      { ...request, id: 'previous-release', at: since + 10, serviceVersion: 'v1' },
      { ...request, id: 'other-service', at: since + 10, serviceName: 'proxy' },
    ]);
    expect(await read()).toMatchObject({ detailData: { fixVerification: { status: 'inconclusive', reason: 'no_traffic' } } });

    await lease.runtime.store.write([{ ...request, id: 'fixed-release-request', at: since + 10 }]);
    expect(await read()).toMatchObject({ detailData: { fixVerification: {
      status: 'verified', requestCount: 1, window: { since },
    } } });

    await lease.release();
    lease = undefined;
    expect(await read()).toMatchObject({ detailData: { fixVerification: { status: 'inconclusive', reason: 'history_unavailable' } } });

    account.control.seed({ ...record, status: 'open', regressed: true });
    expect(await read()).toMatchObject({ detailData: { status: 'open', fixVerification: { status: 'recurred' } } });
  } finally {
    try { await host.dispose(); }
    finally {
      try { await lease?.release(); }
      finally { fixture.close(); }
    }
  }
});
