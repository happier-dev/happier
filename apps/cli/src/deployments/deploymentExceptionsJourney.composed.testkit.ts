import { expect, vi } from 'vitest';
import { z } from 'zod';
import { TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1, TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentGetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { PLUGIN_COLLECTION_SHARING_ACTION_IDS_BY_OPERATION_V1 } from '@happier-dev/protocol/plugins/data/collectionSharingActionIdsV1';
import { preparePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { readIndexedBundledDeclarationManifest } from '../plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import {
  TriageGetResultV1Schema,
  TriageScanResultV1Schema,
} from '@happier-dev/triage-protocol/v1';
import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1 } from '../../../../packages/plugins/telemetry/src/exceptions/issueRecord';
import {
  TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1,
  TELEMETRY_EXCEPTION_SOURCE_V1,
} from '../../../../packages/plugins/telemetry/src/exceptions/source';
import {
  TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS,
} from '../../../../packages/plugins/telemetry/src/exceptions/sourceActions';
import {
  exceptionIssueTransitionResultSchema,
  exceptionOccurrencesReadResultSchema,
} from '../../../../packages/plugins/telemetry/src/exceptions/actions';

type Viewer = Readonly<{
  accountId: string;
  accepted(name: string, input: unknown): Promise<unknown>;
}>;
const grantsSchema = z.object({ grants: z.array(z.unknown()) });

/**
 * F18a: a real SDK app's recordException span event → collector ingest
 * (redacted occurrence) → the collector's single writer creates the Account
 * issue → Environment-admitted teammate reads the issue → occurrence demand read →
 * deliberate resolve → qualifying recurrence regresses the same issue.
 * Every call is a credentialed Action through Home (Postgres) to the daemon.
 */
export async function runProductionExceptionsJourney(
  input: Readonly<{
    serverId: string;
    environmentId: string;
    appUrl: string;
    signal: AbortSignal;
    owner: Viewer;
    teammate: Viewer;
    outsider: Viewer;
    acceptedOnCollector(name: string, value: unknown): Promise<unknown>;
  }>,
) {
  const instance = {
    v: 1,
    instance: {
      source: TELEMETRY_EXCEPTION_SOURCE_V1,
      sourceInstanceId: '6f1f37f4-2f0e-4a0e-9a35-1f8e0d6f7a18',
    },
    binding: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.binding,
    localInstanceKey: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.localInstanceKey,
    configuration: TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1.configuration,
  };
  const invoke = (localId: string, value: unknown) =>
    input.acceptedOnCollector('action.invoke', {
      action: { pluginId: TELEMETRY_EXCEPTION_SOURCE_V1.pluginId, localId },
      input: value,
    });
  const scan = async () => {
    const result = TriageScanResultV1Schema.parse(
      await invoke('exceptions/scan-v1', {
        v: 1,
        instance,
        page: { kind: 'initial', limit: 50 },
      }),
    );
    if (result.kind === 'failed')
      throw new Error(
        `F18a native source scan failed (${result.failure.code})`,
      );
    return result.observations.flatMap((row) =>
      row.kind === 'present' ? [row] : [],
    );
  };
  const request = async (path: string, status: number) => {
    const response = await fetch(new URL(path, input.appUrl), {
      signal: input.signal,
    });
    expect(response.status).toBe(status);
  };
  // G1: the admitted source read answers before any exception exists.
  await scan();
  const fail = async () => {
    await request('/checkout?fail=1', 500);
    await request('/flush', 200);
  };

  let issue: Awaited<ReturnType<typeof scan>>[number] | undefined;
  await vi.waitFor(
    async () => {
      await fail();
      issue = (await scan()).find(
        (row) => row.snapshot.scopeUnitId === input.environmentId,
      );
      expect(issue).toBeDefined();
    },
    { timeout: 30_000, interval: 1000 },
  );
  expect(issue!.snapshot.state).toMatchObject({
    presentation: 'active',
    nativeLabel: 'Open',
  });
  expect(issue!.snapshot.title).toContain('controlled F15 application failure');
  const rowId = issue!.localRef.entryId;
  const exact = TriageGetResultV1Schema.parse(
    await invoke('exceptions/get-v1', {
      v: 1,
      instance,
      localRef: issue!.localRef,
    }),
  );
  expect(exact.kind).toBe('present');

  // D42: native issue visibility follows Environment membership on the collector.
  const telemetryManifest = readIndexedBundledDeclarationManifest(
    new URL('../../assets/bundled-plugin-manifests/telemetry.json', import.meta.url),
  );
  const contribution: unknown = telemetryManifest.contributes.accountCollections.find(
    (collection: { id: string }) => collection.id === TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1.id,
  );
  const { normalized: contract } = preparePluginAccountCollectionContractV1({
    pluginId: TELEMETRY_EXCEPTION_SOURCE_V1.pluginId,
    contribution,
  });
  const collectionRef = {
    pluginId: contract.pluginId,
    collectionId: contract.collectionId,
    schemaVersion: contract.schemaVersion,
    contractDigest: contract.contractDigest,
  };
  const grants = grantsSchema.parse(
    await input.owner.accepted(PLUGIN_COLLECTION_SHARING_ACTION_IDS_BY_OPERATION_V1.listGrants, {
      collectionRef,
      rowId,
    }),
  );
  expect(grants.grants).toEqual([]);
  const memberScan = TriageScanResultV1Schema.parse(
    await input.teammate.accepted('action.invoke', {
      action: { pluginId: TELEMETRY_EXCEPTION_SOURCE_V1.pluginId, localId: TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.scan },
      input: { v: 1, instance, page: { kind: 'initial', limit: 50 } },
    }),
  );
  if (memberScan.kind === 'failed') throw new Error(`D42 member source scan failed (${memberScan.failure.code})`);
  const teammateIssue = memberScan.observations.find(row => row.kind === 'present' && row.localRef.entryId === rowId);
  if (!teammateIssue) throw new Error('The admitted member did not receive the issue through Environment admission');
  expect(teammateIssue).toMatchObject({ kind: 'present', snapshot: { scopeUnitId: input.environmentId, title: issue!.snapshot.title } });
  const memberIssue = TriageGetResultV1Schema.parse(await input.teammate.accepted('action.invoke', {
    action: { pluginId: TELEMETRY_EXCEPTION_SOURCE_V1.pluginId, localId: TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.get },
    input: { v: 1, instance, localRef: teammateIssue.localRef },
  }));
  expect(memberIssue.kind).toBe('present');
  expect(JSON.stringify(memberIssue)).not.toContain('fingerprint');
  const outsiderEnvironment = DeploymentEnvironmentGetResultV1Schema.parse(await input.outsider.accepted(
    DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, { serverId: input.serverId, environmentId: input.environmentId },
  ));
  if (outsiderEnvironment.ok) throw new Error('The unrelated Account was admitted to the issue Environment');
  const outsiderIssue = TriageGetResultV1Schema.parse(await input.outsider.accepted('action.invoke', {
    action: { pluginId: TELEMETRY_EXCEPTION_SOURCE_V1.pluginId, localId: TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.get },
    input: { v: 1, instance, localRef: teammateIssue.localRef },
  }));
  expect(outsiderIssue).toMatchObject({ kind: 'unresolved', failure: { code: outsiderEnvironment.error } });

  // Occurrence and stack are demand reads from the collector, through the Environment's R16 admission.
  const firstPage = exceptionOccurrencesReadResultSchema.parse(
    await invoke(databaseActionLocalIdV1(TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1),
      {
        serverId: input.serverId,
        environmentId: input.environmentId,
        issueId: rowId,
        page: { limit: 5 },
      },
    ),
  );
  if (firstPage.status !== 'ok' || firstPage.items.length === 0)
    throw new Error('F18a occurrences unavailable');
  const occurrence = firstPage.items[0]!;
  const withStack = exceptionOccurrencesReadResultSchema.parse(
    await invoke(databaseActionLocalIdV1(TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1),
      {
        serverId: input.serverId,
        environmentId: input.environmentId,
        issueId: rowId,
        page: { limit: 1 },
        occurrenceId: occurrence.id,
      },
    ),
  );
  expect(withStack.status === 'ok' && withStack.stacktrace).toEqual(
    expect.stringContaining('controlled F15 application failure'),
  );
  expect(JSON.stringify(withStack)).not.toContain('must-be-masked');

  // Resolve naming the current release as the fix: its recurrence is qualifying and regresses the SAME issue.
  const release = occurrence.serviceVersion ?? 'unknown-release';
  const resolved = exceptionIssueTransitionResultSchema.parse(
    await invoke(databaseActionLocalIdV1(TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1),
      {
        serverId: input.serverId,
        environmentId: input.environmentId,
        issueId: rowId,
        action: 'resolve',
        version: release,
      },
    ),
  );
  expect(resolved).toMatchObject({
    status: 'applied',
    issue: { status: 'resolved' },
  });
  expect(
    (await scan()).find((row) => row.localRef.entryId === rowId)?.snapshot.state
      .presentation,
  ).toBe('resolved');
  await vi.waitFor(
    async () => {
      await fail();
      const row = (await scan()).find(
        (candidate) => candidate.localRef.entryId === rowId,
      );
      expect(row?.snapshot.state).toMatchObject({
        presentation: 'active',
        nativeLabel: 'Regressed',
      });
    },
    { timeout: 30_000, interval: 1000 },
  );
  expect(
    (await scan()).filter(
      (row) => row.snapshot.scopeUnitId === input.environmentId,
    ),
  ).toHaveLength(1);
  console.info(
    'F18a native exception issue opened, read through Environment admission, resolved and regressed',
    {
      environmentId: input.environmentId,
      issueId: rowId,
      release,
      occurrences: firstPage.items.length,
    },
  );
}
