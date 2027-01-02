// @vitest-environment jsdom

import { act, cloneElement, isValidElement, Profiler, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
    DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
    DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1,
    DATABASE_CAPTURE_RESOURCE_REF_V1,
    DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
    DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
    DATABASE_CONNECTION_RESOURCE_ID_V1,
    DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1,
    DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1,
    DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1,
    DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1,
    DATABASE_RELATIONS_LIST_ACTION_ID_V1,
    DATABASE_SCHEMAS_LIST_ACTION_ID_V1,
    DATABASE_STATS_ENABLE_ACTION_ID_V1,
    DATABASE_STATS_READ_ACTION_ID_V1,
    DATABASE_TARGETS_LIST_ACTION_ID_V1,
} from '@happier-dev/database-protocol';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { compareDatabaseStatsCountersV1 } from '@happier-dev/databases/stats-comparisons';
import {
  DATABASE_INSIGHT_SOURCES_POINT_REF_V1,
  type DatabaseDescriptorV1,
  DatabaseCaptureFindingDetailV1ProtocolSchema,
  DatabaseCaptureResourceSnapshotV1Schema,
  DatabaseCaptureQueriesListInputV1Schema,
  DatabaseFindingBriefBuildInputV1Schema,
  DatabaseFindingReadResultV1Schema,
  DatabaseFindingsListInputV1Schema,
  DatabaseFindingsListResultV1Schema,
  DatabaseOperationInputV1Schema,
  type DatabaseStatsObservationV1,
} from '@happier-dev/plugin-sdk/database';
import type { PluginUiResourceReference, PluginUiResourceWatchReference } from '@happier-dev/plugin-sdk/ui';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { computeSha256HexDigest, definePlugin, PluginError } from '@happier-dev/plugin-sdk';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { SessionInputHandoffInputV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { TriageSessionHandoffInputV1Schema } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_SESSION_HANDOFF_ACTION_REF_V1 } from '@happier-dev/triage-sources/runtime';
import {
  createPluginTestkit,
  createPluginUiActionControlTestHost,
  createPluginUiTestkit,
  createSurfaceContextFixture,
  createTestResourceInvocationContext,
  type PluginTestServicesFixture,
  type PluginUiTestkit,
  type PluginUiTestkitExecuteActionInput,
  type PluginUiTestkitHostHandlers,
  type PluginUiTestkitSelectActionInputInput,
} from '@happier-dev/plugin-sdk/testing';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import * as transport from '@happier-dev/plugin-sdk/protocol';
import { Button, defineUiSurface, DetailsPane } from '@happier-dev/plugin-ui';
import { PluginUiHostPresentationScope, type PluginUiPresentationHost } from '@happier-dev/plugin-ui/advanced';
import type { HostDatabaseLastLook } from '@happier-dev/plugin-ui/hostApi';
import * as hostResourceHooks from '@happier-dev/plugin-ui/hostApi';
import { HappierUiEnvironmentProvider, projectHappierUiEnvironment } from '@happier-dev/plugin-ui/environment';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { displayDatabaseStatementShape } from '@happier-dev/plugin-ui/components';
import { renderSurface as renderPage } from '../WorkbenchPage.js';
import { renderSurface as renderRail } from '../DatabaseRailTab.js';
import { databaseTargetKey, WORKBENCH_DISPLAY_PAGE_ROWS, workbenchDetailsInstanceKey } from '../mount.js';
import { WORKBENCH_PAGE_VIEW_ID } from '../views.js';
import { formatMoment } from './format.js';
import { statementByKey } from './statements.js';
import * as captureQueryComponents from './WorktreeCaptureQueries.js';
import { FindingBrief } from './FindingBrief.js';
import { buildDatabaseFindingBriefV1 } from '../../../insights/brief.js';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import { createDatabaseActions } from '../../../actions.js';
import { databaseInputTypes, databaseOptionResources } from '../../../savedCatalogue.js';
import { createMemoryDaemonStorageFixture } from '../../../daemonStorage.testkit.js';
import { createDatabaseRuntime } from '../../../runtime.js';
import { createDatabaseInsightProducers } from '../../../insights/findings.js';
import { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SETUP_LOCAL_ID, databaseFindingEventSetupAction } from '../../../insights/events.js';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const fixture = createDatabaseDescriptorV1Fixture();
const descriptor: DatabaseDescriptorV1 = {
  ...fixture,
  label: 'billing_dev',
  origin: { label: 'web' },
  access: { canRead: true, canWrite: false },
};
const scope =
  descriptor.target.kind === 'worktree'
    ? {
        kind: 'worktree' as const,
        accountId: descriptor.target.accountId,
        installationId: descriptor.target.installationId,
        projectKey: descriptor.target.projectKey,
        workspace: descriptor.target.workspace,
      }
    : (() => {
        throw new Error('fixture is a worktree target');
      })();

const basis = {
  bindingKey: 'binding',
  databaseIdentity: 'billing_dev',
  selectionKey: 'statements',
};
const SLOW =
  'SELECT i.id, c.name FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.status = $1';
const LINES = 'SELECT * FROM invoice_lines WHERE invoice_id = $1';
const findingActionPresentation: PluginUiPresentationHost = {
  renderCodeBlock: () => null,
  renderIcon: () => null,
  renderMarkdown: () => null,
  renderPopover: () => null,
  renderActionControl: ({ control, presentation }) => <Button title={presentation.title} disabled={!control} onPress={() => undefined} />,
};

function statements(): Extract<DatabaseStatsObservationV1, { status: 'available'; group: 'statements' }> {
  return {
    v: 1,
    observedAtMs: Date.parse('2026-11-17T14:05:00Z'),
    engineId: 'postgresql',
    scope: { database: 'billing_dev' },
    intervalBasis: basis,
    status: 'available',
    group: 'statements',
    coverage: { status: 'complete' },
    completeness: { complete: true },
    data: [
      {
        key: 'q-slow',
        database: 'billing_dev',
        shape: SLOW,
        calls: '18420',
        totalTimeMs: 758_904,
        rows: '4236600',
        nativeTimeUnit: 'milliseconds',
        blocksHit: '992',
        blocksRead: '8',
      },
      {
        key: 'q-lines',
        database: 'billing_dev',
        shape: LINES,
        calls: '2100000',
        totalTimeMs: 441_000,
        rows: '9240000',
        nativeTimeUnit: 'milliseconds',
      },
    ],
  };
}
const extensionMissing: DatabaseStatsObservationV1 = {
  v: 1,
  observedAtMs: 1,
  engineId: 'postgresql',
  scope: { database: 'billing_dev' },
  intervalBasis: basis,
  status: 'unavailable',
  group: 'statements',
  reason: 'extension_missing',
  remediation: "shared_preload_libraries = 'pg_stat_statements'",
};

function resourceHandlers(selected = descriptor) {
  const text = JSON.stringify({
    descriptor: selected,
    ownWriteRevision: 0,
    relationRevisions: [],
  });
  const digest = `sha256:${computeSha256HexDigest(text)}`;
  return {
    readResource: async () => ({
      contentType: 'application/json',
      digest,
      bytes: new TextEncoder().encode(text),
    }),
    watchResource: async () => ({ digest }),
    deviceState: () => ({ status: 'ready' as const, value: null }),
    notify: () => {},
    setUnsavedChanges: async () => {},
  };
}

/** The daemon's Action answers; the host Action boundary is the only fake. */
function daemon(observation: () => DatabaseStatsObservationV1) {
  return vi.fn(
    async ({ action }: PluginUiTestkitExecuteActionInput): Promise<JsonValue> =>
      projectNativeJsonValueForTransport(
        (() => {
          switch (action) {
            case databaseActionLocalIdV1(DATABASE_TARGETS_LIST_ACTION_ID_V1):
              return {
                targets: [descriptor],
                completeness: { complete: true },
              };
            case databaseActionLocalIdV1(DATABASE_SCHEMAS_LIST_ACTION_ID_V1):
              return {
                ok: true,
                operation: 'schemas.list',
                schemas: [{ name: 'public' }],
                completeness: { complete: true },
              };
            case databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1):
              return {
                ok: true,
                operation: 'stats.read',
                observation: observation(),
              };
            default:
              throw new Error(`unexpected Action ${String(action)}`);
          }
        })(),
      ),
  );
}

/** Opens the quieter actions of a finding or a statement. */
async function openMore(page: PluginUiTestkit) {
  await act(async () => { await page.press(await page.getByRole('button', { name: 'More' })); });
  await settle();
}

/** A ranked statement by its own text, whatever controls stand above the list. */
async function statementRow(page: PluginUiTestkit, shape: string) {
  const row = (await page.getAllByRole('button')).find(button => button.name?.includes(shape));
  if (!row) throw new Error(`No statement row reads ${shape}`);
  return row;
}

async function settle(rounds = 20) {
  for (let index = 0; index < rounds; index += 1)
    await act(async () => {
      await Promise.resolve();
    });
}

function pageContext() {
  return createSurfaceContextFixture({
    mount: {
      kind: 'destination',
      destination: {
        pluginId: 'happier.database',
        localId: 'database-workbench',
      },
      container: 'appPage',
    },
    target: { kind: 'app' },
  });
}

describe('Database Insights surfaces', () => {
  it('says why the statement statistics could not be read, in the words the App has for the failure', async () => {
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'stats-refused', mountNonce: 'stats-refused' }, authorPlugin: { id: 'happier.database', version: '0.0.0' }, surface: renderPage,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }), subPath: 'insights', surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { ...resourceHandlers(), replacePageLocation: async ({ subPath }) => subPath,
        presentActionFailure: async ({ failure }) => ({ reason: failure.errorCode === 'database_connection_refused'
          ? 'Die Datenbank hat die Verbindung abgelehnt.' : failure.errorCode, nextStep: null, technicalDetails: [] }),
        executeAction: daemon(() => { throw new PluginError({ code: 'database_connection_refused', message: 'orders.example refused the connection.' }); }) },
    });
    try {
      await settle();
      await page.press(await page.getByRole('tab', { name: 'Statements' }));
      await settle();
      expect(await page.getByText('Statement statistics could not be read')).toBeTruthy();
      expect(await page.getByText('Die Datenbank hat die Verbindung abgelehnt.')).toBeTruthy();
    } finally { await page.dispose(); }
  });

  it('recovers Queries when refreshing the empty Capture setup fails', async () => {
    const { target } = descriptor;
    if (target.kind !== 'worktree' || target.workspace.kind === 'managed') throw new Error('Expected a local Worktree database');
    const { serverId, machineId, workspaceId } = target.workspace;
    const source = { kind: 'worktree', serverId, machineId, workspaceId, projectId: target.projectKey } as const;
    let enabled = false;
    let statusUnavailable = true;
    const configure = vi.fn<Parameters<typeof createPluginUiActionControlTestHost>[0]>(async () => {
      enabled = true;
      statusUnavailable = true;
      return { ok: true, result: { ok: true, enabled } };
    });
    const control = createPluginUiActionControlTestHost(configure);
    const resources = resourceHandlers();
    const content = () => {
      if (statusUnavailable) throw new PluginError({ code: 'target_unavailable', message: 'Capture status unavailable' });
      const text = JSON.stringify(DatabaseCaptureResourceSnapshotV1Schema.parse({ view: 'queries',
        result: { ok: true, source, items: [], groups: [] }, worktreeSetup: { enabled } }));
      return { digest: `sha256:${computeSha256HexDigest(text)}`, contentType: 'application/json', bytes: new TextEncoder().encode(text) };
    };
    const isCapture = (resource: PluginUiResourceWatchReference) => typeof resource !== 'string' && 'hostRead' in resource;
    const nativeRead = daemon(statements);
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'capture-off', mountNonce: 'capture-off' }, authorPlugin: { id: 'happier.database', version: '0.0.0' }, surface: renderPage,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }), subPath: 'insights', surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { ...resources, actionControl: control.handler, replacePageLocation: async ({ subPath }) => subPath,
        watchResource: async ({ resource }) => isCapture(resource) ? { digest: content().digest } : resources.watchResource(),
        readResource: async ({ resource }) => isCapture(resource) ? content() : resources.readResource(),
        async executeAction(request) {
          if (typeof request.action === 'string' || request.action.pluginId !== DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId) return nativeRead(request);
          throw new Error('Empty Queries must use the status from its Resource snapshot');
        } },
    });
    try {
      await settle();
      await page.press(await page.getByRole('tab', { name: 'Queries' }));
      await settle();
      expect(await page.queryByText('No queries in this window'), 'The failed Capture status must stay visible').toBeUndefined();
      statusUnavailable = false;
      await page.press(await page.getByRole('button', { name: 'Try again' }));
      await settle();
      expect(await page.getByText('Capture is off')).toBeTruthy();
      expect(await page.queryByText('No queries in this window')).toBeUndefined();
      expect(await page.getByText('Records each request’s route, time, database queries and logs on this Machine.')).toBeTruthy();
      await act(async () => { await control.press('Turn on capture'); });
      await settle();
      expect(configure.mock.calls[0]?.[0].input).toEqual({ project: { serverId, machineId, projectId: target.projectKey }, enabled: true });
      expect(await page.queryByText('Capture is off')).toBeUndefined();
      expect(await page.queryByRole('button', { name: 'Turn on capture' })).toBeUndefined();
      expect(await page.queryByText('No queries in this window')).toBeUndefined();
      statusUnavailable = false;
      await page.press(await page.getByRole('button', { name: 'Try again' }));
      await settle();
      expect(await page.getByText('No queries in this window')).toBeTruthy();
      expect(await page.queryByText('If a service is still running from before Capture was turned on, restart it in Dev servers to start capturing.')).toBeDefined();
    } finally { await page.dispose(); }
  });

  it('opens a retained Capture brief in the App details pane outside the Workbench provider', async () => {
    const databaseTarget = descriptor.target;
    if (databaseTarget.kind !== 'worktree' || databaseTarget.workspace.kind === 'managed') throw new Error('Expected a local Worktree database');
    const { serverId, machineId, workspaceId } = databaseTarget.workspace;
    const captureSelection = {
      source: { kind: 'worktree' as const, serverId, machineId, workspaceId, projectId: databaseTarget.projectKey },
      databaseTarget, traceId: 'selected-trace', findingId: 'selected-finding',
      page: { limit: PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows },
    };
    const handoff = vi.fn<Parameters<typeof createPluginUiActionControlTestHost>[0]>(async () => ({
      ok: true, result: { v: 1, handoff: { kind: 'cancelled' } },
    }));
    const actionControl = createPluginUiActionControlTestHost(handoff);
    const mounted = createPluginUiTestkit({
      identity: { instanceId: 'capture-app-pane', mountNonce: 'capture-app-pane' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: defineUiSurface(() => <DetailsPane open onClose={() => undefined} title="Selected query">
        <FindingBrief captureSelection={captureSelection} />
      </DetailsPane>),
      surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ detailsPane: { available: true } }),
      handlers: { ...resourceHandlers(), actionControl: actionControl.handler },
    });
    await expect(mounted).resolves.toBeDefined();
    const page = await mounted;
    try {
      expect(await page.getByRole('group', { name: 'Details pane' })).toBeTruthy();
      await act(async () => { await actionControl.press('Ask for investigation'); });
      expect(handoff.mock.lastCall?.[0]).toMatchObject({
        action: TRIAGE_SESSION_HANDOFF_ACTION_REF_V1,
        input: { handoff: { evidence: [{ kind: 'databaseFinding', source: { captureSelection } }] } },
      });
    } finally { await page.dispose(); }
  });

  it('groups the selected Worktree queries, opens their evidence, and retains rows when a refresh fails', async () => {
    const target = descriptor.target;
    if (target.kind !== 'worktree' || target.workspace.kind === 'managed') {
      throw new Error('Expected a local Worktree database');
    }
    const source = {
      kind: 'worktree', serverId: target.workspace.serverId, machineId: target.workspace.machineId,
      workspaceId: target.workspace.workspaceId, projectId: target.projectKey,
    } as const;
    const selected = {
      id: 'captured-lines', traceId: 'captured-request', worktree: 'selected-partition',
      kind: 'query', source: 'wire', shape: LINES, at: 1, durationMs: 3, serviceName: 'web',
    } as const;
    const older = { ...selected, id: 'older', at: 0, shape: 'SELECT * FROM archive_entries' };
    const pushed = { ...selected, id: 'newest', at: 2, shape: 'SELECT * FROM new_entries' };
    const oldest = { ...selected, id: 'oldest', at: 0, serviceName: 'archive' };
    const repeated = { ...selected, id: 'repeated-lines', at: 2, serviceName: 'repeat' };
    const group = (item: typeof older) => ({
      shape: item.shape, calls: 1, p95Ms: 3, executionsPerRequest: null,
      likelyNPlusOne: false, callsite: null, exampleRequest: null,
    });
    const linesGroup = {
      ...group(selected), shapeRef: 'representative-query', calls: 3, executionsPerRequest: 3, likelyNPlusOne: true,
      exampleRequest: { traceId: selected.traceId, spanId: 'request', method: 'GET', route: '/invoices/:id' },
    };
    const cursor = { at: selected.at, id: selected.id };
    const resources = resourceHandlers();
    type QueriesReference = Extract<PluginUiResourceReference, { hostRead: 'telemetry.capture' }>;
    const watch: { reference?: QueriesReference; signal?: AbortSignal } = {};
    let resourceReads = 0;
    let watchOpens = 0;
    const commits = vi.fn();
    let groups: readonly (ReturnType<typeof group> | typeof linesGroup)[] = [linesGroup];
    let refused = false;
    let resourceUnavailable = false;
    let detailRefused = true;
    const recipient = { serverId: target.workspace.serverId, sessionId: 'running-session' };
    const handoff = vi.fn<Parameters<typeof createPluginUiActionControlTestHost>[0]>(async () => ({
      ok: true, result: { kind: 'composed', destination: { kind: 'existing', session: recipient } },
    }));
    const actionControl = createPluginUiActionControlTestHost(handoff);
    const verification = {
      observationKey: 'request',
      readBefore: { action: DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
        input: { source, databaseTarget: target, traceId: selected.traceId, page: { limit: PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows } } },
      findAfter: { action: DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1, input: { source, since: 9, page: { limit: 500 } } },
    };
    const finding = {
      v: 1, sourceRef: { pluginId: DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId, localId: 'capture-findings' },
      sourceScope: { serverId: source.serverId, machineId: source.machineId }, evidenceIdentity: 'exact-capture-finding',
      kind: 'suspected_n_plus_one', title: 'Suspected N+1 queries', normalizedShape: LINES,
      observedWindow: { fromMs: 1, toMs: 9 }, coverage: { status: 'complete' }, summary: { records: 1, calls: '3', totalTimeMs: 9 },
      exercise: 'Different parameter values within one request',
      verification,
    };
    const otherFinding = {
      ...finding,
      evidenceIdentity: 'different-request-same-shape',
      summary: { records: 1, calls: '2', totalTimeMs: 4 },
      exercise: 'Another request ran the same statement',
      verification: { ...verification, observationKey: 'sibling-request-observation' },
    };
    const content = () => {
      const input = DatabaseCaptureQueriesListInputV1Schema.parse(watch.reference?.input.input);
      const grouped = 'queryView' in input;
      const snapshot = DatabaseCaptureResourceSnapshotV1Schema.parse({
        view: 'queries', coverage: { lostObservations: 2, reason: 'next_batch_overflow' },
        result: refused ? { ok: false, status: 'unavailable', code: 'target_unavailable', reason: 'capture_source_unavailable' }
          : { ok: true, source, items: grouped ? [] : [repeated, selected],
            ...(grouped ? { groups, ...(groups.length ? { nextGroupOffset: groups.length } : {}) } : {}) },
      });
      const text = JSON.stringify(snapshot);
      return { contentType: 'application/json', digest: `sha256:${computeSha256HexDigest(text)}`, bytes: new TextEncoder().encode(text) };
    };
    const isQueriesResource = (resource: PluginUiResourceWatchReference): resource is QueriesReference =>
      typeof resource !== 'string' && 'hostRead' in resource && resource.hostRead === 'telemetry.capture';
    const capture = vi.fn(async (request: PluginUiTestkitExecuteActionInput): Promise<JsonValue> => {
      const action = typeof request.action === 'string' ? request.action : request.action.localId;
      expect(request.input).toMatchObject({ source, databaseTarget: target });
      switch (action) {
        case databaseActionLocalIdV1(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1): {
          const input = DatabaseCaptureQueriesListInputV1Schema.parse(request.input);
          const view = 'queryView' in input ? input.queryView : undefined;
          if (view && typeof view === 'object' && 'kind' in view && view.kind === 'groups') {
            expect(view).toEqual({ kind: 'groups', offset: 2 });
            return { ok: true, source, items: [], groups: [group(older)] };
          }
          if (JSON.stringify(view) === JSON.stringify({ kind: 'executions', shape: older.shape })) return { ok: true, source, items: [older] };
          expect(view).toEqual({ kind: 'executions', shapeRef: linesGroup.shapeRef });
          if (input.page?.before) {
            expect(input.page.before).toEqual(cursor);
            return { ok: true, source, items: [oldest] };
          }
          return { ok: true, source, items: [repeated, selected], nextCursor: cursor };
        }
        case databaseActionLocalIdV1(DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1):
          expect(request.input).toMatchObject({ id: selected.id });
          if (detailRefused) throw new PluginError({
            code: 'capture_source_unavailable', message: 'Capture is restarting; this query detail is temporarily unavailable.',
          });
          return { ok: true, source, detail: { sql: 'select ? : : integer as id', parameters: '[REDACTED]', error: 'Statement canceled' } };
        case databaseActionLocalIdV1(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1):
          expect(request.input).toMatchObject({ traceId: selected.traceId });
          return { ok: true, source, traceId: selected.traceId, summaries: [selected], slowChildSpans: [], logCorrelations: [],
            findings: [finding, otherFinding],
            repeatedQueries: [{ traceId: selected.traceId, requestSpanId: 'request', shape: 'select …', shapeRef: linesGroup.shapeRef,
              kind: 'suspected_n_plus_one', repetitionCount: 3, totalDatabaseTimeMs: 9,
              observationIds: [selected.id], callsites: [], explanation: 'Different parameter values within one request',
              findingEvidenceIdentity: finding.evidenceIdentity },
            { traceId: selected.traceId, requestSpanId: 'sibling-request', shape: LINES,
              kind: 'suspected_n_plus_one', repetitionCount: 2, totalDatabaseTimeMs: 4,
              observationIds: [repeated.id], callsites: [], explanation: otherFinding.exercise,
              findingEvidenceIdentity: otherFinding.evidenceIdentity }],
          };
        default:
          throw new Error(`Unexpected Capture Action ${action}`);
      }
    });
    const captureSelection = { ...verification.readBefore.input, findingId: finding.evidenceIdentity };
    const retainedFinding = DatabaseCaptureFindingDetailV1ProtocolSchema.parse({ ...finding, summary: { ...finding.summary, calls: '4' } });
    const nativeRead = daemon(statements);
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390);
    const projection = vi.spyOn(transport, 'projectNativeJsonValueForTransport');
    const renderQueries = vi.spyOn(captureQueryComponents, 'WorktreeCaptureQueries');
    const renderQueryList = vi.spyOn(hostResourceHooks, 'useLivePluginResourceProjection');
    // The private query list calls this hook once per render for its live groups resource.
    const queryListRenders = () => renderQueryList.mock.calls.filter(([resource]) => isQueriesResource(resource)).length;
    const headProjections = () => projection.mock.calls.filter(([value]) => value && typeof value === 'object'
      && 'queryView' in value && JSON.stringify(value.queryView) === '{"kind":"groups"}'
      && !JSON.stringify(value).includes('neighbor.sqlite')).length;
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'insights-capture', mountNonce: 'insights-capture' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => <Profiler id="workbench" onRender={commits}>{renderPage(context)}</Profiler>,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      subPath: 'insights',
      surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resources,
        actionControl: actionControl.handler,
        selectActionInput: async () => ({ kind: 'sessionAddress', session: recipient }),
        async watchResource({ resource, signal }) {
          if (!isQueriesResource(resource)) return resources.watchResource();
          expect(resource).toMatchObject({ input: { input: { source, databaseTarget: target } } });
          watchOpens++;
          watch.reference = resource;
          watch.signal = signal;
          return { digest: content().digest };
        },
        async readResource({ resource }) {
          if (!isQueriesResource(resource)) return resources.readResource();
          resourceReads++;
          if (resourceUnavailable) throw new PluginError({ code: 'plugin_resource_transport_unavailable' });
          return content();
        },
        executeAction: async request => {
          if (typeof request.action !== 'string' && request.action.pluginId === DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId)
            return capture(request);
          if (request.action === databaseActionLocalIdV1(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1)) {
            expect(request.input).toEqual({ captureSelection });
            return projectNativeJsonValueForTransport({ ok: true, brief: buildDatabaseFindingBriefV1(retainedFinding) });
          }
          return nativeRead(request);
        },
        replacePageLocation: async ({ subPath }) => subPath,
      },
    });
    try {
      await settle();
      expect(capture).not.toHaveBeenCalled();
      expect(watchOpens).toBe(0);
      const reads = (id: Parameters<typeof databaseActionLocalIdV1>[0]) => capture.mock.calls.filter(([request]) =>
        typeof request.action !== 'string' && request.action.localId === databaseActionLocalIdV1(id)).length;
      await page.press(await page.getByRole('tab', { name: 'Queries' }));
      await settle();
      expect(document.querySelector('[data-testid="database.insights.header"]')).toBeTruthy();
      expect(await page.getByRole('tab', { name: 'Queries' })).toBeTruthy();
      expect(reads(DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1)).toBe(0);
      expect(await page.getByText('2 observations were missed. The latest gap occurred while Capture was saving another batch.')).toBeTruthy();
      const statementRows = (await page.getAllByRole('button')).filter(row => row.name?.startsWith(`${LINES}, `));
      expect(statementRows).toHaveLength(1);
      expect(statementRows[0]?.name).toContain('3 calls');
      const before = { resourceReads, watchOpens, listActions: reads(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1) };
      // The page's last own commit can land after `settle`; count the neighbor's from a page at rest.
      await vi.waitFor(async () => {
        const seen = commits.mock.calls.length;
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
        expect(commits.mock.calls.length).toBe(seen);
      });
      const beforeNeighbor = commits.mock.calls.length;
      const afterOpen = renderQueries.mock.calls.length;
      const listAfterOpen = queryListRenders();
      expect(afterOpen).toBeGreaterThan(0);
      expect(listAfterOpen).toBeGreaterThan(0);
      // The real signed collector emits nothing for this neighboring database. A distinct host
      // reference exercises the mounted store's exact subscription selection at its transport.
      const { reference } = watch;
      if (!reference) throw new Error('Expected selected Capture watch');
      const neighbor = { ...target, source: { kind: 'sqlite_file', path: 'neighbor.sqlite' } };
      const queryInput = reference.input.input;
      if (!queryInput || typeof queryInput !== 'object' || Array.isArray(queryInput)) throw new Error('Expected selected Queries operands');
      expect(queryInput).toMatchObject({ queryView: { kind: 'groups' } });
      const neighborReference = { ...reference, input: { ...reference.input,
        input: projectNativeJsonValueForTransport({ ...queryInput, databaseTarget: neighbor }),
      } };
      const neighborDigest = `sha256:${computeSha256HexDigest('neighbor capture arrival')}` as const;
      await act(async () => page.invalidateResource(neighborReference, neighborDigest));
      await settle();
      expect(resourceReads).toBe(before.resourceReads);
      expect(commits).toHaveBeenCalledTimes(beforeNeighbor);
      expect(renderQueries).toHaveBeenCalledTimes(afterOpen);
      expect(queryListRenders()).toBe(listAfterOpen);
      expect((await page.getAllByRole('button')).some(row => row.name?.startsWith(`${pushed.shape}, `))).toBe(false);
      groups = [group(pushed), linesGroup];
      await act(async () => page.invalidateResource(reference, content().digest));
      await settle();
      const newest = (await page.getAllByRole('button')).find(row => row.name?.startsWith(`${pushed.shape}, `));
      expect(newest, JSON.stringify(before)).toBeTruthy();
      expect(before).toEqual({ resourceReads: 1, watchOpens: 1, listActions: 0 });
      expect(resourceReads).toBe(2);
      expect(reads(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1)).toBe(0);
      expect(watch.signal?.aborted).toBe(false);
      const afterPublication = renderQueries.mock.calls.length;
      const listAfterPublication = queryListRenders();
      expect.soft(listAfterPublication - listAfterOpen).toBe(1);
      await page.press(await page.getByRole('button', { name: 'Show more' }));
      await settle();
      expect((await page.getAllByRole('button')).some(row => row.name?.startsWith(`${older.shape}, `))).toBe(true);
      expect(reads(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1)).toBe(1);
      console.info('Capture head renders and projections through Show more', {
        commits: commits.mock.calls.length, projections: headProjections(),
        queries: { open: afterOpen, neighbor: 0, selected: afterPublication - afterOpen,
          continuation: renderQueries.mock.calls.length - afterPublication },
        list: { open: listAfterOpen, neighbor: 0, selected: listAfterPublication - listAfterOpen,
          continuation: queryListRenders() - listAfterPublication },
      });
      expect.soft(headProjections()).toBe(1);
      const row = (await page.getAllByRole('button')).find(item => item.name?.startsWith(`${LINES}, `));
      if (!row) throw new Error('Expected the captured statement group');
      await page.press(row);
      await settle();
      expect(document.querySelector('[data-testid="database.insights.header"]')).toBeFalsy();
      expect(await page.queryAllByRole('tab')).toHaveLength(0);
      expect(await page.getByText('Likely N+1')).toBeTruthy();
      await act(async () => { await actionControl.press('Send brief'); });
      const selectedBrief = SessionInputHandoffInputV1Schema.parse(handoff.mock.lastCall?.[0].input);
      expect(JSON.parse(selectedBrief.input.forgeEvidence!.items[0]!.text)).toEqual({ currentDetail: retainedFinding, verification });
      handoff.mockResolvedValueOnce({ ok: true, result: { v: 1, handoff: { kind: 'unavailable', reason: 'evidenceInvalid' },
        failure: { codes: ['capture_read_expired'] } } });
      await act(async () => { await actionControl.press('Ask for investigation'); });
      expect(handoff.mock.lastCall?.[0].action).toEqual(TRIAGE_SESSION_HANDOFF_ACTION_REF_V1);
      const configured = handoff.mock.lastCall?.[0].input;
      const parsed = TriageSessionHandoffInputV1Schema.parse(configured && typeof configured === 'object' && 'handoff' in configured
        ? configured.handoff : undefined);
      expect(parsed).toMatchObject({
        configuredActionId: 'investigate', sessionChoice: { kind: 'new' }, agentChoice: { kind: 'configured' },
        delivery: 'compose', context: { kind: 'databaseFinding', workspace: target.workspace },
        evidence: [{ kind: 'databaseFinding', source: { captureSelection } }],
      });
      expect(await page.queryByText('This finding has expired. Select a current finding in Insights.')).toBeTruthy();
      handoff.mockClear();
      // Said for a person, not the capture's evidence wording (DESIGN-ACCEPT-DBW-1214 round 3).
      expect(await page.queryByText('9 ms in the database')).toBeTruthy();
      expect(reads(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1)).toBe(1);
      await page.press(await page.getByRole('button', { name: 'Show older' }));
      await settle();
      const executions = (await page.getAllByRole('button')).filter(item =>
        ['repeat', 'web', 'archive'].some(service => item.name?.endsWith(`, ${service}`)));
      expect(executions).toHaveLength(3);
      const executionRow = (await page.getAllByRole('button')).find(item => item.name?.endsWith(', web'));
      expect(executionRow?.name).not.toContain('SELECT');
      if (!executionRow) throw new Error('Expected the selected execution');
      await page.press(executionRow);
      await settle();
      expect(await page.queryByText('Capture is restarting; this query detail is temporarily unavailable.')).toBeTruthy();
      detailRefused = false;
      await page.press(await page.getByRole('button', { name: 'Try again' }));
      await settle();
      expect(await page.queryByText('SELECT ?::integer AS id')).toBeTruthy();
      expect(await page.queryByText('[REDACTED]')).toBeTruthy();
      expect(await page.queryByText('Statement canceled')).toBeTruthy();
      expect(reads(DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1)).toBe(2);
      expect(reads(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1)).toBe(1);
      await page.press(await page.getByRole('button', { name: 'Inspect request' }));
      await settle();
      const selectedFinding = (await page.getAllByRole('button')).find(item => item.name?.includes(`${LINES} × 3`));
      if (!selectedFinding) throw new Error('Expected the selected request finding');
      await page.press(selectedFinding);
      await settle();
      // Two findings of this request, told apart by "× 3" and "× 2"; neither shows the evidence wording.
      expect(document.body.textContent).not.toContain('Different parameter values within one request');
      expect(handoff).not.toHaveBeenCalled();
      await act(async () => { await actionControl.press('Send brief'); });
      const composed = SessionInputHandoffInputV1Schema.parse(handoff.mock.lastCall?.[0].input);
      expect(composed).toMatchObject({ delivery: 'compose', sessionChoice: {
        kind: 'existing', session: { selector: 'sessions', addresses: [recipient] },
      } });
      expect(JSON.parse(composed.input.forgeEvidence!.items[0]!.text)).toEqual({ currentDetail: retainedFinding, verification });
      expect(reads(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1)).toBe(2);
      expect(document.querySelector('[data-testid="database.insights.header"]')).toBeFalsy();
      expect(await page.queryAllByRole('tab')).toHaveLength(0);
      await page.press(await page.getByRole('button', { name: 'Queries' }));
      await settle();
      expect(document.querySelector('[data-testid="database.insights.header"]')).toBeTruthy();
      await page.press(await page.getByRole('tab', { name: 'Statements' }));
      await settle();
      expect(watch.signal?.aborted).toBe(true);
      const closedReads = resourceReads;
      groups = [];
      await act(async () => page.invalidateResource(reference, content().digest));
      await settle();
      expect(resourceReads).toBe(closedReads);
      expect(watchOpens).toBe(1);
      await page.press(await page.getByRole('tab', { name: 'Queries' }));
      await settle();
      expect(await page.queryByText('No queries in this window')).toBeTruthy();
      refused = true;
      await act(async () => page.invalidateResource(reference, content().digest));
      await settle();
      expect(await page.queryByText('capture_source_unavailable')).toBeTruthy();
      await page.press(await page.getByRole('button', { name: 'Details' }));
      expect(await page.queryByText('target_unavailable')).toBeTruthy();
      refused = false;
      await page.press(await page.getByRole('button', { name: 'Try again' }));
      await settle();
      expect(await page.queryByText('No queries in this window')).toBeTruthy();
      expect(reads(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1)).toBe(3);

      resourceUnavailable = true;
      groups = [group(pushed)];
      await act(async () => page.invalidateResource(reference, content().digest));
      await settle();
      expect(await page.queryByText('No queries in this window')).toBeUndefined();
      resourceUnavailable = false;
      await page.press(await page.getByRole('button', { name: 'Try again' }));
      await settle();
      expect((await page.getAllByRole('button')).some(row => row.name?.startsWith(`${pushed.shape}, `))).toBe(true);

      resourceUnavailable = true;
      groups = [group(older)];
      await act(async () => page.invalidateResource(reference, content().digest));
      await settle();
      expect((await page.getAllByRole('button')).some(row => row.name?.startsWith(`${pushed.shape}, `))).toBe(true);
      expect(await page.queryByRole('button', { name: 'Try again' })).toBeTruthy();

      // A statement opened from an older page stays open when new traffic starts the list again at its newest page.
      resourceUnavailable = false;
      groups = [group(pushed), linesGroup];
      await page.press(await page.getByRole('button', { name: 'Try again' }));
      await settle();
      await page.press(await page.getByRole('button', { name: 'Show more' }));
      await settle();
      const olderRow = (await page.getAllByRole('button')).find(row => row.name?.startsWith(`${older.shape}, `));
      if (!olderRow) throw new Error('Expected the statement on the older page');
      await page.press(olderRow);
      await settle();
      expect(document.querySelector('[data-testid="database.insights.header"]')).toBeFalsy();
      groups = [{ ...group(pushed), calls: 2 }, linesGroup];
      await act(async () => page.invalidateResource(reference, content().digest));
      await settle();
      expect(document.querySelector('[data-testid="database.insights.header"]'), 'the opened statement stays').toBeFalsy();
      // Clearing the capture takes it away with everything else.
      groups = [];
      await act(async () => page.invalidateResource(reference, content().digest));
      await settle();
      expect(await page.queryByText('No queries in this window')).toBeTruthy();
    } finally {
      renderQueryList.mockRestore();
      renderQueries.mockRestore();
      projection.mockRestore();
      width.mockRestore();
      await page.dispose();
    }
  });

  it('reads Statements when the retained Insights surface becomes active', async () => {
    const nativeRead = daemon(statements);
    let active = false;
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'retained-statements', mountNonce: 'retained-statements' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => renderPage({ ...context, activity: { active } }),
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      subPath: 'insights',
      surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { ...resourceHandlers(), executeAction: nativeRead },
    });
    const statsReads = () => nativeRead.mock.calls.filter(([request]) =>
      request.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1));
    try {
      await settle();
      expect(statsReads()).toHaveLength(0);
      active = true;
      await act(async () => { await page.updateSurface(pageContext()); });
      await settle();
      expect(statsReads()).toHaveLength(1);
      expect(await page.getByRole('button', { name: SLOW })).toBeTruthy();
    } finally {
      await page.dispose();
    }
  });

  it('opens the selected statement and its actions in the host details pane', async () => {
    const renderStatement = vi.fn();
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1440);
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800);
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'hosted-statement', mountNonce: 'hosted-statement' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => {
        const environment = projectHappierUiEnvironment(context.surface);
        const root = renderPage(context);
        if (!isValidElement<{ children: ReactNode }>(root)) throw new Error('Expected the mounted Workbench entry');
        return cloneElement(root, undefined, <HappierUiEnvironmentProvider environment={{ ...environment, localization: {
          ...environment.localization,
          translate: (key, fallback, values) => {
            if (key === 'plugins.database.insights.explainHint') renderStatement();
            return environment.localization.translate(key, fallback, values);
          },
        } }}>{root.props.children}</HappierUiEnvironmentProvider>);
      },
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      subPath: 'insights',
      surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ detailsPane: { available: true } }),
      handlers: {
        ...resourceHandlers(),
        executeAction: daemon(statements),
        actionControl: createPluginUiActionControlTestHost(async () => { throw new Error('No action pressed'); }).handler,
        replacePageLocation: async ({ subPath }) => subPath,
      },
    });
    try {
      await settle();
      await act(async () => { await page.press(await page.getByRole('button', { name: SLOW })); });
      expect(await page.getByRole('group', { name: 'Details pane' })).toBeTruthy();
      expect(await page.getByRole('button', { name: 'More' })).toBeTruthy();
      const rendersOnOpen = renderStatement.mock.calls.length;
      renderStatement.mockClear();
      await act(async () => { await page.press(await page.getByRole('button', { name: LINES })); });
      expect(await page.getByRole('group', { name: 'Calls: 2.1M' })).toBeTruthy();
      expect({ open: rendersOnOpen, change: renderStatement.mock.calls.length }).toEqual({ open: 1, change: 1 });
    } finally {
      await page.dispose();
      width.mockRestore();
      height.mockRestore();
    }
  });

  it.each([{ dialect: 'MySQL', disclosed: true }, { dialect: 'MariaDB', disclosed: false }] as const)(
    'shows the MySQL prepared statement limitation only for MySQL ($dialect sample)', async ({ dialect, disclosed }) => {
      const selected: DatabaseDescriptorV1 = { ...descriptor, engine: 'mysql' };
      const sample: ReturnType<typeof statements> = {
        ...statements(), engineId: 'mysql',
        coverage: dialect === 'MariaDB' ? { status: 'partial', reasons: ['reset_marker_unavailable'] } : { status: 'complete' },
      };
      const previous = { engineId: sample.engineId, coverage: sample.coverage, intervalBasis: sample.intervalBasis,
        observedAtMs: sample.observedAtMs - 1, rows: [{ ...sample.data[0]!, calls: '18000', totalTimeMs: 741_904, rows: '4140000' }] };
      const lastLook: HostDatabaseLastLook = {
        observe: observation => ({ persistenceError: null,
          comparison: observation.status === 'available' ? compareDatabaseStatsCountersV1(previous, {
            engineId: observation.engineId, coverage: observation.coverage, intervalBasis: observation.intervalBasis,
            observedAtMs: observation.observedAtMs, rows: observation.data,
          }) : { status: 'unavailable', reason: observation.reason },
        }),
      };
      const page = await createPluginUiTestkit({
        identity: { instanceId: 'statement-coverage', mountNonce: 'statement-coverage' },
        authorPlugin: { id: 'happier.database', version: '0.0.0' },
        surface: context => <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)}
          presentationHost={{ ...findingActionPresentation, databaseWorkbench: {
            activityResource: () => { throw new Error('Statements must not acquire Activity'); },
            lastLook: () => lastLook,
          } }}>{renderPage(context)}</PluginUiHostPresentationScope>,
        launchInput: projectNativeJsonValueForTransport({ scope, descriptor: selected }),
        subPath: 'insights',
        surfaceContext: { ...pageContext(), accountScope: { serverId: scope.workspace.serverId, accountId: scope.accountId } },
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
        handlers: { ...resourceHandlers(selected), executeAction: daemon(() => sample) },
      });
      try {
        await settle();
        expect(await page.getByText(SLOW)).toBeTruthy();
        expect(Boolean(await page.queryByText('MySQL statement statistics can omit prepared statements.'))).toBe(disclosed);
        expect((await page.queryAllByRole('group')).map(group => group.name)).toEqual(
          expect.arrayContaining([expect.stringMatching(/^Calls: 420.*since your last look/)]),
        );
      } finally { await page.dispose(); }
    },
  );

  it('pushes an opened statement as the whole page on a phone, without the list’s summary above it', async () => {
    const presentationHost: PluginUiPresentationHost = {
      renderCodeBlock: () => null, renderIcon: () => null, renderMarkdown: () => null, renderPopover: () => null,
      databaseWorkbench: {
        activityResource: () => { throw new Error('Statements must not acquire Activity'); },
        lastLook: () => ({
          observe: () => ({ comparison: { status: 'available', fromMs: 0, toMs: 1, missingKeys: [], rows: [
            { key: 'q-slow', calls: '420', totalTimeMs: 17_000, rows: '96600', meanTimeMs: 40.5 },
          ] }, persistenceError: null }),
        }),
      },
    };
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'pushed-statement', mountNonce: 'pushed-statement' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)}
        presentationHost={presentationHost}>{renderPage(context)}</PluginUiHostPresentationScope>,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      subPath: 'insights',
      surfaceContext: { ...pageContext(), accountScope: { serverId: scope.workspace.serverId, accountId: scope.accountId } },
      // The app's phone host: a details pane host whose pane is not beside the page, so an opened item pushes.
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ detailsPane: { available: false } }),
      handlers: {
        ...resourceHandlers(), replacePageLocation: async ({ subPath }) => subPath,
        executeAction: daemon(statements),
      },
    });
    const summary = async () => (await page.queryAllByRole('group')).filter(group => group.name?.startsWith('Costliest statement: '));
    try {
      await settle();
      expect(await summary()).toHaveLength(1);
      expect((await page.queryAllByRole('group')).map(group => group.name)).toEqual(
        // A statement the last look did not have is counted by name, never left out of a bare total.
        expect.arrayContaining([expect.stringMatching(/^Calls: 420.*since your last look · 1 new$/i)]),
      );
      await act(async () => { await page.press(await page.getByRole('button', { name: SLOW })); });
      await settle();
      expect(await page.getByRole('button', { name: 'More' })).toBeTruthy();
      // The Insights title and its tabs belong to the list; the statement is the page now.
      expect(document.querySelector('[data-testid="database.insights.header"]')).toBeNull();
      expect(await page.queryByRole('tab', { name: 'Activity' })).toBeUndefined();
      expect(await summary()).toHaveLength(0);
    } finally { await page.dispose(); }
  });

  it.each([true, false])('shows a rejected Last Look save with prior baseline %s', async prior => {
    const presentationHost: PluginUiPresentationHost = {
      renderCodeBlock: () => null, renderIcon: () => null, renderMarkdown: () => null, renderPopover: () => null,
      databaseWorkbench: {
        activityResource: () => { throw new Error('Statements must not acquire Activity'); },
        lastLook: () => ({
          observe: () => ({
            comparison: prior
              ? { status: 'available', fromMs: 1000, toMs: 2000, missingKeys: [], rows: [] }
              : { status: 'unavailable', reason: 'previous_sample_required' },
            persistenceError: new Error('device storage unavailable'),
          }),
        }),
      },
    };
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'rejected-last-look', mountNonce: 'rejected-last-look' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)}
        presentationHost={presentationHost}>{renderPage(context)}</PluginUiHostPresentationScope>,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      subPath: 'insights',
      surfaceContext: { ...pageContext(), accountScope: { serverId: scope.workspace.serverId, accountId: scope.accountId } },
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resourceHandlers(), replacePageLocation: async ({ subPath }) => subPath,
        executeAction: daemon(statements),
      },
    });
    try {
      await settle();
      expect(await page.getByText(SLOW)).toBeTruthy();
      expect(await page.queryByText('This look could not be saved for next time.')).toBeTruthy();
      expect(await page.queryByText('your first look; changes show next time')).toBeUndefined();
      expect(document.body.textContent?.includes('compared with your last look')).toBe(prior);
    } finally { await page.dispose(); }
  });

  it.each([
    { reason: 'comparison_unavailable', message: 'comparison unavailable for this sample' },
    { reason: 'visibility_restricted', message: 'Last look needs permission to read all statement statistics.' },
  ] as const)('keeps current statements visible when Last Look is unavailable with $reason', async ({ reason, message }) => {
    const presentationHost: PluginUiPresentationHost = {
      renderCodeBlock: () => null, renderIcon: () => null, renderMarkdown: () => null, renderPopover: () => null,
      databaseWorkbench: {
        activityResource: () => { throw new Error('Statements must not acquire Activity'); },
        lastLook: () => ({
          observe: () => ({ comparison: { status: 'unavailable', reason }, persistenceError: null }),
        }),
      },
    };
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'incomparable-statements', mountNonce: 'incomparable-statements' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)}
        presentationHost={presentationHost}>{renderPage(context)}</PluginUiHostPresentationScope>,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      subPath: 'insights',
      surfaceContext: { ...pageContext(), accountScope: { serverId: scope.workspace.serverId, accountId: scope.accountId } },
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resourceHandlers(), replacePageLocation: async ({ subPath }) => subPath,
        executeAction: daemon(statements),
      },
    });
    try {
      await settle();
      expect(await page.getByText(SLOW)).toBeTruthy();
      expect(await page.queryByText(message)).toBeTruthy();
      expect(await page.queryByText('statistics restarted since your last look')).toBeUndefined();
      // Without a comparison the glance row still leads, with the totals shown (review D-7b).
      expect((await page.queryAllByRole('group')).map(group => group.name)).toEqual(
        expect.arrayContaining([expect.stringMatching(/^Calls: .*in the statements shown/i)]),
      );
    } finally { await page.dispose(); }
  });

  it.each([
    { engineId: 'postgresql', unavailableReason: undefined, unavailableText: undefined },
    { engineId: 'sqlite', unavailableReason: 'unsupported_group', unavailableText: 'Live activity isn’t available for this database.' },
    { engineId: 'postgresql', unavailableReason: 'visibility_restricted', unavailableText: 'This connection cannot read live activity.' },
    { engineId: 'mysql', unavailableReason: undefined, unavailableText: undefined, restricted: true },
    { engineId: 'postgresql', unavailableReason: undefined, unavailableText: undefined, cancel: true },
  ] as const)('reports the selected Activity after a manual refresh on $engineId ($unavailableReason)', async ({ engineId, unavailableReason, unavailableText, ...variant }) => {
    const restricted = 'restricted' in variant;
    const cancellable = 'cancel' in variant;
    let cancelled = false;
    const selected: DatabaseDescriptorV1 = { ...descriptor, engine: engineId, ...(cancellable ? {
      access: { canRead: true, canWrite: true },
      capabilities: [{ operation: 'activity.cancel', available: true }],
    } : {}) };
    let cancelStatus: 'signal_failed' | 'signal_sent' = 'signal_failed';
    const actionControl = createPluginUiActionControlTestHost(async () => {
      cancelled = cancelStatus === 'signal_sent';
      return { ok: true, result: { ok: true, operation: 'activity.cancel', status: cancelStatus } };
    });
    const activityReads = vi.fn((): DatabaseStatsObservationV1 => ({
      v: 1, engineId, observedAtMs: Date.parse('2026-11-17T14:05:00Z'),
      scope: { database: 'billing_dev' }, intervalBasis: { ...basis, selectionKey: 'activity' },
      group: 'activity',
      ...(unavailableReason ? { status: 'unavailable', reason: unavailableReason }
        : { status: 'available', coverage: restricted
          ? { status: 'partial', reasons: ['partial_observation', 'visibility_restricted'] }
          : { status: 'complete' }, completeness: { complete: true },
          data: cancellable && !cancelled ? [{ key: 'waiter', state: 'active', shape: 'SELECT pg_sleep($1)',
            queryStartedAt: '2026-11-17T14:00:20Z', blockingKeys: [] }] : [] }),
    }));
    const nativeRead = daemon(statements);
    const activityRead = daemon(activityReads);
    const presentationHost: PluginUiPresentationHost = {
      renderActionControl: () => null,
      renderCodeBlock: () => null, renderIcon: () => null, renderMarkdown: () => null, renderPopover: () => null,
      databaseWorkbench: {
        useActivityRefreshIntervalMs: () => 0,
        activityResource: source => {
          let snapshot = { value: null as Awaited<ReturnType<typeof source.read>> | null, loading: true, error: null };
          const listeners = new Set<() => void>();
          return {
            getSnapshot: () => snapshot,
            subscribe: listener => {
              listeners.add(listener);
              return () => { listeners.delete(listener); };
            },
            refresh: async () => {
              const value = await source.read({ signal: new AbortController().signal });
              snapshot = { value, loading: false, error: null };
              for (const listener of listeners) listener();
            },
            retainAutoRefresh: () => () => {}, invalidate: () => {}, dispose: () => {},
          };
        },
        lastLook: () => ({
          observe: () => ({ comparison: { status: 'unavailable', reason: 'previous_sample_required' }, persistenceError: null }),
        }),
      },
    };
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'manual-activity', mountNonce: 'manual-activity' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)}
        presentationHost={presentationHost}>{renderPage(context)}</PluginUiHostPresentationScope>,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor: selected }),
      subPath: 'insights',
      surfaceContext: pageContext(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resourceHandlers(selected), actionControl: actionControl.handler, replacePageLocation: async ({ subPath }) => subPath,
        executeAction: call => JSON.stringify(call.input).includes('"group":"activity"')
          ? activityRead(call) : nativeRead(call),
      },
    });
    try {
      await settle();
      await page.press(await page.getByRole('tab', { name: 'Activity' }));
      await settle();
      expect(activityReads).not.toHaveBeenCalled();
      await page.press(await page.getByRole('button', { name: 'Refresh' }));
      await settle();
      expect(activityReads).toHaveBeenCalledTimes(1);
      if (cancellable) {
        expect(await page.getByText('SELECT pg_sleep($1)')).toBeTruthy();
        await act(async () => actionControl.press('Cancel activity'));
        expect(await page.getByText('The database could not cancel this query.')).toBeTruthy();
        expect(activityReads).toHaveBeenCalledTimes(1);
        cancelStatus = 'signal_sent';
        await act(async () => actionControl.press('Cancel activity'));
        await settle();
        expect(activityReads).toHaveBeenCalledTimes(2);
        expect(await page.queryByText('SELECT pg_sleep($1)')).toBeUndefined();
      }
      if (unavailableText) {
        expect(await page.getByText(unavailableText)).toBeTruthy();
        expect(await page.queryByText('No statement statistics')).toBeUndefined();
      } else {
        expect(await page.getByText(`as of ${formatMoment(activityReads.mock.results[0].value.observedAtMs)}`)).toBeTruthy();
        if (restricted) {
          expect(await page.getByText('No activity is visible to this connection.')).toBeTruthy();
          expect(await page.queryByText('Nothing is running right now')).toBeUndefined();
        }
      }
    } finally { await page.dispose(); }
  });

  it('holds the Statements Refresh button busy until its read settles', async () => {
    const nativeRead = daemon(statements);
    let resolveOpen!: () => void;
    let resolveRefresh!: () => void;
    const opening = new Promise<void>(resolve => { resolveOpen = resolve; });
    const pending = new Promise<void>(resolve => { resolveRefresh = resolve; });
    let holdRefresh = false;
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'statement-refresh', mountNonce: 'statement-refresh' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderPage,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      subPath: 'insights',
      surfaceContext: pageContext(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { ...resourceHandlers(), executeAction: async call => {
        if (call.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1)) await (holdRefresh ? pending : opening);
        return nativeRead(call);
      } },
    });
    try {
      await settle();
      const refresh = () => document.querySelector('[aria-label="Refresh"]');
      expect(await page.queryByText(SLOW)).toBeUndefined();
      expect(refresh()?.getAttribute('aria-busy')).toBeNull();
      resolveOpen();
      await settle();
      expect(await page.getByText(SLOW)).toBeTruthy();
      holdRefresh = true;
      await page.press(await page.getByRole('button', { name: 'Refresh' }));
      await settle();
      expect(refresh()?.getAttribute('aria-busy')).toBe('true');
      resolveRefresh();
      await settle();
      expect(refresh()?.getAttribute('aria-busy')).toBeNull();
    } finally { resolveOpen(); resolveRefresh(); await page.dispose(); }
  });

  it.each(['complete', 'page', 'instrumentation_disabled', 'visibility_restricted'] as const)(
    'renders the Activity waiter and blocker while the schema rail wait is pending (%s)', async condition => {
    const isPage = condition === 'page';
    const coverage = isPage ? 'complete' : condition;
    let idleOnly = false;
    const idle = { key: 'idle-old', state: 'idle', queryStartedAt: '2026-11-17T13:00:00Z', blockingKeys: [] };
    const activity = (): DatabaseStatsObservationV1 => ({
      v: 1, engineId: coverage === 'complete' ? 'postgresql' : 'mysql', observedAtMs: Date.parse('2026-11-17T14:05:00Z'),
      scope: { database: 'billing_dev' }, intervalBasis: { ...basis, selectionKey: 'activity' },
      status: 'available', group: 'activity', coverage: coverage === 'complete' ? { status: 'complete' } : { status: 'partial', reasons: [coverage] },
      completeness: isPage
        ? { complete: false, reason: 'page', continuation: { kind: 'stats', offset: WORKBENCH_DISPLAY_PAGE_ROWS } }
        : { complete: true },
      data: idleOnly ? [idle] : [
        { key: 'holder', state: 'idle in transaction', shape: 'UPDATE invoices SET status = $1 WHERE id = $2',
          queryStartedAt: '2026-11-17T14:04:59Z', transactionStartedAt: '2026-11-17T13:58:48Z', blockingKeys: [] },
        { key: 'waiter', state: 'active', shape: 'UPDATE invoices SET paid_at = now() WHERE id = $1', waitClass: 'Lock',
          queryStartedAt: '2026-11-17T14:00:20Z', blockingKeys: ['holder'],
          locks: [{ mode: 'AccessShareLock', granted: false, relation: 'public.invoices' }] },
        ...Array.from({ length: isPage ? WORKBENCH_DISPLAY_PAGE_ROWS - 2 : 0 }, (_, index) => ({
          key: `idle-${index}`, state: idle.state, blockingKeys: [],
          ...(index === 0 ? { queryStartedAt: idle.queryStartedAt } : {}),
        })),
      ],
    });
    const nativeRead = daemon(statements);
    const activityRead = daemon(activity);
    let catalogueRequested = false;
    let resolveCatalogue!: (value: JsonValue) => void;
    const catalogue = new Promise<JsonValue>(resolve => { resolveCatalogue = resolve; });
    const presentationHost: PluginUiPresentationHost = {
      renderCodeBlock: () => null, renderIcon: () => null, renderMarkdown: () => null, renderPopover: () => null,
      databaseWorkbench: {
        useActivityRefreshIntervalMs: () => 0,
        activityResource: source => {
          let snapshot = { value: null as Awaited<ReturnType<typeof source.read>> | null, loading: true, error: null };
          const listeners = new Set<() => void>();
          return {
            getSnapshot: () => snapshot,
            subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
            refresh: async () => {
              snapshot = { value: await source.read({ signal: new AbortController().signal }), loading: false, error: null };
              for (const listener of listeners) listener();
            },
            retainAutoRefresh: () => () => {}, invalidate: () => {}, dispose: () => {},
          };
        },
        lastLook: () => ({
          observe: () => ({ comparison: { status: 'unavailable', reason: 'previous_sample_required' }, persistenceError: null }),
        }),
      },
    };
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(390);
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'activity-holder', mountNonce: 'activity-holder' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)}
        presentationHost={presentationHost}>{renderPage(context)}</PluginUiHostPresentationScope>,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      subPath: 'insights',
      surfaceContext: pageContext(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resourceHandlers(), replacePageLocation: async ({ subPath }) => subPath,
        executeAction: call => {
          if (call.action === databaseActionLocalIdV1(DATABASE_RELATIONS_LIST_ACTION_ID_V1)) {
            catalogueRequested = true;
            return catalogue;
          }
          return JSON.stringify(call.input).includes('"group":"activity"') ? activityRead(call) : nativeRead(call);
        },
      },
    });
    try {
      await settle();
      expect(catalogueRequested).toBe(true);
      await page.press(await page.getByRole('tab', { name: 'Activity' }));
      await settle();
      await page.press(await page.getByRole('button', { name: 'Refresh' }));
      await settle();
      if (coverage === 'instrumentation_disabled') {
        expect(await page.getByText('Metadata lock activity is unavailable')).toBeTruthy();
      } else if (coverage === 'visibility_restricted') {
        expect(await page.getByText('Activity visibility is limited')).toBeTruthy();
      }
      // The table's one-line row carries the statement and the hold; a row named only "Idle in a transaction" hides both.
      const names = (await page.queryAllByRole('button')).map(target => target.name ?? '');
      // Who it holds up leads the line, so a truncated row still says so before its statement.
      expect(names.some(name => name.startsWith('Idle in a transaction, Blocking 1 other · UPDATE invoices'))).toBe(true);
      expect(names).toEqual(expect.arrayContaining([
        expect.stringMatching(/^Waiting, lock · public\.invoices · UPDATE invoices SET paid_at/),
      ]));
      if (coverage === 'complete') {
        // The statement is its own run of code after the words that say what the session waits on.
        expect(await page.queryByText('UPDATE invoices SET paid_at = now() WHERE id = $1')).toBeTruthy();
        // The phone row keeps how long each session has run as its trailing fact (lab dbInsights/activityp: 6:12, 4:40).
        expect(await page.queryByText('4:40')).toBeTruthy();
      }
      const summary = (await page.queryAllByRole('group')).map(group => group.name);
      if (isPage) {
        expect(summary).toContain(`Other connections sampled: ${WORKBENCH_DISPLAY_PAGE_ROWS}, 1 waiting · ${WORKBENCH_DISPLAY_PAGE_ROWS - 2} idle · 1 idle in a transaction`);
        expect(summary).toContain('Waiting on others in this sample: 1');
        expect(summary).toContain('Longest running in this sample: 6:12, Idle in a transaction');
      } else {
        expect(summary).toContain('Other connections: 2, 1 waiting · 1 idle in a transaction');
        expect(summary).toContain('Waiting on others: 1');
      }
      if (condition === 'complete') {
        idleOnly = true;
        await page.press(await page.getByRole('button', { name: 'Refresh' }));
        await settle();
        const idleSummary = (await page.queryAllByRole('group')).map(group => group.name);
        expect(idleSummary).toContain('Other connections: 1, 1 idle');
        expect(idleSummary.some(name => name?.startsWith('Longest running'))).toBe(false);
      }
    } finally {
      width.mockRestore();
      resolveCatalogue({ ok: true, operation: 'relations.list', relations: [], completeness: { complete: true } });
      await page.dispose();
    }
  });

  it('uses one observation per Findings Refresh and explains the listed statement in detail', async () => {
    const statsId = databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1);
    const listId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1);
    const detailId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1);
    const sourceScope = { serverId: descriptor.placement.serverId, machineId: descriptor.placement.machineId };
    const source = { v: 1, subject: projectAutomationDatabaseFindingSubjectV1(sourceScope.serverId, descriptor.target), sourceScope } as const;
    const invocation = { chosenMachine: { machineId: sourceScope.machineId, installationId: descriptor.placement.installationId } };
    const frequent = { ...statements().data[0]!, calls: '100000', totalTimeMs: 5_000_000 };
    const competitor = { ...statements().data[1]!, calls: '300000', totalTimeMs: 14_000_000 };
    const expensiveCall = { ...competitor, calls: '100000', totalTimeMs: 16_000_000 };
    const admissions: unknown[] = [];
    let rankingReads = 0;
    let selectedReads = 0;
    let unavailable = true;
    let overtaken = false;
    let changeBetweenReads = false;

    const resources: NonNullable<PluginTestServicesFixture['resources']> = {
      ...createTestResourceInvocationContext(invocation).resources,
      async invokeDemand({ input }) {
        const operation = DatabaseOperationInputV1Schema.parse(input);
        if (operation.operation !== 'stats.read' || operation.request.group !== 'statements') throw new Error('Expected statement statistics');
        if (unavailable) return { sourceScope, result: { ok: true, operation: 'stats.read', observation: extensionMissing } };
        const key = operation.request.selection.statementKey;
        if (key !== undefined) selectedReads++;
        else rankingReads++;
        const data = key === frequent.key ? [frequent]
          : overtaken || (changeBetweenReads && rankingReads > 1) ? [expensiveCall, frequent]
          : [competitor, frequent];
        return { sourceScope, result: { ok: true, operation: 'stats.read', observation: { ...statements(), observedAtMs: Date.now(), data } } };
      },
    };
    const admit = async () => ({ access: { canRead: true, canWrite: false } });
    const runtime = createDatabaseRuntime({ admit, async resolve() { throw new Error('Expected held database demand'); } });
    const plugin = definePlugin({ id: 'happier.database', version: '0.0.0',
      inputTypes: databaseInputTypes, resources: databaseOptionResources,
      actions: { ...createDatabaseActions({ ...runtime, ...createDatabaseInsightProducers({ executeResolvedOperation: runtime.executeResolvedOperation, admit }) }),
        [DATABASE_FINDING_SETUP_LOCAL_ID]: databaseFindingEventSetupAction },
    });
    let definition: object;
    const actions = {
      async execute(action: string, input: unknown) {
        if (action === 'automation.event.sources.list') return { kind: 'page', nextCursor: null, revision: '1', definitions: [definition] };
        if (action === 'automation.event.admit') {
          admissions.push(input);
          return { results: [{ kind: 'admitted', checkpointSafe: true, runId: 'run-' + admissions.length }] };
        }
        throw new Error('Unexpected Home Action ' + action);
      },
    } as NonNullable<PluginTestServicesFixture['actions']>;
    const unexpectedEvent = (): never => { throw new Error('Expected checkpointed event admission'); };
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
      logger: { debug() {}, info() {}, warn() {}, error() {}, diagnostic() {} },
      resources, actions, events: { plugin: { emit: unexpectedEvent, subscribe: unexpectedEvent },
        host: { subscribe: unexpectedEvent }, readCheckpointedSourceAutomation: () => true },
    } });
    try {
      const { sourceInstanceId, sourceContractVersion, sourceConfig } = await kit.invokeAction(
        DATABASE_FINDING_SETUP_LOCAL_ID, source, invocation,
      ) as { sourceInstanceId: string; sourceContractVersion: number; sourceConfig: unknown };
      definition = { sourceInstanceId, sourceContractVersion, sourceConfig, automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'findings', triggerRevision: 1,
        eventRef: DATABASE_FINDING_EVENT_REF, sourceSelectorId: '22222222-2222-4222-8222-222222222222',
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: { pluginId: 'happier.database',
          machineId: sourceScope.machineId, materializationId: 'fixture' } }, filter: null, maximumObservationAgeMs: null };
      const fallback = daemon(statements);
      const page = await createPluginUiTestkit({
        identity: { instanceId: 'findings-refresh', mountNonce: 'findings-refresh' },
        authorPlugin: plugin.manifest, surface: renderPage, subPath: 'insights', surfaceContext: pageContext(),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
        launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
        handlers: { ...resourceHandlers(), replacePageLocation: async ({ subPath }) => subPath,
          executeAction: async call => [statsId, listId, detailId].some(id => id === call.action)
            ? projectNativeJsonValueForTransport(await kit.invokeAction(String(call.action), call.input ?? null, invocation))
            : fallback(call) },
      });
      try {
        await page.press(await page.getByRole('tab', { name: 'Findings' }));
        await settle();
        expect(await page.queryByText('This needs PostgreSQL’s pg_stat_statements extension. Add it to this database and this list fills in.')).toBeTruthy();
        expect(admissions).toHaveLength(0);

        unavailable = false;
        await page.press(await page.getByRole('button', { name: 'Refresh' }));
        await settle();
        rankingReads = 0;
        admissions.length = 0;
        changeBetweenReads = true;
        await page.press(await page.getByRole('button', { name: 'Refresh' }));
        await settle();
        const shape = displayDatabaseStatementShape(SLOW);
        const row = (await page.getAllByRole('button')).find(button => button.name?.includes(shape));
        const reason = row?.name?.slice(shape.length + 2);
        expect.soft(rankingReads, 'one ranked sample per Refresh').toBe(1);
        expect.soft(admissions, 'one occurrence offered to the armed Workflow').toHaveLength(1);
        expect.soft(admissions[0]).toMatchObject({ payload: { observation: { kind: 'statements', summary: { records: 2 } } } });
        expect.soft(reason ?? '').toMatch(/100,000 calls.*26/);

        overtaken = true;
        if (row) {
          await page.press(row);
          await settle();
          expect.soft(await page.queryByText(reason ?? 'missing reason')).toBeTruthy();
          expect.soft(selectedReads).toBe(1);
        }
        expect.soft(rankingReads, 'opening detail reads only the selected key').toBe(1);

        const request = { kind: 'stats.read', group: 'statements', selection: { page: { rows: 80 }, order: 'totalTime' } } as const;
        const belowQuarter = DatabaseFindingsListResultV1Schema.parse(await kit.invokeAction(listId, {
          target: descriptor.target, subscriptionId: 'fixture', request,
        }, invocation));
        expect.soft(belowQuarter).toMatchObject({ ok: true, findings: [{ recordKey: expensiveCall.key, reason: 'slow' }] });
        const selected = DatabaseFindingReadResultV1Schema.parse(await kit.invokeAction(detailId, {
          target: descriptor.target, subscriptionId: 'fixture', request, recordKey: frequent.key,
        }, invocation));
        if (!selected.ok) throw new Error(selected.code);
        expect.soft(selected.finding.reason, 'an isolated statement does not establish a share').toBeUndefined();
      } finally { await page.dispose(); }
    } finally { await kit.dispose(); }
  });

  it.each([false, true])('finds an unused index on page two in both Insights lists (dismissed page one: %s)', async dismissed => {
    const statsId = databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1);
    const listId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1);
    const dismissId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1);
    const sourceScope = { serverId: descriptor.placement.serverId, machineId: descriptor.placement.machineId };
    const invocation = { chosenMachine: { machineId: sourceScope.machineId, installationId: descriptor.placement.installationId },
      requesterAccount: { accountId: 'fixture-account' } };
    const index = (name: string, scans: string) => ({ relation: { schema: 'public', name: 'invoices' }, name, scans });
    const indexRead = (offset: number) => ({
      ...statements(), group: 'indexes' as const,
      completeness: offset === 0
        ? { complete: false as const, reason: 'page' as const, continuation: { kind: 'stats' as const, offset: WORKBENCH_DISPLAY_PAGE_ROWS } }
        : { complete: true as const },
      data: offset === 0 ? Array.from({ length: WORKBENCH_DISPLAY_PAGE_ROWS }, (_, i) =>
        index(`first_page_index_${i}`, dismissed && i === 0 ? '0' : '1'))
        : [index('unused_on_page_two', '0')],
    });
    const resources: NonNullable<PluginTestServicesFixture['resources']> = {
      ...createTestResourceInvocationContext(invocation).resources,
      async invokeDemand({ input }) {
        const operation = DatabaseOperationInputV1Schema.parse(input);
        if (operation.operation !== 'stats.read') throw new Error('Expected database statistics');
        const { group, selection } = operation.request;
        const observation = group === 'statements' ? { ...statements(), data: [] }
          : group === 'indexes' && 'page' in selection ? indexRead(selection.page.offset ?? 0) : undefined;
        if (!observation) throw new Error('Expected statement or schema index statistics');
        return projectNativeJsonValueForTransport({ sourceScope, result: { ok: true, operation: 'stats.read', observation } });
      },
    };
    const admit = async () => ({ access: { canRead: true, canWrite: false } });
    const runtime = createDatabaseRuntime({ admit, async resolve() { throw new Error('Expected held database demand'); } });
    const plugin = definePlugin({ id: 'happier.database', version: '0.0.0',
      inputTypes: databaseInputTypes, resources: databaseOptionResources,
      actions: createDatabaseActions({ ...runtime, ...createDatabaseInsightProducers({ executeResolvedOperation: runtime.executeResolvedOperation, admit }) }),
    });
    const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin, services: {
      logger: { debug() {}, info() {}, warn() {}, error() {}, diagnostic() {} },
      resources, storage: createMemoryDaemonStorageFixture().storage,
    } });
    try {
      if (dismissed) {
        const input = { target: descriptor.target, subscriptionId: 'fixture',
          request: { kind: 'stats.read', group: 'indexes', selection: { schema: 'public', page: { rows: WORKBENCH_DISPLAY_PAGE_ROWS, offset: 0 } } } };
        const before = DatabaseFindingsListResultV1Schema.parse(await kit.invokeAction(listId, projectNativeJsonValueForTransport(input), invocation));
        if (!before.ok) throw new Error(before.code);
        await kit.invokeAction(dismissId, projectNativeJsonValueForTransport({ target: descriptor.target, dismissalKey: before.findings[0]?.dismissalKey }), invocation);
      }
      const fallback = daemon(statements);
      const page = await createPluginUiTestkit({
        identity: { instanceId: 'insights-index-pages', mountNonce: 'insights-index-pages' },
        authorPlugin: plugin.manifest, surface: renderPage, subPath: 'insights', surfaceContext: pageContext(),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
        launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
        handlers: { ...resourceHandlers(), replacePageLocation: async ({ subPath }) => subPath,
          executeAction: async call => {
            const request = (call.input as { request?: { group: string; selection: { page?: { offset?: number } } } } | undefined)?.request;
            if (call.action === listId) return projectNativeJsonValueForTransport(await kit.invokeAction(listId, call.input ?? null, invocation));
            if (call.action === statsId && request?.group === 'indexes') {
              return projectNativeJsonValueForTransport({ ok: true, operation: 'stats.read',
                observation: indexRead(request.selection.page?.offset ?? 0) });
            }
            if (call.action === statsId && request?.group === 'tables') {
              return projectNativeJsonValueForTransport({ ok: true, operation: 'stats.read',
                observation: { ...statements(), group: 'tables', data: [] } });
            }
            return fallback(call);
          },
        },
      });
      try {
        await page.press(await page.getByRole('tab', { name: 'Findings' }));
        expect.soft(await page.queryByText('Nothing found')).toBeDefined();
        await page.press(await page.getByRole('radio', { name: 'Indexes' }));
        expect.soft(await page.queryByText('Nothing found')).toBeUndefined();
        expect.soft(await page.queryByText('Nothing found on this page')).toBeDefined();
        await page.press(await page.getByRole('button', { name: 'Next indexes' }));
        expect(await page.getByText('unused_on_page_two')).toBeTruthy();
        await page.press(await page.getByRole('button', { name: 'Previous indexes' }));
        expect(await page.queryByText('unused_on_page_two')).toBeUndefined();
        if (!dismissed) {
          await page.press(await page.getByRole('tab', { name: 'Tables and indexes' }));
          await settle();
          expect.soft(await page.queryByText('Nothing found on this page')).toBeDefined();
          expect(await page.queryByText('unused_on_page_two')).toBeUndefined();
          await page.press(await page.getByRole('button', { name: 'Next indexes' }));
          expect(await page.getByText('unused_on_page_two')).toBeTruthy();
          await page.press(await page.getByRole('button', { name: 'Previous indexes' }));
          expect(await page.queryByText('unused_on_page_two')).toBeUndefined();
        }
      } finally { await page.dispose(); }
    } finally { await kit.dispose(); }
  });

  it.each(['workbench', 'session'] as const)('loads native findings and composes only the selected detail from %s', async entry => {
    const nativeRead = daemon(statements);
    const sample = statements();
    const observation = { v: 1, sourceRef: { pluginId: 'happier.database',
      localId: databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1) },
      sourceScope: { machineId: scope.workspace.machineId, serverId: scope.workspace.serverId },
      evidenceIdentity: 'observation-a', kind: 'statements',
      observedWindow: { fromMs: sample.observedAtMs, toMs: sample.observedAtMs },
      coverage: { status: 'complete' }, summary: { records: 2 } };
    const listId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1);
    const readId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1);
    const dismissId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1);
    const buildId = databaseActionLocalIdV1(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1);
    // A finding is named by its statement, also where no other view has read the statistics yet.
    const slow = `${displayDatabaseStatementShape(SLOW)}, Takes 41.2 ms on average`;
    const lines = `${displayDatabaseStatementShape(LINES)}, Takes 0.21 ms on average`;
    const dismissalKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
    let installedVersion = '1.10';
    let demandVersion = installedVersion;
    const resources = resourceHandlers();
    const watchResource = vi.fn(async () => {
      demandVersion = installedVersion;
      return resources.watchResource();
    });
    const list = vi.fn(async (_call: PluginUiTestkitExecuteActionInput) => projectNativeJsonValueForTransport({ ok: true, observation, completeness: { complete: true }, findings: [
      { recordKey: 'q-slow', reason: 'slow', normalizedShape: SLOW, summary: { records: 1, calls: demandVersion === '1.10' ? '18420' : '18421', totalTimeMs: demandVersion === '1.10' ? 758904 : 761904 } },
      { recordKey: 'q-lines', reason: 'slow', normalizedShape: LINES, dismissalKey, summary: { records: 1, calls: '2100000', totalTimeMs: 441000 } },
    ] }));
    const dismiss = vi.fn(async (_call: PluginUiTestkitExecuteActionInput) => ({ ok: true }));
    const openAutomationEvent = vi.fn(async (_request: unknown) => {});
    const findingRead = DatabaseFindingReadResultV1Schema.parse({ ok: true, finding: { ...observation,
      target: descriptor.target, normalizedShape: LINES, summary: { records: 1, calls: '2100000', totalTimeMs: 441000 },
      coverage: { status: 'partial', reasons: ['reset_marker_unavailable'] },
      verification: { read: statementByKey('q-lines'), basis } } });
    if (!findingRead.ok) throw new Error('fixture has a native finding');
    const { finding } = findingRead;
    const detail = vi.fn(async (_call: PluginUiTestkitExecuteActionInput) =>
      projectNativeJsonValueForTransport(findingRead));
    const pickedSession = { serverId: 'picked-home', sessionId: 'picked-session' };
    const pickRecipient = vi.fn<NonNullable<NonNullable<Parameters<typeof createPluginUiTestkit>[0]['handlers']>['selectActionInput']>>()
      .mockResolvedValueOnce({ kind: 'cancelled' })
      .mockResolvedValue({ kind: 'sessionAddress', session: pickedSession });
    const handoff = vi.fn<Parameters<typeof createPluginUiActionControlTestHost>[0]>(async () => ({
      ok: true, result: { kind: 'composed', destination: { kind: 'newSessionDraft' } },
    }));
    const actionControl = createPluginUiActionControlTestHost(handoff);
    const build = async (call: PluginUiTestkitExecuteActionInput) => {
      const input = DatabaseFindingBriefBuildInputV1Schema.parse(call.input);
      const current = { ...finding, evidenceIdentity: 'observation-b', summary: { ...finding.summary, calls: '2100001' } };
      return projectNativeJsonValueForTransport({ ok: true, brief: buildDatabaseFindingBriefV1(current, input.baseline) });
    };
    let active = true;
    const surfaceContext = entry === 'workbench' ? pageContext() : createSurfaceContextFixture({
      accountScope: { serverId: scope.workspace.serverId, accountId: scope.accountId },
      mount: { kind: 'destination', destination: { pluginId: 'happier.database', localId: 'insights-session-details' }, container: 'detailsTab' },
      target: { kind: 'session', sessionId: 'session-1' },
    });
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'native-findings', mountNonce: 'native-findings' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => (entry === 'workbench' ? renderPage : renderRail)({ ...context, activity: { active } }),
      ...(entry === 'workbench' ? { subPath: 'insights' } : {}),
      surfaceContext, adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, actionBindings: { commit: actionControl.commit } }),
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      handlers: { ...resources, watchResource, replacePageLocation: async ({ subPath }) => subPath, openAutomationEvent,
        selectActionInput: pickRecipient,
        actionControl: actionControl.handler,
        executeAction: call => call.action === dismissId ? dismiss(call) : call.action === listId ? list(call)
          : call.action === readId ? detail(call) : call.action === buildId ? build(call) : nativeRead(call) },
    });
    try {
      await settle();
      expect(detail).not.toHaveBeenCalled();
      if (entry === 'workbench') {
        expect(list).not.toHaveBeenCalled();
        active = false;
        await act(async () => { await page.updateSurface(surfaceContext); });
        await page.press(await page.getByRole('tab', { name: 'Findings' }));
        await settle();
        expect(list).not.toHaveBeenCalled();
        active = true;
        await act(async () => { await page.updateSurface(surfaceContext); });
        await settle();
      } else {
        expect(nativeRead.mock.calls.filter(([call]) => call.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1))).toHaveLength(0);
      }
      for (const shown of [false, true, false, true]) {
        active = shown;
        await act(async () => page.updateSurface(surfaceContext));
        await settle();
      }
      expect(list).toHaveBeenCalledTimes(1);
      expect(detail).not.toHaveBeenCalled();
      await page.press(await page.getByRole('button', { name: lines }));
      await settle();
      expect(detail).toHaveBeenCalledTimes(1);
      expect(detail.mock.calls[0]?.[0].input).toMatchObject({
        target: descriptor.target, recordKey: 'q-lines', subscriptionId: expect.any(String),
      });
      // The pushed heading names the object while the list still identifies the SQL row.
      if (entry === 'workbench') expect(await page.queryByRole('heading', { name: LINES })).toBeUndefined();
      // An internal code tells a person nothing.
      expect(document.body.textContent).not.toContain('reset_marker_unavailable');
      // It reads as a statement's detail does (dbInsights/findings): what it costs, then one action in sight.
      for (const metric of ['Calls:', 'Total time:', 'Mean:']) {
        expect(document.querySelector(`[role="group"][aria-label^="${metric}"]`), metric).toBeTruthy();
      }
      expect(await page.queryByRole('button', { name: 'Dismiss finding' })).toBeUndefined();
      expect(await page.queryByRole('button', { name: 'Open in Console' })).toBeTruthy();
      await openMore(page);
      expect(await page.queryByRole('menuitem', { name: 'Copy statement' })).toBeTruthy();
      const workflow = await page.findByRole('menuitem', { name: 'Create workflow from finding' });
      await act(async () => { await page.press(workflow); });
      expect(await page.queryByRole('menuitem', { name: 'Send brief' })).toBeUndefined();
      expect(detail).toHaveBeenCalledTimes(1);
      expect(openAutomationEvent.mock.lastCall?.[0]).toMatchObject({
        request: { setupInput: { sourceScope: observation.sourceScope },
          initialFilter: { v: 1, all: [{ op: 'eq', field: '/observation/kind', value: 'statements' }] } },
      });
      await openMore(page);
      await act(async () => { await page.press(await page.getByRole('menuitem', { name: 'Send brief' })); });
      expect(handoff).not.toHaveBeenCalled();
      // No Session was chosen, so the menu is still there to try again.
      await act(async () => { await page.press(await page.getByRole('menuitem', { name: 'Send brief' })); });
      expect(pickRecipient.mock.lastCall?.[0].request).toMatchObject({
        hostAction: { action: 'session.transcript.get', projection: 'sessionAddress' },
      });
      const handoffInput = SessionInputHandoffInputV1Schema.parse(handoff.mock.lastCall?.[0].input);
      expect(handoffInput).toMatchObject({ delivery: 'compose', sessionChoice: {
        kind: 'existing', session: { selector: 'sessions', addresses: [pickedSession] },
      } });
      const evidence = JSON.parse(handoffInput.input.forgeEvidence!.items[0]!.text);
      expect(evidence).toMatchObject({
        baseline: { evidenceIdentity: 'observation-a', summary: { calls: '2100000' }, basis },
        currentDetail: { evidenceIdentity: 'observation-b', summary: { calls: '2100001' } },
      });
      if (entry === 'workbench') {
        await act(async () => { await actionControl.press('Ask for investigation'); });
        expect(handoff.mock.lastCall?.[0]).toMatchObject({ action: TRIAGE_SESSION_HANDOFF_ACTION_REF_V1, input: { handoff: {
          configuredActionId: 'investigate', sessionChoice: { kind: 'new' }, delivery: 'compose',
          context: { kind: 'databaseFinding', workspace: scope.workspace },
          evidence: [{ kind: 'databaseFinding', source: { target: descriptor.target, recordKey: 'q-lines',
            baseline: { evidenceIdentity: 'observation-a', summary: { calls: '2100000' }, basis } } }],
        } } });
      }
      handoff.mockResolvedValueOnce({ ok: true, result: { kind: 'unavailable', reason: 'configuredDestinationUnavailable' } });
      await openMore(page);
      await act(async () => { await page.press(await page.getByRole('menuitem', { name: 'Send brief' })); });
      await page.press(await page.getByRole('button', { name: 'Details' }));
      expect(await page.queryByText('configuredDestinationUnavailable')).toBeTruthy();
      handoff.mockResolvedValueOnce({ ok: true, result: { kind: 'authoringResult',
        result: { kind: 'unavailable', reason: 'client_unavailable' } } });
      await openMore(page);
      await act(async () => { await page.press(await page.getByRole('menuitem', { name: 'Send brief' })); });
      if (!(await page.queryByText('client_unavailable'))) await page.press(await page.getByRole('button', { name: 'Details' }));
      expect(await page.queryByText('client_unavailable')).toBeTruthy();
      await openMore(page);
      await page.press(await page.getByRole('menuitem', { name: 'Dismiss finding' }));
      await settle();
      expect(dismiss.mock.calls.map(([call]) => call.input)).toEqual([{ target: descriptor.target, dismissalKey }]);
      expect(await page.queryByRole('button', { name: lines })).toBeUndefined();
      expect(await page.getByRole('button', { name: slow })).toBeTruthy();
      expect(list).toHaveBeenCalledTimes(1);
      async function chooseEvidence(label: string) {
        await page.press(await page.getByRole('radio', { name: label }));
        await settle();
      }
      await chooseEvidence('Tables');
      expect(list.mock.lastCall?.[0].input).toMatchObject({ request: {
        kind: 'stats.read', group: 'tables', selection: { schema: 'public', page: { offset: 0 } },
      } });
      await chooseEvidence('Indexes');
      expect(list.mock.lastCall?.[0].input).toMatchObject({ request: {
        kind: 'stats.read', group: 'indexes', selection: { schema: 'public', page: { offset: 0 } },
      } });
      expect(list).toHaveBeenCalledTimes(3);
      expect(detail).toHaveBeenCalledTimes(1);
      await chooseEvidence('Statements');
      expect(await page.getByRole('button', { name: slow })).toBeTruthy();
      const watchesBeforeRefresh = watchResource.mock.calls.length;
      installedVersion = '1.11';
      await page.press(await page.getByRole('button', { name: 'Refresh' }));
      await settle();
      expect(document.body.textContent).toContain('Takes 41.4 ms on average');
      expect(watchResource).toHaveBeenCalledTimes(watchesBeforeRefresh + 1);
      expect(list).toHaveBeenCalledTimes(5);
      expect(detail).toHaveBeenCalledTimes(1);
      if (entry === 'workbench') {
        await page.press(await page.getByRole('button', { name: slow.replace('41.2', '41.4') }));
        await settle();
        expect(await page.getByText('In the Console, replace masked values shown as ? before choosing Explain.')).toBeTruthy();
        await act(async () => { await page.press(await page.getByRole('button', { name: 'Open in Console' })); });
        await settle();
        expect(await page.queryByRole('heading', { name: 'Console' })).toBeTruthy();
      }
    } finally {
      await page.dispose();
    }
  });
  it.each([1440, 390])('shows reported table storage at %i px and reads the selected table’s current figure', async width => {
    const listWidth = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(width);
    const listId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1);
    const readId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1);
    const table = { kind: 'table', relation: { schema: 'public', name: 'invoice_lines' } } as const;
    const unmeasured = { kind: 'table', relation: { schema: 'public', name: 'qa_invoice' } } as const;
    const sample = statements();
    const observation = {
      v: 1, sourceRef: { pluginId: 'happier.database', localId: listId },
      sourceScope: { machineId: scope.workspace.machineId, serverId: scope.workspace.serverId },
      evidenceIdentity: 'table-observation', kind: 'tables',
      observedWindow: { fromMs: sample.observedAtMs, toMs: sample.observedAtMs },
      coverage: { status: 'complete' }, summary: { records: 2 },
    };
    const read = vi.fn(async (_call: PluginUiTestkitExecuteActionInput) => projectNativeJsonValueForTransport(
      DatabaseFindingReadResultV1Schema.parse({ ok: true, finding: {
        ...observation, target: descriptor.target, object: table, reason: 'full_scans', summary: { records: 1, size: { bytes: '8000' },
          maintenance: { liveRows: '30', deadRows: '10', sequentialScans: '3', indexScans: '1' } },
        verification: { read: { kind: 'stats.read', group: 'tables', selection: { relation: table.relation } }, basis },
      } }),
    ));
    const nativeRead = daemon(statements);
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'table-finding', mountNonce: 'table-finding' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderPage, subPath: 'insights', surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      handlers: { ...resourceHandlers(), replacePageLocation: async ({ subPath }) => subPath, executeAction: async call => {
        if (call.action === readId) return read(call);
        if (call.action !== listId) return nativeRead(call);
        const { request } = DatabaseFindingsListInputV1Schema.parse(call.input);
        if (request.group !== 'tables') return { ok: false };
        return projectNativeJsonValueForTransport(DatabaseFindingsListResultV1Schema.parse({ ok: true, observation, completeness: { complete: true }, findings: [
          { recordKey: 'invoice-lines', object: table, reason: 'full_scans', summary: { records: 1, size: { bytes: '4000' } } },
          { recordKey: 'qa-invoice', object: unmeasured, reason: 'dead_rows', summary: { records: 1 } },
        ] }));
      } },
    });
    try {
      await settle();
      await page.press(await page.getByRole('tab', { name: 'Findings' }));
      await settle();
      await page.press(await page.getByRole('radio', { name: 'Tables' }));
      await settle();
      expect((await page.getAllByRole('button')).some(button => button.name?.startsWith('qa_invoice,'))).toBe(true);
      // A phone's row says what is wrong; its figures are in the detail.
      if (width === 1440) expect(document.body.textContent).toContain('4\u00A0KB');
      expect(read).not.toHaveBeenCalled();
      await page.press((await page.getAllByRole('button')).find(button => button.name?.startsWith('invoice_lines, Most scans'))!);
      await settle();
      expect(read.mock.lastCall?.[0].input).toMatchObject({ recordKey: 'invoice-lines', request: { selection: { relation: table.relation } } });
      expect(document.body.textContent).toContain('8\u00A0KB');
      expect(document.body.textContent).toContain('25%');
      expect(document.body.textContent).toContain('75% of scans read the whole table');
    } finally {
      listWidth.mockRestore();
      await page.dispose();
    }
  });
  it.each(['production', 'live', 'unsupported', 'transient', 'delayed', 'withdrawn'] as const)('reads only the selected insight source with a %s watch and drops a disabled occurrence', async watchKind => {
    const { pointId, protocol, pluginId } = DATABASE_INSIGHT_SOURCES_POINT_REF_V1;
    const contributorPluginId = 'acme.database-observations';
    const sourceRef = { pluginId: contributorPluginId, localId: 'findings' };
    const current = pageContext();
    const target = { pluginId, occurrenceId: 'target-a',
      sourceCustody: { kind: 'development' as const, registeredRootId: 'target-root' } };
    const presentSource = (occurrenceId: string) => {
      const contributor = { pluginId: contributorPluginId, contributionId: sourceRef.localId, occurrenceId,
        sourceCustody: { kind: 'development' as const, registeredRootId: 'source-root' } };
      const operations = ['list', 'detail'].map(role => ({ role, point: { pointId, protocol }, contributor,
        action: { pluginId: contributorPluginId, localId: role } }));
      return { ...current, targetedContributions: { target, points: [{ pointId, protocols: [{ protocol, contributions: [{
        contributor, protocol, operations, surfaces: [], descriptor: {
          displayName: 'Database observations', evidenceSchema: { type: 'object' as const },
          targetKinds: ['worktree'], engineIds: ['postgresql'],
          changeResourceRef: { pluginId: contributorPluginId, localId: 'changes' },
        },
      }, {
        contributor: { ...contributor, contributionId: 'other-db' }, protocol, operations: operations.map(operation => ({
          ...operation, contributor: { ...contributor, contributionId: 'other-db' },
        })), surfaces: [], descriptor: {
          displayName: 'MySQL observations', evidenceSchema: { type: 'object' as const },
          targetKinds: ['worktree'], engineIds: ['mysql'],
          changeResourceRef: { pluginId: contributorPluginId, localId: 'changes' },
        },
      }] }] }] } };
    };
    const pick = vi.fn(async ({ request }: PluginUiTestkitSelectActionInputInput) => {
      if (!('operation' in request) || !request.draft) throw new Error('expected a scoped source Action');
      const { operation } = request;
      return { kind: 'submitted' as const, action: operation.action, input: request.draft,
        selection: { target: { pluginId, sourceCustody: target.sourceCustody }, point: operation.point, contributor: {
          pluginId: operation.contributor.pluginId, contributionId: operation.contributor.contributionId,
          sourceCustody: operation.contributor.sourceCustody,
        } }, connectedAccount: { kind: 'none' as const }, presentation: { connectedAccountLabel: null, machineDisplayName: null } };
    });
    const observation = {
      v: 1, sourceRef, sourceScope: { serverId: scope.workspace.serverId, machineId: scope.workspace.machineId },
      evidenceIdentity: 'source-observation', kind: 'suspected_n_plus_one', observedWindow: { fromMs: 1, toMs: 2 },
      coverage: { status: 'complete' }, summary: { records: 1, calls: '17', totalTimeMs: 230 },
    };
    let findingTitle = 'Repeated query';
    let exercise = 'Open the project reports page once.';
    const productionSource = { kind: 'environment', serverId: scope.workspace.serverId, environmentId: 'production' } as const;
    const capture = watchKind === 'production' ? { verification: {
      observationKey: 'request',
      readBefore: { action: DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
        input: { source: productionSource, traceId: 'trace', page: { limit: 1 } } },
      findAfter: { action: DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
        input: { source: productionSource, page: { limit: 1 } } },
    } } : {};
    let dismissed = false;
    const dismiss = vi.fn(async () => { dismissed = true; return { ok: true }; });

    const sourceRead = vi.fn(async (call: PluginUiTestkitExecuteActionInput) => {
      expect(call.selectedActionInput?.operation.action).toEqual({
        pluginId: contributorPluginId, localId: call.selectedActionInput?.operation.role,
      });
      if (call.selectedActionInput?.operation.role === 'detail') {
        return projectNativeJsonValueForTransport({ ok: true, finding: {
          ...observation, ...capture, title: 'Repeated query', normalizedShape: LINES,
          exercise,
        } });
      }
      return projectNativeJsonValueForTransport({
        ok: true, findings: [{ recordKey: 'n-plus-one-17', title: findingTitle, summary: { records: 17 } }],
      });
    });
    const prepare = vi.fn(async (_call: PluginUiTestkitExecuteActionInput): Promise<JsonValue> => ({
      ok: true, brief: { text: 'Investigate repeated queries.', evidence: { v: 1, items: [{
        source: { kind: 'databaseFinding', label: 'Repeated query' }, author: { kind: 'process' }, text: 'Source evidence',
      }] } },
    }));
    const handoff = vi.fn<Parameters<typeof createPluginUiActionControlTestHost>[0]>(async () => ({
      ok: true, result: { kind: 'composed', destination: { kind: 'newSessionDraft' } },
    }));
    const actionControl = createPluginUiActionControlTestHost(handoff);
    const nativeRead = daemon(statements);
    let openWatch!: (value: { digest: string }) => void;
    let rejectWatch!: (error: PluginError) => void;
    const delayedOpen = new Promise<{ digest: string }>((resolve, reject) => {
      openWatch = resolve;
      rejectWatch = reject;
    });
    let deferred = false;
    const sourceWatches = vi.fn<NonNullable<NonNullable<Parameters<typeof createPluginUiTestkit>[0]['handlers']>['watchResource']>>(async ({ resource }) => {
      if (typeof resource === 'object' && 'pluginId' in resource && resource.pluginId === contributorPluginId && (watchKind === 'delayed' || watchKind === 'withdrawn') && !deferred) {
        deferred = true;
        return delayedOpen;
      }
      if (typeof resource === 'object' && 'pluginId' in resource && resource.pluginId === contributorPluginId && (watchKind === 'unsupported' || watchKind === 'transient')) {
        throw new PluginError({ code: watchKind === 'unsupported' ? 'unsupported_method' : 'plugin_resource_transport_unavailable' });
      }
      const digest = `sha256:${'a'.repeat(64)}`;
      if (watchKind === 'live' && typeof resource === 'object'
        && 'pluginId' in resource && resource.pluginId === contributorPluginId) {
        return { digest, initialActionResult: {
          ok: true, findings: [{ recordKey: 'n-plus-one-17', title: findingTitle, summary: { records: 17 } }],
        } };
      }
      return { digest };
    });
    const renderMarkdown = vi.fn<NonNullable<PluginUiPresentationHost['renderMarkdown']>>(() => null);
    const presentationHost: PluginUiPresentationHost = { ...findingActionPresentation, renderMarkdown };
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'insight-source', mountNonce: 'insight-source' },
      authorPlugin: { id: pluginId, version: '0.0.0' },
      surface: context => <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)}
        presentationHost={presentationHost}>{renderPage(context)}</PluginUiHostPresentationScope>,
      subPath: 'insights',
      surfaceContext: presentSource('source-a'), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      handlers: { ...resourceHandlers(), selectActionInput: pick, actionControl: actionControl.handler,
        watchResource: sourceWatches,
        replacePageLocation: async ({ subPath }) => subPath,
        executeAction: call => typeof call.action === 'object' && call.action.pluginId === pluginId && call.action.localId === 'insights/sources/read'
          ? sourceRead(call) : call.action === databaseActionLocalIdV1(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1)
            ? prepare(call) : call.action === databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1)
              ? dismiss() : watchKind === 'production' && call.action === databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1)
                ? { ok: true, dismissed } : nativeRead(call) },
    });
    try {
      await settle();
      expect(pick).not.toHaveBeenCalled();
      await page.press(await page.getByRole('tab', { name: 'Insight sources' }));
      expect(pick).not.toHaveBeenCalled();
      expect(await page.queryByRole('button', { name: 'MySQL observations' })).toBeUndefined();
      await page.press(await page.getByRole('button', { name: 'Database observations' }));
      await settle();
      const selectedList = pick.mock.results.at(-1)?.value;
      expect(selectedList).toBeDefined();
      expect(sourceWatches.mock.calls.some(([call]) => typeof call.resource === 'object'
        && 'pluginId' in call.resource && call.resource.pluginId === contributorPluginId && call.resource.localId === 'changes')).toBe(true);
      expect(sourceWatches.mock.calls.find(([call]) => typeof call.resource === 'object'
        && 'pluginId' in call.resource && call.resource.pluginId === contributorPluginId && call.resource.localId === 'changes')?.[0]).toMatchObject({
          input: { target: descriptor.target }, selectedActionInput: expect.objectContaining({ result: await selectedList }),
        });
      if (watchKind === 'withdrawn') {
        rejectWatch(new PluginError({ code: 'unavailable',
          diagnostics: [{ code: 'plugin_generation_stale', severity: 'error' }] }));
        await settle();
        expect(await page.getByText('The source could not be read')).toBeTruthy();
        expect(await page.queryByRole('button', { name: findingTitle })).toBeUndefined();
        expect(await page.queryByRole('button', { name: 'Try again' })).toBeUndefined();
        return;
      }
      if (watchKind === 'delayed') {
        expect(sourceRead).not.toHaveBeenCalled();
        findingTitle = 'Changed before observing';
        openWatch({ digest: `sha256:${'b'.repeat(64)}` });
        await settle();
        expect(await page.queryByRole('button', { name: findingTitle })).toBeTruthy();
      }
      if (watchKind === 'live') {
        expect(sourceRead).not.toHaveBeenCalled();
        expect(await page.queryByRole('button', { name: findingTitle })).toBeTruthy();
        let failRead!: (error: PluginError) => void;
        const heldRead = new Promise<JsonValue>((_resolve, reject) => { failRead = reject; });
        sourceRead.mockImplementationOnce(() => heldRead);
        await page.press(await page.getByRole('button', { name: 'Refresh' }));
        expect(sourceRead).toHaveBeenCalledTimes(1);
        await act(async () => { page.invalidateResource({ pluginId: contributorPluginId, localId: 'changes' }, `sha256:${'d'.repeat(64)}`); });
        expect(sourceRead).toHaveBeenCalledTimes(1);
        findingTitle = 'Finding from the newer source update';
        failRead(new PluginError({ code: 'plugin_resource_transport_unavailable' }));
        await settle();
        expect(await page.queryByRole('button', { name: findingTitle })).toBeTruthy();
        expect(sourceRead).toHaveBeenCalledTimes(2);
      } else {
        expect(sourceRead).toHaveBeenCalledTimes(1);
        expect(sourceRead.mock.calls[0]?.[0].input).toEqual({
          target: descriptor.target, role: 'list', sourceSelection: (await selectedList)?.selection,
        });
      }
      await page.press(await page.getByRole('button', { name: findingTitle }));
      await settle();
      const selectedReads = watchKind === 'live' ? 3 : 2;
      expect(sourceRead).toHaveBeenCalledTimes(selectedReads);
      expect(sourceWatches.mock.calls.filter(([call]) => typeof call.resource === 'object'
        && 'pluginId' in call.resource && call.resource.pluginId === contributorPluginId)).toHaveLength(1);
      const selectedDetail = await pick.mock.results.at(-1)?.value;
      expect(sourceRead.mock.calls.find(([call]) => call.selectedActionInput?.operation.role === 'detail')?.[0].input).toEqual({
        target: descriptor.target, role: 'detail', recordKey: 'n-plus-one-17', sourceSelection: selectedDetail?.selection,
      });
      for (const [call] of sourceRead.mock.calls) expect(call.selectedActionInput?.result.input).toEqual({
        target: descriptor.target, ...(call.selectedActionInput?.operation.role === 'detail' ? { recordKey: 'n-plus-one-17' } : {}),
      });
      expect(await page.queryByText(LINES)).toBeTruthy();
      if (watchKind === 'production') {
        await page.press(await page.getByRole('button', { name: 'Dismiss finding' }));
        await settle();
        expect(dismiss).toHaveBeenCalledOnce();
        expect(await page.queryByRole('button', { name: 'Dismiss finding' })).toBeUndefined();
        return;
      }
      expect(prepare).not.toHaveBeenCalled();
      expect(handoff).not.toHaveBeenCalled();
      const selectionsOnOpen = pick.mock.calls.length;
      renderMarkdown.mockClear();
      await act(async () => { await actionControl.press('Ask for investigation'); });
      expect(prepare).not.toHaveBeenCalled();
      expect(pick).toHaveBeenCalledTimes(selectionsOnOpen);
      expect(sourceRead).toHaveBeenCalledTimes(selectedReads);
      expect(handoff).toHaveBeenCalledOnce();
      expect(renderMarkdown).toHaveBeenCalledTimes(0);
      expect(handoff).toHaveBeenCalledWith(expect.objectContaining({ action: TRIAGE_SESSION_HANDOFF_ACTION_REF_V1, input: {
        v: 1, handoff: expect.objectContaining({ task: 'investigate', sessionChoice: { kind: 'new' }, delivery: 'compose',
          evidence: [{ kind: 'databaseFinding', source: { target: descriptor.target, recordKey: 'n-plus-one-17',
            baseline: { summary: observation.summary, coverage: observation.coverage, observedWindow: observation.observedWindow },
            sourceSelection: selectedDetail?.selection } }],
        }),
      } }));

      const selections = pick.mock.calls.length;
      const readsBefore = sourceRead.mock.calls.length;
      exercise = 'Open the updated reports page.';
      if (watchKind === 'live' || watchKind === 'delayed') {
        await act(async () => { page.invalidateResource({ pluginId: contributorPluginId, localId: 'changes' }, `sha256:${'b'.repeat(64)}`); });
      } else {
        await page.press(await page.getByRole('button', { name: 'Refresh' }));
      }
      await settle();
      expect(await page.queryByText(exercise)).toBeTruthy();
      const reads = readsBefore + 2;
      expect(sourceRead).toHaveBeenCalledTimes(reads);
      expect(pick).toHaveBeenCalledTimes(selections);
      await act(async () => { await page.updateSurface({ ...current, targetedContributions: { target, points: [] } }); });
      expect(await page.queryByRole('tab', { name: 'Insight sources' })).toBeUndefined();
      expect(await page.queryByText('Repeated query')).toBeUndefined();
      if (watchKind === 'live' || watchKind === 'delayed') expect(sourceWatches.mock.calls.filter(([call]) => typeof call.resource === 'object'
        && 'pluginId' in call.resource && call.resource.localId === 'changes').every(([call]) => call.signal.aborted)).toBe(true);
      await act(async () => { page.invalidateResource({ pluginId: contributorPluginId, localId: 'changes' }, `sha256:${'c'.repeat(64)}`); });
      await settle();
      expect(sourceRead).toHaveBeenCalledTimes(reads);
      expect(pick).toHaveBeenCalledTimes(selections);
      await act(async () => { await page.updateSurface(presentSource('source-b')); });
      await settle();
      expect(sourceRead).toHaveBeenCalledTimes(reads);
      await page.press(await page.getByRole('tab', { name: 'Insight sources' }));
      await page.press(await page.getByRole('button', { name: 'Database observations' }));
      await settle();
      if (watchKind === 'live') {
        expect(sourceRead).toHaveBeenCalledTimes(reads);
        expect(sourceWatches.mock.calls.at(-1)?.[0].selectedActionInput?.operation.contributor.occurrenceId).toBe('source-b');
      } else {
        expect(sourceRead.mock.calls.at(-1)?.[0].selectedActionInput?.operation.contributor.occurrenceId).toBe('source-b');
      }
    } finally {
      await page.dispose();
    }
  });

  it('opens Insights on statements by total time, read once, with each shape as the row', async () => {
    const executeAction = daemon(statements);
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'insights', mountNonce: 'insights' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderPage,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      subPath: 'insights',
      surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resourceHandlers(),
        executeAction,
        replacePageLocation: async ({ subPath }) => subPath,
      },
    });
    try {
      await settle();
      expect(await page.queryByText(SLOW)).toBeTruthy();
      expect(await page.queryByText(LINES)).toBeTruthy();
      // The perf journey dbw-insights-worker waits on these identities.
      expect(document.querySelector('[data-testid="database-insights-statements:stage"]')).not.toBeNull();
      expect(document.querySelector('[data-testid^="database-insights-statement:"]')).not.toBeNull();
      expect(
        executeAction.mock.calls.filter(
          ([call]) => call.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1),
        ),
      ).toHaveLength(1);
    } finally {
      await page.dispose();
    }
  });

  it.each([
    { engine: 'mysql', reason: 'instrumentation_disabled', remedy: 'Performance Schema' },
    { engine: 'postgresql', reason: 'extension_missing', remedy: 'pg_stat_statements' },
  ] as const)('shows the $engine statement setup remedy in Overview', async ({ engine, reason, remedy }) => {
    const selected = { ...descriptor, engine };
    const read = daemon(() => ({ ...extensionMissing, engineId: engine, reason, remediation: undefined }));
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'overview-setup', mountNonce: engine },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderPage,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor: selected }), subPath: 'overview',
      surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { ...resourceHandlers(selected), executeAction: request =>
        request.action === databaseActionLocalIdV1(DATABASE_RELATIONS_LIST_ACTION_ID_V1)
          ? Promise.resolve({ ok: true, operation: 'relations.list', relations: [], completeness: { complete: true } })
          : read(request),
      },
    });
    try {
      await settle();
      const metric = (await page.queryAllByRole('group')).find(group => group.name?.startsWith('Statement statistics:'));
      expect(metric).toBeTruthy();
      expect(document.body.textContent).toContain(remedy);
    } finally { await page.dispose(); }
  });

  it('reads statements again when Insights opens after Overview already read them', async () => {
    let calls = 5;
    let observedAtMs = 1_000;
    const statementRead = daemon(() => {
      const observation = statements();
      if (observation.status !== 'available' || observation.group !== 'statements') throw new Error('Expected statements');
      return { ...observation, observedAtMs, data: [{ ...observation.data[0]!, calls: String(calls) }] };
    });
    const executeAction = async (request: PluginUiTestkitExecuteActionInput): Promise<JsonValue> => {
      if (request.action === databaseActionLocalIdV1(DATABASE_RELATIONS_LIST_ACTION_ID_V1)) {
        return { ok: true, operation: 'relations.list', relations: [], completeness: { complete: true } };
      }
      if (request.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1)
        && !JSON.stringify(request.input).includes('"group":"statements"')) throw new Error('Only statements are read here');
      return statementRead(request);
    };
    const statementReads = () => statementRead.mock.calls.filter(([call]) =>
      call.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1));
    const idleActivity = { value: null, loading: false, error: null };
    const observe = vi.fn(() => ({ comparison: { status: 'unavailable', reason: 'previous_sample_required' }, persistenceError: null } as const));
    const presentationHost: PluginUiPresentationHost = {
      renderCodeBlock: () => null, renderIcon: () => null, renderMarkdown: () => null, renderPopover: () => null,
      databaseWorkbench: {
        activityResource: () => ({
          getSnapshot: () => idleActivity, subscribe: () => () => {},
          refresh: async () => {}, retainAutoRefresh: () => () => {}, invalidate: () => {}, dispose: () => {},
        }),
        lastLook: () => ({ observe }),
      },
    };
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'overview-then-insights', mountNonce: 'overview-then-insights' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)}
        presentationHost={presentationHost}>{renderPage(context)}</PluginUiHostPresentationScope>,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }), subPath: 'overview',
      surfaceContext: { ...pageContext(), accountScope: { serverId: scope.workspace.serverId, accountId: scope.accountId } },
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { ...resourceHandlers(), executeAction, replacePageLocation: async ({ subPath }) => subPath },
    });
    const callsFact = async () => (await page.queryAllByRole('group')).find(group => group.name?.startsWith('Calls: '))?.name;
    try {
      await settle();
      expect(statementReads()).toHaveLength(1);
      calls = 305;
      observedAtMs = 2_000;
      const insights = [...document.querySelectorAll<HTMLElement>('[role="button"]')].find(row => row.textContent === 'Insights');
      await act(async () => { insights!.click(); });
      await settle();
      expect(await callsFact()).toMatch(/^Calls: 305/);
      // Overview's sample is not a look at the statements, so it never becomes the baseline.
      expect(observe.mock.calls.map(call => (call as unknown as [DatabaseStatsObservationV1])[0].observedAtMs)).not.toContain(1_000);
    } finally { await page.dispose(); }
  });

  it.each(['postgresql', 'mysql'] as const)('shows the latest vacuum only where the engine has one: %s', async engine => {
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1440);
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800);
    const now = Date.now();
    const snapshot: DatabaseStatsObservationV1 = {
      v: 1, observedAtMs: now, engineId: engine, scope: { database: 'billing_dev' },
      intervalBasis: basis, status: 'available', group: 'tables',
      coverage: { status: 'complete' }, completeness: { complete: true },
      data: engine === 'mysql' ? [{ relation: { schema: 'public', name: 'invoices' }, estimatedRows: '12' }] : [
        { relation: { schema: 'public', name: 'invoices' }, lastAutovacuum: new Date(now - 120_000).toISOString() },
        { relation: { schema: 'public', name: 'invoice_lines' }, lastVacuum: new Date(now - 600_000).toISOString(),
          lastAutovacuum: new Date(now - 180_000).toISOString() },
      ],
    };
    const execute = daemon(statements);
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'vacuum', mountNonce: 'vacuum' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderPage,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor: { ...descriptor, engine } }),
      subPath: 'insights',
      surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resourceHandlers(),
        executeAction: request => request.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1)
          && (request.input as { request?: { group?: string } }).request?.group === 'tables'
          ? projectNativeJsonValueForTransport({ ok: true, operation: 'stats.read', observation: snapshot })
          : request.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1)
            && (request.input as { request?: { group?: string } }).request?.group === 'indexes'
            ? projectNativeJsonValueForTransport({ ok: true, operation: 'stats.read', observation: {
              ...snapshot, group: 'indexes', data: [
                { name: 'invoice_note_idx', unique: false, primary: false, constraint: false },
                { name: 'invoice_external_key', unique: true, primary: false, constraint: false },
                { name: 'invoice_number_key', unique: true, primary: false, constraint: true },
                { name: 'invoice_pkey', unique: true, primary: true, constraint: true },
              ].map(index => ({ ...index, relation: { schema: 'public', name: 'invoices' }, scans: '0' })),
            } })
            : execute(request),
        replacePageLocation: async ({ subPath }) => subPath,
      },
    });
    try {
      await settle();
      await page.press(await page.getByRole('tab', { name: 'Tables and indexes' }));
      await settle();
      expect(document.body.textContent).toContain('invoices');
      if (engine === 'mysql') {
        expect(document.body.textContent).toContain('Biggest first');
        for (const words of ['Last vacuum', 'Dead rows', 'never']) expect(document.body.textContent).not.toContain(words);
        return;
      }
      expect(document.body.textContent).toContain('Last vacuum');
      expect(await page.queryByText('2 min ago')).toBeTruthy();
      expect(await page.queryByText('3 min ago')).toBeTruthy();
      expect(await page.getByText('invoice_note_idx')).toBeTruthy();
      for (const name of ['invoice_external_key', 'invoice_number_key', 'invoice_pkey']) {
        expect(await page.queryByText(name)).toBeUndefined();
      }
    } finally {
      await page.dispose();
      width.mockRestore();
      height.mockRestore();
    }
  });

  it('reaches all 150 tables in a schema with one table stats read per new page', async () => {
    const execute = daemon(statements);
    let failPage = true;
    const reads: { group: string; offset: number }[] = [];
    const actions: unknown[] = [];
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'insights-tables-pages', mountNonce: 'insights-tables-pages' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderPage, subPath: 'insights',
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      surfaceContext: pageContext(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resourceHandlers(), replacePageLocation: async ({ subPath }) => subPath,
        executeAction: call => {
          actions.push(call.action);
          const request = (call.input as { request?: { group: string; selection: { page?: { rows: number; offset: number } } } })?.request;
          const window = request?.selection.page;
          if (call.action !== databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1) || !request || !window) return execute(call);
          if (request.group !== 'tables' && request.group !== 'indexes') return execute(call);
          reads.push({ group: request.group, offset: window.offset });
          if (failPage && request.group === 'tables' && window.offset === 50) {
            return { ok: false, status: 'failed', code: 'database_connection_unavailable' };
          }
          const next = window.offset + window.rows;
          return projectNativeJsonValueForTransport({ ok: true, operation: 'stats.read', observation: {
            v: 1, observedAtMs: 1, engineId: 'postgresql', scope: { database: 'billing_dev' },
            intervalBasis: basis, status: 'available', group: request.group, coverage: { status: 'complete' },
            completeness: request.group === 'tables' && next < 150
              ? { complete: false, reason: 'page', continuation: { kind: 'stats', offset: next } } : { complete: true },
            data: request.group === 'tables' ? Array.from({ length: window.rows }, (_, index) => ({
              relation: { schema: 'public', name: `scale_table_${window.offset + index + 1}` },
            })) : [],
          } });
        },
      },
    });
    try {
      await page.press(await page.getByRole('tab', { name: 'Tables and indexes' }));
      expect(await page.getByText('scale_table_1')).toBeTruthy();
      await page.press(await page.getByRole('button', { name: 'Next tables' }));
      expect(await page.getByRole('button', { name: 'Try again' })).toBeTruthy();
      await page.press(await page.getByRole('button', { name: 'Previous tables' }));
      expect(await page.getByText('scale_table_1')).toBeTruthy();
      failPage = false;
      await page.press(await page.getByRole('button', { name: 'Next tables' }));
      await page.press(await page.getByRole('button', { name: 'Try again' }));
      expect(await page.getByText('scale_table_51')).toBeTruthy();
      await page.press(await page.getByRole('button', { name: 'Next tables' }));
      expect(await page.getByText('scale_table_101')).toBeTruthy();
      await page.press(await page.getByRole('button', { name: 'Previous tables' }));
      expect(await page.getByText('scale_table_51')).toBeTruthy();
      expect(reads.filter(read => read.group === 'tables').map(read => read.offset)).toEqual([0, 50, 50, 100]);
      expect(reads.filter(read => read.group === 'indexes')).toHaveLength(1);
      const before = actions.length;
      await page.press(await page.getByRole('button', { name: 'Refresh' }));
      await settle();
      expect(reads.slice(-2)).toEqual(expect.arrayContaining([{ group: 'tables', offset: 50 }, { group: 'indexes', offset: 0 }]));
      expect(actions.slice(before)).toEqual(Array(2).fill(databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1)));
    } finally { await page.dispose(); }
  });

  it('shows the one diagnosed setup state with the producer’s setting when statement statistics are off', async () => {
    const writeClipboard = vi.fn(async () => undefined);
    const handoff = vi.fn<Parameters<typeof createPluginUiActionControlTestHost>[0]>(async () => ({
      ok: true, result: { kind: 'composed', destination: { kind: 'newSessionDraft' } },
    }));
    const actionControl = createPluginUiActionControlTestHost(handoff);
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'setup', mountNonce: 'setup' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderPage,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      subPath: 'insights',
      surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resourceHandlers(),
        executeAction: daemon(() => extensionMissing),
        actionControl: actionControl.handler,
        replacePageLocation: async ({ subPath }) => subPath,
        writeClipboard,
      },
    });
    try {
      await settle();
      expect(
        await page.queryByText('See which statements cost the most'),
      ).toBeTruthy();
      expect(document.querySelector('[data-testid="database-insights-unavailable"]')).not.toBeNull();
      // Add telemetry is the lab's handoff row (glyph, purpose line, disclosure), not a bare title;
      // Ask an agent… carries the agent glyph (lab dbInsights/notEnabled).
      expect(actionControl.presentation('Add telemetry to this app')).toMatchObject({
        description: 'Prepares a session that sets up OpenTelemetry, so each request’s queries show here.',
        icon: 'pulse', disclosure: true,
      });
      expect(actionControl.presentation('Ask an agent…')).toMatchObject({ icon: 'generate' });
      // The setting travels by Copy (lab dbInsights/notEnabled); the page does not print it.
      await page.press(await page.getByRole('button', { name: 'Copy the setting' }));
      expect(writeClipboard).toHaveBeenCalledWith(expect.objectContaining({
        value: "shared_preload_libraries = 'pg_stat_statements'",
      }));
      for (const [title, task] of [
        ['Ask an agent…', { kind: 'enable_pg_stat_statements', target: descriptor.target, stats: { reason: 'extension_missing' } }],
        ['Add telemetry to this app', { kind: 'add_telemetry', scope }],
      ] as const) {
        await act(async () => actionControl.press(title));
        const call = handoff.mock.calls.at(-1);
        expect(call).toBeDefined();
        expect(call?.[0]).toMatchObject({ action: 'session.input.handoff', input: {
          delivery: 'compose', sessionChoice: { kind: 'new' },
          input: { forgeEvidence: { items: [{ source: { kind: 'databaseFinding' } }] } },
        } });
        const input = SessionInputHandoffInputV1Schema.parse(call?.[0].input);
        expect(input.newSession).toEqual({
          kind: 'new', seed: { placement: {
            kind: 'exactTarget', serverId: scope.workspace.serverId,
            machineId: scope.workspace.machineId, directory: scope.workspace.rootPath,
          } },
        });
        expect(JSON.parse(input.input.forgeEvidence!.items[0]!.text)).toMatchObject({ task: { ...task,
          sourceScope: { serverId: scope.workspace.serverId, machineId: scope.workspace.machineId },
        } });
      }
    } finally {
      await page.dispose();
    }
  });

  it.each([
    ['visibility_restricted', /saved Connection.*login that can read/i],
    ['instrumentation_disabled', /Performance Schema.*statements_digest.*restart/i],
  ] as const)('shows MySQL statement statistics recovery for %s', async (reason, nextStep) => {
    const selected: DatabaseDescriptorV1 = { ...descriptor, engine: 'mysql' };
    const observation = { ...extensionMissing, engineId: 'mysql', reason, remediation: undefined } as const;
    const nativeRead = daemon(() => observation);
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'mysql-statistics', mountNonce: 'mysql-statistics' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderPage,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor: selected }),
      subPath: 'insights',
      surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resourceHandlers(selected),
        executeAction: call => call.action === databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1)
          ? Promise.resolve(projectNativeJsonValueForTransport({ ok: false, status: 'unavailable',
            code: 'database_stats_unavailable', reason, observation }))
          : nativeRead(call),
        replacePageLocation: async ({ subPath }) => subPath,
      },
    });
    try {
      await settle();
      const state = document.querySelector('[data-testid="database-insights-unavailable"]');
      expect(state?.textContent).toMatch(nextStep);
      expect(state?.textContent).not.toMatch(/pg_read_all_stats|pg_stat_statements/);
      expect(await page.queryByRole('button', { name: 'Enable statistics' })).toBeFalsy();
      // Findings rest on the same statistics, so they say the same next step.
      await page.press(await page.getByRole('tab', { name: 'Findings' }));
      await settle();
      expect(document.querySelector('[data-testid="database-insights-unavailable"]')?.textContent).toMatch(nextStep);
      expect(await page.queryByText('Findings could not be read')).toBeUndefined();
    } finally {
      await page.dispose();
    }
  });

  it('offers no Try again when the engine keeps no statement statistics (ui-craft: no control that cannot succeed)', async () => {
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'setup-engine', mountNonce: 'setup-engine' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderPage,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      subPath: 'insights',
      surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resourceHandlers(),
        executeAction: daemon(() => ({ ...extensionMissing, reason: 'unsupported_group', remediation: undefined })),
        replacePageLocation: async ({ subPath }) => subPath,
      },
    });
    try {
      await settle();
      expect(await page.queryByText('This database doesn’t keep statement statistics.')).toBeTruthy();
      expect(await page.queryByRole('button', { name: 'Try again' })).toBeFalsy();
    } finally {
      await page.dispose();
    }
  });

  it.each([
    { kind: 'deployment_service', outcome: 'enabled' },
    { kind: 'managed_deployment', outcome: 'enabled' },
    { kind: 'connection', outcome: 'enabled' },
    { kind: 'deployment_service', outcome: 'restart_required' },
  ] as const)('handles mounted $kind statistics setup returning $outcome', async ({ kind, outcome }) => {
    const environment = { serverId: 'home', environmentId: 'prod', projectSourceId: 'billing' };
    const selected: DatabaseDescriptorV1 = {
      ...descriptor,
      target: kind === 'deployment_service'
        ? { kind, environment, deploymentId: 'deploy', targetLinkId: 'link', serviceId: 'db', database: 'billing' }
        : kind === 'managed_deployment'
          ? { kind, environment, targetLinkId: 'link', contribution: { pluginId: 'fixture.provider', contributionId: 'postgres' },
              platformProjectId: 'billing', branchId: 'production', database: 'billing' }
          : { kind, ownerAccountId: scope.accountId, connectionId: 'fixture' },
      capabilities: [{ operation: 'stats.enable', available: true }],
      access: { canRead: true, canWrite: true },
    };
    let installed = false;
    const executeAction = daemon(() => installed ? statements() : extensionMissing);
    const enable = vi.fn<Parameters<typeof createPluginUiActionControlTestHost>[0]>(async () => {
      installed = outcome === 'enabled';
      return { ok: true as const, result: { ok: true, operation: 'stats.enable', status: outcome } };
    });
    const openDeployment = vi.fn(async () => {});
    const actionControl = createPluginUiActionControlTestHost(enable);
    const resource = resourceHandlers(selected);
    const content = async () => {
      if (!installed) return resource.readResource();
      const text = JSON.stringify({ descriptor: selected, ownWriteRevision: 0, relationRevisions: [], statisticsRevision: 1 });
      return { contentType: 'application/json', digest: `sha256:${computeSha256HexDigest(text)}`,
        bytes: new TextEncoder().encode(text) };
    };
    const watchResource = vi.fn(async () => ({ digest: (await content()).digest }));
    const renderActionControl = vi.fn<NonNullable<PluginUiPresentationHost['renderActionControl']>>(() => null);
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'enable', mountNonce: 'enable' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: (context: Parameters<typeof renderPage>[0]) => (
        <PluginUiHostPresentationScope
          environment={projectHappierUiEnvironment(context.surface)}
          presentationHost={{
            renderActionControl,
            renderCodeBlock: () => null,
            renderIcon: () => null,
            renderMarkdown: () => null,
            renderPopover: () => null,
          }}
        >
          {renderPage(context)}
        </PluginUiHostPresentationScope>
      ),
      launchInput: projectNativeJsonValueForTransport({
        scope: kind === 'connection' ? scope : { kind: 'environment', environment },
        descriptor: selected,
      }),
      subPath: 'insights',
      surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { ...resource, readResource: content, watchResource, executeAction, actionControl: actionControl.handler, openDeployment },
    });
    const statementsReads = () => executeAction.mock.calls.filter(([call]) => call.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1));
    try {
      await settle();
      expect(statementsReads()).toHaveLength(1);
      expect(watchResource).toHaveBeenCalledTimes(1);
      expect(enable).not.toHaveBeenCalled();
      expect(renderActionControl).toHaveBeenCalledWith(expect.objectContaining({
        presentation: expect.objectContaining({ title: 'Enable statistics' }),
        reviewedInput: undefined,
      }));
      const enableInput = { action: databaseActionLocalIdV1(DATABASE_STATS_ENABLE_ACTION_ID_V1),
        input: { operation: 'stats.enable', target: selected.target } };
      await act(async () => {
        await actionControl.press('Enable statistics');
        if (installed) page.invalidateResource(DATABASE_CONNECTION_RESOURCE_ID_V1, (await content()).digest);
      });
      await settle();
      expect(enable).toHaveBeenCalledOnce();
      expect(enable).toHaveBeenCalledWith(expect.objectContaining(enableInput));
      if (outcome === 'restart_required') {
        expect(openDeployment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ request: {
          environmentId: environment.environmentId,
          serverId: environment.serverId,
          proposedServiceEdit: {
            edit: { service: 'db', change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] } },
            redeploy: true,
          },
        } }));
        expect(statementsReads()).toHaveLength(1);
        return;
      }
      expect(openDeployment).not.toHaveBeenCalled();
      expect(await page.getByText(SLOW)).toBeTruthy();
      expect(statementsReads()).toHaveLength(2);
      expect(watchResource).toHaveBeenCalledTimes(2);
    } finally { await page.dispose(); }
  });

  it('renders the typed engine failure from enabling statistics', async () => {
    const selected: DatabaseDescriptorV1 = { ...descriptor,
      target: { kind: 'connection', ownerAccountId: scope.accountId, connectionId: 'fixture' },
      capabilities: [{ operation: 'stats.enable', available: true }], access: { canRead: true, canWrite: true } };
    const actionControl = createPluginUiActionControlTestHost(async () => ({ ok: true, result: {
      ok: false, status: 'failed', code: 'database_engine_error',
      cause: { source: 'engine', code: '58P01', message: 'Statistics extension files are unavailable.' },
    } }));
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'enable-failure', mountNonce: 'enable-failure' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)}
        presentationHost={{ renderActionControl: () => null, renderCodeBlock: () => null,
          renderIcon: () => null, renderMarkdown: () => null, renderPopover: () => null }}>
        {renderPage(context)}
      </PluginUiHostPresentationScope>,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor: selected }),
      subPath: 'insights',
      surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { ...resourceHandlers(selected), executeAction: daemon(() => extensionMissing), actionControl: actionControl.handler },
    });
    try {
      await settle();
      await act(async () => actionControl.press('Enable statistics'));
      await settle();
      expect(await page.queryByText('Statistics extension files are unavailable.')).toBeTruthy();
      await page.press(await page.getByRole('button', { name: 'Details' }));
      expect(document.body.textContent).toContain('database_engine_error');
    } finally { await page.dispose(); }
  });

  it('prepares a telemetry setup draft from an empty worktree Insights rail', async () => {
    const handoff = vi.fn<Parameters<typeof createPluginUiActionControlTestHost>[0]>(async () => ({
      ok: true, result: { kind: 'composed', destination: { kind: 'newSessionDraft' } },
    }));
    const actionControl = createPluginUiActionControlTestHost(handoff);
    const rail = await createPluginUiTestkit({
      identity: { instanceId: 'empty-insights', mountNonce: 'empty-insights' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderRail,
      launchInput: projectNativeJsonValueForTransport({ scope }),
      surfaceContext: createSurfaceContextFixture({
        mount: { kind: 'destination', destination: { pluginId: 'happier.database', localId: 'insights-session-rail' },
          container: 'rightSidebarTab' },
        target: { kind: 'session', sessionId: 'session-1' },
      }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resourceHandlers(),
        actionControl: actionControl.handler,
        executeAction: async () => ({ targets: [], completeness: { complete: true } }),
      },
    });
    try {
      await settle();
      await act(async () => actionControl.press('Add telemetry to this app'));
      const input = SessionInputHandoffInputV1Schema.parse(handoff.mock.calls[0]?.[0].input);
      expect(input.delivery).toBe('compose');
      expect(input.sessionChoice).toEqual({ kind: 'new' });
      expect(input.newSession).toEqual({
        kind: 'new', seed: { placement: {
          kind: 'exactTarget', serverId: scope.workspace.serverId,
          machineId: scope.workspace.machineId, directory: scope.workspace.rootPath,
        } },
      });
      expect(JSON.parse(input.input.forgeEvidence!.items[0]!.text)).toMatchObject({ task: { kind: 'add_telemetry', scope } });
    } finally {
      await rail.dispose();
    }
  });

  it('keeps the opened rail statement selected when the rail remounts', async () => {
    // A phone round trip remounts the rail while Details keeps the statement it opened (R048).
    const executeAction = daemon(statements);
    const mountRail = (id: string) => createPluginUiTestkit({
      identity: { instanceId: id, mountNonce: id },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderRail,
      launchInput: projectNativeJsonValueForTransport({ scope }),
      surfaceContext: createSurfaceContextFixture({
        mount: { kind: 'destination', destination: { pluginId: 'happier.database', localId: 'insights-session-rail' },
          container: 'rightSidebarTab' },
        target: { kind: 'session', sessionId: 'session-remount' },
      }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { ...resourceHandlers(), executeAction, openSurface: async () => {} },
    });
    // Rail rows draw their selection only; the opened row reads differently from the row under it.
    const rowStyles = () => {
      const controls = [...document.querySelectorAll<HTMLElement>('[role="button"]')];
      const styleOf = (shape: string) => controls.find(control => control.textContent?.includes(shape))!.getAttribute('style');
      return [styleOf(SLOW), styleOf(LINES)] as const;
    };
    const before = await mountRail('rail-before-trip');
    try {
      await settle();
      const [opened, next] = rowStyles();
      expect(opened).toBe(next);
      await act(async () => { await before.press(await statementRow(before, SLOW)); });
      const [openedNow, nextNow] = rowStyles();
      expect(openedNow).not.toBe(nextNow);
    } finally {
      await before.dispose();
    }
    const after = await mountRail('rail-after-trip');
    try {
      await settle();
      const [opened, next] = rowStyles();
      expect(opened).not.toBe(next);
    } finally {
      await after.dispose();
    }
  });

  it('reopens a statement from its restored Details tab with a fresh connection demand', async () => {
    const restoredKey = workbenchDetailsInstanceKey(databaseTargetKey(descriptor), 'q-slow');
    const surfaceContext = createSurfaceContextFixture({
      accountScope: { serverId: scope.workspace.serverId, accountId: scope.accountId },
      mount: { kind: 'destination', destination: { pluginId: 'happier.database', localId: 'insights-project-details' },
        container: 'detailsTab' },
      target: { kind: 'project', installationId: scope.installationId, projectKey: scope.projectKey,
        checkout: { id: scope.workspace.workspaceId, serverId: scope.workspace.serverId, machineId: descriptor.placement.machineId,
          rootPath: scope.workspace.rootPath, createdAtMs: 1, label: null, lastOpenedAtMs: null } },
    });
    const openSurface = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openSurface']>>(async () => {});
    const read = daemon(statements);
    let chooserSubscription: string | undefined;
    const exactReads = vi.fn();
    const details = await createPluginUiTestkit({
      identity: { instanceId: restoredKey, mountNonce: 'restored-details' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderRail,
      surfaceContext,
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resourceHandlers(),
        openSurface,
        async executeAction(call) {
          if (call.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1)) {
            const input = DatabaseOperationInputV1Schema.parse(call.input);
            if (input.operation !== 'stats.read' || input.request.group !== 'statements')
              throw new Error('Expected statement statistics');
            if (input.request.selection.statementKey === undefined) {
              chooserSubscription = input.subscriptionId;
            } else {
              exactReads(input.request.selection.statementKey);
              // The new launch replaces the chooser's admitted Resource context.
              if (!input.subscriptionId || input.subscriptionId === chooserSubscription)
                throw new PluginError({ code: 'plugin_resource_demand_unavailable' });
            }
          }
          return read(call);
        },
      },
    });
    try {
      await settle();
      expect(chooserSubscription).toEqual(expect.any(String));
      expect(await details.getByText(SLOW)).toBeTruthy();
      await act(async () => { await details.press(await statementRow(details, SLOW)); });
      await settle();
      expect(openSurface).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        instanceKey: restoredKey, input: expect.objectContaining({ place: 'q-slow' }),
      }));
      await details.updateLaunchInput(openSurface.mock.calls[0]![0].input);
      await settle();
      expect(exactReads.mock.calls).toEqual([['q-slow']]);
      expect(await details.queryByRole('button', { name: 'More' })).toBeTruthy();

      await details.updateSurface({ ...surfaceContext, textScale: 1.1 });
      await settle();
      expect(exactReads.mock.calls).toEqual([['q-slow']]);
    } finally {
      await details.dispose();
    }
  });

  it('retries a refused exact statement read before reporting an evicted statement', async () => {
    let refused = true;
    const read = daemon(() => ({ ...statements(), data: [] }));
    const detail = await createPluginUiTestkit({
      identity: { instanceId: 'refused-statement', mountNonce: 'refused-statement' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderRail,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor, place: 'q-slow' }),
      surfaceContext: createSurfaceContextFixture({
        mount: { kind: 'destination', destination: { pluginId: 'happier.database', localId: 'insights-session-details' },
          container: 'detailsTab' },
        target: { kind: 'session', sessionId: 'session-1' },
      }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { ...resourceHandlers(), executeAction: call => {
        if (refused && call.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1)) {
          const input = DatabaseOperationInputV1Schema.parse(call.input);
          if (input.operation === 'stats.read' && input.request.group === 'statements' && input.request.selection.statementKey === 'q-slow') {
            return { ok: false, status: 'failed', code: 'database_connection_unavailable' };
          }
        }
        return read(call);
      } },
    });
    try {
      await settle();
      expect(await detail.queryByText('This statement is no longer in the statistics')).toBeUndefined();
      expect(await detail.getByText('Statement statistics could not be read')).toBeTruthy();
      await detail.press(await detail.getByRole('button', { name: 'Details' }));
      expect(await detail.getByText('database_connection_unavailable')).toBeTruthy();
      refused = false;
      await detail.press(await detail.getByRole('button', { name: 'Try again' }));
      expect(await detail.getByText('This statement is no longer in the statistics')).toBeTruthy();
    } finally { await detail.dispose(); }
  });

  it.each(['setup', 'read error'] as const)('opens independent rail Findings during statement %s and can retry', async failure => {
    let unavailable = true;
    const openSurface = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openSurface']>>(async () => {});
    const read = daemon(() => unavailable ? extensionMissing : statements());
    const listId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1);
    const target = { kind: 'session' as const, sessionId: 'session-1' };
    const rail = await createPluginUiTestkit({
      identity: { instanceId: 'rail-unavailable', mountNonce: failure },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderRail,
      launchInput: projectNativeJsonValueForTransport({ scope }),
      surfaceContext: createSurfaceContextFixture({
        mount: { kind: 'destination', destination: { pluginId: 'happier.database', localId: 'insights-session-rail' },
          container: 'rightSidebarTab' },
        target: { kind: 'session', sessionId: 'session-1' },
      }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { ...resourceHandlers(), openSurface, async executeAction(call) {
        if (unavailable && failure === 'read error' && call.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1)) {
          throw new PluginError({ code: 'offline' });
        }
        return read(call);
      } },
    });
    try {
      await settle();
      const findings = await rail.queryByRole('button', { name: 'Findings' });
      expect.soft(findings).toBeTruthy();
      if (findings) {
        await rail.press(findings);
        expect(openSurface.mock.lastCall?.[0]).toMatchObject({
          view: { localId: 'insights-session-details' }, input: { scope, descriptor },
        });
        const opened = openSurface.mock.lastCall![0];
        if (typeof opened.view === 'string') throw new Error('Expected the addressed Details contribution');
        expect(opened.input).not.toHaveProperty('place');
        const details = await createPluginUiTestkit({
          identity: { instanceId: 'rail-findings-details', mountNonce: failure },
          authorPlugin: { id: 'happier.database', version: '0.0.0' },
          surface: renderRail,
          launchInput: opened.input,
          surfaceContext: createSurfaceContextFixture({
            mount: { kind: 'destination', destination: opened.view, container: 'detailsTab' }, target,
          }),
          adapter: createPluginUiRnwSemanticSurfaceAdapter(),
          handlers: { ...resourceHandlers(), executeAction: async call => {
            if (call.action !== listId) return read(call);
            if (DatabaseFindingsListInputV1Schema.parse(call.input).request.group !== 'tables') {
              return projectNativeJsonValueForTransport({ ok: false, status: 'unavailable',
                code: 'database_stats_unavailable', reason: 'extension_missing', observation: extensionMissing });
            }
            return projectNativeJsonValueForTransport(DatabaseFindingsListResultV1Schema.parse({
              ok: true, completeness: { complete: true },
              observation: { v: 1, sourceRef: { pluginId: 'happier.database', localId: listId },
                sourceScope: { machineId: scope.workspace.machineId, serverId: scope.workspace.serverId },
                evidenceIdentity: 'rail-table-observation', kind: 'tables', observedWindow: { fromMs: 1, toMs: 1 },
                coverage: { status: 'complete' }, summary: { records: 1 } },
              findings: [{ recordKey: 'invoice-lines', reason: 'full_scans', summary: { records: 1 },
                object: { kind: 'table', relation: { schema: 'public', name: 'invoice_lines' } } }],
            }));
          } },
        });
        try {
          await settle();
          await details.press(await details.getByRole('radio', { name: 'Tables' }));
          await settle();
          expect((await details.getAllByRole('button')).some(button => button.name?.startsWith('invoice_lines,'))).toBe(true);
        } finally { await details.dispose(); }
      }
      unavailable = false;
      await rail.press(await rail.getByRole('button', { name: 'Try again' }));
      await settle();
      expect(await rail.getByText(SLOW)).toBeTruthy();
    } finally { await rail.dispose(); }
  });

  it('records only the shown rail statements and opens the selected details tab', async () => {
    const openSurface = vi.fn<NonNullable<PluginUiTestkitHostHandlers['openSurface']>>(async () => {});
    const observe = vi.fn<HostDatabaseLastLook['observe']>(() => ({
      comparison: { status: 'unavailable', reason: 'previous_sample_required' }, persistenceError: null,
    }));
    const presentationHost: PluginUiPresentationHost = {
      renderCodeBlock: () => null, renderIcon: () => null, renderMarkdown: () => null, renderPopover: () => null,
      databaseWorkbench: {
        activityResource: () => { throw new Error('An Insights rail must not acquire Activity'); },
        lastLook: () => ({ observe }),
      },
    };
    const sample = statements();
    if (sample.status !== 'available' || sample.group !== 'statements') throw new Error('Expected the ranked statements fixture');
    const lowerRanked = Array.from({ length: 7 }, (_, index) => ({ ...sample.data[1]!,
      key: `q-lower-${index + 1}`, shape: `select * from lower_ranked_${index + 1}` }));
    sample.data.push(...lowerRanked);
    let observation: DatabaseStatsObservationV1 = sample;
    let installedVersion = '1.10';
    let demandVersion = installedVersion;
    let pendingRead: Promise<void> | undefined;
    const refreshedStatement = 'SELECT invoice_id FROM upgraded_invoice_stats';
    const executeAction = daemon(() => {
      if (observation.status !== 'available' || observation.group !== 'statements' || demandVersion === '1.10') return observation;
      return { ...observation, data: observation.data.map(row => row.key === 'q-slow' ? { ...row, shape: refreshedStatement } : row) };
    });
    const commits = vi.fn();
    const resources = resourceHandlers();
    const watchResource = vi.fn(async () => {
      demandVersion = installedVersion;
      return resources.watchResource();
    });
    const rail = await createPluginUiTestkit({
      identity: { instanceId: 'rail', mountNonce: 'rail' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => <Profiler id="insights-rail" onRender={commits}>
        <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)}
          presentationHost={presentationHost}>{renderRail(context)}</PluginUiHostPresentationScope>
      </Profiler>,
      launchInput: projectNativeJsonValueForTransport({ scope }),
      surfaceContext: createSurfaceContextFixture({
        accountScope: { serverId: scope.workspace.serverId, accountId: scope.accountId },
        mount: {
          kind: 'destination',
          destination: {
            pluginId: 'happier.database',
            localId: 'insights-session-rail',
          },
          container: 'rightSidebarTab',
        },
        target: { kind: 'session', sessionId: 'session-1' },
      }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resources,
        watchResource,
        async executeAction(call) {
          if (call.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1)) await pendingRead;
          return executeAction(call);
        },
        openSurface,
      },
    });
    try {
      await settle();
      expect(await rail.queryByText(SLOW)).toBeTruthy();
      await rail.press(await rail.getByRole('button', { name: 'Findings' }));
      expect(openSurface.mock.lastCall?.[0]).toMatchObject({
        view: expect.objectContaining({ localId: 'insights-session-details' }),
        input: { scope, descriptor },
      });
      expect(openSurface.mock.lastCall?.[0].input).not.toHaveProperty('place');
      expect(observe.mock.calls.map(([, shownKeys]) => shownKeys)).toEqual([
        ['q-slow', 'q-lines', ...lowerRanked.slice(0, -1).map(row => row.key)],
      ]);
      expect(executeAction.mock.calls.filter(([call]) => call.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1)))
        .toHaveLength(1);
      const watchesBeforeRefresh = watchResource.mock.calls.length;
      const commitsBeforeRefresh = commits.mock.calls.length;
      installedVersion = '1.11';
      await rail.press(await rail.getByRole('button', { name: 'Refresh' }));
      await settle();
      const availableRefreshCommits = commits.mock.calls.length - commitsBeforeRefresh;
      expect(await rail.queryByText(refreshedStatement)).toBeTruthy();
      expect(watchResource).toHaveBeenCalledTimes(watchesBeforeRefresh + 1);
      expect(executeAction.mock.calls.filter(([call]) => call.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1)))
        .toHaveLength(2);
      await act(async () => {
        await rail.press(await statementRow(rail, refreshedStatement));
      });
      expect(openSurface).toHaveBeenCalledWith(
        expect.objectContaining({
          view: expect.objectContaining({
            localId: 'insights-session-details',
          }),
          input: expect.objectContaining({ place: 'q-slow' }),
          instanceKey: expect.any(String),
        }),
      );
      expect(openSurface.mock.lastCall?.[0]).not.toHaveProperty('subPath');

      // The old answer is useful while Refresh is pending. A settled setup answer replaces it.
      let finishRead!: () => void;
      pendingRead = new Promise<void>(resolve => { finishRead = resolve; });
      observation = extensionMissing;
      const commitsBeforeDropRefresh = commits.mock.calls.length;
      await rail.press(await rail.getByRole('button', { name: 'Refresh' }));
      expect(await rail.getByText(refreshedStatement)).toBeTruthy();
      const refresh = () => document.querySelector('[aria-label="Refresh"]');
      expect(refresh()?.getAttribute('aria-busy')).toBe('true');
      expect(commits).toHaveBeenCalledTimes(commitsBeforeDropRefresh + 1);
      await act(async () => finishRead());
      await settle();
      expect(await rail.getByText('See which statements cost the most')).toBeTruthy();
      expect(await rail.queryByText(refreshedStatement)).toBeUndefined();
      expect(watchResource).toHaveBeenCalledTimes(watchesBeforeRefresh + 2);
      expect(availableRefreshCommits).toBeGreaterThan(0);
      // A fast read can batch the busy/settled transitions in one commit.
      expect(commits.mock.calls.length - commitsBeforeDropRefresh).toBeLessThanOrEqual(availableRefreshCommits + 1);
    } finally {
      await rail.dispose();
    }
  });

  it.each(['Statements', 'Findings'] as const)('opens a masked %s draft and explains it after the value is bound', async tab => {
    const shape = 'SELECT * FROM public.invoices WHERE attributes ? ?';
    const sql = 'SELECT * FROM public.invoices WHERE attributes ? $1';
    const sample = () => ({ ...statements(), data: [{ ...statements().data[0]!, shape }] });
    const nativeRead = daemon(sample);
    const listId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1);
    const readId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1);
    const observation = {
      v: 1, sourceRef: { pluginId: 'happier.database', localId: listId },
      sourceScope: { serverId: scope.workspace.serverId, machineId: scope.workspace.machineId },
      evidenceIdentity: 'explain-draft', kind: 'statements', observedWindow: { fromMs: 1, toMs: 1 },
      coverage: { status: 'complete' }, summary: { records: 1, calls: '10', totalTimeMs: 1000 },
    };
    const plan = 'Seq Scan on public.invoices';
    const explain = vi.fn<Parameters<typeof createPluginUiActionControlTestHost>[0]>(async () => ({
      ok: true, result: { ok: true, operation: 'statement.explain', format: 'text', plan, completeness: { complete: true } },
    }));
    const control = createPluginUiActionControlTestHost(explain);
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'masked-draft', mountNonce: 'masked-draft' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)}
        presentationHost={{ ...findingActionPresentation, renderCodeBlock: ({ code }) => <pre>{code}</pre> }}>
        {renderPage(context)}
      </PluginUiHostPresentationScope>,
      subPath: 'insights', launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      surfaceContext: pageContext(), adapter: createPluginUiRnwSemanticSurfaceAdapter({ actionBindings: { commit: control.commit } }),
      handlers: { ...resourceHandlers(), actionControl: control.handler, replacePageLocation: async ({ subPath }) => subPath,
        executeAction: call => call.action === listId ? projectNativeJsonValueForTransport({ ok: true, observation,
          findings: [{ recordKey: sample().data[0]!.key, reason: 'slow', normalizedShape: shape, summary: observation.summary }],
          completeness: { complete: true } })
          : call.action === readId ? projectNativeJsonValueForTransport({ ok: true, finding: { ...observation, target: descriptor.target,
            normalizedShape: shape, verification: { read: statementByKey(sample().data[0]!.key), basis } } }) : nativeRead(call),
      },
    });
    try {
      await page.press(await page.getByRole('tab', { name: tab }));
      const row = (await page.getAllByRole('button')).find(button => button.name?.includes(shape));
      expect(row).toBeDefined();
      await page.press(row!);
      await settle();
      expect(await page.getByText('In the Console, replace masked values shown as ? before choosing Explain.')).toBeTruthy();
      await page.press(await page.getByRole('button', { name: 'Open in Console' }));
      await settle();
      const editor = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Code"]')!;
      expect(editor.value).toBe(shape);
      async function editField(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
        await act(async () => {
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
          field.dispatchEvent(new Event('input', { bubbles: true }));
        });
      }
      await editField(editor, sql);
      const value = document.querySelector<HTMLInputElement>('input[aria-label="Value of $1"]')!;
      await editField(value, 'paid');
      await act(async () => control.press('Explain'));
      expect(explain.mock.lastCall?.[0].input).toMatchObject({
        operation: 'statement.explain', statement: { sql, parameters: [{ type: 'text', value: 'paid' }] },
      });
      expect(await page.getByText(plan)).toBeTruthy();
    } finally { await page.dispose(); }
  });

  it.each([
    { shared: true, name: 'with its text' },
    { shared: false, name: 'without its text' },
  ])('ranks the statement detail actions and promises Explain only where the Console opens ($name)', async ({ shared }) => {
    const observation = () => {
      const base = statements();
      if (base.status !== 'available' || base.group !== 'statements') throw new Error('Expected statements');
      return { ...base, data: base.data.map(row => {
        if (shared || row.key !== 'q-slow') return row;
        const { shape: _hidden, ...rest } = row;
        return rest;
      }) };
    };
    const writeClipboard = vi.fn(async () => {});
    const details = await createPluginUiTestkit({
      identity: { instanceId: `detail-actions-${shared}`, mountNonce: `detail-actions-${shared}` },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: context => <PluginUiHostPresentationScope environment={projectHappierUiEnvironment(context.surface)}
        presentationHost={{ ...findingActionPresentation, renderCodeBlock: ({ code }) => <pre>{code}</pre>,
          renderPopover: popover => popover.open ? popover.content({ maxHeight: 10_000, requestClose: () => popover.onRequestClose() }) : null }}>
        {renderRail(context)}
      </PluginUiHostPresentationScope>,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor, place: 'q-slow' }),
      surfaceContext: createSurfaceContextFixture({
        mount: { kind: 'destination', destination: { pluginId: 'happier.database', localId: 'insights-session-details' },
          container: 'detailsTab' },
        target: { kind: 'session', sessionId: 'session-1' },
      }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { ...resourceHandlers(), writeClipboard, executeAction: daemon(observation),
        actionControl: createPluginUiActionControlTestHost(async () => { throw new Error('No action pressed'); }).handler },
    });
    try {
      await settle();
      const hint = 'In the Console, replace masked values shown as ? before choosing Explain.';
      const names = (await details.getAllByRole('button')).map(button => button.name);
      if (shared) {
        expect(await details.queryByText(hint)).toBeTruthy();
        const content = document.querySelector('[data-testid="statement-detail-content"]');
        const sql = document.querySelector('pre');
        expect(sql?.textContent).toBe(SLOW);
        expect(content?.textContent).toContain(hint);
        expect(content?.querySelector('[role="group"][aria-label^="Calls:"]')).toBeTruthy();
        expect(content?.textContent).toContain('Open in Console');
        expect(content?.contains(sql)).toBe(false);
        // One lead and one more in sight; the quieter actions wait behind More, in this order.
        const quiet = ['Send brief', 'Automate…', 'Check for index suggestions', 'Copy statement'];
        expect(names.filter(name => name !== undefined && quiet.includes(name))).toEqual([]);
        expect(names.filter(name => name !== undefined && ['Open in Console', 'Ask for investigation', 'More'].includes(name)))
          .toEqual(['Open in Console', 'Ask for investigation', 'More']);
        await openMore(details);
        expect(await details.queryByRole('menuitem', { name: 'Copy statement' })).toBeTruthy();
        expect((await details.getAllByRole('menuitem')).map(item => item.name))
          .toEqual(quiet);
        await act(async () => { await details.press(await details.getByRole('menuitem', { name: 'Copy statement' })); });
        expect(writeClipboard).toHaveBeenCalledWith(expect.objectContaining({ value: SLOW }));
        expect(await details.getByRole('menuitem', { name: 'Copied' })).toBeTruthy();
      } else {
        // No text to open: no Console action, and no promise of an Explain this detail cannot reach.
        expect(await details.queryByText(hint)).toBeUndefined();
        expect(await details.queryByText('The database didn’t share this statement’s text.')).toBeTruthy();
        expect(document.querySelector('[data-testid="statement-detail-content"]')?.textContent)
          .toContain('The database didn’t share this statement’s text.');
        expect(names).not.toContain('Open in Console');
        expect(names).toContain('Ask for investigation');
      }
    } finally {
      await details.dispose();
    }
  });

  it('opens a check of the statement from its bell and says why when it cannot', async () => {
    const openResource = vi.fn<NonNullable<NonNullable<Parameters<typeof createPluginUiTestkit>[0]['handlers']>['openResource']>>();
    openResource.mockRejectedValueOnce(new PluginError({ code: 'unavailable', message: 'The computer is off' }));
    const details = await createPluginUiTestkit({
      identity: { instanceId: 'statement-bell', mountNonce: 'statement-bell' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderRail,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor, place: 'q-slow' }),
      surfaceContext: createSurfaceContextFixture({
        mount: { kind: 'destination', destination: { pluginId: 'happier.database', localId: 'insights-session-details' },
          container: 'detailsTab' },
        target: { kind: 'session', sessionId: 'session-1' },
      }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { ...resourceHandlers(), openResource, executeAction: daemon(statements) },
    });
    try {
      await settle();
      const press = async () => act(async () => { await details.press(await details.getByRole('button', { name: 'Tell me when this gets slow again' })); });
      await press();
      await settle();
      expect(await details.queryByText('The computer is off')).toBeTruthy();
      await press();
      await settle();
      expect(await details.queryByText('The computer is off')).toBeUndefined();
      expect(openResource).toHaveBeenCalledTimes(2);
      expect(openResource.mock.calls[1]?.[0]).toMatchObject({ resource: { kind: 'workflow_reading', name: 'Mean time',
        binding: { inputs: { target: descriptor.target, statementKey: 'q-slow' } } } });
    } finally {
      await details.dispose();
    }
  });

  it('reads index suggestions only on demand and retries without losing the statement detail', async () => {
    const normalStats = daemon(statements);
    let adviceReads = 0;
    const executeAction = vi.fn(async (call: PluginUiTestkitExecuteActionInput) => {
      const input = call.input;
      if (!input || typeof input !== 'object' || !('request' in input)
        || !(input.request && typeof input.request === 'object' && 'group' in input.request)
        || input.request.group !== 'indexAdvice') {
        return normalStats(call);
      }
      expect(input).toMatchObject({ target: descriptor.target,
        request: { group: 'indexAdvice', selection: { statementKey: 'q-slow' } } });
      expect(input).not.toHaveProperty('subscriptionId');
      adviceReads++;
      return projectNativeJsonValueForTransport({ ok: true, operation: 'stats.read',
        observation: { v: 1, observedAtMs: 1, engineId: 'postgresql', scope: { database: 'billing_dev' },
          intervalBasis: basis, group: 'indexAdvice', ...(adviceReads === 1
            ? { status: 'unavailable', reason: 'hypopg_missing' }
            : { status: 'available', coverage: { status: 'complete' }, completeness: { complete: true },
                data: [{ relation: { schema: 'public', name: 'invoice' }, column: 'buyer_id',
                  baselineCost: 250, candidateCost: 12.5 }] }) } });
    });
    const details = await createPluginUiTestkit({
      identity: { instanceId: 'details', mountNonce: 'details' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderRail,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor, place: 'q-slow' }),
      surfaceContext: createSurfaceContextFixture({
        mount: {
          kind: 'destination',
          destination: {
            pluginId: 'happier.database',
            localId: 'insights-session-details',
          },
          container: 'detailsTab',
        },
        target: { kind: 'session', sessionId: 'session-1' },
      }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: { ...resourceHandlers(), executeAction },
    });
    try {
      await settle();
      const read = executeAction.mock.calls.find(
        ([call]) => call.action === databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1),
      )?.[0];
      expect(read?.input).toMatchObject({
        request: { group: 'statements', selection: { statementKey: 'q-slow' } },
      });
      expect(await details.queryByRole('group', {
        name: 'Read from memory: 99.2%, of the blocks it read',
      })).toBeTruthy();
      expect(adviceReads).toBe(0);
      await openMore(details);
      const check = await details.queryByRole('menuitem', { name: 'Check for index suggestions' });
      expect(check).toBeTruthy();
      await act(async () => { await details.press(check!); });
      expect(adviceReads).toBe(1);
      expect(await details.queryByRole('button', { name: 'Open in Console' })).toBeTruthy();
      const retry = await details.queryByRole('button', { name: 'Retry' });
      expect(retry).toBeTruthy();
      await act(async () => { await details.press(retry!); });
      expect(adviceReads).toBe(2);
      expect(await details.queryByRole('group', { name: 'Estimated cost before: 250' })).toBeTruthy();
      expect(await details.queryByRole('group', { name: 'Estimated cost after: 12.5' })).toBeTruthy();
      const beforeCost = document.querySelector('[role="group"][aria-label="Estimated cost before: 250"]');
      const afterCost = document.querySelector('[role="group"][aria-label="Estimated cost after: 12.5"]');
      expect(beforeCost?.textContent).toContain('Estimated cost before');
      expect(afterCost?.textContent).toContain('Estimated cost after');
    } finally {
      await details.dispose();
    }
    expect(adviceReads).toBe(2);
  });

  it('says which statements index suggestions cover and offers no Retry that cannot change the answer', async () => {
    const normalStats = daemon(statements);
    const executeAction = vi.fn(async (call: PluginUiTestkitExecuteActionInput) => {
      if (!JSON.stringify(call.input ?? null).includes('"group":"indexAdvice"')) return normalStats(call);
      return projectNativeJsonValueForTransport({ ok: true, operation: 'stats.read',
        observation: { v: 1, observedAtMs: 1, engineId: 'postgresql', scope: { database: 'billing_dev' },
          intervalBasis: basis, group: 'indexAdvice', status: 'unavailable', reason: 'index_advice_statement_unsupported' } });
    });
    const details = await createPluginUiTestkit({
      identity: { instanceId: 'details-shape', mountNonce: 'details-shape' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderRail,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor, place: 'q-slow' }),
      surfaceContext: createSurfaceContextFixture({
        mount: { kind: 'destination', destination: { pluginId: 'happier.database', localId: 'insights-session-details' },
          container: 'detailsTab' },
        target: { kind: 'session', sessionId: 'session-1' },
      }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true }),
      handlers: { ...resourceHandlers(), executeAction },
    });
    try {
      await settle();
      await openMore(details);
      await act(async () => { await details.press((await details.queryByRole('menuitem', { name: 'Check for index suggestions' }))!); });
      expect(await details.queryByText('Index suggestions cover one-table reads written as select * from schema.table where …')).toBeTruthy();
      expect(await details.queryByRole('button', { name: 'Retry' })).toBeFalsy();
    } finally {
      await details.dispose();
    }
  });

  it('opens the editable Session Composer with one brief build and one handoff per press', async () => {
    const readId = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1);
    const buildId = databaseActionLocalIdV1(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1);
    const baseline = {
      v: 1,
      sourceRef: { pluginId: 'happier.database', localId: databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1) },
      sourceScope: { serverId: scope.workspace.serverId, machineId: scope.workspace.machineId },
      evidenceIdentity: 'statement-evidence',
      kind: 'statements',
      observedWindow: { fromMs: 1, toMs: 1 },
      coverage: { status: 'complete' },
      summary: { records: 1, calls: '18420' },
    };
    const nativeRead = daemon(statements);
    const executeAction = vi.fn(async (call: PluginUiTestkitExecuteActionInput) => {
      if (call.action === readId) {
        return projectNativeJsonValueForTransport({ ok: true, finding: {
          ...baseline, target: descriptor.target, normalizedShape: SLOW,
          verification: { read: statementByKey('q-slow'), basis },
        } });
      }
      if (call.action === buildId) {
        const input = DatabaseFindingBriefBuildInputV1Schema.parse(call.input);
        const current = DatabaseFindingReadResultV1Schema.parse({ ok: true, finding: {
          ...baseline, target: descriptor.target, normalizedShape: SLOW,
          summary: { records: 1, calls: '19200' },
          verification: { read: statementByKey('q-slow'), basis },
        } });
        if (!current.ok) throw new Error('Missing current statement');
        return projectNativeJsonValueForTransport({ ok: true, brief: buildDatabaseFindingBriefV1(current.finding, input.baseline) });
      }
      return nativeRead(call);
    });
    const handoff = vi.fn<Parameters<typeof createPluginUiActionControlTestHost>[0]>(async () => ({
      ok: true, result: { kind: 'composed', destination: { kind: 'newSessionDraft' } },
    }));
    const actionControl = createPluginUiActionControlTestHost(handoff);
    const openSurface = vi.fn(async () => {});
    const openAutomationEvent = vi.fn(async (_request: unknown) => {});
    const details = await createPluginUiTestkit({
      identity: { instanceId: 'finding', mountNonce: 'finding' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderRail,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor, place: 'q-slow' }),
      surfaceContext: createSurfaceContextFixture({
        mount: { kind: 'destination', destination: { pluginId: 'happier.database', localId: 'insights-session-details' }, container: 'detailsTab' },
        target: { kind: 'session', sessionId: 'session-1' },
      }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, actionBindings: { commit: actionControl.commit } }),
      handlers: { ...resourceHandlers(), executeAction, actionControl: actionControl.handler, openSurface, openAutomationEvent,
        selectActionInput: async () => ({ kind: 'sessionAddress', session: { serverId: scope.workspace.serverId, sessionId: 'session-1' } }),
      },
    });
    function findingCalls() {
      return executeAction.mock.calls.map(([call]) => call).filter(call => call.action === readId || call.action === buildId);
    }
    try {
      await settle();
      expect(findingCalls()).toHaveLength(0);
      await openMore(details);
      const workflow = await details.findByRole('menuitem', { name: 'Automate…' });
      await act(async () => { await details.press(workflow); });
      expect(findingCalls().at(-1)).toMatchObject({ action: readId, input: { target: descriptor.target, recordKey: 'q-slow' } });
      expect(openAutomationEvent.mock.lastCall?.[0]).toMatchObject({
        request: {
          eventRef: { pluginId: 'happier.database', localId: 'finding-observed' },
          monitoringMachineId: scope.workspace.machineId,
          setupInput: { sourceScope: baseline.sourceScope },
          initialFilter: { v: 1, all: [{ op: 'eq', field: '/observation/kind', value: 'statements' }] },
        },
      });
      expect(handoff).not.toHaveBeenCalled();
      await openMore(details);
      await act(async () => { await details.press(await details.getByRole('menuitem', { name: 'Send brief' })); });
      expect(handoff).toHaveBeenCalledOnce();
      const delivered = SessionInputHandoffInputV1Schema.parse(handoff.mock.lastCall?.[0].input);
      expect(JSON.parse(delivered.input.forgeEvidence!.items[0]!.text)).toMatchObject({
        baseline: { summary: { calls: '18420' }, basis },
        currentDetail: { summary: { calls: '19200' } },
      });
      expect(findingCalls().slice(1)).toMatchObject([
        { action: buildId, input: { target: descriptor.target, recordKey: 'q-slow' } },
      ]);
      expect(handoff).toHaveBeenLastCalledWith(expect.objectContaining({
        action: 'session.input.handoff',
        input: expect.objectContaining({ delivery: 'compose', sessionChoice: expect.objectContaining({ kind: 'existing' }) }),
      }));
      handoff.mockResolvedValueOnce({ ok: true, result: { v: 1, handoff: { kind: 'unavailable', reason: 'evidenceInvalid' },
        failure: { codes: ['database_finding_expired'] } } });
      await act(async () => { await actionControl.press('Ask for investigation'); });
      expect(handoff).toHaveBeenCalledTimes(2);
      expect(findingCalls().filter(call => call.action === buildId)).toHaveLength(1);
      expect(await details.queryByText('Investigate the selected statement')).toBeUndefined();
      expect(handoff.mock.lastCall?.[0].action).toEqual(TRIAGE_SESSION_HANDOFF_ACTION_REF_V1);
      const configured = handoff.mock.lastCall?.[0].input;
      expect(configured).toMatchObject({ v: 1, handoff: expect.any(Object) });
      const parsed = TriageSessionHandoffInputV1Schema.parse(configured && typeof configured === 'object' && 'handoff' in configured
        ? configured.handoff : undefined);
      expect(parsed).toMatchObject({ sessionChoice: { kind: 'new' }, delivery: 'compose',
        context: { kind: 'databaseFinding', workspace: scope.workspace },
        evidence: [{ kind: 'databaseFinding', source: { target: descriptor.target, recordKey: 'q-slow' } }],
      });
      expect(await details.queryByText('This finding has expired. Select a current finding in Insights.')).toBeTruthy();
      handoff.mockResolvedValueOnce({ ok: true, result: { v: 1,
        handoff: { kind: 'unavailable', reason: 'configuredActionUnavailable' },
      } });
      await act(async () => { await actionControl.press('Ask for investigation'); });
      await details.press(await details.getByRole('button', { name: 'Details' }));
      expect(await details.queryByText('configuredActionUnavailable')).toBeTruthy();
      await details.press(await details.getByRole('button', { name: 'Details' }));
      handoff.mockResolvedValueOnce({ ok: true, result: { v: 1,
        handoff: { kind: 'unavailable', reason: 'evidenceInvalid' },
        failure: { codes: ['database_stats_unavailable', 'visibility_restricted'] },
      } });
      await act(async () => { await actionControl.press('Ask for investigation'); });
      await details.press(await details.getByRole('button', { name: 'Details' }));
      expect(await details.queryByText('database_stats_unavailable (visibility_restricted)')).toBeTruthy();
      await act(async () => { await details.press(await details.getByRole('button', { name: 'Open in Console' })); });
      expect(openSurface).toHaveBeenCalledWith(expect.objectContaining({
        view: expect.objectContaining({ localId: WORKBENCH_PAGE_VIEW_ID }), subPath: expect.stringContaining('console'),
      }));
    } finally {
      await details.dispose();
    }
  });
  it('chooses the Tables schema in a field that shows only the chosen schema at rest', async () => {
    const execute = daemon(statements);
    const page = await createPluginUiTestkit({
      identity: { instanceId: 'schema-field', mountNonce: 'schema-field' },
      authorPlugin: { id: 'happier.database', version: '0.0.0' },
      surface: renderPage,
      launchInput: projectNativeJsonValueForTransport({ scope, descriptor }),
      subPath: 'insights',
      surfaceContext: pageContext(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        ...resourceHandlers(),
        executeAction: request => request.action === databaseActionLocalIdV1(DATABASE_SCHEMAS_LIST_ACTION_ID_V1)
          ? projectNativeJsonValueForTransport({ ok: true, operation: 'schemas.list',
            schemas: [{ name: 'public' }, { name: 'analytics' }, { name: 'auth' }], completeness: { complete: true } })
          : execute(request),
        replacePageLocation: async ({ subPath }) => subPath,
      },
    });
    try {
      await settle();
      await page.press(await page.getByRole('tab', { name: 'Tables and indexes' }));
      await settle();
      // A field select: the chosen schema reads at rest, the others wait in its menu (not three stacked choices).
      expect(await page.queryByText('public')).toBeTruthy();
      expect(await page.queryByText('analytics')).toBeFalsy();
      expect(await page.queryByText('auth')).toBeFalsy();
    } finally {
      await page.dispose();
    }
  });
});
