import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type {
  PluginUiActionControlExecution,
  PluginUiHostApi,
  SurfaceContext,
} from '@happier-dev/plugin-sdk/ui';
import { PluginError } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  DATABASE_ACCESS_READ_ACTION_ID_V1,
  DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1,
  DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1,
  DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1,
  DatabaseRelationsListInputV1Schema,
  type DatabaseDescriptorV1,
  type DatabaseFilterV1,
  type DatabaseManagedDeploymentTargetV1,
  type DatabaseNamedCellV1,
} from '@happier-dev/plugin-sdk/database';
import { encodeBase64, formatSharedSavedSecretRefV1 } from '@happier-dev/plugin-sdk/protocol';
import { renderSurface as renderPanel } from '@happier-dev/plugins-database-workbench/happier-plugin-ui/database-panel-native';
import { activate, renderSurface as renderPage } from '@happier-dev/plugins-database-workbench/happier-plugin-ui/database-workbench-native';
import { renderSurface as renderRail } from '@happier-dev/plugins-database-workbench/happier-plugin-ui/database-rail-native';

import {
  BundledPluginSurfaceMount,
  createBundledPluginFixtureHostApi,
  createSpecimenActionControls,
} from '@/components/dev/pluginUi/bundledPluginSurfaceFixture';
import {
  createPluginSurfaceContext,
  usePluginSurfaceEnvironment,
} from '@/components/plugins/surfaces/pluginSurfaceContext';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { resolveLocalServicePreviewPlatform } from '@/sync/domains/local/services/preview/platform';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { HAPPIER_PAGE_METRICS, HappierColumnEdgeContext } from '@happier-dev/plugin-ui/presentation';
import {
  BILLING_DEV,
  BILLING_SCOPE,
  CONSOLE_DRAFT,
  CONSOLE_PLAN,
  CONSOLE_RESULT,
  INVOICE_ROWS,
  RELATIONS,
  rowsOf,
  STATEMENT_STATS,
  structureOf,
} from './databaseWorkbenchFixture';

/**
 * Dev-only: the Database workbench surfaces (page, Dev servers panel, rail tab) from the plugin's own source on
 * the lab's `billing_dev`, so their look can be judged against `.happier/design-lab/database-workbench` without a
 * Machine. Only the Host API is a fixture; every surface, hook and controller is the real one.
 */

const PLUGIN_ID = 'happier.database';
export type DatabaseWorkbenchSpecimenSurface = 'page' | 'panel' | 'rail';

function matches(
  filter: DatabaseFilterV1 | undefined,
  names: readonly string[],
  cells: readonly { type: string; value?: unknown }[],
): boolean {
  if (!filter) return true;
  if (filter.kind === 'and')
    return filter.filters.every((leaf) => matches(leaf, names, cells));
  if (filter.kind === 'or')
    return filter.filters.some((leaf) => matches(leaf, names, cells));
  if (filter.kind === 'comparison' && filter.operator === 'eq') {
    const cell = cells[names.indexOf(filter.column)];
    return (
      cell !== undefined &&
      'value' in filter.value &&
      String(cell.value) === String(filter.value.value)
    );
  }
  if (filter.kind === 'null') {
    const cell = cells[names.indexOf(filter.column)];
    return (cell?.type === 'null') === filter.isNull;
  }
  return true;
}

/**
 * Which state the specimen draws (`?state=`): the rows still arriving, a table with no rows, rows that could not be
 * read; a Console run that fails or is stopped (`?console=`). Every other answer is the lab's billing_dev.
 */
export type DatabaseWorkbenchSpecimenState = Readonly<{
  rows?: 'loading' | 'empty' | 'failed';
  console?: 'error' | 'cancelled';
  /** `?stats=off`: statement statistics are off and this server can't turn them on (the Insights setup state). */
  stats?: 'off';
  /** `?find=files`: no database and the `.env` files that were checked; `?find=setup`: files not checked, and why. */
  find?: 'files' | 'setup';
  /** `?schema=empty`: every schema holds no tables. */
  schema?: 'empty';
  /** `?look=compared`: statements compared with an earlier look (one new, one very fast). */
  look?: 'compared';
  review?: DatabaseWorkbenchReadSetupState;
}>;

/**
 * `?review=`: a writable database's staged review (`unverified`; `mysql` for MySQL's write guarantee), or a Railway database that needs a read-only login:
 * its PostgreSQL or MySQL review, editing off, a login created but not yet in use, a refusal with details, or (`read-setup-writer`)
 * Create refused because the Environment has no write connection, which leads to the host's write setup.
 */
export const DATABASE_WORKBENCH_REVIEW_STATES = [
  'unverified', 'mysql', 'read-setup', 'read-setup-mysql', 'read-setup-refused', 'read-setup-binding', 'read-setup-failed',
  'read-setup-writer', 'service-stopped', 'target-unavailable', 'machine-offline',
] as const;
type DatabaseWorkbenchReadSetupState = typeof DATABASE_WORKBENCH_REVIEW_STATES[number];

const UNVERIFIED_BILLING: DatabaseDescriptorV1 = {
  ...BILLING_DEV,
  label: 'Billing staging',
  origin: { label: 'Railway' },
  access: { canRead: true, canWrite: true },
  endpointTrust: 'encrypted_unverified',
};

/** The same writable database on MySQL, whose staged review states MySQL's write guarantee. */
const MYSQL_BILLING: DatabaseDescriptorV1 = { ...UNVERIFIED_BILLING, engine: 'mysql', label: 'Billing staging (MySQL)' };

// Railway names every database `railway`; the engine is the contribution that links it.
function railwayTarget(engine: 'postgresql' | 'mysql'): DatabaseManagedDeploymentTargetV1 {
  return {
    kind: 'managed_deployment',
    environment: { serverId: 'meridian', environmentId: 'billing-staging', projectSourceId: 'billing-service' },
    targetLinkId: `billing-${engine}`,
    contribution: { pluginId: 'happier.deploy.railway-data', contributionId: engine },
    platformProjectId: 'meridian-billing',
    branchId: 'staging',
    database: 'railway',
  };
}
// The display facts a Workbench open carries for a managed database: engine, name and its Environment.
function railwayPath(engine: 'postgresql' | 'mysql'): string {
  const display = { engine, label: 'railway', origin: 'Billing staging' };
  return 'target/' + encodeBase64(new TextEncoder().encode(JSON.stringify({ target: railwayTarget(engine), display })), 'base64url');
}
// A deep link to the database a stopped dev server provides (D2): the database refuses with its typed cause.
function stoppedServicePath(): string {
  const target = { ...BILLING_SCOPE, source: { kind: 'service', serviceId: 'project-service:billing-web', variable: 'DATABASE_URL' } };
  const display = { engine: 'postgresql', label: 'billing_dev', origin: 'web' };
  return 'target/' + encodeBase64(new TextEncoder().encode(JSON.stringify({ target, display })), 'base64url');
}
/** The lab's billing database, addressed with its display facts, that refuses its connection (`?review=target-unavailable`). */
function unansweringDatabasePath(): string {
  const display = { engine: BILLING_DEV.engine, label: BILLING_DEV.label, origin: BILLING_DEV.origin.label };
  return 'target/' + encodeBase64(new TextEncoder().encode(JSON.stringify({ target: BILLING_DEV.target, display })), 'base64url');
}
const CREATE_READ_ACCESS = databaseActionLocalIdV1(DATABASE_READ_ACCESS_CREATE_ACTION_ID_V1);
const READ_ACCESS = databaseActionLocalIdV1(DATABASE_ACCESS_READ_ACTION_ID_V1);
const READ_ROLE = 'happier_ro_2b80ccb7367af66e';
// The statements the read-role planner (`packages/databases/src/readRoleSetup.ts`) writes for each engine.
const READ_SETUP_STATEMENTS = {
  postgresql: [
    `CREATE ROLE "${READ_ROLE}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD <generated password>`,
    `GRANT CONNECT ON DATABASE "railway" TO "${READ_ROLE}"`,
    `GRANT USAGE ON SCHEMA "public" TO "${READ_ROLE}"`,
    `GRANT SELECT ON ALL TABLES IN SCHEMA "public" TO "${READ_ROLE}"`,
    `ALTER DEFAULT PRIVILEGES IN SCHEMA "public" GRANT SELECT ON TABLES TO "${READ_ROLE}"`,
    `ALTER ROLE "${READ_ROLE}" SET default_transaction_read_only = on`,
  ],
  mysql: [
    `CREATE USER '${READ_ROLE}'@'%' IDENTIFIED BY RANDOM PASSWORD REQUIRE SSL ACCOUNT LOCK`,
    `GRANT SELECT, SHOW VIEW ON \`railway\`.* TO '${READ_ROLE}'@'%'`,
    `ALTER USER '${READ_ROLE}'@'%' ACCOUNT UNLOCK`,
  ],
} as const;

/** What the read-setup Actions settle with in each `?review=` state: the owner's typed refusals, as a host delivers them. */
function readSetupRefusal(review: DatabaseWorkbenchReadSetupState | undefined, input: Record<string, unknown>): PluginUiActionControlExecution | null {
  if (review === 'read-setup-refused')
    return { ok: false, errorCode: 'database_editing_off', error: 'database_editing_off' };
  if (review === 'read-setup-writer')
    return { ok: false, errorCode: 'write_connection_setup_required', error: 'write_connection_setup_required' };
  if (review === 'read-setup-binding' && input.mode === 'apply')
    return { ok: false, errorCode: 'database_read_role_binding_failed', effectAttempted: true,
      error: 'The database login and its Saved Secret were created, but binding it did not complete. Use the existing read-only login to finish.',
      details: { role: READ_ROLE, savedSecretRef: formatSharedSavedSecretRefV1('railway-billing-reader'), resourceRevision: 3 },
      failureCause: projectActionFailureCauseV1(new PluginError({ code: 'deployment_conflict' }), 'database.read_access.binding') };
  if (review === 'read-setup-failed' && input.mode === 'apply')
    return { ok: false, errorCode: 'database_read_role_failed', effectAttempted: false, requestId: 'req_01JDX4Q8M2ZK7',
      error: 'The database refused to create the read-only login.',
      failureCause: projectActionFailureCauseV1(Object.assign(new Error(), { code: '42501' }), 'database.read_access.create', { allowUnknownErrorCode: true }) };
  return null;
}

type ClientActionHandler = Parameters<Parameters<typeof activate>[0]['actions']['register']>[1];
/** The page's own client Actions (its filters and in-page places), registered as the App registers them. */
const CLIENT_ACTIONS = new Map<string, ClientActionHandler>();
activate({ actions: { register: (id: string, handler: ClientActionHandler) => { CLIENT_ACTIONS.set(id, handler); } } } as never);

/** The one page's shared scope, through which a client Action finds the page it addresses. */
function createSpecimenScope() {
  const held = new Map<string, Readonly<{ value: unknown }>>();
  return {
    acquire(key: string, create: () => Readonly<{ value: unknown }>) {
      const entry = held.get(key) ?? create();
      held.set(key, entry);
      return { value: entry.value, release() {} };
    },
  };
}

const NEVER = new Promise<never>(() => {});
const OFFLINE_MACHINE = { useActivityMachineOffline: () => true };
const COMPARED_LOOK = { lastLook: () => ({ observe: () => ({ comparison: { status: 'available', fromMs: Date.parse('2026-11-15T17:20:00Z'),
  toMs: Date.parse('2026-11-18T09:00:00Z'), missingKeys: [], rows: [
    ...STATEMENT_STATS.slice(0, -1).map((row, index) => ({ key: row.key, calls: '640', totalTimeMs: 640, rows: '640',
      meanTimeMs: [58.4, 0.21, 2.9, 0.19][index]! })),
  ] } }) }) };

const FINDINGS_LIST = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1);
const FINDINGS_READ = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1);
/** Findings → Tables on the lab's billing_dev; `plans` has no figures. Other evidence finds nothing. */
function findingsAnswer(actionId: string, input: Record<string, unknown>) {
  const request = input.request as { group: string };
  const at = Date.parse('2026-11-18T09:00:00Z');
  const observation = { v: 1, sourceRef: { pluginId: PLUGIN_ID, localId: FINDINGS_LIST }, sourceScope: { machineId: 'macbook', serverId: 'home' },
    evidenceIdentity: 'billing-tables', kind: request.group, observedWindow: { fromMs: at, toMs: at },
    coverage: { status: 'complete' }, summary: { records: 4 } };
  const findings = request.group !== 'tables' ? [] : [
    ['webhook_events', '612000000', { liveRows: '1200000', deadRows: '539000', sequentialScans: '980', indexScans: '20' }],
    ['invoice_lines', '96000000', { liveRows: '212000', deadRows: '4300', sequentialScans: '12', indexScans: '88400' }],
    ['invoices', '31000000', { liveRows: '48210', deadRows: '1900' }],
    ['plans', null, {}],
  ].map(([name, bytes, maintenance]) => ({ recordKey: `table-${String(name)}`, object: { kind: 'table', relation: { schema: 'public', name } },
    summary: { records: 1, ...(bytes === null ? {} : { size: { bytes } }), maintenance }, dismissalKey: String(name).padEnd(43, '-') }));
  if (actionId === FINDINGS_LIST) return { ok: true, observation, findings };
  const { dismissalKey: _dismissalKey, recordKey: _recordKey, ...finding } = findings.find(item => item.recordKey === input.recordKey) ?? findings[0]!;
  return { ok: true, finding: { ...observation, ...finding, target: BILLING_DEV.target,
    verification: { read: { kind: 'stats.read', group: 'tables', selection: { relation: finding.object.relation } },
      basis: { bindingKey: 'binding', databaseIdentity: 'billing_dev', selectionKey: 'tables' } } } };
}

async function answer(state: DatabaseWorkbenchSpecimenState, descriptor: DatabaseDescriptorV1, actionId: string, raw: unknown): Promise<unknown> {
  const input = raw as Record<string, unknown>;
  if (state.review?.startsWith('read-setup') && actionId === CREATE_READ_ACCESS && input.mode === 'preview') {
    return { ok: true, status: 'review', role: READ_ROLE, endpointTrust: 'encrypted_unverified',
      statements: READ_SETUP_STATEMENTS[state.review === 'read-setup-mysql' ? 'mysql' : 'postgresql'] };
  }
  const operation =
    typeof input.operation === 'string' ? input.operation : actionId;
  if (state.find && (actionId.endsWith('targets.list') || actionId.endsWith('targets/list')))
    return { targets: [], completeness: { complete: true }, ...(state.find === 'files' ? { dotenvFilesRead: ['.env'] } : {}),
      ...(input.include === 'dotenvDiscovery' ? { dotenvDiscovery: state.find === 'files'
        ? { kind: 'checked', missingFiles: ['.env.development', '.env.local', '.env.development.local'] }
        : { kind: 'skipped', reason: 'no_declared_config' } } : {}) };
  if (actionId === FINDINGS_LIST || actionId === FINDINGS_READ) return findingsAnswer(actionId, input);
  if (actionId.endsWith('targets.list') || actionId.endsWith('targets/list'))
    return { targets: [descriptor], completeness: { complete: true } };
  // The access sheet's loaded state: agent access is kept on the Machine the database runs on.
  if (actionId === READ_ACCESS)
    return { setBy: 'machine', agentAccess: 'read', access: descriptor.access ?? { canRead: true, canWrite: false } };
  switch (operation) {
    case 'describe':
      return { ok: true, operation, descriptor };
    case 'schemas.list':
      return {
        ok: true,
        operation,
        schemas: [{ name: 'public' }, { name: 'analytics' }, { name: 'auth' }],
        completeness: { complete: true },
      };
    case 'relations.list': {
      const { schema, search, exactName } = DatabaseRelationsListInputV1Schema.parse(raw);
      const needle = search?.toLowerCase();
      return {
        ok: true,
        operation,
        relations: state.schema === 'empty' ? [] : RELATIONS.filter(({ relation }) =>
          (schema === undefined || relation.schema === schema) &&
          (exactName === undefined || relation.name === exactName) &&
          (needle === undefined || relation.name.toLowerCase().includes(needle)),
        ),
        completeness: { complete: true },
      };
    }
    case 'relation.structure': {
      const structure = structureOf((input.relation as { name: string }).name);
      // A writable descriptor (`?review=unverified`) offers edits, so its staged review can be reached.
      return {
        ok: true,
        operation,
        structure: descriptor.access?.canWrite && structure.kind === 'table'
          ? { ...structure, capabilities: [...structure.capabilities, { operation: 'edits.apply', available: true }] }
          : structure,
      };
    }
    case 'rows.read': {
      if (state.rows === 'loading') return NEVER;
      if (state.rows === 'failed')
        return { ok: false, status: 'unavailable', code: 'database_unreachable', reason: 'The database at localhost:5432 did not answer.' };
      const relation = (input.relation as { name: string }).name;
      const data = rowsOf(relation);
      const names = data.columns.map((column) => column.name);
      const rows = state.rows === 'empty' ? [] : data.rows.filter((row) =>
        matches(input.filter as DatabaseFilterV1 | undefined, names, row.cells),
      );
      return {
        ok: true,
        operation,
        result: {
          columns: data.columns,
          rows,
          estimate: input.filter ? String(rows.length) : data.estimate,
          // The first page of a large table is never the whole table.
          completeness:
            input.filter || rows.length >= Number(data.estimate)
              ? { complete: true }
              : { complete: false, reason: 'page' },
        },
      };
    }
    case 'cell.read': {
      const key = (input.key as DatabaseNamedCellV1[])[0];
      const row = INVOICE_ROWS.find(
        (candidate) =>
          candidate.identity?.key[0]?.value.type === 'integer' &&
          key?.value.type === 'integer' &&
          candidate.identity.key[0].value.value === key.value.value,
      );
      return {
        ok: true,
        operation,
        value: row?.cells[9] ?? { type: 'null' },
        completeness: { complete: true },
      };
    }
    case 'statement.run':
      if (state.console === 'cancelled') return { ok: false, status: 'cancelled', code: 'database_cancelled' };
      if (state.console === 'error')
        return {
          ok: false,
          status: 'failed',
          code: 'database_statement_failed',
          cause: { source: 'engine', code: '42703', message: 'column "amount" does not exist', position: 8, statementIndex: 0 },
        };
      return { ok: true, operation, results: [CONSOLE_RESULT] };
    case 'stats.read': {
      // The lab's billing_dev at a glance: 412 MB, seven connections, statement statistics on.
      const group = (input.request as { group?: string } | undefined)?.group;
      const common = {
        v: 1, observedAtMs: Date.parse('2026-11-18T09:00:00Z'), engineId: 'postgresql', scope: { database: 'billing_dev' },
        intervalBasis: { bindingKey: 'binding', databaseIdentity: 'billing_dev', selectionKey: String(group) },
        status: 'available', coverage: { status: 'complete' }, completeness: { complete: true },
      };
      if (group === 'size')
        return { ok: true, operation, observation: { ...common, group, data: { bytes: '412000000', measurement: 'database_bytes' } } };
      if (group === 'activity')
        return { ok: true, operation, observation: { ...common, group, data: [
          ...['active', 'active', 'idle', 'idle', 'idle', 'idle', 'idle in transaction'].map((state, index) => ({ key: `s${index}`, state, blockingKeys: [] })),
        ] } };
      if (group === 'statements' && state.stats === 'off')
        return { ok: true, operation, observation: { v: 1, observedAtMs: common.observedAtMs, engineId: 'postgresql',
          scope: common.scope, status: 'unavailable', group, reason: 'extension_missing',
          remediation: "shared_preload_libraries = 'pg_stat_statements'" } };
      if (group === 'statements') return { ok: true, operation, observation: { ...common, group, data: STATEMENT_STATS } };
      return { ok: false, status: 'unavailable', code: 'database_unavailable', reason: 'Not in the specimen.' };
    }
    case 'statement.explain':
      return { ok: true, operation, format: 'text', plan: CONSOLE_PLAN, completeness: { complete: true } };
    default:
      return {
        ok: false,
        status: 'unavailable',
        code: 'database_unavailable',
        reason: `The specimen has no ${operation} answer.`,
      };
  }
}

function connectionContent(descriptor: DatabaseDescriptorV1) {
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      descriptor,
      ownWriteRevision: 0,
      relationRevisions: [],
    }),
  );
  return {
    contentType: 'application/json',
    digest: 'sha256:dev-database-workbench',
    bytes,
  };
}

export function DatabaseWorkbenchSpecimen(
  props: Readonly<{
    surface: DatabaseWorkbenchSpecimenSurface;
    subPath: string | null;
    width: number | null;
    state: DatabaseWorkbenchSpecimenState;
  }>,
) {
  const { rows: rowsState, console: consoleState, stats: statsState, find, schema, look, review } = props.state;
  const needsReadSetup = review?.startsWith('read-setup') === true;
  const serviceStopped = review === 'service-stopped';
  const machineOffline = review === 'machine-offline';
  const unanswering = review === 'target-unavailable' || machineOffline;
  const subPath = needsReadSetup ? railwayPath(review === 'read-setup-mysql' ? 'mysql' : 'postgresql')
    : serviceStopped ? stoppedServicePath() : unanswering ? unansweringDatabasePath() : props.subPath;
  const descriptor = props.state.review === 'unverified' ? UNVERIFIED_BILLING : props.state.review === 'mysql' ? MYSQL_BILLING : BILLING_DEV;
  const environment = usePluginSurfaceEnvironment(
    resolveLocalServicePreviewPlatform(),
  );
  const context = React.useMemo(
    () =>
      createPluginSurfaceContext({
        mount:
          props.surface === 'page'
            ? {
                kind: 'destination',
                destination: {
                  pluginId: PLUGIN_ID,
                  localId: 'database-workbench',
                },
                container: 'appPage',
              }
            : props.surface === 'rail'
              ? {
                  kind: 'destination',
                  destination: {
                    pluginId: PLUGIN_ID,
                    localId: 'database-session-rail',
                  },
                  container: 'rightSidebarTab',
                }
              : { kind: 'embedded', role: 'section', presentation: 'content' },
        target: { kind: 'app' },
        // A mounted page, as the app mounts it: its addressed controls (Filter, references, Clear history) show.
        mountId: 'dev-database-workbench',
        accountLifetime: { scope: { serverId: 'home', accountId: BILLING_SCOPE.accountId }, isCurrent: () => true },
        accountEncryptionMode: 'plain',
        environment,
        translations: {},
        targetedContributions: {
          target: {
            pluginId: PLUGIN_ID,
            occurrenceId: 'dev-database-workbench',
            sourceCustody: {
              kind: 'development',
              registeredRootId: 'dev-database-workbench',
            },
          },
          points: [],
        },
      } as Parameters<typeof createPluginSurfaceContext>[0]) as SurfaceContext,
    [environment, props.surface],
  );
  const sharedScope = React.useMemo(createSpecimenScope, []);
  const execute = React.useCallback(
    async (actionId: string, input: unknown): Promise<unknown> => CLIENT_ACTIONS.has(actionId) ? CLIENT_ACTIONS.get(actionId)!(input as never, {
      signal: new AbortController().signal, ephemeralSharedScope: sharedScope, invocationSurface: 'ui',
    } as never) : answer({
      ...(rowsState ? { rows: rowsState } : {}),
      ...(consoleState ? { console: consoleState } : {}),
      ...(statsState ? { stats: statsState } : {}),
      ...(find ? { find } : {}),
      ...(schema ? { schema } : {}),
      ...(look ? { look } : {}),
      ...(review ? { review } : {}),
    }, descriptor, actionId, input),
    [consoleState, descriptor, find, look, rowsState, schema, sharedScope, statsState, review],
  );
  // Run and Explain answer from the fixture; read setup is refused as its review state says.
  const actionControls = React.useMemo(() => createSpecimenActionControls(execute, (action, input) => action === CREATE_READ_ACCESS
    ? readSetupRefusal(review, input as Record<string, unknown>) : null), [execute, review]);
  // `read-setup-writer` mounts the host's Workbench recoveries as an app page does; with no signed-in Account bound here,
  // its write setup draws its own waiting state rather than a fixture copy of it.
  const presentation = React.useMemo(() => ({ actionControls: actionControls.controls,
    ...(review === 'read-setup-writer'
      ? { automations: { accountLifetime: null, target: { kind: 'app' as const }, isCurrent: () => true } } : {}) }),
  [actionControls, review]);
  const hostApi = React.useMemo<PluginUiHostApi>(() => {
    const base = createBundledPluginFixtureHostApi(
      context,
      { executeAction: execute },
      'Database workbench',
    );
    return {
      ...base,
      readResource: (async () =>
        connectionContent(descriptor)) as unknown as PluginUiHostApi['readResource'],
      watchResource: (async () => {
        if (needsReadSetup) throw new PluginError({ code: 'read_role_setup_required' });
        if (serviceStopped) throw new PluginError({ code: 'database_service_stopped' });
        if (unanswering) throw new PluginError({ code: 'database_target_unavailable' });
        return { subscriptionId: 'dev-database-workbench', dispose() {} };
      }) as unknown as PluginUiHostApi['watchResource'],
      // The specimen settles every location it is asked for, as the real host answers with the one it settled on.
      replacePageLocation: (async (subPath: string) =>
        ({ subPath })) as unknown as PluginUiHostApi['replacePageLocation'],
      setUnsavedChanges: async () => undefined,
      // The Machine the lab's database runs on, by the name its owner gave it.
      readMachineDisplayName: (async () => ({ status: 'ready', displayName: 'MacBook Pro' })) as unknown as PluginUiHostApi['readMachineDisplayName'],
      // The Console opens on the lab's draft and history, as this device would have kept them.
      deviceState: (async (request: Readonly<{ operation: string; key?: string }>) => ({
        status: 'ready',
        value: request.operation === 'read' && request.key?.includes('database-console') ? CONSOLE_DRAFT : null,
      })) as unknown as PluginUiHostApi['deviceState'],
      downloadFile: (async () => ({
        success: false,
        status: 'cancelled',
      })) as unknown as PluginUiHostApi['downloadFile'],
      // Run and Explain are host-drawn Action controls (`createSpecimenActionControls`).
      version: () => ({ ...base.version(), methods: [...base.version().methods, 'actionControl', 'presentActionFailure'] }),
      actionControl: actionControls.actionControl,
      presentActionFailure: async failure => presentActionExecutionFailure(failure),
    };
  }, [actionControls, context, descriptor, execute, needsReadSetup, serviceStopped, unanswering]);
  const module = React.useMemo(
    () => ({
      renderSurface:
        props.surface === 'page'
          ? renderPage
          : props.surface === 'rail'
            ? renderRail
            : renderPanel,
    }),
    [props.surface],
  );
  const launchInput = React.useMemo(
    () =>
      props.surface === 'page'
        ? { scope: BILLING_SCOPE, descriptor }
        : { scope: BILLING_SCOPE },
    [descriptor, props.surface],
  );
  return (
    <View style={styles.page} testID="database-workbench-specimen">
      <View
        style={[
          styles.frame,
          props.width ? { width: props.width } : styles.fill,
          // A page takes the host page gutter and column edge, as `PluginPageContent` frames it.
          props.surface === 'page' ? styles.pageGutter : null,
        ]}
      >
        <HappierColumnEdgeContext.Provider value={props.surface === 'page' ? HAPPIER_PAGE_METRICS.sheetInsetPx : 0}>
        <BundledPluginSurfaceMount
          module={module as never}
          pluginId={PLUGIN_ID}
          displayName="Database"
          context={context}
          hostApi={hostApi}
          launchInput={launchInput as never}
          presentation={presentation}
          ephemeralSharedScope={sharedScope as never}
          {...(machineOffline ? { databaseWorkbench: OFFLINE_MACHINE } : look ? { databaseWorkbench: COMPARED_LOOK as never } : {})}
          {...(subPath ? { subPath } : {})}
        />
        </HappierColumnEdgeContext.Provider>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  page: {
    flex: 1,
    flexDirection: 'row',
    // The shell's own sidebar can float over a dev route's left edge; a sized frame sits at the right, where the
    // lab's content column sits beside the Projects sidebar.
    justifyContent: 'flex-end',
    backgroundColor: theme.colors.surface.base,
  },
  pageGutter: {
    paddingHorizontal: resolveItemGroupContentHorizontalInsetPx(),
  },
  frame: {
    flexShrink: 0,
    alignSelf: 'stretch',
  },
  fill: {
    flex: 1,
  },
}));
