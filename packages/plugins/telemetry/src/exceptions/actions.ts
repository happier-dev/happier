import {
  PluginError,
  type PluginInvocationContext,
  type ProtocolActionSchemaInput,
} from '@happier-dev/plugin-sdk';
import type { ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import { TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1, TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1, TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { databaseActionLocalIdV1, databaseActionMetadata } from '@happier-dev/plugin-sdk/actions';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { localCaptureBackground } from '../background.js';
import { telemetryPartition } from '../telemetry/assignments.js';
import { readExceptionIssueWriter } from './collectorIssues.js';
import type { ExceptionIssueRow } from './issueWriter.js';
import {
  exceptionIssueTransitionInputSchema,
  exceptionIssueTransitionResultSchema,
  exceptionIssuesRefreshInputSchema,
  exceptionIssuesRefreshResultSchema,
  exceptionOccurrencesReadInputSchema,
  exceptionOccurrencesReadResultSchema,
} from './contracts.js';

export {
  exceptionIssueTransitionInputSchema,
  exceptionIssueTransitionResultSchema,
  exceptionIssuesRefreshInputSchema,
  exceptionIssuesRefreshResultSchema,
  exceptionOccurrencesReadInputSchema,
  exceptionOccurrencesReadResultSchema,
};

type Id =
  | typeof TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1
  | typeof TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1
  | typeof TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1;
function metadata(id: Id) {
  const declaration = databaseActionMetadata[id];
  return {
    ...declaration,
    scopes: ['global', 'machine'] as const,
    surfaces: ['ui', 'cli', 'agent', 'mcp', 'plugin'] as const,
    execution: { target: 'daemon' as const },
  };
}

/**
 * R16 decides, once per request, that this principal may read the
 * Environment's telemetry on this collector. D34: the same principals may change
 * a native issue's lifecycle, always through the collector's single writer.
 */
async function admit(
  input: Readonly<{ serverId: string; environmentId: string }>,
  context: PluginInvocationContext,
) {
  const admitTelemetryRead =
    context.services.deploymentDatabases?.admitTelemetryRead;
  if (!admitTelemetryRead)
    throw new PluginError({ code: 'deployment_target_role_unavailable' });
  const admitted = await admitTelemetryRead({
    serverId: input.serverId,
    environmentId: input.environmentId,
  });
  return {
    admitted,
    environment: {
      partition: telemetryPartition(input.environmentId),
      environmentId: input.environmentId,
    },
  };
}

function writer() {
  const current = readExceptionIssueWriter();
  if (!current)
    throw new PluginError({
      code: 'telemetry_issue_writer_unavailable',
      message: 'This collector has no Account storage for native issues.',
    });
  return current;
}

function summary(row: ExceptionIssueRow) {
  const value = row.value;
  return {
    issueId: row.rowId,
    revision: row.revision,
    status: value.status,
    ...(value.regressed ? { regressed: true as const } : {}),
    count: value.count,
    lastSeenAtMs: value.lastSeenAtMs,
    asOfMs: value.asOfMs,
  };
}

export const exceptionActions = {
  [databaseActionLocalIdV1(TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1)]:
    {
      ...metadata(TELEMETRY_EXCEPTION_OCCURRENCES_READ_ACTION_ID_V1),
      inputSchema: exceptionOccurrencesReadInputSchema,
      resultSchema: exceptionOccurrencesReadResultSchema,
      async run(input: ProtocolActionSchemaInput<typeof exceptionOccurrencesReadInputSchema>, context: PluginInvocationContext) {
        if (input.detailOnly && (input.occurrenceId === undefined || input.window !== undefined)) {
          throw new PluginError({ code: 'invalid_parameters', message: 'A detail-only read requires a single occurrence.' });
        }
        const { admitted, environment: selected } = await admit(input, context);
        if (admitted.capabilities.exceptions !== true)
          return { status: 'disabled' as const };
        const runtime = localCaptureBackground.readRuntime();
        if (!runtime) throw new PluginError({ code: 'collector_unavailable' });
        const window = input.window;
        if (window && window.until <= window.since) {
          throw new PluginError({ code: 'invalid_parameters', message: 'The trend window must end after it starts.' });
        }
        const fingerprint = 'fingerprint' in input
          ? input.fingerprint
          : await writer().readOccurrenceFingerprint(selected, input.issueId, context.signal);
        const selection = { worktree: selected.partition, fingerprint };
        const [page, trend, detail] = await Promise.all([
          input.detailOnly ? undefined : runtime.store.exceptionOccurrences({ ...selection, limit: input.page.limit, before: input.page.before }),
          window ? runtime.store.exceptionTrend({ ...selection, ...window }) : undefined,
          input.occurrenceId === undefined ? undefined
            : runtime.store.detail(selected.partition, input.occurrenceId, { fingerprint }),
        ]);
        let stacktrace: string | null | undefined;
        let sourceContext: string | null | undefined;
        if (input.occurrenceId !== undefined) {
          const exception =
            detail && typeof detail === 'object' && 'exception' in detail
              ? detail.exception
              : undefined;
          stacktrace =
            exception &&
            typeof exception === 'object' &&
            'stacktrace' in exception &&
            typeof exception.stacktrace === 'string'
              ? exception.stacktrace
              : null;
          sourceContext = exception && typeof exception === 'object' && 'sourceContext' in exception
            && typeof exception.sourceContext === 'string' ? exception.sourceContext : null;
        }
        return {
          status: 'ok' as const,
          // Partition and group key are collector-internal.
          items: page?.items.map(({ worktree: _worktree, fingerprint: _fingerprint, ...item }) => item) ?? [],
          ...(page?.nextCursor === undefined ? {} : { nextCursor: page.nextCursor }),
          ...(stacktrace === undefined ? {} : { stacktrace }),
          ...(sourceContext === undefined ? {} : { sourceContext }),
          ...(trend ? { trend: [...trend.buckets], requestsAffected: trend.requestsAffected } : {}),
        };
      },
    },
  [databaseActionLocalIdV1(TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1)]:
    {
      ...metadata(TELEMETRY_EXCEPTION_ISSUE_TRANSITION_ACTION_ID_V1),
      inputSchema: exceptionIssueTransitionInputSchema,
      resultSchema: exceptionIssueTransitionResultSchema,
      async run(input: ProtocolActionSchemaInput<typeof exceptionIssueTransitionInputSchema>, context: PluginInvocationContext): Promise<ProtocolSchemaOutput<typeof exceptionIssueTransitionResultSchema>> {
        const { environment: selected } = await admit(input, context);
        const { serverId: _serverId, environmentId: _environmentId, issueId, ...edit } = input;
        const outcome = await writer().transition({
          environment: selected,
          rowId: issueId,
          ...edit,
        });
        return outcome.kind === 'absent'
          ? { status: 'absent' as const }
          : { status: outcome.kind, issue: summary(outcome.row) };
      },
    },
  [databaseActionLocalIdV1(TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1)]: {
    ...metadata(TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1),
    inputSchema: exceptionIssuesRefreshInputSchema,
    resultSchema: exceptionIssuesRefreshResultSchema,
    async run(input: ProtocolActionSchemaInput<typeof exceptionIssuesRefreshInputSchema>, context: PluginInvocationContext): Promise<ProtocolSchemaOutput<typeof exceptionIssuesRefreshResultSchema>> {
      const { admitted, environment: selected } = await admit(input, context);
      if (admitted.capabilities.exceptions !== true)
        throw new PluginError({ code: 'telemetry_exceptions_disabled' });
      const current = writer();
      try {
        if (input.issueId !== undefined) {
          const row = await current.refresh({
            environment: selected,
            rowId: input.issueId,
          });
          return { projection: 'ready' as const, issue: summary(row) };
        }
        // Explicit recovery after Account storage was unavailable; retained groups replay idempotently.
        await current.replay(selected, PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows);
        return { projection: 'ready' as const };
      } catch (error) {
        const status = current.status();
        if (status.state === 'unavailable')
          return { projection: 'unavailable' as const, code: status.code };
        throw error;
      }
    },
  },
};
