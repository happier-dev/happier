import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { defineProtocolArray, defineProtocolNumber, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/events';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 } from '@happier-dev/plugin-sdk/collections';
import { buildTriageEntryRouteSegmentV1 } from '@happier-dev/triage-protocol/v1';
import { TriageSourcesContributionProtocolV1 } from '@happier-dev/triage-protocol/v1';

import {
  exceptionLocalRefV1,
  getTelemetryException,
  readEnvironmentIssues,
  TELEMETRY_EXCEPTION_KIND_ID_V1,
  TELEMETRY_EXCEPTION_SOURCE_V1,
  scanTelemetryExceptions,
  TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1,
} from './source.js';
import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1, TELEMETRY_EXCEPTION_ENVIRONMENT_INDEX } from './issueRecord.js';
import { TELEMETRY_ENVIRONMENT_ISSUE_FACTS_READ } from './serviceFactIds.js';

export const TELEMETRY_ACCOUNT_EXECUTION = {
  target: 'account',
  account: { artifactId: 'telemetry-account-runtime', exportName: 'activate' },
} as const;

export const TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS = {
  listInstances: 'exceptions/list-instances-v1',
  scan: 'exceptions/scan-v1',
  get: 'exceptions/get-v1',
} as const;

const { listInstances, scan, get } = TriageSourcesContributionProtocolV1.operations;
const read = {
  surfaces: ['plugin', 'ui', 'agent', 'mcp', 'cli'],
  scopes: ['global'],
  execution: { ...TELEMETRY_ACCOUNT_EXECUTION, invokingUi: true },
  dangerLevel: 'safe',
  readOnly: true,
  returnsContent: 'none',
} as const;
const readIssues = { ...read, hostAccess: ['account-storage'] } as const;

const environmentFactsInput = defineProtocolObject({
  environmentIds: defineProtocolArray(defineProtocolString({ minLength: 1 })),
}, { policy: 'closed' });
export const environmentFactsResult = defineProtocolArray(defineProtocolObject({
  environmentId: defineProtocolString({ minLength: 1 }),
  openCount: defineProtocolNumber({ integer: true, minimum: 0 }),
  latest: defineProtocolObject({
    seenAtMs: defineProtocolNumber({ integer: true, minimum: 0 }),
    entryRoute: defineProtocolString({ minLength: 1 }),
  }, { policy: 'closed' }).optional(),
}, { policy: 'closed' }));

async function readEnvironmentIssueFacts(input: ReturnType<typeof environmentFactsInput.parse>, context: PluginAccountActionContext) {
  const { signal, accountScope } = context;
  const ids = [...new Set(input.environmentIds)];
  if (!ids.length) return [];
  const state = (known?: ReadonlySet<string>) => ({ ids: new Set(known), openCount: 0,
    latest: undefined as { seenAtMs: number; entryRoute: string } | undefined });
  const facts = new Map(ids.map(id => [id, state()]));
  function include(summary: ReturnType<typeof state>, row: Readonly<{ id: string; status: string; lastSeenAtMs: number }>,
    ref: ReturnType<typeof exceptionLocalRefV1>) {
    if (summary.ids.has(row.id)) return;
    summary.ids.add(row.id);
    if (row.status === 'open') summary.openCount += 1;
    if (!summary.latest || row.lastSeenAtMs > summary.latest.seenAtMs) summary.latest = {
      seenAtMs: row.lastSeenAtMs, entryRoute: buildTriageEntryRouteSegmentV1({ source: TELEMETRY_EXCEPTION_SOURCE_V1, ...ref }),
    };
  }
  const issues = context.services.storage.account.collection(TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1);
  const query = { index: TELEMETRY_EXCEPTION_ENVIRONMENT_INDEX, prefixes: ids.map(id => [id]), order: 'asc' } as const;
  let cursor: string | undefined;
  do {
    const page = await issues.query({ ...query, ...(cursor === undefined ? {} : { cursor }) }, { signal });
    for (const { rowId, value } of page.rows) {
      const summary = facts.get(value.environmentId);
      if (summary) include(summary, value, exceptionLocalRefV1(rowId));
    }
    cursor = page.nextCursor;
  } while (cursor);
  if (accountScope) for (const [environmentId, summary] of facts) {
    try {
      const selected = await context.services.actions.execute(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
        { serverId: accountScope.serverId, environmentId }, { signal });
      if (!('ok' in selected) || !selected.ok || !selected.environment.telemetryMachineId) continue;
      const remote = state(summary.ids);
      const { serverId, telemetryMachineId: collector } = selected.environment;
      let issueCursor: string | undefined;
      do {
        const page = await readEnvironmentIssues(context, { serverId, environmentId, collector }, {
          selection: 'page', limit: PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1, ...(issueCursor ? { cursor: issueCursor } : {}),
        });
        if (page.kind !== 'page' || page.items.some(item => item.environmentId !== environmentId)) break;
        for (const row of page.items) include(remote, row, {
          kindId: TELEMETRY_EXCEPTION_KIND_ID_V1, collisionScope: `environment:${environmentId}`, entryId: row.id,
        });
        issueCursor = page.nextCursor;
        if (!issueCursor) {
          summary.openCount += remote.openCount;
          if (remote.latest && (!summary.latest || remote.latest.seenAtMs > summary.latest.seenAtMs)) summary.latest = remote.latest;
        }
      } while (issueCursor);
    } catch (error) {
      if (signal.aborted) throw error;
      // The reader can still see their already-retained own facts while the collector is unavailable.
    }
  }
  return [...facts].map(([environmentId, { openCount, latest }]) => ({ environmentId, openCount,
    ...(latest === undefined ? {} : { latest }) }));
}

export const TELEMETRY_EXCEPTION_SOURCE_ACTIONS = {
  [TELEMETRY_ENVIRONMENT_ISSUE_FACTS_READ.localId]: {
    ...readIssues,
    surfaces: ['plugin'] as const,
    title: 'Summarize Environment issues',
    description: 'Read open issue counts and the latest retained issue for the selected Environments.',
    inputSchema: environmentFactsInput,
    resultSchema: environmentFactsResult,
    run: readEnvironmentIssueFacts,
  },
  [TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.listInstances]: {
    ...read,
    title: 'Discover Happier exceptions',
    description: 'Discover the built-in Happier exceptions source for PRs & Issues setup.',
    inputSchema: listInstances.declaration.input.schema,
    resultSchema: listInstances.declaration.resultSchema,
    run: async () => ({
      kind: 'complete' as const,
      candidates: [TELEMETRY_EXCEPTION_SOURCE_DRAFT_V1],
      failures: [],
    }),
  },
  [TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.scan]: {
    ...readIssues,
    title: 'Read Happier exceptions',
    description: 'Read native exception issues from admitted Environments without collector occurrences.',
    inputSchema: scan.declaration.input.schema,
    resultSchema: scan.declaration.resultSchema,
    run: (input: Parameters<typeof scanTelemetryExceptions>[0], context: PluginAccountActionContext) =>
      scanTelemetryExceptions(input, context),
  },
  [TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.get]: {
    ...readIssues,
    title: 'Read a Happier exception',
    description: 'Read one exact native exception issue using its Environment admission.',
    inputSchema: get.declaration.input.schema,
    resultSchema: get.declaration.resultSchema,
    run: (input: Parameters<typeof getTelemetryException>[0], context: PluginAccountActionContext) =>
      getTelemetryException(input, context),
  },
};
